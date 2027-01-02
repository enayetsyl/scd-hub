/**
 * Book prices (বইয়ের দাম): one list per year and class. Information only, nothing is posted to fees or finance.
 * `view_all` / `manage` reach every class and year; others with `view` only the current plan's year and
 * the classes of their own sections. Writes are `distribution:manage`, gated in the resolver.
 */
import { isValidObjectId, Types } from "mongoose";
import type { AppContext } from "../../../context";
import { queryPage, pageOf, type Page, type PageArgs } from "../../../lib/paging";
import { ForbiddenError } from "../../../middleware/authz";
import { AcademicYear, type IAcademicYear } from "../../foundation/models/AcademicYear";
import { Class } from "../../foundation/models/Class";
import { Section } from "../../foundation/models/Section";
import { User } from "../../foundation/models/User";
import { currentAcademicYearId } from "../../foundation/services/currentYear";
import { writeAudit } from "../../platform/services/AuditService";
import { DistributionPlan } from "../models/DistributionPlan";
import { DistributionPrice, type IDistributionPrice, type PriceChangeKind } from "../models/DistributionPrice";
import { countByDefault } from "../distributionMath";
import { DistributionError } from "../distributionText";
import { currentDistributionPlan, distributionSectionIds, distributionWriter, holds } from "./distributionScope";

export interface PriceYear { id: string; label: string; current: boolean }
export interface PriceClass { classLevel: number; total: number; missingCount: number; rowCount: number }
export interface PriceItem { key: string; nameBn: string; countByDefault: boolean }
export interface PriceNextYear { id: string; label: string; hasPrices: boolean }
export interface PriceHome {
  yearId: string; yearLabel: string; years: PriceYear[]; classes: PriceClass[]; items: PriceItem[];
  nextYear: PriceNextYear | null;
}
export interface PriceRow {
  id: string; classLevel: number; nameBn: string; price: number | null; itemKey: string | null;
  itemNameBn: string | null; countForChild: boolean; order: number; active: boolean; used: boolean; version: number;
}
export interface PriceChangeRow {
  id: string; at: string; byName: string; what: string[]; priceFrom: number | null; priceTo: number | null;
  nameFrom: string | null; nameTo: string | null;
}
export interface SavePriceInput {
  id?: string | null; academicYearId: string; classLevel: number; nameBn: string; price?: number | null;
  itemKey?: string | null; countForChild?: boolean | null; active: boolean; version?: number | null;
}

const ALL_LEVELS = [-1, 0, 1, 2, 3, 4, 5, 6];
const MAX_NAME = 60;
const MAX_PRICE = 100000;

const cleanName = (s: string): string => s.normalize("NFC").replace(/\s+/g, " ").trim();
const sameName = (a: string, b: string): boolean => cleanName(a).toLowerCase() === cleanName(b).toLowerCase();
const isDuplicateKey = (e: unknown): boolean => {
  const err = e as { code?: number; writeErrors?: { code?: number; err?: { code?: number } }[] };
  if (err?.writeErrors?.length) return err.writeErrors.every((w) => (w.code ?? w.err?.code) === 11000);
  return err?.code === 11000;
};

const yearAfter = (year: IAcademicYear) =>
  AcademicYear.findOne({ startDate: { $gt: year.startDate } }).sort({ startDate: 1 }).lean<IAcademicYear>();

async function audit(ctx: AppContext, targetId: Types.ObjectId | string, meta: Record<string, unknown>) {
  await writeAudit({
    eventKind: "DISTRIBUTION_PRICE_CHANGED",
    actorId: ctx.auth!.userId,
    actorRole: ctx.auth!.role,
    targetKind: "DistributionPrice",
    targetId,
    meta,
  });
}

// --- Reach ------------------------------------------------------------------

interface Reach { full: boolean; yearIds: string[]; levels: number[] }

async function priceReach(ctx: AppContext): Promise<Reach> {
  // holds() is false for a guardian and without a login.
  const full = holds(ctx, "distribution:view_all") || holds(ctx, "distribution:manage");
  if (!full && !holds(ctx, "distribution:view")) throw new ForbiddenError();

  if (full) {
    const [priced, currentId] = await Promise.all([DistributionPrice.distinct("academicYearId"), currentAcademicYearId()]);
    const current = currentId ? await AcademicYear.findById(currentId).lean<IAcademicYear>() : null;
    const next = current ? await yearAfter(current) : null;
    const yearIds = [...new Set([...priced, current?._id, next?._id].filter(Boolean).map(String))];
    return { full, yearIds, levels: ALL_LEVELS };
  }
  const plan = await currentDistributionPlan();
  if (!plan) return { full, yearIds: [], levels: [] };
  const sections = await Section.find({ _id: { $in: await distributionSectionIds(ctx, plan) } }).select("classId").lean();
  const classes = await Class.find({ _id: { $in: sections.map((s) => s.classId) } }).select("level").lean();
  const levels = [...new Set(classes.map((c) => c.level as number))].sort((a, b) => a - b);
  return { full, yearIds: [String(plan.academicYearId)], levels };
}

/** The year id in canonical form; refused outside the caller's reach. */
function reachedYear(reach: Reach, academicYearId: string): string {
  if (!academicYearId || !isValidObjectId(academicYearId)) throw new DistributionError("BAD_ID");
  const id = String(new Types.ObjectId(academicYearId));
  if (!reach.yearIds.includes(id)) throw new ForbiddenError();
  return id;
}

function assertLevel(reach: Reach, classLevel: number): void {
  if (!reach.levels.includes(classLevel)) throw new ForbiddenError();
}

/** A row the caller may reach. */
async function reachedRow(reach: Reach, priceId: string): Promise<IDistributionPrice> {
  if (!priceId || !isValidObjectId(priceId)) throw new DistributionError("BAD_ID");
  const row = await DistributionPrice.findById(priceId).lean<IDistributionPrice>();
  if (!row) throw new DistributionError("NO_PRICE_ROW");
  reachedYear(reach, String(row.academicYearId));
  assertLevel(reach, row.classLevel);
  return row;
}

/** The items of that year's plan, else the current one's. Only the active ones can be linked. */
async function itemsForYear(academicYearId: string, withInactive = false): Promise<{ key: string; nameBn: string }[]> {
  const plan = (await DistributionPlan.findOne({ academicYearId }).lean()) ?? (await currentDistributionPlan());
  return (plan?.items ?? [])
    .filter((i) => withInactive || i.active)
    .sort((a, b) => a.order - b.order)
    .map((i) => ({ key: i.key, nameBn: i.nameBn }));
}

// --- Reads ------------------------------------------------------------------

export async function distributionPriceHome(ctx: AppContext, academicYearId?: string | null): Promise<PriceHome | null> {
  const reach = await priceReach(ctx);
  const asked = academicYearId ? reachedYear(reach, academicYearId) : null;
  const [years, current] = await Promise.all([
    AcademicYear.find({ _id: { $in: reach.yearIds } }).sort({ startDate: 1 }).lean<IAcademicYear[]>(),
    currentAcademicYearId(),
  ]);
  const currentId = current ? String(current) : null;
  const byId = (id: string | null) => years.find((y) => String(y._id) === id);
  const year = asked ? byId(asked) : (byId(currentId) ?? years[years.length - 1]);
  if (!year) return null;

  const [sums, items, next] = await Promise.all([
    // The plain sum of the prices: a row "খাতা ৫টি" already is the price of all 5.
    DistributionPrice.aggregate<{ _id: number; total: number; missingCount: number; rowCount: number }>([
      { $match: { academicYearId: year._id, active: true } },
      {
        $group: {
          _id: "$classLevel",
          total: { $sum: "$price" },
          missingCount: { $sum: { $cond: [{ $eq: [{ $ifNull: ["$price", null] }, null] }, 1, 0] } },
          rowCount: { $sum: 1 },
        },
      },
    ]),
    itemsForYear(String(year._id)),
    reach.full ? yearAfter(year) : null,
  ]);
  const sumOf = new Map(sums.map((s) => [s._id, s]));

  return {
    yearId: String(year._id),
    yearLabel: year.label,
    years: years.map((y) => ({ id: String(y._id), label: y.label, current: String(y._id) === currentId })),
    classes: reach.levels.map((classLevel) => {
      const s = sumOf.get(classLevel);
      return { classLevel, total: s?.total ?? 0, missingCount: s?.missingCount ?? 0, rowCount: s?.rowCount ?? 0 };
    }),
    items: items.map((i) => ({ ...i, countByDefault: countByDefault(i.key, i.nameBn) })),
    nextYear: next
      ? { id: String(next._id), label: next.label, hasPrices: !!(await DistributionPrice.exists({ academicYearId: next._id })) }
      : null,
  };
}

export async function distributionPricesPage(
  ctx: AppContext,
  args: { academicYearId: string; classLevel: number } & PageArgs,
): Promise<Page<PriceRow>> {
  const reach = await priceReach(ctx);
  const academicYearId = reachedYear(reach, args.academicYearId);
  assertLevel(reach, args.classLevel);
  const names = new Map((await itemsForYear(academicYearId, true)).map((i) => [i.key, i.nameBn]));
  return queryPage<IDistributionPrice, PriceRow>(
    DistributionPrice,
    { academicYearId, classLevel: args.classLevel },
    { order: 1, _id: 1 },
    args,
    (docs) =>
      docs.map((d) => ({
        id: String(d._id),
        classLevel: d.classLevel,
        nameBn: d.nameBn,
        price: d.price ?? null,
        itemKey: d.itemKey ?? null,
        itemNameBn: d.itemKey ? names.get(d.itemKey) ?? null : null,
        countForChild: d.countForChild,
        order: d.order,
        active: d.active,
        used: d.used,
        version: d.__v ?? 0,
      })),
  );
}

export async function distributionPriceHistoryPage(
  ctx: AppContext,
  args: { priceId: string } & PageArgs,
): Promise<Page<PriceChangeRow>> {
  const row = await reachedRow(await priceReach(ctx), args.priceId);
  const page = pageOf([...row.changes].reverse(), args);
  const users = await User.find({ _id: { $in: page.rows.map((c) => c.byUserId) } }).select("name").lean();
  const names = new Map(users.map((u) => [String(u._id), u.name]));
  return {
    ...page,
    rows: page.rows.map((c) => ({
      id: String(c._id),
      at: new Date(c.at).toISOString(),
      byName: names.get(String(c.byUserId)) ?? "",
      what: c.what,
      priceFrom: c.priceFrom ?? null,
      priceTo: c.priceTo ?? null,
      nameFrom: c.nameFrom ?? null,
      nameTo: c.nameTo ?? null,
    })),
  };
}

// --- Writes -----------------------------------------------------------------

export async function saveDistributionPrice(ctx: AppContext, input: SavePriceInput): Promise<boolean> {
  const writer = distributionWriter(ctx);
  const reach = await priceReach(ctx);
  const academicYearId = reachedYear(reach, input.academicYearId);
  const { classLevel, active } = input;
  assertLevel(reach, classLevel);

  const nameBn = cleanName(input.nameBn ?? "");
  if (!nameBn || nameBn.length > MAX_NAME) throw new DistributionError("BAD_NAME");
  const price = input.price ?? null;
  if (price !== null && !(Number.isInteger(price) && price >= 0 && price <= MAX_PRICE)) {
    throw new DistributionError("BAD_PRICE");
  }

  const rows = await DistributionPrice.find({ academicYearId, classLevel }).select("-changes").lean<IDistributionPrice[]>();
  const old = input.id ? rows.find((r) => String(r._id) === input.id) : undefined;
  if (input.id && !old) throw new DistributionError(isValidObjectId(input.id) ? "NO_PRICE_ROW" : "BAD_ID");
  // A row that is switched off may keep its name beside the one that replaces it.
  if (active && rows.some((r) => r !== old && r.active && sameName(r.nameBn, nameBn))) throw new DistributionError("SAME_NAME");

  const itemKey = input.itemKey || null;
  const linkChanged = !old || (old.itemKey ?? null) !== itemKey;
  // What was given counts by its own row's tick, so the row must stay on the item it was given as.
  if (old?.used && linkChanged) throw new DistributionError("LINK_USED");
  let itemNameBn = "";
  if (itemKey && linkChanged) {
    const item = (await itemsForYear(academicYearId)).find((i) => i.key === itemKey);
    if (!item) throw new DistributionError("NO_ITEM");
    itemNameBn = item.nameBn;
  }
  if (!itemKey && input.countForChild) throw new DistributionError("TICK_NEEDS_ITEM");
  const countForChild = itemKey
    ? input.countForChild ?? (linkChanged ? countByDefault(itemKey, itemNameBn) : old!.countForChild)
    : false;

  const change = (what: PriceChangeKind[], priceFrom: number | null) => ({
    _id: new Types.ObjectId(),
    at: new Date(),
    byUserId: new Types.ObjectId(writer.userId),
    what,
    priceFrom,
    priceTo: price,
  });
  let targetId: Types.ObjectId;
  try {
    if (!old) {
      const created = await DistributionPrice.create({
        academicYearId,
        classLevel,
        nameBn,
        price,
        ...(itemKey ? { itemKey } : {}),
        countForChild,
        active,
        order: Math.max(0, ...rows.map((r) => r.order)) + 1,
        changes: [change(["ADDED"], null)],
      });
      targetId = created._id;
    } else {
      const what: PriceChangeKind[] = [];
      if ((old.price ?? null) !== price) what.push("PRICE");
      if (old.nameBn !== nameBn) what.push("NAME");
      if (linkChanged) what.push("ITEM");
      if (old.countForChild !== countForChild) what.push("COUNT");
      if (old.active !== active) what.push(active ? "ON" : "OFF");
      if (!what.length) return true;
      if (input.version == null) throw new DistributionError("CHANGED");
      const res = await DistributionPrice.updateOne(
        { _id: old._id, __v: input.version, ...(linkChanged ? { used: { $ne: true } } : {}) },
        {
          $set: { nameBn, price, countForChild, active, ...(itemKey ? { itemKey } : {}) },
          ...(itemKey ? {} : { $unset: { itemKey: 1 } }),
          $inc: { __v: 1 },
          $push: {
            changes: {
              ...change(what, old.price ?? null),
              ...(old.nameBn !== nameBn ? { nameFrom: old.nameBn, nameTo: nameBn } : {}),
            },
          },
        },
      );
      if (!res.matchedCount) throw new DistributionError("CHANGED");
      targetId = old._id;
    }
  } catch (e) {
    if (isDuplicateKey(e)) throw new DistributionError("LINK_TAKEN");
    throw e;
  }
  await audit(ctx, targetId, { academicYearId, classLevel, priceFrom: old?.price ?? null, priceTo: price, active });
  return true;
}

export async function moveDistributionPrice(ctx: AppContext, input: { id: string; up: boolean }): Promise<boolean> {
  distributionWriter(ctx);
  const row = await reachedRow(await priceReach(ctx), input.id);
  const list = await DistributionPrice.find({ academicYearId: row.academicYearId, classLevel: row.classLevel })
    .sort({ order: 1, _id: 1 })
    .select("order")
    .lean();
  const from = list.findIndex((r) => String(r._id) === String(row._id));
  const to = input.up ? from - 1 : from + 1;
  if (from < 0 || to < 0 || to >= list.length) return true;
  [list[from], list[to]] = [list[to], list[from]];
  await DistributionPrice.bulkWrite(
    list.flatMap((r, i) =>
      r.order === i + 1 ? [] : [{ updateOne: { filter: { _id: r._id }, update: { $set: { order: i + 1 } } } }],
    ),
  );
  await audit(ctx, row._id, { classLevel: row.classLevel, up: input.up });
  return true;
}

export async function deleteDistributionPrice(ctx: AppContext, input: { id: string }): Promise<boolean> {
  distributionWriter(ctx);
  const row = await reachedRow(await priceReach(ctx), input.id);
  const res = await DistributionPrice.deleteOne({ _id: row._id, used: { $ne: true } });
  if (!res.deletedCount) {
    throw new DistributionError((await DistributionPrice.exists({ _id: row._id })) ? "PRICE_USED" : "NO_PRICE_ROW");
  }
  await audit(ctx, row._id, { classLevel: row.classLevel, deleted: true, price: row.price ?? null });
  return true;
}

/** Every class and row of a year into the next one; returns the next year's id. */
export async function copyDistributionPrices(ctx: AppContext, input: { fromYearId: string }): Promise<string> {
  const writer = distributionWriter(ctx);
  const fromYearId = reachedYear(await priceReach(ctx), input.fromYearId);
  const from = await AcademicYear.findById(fromYearId).lean<IAcademicYear>();
  const next = from ? await yearAfter(from) : null;
  if (!next) throw new DistributionError("NO_NEXT_YEAR");
  if (await DistributionPrice.exists({ academicYearId: next._id })) throw new DistributionError("NEXT_HAS_PRICES");
  const rows = await DistributionPrice.find({ academicYearId: fromYearId }).select("-changes").lean<IDistributionPrice[]>();
  if (!rows.length) throw new DistributionError("NOTHING_TO_COPY");

  const at = new Date();
  try {
    // Unordered: when two copies run at once, every row still arrives exactly once.
    await DistributionPrice.insertMany(
      rows.map((r) => ({
        academicYearId: next._id,
        classLevel: r.classLevel,
        nameBn: r.nameBn,
        price: r.price ?? null,
        ...(r.itemKey ? { itemKey: r.itemKey } : {}),
        countForChild: r.countForChild,
        order: r.order,
        active: r.active,
        copiedFromId: r._id,
        changes: [{ at, byUserId: writer.userId, what: ["COPIED"], priceFrom: r.price ?? null, priceTo: r.price ?? null }],
      })),
      { ordered: false },
    );
  } catch (e) {
    if (isDuplicateKey(e)) throw new DistributionError("NEXT_HAS_PRICES");
    throw e;
  }
  await audit(ctx, next._id, { fromYearId, toYearId: String(next._id), count: rows.length });
  return String(next._id);
}

/** The linked row in force, marked used in the same step so it cannot be deleted under the hand-over. */
export async function takePriceForGiving(
  academicYearId: Types.ObjectId,
  classLevel: number,
  itemKey: string,
): Promise<{ _id: Types.ObjectId; price: number | null } | null> {
  const row = await DistributionPrice.findOneAndUpdate(
    { academicYearId, classLevel, itemKey, active: true },
    { $set: { used: true } },
    { new: true },
  )
    .select("price")
    .lean();
  return row ? { _id: row._id, price: row.price ?? null } : null;
}
