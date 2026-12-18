/**
 * ExamScriptBatchService — MK-2 (.claude/plans/exam-script-checking.md).
 *
 * Office / Principal give a teacher a BATCH of one paper's scripts (chosen students) to check.
 * The physical handover is the EXISTING custody chain — this service only calls it:
 *   create → `recordHandover` CHECK_ISSUE (round 1) / RECHECK_ISSUE (round 2, 3), count = students
 *            (that handover already notifies the teacher);
 *   accept → `acknowledgeHandover` with the TEACHER's own count (mismatch → custody DISPUTED,
 *            existing behaviour, Office is told);
 *   cancel → `cancelHandover` on a still-pending handover; an acknowledged one stays on record.
 *
 * MK-3 adds the end of the life: submit (every student saved) → the teacher records the scripts
 * back (CHECK_RETURN / RECHECK_RETURN to the issuer) → Office receives (acknowledge) → RETURNED.
 *
 * Rules (owner rulings 30 Nov 2026): one open batch per student × paper × round; a round-2/3
 * teacher is never an earlier-round teacher of the same student (a PER-STUDENT rule — two teachers
 * may swap scripts on one paper); round 2 needs the student's round-1 batch SUBMITTED/RETURNED
 * (round 3, only when Office picks the students: round 2 SUBMITTED/RETURNED). MK-4: rounds 2/3 are
 * ticked / crossed in ExamCheckService instead of typed.
 */
import { Types } from "mongoose";
import { isOralOnly } from "../examDefaults";
import { ExamScriptBatch, SCRIPT_BATCH_OPEN, type IExamScriptBatch } from "../models/ExamScriptBatch";
import { ExamPaper, type IExamPaper } from "../models/ExamPaper";
import { Exam } from "../models/Exam";
import { ExamMark } from "../models/ExamMark";
import { ExamCustodyEvent, type IExamCustodyEvent } from "../models/ExamCustodyEvent";
import { Student } from "../../foundation/models/Student";
import { User } from "../../foundation/models/User";
import { writeAudit } from "../../platform/services/AuditService";
import { ExamError } from "./ExamService";
import { assignExamDuty } from "./ExamAssignmentService";
import { recordHandover, acknowledgeHandover, cancelHandover } from "./ExamCustodyService";
import { questionListsFor, type QuestionKeys } from "./ExamPaperQuestionService";
import { checkSavedStudentIds, checksSavedFor } from "./ExamCheckService";
import { emit } from "../../notifications/services/NotificationService";
import { bnNum } from "../../../lib/bnNum";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { MY_SCRIPTS_SCREEN_TARGET } from "./ExamScriptGroupService";

/** Where a "batch submitted" notice opens: the Office screen খাতা বণ্টন (SCHOOL_NOTICE; vocab untouched). */
export const SCRIPT_BATCH_SCREEN_TARGET = "ExamsTab/ExamScriptBatches";

/**
 * Office nudges the holder of a live batch. One notice per batch per calendar day (dedupe key);
 * returns false when the holder was already reminded today (Dhaka day). A batch back at Office, taken
 * back, or whose return the teacher already recorded (Office's receive is next) has nothing to remind.
 */
export async function remindScriptBatch(batchId: string, actorId?: string, now: Date = new Date()): Promise<boolean> {
  if (!batchId || !Types.ObjectId.isValid(batchId)) throw new ExamError("খাতার ব্যাচ পাওয়া যায়নি");
  const batch = await ExamScriptBatch.findById(batchId);
  if (!batch) throw new ExamError("খাতার ব্যাচ পাওয়া যায়নি");
  if (batch.status === "RETURNED" || batch.status === "CANCELLED") {
    throw new ExamError("এই ব্যাচের খাতা অফিসে ফেরত এসেছে — মনে করানোর কিছু নেই");
  }
  if (batch.returnCustodyEventId) {
    throw new ExamError("শিক্ষক খাতা ফেরত দিয়েছেন — এখন অফিসের গ্রহণ বাকি, মনে করানোর কিছু নেই");
  }
  const n = batch.studentIds.length;
  const what =
    batch.status === "SUBMITTED"
      ? "জমা দেওয়া খাতা অফিসে ফেরত দিন"
      : batch.status === "ISSUED"
        ? "খাতা গ্রহণ করুন"
        : batch.round === 1
          ? "নম্বর তুলে জমা দিন"
          : "চেক শেষ করে জমা দিন";
  const res = await emit({
    recipientUserId: idStr(batch.teacherUserId),
    kind: "SCHOOL_NOTICE",
    titleBn: "খাতার কাজ বাকি আছে",
    bodyBn: `${bnNum(n)}টি খাতা আপনার কাছে আছে — ${what}।`,
    refs: { screenTarget: MY_SCRIPTS_SCREEN_TARGET },
    dedupeKey: `exam-script-batch-remind:${idStr(batch._id)}:${dhakaDayKey(now)}`,
  });
  if (res.created) {
    await writeAudit({
      eventKind: "EXAM_SCRIPT_BATCH_REMINDED",
      actorId: actorId ?? idStr(batch.issuedBy),
      targetId: batch._id,
      targetKind: "ExamScriptBatch",
      meta: { examId: idStr(batch.examId), paperId: idStr(batch.paperId), round: batch.round, teacherUserId: idStr(batch.teacherUserId) },
    });
  }
  return res.created;
}

export interface CreateBatchInput {
  paperId: string;
  round: number;
  teacherUserId: string;
  studentIds: string[];
}

const OPEN = [...SCRIPT_BATCH_OPEN];
/** The round-1 batch states that let a student go on to round 2 (and round 2 → 3). */
const DONE_STATES = ["SUBMITTED", "RETURNED"];

const idStr = (v: unknown): string => String(v);

export async function createScriptBatch(input: CreateBatchInput, actorId: string): Promise<IExamScriptBatch> {
  const checked = await validateBatch(input, actorId);
  return persistBatch(checked, input.teacherUserId, actorId, {});
}

type CheckedBatch = { paper: IExamPaper; round: 1 | 2 | 3; studentIds: string[] };

/** Every rule of a new batch, without writing anything (so a multi-class handover is all-or-nothing). */
async function validateBatch(input: CreateBatchInput, actorId: string): Promise<CheckedBatch> {
  const paper = await ExamPaper.findById(input.paperId);
  if (!paper) throw new ExamError("বিষয়পত্র পাওয়া যায়নি");
  if (isOralOnly(paper)) throw new ExamError("শুধু-মৌখিক বিষয়পত্রে খাতা নেই — ব্যাচ দেওয়া যাবে না");
  if (paper.tabulatedAt) throw new ExamError("সংকলিত বিষয়পত্রে নতুন খাতার ব্যাচ দেওয়া যাবে না");
  if (![1, 2, 3].includes(input.round)) throw new ExamError("রাউন্ড ১, ২ বা ৩ হতে হবে");
  const round = input.round as 1 | 2 | 3;
  if (input.teacherUserId === actorId) throw new ExamError("নিজেকে খাতা দেওয়া যাবে না — অন্য শিক্ষক বাছুন");

  const studentIds = [...new Set(input.studentIds)];
  if (!studentIds.length) throw new ExamError("অন্তত একজন শিক্ষার্থী বাছাই করুন");

  const teacher = await User.findById(input.teacherUserId);
  if (!teacher) throw new ExamError("শিক্ষক পাওয়া যায়নি");

  // Every student must be on the paper's own roster.
  const rosterFilter: Record<string, unknown> = { classId: paper.classId, active: true };
  if (paper.sectionId) rosterFilter.sectionId = paper.sectionId;
  const roster = new Set((await Student.find(rosterFilter)).map((s) => idStr(s._id)));
  if (studentIds.some((s) => !roster.has(s))) throw new ExamError("শিক্ষার্থী এই শ্রেণির তালিকায় নেই");

  // One open batch per student per paper per round.
  const sameRound = await ExamScriptBatch.find({ paperId: paper._id, round, status: { $in: OPEN } });
  const taken = new Set(sameRound.flatMap((b) => b.studentIds.map(idStr)));
  if (studentIds.some((s) => taken.has(s))) {
    throw new ExamError("এক বা একাধিক শিক্ষার্থীর খাতা এই রাউন্ডে আগেই কাউকে দেওয়া হয়েছে");
  }

  if (round > 1) {
    const earlier = await ExamScriptBatch.find({ paperId: paper._id, round: { $in: [1, 2].filter((r) => r < round) }, status: { $in: OPEN } });
    for (const sid of studentIds) {
      const mine = earlier.filter((b) => b.studentIds.map(idStr).includes(sid));
      const prev = mine.find((b) => b.round === round - 1);
      if (round === 2 && !mine.length) {
        // No first-check batch: an Office-entered FINAL mark IS the first check (the old whole-paper
        // entry). It must exist, and the person who typed it may not also be the second checker.
        const entered = await ExamMark.findOne({ paperId: paper._id, studentId: new Types.ObjectId(sid), component: "FINAL" });
        if (!entered) throw new ExamError("দ্বিতীয় চেকের জন্য আগে প্রথম চেকের নম্বর থাকতে হবে");
        if (entered.enteredBy && idStr(entered.enteredBy) === input.teacherUserId) {
          throw new ExamError("আগের রাউন্ডে যিনি চেক করেছেন, তিনিই আবার চেক করতে পারবেন না");
        }
        continue;
      }
      if (!prev || !DONE_STATES.includes(prev.status)) {
        throw new ExamError(
          round === 2
            ? "দ্বিতীয় চেকের জন্য আগে প্রথম চেক জমা (সাবমিট) হতে হবে"
            : "তৃতীয় চেকের জন্য আগে দ্বিতীয় চেক জমা (সাবমিট) হতে হবে",
        );
      }
      if (mine.some((b) => idStr(b.teacherUserId) === input.teacherUserId)) {
        throw new ExamError("আগের রাউন্ডে যিনি চেক করেছেন, তিনিই আবার চেক করতে পারবেন না");
      }
    }
  }
  return { paper, round, studentIds };
}

async function persistBatch(
  { paper, round, studentIds }: CheckedBatch,
  teacherUserId: string,
  actorId: string,
  opts: { quiet?: boolean; groupId?: Types.ObjectId },
): Promise<IExamScriptBatch> {
  const input = { teacherUserId };
  // Duty row first (idempotent): CHECKER for the first check, RECHECKER for the later ones. The
  // paper-wide checker ≠ rechecker clash does not apply once a paper has batches (two teachers
  // sharing a class-subject check each other's scripts) — the per-student rule above covers it.
  await assignExamDuty(
    { examId: idStr(paper.examId), paperId: idStr(paper._id), userId: input.teacherUserId, role: round === 1 ? "CHECKER" : "RECHECKER" },
    actorId,
  );

  const handover = await recordHandover(
    {
      examId: idStr(paper.examId),
      paperId: idStr(paper._id),
      stage: round === 1 ? "CHECK_ISSUE" : "RECHECK_ISSUE",
      itemKind: "ANSWER_SCRIPT",
      toUserId: input.teacherUserId,
      declaredCount: studentIds.length,
      quiet: opts.quiet,
    },
    actorId,
  );

  const batch = await ExamScriptBatch.create({
    ...(opts.groupId ? { groupId: opts.groupId } : {}),
    examId: paper.examId,
    paperId: paper._id,
    round,
    teacherUserId: new Types.ObjectId(input.teacherUserId),
    studentIds: studentIds.map((s) => new Types.ObjectId(s)),
    status: "ISSUED",
    issuedBy: new Types.ObjectId(actorId),
    issuedAt: new Date(),
    issueCustodyEventId: handover._id,
  });

  await writeAudit({
    eventKind: "EXAM_SCRIPT_BATCH_CREATED",
    actorId,
    targetId: batch._id,
    targetKind: "ExamScriptBatch",
    meta: {
      examId: idStr(paper.examId),
      paperId: idStr(paper._id),
      round,
      teacherUserId: input.teacherUserId,
      count: studentIds.length,
      ...(opts.groupId ? { groupId: idStr(opts.groupId) } : {}),
    },
  });
  return batch;
}

/** The batch's own teacher accepts it with THEIR count. Equal → custody ACKNOWLEDGED; different →
 *  custody DISPUTED (both numbers kept, Office told). Either way the teacher now holds the batch. */
export async function acceptScriptBatch(
  batchId: string,
  countedCount: number,
  note: string | null,
  actorId: string,
): Promise<IExamScriptBatch> {
  const batch = await ExamScriptBatch.findById(batchId);
  if (!batch) throw new ExamError("খাতার ব্যাচ পাওয়া যায়নি");
  if (idStr(batch.teacherUserId) !== actorId) throw new ExamError("এই ব্যাচ আপনাকে দেওয়া হয়নি");
  if (batch.status !== "ISSUED") throw new ExamError("এই ব্যাচ আগেই গ্রহণ করা হয়েছে বা বাতিল হয়েছে");
  if (!batch.issueCustodyEventId) throw new ExamError("ব্যাচের হস্তান্তর নথি পাওয়া যায়নি");

  // The teacher may already have signed the handover on the custody screen: then only the batch is left.
  const issueEv = await ExamCustodyEvent.findById(batch.issueCustodyEventId);
  if (!issueEv) throw new ExamError("ব্যাচের হস্তান্তর নথি পাওয়া যায়নি");
  let counted = countedCount;
  if (issueEv.status === "PENDING_ACK") {
    await acknowledgeHandover(idStr(batch.issueCustodyEventId), countedCount, note, actorId);
  } else if (
    (issueEv.status === "ACKNOWLEDGED" || issueEv.status === "DISPUTED") &&
    issueEv.acknowledgedBy &&
    idStr(issueEv.acknowledgedBy) === actorId
  ) {
    counted = issueEv.countedCount ?? countedCount;
  } else {
    throw new ExamError("এই ব্যাচের হস্তান্তর বাতিল হয়েছে");
  }

  batch.status = "ACCEPTED";
  batch.acceptedAt = new Date();
  batch.acceptedCount = counted;
  await batch.save();

  await writeAudit({
    eventKind: "EXAM_SCRIPT_BATCH_ACCEPTED",
    actorId,
    targetId: batch._id,
    targetKind: "ExamScriptBatch",
    meta: {
      examId: idStr(batch.examId),
      paperId: idStr(batch.paperId),
      round: batch.round,
      declaredCount: batch.studentIds.length,
      countedCount: counted,
    },
  });
  return batch;
}

/** Have any marks been saved against this batch's scripts since it was issued? */
async function marksSavedFor(batch: IExamScriptBatch): Promise<boolean> {
  if (batch.round > 1) return checksSavedFor(batch);
  const since = batch.issuedAt.getTime();
  const rows = await ExamMark.find({ paperId: batch.paperId, studentId: { $in: batch.studentIds } });
  return rows.some((m) => m.component === "FINAL" && m.enteredAt && m.enteredAt.getTime() >= since);
}

/** Office / Principal take a batch back — only while no marks have been saved for it. */
export async function cancelScriptBatch(batchId: string, reason: string, actorId: string): Promise<IExamScriptBatch> {
  const batch = await ExamScriptBatch.findById(batchId);
  if (!batch) throw new ExamError("খাতার ব্যাচ পাওয়া যায়নি");
  const why = (reason ?? "").trim();
  if (!why) throw new ExamError("ব্যাচ ফিরিয়ে নেওয়ার কারণ লিখুন");
  if (batch.status === "CANCELLED") throw new ExamError("এই ব্যাচ আগেই বাতিল হয়েছে");
  if (batch.status !== "ISSUED" && batch.status !== "ACCEPTED") {
    throw new ExamError("জমা দেওয়া বা ফেরত আসা ব্যাচ বাতিল করা যায় না");
  }
  if (await marksSavedFor(batch)) {
    throw new ExamError("এই ব্যাচের নম্বর সংরক্ষণ শুরু হয়ে গেছে — বাতিল করা যাবে না");
  }

  // A handover nobody has answered yet is voided; an answered one stays on the custody record
  // (the scripts are physically with the teacher until Office records them back).
  if (batch.issueCustodyEventId) {
    const ev = await ExamCustodyEvent.findById(batch.issueCustodyEventId);
    if (ev && ev.status === "PENDING_ACK") {
      await cancelHandover(idStr(ev._id), actorId, { anyActor: true });
    }
  }

  // MK-3: an ACCEPTED batch means the teacher is holding the scripts. Take-back records them coming
  // back as a pending CHECK_RETURN / RECHECK_RETURN (teacher → the canceller, who counts them in on
  // the custody screen), so the issue/return balance that gates tabulation stays whole.
  if (batch.status === "ACCEPTED") {
    const handover = await recordHandover(
      {
        examId: idStr(batch.examId),
        paperId: idStr(batch.paperId),
        stage: batch.round === 1 ? "CHECK_RETURN" : "RECHECK_RETURN",
        itemKind: "ANSWER_SCRIPT",
        fromUserId: idStr(batch.teacherUserId),
        toUserId: actorId,
        declaredCount: batch.acceptedCount ?? batch.studentIds.length,
      },
      actorId,
    );
    batch.returnCustodyEventId = handover._id;
  }

  batch.status = "CANCELLED";
  batch.cancelledAt = new Date();
  batch.cancelledBy = new Types.ObjectId(actorId);
  batch.cancelReason = why;
  await batch.save();

  await writeAudit({
    eventKind: "EXAM_SCRIPT_BATCH_CANCELLED",
    actorId,
    targetId: batch._id,
    targetKind: "ExamScriptBatch",
    meta: { examId: idStr(batch.examId), paperId: idStr(batch.paperId), round: batch.round, reason: why },
  });
  return batch;
}

export async function scriptBatchesForPaper(paperId: string): Promise<IExamScriptBatch[]> {
  return ExamScriptBatch.find({ paperId: new Types.ObjectId(paperId) }).sort({ issuedAt: -1 });
}

/** The teacher's own bundles that still matter to them (not cancelled, not yet handed back). */
export async function myScriptBatches(userId: string): Promise<IExamScriptBatch[]> {
  const teacherUserId = new Types.ObjectId(userId);
  const live = await ExamScriptBatch.find({ teacherUserId, status: { $in: ["ISSUED", "ACCEPTED", "SUBMITTED"] } });
  // A batch Office took back while the teacher held the scripts stays on the list until Office has
  // counted them in (the pending return handover).
  const taken = (await ExamScriptBatch.find({ teacherUserId, status: "CANCELLED" })).filter((b) => b.returnCustodyEventId);
  const pending = taken.length
    ? await ExamCustodyEvent.find({ _id: { $in: taken.map((b) => b.returnCustodyEventId) }, status: "PENDING_ACK" })
    : [];
  const pendingIds = new Set(pending.map((e) => idStr(e._id)));
  const waiting = taken.filter((b) => pendingIds.has(idStr(b.returnCustodyEventId)));
  return [...live, ...waiting].sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime());
}

/** Custody state of each batch's issue handover — so the screens can show "count mismatch". */
export async function issueCustodyOf(batches: readonly IExamScriptBatch[]): Promise<Map<string, IExamCustodyEvent>> {
  const ids = batches.flatMap((b) => [b.issueCustodyEventId, b.returnCustodyEventId]).filter((v): v is Types.ObjectId => !!v);
  const out = new Map<string, IExamCustodyEvent>();
  if (!ids.length) return out;
  const rows = await ExamCustodyEvent.find({ _id: { $in: ids } });
  for (const r of rows) out.set(idStr(r._id), r);
  return out;
}

/**
 * The mark-entry gate (MK-2). A paper WITHOUT any batch keeps today's rule (any assigned
 * CHECKER). Once a paper has round-1 batches, a CHECKER may save FINAL marks only for students
 * in a round-1 batch of their own that they have ACCEPTED. Managers skip this (caller's job).
 */
export async function assertCheckerMayEnter(paperId: string, userId: string, studentIds: readonly string[]): Promise<void> {
  const batches = await ExamScriptBatch.find({ paperId: new Types.ObjectId(paperId), round: 1, status: { $in: OPEN } });
  if (!batches.length) return;
  const mine = batches.filter((b) => idStr(b.teacherUserId) === userId);
  const accepted = new Set(mine.filter((b) => b.status === "ACCEPTED").flatMap((b) => b.studentIds.map(idStr)));
  const pending = new Set(mine.filter((b) => b.status === "ISSUED").flatMap((b) => b.studentIds.map(idStr)));
  const handedIn = new Set(
    mine.filter((b) => b.status === "SUBMITTED" || b.status === "RETURNED").flatMap((b) => b.studentIds.map(idStr)),
  );
  for (const sid of studentIds) {
    if (accepted.has(sid)) continue;
    throw new ExamError(
      pending.has(sid)
        ? "এই খাতা আগে গ্রহণ (অ্যাকসেপ্ট) করুন"
        : handedIn.has(sid)
          ? "ব্যাচ জমা দেওয়া হয়ে গেছে — আর নম্বর বদলানো যাবে না"
          : "এই শিক্ষার্থীর খাতা আপনার ব্যাচে নেই",
    );
  }
}

// ---------------------------------------------------------------------------
// MK-3 — submit, return, receive
// ---------------------------------------------------------------------------

type MarkLike = {
  studentId: unknown;
  component?: string;
  status?: string;
  rawMark?: number | null;
  parts?: Array<{ key: string; mark: number }> | null;
  enteredAt?: Date | null;
};

/**
 * Is this student's first-check mark saved for the batch? ABSENT counts; PRESENT needs a total,
 * and — when the paper has a question list — every question saved (`questionKeys`).
 * Only a save made after the batch was issued counts (an older figure is not this teacher's).
 */
export function markIsSaved(m: MarkLike, since: Date, questionKeysIn: QuestionKeys): boolean {
  if (m.component !== "FINAL" || !m.enteredAt || m.enteredAt.getTime() < since.getTime()) return false;
  if (m.status === "ABSENT") return true;
  if (m.status !== "PRESENT" || m.rawMark === undefined || m.rawMark === null) return false;
  // MK-6: an ARABIC paper has a list per student (their group's scheme).
  const questionKeys = typeof questionKeysIn === "function" ? questionKeysIn(idStr(m.studentId)) : questionKeysIn;
  if (!questionKeys || !questionKeys.length) return true;
  // The paper has a question list: EVERY question exactly once.
  const got = (m.parts ?? []).map((p) => p.key);
  return got.length === questionKeys.length && new Set(got).size === got.length && questionKeys.every((k) => got.includes(k));
}

/** Student ids of the batch whose marks (round 1) or check (rounds 2/3) are saved. */
export async function savedStudentIds(batch: IExamScriptBatch, questionKeys: QuestionKeys): Promise<Set<string>> {
  if (batch.round > 1) return checkSavedStudentIds(batch);
  const rows = (await ExamMark.find({ paperId: batch.paperId, studentId: { $in: batch.studentIds } })) as unknown as MarkLike[];
  const inBatch = new Set(batch.studentIds.map(idStr));
  return new Set(
    rows.filter((m) => inBatch.has(idStr(m.studentId)) && markIsSaved(m, batch.issuedAt, questionKeys)).map((m) => idStr(m.studentId)),
  );
}

/** The teacher submits an ACCEPTED first-check batch once every student is saved. Locks their marks
 *  (the entry gate only lets ACCEPTED batches through) and tells whoever issued the batch. */
export async function submitScriptBatch(batchId: string, actorId: string): Promise<IExamScriptBatch> {
  const batch = await ExamScriptBatch.findById(batchId);
  if (!batch) throw new ExamError("খাতার ব্যাচ পাওয়া যায়নি");
  if (idStr(batch.teacherUserId) !== actorId) throw new ExamError("এই ব্যাচ আপনাকে দেওয়া হয়নি");
  return finishSubmit(batch, actorId, null);
}

/**
 * Office / the Principal hand a stuck batch in for the teacher (the teacher is away, a script is
 * missing…). Any round, ACCEPTED only, a reason is required, audited. A student with no saved
 * mark/check blocks it unless the manager says `leaveUnsaved`: those students are then TAKEN OUT of
 * the batch (so Office can give them to someone else) and named in the audit row. At least one
 * student must be saved — otherwise take the batch back instead.
 */
export async function forceSubmitScriptBatch(
  batchId: string,
  reason: string,
  leaveUnsaved: boolean,
  actorId: string,
): Promise<IExamScriptBatch> {
  const batch = await ExamScriptBatch.findById(batchId);
  if (!batch) throw new ExamError("খাতার ব্যাচ পাওয়া যায়নি");
  const why = (reason ?? "").trim();
  if (!why) throw new ExamError("শিক্ষকের হয়ে জমা দেওয়ার কারণ লিখুন");
  if (batch.status !== "ACCEPTED") throw new ExamError("শুধু গ্রহণ করা ব্যাচ জমা দেওয়া যায়");
  return finishSubmit(batch, actorId, { reason: why, leaveUnsaved });
}

async function finishSubmit(
  batch: IExamScriptBatch,
  actorId: string,
  forced: { reason: string; leaveUnsaved: boolean } | null,
  quiet = false,
): Promise<IExamScriptBatch> {
  if (batch.status !== "ACCEPTED") {
    throw new ExamError(batch.status === "ISSUED" ? "আগে খাতা গ্রহণ (অ্যাকসেপ্ট) করুন" : "এই ব্যাচ আগেই জমা হয়েছে বা বাতিল হয়েছে");
  }

  const paper = await ExamPaper.findById(batch.paperId);
  if (!paper) throw new ExamError("বিষয়পত্র পাওয়া যায়নি");
  if (paper.tabulatedAt) throw new ExamError("সংকলিত বিষয়পত্রের ব্যাচ জমা দেওয়া যাবে না");
  const lists = await questionListsFor(paper, batch.studentIds.map(idStr));
  const saved = await savedStudentIds(batch, lists.keys());
  const unsaved = batch.studentIds.filter((s) => !saved.has(idStr(s)));
  if (unsaved.length > 0 && !(forced && forced.leaveUnsaved)) {
    throw new ExamError(
      forced
        ? `${bnNum(unsaved.length)} জন শিক্ষার্থীর নম্বর সংরক্ষিত নেই — তাদের বাদ দিয়ে জমা দিতে "অসংরক্ষিতদের বাদ দিন" বাছুন`
        : `${bnNum(unsaved.length)} জন শিক্ষার্থীর নম্বর এখনো সংরক্ষণ হয়নি — সবার নম্বর সংরক্ষণ করে জমা দিন`,
    );
  }
  if (forced && unsaved.length === batch.studentIds.length) {
    throw new ExamError("কোনো শিক্ষার্থীর নম্বর সংরক্ষিত নেই — ব্যাচ ফিরিয়ে নিন");
  }
  if (forced && unsaved.length > 0) {
    batch.studentIds = batch.studentIds.filter((s) => saved.has(idStr(s)));
  }

  batch.status = "SUBMITTED";
  batch.submittedAt = new Date();
  await batch.save();

  await writeAudit({
    eventKind: "EXAM_SCRIPT_BATCH_SUBMITTED",
    actorId,
    targetId: batch._id,
    targetKind: "ExamScriptBatch",
    meta: {
      examId: idStr(batch.examId),
      paperId: idStr(batch.paperId),
      round: batch.round,
      count: batch.studentIds.length,
      ...(forced ? { forced: true, reason: forced.reason, leftOut: unsaved.map(idStr) } : {}),
    },
  });

  // Best effort: a notification failure must never undo a submit.
  if (quiet) return batch;
  try {
    const crosses = batch.round > 1 ? await crossCount(batch) : 0;
    const teacher = (await User.findById(forced ? idStr(batch.teacherUserId) : actorId)) as { nameBn?: string; name?: string } | null;
    const who = teacher?.nameBn ?? teacher?.name ?? "শিক্ষক";
    await emit({
      recipientUserId: idStr(batch.issuedBy),
      kind: "SCHOOL_NOTICE",
      titleBn: batch.round === 1 ? "খাতার নম্বর জমা হয়েছে" : "খাতার চেক জমা হয়েছে",
      bodyBn:
        batch.round === 1
          ? `${who} ${batch.studentIds.length}টি খাতার নম্বর জমা দিয়েছেন। খাতা ফেরত নিতে খাতা বণ্টন পর্দা দেখুন।`
          : `${who} ${batch.studentIds.length}টি খাতার ${batch.round === 2 ? "দ্বিতীয়" : "তৃতীয়"} চেক জমা দিয়েছেন${
              crosses > 0 ? ` — ${crosses}টি পার্থক্য আপনার সিদ্ধান্তের অপেক্ষায়` : ""
            }। খাতা ফেরত নিতে ও পার্থক্য দেখতে খাতা বণ্টন পর্দা দেখুন।`,
      refs: { screenTarget: SCRIPT_BATCH_SCREEN_TARGET },
      dedupeKey: `exam-script-batch-submitted:${idStr(batch._id)}`,
    });
  } catch (err) {
    console.error("[ExamScriptBatch] submit notification failed (ignored):", err);
  }
  return batch;
}

/** How many ✗ (incl. a wrong "absent") a round-2/3 batch holds — for the Office notice. */
async function crossCount(batch: IExamScriptBatch): Promise<number> {
  const rows = await ExamMark.find({ paperId: batch.paperId, studentId: { $in: batch.studentIds }, component: "FINAL" });
  let n = 0;
  for (const m of rows) {
    const c = (m.checks ?? []).find((x) => x.round === batch.round);
    if (c) n += c.items.filter((i) => !i.ok).length + (c.absentOk === false ? 1 : 0);
  }
  return n;
}

/** Who the returned scripts go to (owner ruling 17 Dec 2026: the exam office, not whoever issued the batch):
 *  1. the exam's named `scriptReceiverUserId`, if active and not the returning teacher;
 *  2. else the ONE active OFFICE login (if exactly one, and not the returning teacher);
 *  3. else the batch issuer (the old behaviour). */
export async function resolveScriptReceiver(
  examId: string,
  batch: Pick<IExamScriptBatch, "issuedBy">,
  actorId: string,
): Promise<string> {
  const exam = await Exam.findById(examId);
  const named = exam?.scriptReceiverUserId ? idStr(exam.scriptReceiverUserId) : null;
  if (named && named !== actorId) {
    const u = await User.findById(named);
    if (u && u.active !== false) return named;
  }
  const office = await User.find({ role: "OFFICE", active: true });
  if (office.length === 1 && idStr(office[0]._id) !== actorId) return idStr(office[0]._id);
  return idStr(batch.issuedBy);
}

/** After submitting, the teacher records the scripts going back to the exam office (CHECK_RETURN /
 *  RECHECK_RETURN with their count). Office then acknowledges — the custody chain does the rest. */
export async function returnScriptBatch(batchId: string, count: number, actorId: string, quiet = false): Promise<IExamScriptBatch> {
  const batch = await ExamScriptBatch.findById(batchId);
  if (!batch) throw new ExamError("খাতার ব্যাচ পাওয়া যায়নি");
  if (idStr(batch.teacherUserId) !== actorId) throw new ExamError("এই ব্যাচ আপনাকে দেওয়া হয়নি");
  if (batch.status !== "SUBMITTED") throw new ExamError("আগে নম্বর জমা দিন, তারপর খাতা ফেরত দিন");
  if (batch.returnCustodyEventId) throw new ExamError("খাতা ফেরতের তথ্য আগেই দেওয়া হয়েছে");
  if (!Number.isInteger(count) || count < 0) throw new ExamError("সংখ্যা সঠিক নয়");

  const receiverId = await resolveScriptReceiver(idStr(batch.examId), batch, actorId);
  const handover = await recordHandover(
    {
      examId: idStr(batch.examId),
      paperId: idStr(batch.paperId),
      stage: batch.round === 1 ? "CHECK_RETURN" : "RECHECK_RETURN",
      itemKind: "ANSWER_SCRIPT",
      toUserId: receiverId,
      declaredCount: count,
      quiet,
    },
    actorId,
  );
  batch.returnCustodyEventId = handover._id;
  await batch.save();

  await writeAudit({
    eventKind: "EXAM_SCRIPT_BATCH_RETURNED",
    actorId,
    targetId: batch._id,
    targetKind: "ExamScriptBatch",
    meta: { examId: idStr(batch.examId), paperId: idStr(batch.paperId), round: batch.round, declaredCount: count },
  });
  return batch;
}

function markReturned(batch: IExamScriptBatch, actorId: string): void {
  batch.status = "RETURNED";
  batch.returnedAt = new Date();
  batch.receivedBy = new Types.ObjectId(actorId);
}

/** Office / Principal count the scripts back in with THEIR count (a different count → custody
 *  DISPUTED with both numbers, same rule as every handover). The batch is RETURNED either way. */
export async function receiveScriptBatch(
  batchId: string,
  countedCount: number,
  note: string | null,
  actorId: string,
): Promise<IExamScriptBatch> {
  const batch = await ExamScriptBatch.findById(batchId);
  if (!batch) throw new ExamError("খাতার ব্যাচ পাওয়া যায়নি");
  if (batch.status !== "SUBMITTED") throw new ExamError("এই ব্যাচের খাতা ফেরত নেওয়ার অবস্থা নেই");
  if (!batch.returnCustodyEventId) throw new ExamError("শিক্ষক এখনো খাতা ফেরতের তথ্য দেননি");

  const ev = await ExamCustodyEvent.findById(batch.returnCustodyEventId);
  if (!ev) throw new ExamError("ব্যাচের হস্তান্তর নথি পাওয়া যায়নি");
  if (actorId === idStr(batch.teacherUserId) || actorId === idStr(ev.fromUserId)) {
    throw new ExamError("যিনি খাতা ফেরত দিয়েছেন তিনি নিজে গ্রহণ স্বীকার করতে পারবেন না");
  }
  // Someone may already have signed it on the custody screen — then only the batch is left to close.
  if (ev.status === "PENDING_ACK") {
    await acknowledgeHandover(idStr(ev._id), countedCount, note, actorId, { anyActor: true });
  }
  markReturned(batch, actorId);
  await batch.save();

  await writeAudit({
    eventKind: "EXAM_SCRIPT_BATCH_RECEIVED",
    actorId,
    targetId: batch._id,
    targetKind: "ExamScriptBatch",
    meta: { examId: idStr(batch.examId), paperId: idStr(batch.paperId), round: batch.round, countedCount },
  });
  return batch;
}

/** Called after ANY acknowledge of a custody event (the custody screen too):
 *  · a batch's ISSUE handover signed there → the batch is ACCEPTED (the teacher counted them in);
 *  · a batch's RETURN handover signed there → the batch is RETURNED.
 *  Quiet no-op for any other event. */
export async function syncBatchAfterAcknowledge(eventId: string, actorId: string): Promise<void> {
  const ref = eventId as unknown as Types.ObjectId;
  const ev = await ExamCustodyEvent.findById(eventId);
  if (!ev) return;

  const issued = await ExamScriptBatch.findOne({ issueCustodyEventId: ref, status: "ISSUED" });
  if (issued && (ev.status === "ACKNOWLEDGED" || ev.status === "DISPUTED")) {
    issued.status = "ACCEPTED";
    issued.acceptedAt = ev.acknowledgedAt ?? new Date();
    issued.acceptedCount = ev.countedCount ?? issued.studentIds.length;
    await issued.save();
    await writeAudit({
      eventKind: "EXAM_SCRIPT_BATCH_ACCEPTED",
      actorId,
      targetId: issued._id,
      targetKind: "ExamScriptBatch",
      meta: {
        examId: idStr(issued.examId),
        paperId: idStr(issued.paperId),
        round: issued.round,
        declaredCount: issued.studentIds.length,
        countedCount: issued.acceptedCount,
        viaCustody: true,
      },
    });
  }

  const back = await ExamScriptBatch.findOne({ returnCustodyEventId: ref, status: "SUBMITTED" });
  if (back) {
    markReturned(back, actorId);
    await back.save();
    await writeAudit({
      eventKind: "EXAM_SCRIPT_BATCH_RECEIVED",
      actorId,
      targetId: back._id,
      targetKind: "ExamScriptBatch",
      meta: { examId: idStr(back.examId), paperId: idStr(back.paperId), round: back.round, viaCustody: true },
    });
  }
}

/** Called after a custody handover is CANCELLED on the custody screen: an unanswered ISSUE handover
 *  takes its batch back too; an unanswered RETURN handover is forgotten so the teacher can record it again. */
export async function syncBatchAfterCancel(eventId: string, actorId: string): Promise<void> {
  const ref = eventId as unknown as Types.ObjectId;
  const issued = await ExamScriptBatch.findOne({ issueCustodyEventId: ref, status: "ISSUED" });
  if (issued) {
    issued.status = "CANCELLED";
    issued.cancelledAt = new Date();
    issued.cancelledBy = new Types.ObjectId(actorId);
    issued.cancelReason = "হস্তান্তর বাতিল করা হয়েছে";
    await issued.save();
    await writeAudit({
      eventKind: "EXAM_SCRIPT_BATCH_CANCELLED",
      actorId,
      targetId: issued._id,
      targetKind: "ExamScriptBatch",
      meta: { examId: idStr(issued.examId), paperId: idStr(issued.paperId), round: issued.round, reason: issued.cancelReason, viaCustody: true },
    });
  }
  const back = await ExamScriptBatch.findOne({ returnCustodyEventId: ref, status: "SUBMITTED" });
  if (back) {
    back.returnCustodyEventId = undefined;
    await back.save();
  }
}

// ---------------------------------------------------------------------------
// Multi-class handover (ExamScriptGroupService) — the same rules, reused.
// ---------------------------------------------------------------------------

export type { CheckedBatch };
export const validateNewBatch = validateBatch;
export const persistCheckedBatch = persistBatch;

/** Submit one class of a multi-class handover without its own notice. `dryRun` only checks that every
 *  student is saved (so the group can refuse before submitting any class). */
export async function submitBatchQuietly(
  batch: IExamScriptBatch,
  actorId: string,
  opts: { dryRun: boolean },
): Promise<IExamScriptBatch> {
  if (!opts.dryRun) return finishSubmit(batch, actorId, null, true);
  if (batch.status !== "ACCEPTED") throw new ExamError("আগে খাতা গ্রহণ (অ্যাকসেপ্ট) করুন");
  const paper = await ExamPaper.findById(batch.paperId);
  if (!paper) throw new ExamError("বিষয়পত্র পাওয়া যায়নি");
  if (paper.tabulatedAt) throw new ExamError("সংকলিত বিষয়পত্রের ব্যাচ জমা দেওয়া যাবে না");
  const lists = await questionListsFor(paper, batch.studentIds.map(idStr));
  const saved = await savedStudentIds(batch, lists.keys());
  const unsaved = batch.studentIds.filter((s) => !saved.has(idStr(s))).length;
  if (unsaved > 0) {
    throw new ExamError(`${bnNum(unsaved)} জন শিক্ষার্থীর নম্বর এখনো সংরক্ষণ হয়নি — সবার নম্বর সংরক্ষণ করে জমা দিন`);
  }
  return batch;
}
