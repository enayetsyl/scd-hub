/**
 * ExamPaperPrintService (exam flow EF-5, D-#1694) — a FINAL exam paper goes to the Office print queue by itself.
 *
 *   approveExamPaperFinal  ->  queueExamPaperPrint   one REQUESTED PrintRequest per paper (idempotent)
 *   finalizeExamPaper(false) -> withdrawExamPaperPrint  a still-REQUESTED job is cancelled; a PRINTED /
 *                                                        DELIVERED one is flagged (the printed copies are stale)
 *
 * The job is created through the same `createPrintRequest` as every other source, on its `trusted` internal path
 * (the draft is already known to be FINAL), requester = whoever finalised. Copies = the class's enrolled students
 * (copiesMode CLASS_ENROLLED); the Office may change that with a reason (`adjustPrintCopies`).
 *
 * Both calls are best-effort for the caller: a print-queue hiccup must never undo the reviewer's approval.
 */
import { Types } from "mongoose";
import { PrintRequest } from "../../printing/models/PrintRequest";
import { createPrintRequest } from "../../printing/services/PrintRequestService";
import { Class } from "../../foundation/models/Class";
import { Student } from "../../foundation/models/Student";
import { currentYearFilter } from "../../foundation/services/currentYear";
import { writeAudit } from "../../platform/services/AuditService";
import { emitPrintRequested } from "../../notifications/services/emitters";
import { User } from "../../foundation/models/User";
import { publishRealtime } from "../../realtime/bus";
import type { IExamPaperDraft } from "../models/ExamPaperDraft";

/** Active students of a class (current year's class row); `sectionId` narrows to one শাখা. */
export async function enrolledCount(classId: Types.ObjectId | string, sectionId?: Types.ObjectId | string | null): Promise<number> {
  return Student.countDocuments({ classId, active: true, ...(sectionId ? { sectionId } : {}) });
}

/** The current year's class row for a roster level (-1 Nursery … 5), or null. */
export async function classOfLevel(level: number): Promise<{ _id: Types.ObjectId } | null> {
  const rows = (await Class.find({ level, ...(await currentYearFilter()) })
    .select("_id")
    .sort({ _id: 1 })
    .limit(1)
    .lean()) as unknown as Array<{ _id: Types.ObjectId }>;
  return rows[0] ?? null;
}

/** Create (or return the existing) print job for a FINAL paper. */
export async function queueExamPaperPrint(paper: IExamPaperDraft, actorId: string) {
  // One live job per draft: a REQUESTED one, or a printed one that is still current (not flagged stale).
  const existing = await PrintRequest.findOne({
    examPaperDraftId: paper._id,
    copiesMode: "CLASS_ENROLLED",
    $or: [{ status: "REQUESTED" }, { status: { $in: ["PRINTED", "DELIVERED"] }, examPaperStale: { $ne: true } }],
  });
  if (existing) return existing;

  const cls = await classOfLevel(paper.classLevel);
  const copies = cls ? Math.max(1, await enrolledCount(cls._id)) : 1;
  const doc = await createPrintRequest({
    title: paper.titleBn,
    purpose: "EXAM",
    sourceType: "EXAM_PAPER",
    examPaperDraftId: String(paper._id),
    copies,
    copiesMode: cls ? "CLASS_ENROLLED" : "FIXED",
    ...(cls ? { copiesClassId: String(cls._id), classId: String(cls._id) } : {}),
    subject: paper.subject,
    notes: cls ? undefined : "শ্রেণির ভর্তি সংখ্যা পাওয়া যায়নি — কপির সংখ্যা নিজে ঠিক করুন।",
    requestedBy: actorId,
    trusted: true,
  });
  await writeAudit({
    eventKind: "EXAM_PAPER_PRINT_QUEUED",
    actorId,
    targetId: paper._id,
    targetKind: "ExamPaperDraft",
    meta: { printRequestId: String(doc._id), copies },
  });
  // `trusted` skips the queue's own nudge; the Office should still hear about a new exam paper.
  try {
    const requester = await User.findById(actorId).select("name").lean();
    await emitPrintRequested({ printRequestId: String(doc._id), title: doc.title, requesterName: requester?.name ?? "" });
  } catch (err) {
    console.warn("exam paper print notice failed:", (err as Error)?.message);
  }
  return doc;
}

/** A paper was reopened: cancel its still-waiting job, flag a printed one. Returns what happened. */
export async function withdrawExamPaperPrint(paper: IExamPaperDraft, actorId: string): Promise<"cancelled" | "flagged" | "none"> {
  // Both can exist at once (a printed original plus a waiting reprint): cancel the waiting ones AND flag the printed ones.
  let result: "cancelled" | "flagged" | "none" = "none";
  const waitingJobs = await PrintRequest.find({ examPaperDraftId: paper._id, status: "REQUESTED" });
  for (const waiting of waitingJobs) {
    waiting.status = "CANCELLED";
    waiting.cancelledBy = new Types.ObjectId(actorId);
    waiting.cancelledAt = new Date();
    waiting.cancelReason = "প্রশ্নপত্রটি আবার খোলা হয়েছে";
    await waiting.save();
    await writeAudit({
      eventKind: "EXAM_PAPER_PRINT_WITHDRAWN",
      actorId,
      targetId: paper._id,
      targetKind: "ExamPaperDraft",
      meta: { printRequestId: String(waiting._id), result: "cancelled" },
    });
    publishRealtime("print_queue", { op: "cancelled", id: String(waiting._id) });
    result = "cancelled";
  }
  const printedJobs = await PrintRequest.find({ examPaperDraftId: paper._id, status: { $in: ["PRINTED", "DELIVERED"] }, examPaperStale: { $ne: true } });
  for (const printed of printedJobs) {
    printed.examPaperStale = true;
    const note = "⚠ প্রশ্নপত্রটি ছাপার পরে আবার খোলা হয়েছে — ছাপা কপি পুরোনো হতে পারে।";
    printed.notes = [printed.notes, note].filter(Boolean).join("\n").slice(0, 2000);
    await printed.save();
    await writeAudit({
      eventKind: "EXAM_PAPER_PRINT_WITHDRAWN",
      actorId,
      targetId: paper._id,
      targetKind: "ExamPaperDraft",
      meta: { printRequestId: String(printed._id), result: "flagged" },
    });
    publishRealtime("print_queue", { op: "flagged", id: String(printed._id) });
    if (result === "none") result = "flagged";
  }
  return result;
}
