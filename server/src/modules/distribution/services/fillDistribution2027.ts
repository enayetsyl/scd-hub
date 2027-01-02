/**
 * The one-off 2027 fill and its undo (scripts/fill-distribution-2027.ts). Dry run unless `apply`.
 * Reports hold counts only, never names or school IDs; only a refusal names the IDs that caused it.
 */
import { randomBytes } from "crypto";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { Class } from "../../foundation/models/Class";
import { Section } from "../../foundation/models/Section";
import { Student } from "../../foundation/models/Student";
import { writeAudit } from "../../platform/services/AuditService";
import { DistributionPlan } from "../models/DistributionPlan";
import { DistributionSectionPlan } from "../models/DistributionSectionPlan";
import { DistributionChildRecord } from "../models/DistributionChildRecord";
import { DistributionHandover } from "../models/DistributionHandover";
import { plannedOf } from "../distributionMath";
import { FILL_YEAR, ITEMS_2027, NUMBERS_2027, newChildOverrides } from "../distributionRules2027";

/** The script stops; nothing was written unless the message says otherwise. */
export class FillStop extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FillStop";
  }
}

export interface FillSection { classLevel: number; code: string; children: number; hasClassTeacher: boolean }
export interface FillReport {
  /** "dry" = nothing written; "applied" = written now; "exists" = an earlier run had already written. */
  status: "dry" | "applied" | "exists";
  runId: string | null;
  sections: FillSection[];
  childCount: number;
  newCount: number;
  totals: Record<string, number>;
  sum: number;
  /** Read-back differences (empty = the database matches). Not checked on a dry run. */
  problems: string[];
}

interface Expected {
  academicYearId: unknown;
  sections: (FillSection & { id: string; numbers: Record<string, number> })[];
  newChildren: { studentId: string; overrides: Record<string, number> }[];
  childCount: number;
  totals: Record<string, number>;
}

const sumOf = (totals: Record<string, number>): number => Object.values(totals).reduce((a, b) => a + b, 0);

async function expected(newSchoolIds: string[]): Promise<Expected> {
  const year = await AcademicYear.findOne({ current: true }).lean();
  if (!year || year.endDate.getUTCFullYear() !== FILL_YEAR) {
    throw new FillStop(`the current academic year is not ${FILL_YEAR}`);
  }
  const classes = await Class.find({ academicYearId: year._id }).select("level").lean();
  const levelOf = new Map(classes.map((c) => [String(c._id), c.level as number]));
  const rows = await Section.find({ classId: { $in: classes.map((c) => c._id) }, active: true })
    .select("classId code classTeacherId")
    .lean();
  if (rows.length === 0) throw new FillStop("the current year has no active section");
  const children = await Student.find({ sectionId: { $in: rows.map((s) => s._id) }, active: true })
    .select("schoolId sectionId")
    .lean();

  const sections = rows
    .map((s) => {
      const classLevel = levelOf.get(String(s.classId))!;
      const numbers = NUMBERS_2027[classLevel];
      if (!numbers) throw new FillStop(`no rule for class level ${classLevel}`);
      return {
        id: String(s._id),
        classLevel,
        code: s.code,
        hasClassTeacher: !!s.classTeacherId,
        children: children.filter((c) => String(c.sectionId) === String(s._id)).length,
        numbers: { ...numbers } as Record<string, number>,
      };
    })
    .sort((a, b) => a.classLevel - b.classLevel || a.code.localeCompare(b.code));

  const ids = newSchoolIds.map((i) => String(i).trim());
  if (new Set(ids).size !== ids.length) throw new FillStop("a school ID is listed twice in the new-children file");
  const bySchoolId = new Map(children.map((c) => [String(c.schoolId), c]));
  const unknown = ids.filter((i) => !bySchoolId.has(i));
  if (unknown.length > 0) {
    throw new FillStop(`unknown or inactive school ID (or not in a section of this year): ${unknown.join(", ")}`);
  }

  const sectionById = new Map(sections.map((s) => [s.id, s]));
  const newChildren = ids.map((i) => {
    const child = bySchoolId.get(i)!;
    const { classLevel } = sectionById.get(String(child.sectionId))!;
    return { studentId: String(child._id), overrides: { ...newChildOverrides(classLevel) } as Record<string, number> };
  });

  const overridesOf = new Map(newChildren.map((c) => [c.studentId, c.overrides]));
  const totals: Record<string, number> = {};
  for (const { key } of ITEMS_2027) {
    totals[key] = children.reduce(
      (n, c) => n + plannedOf(key, sectionById.get(String(c.sectionId))!.numbers, overridesOf.get(String(c._id))),
      0,
    );
  }
  return { academicYearId: year._id, sections, newChildren, childCount: children.length, totals };
}

/** Count again from what the database now holds and compare with what was expected. */
async function readBack(planId: unknown, want: Expected): Promise<string[]> {
  const problems: string[] = [];
  const plan = await DistributionPlan.findById(planId).lean();
  if (!plan) return ["the plan is missing"];
  const [sectionRows, records, children] = await Promise.all([
    DistributionSectionPlan.find({ planId }).lean(),
    DistributionChildRecord.find({ planId }).select("studentId overrides").lean(),
    Student.find({ sectionId: { $in: want.sections.map((s) => s.id) }, active: true }).select("sectionId").lean(),
  ]);
  const numbers = new Map(sectionRows.map((r) => [String(r.sectionId), r.numbers]));
  const overrides = new Map(records.map((r) => [String(r.studentId), r.overrides]));
  const missing = want.sections.filter((s) => !numbers.has(s.id)).length;
  if (missing > 0) problems.push(`${missing} section(s) have no numbers`);
  for (const { key } of ITEMS_2027) {
    if (!plan.items.some((i) => i.key === key)) problems.push(`item ${key} is missing`);
    const got = children.reduce(
      (n, c) => n + plannedOf(key, numbers.get(String(c.sectionId)), overrides.get(String(c._id))),
      0,
    );
    if (got !== want.totals[key]) problems.push(`item ${key}: database ${got}, expected ${want.totals[key]}`);
  }
  return problems;
}

export async function fillDistribution2027(args: {
  newSchoolIds: string[];
  apply: boolean;
  actorId: string;
}): Promise<FillReport> {
  const want = await expected(args.newSchoolIds);
  const report: FillReport = {
    status: "dry",
    runId: null,
    sections: want.sections.map(({ classLevel, code, children, hasClassTeacher }) => ({ classLevel, code, children, hasClassTeacher })),
    childCount: want.childCount,
    newCount: want.newChildren.length,
    totals: want.totals,
    sum: sumOf(want.totals),
    problems: [],
  };

  const existing = await DistributionPlan.findOne({ academicYearId: want.academicYearId }).lean();
  if (existing) {
    if (!existing.fillRunId) throw new FillStop("this year already has a plan that this script did not make");
    // Never rewrite: the office may have changed numbers since. Only report how it differs.
    return { ...report, status: "exists", runId: existing.fillRunId, problems: await readBack(existing._id, want) };
  }
  if (!args.apply) return report;

  // The unique indexes are what stops two runs at once; make sure they exist before writing.
  await Promise.all([DistributionPlan.init(), DistributionSectionPlan.init(), DistributionChildRecord.init()]);
  const runId = `fill2027-${randomBytes(6).toString("hex")}`;
  const plan = await DistributionPlan.create({
    academicYearId: want.academicYearId,
    items: ITEMS_2027.map((i, n) => ({ key: i.key, nameBn: i.nameBn, order: n + 1, active: true })),
    fillRunId: runId,
    createdById: args.actorId,
  });
  try {
    await DistributionSectionPlan.insertMany(
      want.sections.map((s) => ({ planId: plan._id, sectionId: s.id, numbers: s.numbers, fillRunId: runId })),
    );
    await DistributionChildRecord.insertMany(
      want.newChildren.map((c) => ({ planId: plan._id, studentId: c.studentId, overrides: c.overrides, fillRunId: runId })),
    );
  } catch (e) {
    throw new FillStop(`the fill stopped half way; run UNDO=${runId} APPLY=1 and try again. ${(e as Error).message}`);
  }
  await writeAudit({
    eventKind: "DISTRIBUTION_PLAN_CHANGED",
    actorId: args.actorId,
    targetKind: "DistributionPlan",
    targetId: plan._id,
    meta: { runId, sections: want.sections.length, exceptions: want.newChildren.length },
  });
  return { ...report, status: "applied", runId, problems: await readBack(plan._id, want) };
}

export interface UndoReport { applied: boolean; plans: number; sections: number; children: number }

/** Delete what one fill run made. Refused once anything was given or handed over. */
export async function undoDistribution2027(args: { runId: string; apply: boolean }): Promise<UndoReport> {
  const plan = args.runId ? await DistributionPlan.findOne({ fillRunId: args.runId }).lean() : null;
  if (!plan) throw new FillStop("no plan was made by this run");
  const planId = plan._id;
  const used = async (): Promise<boolean> =>
    !!(await DistributionChildRecord.exists({ planId, "entries.0": { $exists: true } })) ||
    !!(await DistributionHandover.exists({ planId }));
  const refuse = () =>
    new FillStop("undo refused: something was already given or handed over. Put wrong numbers right on the setup page.");
  if (await used()) throw refuse();

  const ofRun = { planId, fillRunId: args.runId };
  // A child row holding an entry is never deleted, whatever happens meanwhile.
  const childRows = { ...ofRun, "entries.0": { $exists: false } };
  if (!args.apply) {
    return {
      applied: false,
      plans: 1,
      sections: await DistributionSectionPlan.countDocuments(ofRun),
      children: await DistributionChildRecord.countDocuments(childRows),
    };
  }
  // Plan first, so no new giving can start; if one slipped in, put the plan back.
  await DistributionPlan.deleteOne({ _id: planId });
  if (await used()) {
    await DistributionPlan.collection.insertOne(plan);
    throw refuse();
  }
  const children = await DistributionChildRecord.deleteMany(childRows);
  const sections = await DistributionSectionPlan.deleteMany(ofRun);
  return { applied: true, plans: 1, sections: sections.deletedCount, children: children.deletedCount };
}
