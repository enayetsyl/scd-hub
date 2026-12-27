/**
 * Event-driven emitters (N-1, D-#72) — one thin, BEST-EFFORT wrapper per event,
 * each calling only NotificationService.emit() (the single door). Every wrapper
 * swallows its own failure with a server-side log: a notification problem must
 * never block or roll back the host mutation (publish / transition / assign) —
 * the same posture D-#75 sets for the push channel.
 *
 * The four phase-1 events (PRD §7 N-1):
 *   class-note publish → login-enabled guardians   (N1.3, R5.4 partial)
 *   HW chase reaches 3 → the section's class teacher (N1.4, §7.2/D-#34/D-#45)
 *   plan-review round assigned → the reviewer        (N1.5)
 *   cover assigned → the covering teacher            (N1.6; cancel emits nothing)
 *
 * Identity-plane only (reads roster/guardian linkage to resolve recipients);
 * no corpus path (N5.1).
 */
import { ROUTINE_SUBJECT_LABELS_BN, ROSTER_CLASS_LABELS_BN, subjectLabel, NOTIFICATION_KINDS, WORK_CLAIM_REJECT_REASON_LABELS_BN, HW_SUBJECT_LABELS_BN, FINANCE_CHANGE_KIND_LABELS_BN, type FinanceChangeKind } from "@scd/shared";
import type { WorkClaimRejectReason, HwSubject, StaffMistakeKind } from "@scd/shared";
import { STAFF_MISTAKE_KIND_TITLE_BN } from "@scd/shared";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { emit } from "./NotificationService";
import { renderTemplate } from "../../templates/services/MessageTemplateService";
import { Student } from "../../foundation/models/Student";
import { Guardian } from "../../foundation/models/Guardian";
import { User } from "../../foundation/models/User";
import { GuardianLink } from "../../foundation/models/GuardianLink";
import { Section } from "../../foundation/models/Section";
import { Class } from "../../foundation/models/Class";
import { RoutineSlot } from "../../routine/models/RoutineSlot";
import { SubjectGroupMembership } from "../../routine/models/SubjectGroupMembership";
import { dateKeyOf } from "../../attendance/dates";
import { actingAsFilter } from "../../foundation/services/RoleScope";
import { holderIdsOf } from "../../access-control/services/holders";
import { bnNum } from "../../../lib/bnNum";
import { personName } from "../../../lib/personName";
import { currentYearFilter } from "../../foundation/services/currentYear";

type IdLike = { toString(): string };

/** The best-effort contract, encoded once: an emitter failure is logged and
 *  swallowed — it must never throw into (or roll back) the host mutation.
 *  Every emitter body runs inside this; new emitters (N-2 scheduler) must too. */
async function bestEffort(label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (err) {
    console.error(`notification emit failed (${label} — never blocks the host operation):`, err);
  }
}

/** Every dedupe-key format lives HERE — one registry of prefixes, so a new
 *  kind can't silently collide with an existing one (a colliding key is eaten
 *  by the unique index as a "duplicate" and the notification never appears). */
const dedupeKeys = {
  /** Per slot+date+guardian: a re-publish the same day re-emits the same key → no-op. */
  classNotePublished: (slotId: string, dateKey: string, guardianId: string) =>
    `CNPUB:${slotId}:${dateKey}:${guardianId}`,
  /** Per student+item (PRD N1.4): a 4th chase re-emits the same key → no-op. */
  hwParentComms: (hwItemId: string, studentId: string) => `HWPC:${hwItemId}:${studentId}`,
  /** One auto-issue notice per SECTION per day (D-#314; per section since D-#730 — keyed by
   *  class, a বালিকা auto-issue on the same day as বালক was swallowed, and the Notification
   *  dedupeKey index is unique school-wide). */
  hwAutoIssued: (sectionId: string, dateKey: string) => `HWAI:${sectionId}:${dateKey}`,
  /** Per item+student+day+guardian (D-#260): every chase notifies the guardian, but
   *  re-chasing the same student the same day is a no-op for the inbox (once/day). */
  hwGuardianChase: (hwItemId: string, studentId: string, dateKey: string, guardianId: string) =>
    `HWCG:${hwItemId}:${studentId}:${dateKey}:${guardianId}`,
  /** Per resubmission record + guardian (D-#682). The record is created once, so
   *  the id alone would already be unique — the guardian is in the key anyway,
   *  because an entity-only key silently swallows the re-emit to a guardian who
   *  was linked to the child after the first send. */
  hwResubmitIssued: (recordId: string, guardianId: string) =>
    `HWRI:${recordId}:${guardianId}`,
  /** Per claim: the teacher is told once when it is filed. The Office NUDGE reuses
   *  this family with a day suffix so a nudge can re-notify without colliding. */
  workClaimFiled: (claimId: string) => `WCF:${claimId}`,
  workClaimNudged: (claimId: string, dateKey: string) => `WCN:${claimId}:${dateKey}`,
  /** WC-7: a handover is keyed per claim PER RECIPIENT. `workClaimFiled` is keyed on
   *  the claim alone, so re-emitting it for a new owner would be deduped against the
   *  original filing and the new teacher would be told nothing at all. */
  workClaimReassigned: (claimId: string, teacherId: string) => `WCRA:${claimId}:${teacherId}`,
  /** ONE digest row per recipient per rung per day (D-#554) — never one per claim.
   *  At hours-scale escalation the per-claim shape would put N rows a day into the
   *  Principal's inbox instead of one, and an unreadable inbox is an ignored one. */
  workClaimEscalated: (dateKey: string, rung: string, recipientId: string) =>
    `WCE:${dateKey}:${rung}:${recipientId}`,
  /** Per claim: the family is told exactly once how it ended. */
  workClaimResolved: (claimId: string) => `WCR:${claimId}`,
  /** RL-2: one return notice per student per day per teacher (D-#556). */
  studentReturned: (dateKey: string, studentId: string, teacherId: string) =>
    `SRET:${dateKey}:${studentId}:${teacherId}`,
  /** Per assignment: re-running the host mutation can't double-notify. */
  reviewAssigned: (assignmentId: string) => `REV:${assignmentId}`,
  /** A round handed to a NEW reviewer in place (D-#704): per round, per recipient, per move —
   *  the round's own `REV:<id>` row already exists and would swallow the new reviewer's notice. */
  reviewMoved: (assignmentId: string, reviewerId: string, stamp: string) =>
    `REVM:${assignmentId}:${reviewerId}:${stamp}`,
  /** One key per (reviewer, batch) — a bulk question assign notifies ONCE, not per question. */
  questionReviewAssigned: (reviewerId: string, stamp: string) => `QREV:${reviewerId}:${stamp}`,
  /** Per substitution: one notification per recorded cover. */
  coverAssigned: (substitutionId: string) => `COV:${substitutionId}`,
  /** Exam sitting duty (D-#1660): per duty row + its revision + RECIPIENT — a swap tells the new AND the old teacher, and A→B→A tells A again. */
  examDuty: (dutyId: string, rev: number, recipientUserId: string, what: string) => `EXDUTY:${dutyId}:${rev}:${recipientUserId}:${what}`,
  /** Exam seat plan published (EF-1, D-#1690): once per plan + recipient — a re-publish or a later room edit never repeats it. */
  examSeatPlan: (planId: string, recipientId: string) => `EXSEAT:${planId}:${recipientId}`,
  /** Exam-day morning seat notice: per plan + recipient + STUDENT (a guardian with two seated children gets two; teachers pass "-"). */
  examSeatDay: (planId: string, recipientId: string, studentId: string) => `EXSEATDAY:${planId}:${recipientId}:${studentId}`,
  /** Exam seat plan check comment: per comment + recipient. */
  examSeatPlanComment: (commentId: string, recipientId: string) => `EXSEATC:${commentId}:${recipientId}`,
  /** Exam paper review loop (EF-4, D-#1693): per paper + recipient + ROUND, so a second loop round tells them again. */
  examPaperLoop: (what: string, paperId: string, recipientId: string, round: number) => `EXPLOOP:${what}:${paperId}:${recipientId}:${round}`,
  /** One delivered-notice per print job (PQ-5, D-#281). */
  printDelivered: (printRequestId: string) => `PRD:${printRequestId}`,
  /** One new-request notice per print job per operator (D-#296). */
  printRequested: (printRequestId: string, recipientId: string) =>
    `PRQ:${printRequestId}:${recipientId}`,
  /** Per record+ladder-step+guardian (AS-T4): re-running a step can't double-notify. */
  assignmentGuardianChase: (recordId: string, stepNumber: number, guardianId: string) =>
    `ASCH:${recordId}:${stepNumber}:${guardianId}`,
  /** Per test+student+guardian (VC-4): re-generating a test's messages is a no-op. */
  vocabResult: (testId: string, studentId: string, guardianId: string) =>
    `VOCR:${testId}:${studentId}:${guardianId}`,
  /** Per test+student+guardian+publishedVersion (CT-3, D-#122): a re-publish bumps
   *  publishedVersion → a NEW key → the result RE-notifies; the same version is a no-op. */
  classTestResult: (testId: string, studentId: string, guardianId: string, publishedVersion: number) =>
    `CTR:${testId}:${studentId}:${guardianId}:v${publishedVersion}`,
  /** Per test+guardian (D-#472). NOT versioned: a reprint of the same paper is the same
   *  exam on the same day, so re-sending it to print must never re-notify the family. */
  classTestUpcoming: (testId: string, guardianId: string) => `CTUP:${testId}:${guardianId}`,
  /** Per test+student+guardian+scripts version (CS-3, D-#716): the recipient is IN the
   *  key, so a newly linked guardian is never swallowed, and a re-publish (version
   *  bumped) re-notifies while the same version is a no-op. */
  classTestScript: (testId: string, studentId: string, guardianId: string, version: number) =>
    `CTSCR:${testId}:${studentId}:${guardianId}:v${version}`,
  /** Per NOTE VERSION + recipient (TN-3): keyed on the version row, so a genuinely
   *  new version is a new thing to say while re-running the mutation is a no-op. */
  teachingNotePublished: (noteId: string, userId: string) => `TNPUB:${noteId}:${userId}`,
  /** Per comment + recipient: a comment is written once, so this is naturally once. */
  teachingNoteComment: (commentId: string, userId: string) => `TNCMT:${commentId}:${userId}`,
  /** Per comment: the FIRST close notifies its author. A reopen-then-reclose is
   *  deliberately silent — the author already knows the thread is being worked. */
  teachingNoteCommentAddressed: (commentId: string) => `TNCAD:${commentId}`,
  /** Per comment+guardian (CM-2): a comment is delivered once + then immutable, so a
   *  re-delivery is correctly a no-op (no version — unlike the class-test republish). */
  studentComment: (commentId: string, guardianId: string) => `SCMT:${commentId}:${guardianId}`,
  /** Keyed on the REVISION, not the report: a re-release is a new thing to say, so
   *  revision 2 must notify even though revision 1 already did (§9, D-#393). */
  monthlyReport: (reportId: string, revision: number, guardianId: string) =>
    `MRPT:${reportId}:${revision}:${guardianId}`,
  /** Per slot+guardian (CM-4): a re-dispatch of the same meeting slot is a no-op for the
   *  inbox (the wa.me link is re-built each call regardless). */
  meetingSchedule: (slotId: string, guardianId: string) => `MTSCH:${slotId}:${guardianId}`,
  /** Per student+guardian+asOf (FIN-2B): a re-run of the chase the same day is a no-op for
   *  the inbox; a new day's chase re-notifies (the wa.me link is re-built each call). */
  financeFeeDue: (studentId: string, guardianId: string, asOfKey: string) =>
    `FFEE:${studentId}:${guardianId}:${asOfKey}`,
  /** Per entry+guardian (SR-2): a revision entry is delivered once + then sealed, so a
   *  re-delivery is correctly a no-op for the inbox (the wa.me link is re-built each call). */
  revisionDelivery: (entryId: string, guardianId: string, correction = 0) =>
    correction > 0 ? `SRDEL:${entryId}:${guardianId}:c${correction}` : `SRDEL:${entryId}:${guardianId}`,
  /** Per student+streak-length+recipient (SR-2): the consecutive-absence escalation fires
   *  once per threshold crossing (the dispatch ledger guards re-fire; this guards re-emit). */
  revisionEscalation: (studentId: string, streakLength: number, recipientId: string) =>
    `SRESC:${studentId}:${streakLength}:${recipientId}`,
  /** Per slot+grant (PXG-1): idempotent on the (slotId, grantId) pair rather than
   *  slotId alone, since a revoke-then-reapprove cycle mints a NEW grant that should
   *  re-notify — but a retried call for the SAME grant is a no-op. */
  hrCoverAssigned: (slotId: string, grantId: string) => `HRCOV:${slotId}:${grantId}`,
  /** Per test+submission-stamp+recipient (CT-8): a re-submit after a send-back writes
   *  a NEW submittedAt stamp → a NEW key → the approvers RE-notify; a retry of the
   *  same stamp is a no-op. */
  ctResultSubmitted: (testId: string, submittedAtMs: number, recipientId: string) =>
    `CTSUB:${testId}:${submittedAtMs}:${recipientId}`,
  /** Per test+published-version+teacher (CT-8): a republish bumps publishedVersion →
   *  a NEW key → the teacher RE-notifies; the same version is a no-op. */
  ctResultPublished: (testId: string, publishedVersion: number, teacherId: string) =>
    `CTPUB:${testId}:v${publishedVersion}:${teacherId}`,
  /** Per leave-application + approver (owner 2026-07-26): one notice per approver;
   *  keyed on the application so a re-run of apply doesn't double-notify. */
  staffLeaveSubmitted: (leaveApplicationId: string, recipientId: string) =>
    `LEAVE:${leaveApplicationId}:${recipientId}`,
  /** Per week+student+guardian (D-#452): WEEK-scoped — a late/re-fired digest
   *  rung anywhere in the week is a no-op for the inbox; next Sunday's key is new. */
  hwWeeklyDigest: (weekStartKey: string, studentId: string, guardianId: string) =>
    `HWWD:${weekStartKey}:${studentId}:${guardianId}`,
  /** AL-10 (R31, D-#1674): the separate weekly message per child — week + child + GUARDIAN, so a guardian linked
   *  mid-week is never swallowed by the first's key and the D-#452 digest key is never shared. */
  guardianWeeklySummary: (weekKey: string, studentId: string, guardianId: string) =>
    `GWS:${weekKey}:${studentId}:${guardianId}`,
  /** AL-11 (R14, D-#1675): the Principal's weekly "behind the term target" notice — school week + শাখা × subject +
   *  RECIPIENT, so a second run that week sends nothing and a second Principal login is never swallowed by the first. */
  lessonBehind: (weekKey: string, sectionId: string, subject: string, recipientId: string) =>
    `LPB:${weekKey}:${sectionId}:${subject}:${recipientId}`,
  /** AL-12 (R16/R18, D-#1676): a NEW homework-honesty case → each class teacher of the child's শাখা + each Principal.
   *  The CASE and the RECIPIENT, so a recompute of the same case sends nothing and a second login is never swallowed. */
  integrityCase: (caseId: string, recipientId: string) => `INTC:${caseId}:${recipientId}`,
  /** Per syllabus + guardian (D-#644). Per-GUARDIAN, not per-syllabus: an
   *  entity-only key would swallow the re-emit to a guardian who was linked to the
   *  class after the first publish (the recorded dedupe-scope trap). NOT versioned —
   *  §7.3 sends an edited row back to DRAFT, so a re-publish is a new release of the
   *  same row and SHOULD reach the family again; the `publishedAt` stamp carries that
   *  (there is no publish counter on the row, and the stamp moves on every publish). */
  syllabusPublished: (syllabusId: string, publishedAtKey: string, guardianId: string) =>
    `SYLPUB:${syllabusId}:${publishedAtKey}:${guardianId}`,
  /** Per syllabus + sign-off stamp + principal (D-#644): a second sign-off after a
   *  send-back is a new stamp → a new key → the Principal is told again. */
  syllabusAwaitingPublish: (syllabusId: string, approvedAtKey: string, userId: string) =>
    `SYLAWP:${syllabusId}:${approvedAtKey}:${userId}`,
  /** Per record+day+guardian (D-#891): the first chase of an assignment record tells the
   *  family once; a same-day re-chase after a correction is a no-op for the inbox. */
  asFirstChase: (recordId: string, dateKey: string, guardianId: string) =>
    `ASFC:${recordId}:${dateKey}:${guardianId}`,
  /** Per correction note + recipient (D-#893): one notice per wrong pass, not per child —
   *  the note itself lists the children. Recipient in the key (the entity-only trap). */
  markCorrection: (noteId: string, recipientId: string) => `MKCR:${noteId}:${recipientId}`,
  /** Per tracker+record+day+guardian (D-#893): the family hears "it was wrong" once. */
  workMarkCorrected: (tracker: string, recordId: string, dateKey: string, guardianId: string) =>
    `WMCR:${tracker}:${recordId}:${dateKey}:${guardianId}`,
  /** Per day + recipient (D-#890): one 09:30 list per Office/Principal login per day. */
  markSubmissionEscalation: (dateKey: string, recipientId: string) => `MKSE:${dateKey}:${recipientId}`,
  /** Per letter + recipient + send (D-#902): "send again" is a new notice, not a no-op. */
  staffLetterSent: (letterId: string, recipientId: string, sendIndex: number) =>
    `SLS:${letterId}:${recipientId}:${sendIndex}`,
  /** Per run + payment group + recipient + send (D-#915): a re-send is a new notice. */
  salarySent: (runId: string, channel: string, recipientId: string, sendIndex: number) =>
    `SALS:${runId}:${channel}:${recipientId}:${sendIndex}`,
  /** Per mistake + recipient (D-#937): one "please explain" per entry; a move is a new entry. */
  staffMistakeExplain: (mistakeId: string, recipientId: string) => `SMEX:${mistakeId}:${recipientId}`,
  /** Per mistake + recipient + decision time (D-#939): a re-decision is a new notice. */
  staffMistakeDecided: (mistakeId: string, recipientId: string, at: number) => `SMDC:${mistakeId}:${recipientId}:${at}`,
  /** Per warning + recipient (D-#940): a rung reached is heard once. */
  staffWarningReached: (warningId: string, recipientId: string) => `SMWR:${warningId}:${recipientId}`,
  /** Per warning + recipient + why (D-#941): reached, or a request to move the meeting. */
  staffWarningStep: (warningId: string, recipientId: string, variant: string) => `SMST:${warningId}:${recipientId}:${variant}`,
  /** Per warning + recipient + write (D-#941): a re-booked time or the summary is a new notice. */
  staffWarningMeeting: (warningId: string, recipientId: string, at: number) => `SMMT:${warningId}:${recipientId}:${at}`,
  /** Per day + recipient (D-#1020): one end-of-day mistake report each. */
  staffMistakeDaily: (dateKey: string, recipientId: string) => `SMDAY:${dateKey}:${recipientId}`,
} as const;

// ---------------------------------------------------------------------------
// N1.3 — class-note publish → each login-enabled guardian of the group
// ---------------------------------------------------------------------------

export interface ClassNotePublishedEvent {
  _id: IdLike;
  slotId: IdLike;
  groupType: "section" | "subjectgroup";
  groupId: IdLike;
  date: Date;
  subject: string;
}

export async function emitClassNotePublished(note: ClassNotePublishedEvent): Promise<void> {
  return bestEffort("class-note publish", async () => {
    const studentIds =
      note.groupType === "section"
        ? (
            (await Student.find({ sectionId: note.groupId, active: true }).select("_id").lean()) as unknown as Array<{ _id: IdLike }>
          ).map((s) => s._id)
        : (
            (await SubjectGroupMembership.find({ groupId: note.groupId }).select("studentId").lean()) as unknown as Array<{ studentId: IdLike }>
          ).map((m) => m.studentId);
    if (studentIds.length === 0) return;

    const links = (await GuardianLink.find({
      studentId: { $in: studentIds },
      active: { $ne: false }, // missing = active (pre-GP-1 rows)
    })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (guardianIds.length === 0) return;

    // Login-enabled only — contact-only guardians have no inbox (D-#31, the
    // recorded D-#72 limitation; they wait for the WA/SMS phase).
    const guardians = (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;

    const dateKey = dateKeyOf(new Date(note.date));
    const subjectBn = (ROUTINE_SUBJECT_LABELS_BN as Record<string, string>)[note.subject] ?? note.subject;
    const titleBn = await renderTemplate("classNote.published.title");
    const bodyBn = await renderTemplate("classNote.published.body", { subject: subjectBn });
    // One upsert per guardian — in parallel: this runs awaited inside the
    // publish mutation, and serial round-trips to Atlas would stall it.
    await Promise.all(
      guardians.map((g) =>
        emit({
          recipientGuardianId: g._id.toString(),
          kind: "CLASS_NOTE_PUBLISHED",
          titleBn,
          bodyBn,
          refs: {
            classNoteId: note._id.toString(),
            slotId: note.slotId.toString(),
            date: dateKey,
            groupType: note.groupType,
            groupId: note.groupId.toString(),
          },
          dedupeKey: dedupeKeys.classNotePublished(note.slotId.toString(), dateKey, g._id.toString()),
        }),
      ),
    );
  });
}

// ---------------------------------------------------------------------------
// N1.4 — HW chase count reaches 3 → the section's class teacher (D-#45 owner)
// ---------------------------------------------------------------------------

export interface HwParentCommsEvent {
  hwItemId: IdLike;
  hwId: string;
  studentId: IdLike;
  sectionId: IdLike;
  chaseCount: number;
}

export async function emitHwParentComms(record: HwParentCommsEvent): Promise<void> {
  return bestEffort("HW parent-comms", async () => {
    const section = (await Section.findById(record.sectionId).lean()) as unknown as {
      classTeacherId?: IdLike;
    } | null;
    const classTeacherId = section?.classTeacherId;
    // Unassigned section → nobody owns parent comms yet (the CT-1 admin
    // overview already flags it); skip, never throw.
    if (!classTeacherId) return;

    await emit({
      recipientUserId: classTeacherId.toString(),
      kind: "HW_PARENT_COMMS",
      titleBn: await renderTemplate("homework.parentComms.title"),
      bodyBn: await renderTemplate("homework.parentComms.body", {
        hwId: record.hwId,
        chaseCount: record.chaseCount,
      }),
      refs: {
        hwItemId: record.hwItemId.toString(),
        studentId: record.studentId.toString(),
        sectionId: record.sectionId.toString(),
      },
      dedupeKey: dedupeKeys.hwParentComms(record.hwItemId.toString(), record.studentId.toString()),
    });
  });
}

// ---------------------------------------------------------------------------
// D-#314 — auto-issue notice: the sweep confirmed+issued a class's day; the
// confirmer (homework delegate ?? class teacher) is INFORMED, not asked.
// ---------------------------------------------------------------------------

export interface HwAutoIssuedEvent {
  classId: IdLike;
  sectionId: IdLike;
  dateKey: string;
  issuedItems: number;
  dayTotal: number;
}

export async function emitHwAutoIssued(event: HwAutoIssuedEvent): Promise<void> {
  return bestEffort("HW auto-issued", async () => {
    const section = (await Section.findById(event.sectionId).lean()) as unknown as {
      classTeacherId?: IdLike;
      homeworkConfirmerId?: IdLike;
    } | null;
    const recipient = section?.homeworkConfirmerId ?? section?.classTeacherId;
    if (!recipient) return; // unassigned section — nobody to inform; skip, never throw

    await emit({
      recipientUserId: recipient.toString(),
      kind: "HW_AUTO_ISSUED",
      titleBn: await renderTemplate("homework.autoIssued.title"),
      bodyBn: await renderTemplate("homework.autoIssued.body", {
        issuedItems: event.issuedItems,
        dayTotal: event.dayTotal,
      }),
      refs: { sectionId: event.sectionId.toString(), date: event.dateKey },
      dedupeKey: dedupeKeys.hwAutoIssued(event.sectionId.toString(), event.dateKey),
    });
  });
}

// ---------------------------------------------------------------------------
// D-#260 — HW per-chase guardian notify: EVERY chase pushes the student's
// login-enabled guardians an in-app reminder (the push channel rides emit()),
// deduped once per student+item per day. Distinct from emitHwParentComms, which
// nudges the CLASS TEACHER at the 3rd chase. Contact-only guardians have no inbox
// (D-#31/#72). Best-effort: a notification problem never blocks the transition.
// ---------------------------------------------------------------------------

export interface HwGuardianChaseEvent {
  hwItemId: IdLike;
  hwId: string;
  studentId: IdLike;
  sectionId: IdLike;
  chaseCount: number;
  /** The chase transition timestamp — anchors the once-per-day dedupe key. */
  at: Date;
}

export async function emitHwGuardianChase(ev: HwGuardianChaseEvent): Promise<void> {
  return bestEffort("HW guardian chase", async () => {
    const links = (await GuardianLink.find({
      studentId: ev.studentId,
      active: { $ne: false }, // missing = active (pre-GP-1 rows)
    })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (guardianIds.length === 0) return;

    // Login-enabled only — contact-only guardians have no inbox (D-#31/#72).
    const guardians = (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;
    if (guardians.length === 0) return;

    // hwId + chaseCount are per-event (identical for every guardian) — render ONCE
    // outside the loop (the recorded MT N+1 guard), then emit per guardian.
    const dateKey = dateKeyOf(new Date(ev.at));
    const titleBn = await renderTemplate("homework.chase.title");
    const bodyBn = await renderTemplate("homework.chase.body", {
      hwId: ev.hwId,
      chaseCount: ev.chaseCount,
    });
    await Promise.all(
      guardians.map((g) =>
        emit({
          recipientGuardianId: g._id.toString(),
          kind: "HW_CHASE",
          titleBn,
          bodyBn,
          refs: {
            hwItemId: ev.hwItemId.toString(),
            studentId: ev.studentId.toString(),
            sectionId: ev.sectionId.toString(),
          },
          dedupeKey: dedupeKeys.hwGuardianChase(
            ev.hwItemId.toString(),
            ev.studentId.toString(),
            dateKey,
            g._id.toString(),
          ),
        }),
      ),
    );
  });
}

// ---------------------------------------------------------------------------
// D-#682 — a resubmission was handed back → the child's guardians
// ---------------------------------------------------------------------------

export interface HwResubmitIssuedEvent {
  /** The NEW resubmission record (not the attempt it replaces). */
  recordId: IdLike;
  hwItemId: IdLike;
  hwId: string;
  studentId: IdLike;
  sectionId: IdLike;
  subjectLabelBn: string;
  /** The day the script actually went home. REQUIRED, and not defaulted to now:
   *  a replay over old records must say when each one really travelled, not when
   *  the replay ran (D-#684). */
  handedBackAt: Date;
  /** When the resubmission is due back. */
  dueDate: Date | null;
}

/**
 * Tell the family the script came home to be done again.
 *
 * Without this the resubmission is silent: it is a NEW record on an OLD HW_ID, so
 * no declaration notice covers it, and the first thing the parent ever hears is
 * the CHASE for not returning work they were never told about. That is exactly
 * how a nursery guardian ended up reading "জমা হয়নি" for a script the teacher had
 * handed back that morning.
 */
export async function emitHwResubmitIssued(ev: HwResubmitIssuedEvent): Promise<void> {
  return bestEffort("HW resubmission issued", async () => {
    const links = (await GuardianLink.find({
      studentId: ev.studentId,
      active: { $ne: false }, // missing = active (pre-GP-1 rows)
    })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (guardianIds.length === 0) return;

    // Login-enabled only — contact-only guardians have no inbox (D-#31/#72).
    const guardians = (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;
    if (guardians.length === 0) return;

    // Rendered ONCE for the event, then emitted per guardian (the MT N+1 guard).
    const titleBn = await renderTemplate("homework.resubmitIssued.title");
    const bodyBn = await renderTemplate("homework.resubmitIssued.body", {
      hwId: ev.hwId,
      subject: ev.subjectLabelBn,
      handedBack: dateKeyOf(ev.handedBackAt),
      dueDate: ev.dueDate ? dateKeyOf(ev.dueDate) : "—",
    });
    await Promise.all(
      guardians.map((g) =>
        emit({
          recipientGuardianId: g._id.toString(),
          kind: "HW_RESUBMIT_ISSUED",
          titleBn,
          bodyBn,
          refs: {
            hwItemId: ev.hwItemId.toString(),
            studentId: ev.studentId.toString(),
            sectionId: ev.sectionId.toString(),
          },
          dedupeKey: dedupeKeys.hwResubmitIssued(ev.recordId.toString(), g._id.toString()),
        }),
      ),
    );
  });
}

// ---------------------------------------------------------------------------
// N1.5 — plan-review round assigned → the reviewer
// ---------------------------------------------------------------------------

export interface ReviewAssignedEvent {
  _id: IdLike;
  reviewerId: IdLike;
  artifactId: IdLike;
  subject: string;
  classLevel: number;
  anchorWord: string;
  addressNumber: string;
  roundNumber: number;
}

export async function emitReviewAssigned(
  assignment: ReviewAssignedEvent,
  opts: { moveStamp?: string } = {},
): Promise<void> {
  return bestEffort("review assigned", async () => {
    await emit({
      recipientUserId: assignment.reviewerId.toString(),
      kind: "REVIEW_ASSIGNED",
      titleBn: await renderTemplate("review.assigned.title"),
      bodyBn: await renderTemplate("review.assigned.body", {
        subject: assignment.subject,
        classLevel: assignment.classLevel,
        anchorWord: assignment.anchorWord,
        addressNumber: assignment.addressNumber,
        roundNumber: assignment.roundNumber,
      }),
      refs: {
        reviewAssignmentId: assignment._id.toString(),
        artifactId: assignment.artifactId.toString(),
      },
      dedupeKey: opts.moveStamp
        ? dedupeKeys.reviewMoved(assignment._id.toString(), assignment.reviewerId.toString(), opts.moveStamp)
        : dedupeKeys.reviewAssigned(assignment._id.toString()),
    });
  });
}

/**
 * Question-review assignment (D-#508) — ONE notification per assign action, not per
 * question. The Principal's normal move is to send a whole subject/class slice at once, so
 * a per-round emit would have fired dozens of pushes for a single click.
 *
 * Uses its own template keys: `review.assigned.*` names a PLAN and quotes an address, and a
 * question shares its unit address with dozens of others, so that copy would point the
 * reviewer at the wrong thing.
 */
export interface QuestionReviewAssignedEvent {
  reviewerId: string;
  subject: string;
  classLevel: number;
  count: number;
  /** Any one round from the batch — carried so the notification can deep-link. */
  sampleAssignmentId: string;
  /** Stable per-batch stamp for the dedupe key. */
  batchStamp: string;
}

/**
 * Review supervision (RS-1): ONE summary notice per task action (add / move). The per-plan
 * and per-question notices are suppressed by the services (`quiet`), so a task of 30 plans
 * and 600 questions is one push.
 */
export interface ReviewTaskNoticeEvent {
  reviewerId: string;
  subject: string;
  classLevel: number;
  chapter: string;
  /** The task's own word for a chapter (Unit / পাঠ / অধ্যায় / অংশ). */
  anchorWord?: string | null;
  plans: number;
  questions: number;
  /** Per action, so two actions to the same reviewer are two notices (recipient + stamp). */
  stamp: string;
}

/** The Bangla body of the task notice: ordinal class, the task's own anchor word, Bangla digits, a zero side left out. */
export function reviewTaskNoticeBody(ev: ReviewTaskNoticeEvent): string {
  const cls = (ROSTER_CLASS_LABELS_BN as Record<number, string>)[ev.classLevel] ?? `${bnNum(ev.classLevel)}ম শ্রেণি`;
  const parts: string[] = [];
  if (ev.plans > 0) parts.push(`${bnNum(ev.plans)}টি পাঠ পরিকল্পনা`);
  if (ev.questions > 0) parts.push(`${bnNum(ev.questions)}টি প্রশ্ন`);
  const word = ev.anchorWord?.trim() || "অধ্যায়";
  return `${cls} · ${subjectLabel(ev.subject, ev.classLevel)} · ${word} ${bnNum(ev.chapter)}: ${parts.join(" ও ")} আপনাকে দেওয়া হয়েছে।`;
}

export async function emitReviewTaskNotice(ev: ReviewTaskNoticeEvent): Promise<void> {
  return bestEffort("review task notice", async () => {
    await emit({
      recipientUserId: ev.reviewerId,
      kind: "REVIEW_ASSIGNED",
      titleBn: "নতুন পর্যালোচনার কাজ",
      bodyBn: reviewTaskNoticeBody(ev),
      refs: {},
      dedupeKey: `RTASK:${ev.reviewerId}:${ev.stamp}`,
    });
  });
}

/**
 * "আরও কাজ দিন" (owner 19 Nov 2026): a reviewer took their own next chunk. The Principal gets ONE
 * summary per request (not one per chapter), worded with the reviewer's name and the chapters.
 */
export interface ReviewSelfServeNoticeEvent {
  principalId: string;
  reviewerName: string;
  subject: string;
  classLevel: number;
  anchorWord: string;
  chapters: string[];
  plans: number;
  questions: number;
  stamp: string;
}

export function reviewSelfServeNoticeBody(ev: ReviewSelfServeNoticeEvent): string {
  const cls = (ROSTER_CLASS_LABELS_BN as Record<number, string>)[ev.classLevel] ?? `${bnNum(ev.classLevel)}ম শ্রেণি`;
  const parts: string[] = [];
  if (ev.plans > 0) parts.push(`${bnNum(ev.plans)}টি পাঠ পরিকল্পনা`);
  if (ev.questions > 0) parts.push(`${bnNum(ev.questions)}টি প্রশ্ন`);
  const word = ev.anchorWord.trim() || "অধ্যায়";
  const chapters = ev.chapters.map((c) => bnNum(c)).join(", ");
  return `${ev.reviewerName} নিজে পরের কাজ নিলেন: ${cls} · ${subjectLabel(ev.subject, ev.classLevel)} · ${word} ${chapters} (${parts.join(" ও ")})।`;
}

export async function emitReviewSelfServeNotice(ev: ReviewSelfServeNoticeEvent): Promise<void> {
  return bestEffort("review self-serve notice", async () => {
    await emit({
      recipientUserId: ev.principalId,
      kind: "REVIEW_ASSIGNED",
      titleBn: "পর্যালোচনার পরের কাজ",
      bodyBn: reviewSelfServeNoticeBody(ev),
      // The tap opens the supervision screen (REVIEW_ASSIGNED reads refs.screenTarget first), not ReviewHome.
      refs: { screenTarget: "ReviewTab/ReviewSupervision" },
      dedupeKey: `RSELF:${ev.principalId}:${ev.stamp}`,
    });
  });
}

export async function emitQuestionReviewAssigned(ev: QuestionReviewAssignedEvent): Promise<void> {
  return bestEffort("question review assigned", async () => {
    await emit({
      recipientUserId: ev.reviewerId,
      kind: "REVIEW_ASSIGNED",
      titleBn: await renderTemplate("question.review.assigned.title"),
      bodyBn: await renderTemplate("question.review.assigned.body", {
        subject: ev.subject,
        classLevel: ev.classLevel,
        count: ev.count,
      }),
      refs: { reviewAssignmentId: ev.sampleAssignmentId },
      dedupeKey: dedupeKeys.questionReviewAssigned(ev.reviewerId, ev.batchStamp),
    });
  });
}

/**
 * RF-2 (owner 25 Nov 2026): a reviewer asked to change a gold plan/question -> every holder of the
 * decide permission gets a notice (tap -> the Review home, where the request waits); the decision then
 * goes back to the reviewer. One kind (REVIEW_GOLD_CHANGE), both directions.
 */
export interface GoldChangeRequestedEvent {
  requestId: string;
  recipientIds: string[];
  reviewerName: string | null;
  docType: string;
}

export async function emitGoldChangeRequested(ev: GoldChangeRequestedEvent): Promise<void> {
  return bestEffort("gold change requested", async () => {
    const what = ev.docType === "question" ? "প্রশ্নে" : "পরিকল্পনায়";
    for (const recipientUserId of ev.recipientIds) {
      await emit({
        recipientUserId,
        kind: "REVIEW_GOLD_CHANGE",
        titleBn: "চূড়ান্ত আইটেমে পরিবর্তনের প্রস্তাব",
        bodyBn: `${ev.reviewerName ?? "একজন পর্যালোচক"} চূড়ান্ত ${what} পরিবর্তনের প্রস্তাব দিয়েছেন — দেখে অনুমোদন বা বাতিল করুন।`,
        refs: {},
        dedupeKey: `GCR:${ev.requestId}:${recipientUserId}`,
      });
    }
  });
}

export interface GoldChangeDecidedEvent {
  requestId: string;
  reviewerId: string;
  approved: boolean;
  note: string | null;
}

export async function emitGoldChangeDecided(ev: GoldChangeDecidedEvent): Promise<void> {
  return bestEffort("gold change decided", async () => {
    await emit({
      recipientUserId: ev.reviewerId,
      kind: "REVIEW_GOLD_CHANGE",
      titleBn: ev.approved ? "পরিবর্তনের প্রস্তাব অনুমোদিত" : "পরিবর্তনের প্রস্তাব বাতিল",
      bodyBn: ev.approved
        ? "আপনার প্রস্তাব অনুমোদিত হয়েছে — আইটেমটি চূড়ান্ত অবস্থা থেকে সরে আবার পর্যালোচনায় গেছে।"
        : `আপনার প্রস্তাব বাতিল হয়েছে${ev.note ? `: ${ev.note}` : "।"}`,
      refs: {},
      dedupeKey: `GCD:${ev.requestId}`,
    });
  });
}

// ---------------------------------------------------------------------------
// Finance undo requests (owner 27 Dec 2026): the ask goes to the Principal, the answer to the asker.
// ---------------------------------------------------------------------------

/** Push and notice text carry only the kind and the amount: no names, ids or notes. The app has the details. */
export async function emitFinanceChangeRequested(ev: {
  requestId: string;
  recipientIds: string[];
  kind: FinanceChangeKind;
  amount: number | null;
}): Promise<void> {
  return bestEffort("finance change requested", async () => {
    for (const recipientUserId of ev.recipientIds) {
      await emit({
        recipientUserId,
        kind: "FINANCE_CHANGE_REQUEST",
        titleBn: "হিসাবে পরিবর্তনের অনুরোধ",
        bodyBn: `অনুমতি চাওয়া হয়েছে: ${FINANCE_CHANGE_KIND_LABELS_BN[ev.kind]}${ev.amount === null ? "" : ` · ৳${bnNum(ev.amount)}`} — অ্যাপে বিস্তারিত দেখে অনুমতি দিন বা না করুন।`,
        refs: {},
        dedupeKey: `FUR:${ev.requestId}:${recipientUserId}`,
      });
    }
  });
}

export async function emitFinanceChangeDecided(ev: {
  requestId: string;
  requesterId: string;
  kind: FinanceChangeKind;
  amount: number | null;
  /** STALE: not refused by the Principal — what it was about changed after it was asked. */
  outcome: "APPROVED" | "REFUSED" | "STALE";
}): Promise<void> {
  return bestEffort("finance change decided", async () => {
    const what = `${FINANCE_CHANGE_KIND_LABELS_BN[ev.kind]}${ev.amount === null ? "" : ` · ৳${bnNum(ev.amount)}`}`;
    const [titleBn, text] = {
      APPROVED: ["অনুরোধে অনুমতি হয়েছে", "প্রধান শিক্ষক অনুমতি দিয়েছেন — পরিবর্তনটি হয়ে গেছে।"],
      REFUSED: ["অনুরোধ রাখা হয়নি", "হিসাব আগের মতোই আছে।"],
      STALE: ["অনুরোধ কার্যকর হয়নি", "অনুরোধের পরে বিষয়টি বদলে গেছে, তাই অনুরোধটি কার্যকর করা হয়নি। দরকার হলে আবার অনুরোধ করুন।"],
    }[ev.outcome];
    await emit({
      recipientUserId: ev.requesterId,
      kind: "FINANCE_CHANGE_DECIDED",
      titleBn,
      bodyBn: `${what} — ${text}`,
      refs: {},
      dedupeKey: `FUD:${ev.requestId}`,
    });
  });
}

// ---------------------------------------------------------------------------
// AS-T4 (D-#88) — assignment chase escalation steps 1–2 → the student's
// login-enabled guardians, riding THIS seam (the PRD pre-flight ruling: no
// parallel mechanism). GATED on the notification kind being registered:
// "ASSIGNMENT_CHASE" is NOT yet in NOTIFICATION_KINDS and /shared/vocab.ts is
// owned by another in-flight session, so this emitter is a recorded no-op
// (returns []) until the kind lands — exactly the PRD's delivery-reality
// posture (Office logs the step SKIPPED and proceeds to WhatsApp). Activation
// is a one-line vocab addition; nothing here changes.
// ---------------------------------------------------------------------------

export const ASSIGNMENT_CHASE_KIND = "ASSIGNMENT_CHASE";

export interface AssignmentGuardianChaseEvent {
  recordId: IdLike;
  asItemId: IdLike;
  asId: string;
  studentId: IdLike;
  sectionId: IdLike;
  stepNumber: number;
  /** The PRD §7 generated guardian message — the inbox body. */
  messageBn: string;
}

/** Returns the guardian ids whose inbox rows were written ([] when the kind is
 *  not yet registered, the student has no login-enabled guardian, or the emit
 *  failed — the caller logs the ladder step accordingly). */
export async function emitAssignmentGuardianChase(
  ev: AssignmentGuardianChaseEvent,
): Promise<string[]> {
  const notified: string[] = [];
  await bestEffort("assignment guardian chase", async () => {
    if (!(NOTIFICATION_KINDS as readonly string[]).includes(ASSIGNMENT_CHASE_KIND)) return;

    const links = (await GuardianLink.find({
      studentId: ev.studentId,
      active: { $ne: false }, // missing = active (pre-GP-1 rows)
    })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (guardianIds.length === 0) return;

    // Login-enabled only — contact-only guardians have no inbox (D-#31/D-#72);
    // they are reached at ladder step 3 via the manual WhatsApp path.
    const guardians = (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;

    const titleBn = await renderTemplate("assignment.chase.title");
    await Promise.all(
      guardians.map(async (g) => {
        await emit({
          recipientGuardianId: g._id.toString(),
          kind: ASSIGNMENT_CHASE_KIND,
          titleBn,
          bodyBn: ev.messageBn,
          refs: {
            studentId: ev.studentId.toString(),
            sectionId: ev.sectionId.toString(),
          },
          dedupeKey: dedupeKeys.assignmentGuardianChase(
            ev.recordId.toString(),
            ev.stepNumber,
            g._id.toString(),
          ),
        });
        // The row exists after a non-throwing emit — newly written or deduped.
        notified.push(g._id.toString());
      }),
    );
  });
  return notified;
}

// ---------------------------------------------------------------------------
// VC-4 (§8, D-#154) — vocab result → the student's login-enabled guardians, riding
// THIS seam (D-#72). VOCAB_RESULT is a registered kind; contact-only guardians have
// no inbox (D-#31/#72) and are reached via the wa.me path the caller builds. The
// title + body are PRE-RENDERED by the caller (VocabGuardianService) and passed in,
// so renderTemplate/getEffectiveTemplate is NEVER called inside this per-guardian
// loop (the recorded MT N+1 guard). Returns the guardian ids whose inbox rows exist.
// ---------------------------------------------------------------------------

export interface VocabGuardianResultEvent {
  testId: IdLike;
  studentId: IdLike;
  sectionId: IdLike;
  /** Pre-rendered (the vocab.result.title template). */
  titleBn: string;
  /** Pre-rendered per-student body (the vocab.result.{regular|perfect|absent} template). */
  messageBn: string;
}

export async function emitVocabGuardianResult(ev: VocabGuardianResultEvent): Promise<string[]> {
  const notified: string[] = [];
  await bestEffort("vocab guardian result", async () => {
    const links = (await GuardianLink.find({
      studentId: ev.studentId,
      active: { $ne: false }, // missing = active (pre-GP-1 rows)
    })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (guardianIds.length === 0) return;

    // Login-enabled only — contact-only guardians have no inbox (D-#31/#72); they are
    // reached via the wa.me link the caller produces for every family with a phone.
    const guardians = (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;

    await Promise.all(
      guardians.map(async (g) => {
        await emit({
          recipientGuardianId: g._id.toString(),
          kind: "VOCAB_RESULT",
          titleBn: ev.titleBn,
          bodyBn: ev.messageBn,
          refs: { vocabTestId: ev.testId.toString(), studentId: ev.studentId.toString(), sectionId: ev.sectionId.toString() },
          dedupeKey: dedupeKeys.vocabResult(ev.testId.toString(), ev.studentId.toString(), g._id.toString()),
        });
        notified.push(g._id.toString());
      }),
    );
  });
  return notified;
}

// ---------------------------------------------------------------------------
// CT-3 (§5/§8, D-#122/#160) — class-test result PUBLISH → the student's login-enabled
// guardians, riding THIS seam (D-#72). CLASS_TEST_RESULT is a registered kind (CT-1);
// contact-only guardians have no inbox (D-#31/#72) and are reached via the wa.me link
// the caller builds. The title + body are PRE-RENDERED by the caller
// (ClassTestPublishService) and passed in, so renderTemplate/getEffectiveTemplate is
// NEVER called inside this per-guardian loop (the recorded MT N+1 guard). The
// dedupeKey carries `publishedVersion`, so a re-publish (version bumped) RE-notifies
// — the idempotent emit only swallows the SAME version. Returns the notified guardian ids.
// ---------------------------------------------------------------------------

export interface ClassTestScriptPublishedEvent {
  testId: IdLike;
  ctId: string;
  /** The students who have ≥1 scanned page (a খাতা নেই student gets nothing to open). */
  studentIds: IdLike[];
  sectionId?: IdLike | null;
  version: number;
  titleBn: string;
  bodyBn: string;
}

/** CS-3 (docs/prd-ct-scripts.md §8, D-#716) — the scanned scripts are published → each
 *  student's login-enabled guardians. No wa.me twin: a family without a login cannot
 *  open the portal, so a link would point at nothing. Returns notified guardian ids. */
export async function emitCtScriptPublished(ev: ClassTestScriptPublishedEvent): Promise<string[]> {
  const notified: string[] = [];
  await bestEffort("class-test script published", async () => {
    if (ev.studentIds.length === 0) return;
    const links = (await GuardianLink.find({
      studentId: { $in: ev.studentIds },
      active: { $ne: false }, // missing = active (pre-GP-1 rows)
    })
      .select("guardianId studentId")
      .lean()) as unknown as Array<{ guardianId: IdLike; studentId: IdLike }>;
    if (links.length === 0) return;
    const guardians = (await Guardian.find({
      _id: { $in: [...new Set(links.map((l) => l.guardianId.toString()))] },
      loginEnabled: true,
      active: true,
    })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;
    const loginIds = new Set(guardians.map((g) => g._id.toString()));
    await Promise.all(
      links
        .filter((l) => loginIds.has(l.guardianId.toString()))
        .map(async (l) => {
          await emit({
            recipientGuardianId: l.guardianId.toString(),
            kind: "CT_SCRIPT_PUBLISHED",
            titleBn: ev.titleBn,
            bodyBn: ev.bodyBn,
            refs: {
              classTestId: ev.testId.toString(),
              ctId: ev.ctId,
              studentId: l.studentId.toString(),
              ...(ev.sectionId ? { sectionId: ev.sectionId.toString() } : {}),
            },
            dedupeKey: dedupeKeys.classTestScript(
              ev.testId.toString(),
              l.studentId.toString(),
              l.guardianId.toString(),
              ev.version,
            ),
          });
          notified.push(l.guardianId.toString());
        }),
    );
  });
  return notified;
}

export interface ClassTestGuardianResultEvent {
  testId: IdLike;
  studentId: IdLike;
  /** Absent on a group-anchored exam (D-#507) — it belongs to a cross-class Arabic
   *  group, not to a section. Only carried in `refs` metadata. */
  sectionId?: IdLike | null;
  /** Bumped on each (re)publish — part of the dedupeKey so a republish re-notifies (D-#122). */
  publishedVersion: number;
  /** Pre-rendered (the class_test.result.title template). */
  titleBn: string;
  /** Pre-rendered per-student body (class_test.result.{regular|excellent|absent}). */
  messageBn: string;
}

export async function emitClassTestGuardianResult(ev: ClassTestGuardianResultEvent): Promise<string[]> {
  const notified: string[] = [];
  await bestEffort("class-test guardian result", async () => {
    const links = (await GuardianLink.find({
      studentId: ev.studentId,
      active: { $ne: false }, // missing = active (pre-GP-1 rows)
    })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (guardianIds.length === 0) return;

    // Login-enabled only — contact-only guardians have no inbox (D-#31/#72); they are
    // reached via the wa.me link the caller produces for every family with a phone.
    const guardians = (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;

    await Promise.all(
      guardians.map(async (g) => {
        await emit({
          recipientGuardianId: g._id.toString(),
          kind: "CLASS_TEST_RESULT",
          titleBn: ev.titleBn,
          bodyBn: ev.messageBn,
          refs: {
            classTestId: ev.testId.toString(),
            studentId: ev.studentId.toString(),
            // Group-anchored exams carry no section (D-#507).
            ...(ev.sectionId ? { sectionId: ev.sectionId.toString() } : {}),
          },
          dedupeKey: dedupeKeys.classTestResult(
            ev.testId.toString(),
            ev.studentId.toString(),
            g._id.toString(),
            ev.publishedVersion,
          ),
        });
        notified.push(g._id.toString());
      }),
    );
  });
  return notified;
}

// ---------------------------------------------------------------------------
// CM-4 (§4.1/§6, J-CM5) — parents'-meeting timing notice → the family's
// login-enabled guardians (across the slot's siblings), riding THIS seam (D-#72).
// GATED on the kind being registered (the §4.1/D-#94 path): "MEETING_SCHEDULE" is
// NOT yet in NOTIFICATION_KINDS (/shared/vocab.ts is locked by a parallel session,
// CO-1), so this emitter is a recorded no-op (returns []) and delivery falls through
// to the wa.me link the caller (MeetingDispatchService) builds for every family with
// a phone — exactly the CM-2 STUDENT_COMMENT / ASSIGNMENT_CHASE posture. Activation
// when the vocab lock frees = add MEETING_SCHEDULE to NOTIFICATION_KINDS; nothing
// here changes. The title + body are PRE-RENDERED by the caller (inline Bangla in
// CM-4; an MT key after activation) and passed in — renderTemplate is NEVER called
// inside this per-guardian loop (the recorded MT N+1 guard). Returns notified ids.
// ---------------------------------------------------------------------------

export const MEETING_SCHEDULE_KIND = "MEETING_SCHEDULE";

export interface MeetingScheduleEvent {
  meetingId: IdLike;
  slotId: IdLike;
  /** The family's children — guardians are resolved across all of them (siblings). */
  studentIds: IdLike[];
  /** Pre-rendered title (inline Bangla in CM-4). */
  titleBn: string;
  /** Pre-rendered per-slot body (the slot time, or On-Call). */
  messageBn: string;
}

export async function emitMeetingSchedule(ev: MeetingScheduleEvent): Promise<string[]> {
  const notified: string[] = [];
  await bestEffort("meeting schedule notice", async () => {
    // §4.1 / D-#94 safety net — a no-op until MEETING_SCHEDULE is registered (CM-4
    // ships it kind-gated because /shared/vocab.ts is locked by CO-1).
    if (!(NOTIFICATION_KINDS as readonly string[]).includes(MEETING_SCHEDULE_KIND)) return;
    if (ev.studentIds.length === 0) return;

    const links = (await GuardianLink.find({
      studentId: { $in: ev.studentIds },
      active: { $ne: false }, // missing = active (pre-GP-1 rows)
    })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (guardianIds.length === 0) return;

    // Login-enabled only — contact-only guardians have no inbox (D-#31/#72); they are
    // reached via the wa.me link the caller produces for every family with a phone.
    const guardians = (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;

    await Promise.all(
      guardians.map(async (g) => {
        await emit({
          recipientGuardianId: g._id.toString(),
          kind: MEETING_SCHEDULE_KIND,
          titleBn: ev.titleBn,
          bodyBn: ev.messageBn,
          refs: { parentMeetingId: ev.meetingId.toString(), meetingSlotId: ev.slotId.toString() },
          dedupeKey: dedupeKeys.meetingSchedule(ev.slotId.toString(), g._id.toString()),
        });
        notified.push(g._id.toString());
      }),
    );
  });
  return notified;
}

// ---------------------------------------------------------------------------
// N1.6 — cover assigned → the covering teacher (cancel emits nothing)
// ---------------------------------------------------------------------------

export interface CoverAssignedEvent {
  _id: IdLike;
  slotId: IdLike;
  date: Date;
  coverTeacherId: IdLike;
}

export async function emitCoverAssigned(substitution: CoverAssignedEvent): Promise<void> {
  return bestEffort("cover assigned", async () => {
    const dateKey = dateKeyOf(new Date(substitution.date));
    await emit({
      recipientUserId: substitution.coverTeacherId.toString(),
      kind: "COVER_ASSIGNED",
      titleBn: await renderTemplate("cover.assigned.title"),
      bodyBn: await renderTemplate("cover.assigned.body", { dateKey }),
      refs: {
        substitutionId: substitution._id.toString(),
        slotId: substitution.slotId.toString(),
        date: dateKey,
      },
      dedupeKey: dedupeKeys.coverAssigned(substitution._id.toString()),
    });
  });
}

/** HR leave-cover approval (PXG-1, D-#268) — a SEPARATE flow from the routine
 *  module's R-4 direct-assign above, but reuses the SAME `COVER_ASSIGNED` kind +
 *  message templates (both already registered; no vocab/verifier change). No
 *  `substitutionId` here (the HR flow has no RoutineSubstitution doc) — dedupes on
 *  (slotId, grantId) instead. */
export interface HrCoverAssignedEvent {
  slotId: IdLike;
  grantId: IdLike;
  coverTeacherUserId: IdLike;
  /** YYYY-MM-DD — the one date this grant covers (per-meeting grants, PXG-1). */
  dateKey: string;
}

export async function emitHrCoverAssigned(event: HrCoverAssignedEvent): Promise<void> {
  return bestEffort("hr cover assigned", async () => {
    await emit({
      recipientUserId: event.coverTeacherUserId.toString(),
      kind: "COVER_ASSIGNED",
      titleBn: await renderTemplate("cover.assigned.title"),
      bodyBn: await renderTemplate("cover.assigned.body", { dateKey: event.dateKey }),
      refs: {
        slotId: event.slotId.toString(),
        date: event.dateKey,
      },
      dedupeKey: dedupeKeys.hrCoverAssigned(event.slotId.toString(), event.grantId.toString()),
    });
  });
}

// ---------------------------------------------------------------------------
// CM-2 (§6/J-CM1, D-#172) — daily student comment DELIVER → the student's
// login-enabled guardians, riding THIS seam (D-#72). STUDENT_COMMENT is a registered
// kind (CM-2). Contact-only guardians have no inbox (D-#31/#72) and are reached via
// the wa.me link the caller (CommentDeliveryService) builds for every family with a
// phone. The title + body are PRE-RENDERED by the caller and passed in, so
// renderTemplate/getEffectiveTemplate is NEVER called inside this per-guardian loop
// (the recorded MT N+1 guard). GATED on the kind being registered (the §4.1/D-#94
// safety net): if it's not yet in NOTIFICATION_KINDS the emitter is a no-op (returns
// []) and delivery falls through to wa.me only. Returns the notified guardian ids.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// MR-6 — a released monthly report → each login-enabled guardian of the child.
// Title + body PRE-RENDERED by the caller (MonthlyReportDeliveryService), so
// renderTemplate is never called inside this per-guardian loop (the MT N+1 guard).
// Contact-only guardians have no inbox; the caller's wa.me link reaches them
// (D-#31/#72). Returns the notified guardian ids.
// ---------------------------------------------------------------------------

export interface MonthlyReportEvent {
  reportId: IdLike;
  studentId: IdLike;
  revision: number;
  periodKey: string;
  /** Pre-rendered (monthly_report.released.title / .revised.title). */
  titleBn: string;
  /** Pre-rendered (monthly_report.released.body / .revised.body). */
  messageBn: string;
}

export async function emitMonthlyReport(ev: MonthlyReportEvent): Promise<string[]> {
  const notified: string[] = [];
  await bestEffort("monthly report released", async () => {
    if (!(NOTIFICATION_KINDS as readonly string[]).includes("MONTHLY_REPORT")) return;

    const links = (await GuardianLink.find({
      studentId: ev.studentId,
      active: { $ne: false },
    })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (guardianIds.length === 0) return;

    const guardians = (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;

    await Promise.all(
      guardians.map(async (g) => {
        await emit({
          recipientGuardianId: g._id.toString(),
          kind: "MONTHLY_REPORT",
          titleBn: ev.titleBn,
          bodyBn: ev.messageBn,
          refs: { studentId: ev.studentId.toString() },
          dedupeKey: dedupeKeys.monthlyReport(ev.reportId.toString(), ev.revision, g._id.toString()),
        });
        notified.push(g._id.toString());
      }),
    );
  });
  return notified;
}

export interface StudentCommentEvent {
  commentId: IdLike;
  studentId: IdLike;
  sectionId: IdLike;
  /** Pre-rendered (the student_comment.notify.title template). */
  titleBn: string;
  /** Pre-rendered (the student_comment.notify.body template). */
  messageBn: string;
}

export async function emitStudentComment(ev: StudentCommentEvent): Promise<string[]> {
  const notified: string[] = [];
  await bestEffort("student comment deliver", async () => {
    // §4.1 / D-#94 safety net — a no-op until the kind is registered (it is, CM-2).
    if (!(NOTIFICATION_KINDS as readonly string[]).includes("STUDENT_COMMENT")) return;

    const links = (await GuardianLink.find({
      studentId: ev.studentId,
      active: { $ne: false }, // missing = active (pre-GP-1 rows)
    })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (guardianIds.length === 0) return;

    // Login-enabled only — contact-only guardians have no inbox (D-#31/#72); they are
    // reached via the wa.me link the caller produces for every family with a phone.
    const guardians = (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;

    await Promise.all(
      guardians.map(async (g) => {
        await emit({
          recipientGuardianId: g._id.toString(),
          kind: "STUDENT_COMMENT",
          titleBn: ev.titleBn,
          bodyBn: ev.messageBn,
          refs: {
            studentCommentId: ev.commentId.toString(),
            studentId: ev.studentId.toString(),
            sectionId: ev.sectionId.toString(),
          },
          dedupeKey: dedupeKeys.studentComment(ev.commentId.toString(), g._id.toString()),
        });
        notified.push(g._id.toString());
      }),
    );
  });
  return notified;
}

// ---------------------------------------------------------------------------
// FIN-2B — guardian fee-due chase → each login-enabled guardian of the student.
// Title + body PRE-RENDERED by the caller (FeeSupportService) — renderTemplate is
// NEVER called inside this per-guardian loop (the MT N+1 guard). Contact-only
// guardians have no inbox; they are reached via the wa.me link the caller builds
// for every family with a phone (D-#31/#72/#227). Returns the notified guardian ids.
// ---------------------------------------------------------------------------

export interface FinanceFeeDueEvent {
  studentId: IdLike;
  /** YYYY-MM-DD — the dedupe bucket (a re-run the same day is a no-op). */
  asOfKey: string;
  /** Pre-rendered (finance.fee_due.chase.title). */
  titleBn: string;
  /** Pre-rendered (finance.fee_due.chase.body). */
  messageBn: string;
}

export async function emitFinanceFeeDue(ev: FinanceFeeDueEvent): Promise<string[]> {
  const notified: string[] = [];
  await bestEffort("finance fee-due chase", async () => {
    if (!(NOTIFICATION_KINDS as readonly string[]).includes("FINANCE_FEE_DUE")) return;

    const links = (await GuardianLink.find({ studentId: ev.studentId, active: { $ne: false } })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (guardianIds.length === 0) return;

    const guardians = (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;

    await Promise.all(
      guardians.map(async (g) => {
        await emit({
          recipientGuardianId: g._id.toString(),
          kind: "FINANCE_FEE_DUE",
          titleBn: ev.titleBn,
          bodyBn: ev.messageBn,
          refs: { studentId: ev.studentId.toString() },
          dedupeKey: dedupeKeys.financeFeeDue(ev.studentId.toString(), g._id.toString(), ev.asOfKey),
        });
        notified.push(g._id.toString());
      }),
    );
  });
  return notified;
}

// ---------------------------------------------------------------------------
// SR-2 (§3, D-#244) — Saturday-revision guardian delivery → the student's
// login-enabled guardians, riding THIS seam (D-#72). SR_ABSENT / SR_DIGEST are
// registered kinds (SR-2). Contact-only guardians have no inbox (D-#31/#72) and are
// reached via the wa.me link the caller (RevisionDeliveryService) builds for every
// family with a phone. Title + body are PRE-RENDERED by the caller and passed in, so
// renderTemplate is NEVER called inside this per-guardian loop (the MT N+1 guard).
// Kind-gated safety net: a no-op (returns []) until the kind is registered. Returns
// the notified guardian ids.
// ---------------------------------------------------------------------------

export interface RevisionDeliveryEvent {
  entryId: IdLike;
  studentId: IdLike;
  /** SR_ABSENT (absent alert) or SR_DIGEST (present-student weekly digest). */
  kind: "SR_ABSENT" | "SR_DIGEST";
  /** Pre-rendered (sr.{absent,digest}.title). */
  titleBn: string;
  /** Pre-rendered (sr.{absent,digest}.body). */
  messageBn: string;
  /** The correction number after delivery (D-#1002) — each correction reaches the family once. */
  correction?: number;
}

// ---------------------------------------------------------------------------
// D-#452 — weekly guardian homework digest → each login-enabled guardian of the
// student (one row per guardian × child, the SR_DIGEST posture). Title + body
// are PRE-RENDERED by the dispatcher (MT N+1 guard). Returns notified guardian ids.
// ---------------------------------------------------------------------------

export interface HomeworkWeeklyDigestEvent {
  studentId: IdLike;
  sectionId: IdLike;
  /** dateKey of the week's Sunday — the dedupe scope. */
  weekStartKey: string;
  /** Pre-rendered (homework.weeklyDigest.title). */
  titleBn: string;
  /** Pre-rendered (homework.weeklyDigest.body), already self-capped. */
  messageBn: string;
}

export async function emitHomeworkWeeklyDigest(ev: HomeworkWeeklyDigestEvent): Promise<string[]> {
  const notified: string[] = [];
  await bestEffort("homework weekly digest", async () => {
    if (!(NOTIFICATION_KINDS as readonly string[]).includes("HW_WEEKLY_DIGEST")) return;

    const links = (await GuardianLink.find({ studentId: ev.studentId, active: { $ne: false } })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (guardianIds.length === 0) return;

    const guardians = (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;

    await Promise.all(
      guardians.map(async (g) => {
        await emit({
          recipientGuardianId: g._id.toString(),
          kind: "HW_WEEKLY_DIGEST",
          titleBn: ev.titleBn,
          bodyBn: ev.messageBn,
          refs: {
            date: ev.weekStartKey,
            studentId: ev.studentId.toString(),
            sectionId: ev.sectionId.toString(),
          },
          dedupeKey: dedupeKeys.hwWeeklyDigest(ev.weekStartKey, ev.studentId.toString(), g._id.toString()),
        });
        notified.push(g._id.toString());
      }),
    );
  });
  return notified;
}

// ---------------------------------------------------------------------------
// AL-10 (R31, D-#1674) — GWSUM: the weekly message for ONE child → each login-enabled guardian of that child.
// Title + body are built by the caller (self-clamped). Returns notified guardian ids.
// ---------------------------------------------------------------------------

export interface GuardianWeeklySummaryEvent {
  studentId: IdLike;
  sectionId: IdLike;
  /** dateKey of the school week's Sunday — the dedupe scope. */
  weekKey: string;
  titleBn: string;
  messageBn: string;
}

export async function emitGuardianWeeklySummary(ev: GuardianWeeklySummaryEvent): Promise<string[]> {
  const notified: string[] = [];
  await bestEffort("guardian weekly summary", async () => {
    if (!(NOTIFICATION_KINDS as readonly string[]).includes("GUARDIAN_WEEKLY_SUMMARY")) return;
    const links = (await GuardianLink.find({ studentId: ev.studentId, active: { $ne: false } })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (guardianIds.length === 0) return;
    const guardians = (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;
    await Promise.all(
      guardians.map(async (g) => {
        await emit({
          recipientGuardianId: g._id.toString(),
          kind: "GUARDIAN_WEEKLY_SUMMARY",
          titleBn: ev.titleBn,
          bodyBn: ev.messageBn,
          refs: { date: ev.weekKey, studentId: ev.studentId.toString(), sectionId: ev.sectionId.toString() },
          dedupeKey: dedupeKeys.guardianWeeklySummary(ev.weekKey, ev.studentId.toString(), g._id.toString()),
        });
        notified.push(g._id.toString());
      }),
    );
  });
  return notified;
}

// ---------------------------------------------------------------------------
// AL-11 (R14, D-#1675) — LPBEHIND: a শাখা × subject is 2+ weeks behind its term target → each given Principal.
// Title + body are built by the caller. Returns how many NEW notices were written (a re-run writes none).
// ---------------------------------------------------------------------------

export interface LessonBehindEvent {
  recipientUserIds: IdLike[];
  sectionId: IdLike;
  subject: string;
  /** dateKey of the school week's Sunday — the dedupe scope. */
  weekKey: string;
  titleBn: string;
  messageBn: string;
}

export async function emitLessonBehind(ev: LessonBehindEvent): Promise<number> {
  let written = 0;
  await bestEffort("lesson behind target", async () => {
    if (!(NOTIFICATION_KINDS as readonly string[]).includes("LESSON_BEHIND")) return;
    for (const r of ev.recipientUserIds) {
      const res = await emit({
        recipientUserId: r.toString(),
        kind: "LESSON_BEHIND",
        titleBn: ev.titleBn,
        bodyBn: ev.messageBn,
        refs: { date: ev.weekKey, sectionId: ev.sectionId.toString(), subject: ev.subject },
        dedupeKey: dedupeKeys.lessonBehind(ev.weekKey, ev.sectionId.toString(), ev.subject, r.toString()),
      });
      if (res.created) written++;
    }
  });
  return written;
}

// ---------------------------------------------------------------------------
// AL-12 (R16, D-#1676) — INTEGRITY_CASE: a new outside-help case → the class teacher(s) of the শাখা + the Principal.
// The notice names the child + subject and opens the case; it carries no mark detail. Returns how many NEW notices
// were written (a recompute of the same case writes none).
// ---------------------------------------------------------------------------

export interface IntegrityCaseEvent {
  recipientUserIds: IdLike[];
  caseId: IdLike;
  studentId: IdLike;
  sectionId: IdLike;
  subject: string;
  titleBn: string;
  messageBn: string;
}

export async function emitIntegrityCase(ev: IntegrityCaseEvent): Promise<number> {
  let written = 0;
  await bestEffort("homework integrity case", async () => {
    if (!(NOTIFICATION_KINDS as readonly string[]).includes("INTEGRITY_CASE")) return;
    for (const r of ev.recipientUserIds) {
      const res = await emit({
        recipientUserId: r.toString(),
        kind: "INTEGRITY_CASE",
        titleBn: ev.titleBn,
        bodyBn: ev.messageBn,
        refs: { studentId: ev.studentId.toString(), sectionId: ev.sectionId.toString(), subject: ev.subject },
        dedupeKey: dedupeKeys.integrityCase(ev.caseId.toString(), r.toString()),
      });
      if (res.created) written++;
    }
  });
  return written;
}

export async function emitRevisionDelivery(ev: RevisionDeliveryEvent): Promise<string[]> {
  const notified: string[] = [];
  await bestEffort("saturday-revision delivery", async () => {
    if (!(NOTIFICATION_KINDS as readonly string[]).includes(ev.kind)) return;

    const links = (await GuardianLink.find({ studentId: ev.studentId, active: { $ne: false } })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (guardianIds.length === 0) return;

    const guardians = (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;

    await Promise.all(
      guardians.map(async (g) => {
        await emit({
          recipientGuardianId: g._id.toString(),
          kind: ev.kind,
          titleBn: ev.titleBn,
          bodyBn: ev.messageBn,
          refs: { revisionEntryId: ev.entryId.toString(), studentId: ev.studentId.toString() },
          dedupeKey: dedupeKeys.revisionDelivery(ev.entryId.toString(), g._id.toString(), ev.correction ?? 0),
        });
        notified.push(g._id.toString());
      }),
    );
  });
  return notified;
}

// ---------------------------------------------------------------------------
// SR-2 (§3, D-#245) — consecutive-absence escalation → the student's login-enabled
// guardians AND every active Principal (reuses the SR_ABSENT kind with an escalation
// ref). The dispatch ledger (RevisionAbsenceDispatch) guards the once-per-threshold
// re-fire; this per-recipient dedupe guards the inbox re-emit. Title + body are
// PRE-RENDERED by the caller. Returns the notified recipient ids (guardians + principals).
// ---------------------------------------------------------------------------

export interface RevisionEscalationEvent {
  studentId: IdLike;
  streakLength: number;
  /** Active Principal user ids (resolved by the caller). */
  principalUserIds: IdLike[];
  /** Pre-rendered (sr.absent.title). */
  titleBn: string;
  /** Pre-rendered escalation body. */
  messageBn: string;
}

export async function emitRevisionEscalation(ev: RevisionEscalationEvent): Promise<string[]> {
  const notified: string[] = [];
  await bestEffort("saturday-revision absence escalation", async () => {
    if (!(NOTIFICATION_KINDS as readonly string[]).includes("SR_ABSENT")) return;

    // Guardians (login-enabled) of the student.
    const links = (await GuardianLink.find({ studentId: ev.studentId, active: { $ne: false } })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    const guardians =
      guardianIds.length > 0
        ? ((await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
            .select("_id")
            .lean()) as unknown as Array<{ _id: IdLike }>)
        : [];

    const refs = {
      studentId: ev.studentId.toString(),
      streakLength: ev.streakLength,
      escalation: true,
    };

    await Promise.all([
      ...guardians.map(async (g) => {
        await emit({
          recipientGuardianId: g._id.toString(),
          kind: "SR_ABSENT",
          titleBn: ev.titleBn,
          bodyBn: ev.messageBn,
          refs,
          dedupeKey: dedupeKeys.revisionEscalation(ev.studentId.toString(), ev.streakLength, g._id.toString()),
        });
        notified.push(g._id.toString());
      }),
      ...ev.principalUserIds.map(async (p) => {
        await emit({
          recipientUserId: p.toString(),
          kind: "SR_ABSENT",
          titleBn: ev.titleBn,
          bodyBn: ev.messageBn,
          refs,
          dedupeKey: dedupeKeys.revisionEscalation(ev.studentId.toString(), ev.streakLength, p.toString()),
        });
        notified.push(p.toString());
      }),
    ]);
  });
  return notified;
}

// ---------------------------------------------------------------------------
// Print job delivered (PQ-5, D-#281)
// ---------------------------------------------------------------------------

export interface PrintDeliveredEvent {
  printRequestId: string;
  /** The teacher who filed the request — the only recipient. */
  requestedBy: string;
  title: string;
}

/**
 * Tell the requesting teacher their print job has been handed back. Best-effort:
 * a notification failure must never block `markDelivered` (D-#72). The Office is
 * the single actor — the teacher does NOT confirm receipt (owner ruling, D-#281).
 */
export async function emitPrintDelivered(event: PrintDeliveredEvent): Promise<void> {
  return bestEffort("print delivered", async () => {
    await emit({
      recipientUserId: event.requestedBy,
      kind: "PRINT_DELIVERED",
      titleBn: await renderTemplate("print.delivered.title"),
      bodyBn: await renderTemplate("print.delivered.body", { title: event.title }),
      refs: { printRequestId: event.printRequestId },
      dedupeKey: dedupeKeys.printDelivered(event.printRequestId),
    });
  });
}

export interface PrintRequestedEvent {
  printRequestId: string;
  title: string;
  requesterName: string;
}

/**
 * Tell every queue OPERATOR (an active printing:process holder — Principal/Office by
 * default; PM §5.5, was "acting as Principal/Office") a new print request was filed
 * (D-#296) — the row rides every channel: the bell, native push, and browser web-push.
 * Best-effort; deduped per (job, operator).
 */
export async function emitPrintRequested(event: PrintRequestedEvent): Promise<void> {
  return bestEffort("print requested", async () => {
    const operators = (await holderIdsOf("printing:process")).map((id) => ({ _id: id }));
    const titleBn = await renderTemplate("print.requested.title");
    const bodyBn = await renderTemplate("print.requested.body", {
      title: event.title,
      requesterName: event.requesterName,
    });
    for (const op of operators) {
      await emit({
        recipientUserId: op._id.toString(),
        kind: "PRINT_REQUESTED",
        titleBn,
        bodyBn,
        refs: { printRequestId: event.printRequestId },
        dedupeKey: dedupeKeys.printRequested(event.printRequestId, op._id.toString()),
      });
    }
  });
}

// ---------------------------------------------------------------------------
// D-#342 — CT question-request loop
// ---------------------------------------------------------------------------

export interface CtQuestionNotifyEvent {
  requestId: string;
  titleBn: string;
  bodyBn: string;
  /** Stage-unique suffix (e.g. "review:r2") so later rounds are never deduped away. */
  dedupeSuffix: string;
}

/** Tell the REQUESTING teacher a paper round awaits their verdict. Best-effort. */
export async function emitCtQuestionTeacher(
  teacherId: string,
  event: CtQuestionNotifyEvent,
): Promise<void> {
  return bestEffort("ct question → teacher", async () => {
    await emit({
      recipientUserId: teacherId,
      kind: "CT_QUESTION_REVIEW",
      titleBn: event.titleBn,
      bodyBn: event.bodyBn,
      refs: { ctQuestionRequestId: event.requestId },
      dedupeKey: `ctq:${event.requestId}:${event.dedupeSuffix}`,
    });
  });
}

/** Tell every queue operator — each holder of `class_test_question:prepare` (PM §5.5;
 *  Office/Principal by default) — about a loop event (new request / changes requested /
 *  confirmed). Best-effort. */
export async function emitCtQuestionOffice(event: CtQuestionNotifyEvent): Promise<void> {
  return bestEffort("ct question → office", async () => {
    const operatorIds = await holderIdsOf("class_test_question:prepare");
    for (const opId of operatorIds) {
      await emit({
        recipientUserId: opId,
        kind: "CT_QUESTION_OFFICE",
        titleBn: event.titleBn,
        bodyBn: event.bodyBn,
        refs: { ctQuestionRequestId: event.requestId },
        dedupeKey: `ctq:${event.requestId}:${event.dedupeSuffix}:${opId}`,
      });
    }
  });
}

// ---------------------------------------------------------------------------
// CT-8 submit/approve loop — SUBMITTED → every approver (active Principal/Office);
// PUBLISHED → the exam's requesting teacher. Same posture as the D-#342 question
// loop: staff-facing, inline pre-rendered Bangla, best-effort, app-native.
// ---------------------------------------------------------------------------

export interface CtResultSubmittedEvent {
  testId: string;
  ctId: string;
  /** The submittedAt stamp this submit wrote — anchors the dedupe key so a
   *  re-submit (after a send-back/recall) RE-notifies the approvers. */
  submittedAtMs: number;
  titleBn: string;
  bodyBn: string;
}

/** Tell every approver — each holder of `class_test:publish` (PM §5.5; Office/Principal
 *  by default) — a teacher submitted an exam's results for review/approval. Best-effort. */
export async function emitCtResultSubmitted(event: CtResultSubmittedEvent): Promise<void> {
  return bestEffort("ct result submitted → office", async () => {
    const operatorIds = await holderIdsOf("class_test:publish");
    for (const opId of operatorIds) {
      await emit({
        recipientUserId: opId,
        kind: "CT_RESULT_SUBMITTED",
        titleBn: event.titleBn,
        bodyBn: event.bodyBn,
        refs: { classTestId: event.testId, ctId: event.ctId },
        dedupeKey: dedupeKeys.ctResultSubmitted(event.testId, event.submittedAtMs, opId),
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Staff leave submitted → every approver (active Principal/Office). App-native,
// inline Bangla, best-effort — mirrors the CT-8 submit notice (owner 2026-07-26).
// ---------------------------------------------------------------------------

export interface StaffLeaveSubmittedEvent {
  leaveApplicationId: string;
  titleBn: string;
  bodyBn: string;
}

/** Tell every approver (an active leave:approve holder — Principal/Office by default;
 *  PM §5.5) that a teacher submitted a leave application awaiting their approval.
 *  Best-effort. */
export async function emitStaffLeaveSubmitted(event: StaffLeaveSubmittedEvent): Promise<void> {
  return bestEffort("staff leave submitted → office", async () => {
    const operators = (await holderIdsOf("leave:approve")).map((id) => ({ _id: id }));
    for (const op of operators) {
      await emit({
        recipientUserId: op._id.toString(),
        kind: "STAFF_LEAVE_SUBMITTED",
        titleBn: event.titleBn,
        bodyBn: event.bodyBn,
        refs: { leaveApplicationId: event.leaveApplicationId },
        dedupeKey: dedupeKeys.staffLeaveSubmitted(event.leaveApplicationId, op._id.toString()),
      });
    }
  });
}

export interface CtResultPublishedEvent {
  testId: string;
  ctId: string;
  /** The exam's requesting teacher — the one recipient. */
  teacherUserId: string;
  /** The (max) version this publish stamped — part of the dedupe key so a
   *  republish (bumped version) RE-notifies; the same version is a no-op. */
  publishedVersion: number;
  titleBn: string;
  bodyBn: string;
}

/** Tell the exam's teacher their results were approved/published to guardians.
 *  Best-effort. */
export async function emitCtResultPublished(event: CtResultPublishedEvent): Promise<void> {
  return bestEffort("ct result published → teacher", async () => {
    await emit({
      recipientUserId: event.teacherUserId,
      kind: "CT_RESULT_PUBLISHED",
      titleBn: event.titleBn,
      bodyBn: event.bodyBn,
      refs: { classTestId: event.testId, ctId: event.ctId },
      dedupeKey: dedupeKeys.ctResultPublished(event.testId, event.publishedVersion, event.teacherUserId),
    });
  });
}

// ---------------------------------------------------------------------------
// D-#472 — the class test is confirmed and gone to print: tell the family what is
// coming, while there is still time to revise. Fires ONCE per test per guardian
// (dedupeKeys.classTestUpcoming is unversioned on purpose — a reprint is the same
// exam on the same day and must not re-notify).
//
// Recipients are the login-enabled guardians of every ACTIVE student in the section
// (the CLASS_TEST_RESULT posture, D-#31/#72): contact-only families have no inbox and
// are reached by the manual wa.me path, a limit recorded rather than papered over.
// ---------------------------------------------------------------------------

export interface ClassTestUpcomingEvent {
  testId: IdLike;
  sectionId: IdLike;
  /** Pre-rendered Bangla — the caller owns wording (no renderTemplate in this loop). */
  titleBn: string;
  bodyBn: string;
}

export async function emitClassTestUpcoming(ev: ClassTestUpcomingEvent): Promise<string[]> {
  const notified: string[] = [];
  await bestEffort("class-test upcoming → guardians", async () => {
    const students = (await Student.find({ sectionId: ev.sectionId, active: { $ne: false } })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;
    if (students.length === 0) return;

    const links = (await GuardianLink.find({
      studentId: { $in: students.map((s) => s._id) },
      active: { $ne: false },
    })
      .select("guardianId studentId")
      .lean()) as unknown as Array<{ guardianId: IdLike; studentId: IdLike }>;
    if (links.length === 0) return;

    const guardians = (await Guardian.find({
      _id: { $in: [...new Set(links.map((l) => l.guardianId.toString()))] },
      loginEnabled: true,
      active: true,
    })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;
    const reachable = new Set(guardians.map((g) => g._id.toString()));

    // One notice per GUARDIAN, not per link: a family with two children in the same
    // section sits one exam notice, not two identical ones.
    const firstStudentOf = new Map<string, string>();
    for (const l of links) {
      const gid = l.guardianId.toString();
      if (reachable.has(gid) && !firstStudentOf.has(gid)) firstStudentOf.set(gid, l.studentId.toString());
    }

    await Promise.all(
      [...firstStudentOf.entries()].map(async ([guardianId, studentId]) => {
        await emit({
          recipientGuardianId: guardianId,
          kind: "CLASS_TEST_UPCOMING",
          titleBn: ev.titleBn,
          bodyBn: ev.bodyBn,
          refs: {
            classTestId: ev.testId.toString(),
            sectionId: ev.sectionId.toString(),
            studentId,
          },
          dedupeKey: dedupeKeys.classTestUpcoming(ev.testId.toString(), guardianId),
        });
        notified.push(guardianId);
      }),
    );
  });
  return notified;
}

// ---------------------------------------------------------------------------
// Teaching notes / নোট ও গাইড (TN-3, D-#519–#523). STAFF-ONLY: this library has
// no guardian path (D-#521), so every recipient here is a User.
//
// The published-event audience is resolved from the ROUTINE, for the same reason
// the library's read scope is (D-#521): ARABIC and QURAN have no `Subject` row,
// so a grant-based lookup would silently notify nobody for those two subjects —
// and "nobody complained" is indistinguishable from "it worked".
// ---------------------------------------------------------------------------

export interface TeachingNotePublishedEvent {
  noteId: IdLike;
  classLevel: number;
  subject: string;
  title: string;
  className: string;
  subjectLabel: string;
  /** The uploader — excluded from their own notification. */
  uploadedBy: IdLike;
}

/** The teachers who teach `subject` to `classLevel`, from the routine. */
async function teachersOfPair(classLevel: number, subject: string): Promise<string[]> {
  const classes = (await Class.find({ level: classLevel, ...(await currentYearFilter()) }).select("_id").lean()) as unknown as Array<{
    _id: IdLike;
  }>;
  const classIds = classes.map((c) => c._id.toString());

  const slots = (await RoutineSlot.find({ subject, active: { $ne: false } })
    .select("teacherId groupType classId")
    .lean()) as unknown as Array<{
    teacherId?: IdLike | null;
    groupType: string;
    classId?: IdLike | null;
  }>;

  const ids = new Set<string>();
  for (const s of slots) {
    if (!s.teacherId) continue;
    // A cross-grade group (Quran/Arabic) spans classes by construction — its
    // teacher is an audience for that subject at every level (D-#521).
    if (s.groupType === "subjectgroup") ids.add(s.teacherId.toString());
    else if (s.classId && classIds.includes(s.classId.toString())) ids.add(s.teacherId.toString());
  }
  return [...ids];
}

export async function emitTeachingNotePublished(ev: TeachingNotePublishedEvent): Promise<void> {
  return bestEffort("teaching note published", async () => {
    const recipients = (await teachersOfPair(ev.classLevel, ev.subject)).filter(
      (id) => id !== ev.uploadedBy.toString(),
    );
    if (recipients.length === 0) return;

    const titleBn = await renderTemplate("teachingNote.published.title");
    const bodyBn = await renderTemplate("teachingNote.published.body", {
      className: ev.className,
      subject: ev.subjectLabel,
      title: ev.title,
    });
    for (const userId of recipients) {
      await emit({
        recipientUserId: userId,
        kind: "TEACHING_NOTE_PUBLISHED",
        titleBn,
        bodyBn,
        refs: { teachingNoteId: ev.noteId.toString() },
        dedupeKey: dedupeKeys.teachingNotePublished(ev.noteId.toString(), userId),
      });
    }
  });
}

export interface TeachingNoteCommentEvent {
  commentId: IdLike;
  noteId: IdLike;
  title: string;
  className: string;
  subjectLabel: string;
  /** The commenting teacher — excluded from their own notification. */
  authorId: IdLike;
  authorName: string;
  /** The uploader of the note's CURRENT version. */
  uploaderId?: IdLike | null;
}

/** A new suggestion → the note's uploader + the Principal (who supervises the loop). */
export async function emitTeachingNoteComment(ev: TeachingNoteCommentEvent): Promise<void> {
  return bestEffort("teaching note comment", async () => {
    const principals = (await User.find(actingAsFilter(["PRINCIPAL"]))
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;

    const ids = new Set<string>(principals.map((p) => p._id.toString()));
    if (ev.uploaderId) ids.add(ev.uploaderId.toString());
    ids.delete(ev.authorId.toString()); // never notify someone of their own comment
    if (ids.size === 0) return;

    const titleBn = await renderTemplate("teachingNote.comment.title");
    const bodyBn = await renderTemplate("teachingNote.comment.body", {
      teacherName: ev.authorName,
      className: ev.className,
      subject: ev.subjectLabel,
      title: ev.title,
    });
    for (const userId of ids) {
      await emit({
        recipientUserId: userId,
        kind: "TEACHING_NOTE_COMMENT",
        titleBn,
        bodyBn,
        refs: {
          teachingNoteId: ev.noteId.toString(),
          teachingNoteCommentId: ev.commentId.toString(),
        },
        dedupeKey: dedupeKeys.teachingNoteComment(ev.commentId.toString(), userId),
      });
    }
  });
}

export interface TeachingNoteCommentAddressedEvent {
  commentId: IdLike;
  noteId: IdLike;
  title: string;
  className: string;
  subjectLabel: string;
  /** The comment's author — the recipient. */
  authorId: IdLike;
  /** Who closed it; if that is the author themselves, nothing is emitted. */
  addressedBy: IdLike;
}

/** A suggestion marked addressed → tell the teacher who raised it. */
export async function emitTeachingNoteCommentAddressed(
  ev: TeachingNoteCommentAddressedEvent,
): Promise<void> {
  return bestEffort("teaching note comment addressed", async () => {
    if (ev.authorId.toString() === ev.addressedBy.toString()) return;
    await emit({
      recipientUserId: ev.authorId.toString(),
      kind: "TEACHING_NOTE_COMMENT_ADDRESSED",
      titleBn: await renderTemplate("teachingNote.commentAddressed.title"),
      bodyBn: await renderTemplate("teachingNote.commentAddressed.body", {
        title: ev.title,
        className: ev.className,
        subject: ev.subjectLabel,
      }),
      refs: {
        teachingNoteId: ev.noteId.toString(),
        teachingNoteCommentId: ev.commentId.toString(),
      },
      dedupeKey: dedupeKeys.teachingNoteCommentAddressed(ev.commentId.toString()),
    });
  });
}

// ---------------------------------------------------------------------------
// Guardian work claim (GC-2/GC-5, D-#551..#554) + the return-from-leave push
// (RL-2, D-#556). Bodies are built inline rather than through renderTemplate:
// these are app-native strings with no message-template key, and keeping the
// Bangla in one visible place matters more here than template indirection.
// ---------------------------------------------------------------------------

export interface WorkClaimNotifyEvent {
  claimId: string;
  tracker: string;
  workId: string;
  subject: string;
  studentId: string;
  sectionId: string;
  teacherId: string;
  claimedByGuardianId: string;
  status?: string;
  rejectReasonLabelBn?: string | null;
}

const trackerLabelBn = (tracker: string) =>
  tracker === "ASSIGNMENT" ? "অ্যাসাইনমেন্ট" : "বাড়ির কাজ";

/** A parent tapped — tell the teacher who issued the work, immediately. */
export async function emitWorkClaimFiled(ev: WorkClaimNotifyEvent): Promise<void> {
  return bestEffort("work claim filed", async () => {
    const student = (await Student.findById(ev.studentId).select("nameBn name").lean()) as
      | { nameBn?: string; name?: string }
      | null;
    const who = personName(student, "একজন শিক্ষার্থী");
    await emit({
      recipientUserId: ev.teacherId,
      kind: "WORK_CLAIM_FILED",
      titleBn: "অভিভাবক জানিয়েছেন কাজ হয়েছে",
      bodyBn:
        `${who} — ${trackerLabelBn(ev.tracker)} (${ev.workId}) বাড়িতে সম্পন্ন হয়েছে বলে ` +
        `অভিভাবক জানিয়েছেন। খাতা নিয়ে অ্যাপে জমা লিখে দিন।`,
      refs: {
        workClaimId: ev.claimId,
        workClaimTracker: ev.tracker,
        studentId: ev.studentId,
        sectionId: ev.sectionId,
      },
      dedupeKey: dedupeKeys.workClaimFiled(ev.claimId),
    });
  });
}

/**
 * WC-7: the claim has changed hands — tell its NEW owner at once (D-#594).
 *
 * Same `WORK_CLAIM_FILED` kind, because to this teacher that is exactly what it is:
 * work they have just been handed and must answer. Only the dedupe key and the
 * wording differ — the key carries the recipient, so the handover is not swallowed
 * by the original filing, and it repeats for each new owner but never for the same
 * one twice.
 */
export async function emitWorkClaimReassigned(ev: WorkClaimNotifyEvent): Promise<void> {
  return bestEffort("work claim reassigned", async () => {
    const student = (await Student.findById(ev.studentId).select("nameBn name").lean()) as
      | { nameBn?: string; name?: string }
      | null;
    const who = personName(student, "একজন শিক্ষার্থী");
    await emit({
      recipientUserId: ev.teacherId,
      kind: "WORK_CLAIM_FILED",
      titleBn: "অভিভাবকের জানানো কাজ এখন আপনার দায়িত্বে",
      bodyBn:
        `${who} — ${trackerLabelBn(ev.tracker)} (${ev.workId}) বাড়িতে সম্পন্ন হয়েছে বলে ` +
        `অভিভাবক আগেই জানিয়েছেন। বিষয়টি এখন আপনার, তাই খাতা নিয়ে অ্যাপে জমা লিখে দিন।`,
      refs: {
        workClaimId: ev.claimId,
        workClaimTracker: ev.tracker,
        studentId: ev.studentId,
        sectionId: ev.sectionId,
      },
      dedupeKey: dedupeKeys.workClaimReassigned(ev.claimId, ev.teacherId),
    });
  });
}

/** The Office nudge (D-#554): re-fire the SAME message, once per claim per day.
 *  Office cannot resolve a claim — this is the entire extent of what it can do. */
export async function emitWorkClaimNudge(ev: WorkClaimNotifyEvent, at: Date): Promise<void> {
  return bestEffort("work claim nudge", async () => {
    const student = (await Student.findById(ev.studentId).select("nameBn name").lean()) as
      | { nameBn?: string; name?: string }
      | null;
    const who = personName(student, "একজন শিক্ষার্থী");
    await emit({
      recipientUserId: ev.teacherId,
      kind: "WORK_CLAIM_FILED",
      titleBn: "অভিভাবকের জানানো এখনো বাকি",
      bodyBn:
        `${who} — ${trackerLabelBn(ev.tracker)} (${ev.workId})। অফিস থেকে মনে করিয়ে ` +
        `দেওয়া হলো: খাতা নিয়ে জমা লিখে দিন, অথবা কারণসহ নাকচ করুন।`,
      refs: {
        workClaimId: ev.claimId,
        workClaimTracker: ev.tracker,
        studentId: ev.studentId,
        sectionId: ev.sectionId,
      },
      dedupeKey: dedupeKeys.workClaimNudged(ev.claimId, dateKeyOf(at)),
    });
  });
}

/** Tell the family how it ended — accepted, or rejected with the teacher's reason.
 *  A claim that ends in silence is the exact failure this feature exists to remove. */
export async function emitWorkClaimResolved(claim: {
  _id: IdLike;
  tracker: string;
  workId: string;
  claimedByGuardianId: IdLike;
  studentId: IdLike;
  sectionId: IdLike;
  status: string;
  rejectReason?: string | null;
}): Promise<void> {
  return bestEffort("work claim resolved", async () => {
    const guardian = await Guardian.findOne({
      _id: claim.claimedByGuardianId,
      loginEnabled: true,
      active: true,
    })
      .select("_id")
      .lean();
    if (!guardian) return; // contact-only guardian — no inbox (D-#31/#72)

    const accepted = claim.status === "ACCEPTED";
    const reasonBn = claim.rejectReason
      ? WORK_CLAIM_REJECT_REASON_LABELS_BN[claim.rejectReason as WorkClaimRejectReason]
      : null;
    await emit({
      recipientGuardianId: claim.claimedByGuardianId.toString(),
      kind: "WORK_CLAIM_RESOLVED",
      titleBn: accepted ? "শিক্ষক জমা লিখে দিয়েছেন" : "আপনার জানানোর উত্তর এসেছে",
      bodyBn: accepted
        ? `${trackerLabelBn(claim.tracker)} (${claim.workId}) জমা হিসেবে লেখা হয়েছে। ধন্যবাদ।`
        : `${trackerLabelBn(claim.tracker)} (${claim.workId}) — শিক্ষক: ${reasonBn ?? "নাকচ"}।`,
      refs: {
        workClaimId: claim._id.toString(),
        workClaimTracker: claim.tracker,
        studentId: claim.studentId.toString(),
        sectionId: claim.sectionId.toString(),
      },
      dedupeKey: dedupeKeys.workClaimResolved(claim._id.toString()),
    });
  });
}

/** How many teachers the digest names before folding the rest into "+N জন". */
const WORK_CLAIM_DIGEST_TEACHERS_SHOWN = 6;

/**
 * The 10:30 digest (D-#710; was D-#554's 11:30 / 13:00 rungs). ONE row per
 * recipient per day carrying the COUNT plus a per-teacher breakdown — who holds how
 * many, and how many school days the oldest has waited — never one row per claim.
 * The caller resolves the recipients (every Principal + Office user + the
 * Principal-named extras).
 */
export async function emitWorkClaimEscalation(
  recipientIds: readonly string[],
  openCount: number,
  byTeacher: ReadonlyArray<{ teacherName: string; count: number; oldestDays: number }>,
  at: Date,
): Promise<number> {
  let sent = 0;
  await bestEffort("work claim escalation", async () => {
    if (openCount <= 0) return;
    const dateKey = dateKeyOf(at);
    const rung = "1030";
    const titleBn = "অভিভাবকের জানানো নিষ্পন্ন হয়নি";
    const shown = byTeacher.slice(0, WORK_CLAIM_DIGEST_TEACHERS_SHOWN);
    const rest = byTeacher.length - shown.length;
    const lines = shown.map(
      (t) => `${t.teacherName || "—"} ${bnNum(t.count)}টি (${bnNum(t.oldestDays)} দিন)`,
    );
    const breakdown = lines.length
      ? ` শিক্ষকভিত্তিক: ${lines.join(", ")}${rest > 0 ? `, আরও ${bnNum(rest)} জন` : ""}।`
      : "";
    const bodyBn = `${bnNum(openCount)}টি জানানো সকাল ১০:৩০ পর্যন্ত নিষ্পন্ন হয়নি।${breakdown}`;
    for (const id of recipientIds) {
      await emit({
        recipientUserId: id,
        kind: "WORK_CLAIM_ESCALATED",
        titleBn,
        bodyBn,
        refs: { date: dateKey, stage: rung },
        dedupeKey: dedupeKeys.workClaimEscalated(dateKey, rung, id),
      });
      sent += 1;
    }
  });
  return sent;
}

/**
 * RL-2 (D-#556): a student is back after an absence. CLASS TEACHER only — the card
 * is scoped to subject teachers too, but one returning student would otherwise push
 * every teacher who meets them that day. Fired from the attendance mark/amend seam,
 * so it only ever announces a return attendance has CONFIRMED.
 */
export interface StudentReturnedEvent {
  studentId: IdLike;
  studentNameBn: string;
  sectionId: IdLike;
  teacherId: IdLike;
  /** Open ABSENT_REDELIVER items — "hand these out". */
  redeliverCount: number;
  /** Open DUE/CHASE items — "collect these". */
  collectCount: number;
  at: Date;
}

export async function emitStudentReturned(ev: StudentReturnedEvent): Promise<void> {
  return bestEffort("student returned", async () => {
    if (ev.redeliverCount + ev.collectCount === 0) return; // nothing to ask for
    const parts: string[] = [];
    if (ev.redeliverCount > 0) parts.push(`${ev.redeliverCount} টি পুনরায় দিতে হবে`);
    if (ev.collectCount > 0) parts.push(`${ev.collectCount} টি জমা নিতে হবে`);
    await emit({
      recipientUserId: ev.teacherId.toString(),
      kind: "STUDENT_RETURNED",
      titleBn: "ছুটি শেষে ফিরেছে",
      bodyBn: `${ev.studentNameBn} আজ ফিরেছে — ${parts.join(", ")}।`,
      refs: {
        studentId: ev.studentId.toString(),
        sectionId: ev.sectionId.toString(),
        date: dateKeyOf(ev.at),
      },
      dedupeKey: dedupeKeys.studentReturned(
        dateKeyOf(ev.at),
        ev.studentId.toString(),
        ev.teacherId.toString(),
      ),
    });
  });
}

// ---------------------------------------------------------------------------
// D-#644 — exam syllabus: publish → the class's guardians;
//                          teacher sign-off → the Principal
// ---------------------------------------------------------------------------

export interface SyllabusPublishedEvent {
  syllabusId: IdLike;
  examId: IdLike;
  /** Null on a Quran/Arabic LEVEL syllabus, which belongs to no single class. */
  classId: IdLike | null;
  subject: string;
  /** The publish stamp — discriminates a re-publish after a §7.3 send-back. */
  publishedAt: Date;
  examName: string;
  /** The class name, or the level label ("বুক ২ (বালক) + বুক ২ (বালিকা)"). */
  className: string;
  /**
   * The exact students to notify, when they cannot be derived from a class.
   * A LEVEL syllabus spans several classes and only SOME children of each, so
   * `classId` cannot answer "whose parents care about this paper" — the group
   * memberships can. Without this the emitter would find no students and the
   * families of a published level syllabus would simply never hear.
   */
  studentIds?: IdLike[];
}

/**
 * A published syllabus → every login-enabled guardian of a student in that CLASS.
 *
 * The class, not a section: `ExamSyllabus` is keyed (exam × class × subject) and
 * `guardianChildSyllabus` reads the child's CLASS, so the recipient set has to be
 * drawn the same way or a family would be told about a syllabus their child's
 * screen doesn't list (or worse, miss one it does).
 *
 * Fires on PUBLISH and nowhere else (owner ruling, 2026-09-06). A teacher's
 * sign-off leaves the row at PRINCIPAL_REVIEW, which the guardian read refuses on
 * `publishedAt` — notifying there would have been a tap into an empty screen, and
 * §7.3 can still pull the row back to DRAFT afterwards.
 */
export async function emitSyllabusPublished(ev: SyllabusPublishedEvent): Promise<void> {
  return bestEffort("syllabus published", async () => {
    const students = ev.studentIds
      ? ev.studentIds.map((id) => ({ _id: id }))
      : ((await Student.find({ classId: ev.classId, active: true })
          .select("_id")
          .lean()) as unknown as Array<{ _id: IdLike }>);
    if (students.length === 0) return;

    const links = (await GuardianLink.find({
      studentId: { $in: students.map((s) => s._id) },
      active: { $ne: false }, // missing = active (pre-GP-1 rows)
    })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const guardianIds = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (guardianIds.length === 0) return;

    // Login-enabled only — a contact-only guardian has no inbox (D-#31/#72).
    const guardians = (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;
    if (guardians.length === 0) return;

    const subjectBn = (ROUTINE_SUBJECT_LABELS_BN as Record<string, string>)[ev.subject] ?? ev.subject;
    const titleBn = await renderTemplate("syllabus.published.title");
    const bodyBn = await renderTemplate("syllabus.published.body", {
      examName: ev.examName,
      className: ev.className,
      subject: subjectBn,
    });
    const publishedAtKey = ev.publishedAt.toISOString();
    // A LEVEL syllabus has no class, and the deep link already falls back to the
    // syllabus list when the triple is incomplete — so the key is simply absent
    // rather than carrying an empty string that would navigate to a dead screen.
    const refs = {
      syllabusId: ev.syllabusId.toString(),
      examId: ev.examId.toString(),
      ...(ev.classId ? { classId: ev.classId.toString() } : {}),
      subject: ev.subject,
    };
    // One upsert per guardian, in parallel: this is awaited inside the publish
    // mutation, and a class's families are serial round-trips to Atlas otherwise.
    await Promise.all(
      guardians.map((g) =>
        emit({
          recipientGuardianId: g._id.toString(),
          kind: "EXAM_SYLLABUS_PUBLISHED",
          titleBn,
          bodyBn,
          refs,
          dedupeKey: dedupeKeys.syllabusPublished(
            ev.syllabusId.toString(),
            publishedAtKey,
            g._id.toString(),
          ),
        }),
      ),
    );
  });
}

export interface SyllabusAwaitingPublishEvent {
  syllabusId: IdLike;
  examId: IdLike;
  /** Null on a LEVEL syllabus (Quran/Arabic from class one up) — see `className`. */
  classId: IdLike | null;
  subject: string;
  /** The sign-off stamp — a re-approval after a send-back re-notifies. */
  approvedAt: Date;
  examName: string;
  className: string;
  /** The teacher who signed off (or the Principal, on the §7.2 bypass). */
  teacherName: string;
}

/**
 * A teacher's sign-off → the Principal, because publishing is theirs alone
 * (`assertCanPublish` is a role check, deliberately not a grantable permission).
 * Office holds `exam:manage` and still cannot release, so telling Office here would
 * be telling someone who cannot act.
 *
 * This is the other half of the owner's 2026-09-06 ruling: guardians hear at
 * publish, so the sign-off has to reach the one desk that can get it there.
 */
export async function emitSyllabusAwaitingPublish(ev: SyllabusAwaitingPublishEvent): Promise<void> {
  return bestEffort("syllabus awaiting publish", async () => {
    const principals = (await User.find(actingAsFilter(["PRINCIPAL"]))
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;
    if (principals.length === 0) return;

    const subjectBn = (ROUTINE_SUBJECT_LABELS_BN as Record<string, string>)[ev.subject] ?? ev.subject;
    const titleBn = await renderTemplate("syllabus.awaitingPublish.title");
    const bodyBn = await renderTemplate("syllabus.awaitingPublish.body", {
      examName: ev.examName,
      className: ev.className,
      subject: subjectBn,
      teacherName: ev.teacherName,
    });
    const approvedAtKey = ev.approvedAt.toISOString();
    for (const p of principals) {
      await emit({
        recipientUserId: p._id.toString(),
        kind: "EXAM_SYLLABUS_AWAITING_PUBLISH",
        titleBn,
        bodyBn,
        refs: {
          syllabusId: ev.syllabusId.toString(),
          examId: ev.examId.toString(),
          ...(ev.classId ? { classId: ev.classId.toString() } : {}),
          subject: ev.subject,
        },
        dedupeKey: dedupeKeys.syllabusAwaitingPublish(
          ev.syllabusId.toString(),
          approvedAtKey,
          p._id.toString(),
        ),
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Mark-submission guard (D-#889–#893, docs/prd-mark-submission-guard.md)
// ---------------------------------------------------------------------------

/** Login-enabled, active guardians of one child (contact-only guardians have no inbox,
 *  D-#31/#72; a link with no `active` field counts as active, pre-GP-1 rows). */
async function inboxGuardianIdsOf(studentId: IdLike): Promise<string[]> {
  const links = (await GuardianLink.find({ studentId, active: { $ne: false } })
    .select("guardianId")
    .lean()) as unknown as Array<{ guardianId: IdLike }>;
  const ids = [...new Set(links.map((l) => l.guardianId.toString()))];
  if (ids.length === 0) return [];
  const guardians = (await Guardian.find({ _id: { $in: ids }, loginEnabled: true, active: true })
    .select("_id")
    .lean()) as unknown as Array<{ _id: IdLike }>;
  return guardians.map((g) => g._id.toString());
}

async function studentNameOf(studentId: IdLike): Promise<string> {
  const st = await Student.findById(studentId).select("name nameBn").lean();
  return personName(st, "আপনার সন্তান");
}

const workLabelBn = (tracker: "HOMEWORK" | "ASSIGNMENT") => (tracker === "HOMEWORK" ? "বাড়ির কাজ" : "অ্যাসাইনমেন্ট");

export interface AssignmentFirstChaseEvent {
  recordId: IdLike;
  asId: string;
  studentId: IdLike;
  sectionId: IdLike;
  subject: HwSubject;
  at: Date;
}

/** D-#891 — the first chase of an assignment record tells the family, with the gift
 *  warning (owner: "give notification to guardian as well with warning"). */
export async function emitAssignmentFirstChase(ev: AssignmentFirstChaseEvent): Promise<void> {
  return bestEffort("assignment first chase", async () => {
    const guardianIds = await inboxGuardianIdsOf(ev.studentId);
    if (guardianIds.length === 0) return;
    const child = await studentNameOf(ev.studentId);
    const dateKey = dhakaDayKey(ev.at);
    const titleBn = "অ্যাসাইনমেন্ট জমা হয়নি";
    const bodyBn = `${child} আজ ${HW_SUBJECT_LABELS_BN[ev.subject] ?? ev.subject} অ্যাসাইনমেন্ট (${ev.asId}) জমা দেয়নি। জমা না দিলে এই সপ্তাহের উপহার পাবে না।`;
    await Promise.all(
      guardianIds.map((gid) =>
        emit({
          recipientGuardianId: gid,
          kind: ASSIGNMENT_CHASE_KIND,
          titleBn,
          bodyBn,
          refs: { studentId: ev.studentId.toString(), sectionId: ev.sectionId.toString() },
          dedupeKey: dedupeKeys.asFirstChase(ev.recordId.toString(), dateKey, gid),
        }),
      ),
    );
  });
}

export interface WorkMarkCorrectedEvent {
  tracker: "HOMEWORK" | "ASSIGNMENT";
  recordId: IdLike;
  itemId: IdLike;
  itemCode: string;
  studentId: IdLike;
  sectionId: IdLike;
  subject: HwSubject;
  at: Date;
  /** The reason picked on the submit pass (D-#938); none = the D-#893 apology. */
  reasonCode?: string | null;
}

/** D-#893 — the family was told the work was not brought; tell them it was wrong. */
export async function emitWorkMarkCorrected(ev: WorkMarkCorrectedEvent): Promise<void> {
  return bestEffort("work mark corrected", async () => {
    const guardianIds = await inboxGuardianIdsOf(ev.studentId);
    if (guardianIds.length === 0) return;
    const child = await studentNameOf(ev.studentId);
    const dateKey = dhakaDayKey(ev.at);
    const work = `${HW_SUBJECT_LABELS_BN[ev.subject] ?? ev.subject} ${workLabelBn(ev.tracker)} (${ev.itemCode})`;
    // D-#938: the child brought it late, straight to the teacher — the morning notice was
    // right at the time, so no apology; ask the family to use the office route next time.
    const lateDirect = ev.reasonCode === "LATE_DIRECT";
    const titleBn = lateDirect ? "কাজ পরে জমা হয়েছে" : "দুঃখিত — আগের বার্তাটি ভুল ছিল";
    const bodyBn = lateDirect
      ? `${child} আজকের ${work} অফিসে জমা দেয়নি, পরে সরাসরি শিক্ষকের হাতে দিয়েছে। কাজটি এখন জমা হিসেবে ধরা হয়েছে। অনুগ্রহ করে নিয়মমতো অফিসে জমা দিতে বলুন।`
      : `দুঃখিত, আজ ${child}-এর ${work} জমা দেয়নি বলে যে বার্তা গিয়েছিল তা ভুল ছিল। সে জমা দিয়েছে।`;
    await Promise.all(
      guardianIds.map((gid) =>
        emit({
          recipientGuardianId: gid,
          kind: "WORK_MARK_CORRECTED",
          titleBn,
          bodyBn,
          refs: {
            studentId: ev.studentId.toString(),
            sectionId: ev.sectionId.toString(),
            // The tracker says which list to open (the WC-6 ref, already on the wire).
            workClaimTracker: ev.tracker,
            ...(ev.tracker === "HOMEWORK" ? { hwItemId: ev.itemId.toString() } : {}),
          },
          dedupeKey: dedupeKeys.workMarkCorrected(ev.tracker, ev.recordId.toString(), dateKey, gid),
        }),
      ),
    );
  });
}

export interface MarkCorrectionEvent {
  noteId: IdLike;
  tracker: "HOMEWORK" | "ASSIGNMENT";
  teacherId: IdLike;
  itemCode: string;
  sectionId: IdLike;
  subject: HwSubject;
  dateKey: string;
}

/** D-#893 — Office + Principal (`mark_submission:alerts`) hear of a same-day correction,
 *  once per note. The teacher is never told about their own note this way (they see the
 *  alert on screen). */
export async function emitMarkCorrection(ev: MarkCorrectionEvent): Promise<void> {
  return bestEffort("mark correction", async () => {
    const teacherId = ev.teacherId.toString();
    const recipients = (await holderIdsOf("mark_submission:alerts")).filter((id) => id !== teacherId);
    if (recipients.length === 0) return;
    const teacher = await User.findById(teacherId).select("name nameBn").lean();
    const sec = await Section.findById(ev.sectionId).select("nameBn classId").lean();
    const cls = sec ? await Class.findById(sec.classId).select("nameBn").lean() : null;
    const where = [cls?.nameBn, sec?.nameBn].filter(Boolean).join(" · ");
    const titleBn = "জমার হিসাবে ভুল";
    const bodyBn = `${personName(teacher, "একজন শিক্ষক")} আজ ${where} — ${HW_SUBJECT_LABELS_BN[ev.subject] ?? ev.subject} ${workLabelBn(ev.tracker)} (${ev.itemCode})-এ "জমা দেয়নি" চিহ্নিত করার পর একই দিনে বদলেছেন। ওই শিক্ষার্থীদের অভিভাবক ভুল বার্তা পেয়েছিলেন; তাঁদের সংশোধনী পাঠানো হয়েছে।`;
    await Promise.all(
      recipients.map((rid) =>
        emit({
          recipientUserId: rid,
          kind: "MARK_CORRECTION",
          titleBn,
          bodyBn,
          refs: { teacherId, date: ev.dateKey, sectionId: ev.sectionId.toString() },
          dedupeKey: dedupeKeys.markCorrection(ev.noteId.toString(), rid),
        }),
      ),
    );
  });
}

/** D-#890 — the 09:30 push to Office + Principal. Returns how many rows were written. */
export async function emitMarkSubmissionEscalation(ev: {
  dateKey: string;
  teacherCount: number;
  itemCount: number;
  /** AL-9: how many of `itemCount` are papers whose per-question marks are not entered (0 / absent = the 2026 text). */
  marksItemCount?: number;
}): Promise<number> {
  let created = 0;
  await bestEffort("mark submission escalation", async () => {
    const recipients = await holderIdsOf("mark_submission:alerts");
    const marksN = ev.marksItemCount ?? 0;
    const titleBn = marksN > 0 ? "জমার হিসাব ও নম্বর বাকি" : "অ্যাসাইনমেন্টের জমার হিসাব বাকি";
    const bodyBn =
      marksN > 0
        ? `${bnNum(ev.teacherCount)} জন শিক্ষকের ${bnNum(ev.itemCount)}টি কাজের জমার হিসাব বা প্রশ্নভিত্তিক নম্বর এখনো দেওয়া হয়নি (এর মধ্যে ${bnNum(marksN)}টি নম্বরের)। তালিকা দেখতে অ্যাপ খুলুন।`
        : `${bnNum(ev.teacherCount)} জন শিক্ষক ${bnNum(ev.itemCount)}টি অ্যাসাইনমেন্টের জমার হিসাব এখনো দেননি। তালিকা দেখতে অ্যাপ খুলুন।`;
    for (const rid of recipients) {
      const res = await emit({
        recipientUserId: rid,
        kind: "MARK_SUBMISSION_ESCALATION",
        titleBn,
        bodyBn,
        refs: { date: ev.dateKey },
        dedupeKey: dedupeKeys.markSubmissionEscalation(ev.dateKey, rid),
      });
      if (res.created) created += 1;
    }
  });
  return created;
}

/**
 * D-#902 — an issued letter sent to the staff member it is addressed to. Opens their
 * আমার চিঠি screen. Returns whether a notice was written; the caller reports it.
 */
export async function emitStaffLetterSent(ev: {
  letterId: string;
  recipientUserId: string;
  sendIndex: number;
  kindLabelBn: string;
  refNo: string;
}): Promise<boolean> {
  let created = false;
  await bestEffort("staff letter sent", async () => {
    const res = await emit({
      recipientUserId: ev.recipientUserId,
      kind: "STAFF_LETTER_SENT",
      titleBn: `আপনার নতুন চিঠি: ${ev.kindLabelBn}`,
      bodyBn: `স্কুল আপনাকে একটি চিঠি পাঠিয়েছে (${ev.refNo})। কর্মী → আমার চিঠি থেকে খুলে দেখুন।`,
      refs: {},
      dedupeKey: dedupeKeys.staffLetterSent(ev.letterId, ev.recipientUserId, ev.sendIndex),
    });
    created = res.created;
  });
  return created;
}

/**
 * Salary sent (D-#915): one notice per person in a payment group the office has marked
 * paid. Short by the owner's choice — the amount and how it went; the breakdown is on the
 * payslip the tap opens (আমার রেকর্ড).
 */
export async function emitSalarySent(ev: {
  runId: string;
  channel: string;
  recipientUserId: string;
  sendIndex: number;
  monthBn: string;
  netPayBn: string;
  howBn: string;
}): Promise<boolean> {
  let created = false;
  await bestEffort("salary sent", async () => {
    const res = await emit({
      recipientUserId: ev.recipientUserId,
      kind: "SALARY_SENT",
      titleBn: `${ev.monthBn}-এর বেতন দেওয়া হয়েছে`,
      bodyBn: `আপনার বেতন ৳${ev.netPayBn} ${ev.howBn} দেওয়া হয়েছে। কর্তন ও পুরো হিসাব দেখতে চাপুন।`,
      refs: {},
      dedupeKey: dedupeKeys.salarySent(ev.runId, ev.channel, ev.recipientUserId, ev.sendIndex),
    });
    created = res.created;
  });
  return created;
}

// ---------------------------------------------------------------------------
// Staff mistake record (D-#936–#939, docs/prd-staff-mistakes.md) — both open the person's
// own আমার ভুল ও ব্যাখ্যা list.
// ---------------------------------------------------------------------------

/** "রবিবার, ৮ নভেম্বর বিকেল ৫টা" — Dhaka time in words, never Intl's "এ ৫:০০ PM" (D-#1012). */
export function bnDeadline(at: Date): string {
  const day = new Intl.DateTimeFormat("bn-BD", { timeZone: "Asia/Dhaka", weekday: "long", day: "numeric", month: "long" }).format(at);
  const [h, m] = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dhaka", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .format(at)
    .split(":")
    .map(Number) as [number, number];
  const part = h < 4 ? "রাত" : h < 6 ? "ভোর" : h < 12 ? "সকাল" : h < 15 ? "দুপুর" : h < 18 ? "বিকেল" : h < 20 ? "সন্ধ্যা" : "রাত";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const clock = m === 0 ? `${bnNum(h12)}টা` : `${bnNum(h12)}:${bnNum(String(m).padStart(2, "0"))}`;
  return `${day} ${part} ${clock}`;
}

/**
 * D-#937 — a caught mistake waits for the person's reason until the deadline. D-#1012: the
 * notice names the place (title) and the thing itself (`detail`, e.g. the item and children),
 * so the person knows which mistake it is before opening the app.
 */
export async function emitStaffMistakeExplain(ev: {
  mistakeId: IdLike;
  recipientUserId: IdLike;
  kind: string;
  explainDueAt: Date;
  detail?: string | null;
}): Promise<void> {
  return bestEffort("staff mistake explain", async () => {
    const due = bnDeadline(ev.explainDueAt);
    const place = STAFF_MISTAKE_KIND_TITLE_BN[ev.kind as StaffMistakeKind];
    const detail = ev.detail?.trim() ? `${ev.detail.trim()}\n` : "";
    await emit({
      recipientUserId: ev.recipientUserId.toString(),
      kind: "STAFF_MISTAKE_EXPLAIN",
      titleBn: place ? `ব্যাখ্যা দিন: ${place}` : "ভুলের ব্যাখ্যা দিন",
      bodyBn: `${detail}${due}-এর মধ্যে কী হয়েছিল জানান — না জানালে এটি ভুল হিসেবে গণ্য হবে।`,
      refs: {},
      dedupeKey: dedupeKeys.staffMistakeExplain(ev.mistakeId.toString(), ev.recipientUserId.toString()),
    });
  });
}

const STAFF_MISTAKE_DECISION_BN: Record<string, string> = {
  EXCUSE: "আপনার কারণ গ্রহণ করা হয়েছে — এটি ভুল হিসেবে গণ্য হবে না।",
  COUNT: "এটি ভুল হিসেবে গণ্য করা হয়েছে।",
  MOVE: "দায় অন্য একজনের কাছে সরানো হয়েছে — আপনার ফাইলে গণ্য হবে না।",
};

/** D-#939 — the reviewer's decision on the person's entry. */
export async function emitStaffMistakeDecided(ev: {
  mistakeId: IdLike;
  recipientUserId: IdLike;
  decision: string;
  note: string;
}): Promise<void> {
  return bestEffort("staff mistake decided", async () => {
    const line = STAFF_MISTAKE_DECISION_BN[ev.decision] ?? "";
    await emit({
      recipientUserId: ev.recipientUserId.toString(),
      kind: "STAFF_MISTAKE_DECIDED",
      titleBn: "ব্যাখ্যার সিদ্ধান্ত",
      bodyBn: ev.note ? `${line} মন্তব্য: "${ev.note}"` : line,
      refs: {},
      dedupeKey: dedupeKeys.staffMistakeDecided(ev.mistakeId.toString(), ev.recipientUserId.toString(), Date.now()),
    });
  });
}

// ---------------------------------------------------------------------------
// Warning ladder (D-#940–#942): the person, the reviewers, and the booked meeting.
// ---------------------------------------------------------------------------

// D-#1150: the person is never told they reached a warning step (no notice, no pop-up).

const WARNING_STEP_REVIEWER_BN: Record<string, string> = {
  WARNING: "তাঁকে কিছু জানানো হয়নি — দরকার হলে সামনাসামনি কথা বলুন।",
  MEETING: "সামনাসামনি আলোচনার সময় ঠিক করুন।",
  CONDUCT: "শৃঙ্খলার ধাপ খোলার কথা বিবেচনা করুন (নিজে থেকে খোলা হয়নি)।",
};

/** D-#941 — reviewers / the Principal: someone reached a rung, or asked to move the meeting. */
export async function emitStaffWarningStep(ev: {
  warningId: IdLike;
  recipientUserIds: string[];
  staffName: string;
  step: string;
  count: number;
  windowDays: number;
  variant: "REACHED" | "OTHER_TIME";
}): Promise<void> {
  return bestEffort("staff warning step", async () => {
    const bodyBn =
      ev.variant === "OTHER_TIME"
        ? `${ev.staffName} সতর্কবার্তার আলোচনার জন্য অন্য সময় চেয়েছেন।`
        : `${ev.staffName} — গত ${bnNum(ev.windowDays)} দিনে ${bnNum(ev.count)}টি ভুল গণ্য হয়েছে। ${WARNING_STEP_REVIEWER_BN[ev.step] ?? ""}`;
    await Promise.all(
      ev.recipientUserIds.map((rid) =>
        emit({
          recipientUserId: rid,
          kind: "STAFF_MISTAKE_STEP",
          titleBn: ev.variant === "OTHER_TIME" ? "আলোচনার সময় বদলাতে চান" : "কর্মীর ভুলের সীমা",
          bodyBn,
          refs: {},
          dedupeKey: dedupeKeys.staffWarningStep(ev.warningId.toString(), rid, ev.variant),
        }),
      ),
    );
  });
}

/** D-#941 — the person: the face-to-face talk is booked (or its summary is ready). */
export async function emitStaffWarningMeeting(ev: {
  warningId: IdLike;
  recipientUserId: IdLike;
  at?: Date;
  place?: string;
  summary?: string;
  stamp: number;
}): Promise<void> {
  return bestEffort("staff warning meeting", async () => {
    const when = ev.at
      ? new Intl.DateTimeFormat("bn-BD", { timeZone: "Asia/Dhaka", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }).format(ev.at)
      : "";
    await emit({
      recipientUserId: ev.recipientUserId.toString(),
      kind: "STAFF_MISTAKE_MEETING",
      titleBn: ev.summary ? "আলোচনার সারাংশ" : "আলোচনার সময়",
      bodyBn: ev.summary ? `সংশোধনের পদক্ষেপ: ${ev.summary}` : `আলোচনা: ${when}, ${ev.place ?? ""}`,
      refs: {},
      dedupeKey: dedupeKeys.staffWarningMeeting(ev.warningId.toString(), ev.recipientUserId.toString(), ev.stamp),
    });
  });
}

/**
 * D-#1020 — the end-of-day mistake report to a holder of staff_mistakes:view_all. `refs.date`
 * (YYYY-MM-DD) opens that day's list. The people named are never told (quiet record).
 */
export async function emitStaffMistakeDaily(ev: {
  recipientUserId: IdLike;
  dateKey: string;
  titleBn: string;
  bodyBn: string;
}): Promise<void> {
  return bestEffort("staff mistake daily", async () => {
    await emit({
      recipientUserId: ev.recipientUserId.toString(),
      kind: "STAFF_MISTAKE_DAILY",
      titleBn: ev.titleBn,
      bodyBn: ev.bodyBn,
      refs: { date: ev.dateKey },
      dedupeKey: dedupeKeys.staffMistakeDaily(ev.dateKey, ev.recipientUserId.toString()),
    });
  });
}

// ---------------------------------------------------------------------------
// D-#1660 — exam sitting duty: the teacher is TOLD when put on, moved, or taken off a sitting.
// SCHOOL_NOTICE (no new kind — vocab is a contract file); the tap opens "আমার পরীক্ষার ডিউটি".
// ---------------------------------------------------------------------------

export const EXAM_SEAT_TEACHER_TARGET = "SyllabusTab/MyExamDuty";

export interface ExamSeatPlanPublishedEvent {
  planId: IdLike;
  dateKey: string;
  /** Invigilators and support teachers of the plan. */
  teacherUserIds: IdLike[];
  /** Seated students: their login-enabled guardians are told once each. */
  studentIds: IdLike[];
}

/**
 * EF-1 (D-#1690): the seat plan of one exam day is published -> each invigilator / support teacher
 * and one notice per guardian of a seated child (never one per child). Dedupe is per plan +
 * recipient, so a re-publish or a later edit never repeats it. No pop-up.
 */
export async function emitExamSeatPlanPublished(ev: ExamSeatPlanPublishedEvent): Promise<void> {
  return bestEffort("exam seat plan published", async () => {
    const [y, m, d] = ev.dateKey.split("-");
    const when = bnNum(`${d}/${m}/${y}`);
    const planId = ev.planId.toString();
    for (const uid of [...new Set(ev.teacherUserIds.map((u) => u.toString()))]) {
      await emit({
        recipientUserId: uid,
        kind: "EXAM_SEAT_PLAN_PUBLISHED",
        titleBn: "পরীক্ষার কক্ষের তালিকা প্রকাশ হয়েছে",
        bodyBn: `${when} তারিখের পরীক্ষার কক্ষ ও আসন ঠিক হয়েছে — আপনার দায়িত্বের কক্ষ দেখুন।`,
        refs: { screenTarget: EXAM_SEAT_TEACHER_TARGET, date: ev.dateKey },
        dedupeKey: dedupeKeys.examSeatPlan(planId, uid),
      });
    }
    if (ev.studentIds.length === 0) return;
    const links = (await GuardianLink.find({ studentId: { $in: ev.studentIds }, active: { $ne: false } })
      .select("guardianId")
      .lean()) as unknown as Array<{ guardianId: IdLike }>;
    const ids = [...new Set(links.map((l) => l.guardianId.toString()))];
    if (ids.length === 0) return;
    const guardians = (await Guardian.find({ _id: { $in: ids }, loginEnabled: true, active: true })
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;
    await Promise.all(
      guardians.map((g) =>
        emit({
          recipientGuardianId: g._id.toString(),
          kind: "EXAM_SEAT_PLAN_PUBLISHED",
          titleBn: "পরীক্ষার কক্ষ ও আসন জানা গেছে",
          bodyBn: `${when} তারিখে আপনার সন্তানের পরীক্ষার কক্ষ ও আসন দেখুন।`,
          refs: { date: ev.dateKey },
          dedupeKey: dedupeKeys.examSeatPlan(planId, g._id.toString()),
        }),
      ),
    );
  });
}

export interface ExamSeatDayNoticeEvent {
  planId: IdLike;
  dateKey: string;
  /** Exactly one of the two. */
  recipientUserId?: IdLike;
  recipientGuardianId?: IdLike;
  /** The seated child a guardian notice is about; null for a teacher notice. */
  studentId: IdLike | null;
  titleBn: string;
  bodyBn: string;
}

/**
 * The exam-day MORNING notice (owner 29 Nov 2026): that day's room to the invigilator / support
 * teacher and to each seated child's guardian. Reuses EXAM_SEAT_PLAN_PUBLISHED (no vocab change).
 * Dedupe is plan + recipient + student, so a rerun repeats nothing and a two-child guardian gets two.
 * Returns true when a new notice was written.
 */
export async function emitExamSeatDayNotice(ev: ExamSeatDayNoticeEvent): Promise<boolean> {
  let created = false;
  await bestEffort("exam seat day notice", async () => {
    const recipientId = (ev.recipientUserId ?? ev.recipientGuardianId)!.toString();
    const res = await emit({
      ...(ev.recipientUserId ? { recipientUserId: recipientId } : { recipientGuardianId: recipientId }),
      kind: "EXAM_SEAT_PLAN_PUBLISHED",
      titleBn: ev.titleBn,
      bodyBn: ev.bodyBn,
      refs: ev.recipientUserId ? { screenTarget: EXAM_SEAT_TEACHER_TARGET, date: ev.dateKey } : { date: ev.dateKey },
      dedupeKey: dedupeKeys.examSeatDay(ev.planId.toString(), recipientId, ev.studentId ? ev.studentId.toString() : "-"),
    });
    created = res.created;
  });
  return created;
}

export interface ExamSeatPlanCommentEvent {
  planId: IdLike;
  examId: IdLike;
  commentId: IdLike;
  dateKey: string;
  roomNo: number | null;
  text: string;
  authorUserId: IdLike;
}

/** A check comment on a day's seat plan -> the Principal(s), never the author. Tap -> that exam's seat plan screen. */
export async function emitExamSeatPlanComment(ev: ExamSeatPlanCommentEvent): Promise<void> {
  return bestEffort("exam seat plan comment", async () => {
    const [y, m, d] = ev.dateKey.split("-");
    const when = bnNum(`${d}/${m}/${y}`);
    const principals = (await User.find(actingAsFilter(["PRINCIPAL"])).select("_id").lean()) as unknown as Array<{ _id: IdLike }>;
    const body = ev.text.length > 140 ? `${ev.text.slice(0, 140)}…` : ev.text;
    for (const uid of [...new Set(principals.map((p) => p._id.toString()))]) {
      if (uid === ev.authorUserId.toString()) continue;
      await emit({
        recipientUserId: uid,
        kind: "EXAM_SEAT_PLAN_COMMENT",
        titleBn: "আসন পরিকল্পনায় নতুন মন্তব্য",
        bodyBn: `${when} তারিখ${ev.roomNo ? ` · কক্ষ ${bnNum(String(ev.roomNo))}` : ""} — ${body}`,
        refs: { examId: ev.examId.toString(), date: ev.dateKey },
        dedupeKey: dedupeKeys.examSeatPlanComment(ev.commentId.toString(), uid),
      });
    }
  });
}

export interface ExamPaperLoopEvent {
  paperId: IdLike;
  titleBn: string;
  /** Loop round of the paper (EF-4): the dedupe key carries it. */
  round: number;
  /** Who did it — never told about their own action. */
  actorUserId: IdLike;
}

async function emitExamPaperLoop(
  what: "SUBMITTED" | "BACK" | "FINAL",
  kind: "EXAM_PAPER_REVIEW_SUBMITTED" | "EXAM_PAPER_BACK_TO_REVIEWER" | "EXAM_PAPER_FINAL",
  titleBn: string,
  bodyBn: string,
  recipients: string[],
  ev: ExamPaperLoopEvent,
  roundKey: number,
): Promise<void> {
  const paperId = ev.paperId.toString();
  for (const uid of [...new Set(recipients)]) {
    if (uid === ev.actorUserId.toString()) continue;
    await emit({
      recipientUserId: uid,
      kind,
      titleBn,
      bodyBn,
      refs: { examPaperId: paperId },
      dedupeKey: dedupeKeys.examPaperLoop(what, paperId, uid, roundKey),
    });
  }
}

/** EF-4 (D-#1693): the reviewer finished (or re-submitted) -> the Principal(s) holding exam_papers:manage. */
export async function emitExamPaperReviewSubmitted(ev: ExamPaperLoopEvent): Promise<void> {
  return bestEffort("exam paper review submitted", async () => {
    const principals = await holderIdsOf("exam_papers:manage");
    await emitExamPaperLoop(
      "SUBMITTED",
      "EXAM_PAPER_REVIEW_SUBMITTED",
      "প্রশ্নপত্রের রিভিউ জমা হয়েছে",
      `${ev.titleBn} — রিভিউয়ারের প্রস্তাবগুলো দেখে সিদ্ধান্ত দিন, তারপর প্রশ্নগুলো অনুমোদন করুন।`,
      principals,
      ev,
      ev.round,
    );
  });
}

/** EF-4: the Principal returned the paper -> its reviewer (who then approves it final or raises new suggestions). */
export async function emitExamPaperBackToReviewer(ev: ExamPaperLoopEvent & { reviewerUserId: IdLike }): Promise<void> {
  return bestEffort("exam paper back to reviewer", async () => {
    await emitExamPaperLoop(
      "BACK",
      "EXAM_PAPER_BACK_TO_REVIEWER",
      "প্রশ্নপত্র আপনার কাছে ফেরত এসেছে",
      `${ev.titleBn} — প্রধান শিক্ষক সব প্রশ্ন অনুমোদন করেছেন। ঠিক থাকলে চূড়ান্ত অনুমোদন দিন, না হলে নতুন প্রস্তাব দিয়ে আবার জমা দিন।`,
      [ev.reviewerUserId.toString()],
      ev,
      ev.round,
    );
  });
}

/** EF-4: the reviewer approved it final -> the Principal(s) and Office (exam_papers:manage / :view). */
export async function emitExamPaperFinal(ev: ExamPaperLoopEvent): Promise<void> {
  return bestEffort("exam paper final", async () => {
    const recipients = [...(await holderIdsOf("exam_papers:manage")), ...(await holderIdsOf("exam_papers:view"))];
    await emitExamPaperLoop(
      "FINAL",
      "EXAM_PAPER_FINAL",
      "প্রশ্নপত্র চূড়ান্ত হয়েছে",
      `${ev.titleBn} — রিভিউয়ার চূড়ান্ত অনুমোদন দিয়েছেন।`,
      recipients,
      ev,
      ev.round,
    );
  });
}

export const EXAM_DUTY_TARGET = "SyllabusTab/MyExamDuty";

export interface ExamDutyEvent {
  dutyId: IdLike;
  rev: number;
  recipientUserId: IdLike;
  /** ASSIGNED = new duty, CHANGED = room changed, REMOVED = taken off. */
  what: "ASSIGNED" | "CHANGED" | "REMOVED";
  dateKey: string;
  subject: string;
  classLabelBn: string;
  start: string;
  end: string;
  room: string;
}

export async function emitExamDuty(ev: ExamDutyEvent): Promise<void> {
  return bestEffort("exam duty", async () => {
    const [y, m, d] = ev.dateKey.split("-");
    const when = `${bnNum(`${d}/${m}/${y}`)}${ev.start ? `, ${bnNum(ev.start)}–${bnNum(ev.end)}` : ""}`;
    const what = `${ev.classLabelBn}, ${subjectLabel(ev.subject)}${ev.room ? `, কক্ষ ${ev.room}` : ""}`;
    const titleBn =
      ev.what === "ASSIGNED" ? "আপনাকে পরীক্ষার ডিউটি দেওয়া হয়েছে" : ev.what === "CHANGED" ? "পরীক্ষার ডিউটি বদলেছে" : "পরীক্ষার ডিউটি থেকে বাদ দেওয়া হয়েছে";
    await emit({
      recipientUserId: ev.recipientUserId.toString(),
      kind: "SCHOOL_NOTICE",
      titleBn,
      bodyBn: `${when} — ${what}।`,
      refs: { screenTarget: EXAM_DUTY_TARGET, date: ev.dateKey },
      dedupeKey: dedupeKeys.examDuty(ev.dutyId.toString(), ev.rev, ev.recipientUserId.toString(), ev.what),
    });
  });
}
