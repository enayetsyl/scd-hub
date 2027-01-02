/**
 * Giving items to children and putting a wrong number right.
 * Entry and total change in ONE conditional update of ONE child document, so a double tap or two people
 * at once can never count a thing twice. No transaction is needed. Entries are only ever pushed.
 */
import { Types, isValidObjectId } from "mongoose";
import type { AppContext } from "../../../context";
import { writeAudit } from "../../platform/services/AuditService";
import { Student } from "../../foundation/models/Student";
import {
  DistributionChildRecord,
  type IDistributionChildRecord,
  type IDistributionEntry,
} from "../models/DistributionChildRecord";
import { DistributionSectionPlan } from "../models/DistributionSectionPlan";
import type { IDistributionPlan } from "../models/DistributionPlan";
import { DistributionError } from "../distributionText";
import { plannedOf } from "../distributionMath";
import { ARABIC_BOOKS, MAX_CHILD_QTY, MAX_ENTRIES, type DistributionGiveConflict, type DistributionGiveResult } from "../types";
import {
  assertDistributionWrite,
  distributionWriter,
  loadDistributionSection,
  requireDistributionPlan,
} from "./distributionScope";
import { takePriceForGiving } from "./DistributionPriceService";

export interface GiveDistributionInput {
  sectionId: string;
  itemKey: string;
  rows: { studentId: string; qty: number; givenBefore: number }[];
  clientKey: string;
}
export interface CorrectDistributionInput {
  studentId: string;
  itemKey: string;
  newTotal: number;
  givenBefore: number;
  reasonBn: string;
  clientKey: string;
}
export interface ArabicBookInput { studentId: string; book?: string | null }

const MAX_ROWS = 60;

const isCount = (n: number, min: number, max: number): boolean => Number.isInteger(n) && n >= min && n <= max;

function assertClientKey(key: string): void {
  if (typeof key !== "string" || key.length < 8 || key.length > 100) throw new DistributionError("BAD_KEY");
}

const givenOf = (rec: IDistributionChildRecord | null, itemKey: string): number => rec?.given?.[itemKey] ?? 0;

const hasEntry = (rec: IDistributionChildRecord | null, clientKey: string, itemKey: string): boolean =>
  !!rec?.entries.some((e) => e.clientKey === clientKey && e.itemKey === itemKey);

const recordOf = (plan: IDistributionPlan, studentId: string) =>
  DistributionChildRecord.findOne({ planId: plan._id, studentId }).lean<IDistributionChildRecord>();

const isDuplicateKey = (e: unknown): boolean => {
  const err = e as { code?: number; writeErrors?: { code?: number; err?: { code?: number } }[] };
  if (err?.writeErrors?.length) return err.writeErrors.every((w) => (w.code ?? w.err?.code) === 11000);
  return err?.code === 11000;
};

async function ensureRecords(plan: IDistributionPlan, studentIds: string[]): Promise<void> {
  if (!studentIds.length) return;
  try {
    await DistributionChildRecord.bulkWrite(
      studentIds.map((id) => {
        const key = { planId: plan._id, studentId: new Types.ObjectId(id) };
        return { updateOne: { filter: key, update: { $setOnInsert: key }, upsert: true } };
      }),
      { ordered: false },
    );
  } catch (e) {
    if (!isDuplicateKey(e)) throw e; // someone else made the record first
  }
}

/** The one write: pushes the entry only if the total is still `givenBefore` and this save is not there yet. */
async function pushEntry(
  plan: IDistributionPlan,
  studentId: string,
  givenBefore: number,
  entry: IDistributionEntry,
): Promise<"SAVED" | "ALREADY" | "CHANGED"> {
  const k = entry.itemKey;
  const res = await DistributionChildRecord.updateOne(
    {
      planId: plan._id,
      studentId,
      [`given.${k}`]: givenBefore === 0 ? { $in: [null, 0] } : givenBefore,
      entries: { $not: { $elemMatch: { clientKey: entry.clientKey, itemKey: k } } },
      [`entries.${MAX_ENTRIES - 1}`]: { $exists: false },
    },
    { $push: { entries: entry }, $inc: { [`given.${k}`]: entry.qty } },
  );
  if (res.modifiedCount) return "SAVED";
  const now = await recordOf(plan, studentId);
  if (hasEntry(now, entry.clientKey, k)) return "ALREADY";
  if ((now?.entries.length ?? 0) >= MAX_ENTRIES) throw new DistributionError("TOO_MANY");
  return "CHANGED";
}

export async function giveDistribution(ctx: AppContext, input: GiveDistributionInput): Promise<DistributionGiveResult> {
  const writer = distributionWriter(ctx);
  const plan = await requireDistributionPlan();
  const { section, classLevel } = await loadDistributionSection(plan, input.sectionId);
  const sectionId = String(section._id);
  await assertDistributionWrite(ctx, plan, sectionId);

  const { itemKey, clientKey, rows } = input;
  if (!plan.items.some((i) => i.key === itemKey && i.active)) throw new DistributionError("NO_ITEM");
  if (!rows.length) throw new DistributionError("NO_ROWS");
  if (rows.length > MAX_ROWS) throw new DistributionError("BAD_ROWS");
  if (rows.some((r) => !isValidObjectId(r.studentId))) throw new DistributionError("BAD_ID");
  const ids = rows.map((r) => String(new Types.ObjectId(r.studentId)));
  if (new Set(ids).size !== ids.length) throw new DistributionError("BAD_ROWS");
  if (rows.some((r) => !isCount(r.qty, 1, MAX_CHILD_QTY) || !isCount(r.givenBefore, 0, Number.MAX_SAFE_INTEGER))) {
    throw new DistributionError("BAD_QTY");
  }
  assertClientKey(clientKey);

  const [students, sectionPlan] = await Promise.all([
    Student.find({ _id: { $in: ids } }).select("sectionId active").lean(),
    DistributionSectionPlan.findOne({ planId: plan._id, sectionId }).select("numbers").lean(),
  ]);
  const here = new Set(
    students.filter((s) => s.active && String(s.sectionId) === sectionId).map((s) => String(s._id)),
  );
  await ensureRecords(plan, ids.filter((id) => here.has(id)));

  let savedCount = 0;
  let savedQty = 0;
  let alreadyCount = 0;
  const conflicts: DistributionGiveConflict[] = [];
  // Read once, only when something is about to be written: the read marks the price row as used.
  let priced: Awaited<ReturnType<typeof takePriceForGiving>> | undefined;
  try {
    for (const [i, row] of rows.entries()) {
      const studentId = ids[i];
      const rec = await recordOf(plan, studentId);
      if (hasEntry(rec, clientKey, itemKey)) {
        alreadyCount++;
        continue;
      }
      const givenNow = givenOf(rec, itemKey);
      if (!here.has(studentId)) {
        conflicts.push({ studentId, reason: "NOT_IN_SECTION", givenNow, planned: 0 });
        continue;
      }
      const planned = plannedOf(itemKey, sectionPlan?.numbers, rec?.overrides);
      if (row.givenBefore !== givenNow) {
        conflicts.push({ studentId, reason: "CHANGED", givenNow, planned });
        continue;
      }
      if (row.givenBefore + row.qty > planned) {
        conflicts.push({ studentId, reason: "OVER", givenNow, planned });
        continue;
      }
      if (priced === undefined) priced = await takePriceForGiving(plan.academicYearId, classLevel, itemKey);
      const outcome = await pushEntry(plan, studentId, row.givenBefore, {
        _id: new Types.ObjectId(),
        itemKey,
        kind: "GIVE",
        qty: row.qty,
        totalAfter: row.givenBefore + row.qty,
        sectionId: section._id,
        byUserId: new Types.ObjectId(writer.userId),
        at: new Date(),
        clientKey,
        ...(itemKey === "arabic" && rec?.arabicBook ? { arabicBook: rec.arabicBook } : {}),
        ...(priced ? { priceRowId: priced._id, price: priced.price } : {}),
      });
      if (outcome === "SAVED") {
        savedCount++;
        savedQty += row.qty;
      } else if (outcome === "ALREADY") alreadyCount++;
      else {
        conflicts.push({ studentId, reason: "CHANGED", givenNow: givenOf(await recordOf(plan, studentId), itemKey), planned });
      }
    }
  } finally {
    // Also when a later row refuses: what was saved must be in the log.
    await writeAudit({
      eventKind: "DISTRIBUTION_GIVEN",
      actorId: writer.userId,
      actorRole: writer.role,
      targetId: sectionId,
      targetKind: "Section",
      meta: { itemKey, children: savedCount, qty: savedQty, already: alreadyCount, conflicts: conflicts.length },
    });
  }
  return { savedCount, alreadyCount, conflicts };
}

/** The child, and the right to write in the section where the child is now. */
async function writableChild(ctx: AppContext, plan: IDistributionPlan, studentId: string) {
  if (!isValidObjectId(studentId)) throw new DistributionError("BAD_ID");
  const student = await Student.findById(studentId).select("sectionId active").lean();
  if (!student) throw new DistributionError("NO_STUDENT");
  const { section, classLevel } = await loadDistributionSection(plan, String(student.sectionId));
  await assertDistributionWrite(ctx, plan, String(section._id));
  return { student, section, classLevel };
}

export async function correctDistribution(ctx: AppContext, input: CorrectDistributionInput): Promise<boolean> {
  const writer = distributionWriter(ctx);
  const plan = await requireDistributionPlan();
  const { student, section, classLevel } = await writableChild(ctx, plan, input.studentId);
  const studentId = String(student._id);

  const { itemKey, newTotal, givenBefore, clientKey } = input;
  const item = plan.items.find((i) => i.key === itemKey);
  if (!item) throw new DistributionError("NO_ITEM");
  assertClientKey(clientKey);
  if (!isCount(newTotal, 0, MAX_CHILD_QTY) || !isCount(givenBefore, 0, Number.MAX_SAFE_INTEGER)) {
    throw new DistributionError("BAD_QTY");
  }
  const reasonBn = (input.reasonBn ?? "").trim();
  if (reasonBn.length < 3 || reasonBn.length > 300) throw new DistributionError("NEED_REASON");

  const rec = await recordOf(plan, studentId);
  if (hasEntry(rec, clientKey, itemKey)) return true;
  const given = givenOf(rec, itemKey);
  // A switched-off item can still be put right, but only where something was given.
  if (!item.active && !rec?.entries.some((e) => e.itemKey === itemKey)) throw new DistributionError("NO_ITEM");
  if (givenBefore !== given) throw new DistributionError("CHANGED");
  if (newTotal === given) throw new DistributionError("NO_CHANGE");

  await ensureRecords(plan, [studentId]);
  // The correction belongs to the account of the section that gave, even if the child has moved since.
  const lastGive = [...(rec?.entries ?? [])].reverse().find((e) => e.kind === "GIVE" && e.itemKey === itemKey);
  // Only what is added gets a price; taking back removes units that already carry theirs.
  const priced = newTotal > given ? await takePriceForGiving(plan.academicYearId, classLevel, itemKey) : null;
  const outcome = await pushEntry(plan, studentId, givenBefore, {
    _id: new Types.ObjectId(),
    itemKey,
    kind: "FIX",
    qty: newTotal - given,
    totalAfter: newTotal,
    sectionId: lastGive?.sectionId ?? section._id,
    byUserId: new Types.ObjectId(writer.userId),
    at: new Date(),
    clientKey,
    reasonBn,
    ...(itemKey === "arabic" && rec?.arabicBook ? { arabicBook: rec.arabicBook } : {}),
    ...(priced ? { priceRowId: priced._id, price: priced.price } : {}),
  });
  if (outcome === "CHANGED") throw new DistributionError("CHANGED");
  if (outcome === "SAVED") {
    await writeAudit({
      eventKind: "DISTRIBUTION_CORRECTED",
      actorId: writer.userId,
      actorRole: writer.role,
      targetId: studentId,
      targetKind: "Student",
      meta: { sectionId: String(lastGive?.sectionId ?? section._id), itemKey, from: given, to: newTotal },
    });
  }
  return true;
}

export async function setDistributionArabicBook(ctx: AppContext, input: ArabicBookInput): Promise<boolean> {
  distributionWriter(ctx);
  const plan = await requireDistributionPlan();
  const { student } = await writableChild(ctx, plan, input.studentId);
  if (!student.active) throw new DistributionError("NO_STUDENT");
  const book = input.book || null;
  if (book && !(ARABIC_BOOKS as readonly string[]).includes(book)) throw new DistributionError("BAD_BOOK");
  await ensureRecords(plan, [String(student._id)]);
  await DistributionChildRecord.updateOne(
    { planId: plan._id, studentId: student._id },
    book ? { $set: { arabicBook: book } } : { $unset: { arabicBook: 1 } },
  );
  return true;
}
