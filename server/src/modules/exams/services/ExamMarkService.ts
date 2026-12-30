/**
 * ExamMarkService — EX-3 mark entry + the CT pull (docs/prd-exams.md §6, D-#377/#378).
 *
 * Two things here carry the weight of the whole module:
 *
 *  1. ENTRY SCALE ≠ COMPONENT SCALE for FINAL. A script marked out of 200 is entered as
 *     200 and converted to the component's /80 or /90 on READ. Storing the converted value
 *     would repeat the source's own mistake — hand-converting in the margin, then copying
 *     the converted number onward with no way back to the original.
 *
 *  2. MISSING IS NOT ZERO. A student with no class-test history pulls blank; a component a
 *     paper does not have is absent, not 0. Both would silently cost a grade band.
 */
import { Types } from "mongoose";
import { convertMark, CT_AGGREGATION_DEFAULT_BEST_N } from "@scd/shared";
import type { ExamComponent, MarkEntryStatus, CtAggregationMode } from "@scd/shared";
import { ExamMark, type IExamMark } from "../models/ExamMark";
import { ExamPaper, type IExamPaper } from "../models/ExamPaper";
import { Exam, type IExam } from "../models/Exam";
import { Section } from "../../foundation/models/Section";
import { resolveSubjectTeacher } from "../../trackers/subjectTeacher";
import { ClassTest } from "../../trackers/models/ClassTest";
import { ClassTestResult } from "../../trackers/models/ClassTestResult";
import { writeAudit } from "../../platform/services/AuditService";
import { ExamError } from "./ExamService";
import { paperStudents, pastExamDay } from "./examClass";
import { questionListsFor } from "./ExamPaperQuestionService";
import { validateParts, isHalfStep, HALF_RULE_BN, type MarkPartInput } from "../examPaperQuestions";
import { effectiveCtAggregation } from "./ExamService";
import { VivaPaper, type IVivaPaper } from "../../viva/models/VivaPaper";
import { vivaChildTotals } from "../../viva/services/VivaService";

/** The scale a component's `rawMark` is ENTERED on.
 *  FINAL is entered against the physical script's own full marks; CT/ADAB are already on
 *  the component scale. Returns null when the paper has no such component (Nursery has no
 *  ADAB; C3 Maths has no CT) — NULL, not 0. */
export function entryScaleFor(paper: Pick<IExamPaper, "components" | "paperFullMarks">, component: ExamComponent): number | null {
  const c = paper.components.find((x) => x.component === component);
  if (!c) return null;
  return component === "FINAL" ? paper.paperFullMarks : c.maxMarks;
}

/** The component-scale value of a stored mark — DERIVED, never stored (D-#85).
 *  ABSENT contributes 0 but is rendered "Ab" by the caller. */
export function componentValueOf(
  mark: Pick<IExamMark, "component" | "status" | "rawMark" | "resolvedRawMark" | "resolvedStatus">,
  paper: Pick<IExamPaper, "components" | "paperFullMarks">,
): number {
  // A resolved divergence (EX-4) always wins over the checker's original figure.
  const status = mark.resolvedStatus ?? mark.status;
  const raw = mark.resolvedRawMark ?? mark.rawMark;
  if (status === "ABSENT" || raw === undefined || raw === null) return 0;

  const comp = paper.components.find((c) => c.component === mark.component);
  if (!comp) return 0;
  if (mark.component !== "FINAL") return raw;
  return convertMark(raw, paper.paperFullMarks, comp.maxMarks);
}

export interface MarkEntryInput {
  studentId: string;
  component: ExamComponent;
  status: MarkEntryStatus;
  rawMark?: number | null;
  /** MK-1: per-question marks (FINAL only). When given, `rawMark` is derived as their sum. */
  parts?: MarkPartInput[] | null;
  overrideReason?: string | null;
}

/** Validate one entry against its paper. Throws with the offending student named. */
function validateEntry(paper: IExamPaper, e: MarkEntryInput): void {
  const scale = entryScaleFor(paper, e.component);
  if (scale === null) {
    throw new ExamError(`এই বিষয়পত্রে ${e.component} অংশ নেই`);
  }
  if (e.status === "ABSENT") {
    if (e.rawMark !== undefined && e.rawMark !== null) {
      throw new ExamError("অনুপস্থিত শিক্ষার্থীর নম্বর দেওয়া যাবে না");
    }
    return;
  }
  if (e.rawMark === undefined || e.rawMark === null) {
    throw new ExamError("উপস্থিত শিক্ষার্থীর নম্বর দিতে হবে");
  }
  if (e.rawMark < 0) throw new ExamError("নম্বর ঋণাত্মক হতে পারে না");
  if (!isHalfStep(e.rawMark)) throw new ExamError(HALF_RULE_BN);
  if (e.rawMark > scale) {
    throw new ExamError(`নম্বর ${scale}-এর বেশি হতে পারে না (দেওয়া হয়েছে ${e.rawMark})`);
  }
}

/** MK-3: a FINAL entry that carries only a total, with the same status and the same figure the row
 *  already holds, changes nothing — the old mark grid re-sends every box, and that must neither
 *  wipe per-question parts nor trip the script-batch gate. */
export function isNoopFinalEntry(
  existing: Pick<IExamMark, "status" | "rawMark"> | null | undefined,
  e: Pick<MarkEntryInput, "component" | "status" | "rawMark" | "parts">,
): boolean {
  if (!existing || e.component !== "FINAL" || e.parts?.length) return false;
  if (e.status !== existing.status) return false;
  if (e.status === "ABSENT") return true;
  return e.rawMark !== undefined && e.rawMark !== null && e.rawMark === existing.rawMark;
}

/** Enter/replace the CHECKER's marks for a paper. Upserts per (student × component). */
export async function enterMarks(
  paperId: string,
  entries: MarkEntryInput[],
  actorId: string,
): Promise<IExamMark[]> {
  const paper = await ExamPaper.findById(paperId);
  if (!paper) throw new ExamError("বিষয়পত্র পাওয়া যায়নি");
  if (paper.tabulatedAt) {
    throw new ExamError("সংকলিত বিষয়পত্রে নম্বর বদলানো যাবে না — আগে পুনরায় খুলতে হবে");
  }

  const rosterIds = new Set(
    // The children of the exam, not of the class today: after the year change they are in another class or gone.
    (await paperStudents(paper, "all")).map((s) => s._id.toString()),
  );

  // MK-1: the question list is loaded once, and only when a caller sends parts.
  const wantsParts = entries.some((e) => e.parts?.length);
  // MK-6: an ARABIC paper's list is per student (their group's scheme), so it is looked up per entry.
  if (wantsParts && entries.some((e) => !Types.ObjectId.isValid(e.studentId))) {
    throw new ExamError("শিক্ষার্থীর পরিচয় সঠিক নয়");
  }
  const lists = wantsParts ? await questionListsFor(paper, entries.map((e) => e.studentId)) : null;

  const written: IExamMark[] = [];
  for (const e of entries) {
    if (!rosterIds.has(e.studentId)) {
      throw new ExamError("শিক্ষার্থী এই শ্রেণির তালিকায় নেই");
    }
    // ORAL comes only from the locked viva paper (applyVivaPull) — never typed into the grid.
    if (e.component === "ORAL") throw new ExamError("মৌখিক নম্বর মৌখিক পরীক্ষার পাতা থেকে আসে — এখানে লেখা যাবে না");
    let parts: MarkPartInput[] = [];
    let rawFromParts: number | undefined;
    if (e.parts?.length) {
      if (e.status === "ABSENT") throw new ExamError("অনুপস্থিত শিক্ষার্থীর নম্বর দেওয়া যাবে না");
      if (e.component !== "FINAL") {
        throw new ExamError("প্রশ্নভিত্তিক নম্বর শুধু চূড়ান্ত পরীক্ষার অংশে দেওয়া যায়");
      }
      try {
        rawFromParts = validateParts(e.parts, lists ? lists.forStudent(e.studentId).questions : []);
      } catch (err) {
        throw new ExamError(err instanceof Error ? err.message : "নম্বর সঠিক নয়");
      }
      if (e.rawMark !== undefined && e.rawMark !== null && e.rawMark !== rawFromParts) {
        throw new ExamError("প্রশ্নভিত্তিক নম্বরের যোগফল মোট নম্বরের সাথে মিলছে না");
      }
      parts = e.parts.map((p) => ({ key: p.key, mark: p.mark }));
    }
    // With parts, the derived sum IS the mark the rest of the entry rules judge.
    validateEntry(paper, rawFromParts !== undefined ? { ...e, rawMark: rawFromParts } : e);

    const key = {
      paperId: paper._id,
      studentId: new Types.ObjectId(e.studentId),
      component: e.component,
    };
    const existing = await ExamMark.findOne(key);
    if (existing && isNoopFinalEntry(existing, e)) {
      written.push(existing);
      continue;
    }
    const patch = {
      examId: paper.examId,
      status: e.status,
      rawMark: e.status === "ABSENT" ? undefined : rawFromParts ?? e.rawMark ?? undefined,
      // ABSENT, or a plain total box, clears any earlier per-question marks.
      parts,
      // A human typing over a pulled value makes it MANUAL again, with a reason.
      source: "MANUAL" as const,
      overrideReason: e.overrideReason ?? undefined,
      enteredBy: new Types.ObjectId(actorId),
      enteredAt: new Date(),
    };
    const row = existing
      ? await ExamMark.findByIdAndUpdate(existing._id, { $set: patch }, { new: true })
      : await ExamMark.create({ ...key, ...patch });
    if (row) written.push(row);
  }

  await writeAudit({
    eventKind: "EXAM_MARKS_ENTERED",
    actorId,
    targetId: paper._id,
    targetKind: "ExamPaper",
    meta: { examId: paper.examId.toString(), count: written.length, subject: paper.subject },
  });
  return written;
}

// ---------------------------------------------------------------------------
// CT pull (D-#378)
// ---------------------------------------------------------------------------

export interface CtProposal {
  studentId: string;
  /** null = the student has NO class-test history for this subject — blank, never 0. */
  value: number | null;
  testsCounted: number;
  mode: CtAggregationMode;
  bestN: number;
}

/** Aggregate a student's class-test PERCENTAGES onto the CT component's scale.
 *  MEAN  = mean of every test in the term.
 *  BEST_N = mean of the best N (fewer than N tests ⇒ mean of what exists — not a penalty). */
export function aggregateCt(
  percentages: readonly number[],
  mode: CtAggregationMode,
  bestN: number,
  componentMax: number,
): number | null {
  if (!percentages.length) return null; // BLANK, never 0.
  const used =
    mode === "BEST_N"
      ? [...percentages].sort((a, b) => b - a).slice(0, Math.max(1, bestN))
      : [...percentages];
  const meanPct = used.reduce((s, p) => s + p, 0) / used.length;
  return convertMark(meanPct, 100, componentMax);
}

/** Build the CT proposals for a paper without writing anything — the entry screen shows
 *  these beside the manual field so the checker can see which rule produced the number. */
export async function proposeCtMarks(paperId: string): Promise<CtProposal[]> {
  const paper = await ExamPaper.findById(paperId);
  if (!paper) throw new ExamError("বিষয়পত্র পাওয়া যায়নি");
  const exam = await Exam.findById(paper.examId);
  if (!exam) throw new ExamError("পরীক্ষা পাওয়া যায়নি");

  const ctMax = entryScaleFor(paper, "CT");
  if (ctMax === null) {
    // Class 3 Maths has no CT component at all (D-#376) — there is nothing to pull.
    throw new ExamError("এই বিষয়পত্রে CT অংশ নেই");
  }

  const { mode, bestN } = effectiveCtAggregation(exam, paper);

  const tests = await ClassTest.find({
    classId: paper.classId,
    subject: paper.subject,
    academicYearId: exam.academicYearId,
  });
  const testById = new Map(tests.map((t) => [t._id.toString(), t]));
  const results = tests.length
    ? await ClassTestResult.find({ testId: { $in: tests.map((t) => t._id) } })
    : [];

  const byStudent = new Map<string, number[]>();
  for (const r of results) {
    // ABSENT rows carry no marks and are excluded from the denominator (the CT-2 rule).
    if (r.status !== "PRESENT" || r.marks === undefined || r.marks === null) continue;
    const test = testById.get(r.testId.toString());
    if (!test || !(test.totalMarks > 0)) continue;
    const pct = (r.marks / test.totalMarks) * 100;
    const list = byStudent.get(r.studentId.toString()) ?? [];
    list.push(pct);
    byStudent.set(r.studentId.toString(), list);
  }

  const roster = await paperStudents(paper, "sat");
  return roster.map((s) => {
    const pcts = byStudent.get(s._id.toString()) ?? [];
    return {
      studentId: s._id.toString(),
      value: aggregateCt(pcts, mode, bestN, ctMax),
      testsCounted: mode === "BEST_N" ? Math.min(pcts.length, bestN) : pcts.length,
      mode,
      bestN,
    };
  });
}

/** Write the proposals as CT marks. Students with no history are SKIPPED, not zeroed. */
export async function applyCtPull(paperId: string, actorId: string): Promise<number> {
  const paper = await ExamPaper.findById(paperId);
  if (!paper) throw new ExamError("বিষয়পত্র পাওয়া যায়নি");
  if (paper.tabulatedAt) throw new ExamError("সংকলিত বিষয়পত্রে নম্বর বদলানো যাবে না");

  const proposals = await proposeCtMarks(paperId);
  let written = 0;
  for (const p of proposals) {
    if (p.value === null) continue; // BLANK stays blank.
    const key = {
      paperId: paper._id,
      studentId: new Types.ObjectId(p.studentId),
      component: "CT" as const,
    };
    const existing = await ExamMark.findOne(key);
    // Never clobber a human's typed value with a pull.
    if (existing && existing.source === "MANUAL") continue;
    const patch = {
      examId: paper.examId,
      status: "PRESENT" as const,
      rawMark: p.value,
      source: "CT_PULL" as const,
      enteredBy: new Types.ObjectId(actorId),
      enteredAt: new Date(),
    };
    if (existing) await ExamMark.findByIdAndUpdate(existing._id, { $set: patch }, { new: true });
    else await ExamMark.create({ ...key, ...patch });
    written++;
  }

  await writeAudit({
    eventKind: "EXAM_CT_PULLED",
    actorId,
    targetId: paper._id,
    targetKind: "ExamPaper",
    meta: { examId: paper.examId.toString(), subject: paper.subject, written, proposed: proposals.length },
  });
  return written;
}

// ---------------------------------------------------------------------------
// Oral (viva) pull — Nursery & KG (owner 18 Dec 2026)
// ---------------------------------------------------------------------------

export interface VivaPullResult {
  /** PRESENT rows written. */
  written: number;
  /** ABSENT rows written. */
  absent: number;
  /** Children with no oral marks at all (not absent) — left blank, never zeroed. */
  blank: number;
  /** Children with some but not all questions marked — NOT written (treated as blank so tabulation flags them). */
  incomplete: number;
}

const ORAL_CLEAR = {
  recheckStatus: 1, recheckRawMark: 1, recheckBy: 1, recheckAt: 1,
  resolvedStatus: 1, resolvedRawMark: 1, resolvedBy: 1, resolvedAt: 1,
  overrideReason: 1, checks: 1, decisions: 1,
} as const;

async function pullFromVivaPaper(paper: IExamPaper, viva: IVivaPaper, actorId: string): Promise<VivaPullResult> {
  if (paper.tabulatedAt) throw new ExamError("সংকলিত বিষয়পত্রে নম্বর বদলানো যাবে না");
  const max = entryScaleFor(paper, "ORAL");
  if (max === null) throw new ExamError("এই বিষয়পত্রে মৌখিক অংশ নেই");
  if (!viva.lockedAt) throw new ExamError("মৌখিক পরীক্ষার নম্বর এখনও লক করা হয়নি");
  if (Math.abs(viva.fullMarks - max) > 0.001) {
    throw new ExamError(`মৌখিকের পূর্ণমান মিলছে না (মৌখিক পাতায় ${viva.fullMarks}, বিষয়পত্রে ${max})`);
  }

  const { rows } = await vivaChildTotals(viva._id);
  const roster = new Set((await paperStudents(paper, "sat")).map((s) => s._id.toString()));
  const out: VivaPullResult = { written: 0, absent: 0, blank: 0, incomplete: 0 };
  for (const r of rows) {
    if (!roster.has(r.studentId)) continue;
    const key = { paperId: paper._id, studentId: new Types.ObjectId(r.studentId), component: "ORAL" as const };
    const existing = await ExamMark.findOne(key);
    const incomplete = !r.absent && r.touched && !r.done;
    if (!r.absent && (!r.touched || incomplete)) {
      if (incomplete) out.incomplete++; else out.blank++;
      // A value pulled earlier (before an unlock + edit) must not outlive its source.
      if (existing && existing.source === "VIVA") await ExamMark.deleteOne({ _id: existing._id });
      continue;
    }
    const patch = {
      examId: paper.examId,
      status: r.absent ? ("ABSENT" as const) : ("PRESENT" as const),
      ...(r.absent ? {} : { rawMark: Math.min(max, r.total) }),
      parts: [],
      source: "VIVA" as const,
      enteredBy: new Types.ObjectId(actorId),
      enteredAt: new Date(),
    };
    if (existing) {
      // Idempotent overwrite: the locked viva paper is the single source for ORAL.
      // A fresh pull also wipes anything a recheck / script-check / manual override left on the row.
      await ExamMark.findByIdAndUpdate(existing._id, { $set: patch, $unset: { ...(r.absent ? { rawMark: 1 } : {}), ...ORAL_CLEAR } }, { new: true });
    } else {
      await ExamMark.create({ ...key, ...patch });
    }
    if (r.absent) out.absent++; else out.written++;
  }

  await writeAudit({
    eventKind: "EXAM_ORAL_PULLED",
    actorId,
    targetId: paper._id,
    targetKind: "ExamPaper",
    meta: { examId: paper.examId.toString(), subject: paper.subject, ...out },
  });
  return out;
}

/** Carry a LOCKED viva paper's marks into the same exam's ORAL component (matched by exam + class + subject). */
export async function applyVivaPull(paperId: string, actorId: string): Promise<VivaPullResult> {
  const paper = await ExamPaper.findById(paperId);
  if (!paper) throw new ExamError("বিষয়পত্র পাওয়া যায়নি");
  if (!paper.components.some((c) => c.component === "ORAL")) throw new ExamError("এই বিষয়পত্রে মৌখিক অংশ নেই");
  const viva = await VivaPaper.findOne({ examId: paper.examId, classId: paper.classId, subject: paper.subject });
  if (!viva) throw new ExamError("এই বিষয়ের মৌখিক পরীক্ষার পাতা পাওয়া যায়নি");
  return pullFromVivaPaper(paper, viva, actorId);
}

/** The lock hook: pull when the matching exam paper exists and has an ORAL component; otherwise do nothing. */
export async function applyVivaPullForVivaPaper(viva: IVivaPaper, actorId: string): Promise<VivaPullResult | null> {
  const paper = await ExamPaper.findOne({ examId: viva.examId, classId: viva.classId, subject: viva.subject });
  if (!paper || !paper.components.some((c) => c.component === "ORAL")) return null;
  return pullFromVivaPaper(paper, viva, actorId);
}

// ---------------------------------------------------------------------------
// The ADAB gate (D-#378 / §9.6) — the SUBJECT teacher owns it, not the class teacher
// ---------------------------------------------------------------------------

/** Who the routine says teaches this paper's class × subject. Uses the SAME resolver CT-1
 *  uses, so the two modules can never disagree about who owns a subject.
 *
 *  D-#366 posture: when the routine names NOBODY this returns an empty list and the caller
 *  REFUSES. It deliberately does not fall back to the actor — that fallback is exactly what
 *  put two English class tests in the principal's account. */
export async function subjectTeacherIdsForPaper(paper: IExamPaper): Promise<string[]> {
  const sectionIds = paper.sectionId
    ? [paper.sectionId.toString()]
    : (await Section.find({ classId: paper.classId })).map((s) => s._id.toString());

  // No date on the paper: today's routine, but for a past year the routine of that exam's days.
  const day = paper.examDateKey ?? (await pastExamDay(paper.examId));
  const on = day ? new Date(day) : new Date();
  const resolved = await Promise.all(
    sectionIds.map((sectionId) => resolveSubjectTeacher(sectionId, paper.subject, on)),
  );
  return [...new Set(resolved.filter((t): t is string => t !== null))];
}

/** ADAB is a per-term judgement owned by the subject teacher. Managers (Office/Principal)
 *  may always write it — someone has to be able to fix a record. */
export async function assertCanEnterComponent(
  paper: IExamPaper,
  component: ExamComponent,
  userId: string,
  isManager: boolean,
): Promise<void> {
  if (component !== "ADAB" || isManager) return;
  const owners = await subjectTeacherIdsForPaper(paper);
  if (!owners.includes(userId)) {
    throw new ExamError("আদব নম্বর সংশ্লিষ্ট বিষয় শিক্ষকই দিতে পারবেন");
  }
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function marksForPaper(paperId: string): Promise<IExamMark[]> {
  return ExamMark.find({ paperId: new Types.ObjectId(paperId) });
}

export async function marksForStudent(examId: string, studentId: string): Promise<IExamMark[]> {
  return ExamMark.find({
    examId: new Types.ObjectId(examId),
    studentId: new Types.ObjectId(studentId),
  });
}

export { ExamError };
export type { IExam, IExamPaper };
