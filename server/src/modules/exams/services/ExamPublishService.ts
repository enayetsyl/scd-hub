/**
 * ExamPublishService — EX-9: submit → approve → publish (docs/prd-exams.md §6).
 *
 * Deliberately the SAME shape as CT-8 (class tests) and CO-8 (observations) rather than a
 * third invention: teacher/tabulator submits, EITHER Office OR Principal approves, and
 * `publishedAt != null` is the single guardian-visible predicate. `publishedVersion` bumps
 * on every re-publish so a corrected card re-notifies rather than changing silently under
 * a guardian who already read it.
 *
 * The gate that matters: an exam cannot be submitted while ANY of its papers is still
 * un-tabulated — which in turn (EX-7) cannot happen while custody is unbalanced. So the
 * physical chain reaches all the way to the guardian's screen.
 */
import { Types, type FilterQuery, type UpdateQuery } from "mongoose";
import { Exam, type IExam } from "../models/Exam";
import { ExamPaper } from "../models/ExamPaper";
import { ExamMark } from "../models/ExamMark";
import { writeAudit } from "../../platform/services/AuditService";
import { emit } from "../../notifications/services/NotificationService";
import { renderTemplate } from "../../templates/services/MessageTemplateService";
import { holdersOf } from "../../access-control/services/holders";
import { ExamError } from "./ExamService";
import { Student } from "../../foundation/models/Student";
import { GuardianLink } from "../../foundation/models/GuardianLink";
import { Guardian } from "../../foundation/models/Guardian";

async function notifyQuietly(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    console.error("[ExamPublish] notification failed (ignored):", err);
  }
}

/** Every publish-state change goes through here: ONE atomic update with the state the caller read in
 *  the filter. If someone else changed the state in between, nothing is written and the caller is told. */
async function moveExamState(seen: IExam, update: UpdateQuery<IExam>): Promise<IExam> {
  const filter = { _id: seen._id, submittedAt: seen.submittedAt ?? null, publishedAt: seen.publishedAt ?? null, paperReopenSeq: seen.paperReopenSeq ?? null };
  const moved = await Exam.findOneAndUpdate(filter as FilterQuery<IExam>, update, { new: true });
  if (!moved) throw new ExamError("এর মধ্যে অন্য কেউ এই ফলাফলের অবস্থা বদলেছেন। পাতাটি নতুন করে খুলে দেখে আবার চেষ্টা করুন");
  return moved;
}

/** Submitted and still waiting for an answer (send-back clears `submittedAt`; approval stamps `approvedAt`). */
function isAwaitingApproval(exam: IExam): boolean {
  return !!exam.submittedAt && !exam.publishedAt && (!exam.approvedAt || exam.approvedAt < exam.submittedAt);
}

function assertAllTabulated(papers: ReadonlyArray<{ tabulatedAt?: Date | null }>): void {
  const pending = papers.filter((p) => !p.tabulatedAt);
  if (pending.length) throw new ExamError(`${pending.length}টি বিষয়পত্র এখনও সংকলিত হয়নি`);
}

/** Every paper must be tabulated before the card set can go for approval. */
export async function submitExamResults(examId: string, actorId: string): Promise<IExam> {
  const seen = await Exam.findById(examId);
  if (!seen) throw new ExamError("পরীক্ষা পাওয়া যায়নি");
  if (seen.publishedAt) throw new ExamError("এই পরীক্ষার ফল আগেই প্রকাশিত");
  if (isAwaitingApproval(seen)) throw new ExamError("ফলাফল আগেই জমা পড়েছে, অনুমোদনের অপেক্ষায় আছে");

  const papers = await ExamPaper.find({ examId: seen._id });
  if (!papers.length) throw new ExamError("এই পরীক্ষার কোনো বিষয়পত্র নেই");
  assertAllTabulated(papers);

  const submittedAt = new Date();
  const exam = await moveExamState(seen, {
    $set: { submittedAt, submittedBy: new Types.ObjectId(actorId), status: "TABULATED" },
    $unset: { sendBackReason: 1, sendBackAt: 1 },
  });

  await writeAudit({
    eventKind: "EXAM_RESULTS_SUBMITTED",
    actorId,
    targetId: exam._id,
    targetKind: "Exam",
    meta: { papers: papers.length },
  });

  // "Who should be told" = whoever may approve (D-#796), not a role list.
  // The submit time is in the key: each submission tells every approver once.
  const managers = await holdersOf("exam_results:publish");
  for (const m of managers) {
    await notifyQuietly(() =>
      emit({
        recipientUserId: m._id.toString(),
        kind: "EXAM_RESULT_SUBMITTED",
        titleBn: "ফলাফল অনুমোদনের অপেক্ষায়",
        bodyBn: `${exam.name} — রিপোর্ট কার্ড অনুমোদনের জন্য জমা পড়েছে।`,
        refs: { examId: exam._id.toString() },
        dedupeKey: `exam-result-submitted:${exam._id.toString()}:${submittedAt.getTime()}:${m._id.toString()}`,
      }),
    );
  }
  return exam;
}

/** Approve + publish. THIS is what makes a card guardian-visible. */
export async function approveExamResults(examId: string, actorId: string): Promise<IExam> {
  const seen = await Exam.findById(examId);
  if (!seen) throw new ExamError("পরীক্ষা পাওয়া যায়নি");
  if (!seen.submittedAt) throw new ExamError("ফলাফল এখনও জমা পড়েনি");
  if (seen.publishedAt) throw new ExamError("এই পরীক্ষার ফল আগেই প্রকাশিত");

  // A paper re-opened after the submission: its marks could still change while families look at them.
  assertAllTabulated(await ExamPaper.find({ examId: seen._id }));

  const now = new Date();
  const exam = await moveExamState(seen, {
    $set: { approvedAt: now, approvedBy: new Types.ObjectId(actorId), publishedAt: now, status: "PUBLISHED" },
    $inc: { publishedVersion: 1 },
  });

  await writeAudit({
    eventKind: "EXAM_RESULTS_PUBLISHED",
    actorId,
    targetId: exam._id,
    targetKind: "Exam",
    meta: { publishedVersion: exam.publishedVersion },
  });
  // Never let a failed send fail the publish (the exam is already saved and visible).
  await notifyQuietly(() => (exam.publishedVersion > 1 ? notifyGuardiansOfCorrection(exam) : notifyGuardiansOfResults(exam)));
  return exam;
}

/** Dedupe per exam + child + guardian: the FIRST publish only (a later one sends the corrected notice). */
export const examResultDedupeKey = (examId: string, studentId: string, guardianId: string) =>
  `exam-result-published:${examId}:${studentId}:${guardianId}`;

/** Dedupe of the corrected notice: also per published version, so each re-publish tells a family once. */
export const examResultCorrectedDedupeKey = (examId: string, version: number, studentId: string, guardianId: string) =>
  `exam-result-corrected:${examId}:v${version}:${studentId}:${guardianId}`;

/** ONE app notification to every active guardian of each student who has a card in this exam
 *  (a student of a class with papers, or with marks on them: the class changes with the year). The tap opens that child's result screen. */
export async function notifyGuardiansOfResults(exam: IExam): Promise<number> {
  const examId = exam._id.toString();
  return sendResultNotice(exam, false, async (studentName) => ({
    titleBn: "ফলাফল প্রকাশিত হয়েছে",
    bodyBn: `${exam.name} — ${studentName}-এর ফলাফল দেখুন।`,
  }), (studentId, guardianId) => examResultDedupeKey(examId, studentId, guardianId));
}

/** A re-publish (sent back or unpublished, then published again): ONE "corrected results" notice, same kind and
 *  channels as the first one, text from the message templates (owner 30 Dec 2026, Q1 C). Only the approve that
 *  won the atomic publish calls this, and `publishedVersion` says it is not the first, so nothing here depends on
 *  old notifications still existing (they are deleted after 90 days). */
export async function notifyGuardiansOfCorrection(exam: IExam): Promise<number> {
  const examId = exam._id.toString();
  const version = exam.publishedVersion;
  const titleBn = await renderTemplate("exam.resultCorrected.title");
  return sendResultNotice(exam, true, async (studentName) => ({
    titleBn,
    bodyBn: await renderTemplate("exam.resultCorrected.body", { examName: exam.name, studentName }),
  }), (studentId, guardianId) => examResultCorrectedDedupeKey(examId, version, studentId, guardianId));
}

/** `markedOnly`: leave out a child with no mark in this exam (joined the class later): the app shows them no result. */
async function sendResultNotice(
  exam: IExam,
  markedOnly: boolean,
  textFor: (studentName: string) => Promise<{ titleBn: string; bodyBn: string }>,
  keyFor: (studentId: string, guardianId: string) => string,
): Promise<number> {
  const classIds = await ExamPaper.distinct("classId", { examId: exam._id });
  if (!classIds.length) return 0;
  const paperIds = await ExamPaper.distinct("_id", { examId: exam._id });
  const markedIds = await ExamMark.distinct("studentId", { paperId: { $in: paperIds } });
  const inExam = markedOnly ? { _id: { $in: markedIds } } : { $or: [{ classId: { $in: classIds } }, { _id: { $in: markedIds } }] };
  const students = await Student.find({ active: true, ...inExam }).select("_id name nameBn");
  if (!students.length) return 0;
  const links = await GuardianLink.find({ studentId: { $in: students.map((s) => s._id) }, active: { $ne: false } }).select(
    "guardianId studentId",
  );
  const nameOf = new Map(students.map((s) => [s._id.toString(), s.nameBn?.trim() || s.name]));
  // An inactive guardian account is not told (the link can outlive a closed account).
  const activeGuardians = new Set(
    (await Guardian.find({ _id: { $in: links.map((l) => l.guardianId) }, active: { $ne: false } }).select("_id")).map((g) => g._id.toString()),
  );
  let sent = 0;
  for (const l of links) {
    const studentId = l.studentId.toString();
    const guardianId = l.guardianId.toString();
    if (!activeGuardians.has(guardianId)) continue;
    try {
      const r = await emit({
        recipientGuardianId: guardianId,
        kind: "EXAM_RESULT_PUBLISHED",
        ...(await textFor(nameOf.get(studentId) ?? "")),
        refs: { examId: exam._id.toString(), studentId },
        dedupeKey: keyFor(studentId, guardianId),
      });
      if (r.created) sent++;
    } catch (err) {
      console.error("[ExamPublish] result notice failed for one guardian (ignored):", err); // one bad send never stops the rest
    }
  }
  return sent;
}

/** Send the card set back with a REQUIRED reason; the exam returns to MARKING. A published set also
 *  leaves guardian view here (`publishedAt` cleared, as `unpublishExamResults` does) until it is
 *  submitted and approved again. Marks are untouched; no guardian is messaged. */
export async function sendBackExamResults(
  examId: string,
  reason: string,
  actorId: string,
): Promise<IExam> {
  const seen = await Exam.findById(examId);
  if (!seen) throw new ExamError("পরীক্ষা পাওয়া যায়নি");
  if (!seen.submittedAt) throw new ExamError("ফলাফল এখনও জমা পড়েনি");
  if (!reason.trim()) throw new ExamError("ফেরত পাঠানোর কারণ দিতে হবে");

  const wasPublished = isGuardianVisible(seen);
  const exam = await moveExamState(seen, {
    $set: { sendBackReason: reason.trim(), sendBackAt: new Date(), sendBackBy: new Types.ObjectId(actorId), status: "MARKING" },
    $unset: { publishedAt: 1, submittedAt: 1, submittedBy: 1 },
  });

  await writeAudit({
    eventKind: "EXAM_RESULTS_SENT_BACK",
    actorId,
    targetId: exam._id,
    targetKind: "Exam",
    meta: { reason: reason.trim(), wasPublished, publishedVersion: exam.publishedVersion ?? 0 },
  });
  return exam;
}

/** Pull a published card set back out of guardian view. */
export async function unpublishExamResults(examId: string, actorId: string): Promise<IExam> {
  const seen = await Exam.findById(examId);
  if (!seen) throw new ExamError("পরীক্ষা পাওয়া যায়নি");
  if (!seen.publishedAt) throw new ExamError("এই পরীক্ষার ফল প্রকাশিতই নয়");

  const exam = await moveExamState(seen, { $set: { status: "APPROVED" }, $unset: { publishedAt: 1 } });

  await writeAudit({
    eventKind: "EXAM_RESULTS_UNPUBLISHED",
    actorId,
    targetId: exam._id,
    targetKind: "Exam",
    meta: {},
  });
  return exam;
}

/** THE guardian predicate. One function, so no route can invent its own answer. */
export function isGuardianVisible(exam: Pick<IExam, "publishedAt">): boolean {
  return exam.publishedAt !== undefined && exam.publishedAt !== null;
}

export async function assertPublished(examId: string): Promise<IExam> {
  const exam = await Exam.findById(examId);
  if (!exam) throw new ExamError("পরীক্ষা পাওয়া যায়নি");
  if (!isGuardianVisible(exam)) throw new ExamError("এই পরীক্ষার ফল এখনও প্রকাশিত হয়নি");
  return exam;
}
