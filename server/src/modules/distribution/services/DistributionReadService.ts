/**
 * The five distribution reads. Every list is built from a fixed number of queries (none per child).
 * An inactive item counts nowhere: no planned, no missing. Its account line stays while the stock is not 0.
 */
import { isValidObjectId, Types } from "mongoose";
import type { AppContext } from "../../../context";
import { pageOf, type Page } from "../../../lib/paging";
import { ForbiddenError } from "../../../middleware/authz";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { Class } from "../../foundation/models/Class";
import { Section } from "../../foundation/models/Section";
import { Student } from "../../foundation/models/Student";
import { User } from "../../foundation/models/User";
import { DistributionChildRecord, type IDistributionChildRecord } from "../models/DistributionChildRecord";
import { DistributionHandover } from "../models/DistributionHandover";
import type { IDistributionPlan } from "../models/DistributionPlan";
import { DistributionSectionPlan } from "../models/DistributionSectionPlan";
import { DistributionPrice } from "../models/DistributionPrice";
import { amountOf, cellOf, compareSchoolId, sumAmounts, type AmountRow } from "../distributionMath";
import { DistributionError } from "../distributionText";
import type {
  DistributionAccount, DistributionAccountLine, DistributionAmount, DistributionCell, DistributionChild, DistributionItem,
  DistributionLeftChild,
  DistributionItemTotal, DistributionMissingRow, DistributionOverview, DistributionSectionView,
} from "../types";
import {
  assertDistributionRead, assertDistributionWrite, currentDistributionPlan, distributionSectionIds, holds,
  loadDistributionSection, requireDistributionPlan,
} from "./distributionScope";

export interface DistributionMissingArgs {
  sectionId?: string | null;
  itemKey?: string | null;
  page?: number | null;
  pageSize?: number | null;
}

// --- Shared loaders ---------------------------------------------------------

const itemsOf = (plan: IDistributionPlan): DistributionItem[] =>
  plan.items
    .map((i) => ({ key: i.key, nameBn: i.nameBn, order: i.order, active: i.active }))
    .sort((a, b) => a.order - b.order);

const activeItemsOf = (plan: IDistributionPlan): DistributionItem[] => itemsOf(plan).filter((i) => i.active);

interface SectionInfo { id: string; classLevel: number; code: string; nameBn: string; classTeacherId: string | null }

/** Sections with their class level, ordered by level, then code. */
async function sectionInfos(ids: readonly string[]): Promise<SectionInfo[]> {
  const sections = await Section.find({ _id: { $in: ids } }).select("classId code nameBn classTeacherId").lean();
  const classes = await Class.find({ _id: { $in: sections.map((s) => s.classId) } }).select("level").lean();
  const levels = new Map(classes.map((c) => [String(c._id), c.level as number]));
  return sections
    .map((s) => ({
      id: String(s._id),
      classLevel: levels.get(String(s.classId)) ?? 0,
      code: s.code,
      nameBn: s.nameBn,
      classTeacherId: s.classTeacherId ? String(s.classTeacherId) : null,
    }))
    .sort((a, b) => a.classLevel - b.classLevel || a.code.localeCompare(b.code, "en", { numeric: true }));
}

async function userNames(ids: ReadonlyArray<string | null>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (!wanted.length) return new Map();
  const users = await User.find({ _id: { $in: wanted } }).select("name").lean();
  return new Map(users.map((u) => [String(u._id), u.name]));
}

interface ChildInfo {
  studentId: string;
  schoolId: string;
  name: string;
  sectionId: string;
  arabicBook: string | null;
  cells: DistributionCell[];
}

/**
 * The active children of these sections (in school-ID order), each with one cell per active item,
 * and the section rows of the plan (numbers, chosen teacher).
 */
async function loadChildren(plan: IDistributionPlan, sectionIds: readonly string[]) {
  const [students, sectionPlans] = await Promise.all([
    Student.find({ sectionId: { $in: sectionIds }, active: true }).select("schoolId name nameBn sectionId").lean(),
    DistributionSectionPlan.find({ planId: plan._id, sectionId: { $in: sectionIds } }).lean(),
  ]);
  const records = await DistributionChildRecord.find({ planId: plan._id, studentId: { $in: students.map((s) => s._id) } })
    .select("studentId overrides given arabicBook")
    .lean();
  const recordOf = new Map(records.map((r) => [String(r.studentId), r]));
  const planOf = new Map(sectionPlans.map((p) => [String(p.sectionId), p]));
  const items = activeItemsOf(plan);

  const children: ChildInfo[] = students
    .map((s) => {
      const sectionId = String(s.sectionId);
      const rec = recordOf.get(String(s._id));
      return {
        studentId: String(s._id),
        schoolId: s.schoolId,
        name: s.nameBn || s.name,
        sectionId,
        arabicBook: rec?.arabicBook ?? null,
        cells: items.map((i) => cellOf(i.key, planOf.get(sectionId)?.numbers, rec)),
      };
    })
    .sort((a, b) => compareSchoolId(a.schoolId, b.schoolId));

  return { children, planOf };
}

/** Children of this section who have left the school with a total that is not 0. They count nowhere else. */
async function loadLeftChildren(plan: IDistributionPlan, sectionId: string): Promise<DistributionLeftChild[]> {
  const students = await Student.find({ sectionId, active: false }).select("schoolId name nameBn").lean();
  const records = await DistributionChildRecord.find({ planId: plan._id, studentId: { $in: students.map((s) => s._id) } })
    .select("studentId given")
    .lean();
  const holding = new Set(
    records.filter((r) => Object.values(r.given ?? {}).some((n) => n !== 0)).map((r) => String(r.studentId)),
  );
  return students
    .filter((s) => holding.has(String(s._id)))
    .map((s) => ({ studentId: String(s._id), schoolId: s.schoolId, name: s.nameBn || s.name }))
    .sort((a, b) => compareSchoolId(a.schoolId, b.schoolId));
}

function totalsOf(items: DistributionItem[], children: ChildInfo[]): DistributionItemTotal[] {
  return items.map((item, i) => {
    const total = { itemKey: item.key, planned: 0, given: 0, missing: 0 };
    for (const child of children) {
      total.planned += child.cells[i].planned;
      total.given += child.cells[i].given;
      total.missing += child.cells[i].missing;
    }
    return total;
  });
}

const sum = (rows: DistributionItemTotal[], field: "planned" | "given" | "missing"): number =>
  rows.reduce((n, r) => n + r[field], 0);

/** The price rows of the plan's year, every class (a moved child keeps rows of the old one). */
const priceRows = (plan: IDistributionPlan) =>
  DistributionPrice.find({ academicYearId: plan.academicYearId })
    .select("classLevel itemKey price countForChild active")
    .lean<AmountRow[]>();

/** The sum of the child pages of the section's active children. */
async function sectionAmount(plan: IDistributionPlan, id: string, classLevel: number): Promise<DistributionAmount | null> {
  const rows = await priceRows(plan);
  if (!rows.length) return null;
  const { children } = await loadChildren(plan, [id]);
  const records = await DistributionChildRecord.find({ planId: plan._id, studentId: { $in: children.map((c) => c.studentId) } })
    .select("studentId entries")
    .lean();
  const entriesOf = new Map(records.map((r) => [String(r.studentId), r.entries]));
  return sumAmounts(children.map((c) => amountOf(entriesOf.get(c.studentId) ?? [], c.cells, rows, classLevel)));
}

// --- Reads ------------------------------------------------------------------

export async function distributionOverview(ctx: AppContext): Promise<DistributionOverview | null> {
  const plan = await currentDistributionPlan();
  if (!plan) return null;
  const ids = await distributionSectionIds(ctx, plan);
  const [year, sections, { children, planOf }, waiting] = await Promise.all([
    AcademicYear.findById(plan.academicYearId).select("label").lean(),
    sectionInfos(ids),
    loadChildren(plan, ids),
    DistributionHandover.find({ planId: plan._id, sectionId: { $in: ids }, status: "SENT" })
      .select("sectionId kind")
      .lean(),
  ]);
  const teacherOf = (s: SectionInfo): string | null => {
    const chosen = planOf.get(s.id)?.responsibleTeacherId;
    return chosen ? String(chosen) : s.classTeacherId;
  };
  const names = await userNames(sections.map(teacherOf));
  const items = activeItemsOf(plan);

  return {
    planId: String(plan._id),
    academicYearId: String(plan.academicYearId),
    yearLabel: year?.label ?? "",
    items: itemsOf(plan),
    totals: totalsOf(items, children),
    sections: sections.map((s) => {
      const mine = children.filter((c) => c.sectionId === s.id);
      const totals = totalsOf(items, mine);
      const teacherId = teacherOf(s);
      const sent = waiting.filter((h) => String(h.sectionId) === s.id);
      return {
        sectionId: s.id,
        classLevel: s.classLevel,
        sectionNameBn: s.nameBn,
        teacherId,
        teacherName: teacherId ? names.get(teacherId) ?? null : null,
        childCount: mine.length,
        totals,
        planned: sum(totals, "planned"),
        given: sum(totals, "given"),
        missing: sum(totals, "missing"),
        childrenMissing: mine.filter((c) => c.cells.some((cell) => cell.missing > 0)).length,
        waitingToReceive: sent.filter((h) => h.kind === "OUT").length,
        waitingReturns: sent.filter((h) => h.kind === "BACK").length,
      };
    }),
  };
}

/** Whether the buttons should work: the caller's reach, and never while viewing as another person. */
async function canWriteSection(ctx: AppContext, plan: IDistributionPlan, sectionId: string): Promise<boolean> {
  if (ctx.auth?.impersonatorId) return false;
  try {
    await assertDistributionWrite(ctx, plan, sectionId);
    return true;
  } catch (e) {
    if (e instanceof ForbiddenError) return false;
    throw e;
  }
}

/** The plan and an active section of its year that the caller may read. */
async function readableSection(ctx: AppContext, sectionId: string) {
  const plan = await requireDistributionPlan();
  const { section, classLevel } = await loadDistributionSection(plan, sectionId);
  const id = String(section._id);
  await assertDistributionRead(ctx, plan, id);
  return { plan, section, classLevel, id };
}

export async function distributionSection(ctx: AppContext, sectionId: string): Promise<DistributionSectionView> {
  const { plan, section, classLevel, id } = await readableSection(ctx, sectionId);
  const [{ children, planOf }, leftChildren, canWrite] = await Promise.all([
    loadChildren(plan, [id]),
    loadLeftChildren(plan, id),
    canWriteSection(ctx, plan, id),
  ]);
  const sectionPlan = planOf.get(id);
  const chosen = sectionPlan?.responsibleTeacherId ? String(sectionPlan.responsibleTeacherId) : null;
  const inEffect = chosen ?? (section.classTeacherId ? String(section.classTeacherId) : null);
  const names = await userNames([inEffect]);
  const items = activeItemsOf(plan);

  return {
    sectionId: id,
    classLevel,
    sectionNameBn: section.nameBn,
    teacherId: chosen,
    teacherName: inEffect ? names.get(inEffect) ?? null : null,
    items,
    numbers: items.map((i) => ({ itemKey: i.key, qty: cellOf(i.key, sectionPlan?.numbers, null).planned })),
    children: children.map(({ sectionId: _sectionId, ...row }) => row),
    leftChildren,
    canWrite,
  };
}

/** One line per active item, and per switched-off item of which the stock is not 0. No right is checked here. */
export async function distributionAccountLines(plan: IDistributionPlan, id: string): Promise<DistributionAccountLine[]> {
  const sid = new Types.ObjectId(id);
  const [{ children }, handovers, given] = await Promise.all([
    loadChildren(plan, [id]),
    // One query, so a hand-over being confirmed right now is counted as waiting or as taken, never both.
    DistributionHandover.find({ planId: plan._id, sectionId: sid, status: { $in: ["SENT", "CONFIRMED"] } })
      .select("kind status lines")
      .lean(),
    // By the entry's section: includes children who have since moved or left.
    DistributionChildRecord.aggregate<{ _id: string; qty: number }>([
      { $match: { planId: plan._id, "entries.sectionId": sid } },
      { $unwind: "$entries" },
      { $match: { "entries.sectionId": sid } },
      { $group: { _id: "$entries.itemKey", qty: { $sum: "$entries.qty" } } },
    ]),
  ]);
  const givenOf = new Map(given.map((g) => [g._id, g.qty]));
  const missingOf = new Map(totalsOf(activeItemsOf(plan), children).map((t) => [t.itemKey, t.missing]));

  return itemsOf(plan).flatMap((item) => {
    let taken = 0;
    let waiting = 0;
    let returned = 0;
    let returnWaiting = 0;
    for (const h of handovers) {
      for (const line of h.lines) {
        if (line.itemKey !== item.key) continue;
        if (h.status === "SENT") {
          if (h.kind === "OUT") waiting += line.qty;
          else returnWaiting += line.qty;
        } else if (h.kind === "OUT") taken += line.confirmedQty ?? 0;
        else returned += line.confirmedQty ?? 0;
      }
    }
    const handed = givenOf.get(item.key) ?? 0;
    const left = taken - handed - returned - returnWaiting;
    const needed = Math.max(0, (missingOf.get(item.key) ?? 0) - Math.max(0, left) - waiting);
    if (!item.active && left === 0) return [];
    return [{ itemKey: item.key, needed, taken, waiting, given: handed, returned, returnWaiting, left }];
  });
}

export async function distributionAccount(ctx: AppContext, sectionId: string): Promise<DistributionAccount> {
  const { plan, id, classLevel } = await readableSection(ctx, sectionId);
  const [lines, amount] = await Promise.all([
    distributionAccountLines(plan, id),
    holds(ctx, "distribution:view_all") ? sectionAmount(plan, id, classLevel) : null,
  ]);

  // All item names: the hand-over history may name an item that has since been taken off the list.
  return { sectionId: id, items: itemsOf(plan), lines, amount };
}

export async function distributionMissingPage(
  ctx: AppContext,
  args: DistributionMissingArgs,
): Promise<Page<DistributionMissingRow>> {
  const plan = await requireDistributionPlan();
  const items = activeItemsOf(plan);
  if (args.itemKey && !items.some((i) => i.key === args.itemKey)) throw new DistributionError("NO_ITEM");
  const ids = args.sectionId
    ? [(await readableSection(ctx, args.sectionId)).id]
    : await distributionSectionIds(ctx, plan);
  const [sections, { children }] = await Promise.all([sectionInfos(ids), loadChildren(plan, ids)]);

  const rows: DistributionMissingRow[] = [];
  for (const s of sections) {
    for (const child of children) {
      if (child.sectionId !== s.id) continue;
      for (const cell of child.cells) {
        if (cell.missing <= 0 || (args.itemKey && cell.itemKey !== args.itemKey)) continue;
        rows.push({
          studentId: child.studentId,
          schoolId: child.schoolId,
          name: child.name,
          sectionId: s.id,
          classLevel: s.classLevel,
          sectionNameBn: s.nameBn,
          itemKey: cell.itemKey,
          planned: cell.planned,
          given: cell.given,
          missing: cell.missing,
        });
      }
    }
  }
  return pageOf(rows, args);
}

export async function distributionChild(ctx: AppContext, studentId: string): Promise<DistributionChild> {
  const plan = await requireDistributionPlan();
  if (!studentId || !isValidObjectId(studentId)) throw new DistributionError("BAD_ID");
  const student = await Student.findById(studentId).select("schoolId name nameBn sectionId active").lean();
  if (!student) throw new DistributionError("NO_STUDENT");
  // Access follows the child's current section.
  const { classLevel, section, id } = await readableSection(ctx, String(student.sectionId));

  const [record, sectionPlan, canWrite, rows] = await Promise.all([
    DistributionChildRecord.findOne({ planId: plan._id, studentId: student._id }).lean<IDistributionChildRecord>(),
    DistributionSectionPlan.findOne({ planId: plan._id, sectionId: id }).lean(),
    canWriteSection(ctx, plan, id),
    priceRows(plan),
  ]);
  const entries = record?.entries ?? [];
  const [names, entrySections] = await Promise.all([
    userNames(entries.map((e) => String(e.byUserId))),
    sectionInfos([...new Set(entries.map((e) => String(e.sectionId)))]),
  ]);
  const sectionOf = new Map(entrySections.map((s) => [s.id, s]));
  const items = itemsOf(plan);

  const cells: DistributionCell[] = [];
  for (const item of items) {
    const cell = cellOf(item.key, sectionPlan?.numbers, record);
    if (!student.active) cell.missing = 0; // who has left misses nothing
    if (item.active) cells.push(cell);
    // Off the list: what the child already has stays visible, nothing is planned or missing.
    else if (cell.given > 0) cells.push({ ...cell, planned: 0, missing: 0, exception: false });
  }

  return {
    studentId: String(student._id),
    schoolId: student.schoolId,
    name: student.nameBn || student.name,
    sectionId: id,
    classLevel,
    sectionNameBn: section.nameBn,
    arabicBook: record?.arabicBook ?? null,
    active: student.active,
    items,
    cells,
    // Pushed in order of saving, so reversed = newest first.
    entries: [...entries].reverse().map((e) => {
      const at = sectionOf.get(String(e.sectionId));
      return {
        id: String(e._id),
        itemKey: e.itemKey,
        kind: e.kind,
        qty: e.qty,
        totalAfter: e.totalAfter,
        byName: names.get(String(e.byUserId)) ?? "",
        at: new Date(e.at).toISOString(),
        classLevel: at?.classLevel ?? null,
        sectionNameBn: at?.nameBn ?? null,
        arabicBook: e.arabicBook ?? null,
        reasonBn: e.reasonBn ?? null,
      };
    }),
    canWrite,
    amount: amountOf(entries, cells, rows, classLevel),
  };
}
