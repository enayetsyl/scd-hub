/**
 * ExamCheckService — MK-4 (.claude/plans/exam-script-checking.md): the 2nd / 3rd check of a script.
 *
 * A round-2/3 teacher opens an ACCEPTED batch, sees the figures that stand for each student, and
 * per question taps ✓ or ✗ + the correct number. The check is stored on the student's FINAL
 * `ExamMark.checks[]` and NEVER changes the mark. Each ✗ is a DIFFERENCE; Office / the Principal
 * decide it (`decideDifference`), which replaces that one part and re-sums `rawMark`. The old
 * figures stay on the audit row, the decision stays on the mark.
 *
 * This file does not import ExamScriptBatchService (that one imports this).
 */
import { Types } from "mongoose";
import { ExamMark, type IExamMark } from "../models/ExamMark";
import { ExamPaper, type IExamPaper } from "../models/ExamPaper";
import { ExamScriptBatch, SCRIPT_BATCH_OPEN, type IExamScriptBatch } from "../models/ExamScriptBatch";
import { Student } from "../../foundation/models/Student";
import { writeAudit } from "../../platform/services/AuditService";
import { ExamError } from "./ExamService";
import { questionListsFor, questionsForStudent } from "./ExamPaperQuestionService";
import {
  ABSENT_KEY,
  TOTAL_KEY,
  applyFigure,
  checkTargets,
  currentFigures,
  differencesOf,
  validateCheck,
  type CheckInput,
  type Difference,
} from "../examChecks";
import { toBnDigits, isHalfStep, HALF_RULE_BN } from "../examPaperQuestions";

const idStr = (v: unknown): string => String(v);
const OPEN = [...SCRIPT_BATCH_OPEN];
const DONE = ["SUBMITTED", "RETURNED"];

/** Does this paper have any live script batch? Then the batch rules replace the old recheck rules. */
export async function paperHasBatches(paperId: string): Promise<boolean> {
  const rows = await ExamScriptBatch.find({ paperId: new Types.ObjectId(paperId), status: { $in: OPEN } });
  return rows.length > 0;
}

async function finalMark(paperId: Types.ObjectId, studentId: string): Promise<IExamMark | null> {
  return ExamMark.findOne({ paperId, studentId: new Types.ObjectId(studentId), component: "FINAL" });
}

/** The check teacher's own saved check for a student of the batch (this round, since the batch was issued). */
export function savedCheck(m: IExamMark, batch: IExamScriptBatch) {
  return (m.checks ?? []).find(
    (c) => c.round === batch.round && idStr(c.byUserId) === idStr(batch.teacherUserId) && c.at.getTime() >= batch.issuedAt.getTime(),
  );
}

/** Student ids of a round-2/3 batch whose check is saved. */
export async function checkSavedStudentIds(batch: IExamScriptBatch): Promise<Set<string>> {
  const rows = await ExamMark.find({ paperId: batch.paperId, studentId: { $in: batch.studentIds }, component: "FINAL" });
  const inBatch = new Set(batch.studentIds.map(idStr));
  return new Set(rows.filter((m) => inBatch.has(idStr(m.studentId)) && savedCheck(m, batch)).map((m) => idStr(m.studentId)));
}

/** Has any check been saved for this round-2/3 batch? (Used by cancel — a batch with checks cannot be taken back.) */
export async function checksSavedFor(batch: IExamScriptBatch): Promise<boolean> {
  return (await checkSavedStudentIds(batch)).size > 0;
}

/** One teacher saves (or edits, while the batch is ACCEPTED) their check of one student. */
export async function saveScriptCheck(
  batchId: string,
  studentId: string,
  input: CheckInput,
  actorId: string,
): Promise<IExamMark> {
  const batch = await ExamScriptBatch.findById(batchId);
  if (!batch) throw new ExamError("খাতার ব্যাচ পাওয়া যায়নি");
  if (batch.round < 2) throw new ExamError("প্রথম চেকে নম্বর বসাতে হয় — ✓/✗ নয়");
  if (idStr(batch.teacherUserId) !== actorId) throw new ExamError("এই ব্যাচ আপনাকে দেওয়া হয়নি");
  if (batch.status !== "ACCEPTED") {
    throw new ExamError(batch.status === "ISSUED" ? "আগে খাতা গ্রহণ (অ্যাকসেপ্ট) করুন" : "ব্যাচ জমা দেওয়া হয়ে গেছে — আর বদলানো যাবে না");
  }
  if (!batch.studentIds.map(idStr).includes(studentId)) throw new ExamError("এই শিক্ষার্থীর খাতা আপনার ব্যাচে নেই");
  const paper = await ExamPaper.findById(batch.paperId);
  if (!paper) throw new ExamError("বিষয়পত্র পাওয়া যায়নি");
  if (paper.tabulatedAt) throw new ExamError("সংকলিত বিষয়পত্রে চেক বদলানো যাবে না");

  const row = await finalMark(paper._id, studentId);
  if (!row) throw new ExamError("প্রথম চেকে এই শিক্ষার্থীর নম্বরই নেই");
  // MK-6: an ARABIC paper's questions are the student's own (their Arabic group's scheme).
  const targets = checkTargets((await questionsForStudent(paper, studentId)).questions, paper.paperFullMarks);
  if (row.status === "PRESENT") {
    // A tick means "this figure is right" — it needs a figure for every question to tick.
    const have = currentFigures(row);
    if (targets.some((t) => !have.has(t.key))) {
      throw new ExamError("এই শিক্ষার্থীর প্রশ্নভিত্তিক নম্বর অসম্পূর্ণ — অফিসকে জানান, অফিস প্রথম চেকের নম্বর ঠিক করে দেবে");
    }
  }
  let clean: ReturnType<typeof validateCheck>;
  try {
    clean = validateCheck(input, row, targets);
  } catch (err) {
    throw new ExamError(err instanceof Error ? err.message : "চেক সঠিক নয়");
  }

  const entry = {
    round: batch.round,
    byUserId: new Types.ObjectId(actorId),
    at: new Date(),
    ...(clean.absentOk !== undefined ? { absentOk: clean.absentOk } : {}),
    items: clean.items,
  };
  // One check per round per student: replace this round's entry.
  row.checks = [...(row.checks ?? []).filter((c) => c.round !== batch.round), entry];
  await row.save();

  await writeAudit({
    eventKind: "EXAM_SCRIPT_CHECK_SAVED",
    actorId,
    targetId: paper._id,
    targetKind: "ExamPaper",
    meta: {
      examId: idStr(paper.examId),
      batchId: idStr(batch._id),
      studentId,
      round: batch.round,
      crosses: clean.items.filter((i) => !i.ok).length + (clean.absentOk === false ? 1 : 0),
    },
  });
  return row;
}

// ---------------------------------------------------------------------------
// The check sheet — what the checker sees
// ---------------------------------------------------------------------------

export interface CheckSheetStudent {
  studentId: string;
  /** The first check's status: PRESENT / ABSENT; null when no first-check mark exists. */
  status: string | null;
  rawMark: number | null;
  /** The figures that stand now, by key (`__total` for a total-box paper). */
  figures: Array<{ key: string; mark: number }>;
  /** Earlier checks of lower rounds (a round-3 checker sees round 2's ticks and crosses). */
  earlier: Array<{ round: number; absentOk: boolean | null; items: Array<{ key: string; ok: boolean; mark: number | null }> }>;
  /** MK-6: this student's own check targets (an ARABIC paper — their Arabic group's scheme); null = the sheet's. */
  targets: Array<{ key: string; label: string; maxMarks: number }> | null;
  /** MK-6: the Arabic book / level the student's list belongs to. */
  bookLabel: string | null;
  /** MK-6: why this student has one total box instead of questions (per-student lists only). */
  listReason: string | null;
  listTotal: number | null;
  /** The caller's own check, when saved. */
  mine: { round: number; absentOk: boolean | null; items: Array<{ key: string; ok: boolean; mark: number | null }> } | null;
}

export interface CheckSheet {
  batch: IExamScriptBatch;
  paper: IExamPaper;
  targets: Array<{ key: string; label: string; maxMarks: number }>;
  totalBox: boolean;
  reason: string | null;
  students: CheckSheetStudent[];
}

const viewItems = (items: ReadonlyArray<{ key: string; ok: boolean; mark?: number }>) =>
  items.map((i) => ({ key: i.key, ok: i.ok, mark: i.mark ?? null }));

export async function checkSheet(batchId: string, actorId: string, isManager: boolean): Promise<CheckSheet> {
  const batch = await ExamScriptBatch.findById(batchId);
  if (!batch) throw new ExamError("খাতার ব্যাচ পাওয়া যায়নি");
  if (batch.round < 2) throw new ExamError("এটি প্রথম চেকের ব্যাচ");
  const own = idStr(batch.teacherUserId) === actorId;
  if (!own && !isManager) throw new ExamError("এই ব্যাচ আপনাকে দেওয়া হয়নি");
  if (own && batch.status === "ISSUED") throw new ExamError("আগে খাতা গ্রহণ (অ্যাকসেপ্ট) করুন");
  const paper = await ExamPaper.findById(batch.paperId);
  if (!paper) throw new ExamError("বিষয়পত্র পাওয়া যায়নি");
  const lists = await questionListsFor(paper, batch.studentIds.map(idStr));
  const list = lists.paper;
  const targets = checkTargets(list.questions, paper.paperFullMarks);
  const rows = await ExamMark.find({ paperId: batch.paperId, studentId: { $in: batch.studentIds }, component: "FINAL" });
  const byStudent = new Map(rows.map((m) => [idStr(m.studentId), m]));
  const students: CheckSheetStudent[] = batch.studentIds.map((sid) => {
    const m = byStudent.get(idStr(sid));
    const figures = m?.status === "PRESENT"
      ? m.parts?.length
        ? m.parts.map((p) => ({ key: p.key, mark: p.mark }))
        : m.rawMark !== undefined && m.rawMark !== null
          ? [{ key: TOTAL_KEY, mark: m.rawMark }]
          : []
      : [];
    const own = lists.perStudent ? lists.forStudent(idStr(sid)) : null;
    const checks = m?.checks ?? [];
    const mine = checks.find((c) => c.round === batch.round && idStr(c.byUserId) === idStr(batch.teacherUserId));
    return {
      studentId: idStr(sid),
      status: m?.status ?? null,
      rawMark: m?.rawMark ?? null,
      figures,
      targets: own ? checkTargets(own.questions, paper.paperFullMarks) : null,
      bookLabel: own?.bookLabel ?? null,
      listReason: own ? own.reason : null,
      listTotal: own?.listTotal ?? null,
      earlier: checks
        .filter((c) => c.round < batch.round)
        .sort((a, b) => a.round - b.round)
        .map((c) => ({ round: c.round, absentOk: c.absentOk ?? null, items: viewItems(c.items) })),
      mine: mine ? { round: mine.round, absentOk: mine.absentOk ?? null, items: viewItems(mine.items) } : null,
    };
  });
  return { batch, paper, targets, totalBox: !list.questions.length && !lists.perStudent, reason: list.reason, students };
}

// ---------------------------------------------------------------------------
// Differences and decisions (Office / Principal)
// ---------------------------------------------------------------------------

/** Which (round, student) checks count: their batch has been handed in. */
export function countableFrom(batches: readonly IExamScriptBatch[]): Map<string, Date> {
  return new Map(
    batches
      .filter((b) => (b.round === 2 || b.round === 3) && DONE.includes(b.status))
      .flatMap((b) => b.studentIds.map((s): [string, Date] => [`${b.round}:${idStr(s)}`, b.submittedAt ?? new Date(0)])),
  );
}

async function countableOf(paperId: Types.ObjectId): Promise<Map<string, Date>> {
  return countableFrom(await ExamScriptBatch.find({ paperId, round: { $in: [2, 3] }, status: { $in: DONE } }));
}

export async function differencesForPaper(paperId: string): Promise<Difference[]> {
  const pid = new Types.ObjectId(paperId);
  const [rows, countable] = await Promise.all([
    ExamMark.find({ paperId: pid, component: "FINAL" }),
    countableOf(pid),
  ]);
  return rows.flatMap((m) => differencesOf(idStr(m.studentId), m, countable));
}

/** One paper's differences plus who did the 1st check of each student (the round-1 batch's teacher). */
export interface PaperDifferences {
  paper: IExamPaper;
  diffs: Difference[];
  /** studentId → the user who held the student's round-1 batch. */
  firstByUserId: Map<string, string>;
}

/**
 * Every difference of every paper of an exam (the Checks tab's one list). Loops `differencesForPaper`;
 * papers with no difference are left out. Read-only.
 */
export async function differencesForExam(examId: string): Promise<PaperDifferences[]> {
  const papers = await ExamPaper.find({ examId: new Types.ObjectId(examId) });
  const out: PaperDifferences[] = [];
  for (const paper of papers) {
    const diffs = await differencesForPaper(paper._id.toString());
    if (!diffs.length) continue;
    const first = await ExamScriptBatch.find({ paperId: paper._id, round: 1, status: { $in: OPEN } });
    const firstByUserId = new Map<string, string>();
    for (const b of first) for (const st of b.studentIds) firstByUserId.set(idStr(st), idStr(b.teacherUserId));
    out.push({ paper, diffs, firstByUserId });
  }
  return out;
}

export interface DecideInput {
  paperId: string;
  studentId: string;
  /** A question key, `__total`, or `__absent`. */
  key: string;
  /** The final figure for a question. Not used for `__absent`. */
  mark?: number | null;
  /** `__absent` only: true = the student sat the exam (marks come from the checker's ✗ check); false = stays absent. */
  present?: boolean | null;
  note?: string | null;
  /** Close the difference WITHOUT a mark (the question no longer exists, the student is now absent…). Needs a note. */
  dismiss?: boolean | null;
}

export async function decideDifference(input: DecideInput, actorId: string): Promise<IExamMark> {
  const paper = await ExamPaper.findById(input.paperId);
  if (!paper) throw new ExamError("বিষয়পত্র পাওয়া যায়নি");
  if (paper.tabulatedAt) throw new ExamError("সংকলিত বিষয়পত্রে সিদ্ধান্ত বদলানো যাবে না — আগে পুনরায় খুলুন");
  const row = await finalMark(paper._id, input.studentId);
  if (!row) throw new ExamError("নম্বর পাওয়া যায়নি");
  const countable = await countableOf(paper._id);
  const diff = differencesOf(input.studentId, row, countable).find((d) => d.key === input.key);
  if (!diff) throw new ExamError("এই প্রশ্নে কোনো পার্থক্য নেই");
  if (!diff.open) throw new ExamError("এই পার্থক্যে আগেই সিদ্ধান্ত নেওয়া হয়েছে");

  // A later check of this student is still on its way: deciding now would be overtaken by it.
  const topRound = Math.max(...diff.checks.map((c) => c.round));
  const later = await ExamScriptBatch.find({ paperId: paper._id, round: { $in: [2, 3].filter((r) => r > topRound) }, status: { $in: ["ISSUED", "ACCEPTED"] } });
  if (later.some((b) => b.studentIds.map(idStr).includes(input.studentId))) {
    throw new ExamError("৩য় চেক চলছে — জমা হওয়ার পর সিদ্ধান্ত দিন");
  }

  const note = input.note?.trim() || undefined;
  const now = new Date();
  const before = { status: row.status, rawMark: row.rawMark ?? null, parts: (row.parts ?? []).map((p) => ({ key: p.key, mark: p.mark })) };
  const decisions = [...(row.decisions ?? [])];

  // Clearing a figure (the old recheck "resolved" fields would still win over rawMark on the report card).
  const clearResolved = (): void => {
    row.resolvedRawMark = undefined;
    row.resolvedStatus = undefined;
    row.resolvedBy = undefined;
    row.resolvedAt = undefined;
  };

  if (input.dismiss) {
    if (!note) throw new ExamError("বাতিল করার কারণ লিখুন");
    decisions.push({ key: input.key, byUserId: new Types.ObjectId(actorId), at: now, note });
  } else if (input.key === ABSENT_KEY) {
    if (typeof input.present !== "boolean") throw new ExamError("উপস্থিত না অনুপস্থিত — একটি বাছুন");
    if (input.present) {
      // The checker who crossed "absent" entered the script's marks; they become the first-check figures.
      const cross = (row.checks ?? [])
        .filter((c) => c.absentOk === false && countable.has(`${c.round}:${input.studentId}`))
        .sort((a, b) => b.at.getTime() - a.at.getTime())[0];
      if (!cross) throw new ExamError("চেককারীর দেওয়া নম্বর পাওয়া যায়নি");
      const items = cross.items.filter((i) => i.mark !== undefined);
      const total = items.find((i) => i.key === TOTAL_KEY);
      row.status = "PRESENT";
      clearResolved();
      if (total) {
        row.parts = [];
        row.rawMark = total.mark!;
      } else {
        row.parts = items.map((i) => ({ key: i.key, mark: i.mark! }));
        row.rawMark = row.parts.reduce((s, p) => s + p.mark, 0);
      }
      decisions.push({ key: ABSENT_KEY, byUserId: new Types.ObjectId(actorId), at: now, ...(note ? { note } : {}), mark: row.rawMark });
    } else {
      decisions.push({ key: ABSENT_KEY, byUserId: new Types.ObjectId(actorId), at: now, ...(note ? { note } : {}) });
    }
  } else {
    if (row.status !== "PRESENT") throw new ExamError("এই শিক্ষার্থী এখন অনুপস্থিত — মন্তব্যসহ বাতিল করুন (অনুপস্থিতই থাকবে)");
    const standing = currentFigures(row);
    if (!standing.has(input.key)) {
      throw new ExamError("এই প্রশ্নটি আর নম্বরের তালিকায় নেই — মন্তব্যসহ বাতিল করুন, অথবা অফিস নিজে মোট নম্বর ঠিক করুন");
    }
    const mark = input.mark;
    if (typeof mark !== "number" || !isHalfStep(mark) || mark < 0) throw new ExamError(HALF_RULE_BN);
    const targets = checkTargets((await questionsForStudent(paper, input.studentId)).questions, paper.paperFullMarks);
    const t = targets.find((x) => x.key === input.key);
    if (!t) throw new ExamError("অজানা প্রশ্ন");
    if (mark > t.maxMarks) throw new ExamError(`নম্বর ${toBnDigits(t.maxMarks)}-এর বেশি হতে পারে না`);
    const applied = applyFigure(row.parts ?? [], input.key, mark);
    const prev = input.key === TOTAL_KEY ? row.rawMark : (row.parts ?? []).find((p) => p.key === input.key)?.mark;
    row.parts = applied.parts;
    row.rawMark = applied.rawMark;
    clearResolved();
    decisions.push({
      key: input.key,
      mark,
      ...(prev !== undefined && prev !== null ? { prevMark: prev } : {}),
      byUserId: new Types.ObjectId(actorId),
      at: now,
      ...(note ? { note } : {}),
    });
  }
  row.decisions = decisions;
  await row.save();

  await writeAudit({
    eventKind: "EXAM_DIFFERENCE_DECIDED",
    actorId,
    targetId: paper._id,
    targetKind: "ExamPaper",
    meta: {
      examId: idStr(paper.examId),
      studentId: input.studentId,
      key: input.key,
      mark: input.mark ?? null,
      present: input.present ?? null,
      dismissed: !!input.dismiss,
      before,
      after: { status: row.status, rawMark: row.rawMark ?? null },
      note: note ?? null,
    },
  });
  return row;
}

// ---------------------------------------------------------------------------
// The tabulation gate
// ---------------------------------------------------------------------------

/**
 * Blockers from the script-check flow. EMPTY when the paper has no batches (the old recheck rules
 * apply there). With batches: every script needs a round-2 check in a handed-in batch, every
 * opened round-3 batch must be handed in, and no difference may stay undecided.
 */
export async function scriptCheckBlockers(paperId: string): Promise<string[]> {
  const pid = new Types.ObjectId(paperId);
  const batches = await ExamScriptBatch.find({ paperId: pid, status: { $in: OPEN } });
  if (!batches.length) return [];
  const paper = await ExamPaper.findById(paperId);
  if (!paper) return [];
  // Only the paper's active roster counts (same filter as createScriptBatch) — a left student must not block forever.
  const rosterFilter: Record<string, unknown> = { classId: paper.classId, active: true };
  if (paper.sectionId) rosterFilter.sectionId = paper.sectionId;
  const roster = new Set((await Student.find(rosterFilter)).map((st) => idStr(st._id)));
  const marks = await ExamMark.find({ paperId: pid, component: "FINAL" });
  return scriptCheckBlockersOf(batches, marks, roster);
}

/** The rules themselves over already-fetched rows — pure, so the MK-5 board runs them for every paper from one read.
 *  `batches` = the paper's open (non-cancelled) batches; `marks` = its FINAL marks. */
export function scriptCheckBlockersOf(
  batches: readonly IExamScriptBatch[],
  allMarks: readonly IExamMark[],
  roster: ReadonlySet<string>,
): string[] {
  if (!batches.length) return [];
  const blockers: string[] = [];
  const marks = allMarks.filter((m) => roster.has(idStr(m.studentId)));
  const r2Done = new Set(batches.filter((b) => b.round === 2 && DONE.includes(b.status)).flatMap((b) => b.studentIds.map(idStr)));
  const noSecond = marks.filter((m) => !(r2Done.has(idStr(m.studentId)) && (m.checks ?? []).some((c) => c.round === 2))).length;
  if (noSecond > 0) blockers.push(`${toBnDigits(noSecond)}টি খাতার দ্বিতীয় চেক সম্পূর্ণ হয়নি`);

  const openR3 = batches.filter((b) => b.round === 3 && !DONE.includes(b.status)).length;
  if (openR3 > 0) blockers.push(`${toBnDigits(openR3)}টি তৃতীয় চেকের ব্যাচ এখনো জমা হয়নি`);

  const countable = countableFrom(batches);
  const open = marks.flatMap((m) => differencesOf(idStr(m.studentId), m, countable)).filter((d) => d.open).length;
  if (open > 0) blockers.push(`${toBnDigits(open)}টি চেকের পার্থক্যে অফিসের সিদ্ধান্ত বাকি`);
  return blockers;
}
