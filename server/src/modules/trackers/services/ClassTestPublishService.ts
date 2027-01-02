/**
 * ClassTestPublishService (CT-3, prd-tracker-class-test §5/§8, D-#121/#122/#160) —
 * publish / unpublish a class-test result (per-student OR whole-exam) and deliver it
 * to guardians on the existing rails.
 *
 *   publishResult / publishExam   — stamp `publishedAt = now` + **`$inc publishedVersion`**
 *                                   (the field exists from CT-2), then deliver: a wa.me
 *                                   click-to-send link for EVERY family with a phone
 *                                   (ADR-003) + an in-app Notification for login-enabled
 *                                   guardians via the emit() seam (D-#72). Contact-only
 *                                   families stay wa.me-only (D-#31).
 *   unpublishResult / unpublishExam — clear `publishedAt` (pull from the guardian card);
 *                                   `publishedVersion` is LEFT as-is, so the next publish
 *                                   bumps it again → a fresh dedupeKey → RE-notify (D-#122).
 *
 * Message bodies are NOT inline strings — they render from the merged Message-Templates
 * registry (`class_test.result.*`, built on MT-1 per D-#131). **N+1 guard** (the recorded
 * MT follow-up + the VC-4 precedent): the title renders ONCE per batch and each per-student
 * body ONCE per student; renderTemplate is NEVER called inside the per-guardian loop (the
 * emitter takes pre-rendered text).
 *
 * Write-scope (`tracker:write` + `assertCanWrite` on the result's section) is enforced by
 * the RESOLVER — this service trusts the actor. The dedupeKey carries `publishedVersion`
 * so a re-publish re-notifies. Identity-plane; NO corpus path (ADR-005).
 */
import { Types } from "mongoose";
import { HW_SUBJECT_LABELS_BN } from "@scd/shared";
import { ClassTest, type IClassTest } from "../models/ClassTest";
import { ClassTestResult, type IClassTestResult } from "../models/ClassTestResult";
import { Student } from "../../foundation/models/Student";
import { renderTemplate } from "../../templates/services/MessageTemplateService";
import {
  emitClassTestGuardianResult,
  emitCtResultSubmitted,
  emitCtResultPublished,
} from "../../notifications/services/emitters";
import { writeAudit } from "../../platform/services/AuditService";
import { marksSnapshotDiff, recordMarksCorrection, snapshotOf } from "./ClassTestCorrectionService";
import { ClassTestResultError } from "./ClassTestResultService";
import { startScriptClock } from "./ClassTestScriptService";
import { personName } from "../../../lib/personName";
import { recordPlaceMistake } from "../../staff-mistakes/services/StaffMistakeNoteService";
import { approvalFlagCount, assertNoSubmitBlockers, submittedFlagCount } from "./ClassTestRecheckService";
import { bnNum } from "../../../lib/bnNum";
import { appNow } from "../../../lib/devClock";
import { guardianObjectiveLabels, guardianObjectiveWord } from "./ClassTestWeakObjectiveService";

// ---------------------------------------------------------------------------
// Message build (rendered from the MT registry; §8 Regular / Excellent / Absent)
// ---------------------------------------------------------------------------

export type ClassTestMessageKind = "regular" | "excellent" | "absent";

/** Which §8 template a result maps to: ABSENT → absent; PRESENT with a teacher-entered
 *  weakness OR a picked weak objective (D-#1430, `hasObjectives`) → regular (feedback);
 *  PRESENT with neither → excellent (D-#122/§8). */
export function classTestMessageKind(
  result: { status: string; weakness?: string | null },
  hasObjectives = false,
): ClassTestMessageKind {
  if (result.status === "ABSENT") return "absent";
  const hasWeakness = !!(result.weakness && result.weakness.trim().length > 0);
  return hasWeakness || hasObjectives ? "regular" : "excellent";
}

/** dd/mm/yyyy (the VC-4 guardian-message convention). */
export function formatDateBn(d: Date): string {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${d.getFullYear()}`;
}

interface ResultLike {
  status: string;
  marks?: number | null;
  weakness?: string | null;
  guardianAction?: string | null;
  /** D-#1360 picks. Only read on a PRESENT result; the message names them at objective grain. */
  weakLoCodes?: string[] | null;
}

/** Render the per-student Bangla body for a published result (once per student). */
export async function buildClassTestResultMessage(
  result: ResultLike,
  test: { subject: string; testNumber: number; examDate: Date; totalMarks: number },
  studentName: string,
): Promise<{ kind: ClassTestMessageKind; messageBn: string }> {
  // D-#1430: picked weak objectives count as feedback even with no weakness text. Objective
  // grain only (D-#925) — names, never codes; a sub-objective reads as its parent. This line is
  // not behind the mastery switch (the picks are a class-test record).
  const pickedCodes = result.status === "ABSENT" ? [] : result.weakLoCodes ?? [];
  const objectiveLabels = pickedCodes.length > 0 ? (await guardianObjectiveLabels([pickedCodes]))[0] : [];
  const kind = classTestMessageKind(result, objectiveLabels.length > 0);
  const subjectBn = (HW_SUBJECT_LABELS_BN as Record<string, string>)[test.subject] ?? test.subject;
  let messageBn: string;
  if (kind === "absent") {
    messageBn = await renderTemplate("class_test.result.absent.body", {
      StudentName: studentName,
      TestDate: formatDateBn(new Date(test.examDate)),
      Subject: subjectBn,
      TestNumber: test.testNumber,
    });
  } else if (kind === "excellent") {
    messageBn = await renderTemplate("class_test.result.excellent.body", {
      StudentName: studentName,
      Subject: subjectBn,
      TestNumber: test.testNumber,
      Marks: result.marks ?? 0,
      TotalMarks: test.totalMarks,
    });
  } else {
    const weaknessLines: string[] = [];
    if (result.weakness && result.weakness.trim().length > 0) weaknessLines.push(result.weakness.trim());
    if (objectiveLabels.length > 0) {
      const word = (await guardianObjectiveWord(true)) ?? "";
      weaknessLines.push(`দুর্বল ${word}: ${objectiveLabels.join("، ")}`);
    }
    messageBn = await renderTemplate("class_test.result.regular.body", {
      StudentName: studentName,
      Subject: subjectBn,
      TestNumber: test.testNumber,
      Marks: result.marks ?? 0,
      TotalMarks: test.totalMarks,
      Weakness: weaknessLines.join("\n"),
      GuardianAction: result.guardianAction ?? "",
    });
  }
  return { kind, messageBn };
}

// ---------------------------------------------------------------------------
// wa.me link (ADR-003 — always a MANUAL click-to-send)
// ---------------------------------------------------------------------------

function waLinkFor(phone: string | undefined | null, message: string): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^\d]/g, "");
  if (!digits) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

export interface ClassTestMessageRecipient {
  studentId: string;
  studentName: string;
  kind: ClassTestMessageKind;
  messageBn: string;
  /** wa.me link for the family phone (null when no phone on file). */
  waLink: string | null;
  /** True when the family has no phone → only the in-app inbox path applies. */
  unreachableByWa: boolean;
  /** Login-enabled guardian ids that got an in-app inbox row. */
  notifiedGuardianIds: string[];
  /** The version this publish stamped (part of the dedupeKey). */
  publishedVersion: number;
}

export interface PublishResultOutcome {
  testId: string;
  recipients: ClassTestMessageRecipient[];
  unreachableCount: number;
}

type StudentLite = { _id: Types.ObjectId; name: string; nameBn?: string; phone?: string };

/** Deliver ONE already-published result row (title pre-rendered, body rendered here once). */
async function deliverResult(
  test: IClassTest,
  doc: IClassTestResult,
  student: StudentLite | undefined,
  titleBn: string,
): Promise<ClassTestMessageRecipient> {
  const studentName = personName(student, "শিক্ষার্থী");
  const { kind, messageBn } = await buildClassTestResultMessage(
    { status: doc.status, marks: doc.marks ?? null, weakness: doc.weakness, guardianAction: doc.guardianAction, weakLoCodes: doc.weakLoCodes },
    { subject: test.subject, testNumber: test.testNumber, examDate: test.examDate, totalMarks: test.totalMarks },
    studentName,
  );
  const waLink = waLinkFor(student?.phone, messageBn);
  const notifiedGuardianIds = await emitClassTestGuardianResult({
    testId: test._id,
    studentId: doc.studentId,
    sectionId: test.sectionId ?? null,
    publishedVersion: doc.publishedVersion,
    titleBn,
    messageBn,
  });
  return {
    studentId: doc.studentId.toString(),
    studentName,
    kind,
    messageBn,
    waLink,
    unreachableByWa: !waLink,
    notifiedGuardianIds,
    publishedVersion: doc.publishedVersion,
  };
}

async function loadPrintedTest(testId: string): Promise<IClassTest> {
  const test = (await ClassTest.findById(testId).lean()) as IClassTest | null;
  if (!test) throw new ClassTestResultError("Class test not found");
  if (test.status !== "PRINTED") {
    throw new ClassTestResultError("Only a printed (official) exam's results can be published");
  }
  return test;
}

async function loadStudents(studentIds: Types.ObjectId[]): Promise<Map<string, StudentLite>> {
  const students = (await Student.find({ _id: { $in: studentIds } })
    .select("name nameBn phone")
    .lean()) as unknown as StudentLite[];
  return new Map(students.map((s) => [s._id.toString(), s]));
}

// ---------------------------------------------------------------------------
// Publish — per-student (J4)
// ---------------------------------------------------------------------------

export async function publishResult(testId: string, studentId: string, actorId: string): Promise<PublishResultOutcome> {
  const test = await loadPrintedTest(testId);

  // D-#945: what guardians were last shown, before this publish replaces it.
  const prior = (await ClassTestResult.findOne({ testId: new Types.ObjectId(testId), studentId: new Types.ObjectId(studentId) })
    .select("marks status enteredBy publishedSnapshot submittedAt")
    .lean()) as unknown as (Parameters<typeof marksSnapshotDiff>[0] & { _id: Types.ObjectId; submittedAt?: Date | null }) | null;
  if (!prior) throw new ClassTestResultError("No result entered for this student — nothing to publish");
  const changed = marksSnapshotDiff(prior);

  // Stamp + bump atomically; a non-existent result can't be published. CT-RC: this is
  // also how a HELD row is released, so the hold goes with it. A row released on its own
  // (after a hold / send-back) is handed off: it keeps or gains a submit stamp and loses any
  // old send-back, so the teacher's board stops showing the test as due (30 Nov 2026).
  const now = new Date();
  const doc = (await ClassTestResult.findOneAndUpdate(
    { testId: new Types.ObjectId(testId), studentId: new Types.ObjectId(studentId) },
    {
      $set: { publishedAt: now, publishedSnapshot: snapshotOf(prior), recheckHold: null, submittedAt: prior.submittedAt ?? now },
      $unset: { sendBackReason: "", sendBackAt: "", sendBackBy: "" },
      $inc: { publishedVersion: 1 },
    },
    { new: true },
  )) as IClassTestResult | null;
  if (!doc) throw new ClassTestResultError("No result entered for this student — nothing to publish");

  const titleBn = await renderTemplate("class_test.result.title");
  const studentById = await loadStudents([doc.studentId]);
  const recipient = await deliverResult(test, doc, studentById.get(doc.studentId.toString()), titleBn);

  await writeAudit({
    eventKind: "CLASS_TEST_RESULT_PUBLISHED",
    actorId,
    targetId: doc._id,
    targetKind: "ClassTestResult",
    meta: { mode: "student", ctId: test.ctId, testId, studentId, publishedVersion: doc.publishedVersion },
  });
  if (changed) await recordMarksCorrection({ testId, rows: [{ studentId, diff: changed }], actorId, at: new Date() });

  // CS-1 (D-#715): the first release starts the script clock — the teacher now owes
  // the paper to the Office. A no-op once the test is already in the flow.
  await startScriptClock(testId);

  return { testId, recipients: [recipient], unreachableCount: recipient.unreachableByWa ? 1 : 0 };
}

/** Run `fn` over `items` with at most `limit` in flight; results keep the input order. */
async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ---------------------------------------------------------------------------
// Publish — whole exam, bulk (J4). Title rendered ONCE; body ONCE per student.
// ---------------------------------------------------------------------------

export async function publishExam(testId: string, actorId: string): Promise<PublishResultOutcome> {
  const test = await loadPrintedTest(testId);

  const all = (await ClassTestResult.find({ testId: new Types.ObjectId(testId) })
    .select("_id studentId marks status enteredBy publishedSnapshot publishedAt recheckHold")
    .lean()) as unknown as Array<{ _id: Types.ObjectId; studentId: Types.ObjectId; publishedAt?: Date | null; recheckHold?: unknown } & Parameters<typeof marksSnapshotDiff>[0]>;
  if (all.length === 0) {
    throw new ClassTestResultError("No results entered for this exam — nothing to publish");
  }
  // CT-RC Option B: a row the approver HELD to see the paper waits; it is released on
  // its own (publishResult) once the Principal has looked at the script.
  const notHeld = all.filter((r) => !r.recheckHold);
  // Owner 2026-11-30: a re-publish reaches only the guardians who have not yet seen this
  // result — a row never published, or one whose marks changed since guardians last saw it.
  // Already-published, unchanged rows are skipped entirely (no stamp, no version bump, no notice).
  const existing = notHeld.filter((r) => !r.publishedAt || marksSnapshotDiff(r) !== null);
  const skippedAlreadyPublished = notHeld.length - existing.length;

  const titleBn = existing.length > 0 ? await renderTemplate("class_test.result.title") : ""; // N+1 guard: once per batch
  const studentById = await loadStudents(existing.map((r) => r.studentId));

  const corrections: { studentId: Types.ObjectId; diff: NonNullable<ReturnType<typeof marksSnapshotDiff>> }[] = [];
  for (const row of existing) {
    const changed = marksSnapshotDiff(row);
    if (changed) corrections.push({ studentId: row.studentId, diff: changed });
  }
  // Stamp + bump each row, then deliver (body rendered once per student inside deliverResult).
  // Delivery runs 5 at a time; results keep the original row order.
  // A row that fails is put back exactly as it was (so the skip rule above never hides a
  // guardian who was not told) and the batch still finishes; the caller hears about it at the end.
  let failed = 0;
  const settled = await mapWithConcurrency(existing, 5, async (row) => {
    let stamped = false;
    try {
      const doc = (await ClassTestResult.findByIdAndUpdate(
        row._id,
        { $set: { publishedAt: appNow(), publishedSnapshot: snapshotOf(row) }, $inc: { publishedVersion: 1 } },
        { new: true },
      )) as IClassTestResult | null;
      if (!doc) return null;
      stamped = true;
      return await deliverResult(test, doc, studentById.get(doc.studentId.toString()), titleBn);
    } catch (err) {
      failed++;
      console.error(`class-test publish: row ${row._id.toString()} failed (rolled back, retry publishes it):`, err);
      if (stamped) {
        const prev = row as { publishedAt?: Date | null; publishedSnapshot?: unknown };
        await ClassTestResult.updateOne(
          { _id: row._id },
          { $set: { publishedAt: prev.publishedAt ?? null, publishedSnapshot: prev.publishedSnapshot ?? null }, $inc: { publishedVersion: -1 } },
        ).catch((e) => console.error(`class-test publish: rollback of row ${row._id.toString()} failed:`, e));
      }
      return null;
    }
  });
  const recipients = settled.filter((r): r is ClassTestMessageRecipient => r !== null);
  const failedStudentIds = new Set(
    existing.filter((_, i) => settled[i] === null).map((r) => r.studentId.toString()),
  );
  if (failed > 0) {
    // Corrections only for rows that really went out.
    for (let i = corrections.length - 1; i >= 0; i--) {
      if (failedStudentIds.has(corrections[i].studentId.toString())) corrections.splice(i, 1);
    }
  }
  const unreachableCount = recipients.filter((r) => r.unreachableByWa).length;

  await writeAudit({
    eventKind: "CLASS_TEST_RESULT_PUBLISHED",
    actorId,
    targetId: test._id,
    targetKind: "ClassTest",
    meta: {
      mode: "exam",
      ctId: test.ctId,
      recipientCount: recipients.length,
      notifiedCount: recipients.reduce((n, r) => n + r.notifiedGuardianIds.length, 0),
      unreachableCount,
      skippedAlreadyPublished,
      failedCount: failed,
    },
  });
  // D-#945: children whose shown marks changed are the entrant's correction to explain.
  await recordMarksCorrection({ testId, rows: corrections, actorId, at: appNow() });

  // CS-1 (D-#715): the first release starts the script clock (no-op on a re-publish).
  if (recipients.length > 0) await startScriptClock(testId);

  // CT-8 notify: the exam's ACCOUNTABLE subject teacher learns the release went out
  // (not the entrant — an admin registering on a teacher's behalf must not swallow
  // the teacher's notification). Deduped on the max stamped version; a republish now stamps
  // only never-published / changed rows, so releasing late rows (still v1) does not re-notify
  // the teacher — the script clock is already running (owner 2026-11-30).
  const notifyTeacherId = test.teacherId ?? test.requestedBy;
  if (notifyTeacherId && recipients.length > 0) {
    const subjectBn = (HW_SUBJECT_LABELS_BN as Record<string, string>)[test.subject] ?? test.subject;
    await emitCtResultPublished({
      testId,
      ctId: test.ctId,
      teacherUserId: notifyTeacherId.toString(),
      publishedVersion: recipients.reduce((m, r) => Math.max(m, r.publishedVersion), 0),
      titleBn: "ক্লাস টেস্টের ফলাফল প্রকাশিত হয়েছে",
      // CT-RC (owner 2026-11-10): the moment the paper changes hands — Office first,
      // never straight to the students.
      bodyBn: `আপনার ${subjectBn} ক্লাস টেস্টের (${test.ctId}) ফলাফল প্রকাশিত হয়েছে। এখন খাতা অফিসে জমা দিন — শিক্ষার্থীদের নয়।`,
    });
  }

  if (failed > 0) {
    throw new ClassTestResultError(
      `${failed} result(s) could not be published (the rest went out) — approve again to publish them`,
    );
  }
  return { testId, recipients, unreachableCount };
}

// ---------------------------------------------------------------------------
// Unpublish — clears publishedAt (publishedVersion is LEFT as-is so a later
// republish bumps it → fresh dedupeKey → re-notify). No guardian delivery.
// ---------------------------------------------------------------------------

export interface UnpublishOutcome {
  testId: string;
  unpublishedCount: number;
}

export async function unpublishResult(testId: string, studentId: string, actorId: string): Promise<UnpublishOutcome> {
  const test = (await ClassTest.findById(testId).lean()) as IClassTest | null;
  if (!test) throw new ClassTestResultError("Class test not found");

  // Retract to DRAFT (CT-8): clear the release AND the submission, so a corrected row
  // must be re-submitted → re-approved (no silent re-appearance on the guardian card).
  const doc = (await ClassTestResult.findOneAndUpdate(
    { testId: new Types.ObjectId(testId), studentId: new Types.ObjectId(studentId), publishedAt: { $ne: null } },
    { $set: { publishedAt: null }, $unset: { submittedAt: "", submittedBy: "" } },
    { new: true },
  )) as IClassTestResult | null;
  if (!doc) throw new ClassTestResultError("This student's result is not published");

  await writeAudit({
    eventKind: "CLASS_TEST_RESULT_UNPUBLISHED",
    actorId,
    targetId: doc._id,
    targetKind: "ClassTestResult",
    meta: { mode: "student", ctId: test.ctId, testId, studentId },
  });

  return { testId, unpublishedCount: 1 };
}

export async function unpublishExam(testId: string, actorId: string): Promise<UnpublishOutcome> {
  const test = (await ClassTest.findById(testId).lean()) as IClassTest | null;
  if (!test) throw new ClassTestResultError("Class test not found");

  const res = await ClassTestResult.updateMany(
    { testId: new Types.ObjectId(testId), publishedAt: { $ne: null } },
    { $set: { publishedAt: null }, $unset: { submittedAt: "", submittedBy: "" } },
  );
  const unpublishedCount = (res as { modifiedCount?: number }).modifiedCount ?? 0;

  await writeAudit({
    eventKind: "CLASS_TEST_RESULT_UNPUBLISHED",
    actorId,
    targetId: test._id,
    targetKind: "ClassTest",
    meta: { mode: "exam", ctId: test.ctId, unpublishedCount },
  });

  return { testId, unpublishedCount };
}

// ---------------------------------------------------------------------------
// CT-8 approval gate — teacher SUBMITS, Office/Principal APPROVES / SENDS BACK.
// Guardian visibility stays `publishedAt != null`, set only by approve (= publishExam).
// ---------------------------------------------------------------------------

export interface SubmitOutcome {
  testId: string;
  count: number;
}

/** Teacher: propose the exam's DRAFT results for release. Sets submittedAt (guardian
 *  does NOT see yet) and clears any prior send-back. PRINTED-only; needs entered rows. */
export async function submitExam(
  testId: string,
  actorId: string,
  opts: { scriptReminderAck?: boolean | null } = {},
): Promise<SubmitOutcome> {
  const test = await loadPrintedTest(testId);
  const oid = new Types.ObjectId(testId);
  if ((await ClassTestResult.countDocuments({ testId: oid })) === 0) {
    throw new ClassTestResultError("No results entered for this exam — nothing to submit");
  }

  // D-#640: is there anything here that is actually NOT submitted yet? A row that
  // is unsubmitted, or one the office sent back for another look. If not, this
  // press changes nothing, and the work below would do two harmful things: move
  // every row's `submittedAt` forward (making the teacher look later than they
  // were, since the reports read the newest stamp), and — because the dedupe key
  // is anchored on that stamp so a genuine re-submit CAN re-notify (D-#628 lesson)
  // — put a second identical "অনুমোদন করুন" row in every approver's inbox. The
  // owner saw exactly that on prod: CT-C4-ENG-0004 twice, one minute apart, from
  // a teacher pressing a button that gave no sign the first press had landed.
  // The button now goes inert once everything is in (D-#633); this makes the
  // no-op harmless no matter what the caller does.
  const actionable = await ClassTestResult.countDocuments({
    testId: oid,
    publishedAt: null,
    $or: [{ submittedAt: null }, { sendBackAt: { $ne: null } }],
  });
  if (actionable === 0) return { testId, count: 0 };

  // CT-RC: a mark far from the student's own level (or the whole class unusually
  // high) needs the teacher's "I checked the script again" tick before it can go up.
  // Enforced here, not only on the screen, so an older installed app cannot skip it.
  await assertNoSubmitBlockers(testId);

  const submittedAt = appNow();
  const res = await ClassTestResult.updateMany(
    { testId: oid, publishedAt: null },
    {
      $set: { submittedAt, submittedBy: new Types.ObjectId(actorId) },
      $unset: { sendBackReason: "", sendBackAt: "", sendBackBy: "" },
    },
  );
  const count = (res as { modifiedCount?: number }).modifiedCount ?? 0;
  await writeAudit({
    eventKind: "CLASS_TEST_RESULT_SUBMITTED",
    actorId,
    targetId: oid,
    targetKind: "ClassTest",
    // CT-RC: the teacher tapped "বুঝেছি" on the script hand-in pop-up (an older app
    // sends nothing → null, never false).
    meta: { testId, count, scriptReminderAck: opts.scriptReminderAck ?? null },
  });

  // CT-8 notify: every approver (active Principal/Office) learns results await
  // their review. Deduped on this submit's stamp, so a re-submit re-notifies.
  // CT-RC: the notice says up front how many unusual marks the approver will see.
  const subjectBn = (HW_SUBJECT_LABELS_BN as Record<string, string>)[test.subject] ?? test.subject;
  let flagged = 0;
  try {
    flagged = await submittedFlagCount(testId);
  } catch {
    flagged = 0; // the notice is best-effort; never fail a landed submit over its wording
  }
  await emitCtResultSubmitted({
    testId,
    ctId: test.ctId,
    submittedAtMs: submittedAt.getTime(),
    titleBn: "ক্লাস টেস্টের ফলাফল জমা হয়েছে",
    bodyBn:
      `${subjectBn} ক্লাস টেস্ট (${test.ctId}) ফলাফল জমা হয়েছে — অনুমোদন করুন।` +
      (flagged > 0 ? ` ${bnNum(flagged)}টি অস্বাভাবিক নম্বর · শিক্ষক দ্বিতীয়বার দেখেছেন।` : ""),
  });

  return { testId, count };
}

/** Teacher: recall a pending submission back to DRAFT so it can be edited. */
export async function recallExam(testId: string, actorId: string): Promise<SubmitOutcome> {
  const oid = new Types.ObjectId(testId);
  const res = await ClassTestResult.updateMany(
    { testId: oid, submittedAt: { $ne: null }, publishedAt: null },
    { $unset: { submittedAt: "", submittedBy: "" } },
  );
  const count = (res as { modifiedCount?: number }).modifiedCount ?? 0;
  await writeAudit({
    eventKind: "CLASS_TEST_RESULT_RECALLED",
    actorId,
    targetId: oid,
    targetKind: "ClassTest",
    meta: { testId, count },
  });
  return { testId, count };
}

/** Office/Principal: send a submission back to the teacher (→ DRAFT) with a reason. */
export async function sendBackExam(testId: string, actorId: string, reason: string): Promise<SubmitOutcome> {
  const trimmed = reason.trim();
  if (!trimmed) throw new ClassTestResultError("A send-back reason is required");
  const oid = new Types.ObjectId(testId);
  // D-#953: who submitted the rows going back (the stamp is cleared below).
  let submitters: string[] = [];
  try {
    submitters = (await ClassTestResult.distinct("submittedBy", { testId: oid, submittedAt: { $ne: null }, publishedAt: null })).map(String);
  } catch {
    submitters = []; // the record is best-effort; the send-back goes ahead
  }
  const res = await ClassTestResult.updateMany(
    { testId: oid, submittedAt: { $ne: null }, publishedAt: null },
    {
      $unset: { submittedAt: "", submittedBy: "" },
      $set: { sendBackReason: trimmed, sendBackAt: new Date(), sendBackBy: new Types.ObjectId(actorId) },
    },
  );
  const count = (res as { modifiedCount?: number }).modifiedCount ?? 0;
  if (count === 0) throw new ClassTestResultError("No submitted results to send back");
  await writeAudit({
    eventKind: "CLASS_TEST_RESULT_SENT_BACK",
    actorId,
    targetId: oid,
    targetKind: "ClassTest",
    meta: { testId, count, reason: trimmed },
  });
  for (const owner of submitters) {
    await recordPlaceMistake({ kind: "CT_RESULT_SENT_BACK", tier: 2, refKey: testId, ownerId: owner, correctedBy: actorId, at: new Date(), line: `ফল ফেরত পাঠানো হয়েছে: "${trimmed}"` });
  }
  return { testId, count };
}

/** Office/Principal: APPROVE = release + guardian delivery. Requires the teacher to
 *  have submitted (the gate direction); reuses publishExam for stamping + delivery. */
export async function approveExam(
  testId: string,
  actorId: string,
  opts: { flagsReviewed?: boolean | null } = {},
): Promise<PublishResultOutcome> {
  const oid = new Types.ObjectId(testId);
  const submitted = await ClassTestResult.countDocuments({ testId: oid, submittedAt: { $ne: null }, publishedAt: null });
  if (submitted === 0) {
    throw new ClassTestResultError("No submitted results to approve — the teacher must submit first");
  }
  // CT-RC: flagged marks in this submission need the approver's own "I have looked at
  // the unusual marks" tick. An older app sends no flag → a Bangla refusal with the
  // reason, never a schema error (the D-#713 lesson).
  const flagged = await approvalFlagCount(testId);
  if (flagged > 0 && !opts.flagsReviewed) {
    throw new ClassTestResultError(
      `${bnNum(flagged)}টি অস্বাভাবিক নম্বর আছে। অনুমোদনের আগে সেগুলো দেখে "অস্বাভাবিক নম্বরগুলো আমি দেখেছি" টিক দিন।`,
    );
  }
  if (flagged > 0) {
    const held = await ClassTestResult.countDocuments({ testId: oid, publishedAt: null, recheckHold: { $ne: null } });
    await writeAudit({
      eventKind: "CLASS_TEST_RECHECK_REVIEWED",
      actorId,
      targetId: oid,
      targetKind: "ClassTest",
      meta: { testId, flagged, held },
    });
  }
  return publishExam(testId, actorId);
}
