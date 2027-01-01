/**
 * SchedulerService (N-2, D-#73/#74) — the app's FIRST internal scheduler: a 60s
 * in-process ticker (no cron daemon, no queue, no external infra) that converts
 * the time-driven triggers into Notification rows through the ONE emit() seam.
 *
 * Posture (D-#73):
 *   - School-day aware: `resolveDayType` is the single calendar source. OFF and
 *     HOLIDAY days emit nothing (N2.5); Saturday (QURAN_ONLY, D-#50) scopes the
 *     bell to quran-track periods (the slot validator already keeps Saturday
 *     class-note slots quran-only).
 *   - Idempotent: every emission carries a dedupeKey, so restarts and
 *     overlapping ticks double-send nothing (N2.6). The heavier dispatcher
 *     calls additionally keep an in-memory once-per-day guard (cleared on
 *     restart — harmless, the dispatchers are themselves idempotent).
 *   - Stale-skip: a trigger whose moment passed > 30 min ago is skipped, never
 *     backfilled (a 9 a.m. bell at 2 p.m. is noise); a missed ladder rung is
 *     caught by the next rung.
 *   - Single-instance assumption recorded (current single-node deployment);
 *     multi-instance locking is explicitly out of scope.
 *
 * ONE dispatch truth (D-#96/#99): the attendance tiers CALL the AT-4
 * `dispatchAttendanceReminders` and the library sweep CALLS the LB-5
 * `dispatchLibraryReminders` — this module never re-implements their logic.
 * The external `/triggers/*` endpoints remain as a redundant manual/ops path;
 * both paths land on the same idempotent functions.
 *
 * Trigger schedule (D-#74, AT-4-reconciled):
 *   BELL_REMINDER          ~5 min before each period end, per active grid
 *                          (audience), to the bell-duty admin (D-#54).
 *   attendance tiers       12:10 marker+class-teacher / 12:45 Office /
 *                          14:00 Principal — AT-4's conditional engine (the
 *                          PRD's interim-unconditional 12:00 sweep was
 *                          superseded when AT-4 landed the real check).
 *   CLASS_NOTE_PROMPT      12:00 / 13:00 / 14:00, one combined row per teacher
 *                          listing the still-unwritten notes (N2.3).
 *   CLASS_NOTE_ESCALATION  15:00 → every OFFICE user, 16:00 → every PRINCIPAL
 *                          user, combined teacher+group+period list (N2.4).
 *   library sweep          hourly 09:00–16:00 (idempotent rungs — LIBDS/LIBOD
 *                          dedupe in the dispatcher), school-day aware inside.
 *
 * Identity-plane only (ADR-005); no corpus path (N5.1).
 */
import type { AttendanceReminderTier } from "@scd/shared";
import { WORK_CLAIM_DIGEST_MIN } from "@scd/shared";
import { ROUTINE_SUBJECT_LABELS_BN } from "@scd/shared";
import { resolveDayType } from "../../routine/calendar";
import { isPausedNow } from "../../academic-pause/services/AcademicPauseService";
import { hhmmToMinutes } from "../../routine/schedule";
import { bellSchedule, unwrittenClassNoteSlots } from "../../routine/services/RoutineTriggerService";
import { PeriodGrid } from "../../routine/models/PeriodGrid";
import { SubjectGroup } from "../../routine/models/SubjectGroup";
import type { IRoutineSlot } from "../../routine/models/RoutineSlot";
import { Section } from "../../foundation/models/Section";
import { User } from "../../foundation/models/User";
import { emitExamSeatDayNotices } from "../../exams/services/ExamSeatPlanService";
import { syncExamAttendance } from "../../exams/services/ExamAttendanceService";
import { resumeResultNotices } from "../../exams/services/ExamPublishService";
import { dateKeyOf } from "../../attendance/dates";
import {
  dispatchAttendanceReminders,
  openGroupReminderTimes,
} from "../../attendance/services/AttendanceReminderService";
import { openGroupsOn } from "../../routine/services/ClassOpeningService";
import { dispatchLibraryReminders } from "../../library/services/LibraryReminderService";
import { runDueOffboardingRevocations } from "../../hr/services/OffboardingService";
import { sweepYear as sweepHomeworkIntegrity } from "../../homework-integrity/services/IntegrityService";
import { runObservationEscalation } from "../../classroom-observation/services/ObservationEscalationService";
import { pendingHomeworkSections } from "../../trackers/services/HomeworkReconciliationService";
import {
  pendingAssignmentWeeks,
  weekReminderBodyBn,
  AS_WEEK_REMINDER_MINUTES,
} from "../../trackers/services/AssignmentWeekReminderService";
import { sweepHomeworkDue } from "../../trackers/services/HomeworkDueSweepService";
import { overdueCounts, recordLateClassTestMarks } from "../../trackers/services/ClassTestSummaryService";
import {
  runWorkClaimDigest,
  expireStaleWorkClaims,
} from "../../trackers/services/WorkClaimSweepService";
import { reassignAllOpenClaims } from "../../trackers/services/ClaimReassignService";
import {
  sweepHomeworkAutoChase,
  HW_AUTO_CHASE_MINUTES,
} from "../../trackers/services/HomeworkChaseSweepService";
import {
  isHomeworkWeeklyDigestDay,
  dispatchHomeworkWeeklyDigest,
} from "../../trackers/services/HomeworkWeeklyDigestService";
import {
  sweepHomeworkAutoIssue,
  HW_AUTO_ISSUE_START_HOUR,
  HW_AUTO_ISSUE_END_HOUR,
} from "../../trackers/services/HomeworkAutoIssueService";
import { sweepAssignmentAutoIssue } from "../../trackers/services/AssignmentAutoIssueService";
import { asDraftReady, deliverTailoredItems, runAsDraft } from "../../mastery/services/AssignmentSuggestionService";
import { guardianSummaryReady, runGuardianWeeklySummary } from "../../mastery/services/GuardianWeeklySummaryService";
import { LPBEHIND_MINUTES, runLessonBehind } from "../../lesson-progress/services/SyllabusTargetService";
import { MARK_ESCALATION_MINUTES, runMarkEscalation } from "../../trackers/services/MarkReminderService";
import { captureNetSnapshot, captureDailyHealth } from "../../platform/services/SystemHealthService";
import { captureReviewSnapshots } from "../../review-program/services/ReviewProgressService";
import { startVoiceTranscriptSweep } from "../../content/services/ReviewVoiceTranscriptService";
import { startTelegramNoticeSweep } from "../../telegram/services/TelegramNoticeSweep";
import { dispatchReviewBacklog, REVIEW_BACKLOG_MINUTES } from "../../review-program/services/ReviewBacklogService";
import { dailyStatsRecipients, statsBodyBn, REVIEW_STATS_MINUTES } from "../../review-program/services/ReviewStatsService";
import { qualityAlertForToday, reviewQualityDedupeKey } from "../../review-program/services/ReviewQualityService";
import { materializeTaskTemplates } from "../../workboard/services/TaskTemplateService";
import {
  emitPendingDigest as emitImprovementPendingDigest,
  emitGuardianMissed as emitImprovementGuardianMissed,
  IMPROVEMENT_DIGEST_MINUTES,
} from "../../improvement/services/ImprovementSweepService";
import {
  emitMorningReminders as emitMeetingCommentReminders,
  MEETING_REMINDER_MINUTES,
} from "../../comments/services/MeetingChainService";
import { dispatchLessonMissed, LESSON_MISSED_MINUTES } from "../../lesson-progress/services/GuardianLessonService";
import {
  dispatchTaskDigest,
  dispatchTaskGivenSummary,
  dispatchTaskOverdue,
  TASK_DIGEST_MINUTES,
  TASK_GIVEN_AM_MINUTES,
  TASK_GIVEN_PM_MINUTES,
  TASK_OVERDUE_MINUTES,
} from "../../workboard/services/TaskSweepService";
// (No backup import: the school's own nightly cron owns backups — ADR-011. The health
// panel WATCHES that folder rather than running a second job; see BackupService.)
import { markTick, resetTickerHeartbeat } from "./tickerHeartbeat";
export { getTickerHealth } from "./tickerHeartbeat";
import { emit } from "./NotificationService";
import { renderTemplate } from "../../templates/services/MessageTemplateService";
import { actingAsFilter } from "../../foundation/services/RoleScope";
import { holderIdsOf } from "../../access-control/services/holders";
import { settleOverdueMistakes } from "../../staff-mistakes/services/StaffMistakeService";
import { dispatchStaffMistakeDaily, STAFF_MISTAKE_DAILY_MINUTES } from "../../staff-mistakes/services/StaffMistakeDailyService";
import { runSupportProfileSweeps } from "../../support-profile/services/supportSweeps";
import { getSettings as getDailyReportSettings, runDailyReport } from "../../daily-report/services/DailyReportService";
import { sweepExpiredShares } from "../../daily-report/services/DailyReportShareService";

/** D-#1052: the daily report fires at settings.sendMinutes (18:00) and may still be made up to
 *  4 hours late after a restart — makeDailyReport is idempotent on the day. */
export const DAILY_REPORT_STALE_MINUTES = 240;

type IdLike = { toString(): string };

// ---------------------------------------------------------------------------
// Timing rules (D-#73/#74) — pure, unit-tested directly
// ---------------------------------------------------------------------------

/** Stale policy (D-#73): a trigger > 30 min past its moment is never fired. */
export const STALE_MINUTES = 30;
/** Bell reminder leads the period end by ~5 min (D-#74). */
export const BELL_LEAD_MINUTES = 5;
/** Class-note ladder rungs to the teacher (D-#74). */
export const CLASS_NOTE_RUNG_HOURS = [12, 13, 14] as const;
/** Escalation rungs: still-missing notes go up the chain (D-#74). */
export const ESCALATION_RUNGS = [
  { hour: 15, role: "OFFICE" },
  { hour: 16, role: "PRINCIPAL" },
] as const;
/** AT-4 tier moments (minutes from midnight): 12:10 / 12:45 / 14:00. */
export const ATTENDANCE_TIER_MINUTES: Record<AttendanceReminderTier, number> = {
  T1210: 12 * 60 + 10,
  T1245: 12 * 60 + 45,
  T1400: 14 * 60,
};
/** Library sweep fire-points — hourly through the school day (idempotent). */
export const LIBRARY_SWEEP_HOURS = [9, 10, 11, 12, 13, 14, 15, 16] as const;
/** Homework pending-confirm reminder rungs (minutes) to the confirmer: 13:00/13:30/14:00. */
export const HW_CONFIRM_REMINDER_MINUTES = [13 * 60, 13 * 60 + 30, 14 * 60] as const;
/** Homework pending-confirm escalation rungs: 14:00 → Office, 16:00 → Principal. */
export const HW_CONFIRM_ESCALATION_RUNGS = [
  { min: 14 * 60, role: "OFFICE" },
  { min: 16 * 60, role: "PRINCIPAL" },
] as const;

/** Class-test overdue digest (D-#603) — 08:00 to OFFICE + PRINCIPAL, FULL school
 *  days only. FULL and not merely "not OFF/HOLIDAY": the deadline that makes a
 *  report late counts FULL days only, so firing on a QURAN_ONLY Saturday would
 *  report a number that did not move since Thursday. */
export const CT_OVERDUE_DIGEST_MINUTES = 8 * 60;
/** Who gets it: every holder of the chase action (PM §5.5). Teachers are deliberately
 *  absent by default — the owner scoped this to the two roles who can act on BOTH halves
 *  of the split (chase, and approve), which is who holds `class_test:remind` by default. */
export const CT_OVERDUE_DIGEST_PERMISSION = "class_test:remind" as const;

/** Weekly guardian homework digest (D-#452) — 17:00 on the LAST OPEN day of the
 *  Sun–Thu school week (normally Thursday). */
export const HW_WEEKLY_DIGEST_MINUTES = 17 * 60;
/** Wide stale window (17:00–21:00) for the digest ONLY: a weekly cadence has no
 *  next rung to catch a missed fire, and the emit dedupe is WEEK-scoped, so a
 *  late fire after a restart is harmless and exact-once per guardian per week. */
export const HW_WEEKLY_DIGEST_STALE_MINUTES = 240;

/** Latest currently-open rung from a list of due-minutes (rungs <30 min apart can
 *  overlap the stale window; pick the most recent so its own dedupeKey fires). */
function latestOpenMinute(nowMin: number, dueMins: readonly number[]): number | undefined {
  const open = dueMins.filter((m) => windowOpen(nowMin, m));
  return open.length ? open[open.length - 1] : undefined;
}

/** Minutes from local midnight. */
export function minutesOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

/** RS-3: the review snapshot is taken from 21:00, after the end of the school and review day. */
export const REVIEW_SNAPSHOT_MINUTES = 21 * 60;

/** Is a fixed-time trigger due now? Due ⇒ fire; > STALE_MINUTES past ⇒ skip. */
export function windowOpen(nowMin: number, dueMin: number, staleMin = STALE_MINUTES): boolean {
  return nowMin >= dueMin && nowMin - dueMin <= staleMin;
}

/** Scheduler dedupe-key registry (prefix discipline — see emitters.ts). */
export const schedulerDedupeKeys = {
  bell: (dateKey: string, audienceKey: string, periodNumber: number, adminId: string) =>
    `BELL:${dateKey}:${audienceKey}:${periodNumber}:${adminId}`,
  classNotePrompt: (dateKey: string, hour: number, teacherId: string) =>
    `CNP:${dateKey}:${hour}:${teacherId}`,
  classNoteEscalation: (dateKey: string, hour: number, recipientId: string) =>
    `CNE:${dateKey}:${hour}:${recipientId}`,
  homeworkPendingReminder: (dateKey: string, rungMin: number, sectionId: string, recipientId: string) =>
    `HWPR:${dateKey}:${rungMin}:${sectionId}:${recipientId}`,
  homeworkPendingEscalation: (dateKey: string, rungMin: number, sectionId: string, recipientId: string) =>
    `HWPE:${dateKey}:${rungMin}:${sectionId}:${recipientId}`,
  /** D-#603. The RECIPIENT is part of the key on purpose: a date-only key would let
   *  the first office user's copy swallow the Principal's, so only one of them would
   *  ever be told. Same trap as the entity-only keys elsewhere. */
  classTestOverdueDigest: (dateKey: string, recipientId: string) => `CTOD:${dateKey}:${recipientId}`,
  /** D-#1679. Day + recipient + (section, week) in the key: one reminder per person per day, and a
   *  second recipient (Office fallback) is never swallowed by the first. */
  asWeekPendingReminder: (dateKey: string, sectionId: string, weekNumber: number, recipientId: string) =>
    `ASWPR:${dateKey}:${sectionId}:${weekNumber}:${recipientId}`,
  /** Owner 22 Nov 2026. Day + recipient: one notice per reviewer per day, and a second reviewer is never swallowed. */
  reviewDailyStats: (dateKey: string, recipientId: string) => `RVDS:${dateKey}:${recipientId}`,
  // ATT:{date}:{tier}:{section}:{recipient} lives in AttendanceReminderService;
  // LIBDS/LIBOD live in LibraryReminderService — one registry per emitting module.
} as const;

// ---------------------------------------------------------------------------
// In-memory once-per-day guard (dispatcher calls only — they scan collections)
// ---------------------------------------------------------------------------

const fired = new Set<string>();
let firedDateKey = "";

/** Run `fn` once per (today, key) per process. A throw leaves the key unmarked,
 *  so the next tick retries. Restart re-runs — safe, everything is idempotent. */
async function runOnce(dateKey: string, key: string, fn: () => Promise<void>): Promise<boolean> {
  if (dateKey !== firedDateKey) {
    fired.clear();
    firedDateKey = dateKey;
  }
  if (fired.has(key)) return false;
  await fn();
  fired.add(key);
  return true;
}

/** Test hook: forget what already fired (a fresh "process"). */
export function resetSchedulerMemory(): void {
  fired.clear();
  firedDateKey = "";
  resetTickerHeartbeat();
}

// The MON-4 heartbeat itself now lives in `tickerHeartbeat.ts` — the health panel reports
// it, and this module imports that panel's service for the daily snapshots, so keeping the
// state here would close a require cycle (SH-5, D-#416). Re-exported below so existing
// importers keep one import site.

// ---------------------------------------------------------------------------
// The tick
// ---------------------------------------------------------------------------

export interface TickSummary {
  dateKey: string;
  dayType: string;
  bellEmitted: number;
  classNotePromptsEmitted: number;
  escalationsEmitted: number;
  attendanceTiersRun: AttendanceReminderTier[];
  librarySweepRan: boolean;
  observationEscalationRan: boolean;
  /** SH-2: whether today's VM network counters were captured this pass. */
  netSnapshotRan: boolean;
  /** SH-4: whether the daily health gauges were captured this pass. */
  healthSnapshotRan: boolean;
  /** RS-3: whether the review-program daily snapshot ran this pass (once a day after 21:00). */
  reviewSnapshotRan: boolean;
  hwPendingEmitted: number;
  /** Owner 22 Nov 2026: 20:30 daily review-statistics notices emitted this pass. */
  reviewStatsEmitted: number;
  reviewQualityEmitted: number;
  /** D-#1679: assignment-week "confirm it" reminders emitted this pass. */
  asWeekPendingEmitted: number;
  hwDueFlipped: number;
  hwAutoIssued: number;
  /** Assignment (section × week)s confirmed+issued by the D-#839 sweep this pass. */
  asAutoIssued: number;
  /** AL-7 (ASDRAFT): weekly-assignment drafts the suggestion engine built this pass (release switch on only). */
  asDraftCreated: number;
  /** AL-10 (GWSUM): the separate weekly message per child — guardian notifications emitted this pass (switch on only). */
  gwSummaryEmitted: number;
  /** AL-11 (LPBEHIND): "behind the term target" notices written to the Principal this pass (runs regardless of the switch). */
  lessonBehindEmitted: number;
  /** End-of-due-day system chases (owner ruling 2026-08-04). */
  hwAutoChased: number;
  /** Weekly guardian homework-digest notifications emitted (D-#452). */
  hwWeeklyDigestEmitted: number;
  /** 08:00 class-test overdue digests emitted to Office/Principal (D-#603). */
  ctOverdueDigestEmitted: number;
  /** Work board (WB-1/WB-2, D-#701): recurring tasks materialised, 07:30 digests, 16:00 overdue notices. */
  taskTemplatesCreated: number;
  taskDigestsEmitted: number;
  taskOverdueEmitted: number;
  /** D-#966: 08:00 / 17:00 "tasks you gave" summaries emitted. */
  taskGivenSummaryEmitted: number;
  /** D-#1020: 18:00 end-of-day staff mistake reports sent. */
  staffMistakeDailySent: number;
  /** Owner 29 Nov 2026: exam-day morning seat notices written this pass (from 06:30, once a day). */
  examSeatDayEmitted: number;
  /** D-#1709: exam-day attendance rows written/updated by the evening sync (after 18:00, once a day). */
  examAttendanceSynced: number;
  /** Support profile (D-#1564, D-#1558): hourly safeguarding re-notices + the daily sweeps. */
  supportProfileSweeps: number;
  /** 11:00 improvement sweep (SP-4, D-#738): Office/Principal digests + class-teacher guardian alerts. */
  improvementPendingEmitted: number;
  improvementMissedEmitted: number;
  /** 08:00 parents'-meeting comment reminders (MC-2, D-#756). */
  meetingNoteRemindersEmitted: number;
  meetingSummaryRemindersEmitted: number;
  /** 09:30 unmarked-assignment pushes to Office/Principal (D-#890). */
  markEscalationEmitted: number;
  /** D-#1052: 18:00 daily-report notifications emitted (0 when the day's report already existed). */
  dailyReportEmitted: number;
  /** D-#1054: report shares removed because their end day passed. */
  dailyReportSharesExpired: number;
  /** 13:00 missed-lesson notices to guardians (LP-4 D-#828; moved from 18:00 by GH-4, D-#1528). */
  lessonMissedEmitted: number;
  /** H-2: 08:00 daily "আজ পর্যালোচনা বাকি" reminders to reviewers + the supervisors' overdue line. */
  reviewBacklogEmitted: number;
  reviewOverdueEmitted: number;
}

const subjectBn = (subject: string): string =>
  (ROUTINE_SUBJECT_LABELS_BN as Record<string, string>)[subject] ?? subject;

/** Each trigger family is best-effort: one failing family never kills the tick
 *  (the emitters.ts posture); the failure is logged and the next tick retries. */
async function family(label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (err) {
    console.error(`[scheduler] ${label} failed (next tick retries):`, err);
  }
}

/**
 * Review backlog reminder (H-2, `review_backlog_daily`) — 08:00 Dhaka, every day. On a FULL school
 * day (never Fri/Sat — a QURAN_ONLY Saturday carries no review day) it is the full reminder: every
 * reviewer with something left + the supervisors' overdue line. On any other day, OFF/HOLIDAY
 * included (owner 17 Dec 2026), it is pace-only: just reviewers whose lesson-plan target is still
 * ahead, so the countdown keeps coming daily. runOnce guards the per-person hub queries, the emit
 * dedupe keys (`review-backlog:<user>:<date>`) guard the rows across restarts.
 */
async function reviewBacklogFamily(now: Date, dateKey: string, dayType: string, summary: TickSummary): Promise<void> {
  const schoolDay = dayType === "FULL" && now.getDay() !== 5 && now.getDay() !== 6;
  await family("review backlog daily", async () => {
    if (!windowOpen(minutesOfDay(now), REVIEW_BACKLOG_MINUTES)) return;
    await runOnce(dateKey, "REVBACKLOG", async () => {
      const res = await dispatchReviewBacklog(dateKey, schoolDay ? {} : { paceOnly: true });
      summary.reviewBacklogEmitted = res.reviewersNotified;
      summary.reviewOverdueEmitted = res.supervisorsNotified;
    });
  });
}


/** One scheduler pass. Pure-in-time: `now` is injectable for tests; production
 *  ticks call it with the wall clock. Safe to run any number of times. */
export async function runSchedulerTick(now = new Date()): Promise<TickSummary> {
  markTick(now); // MON-4 heartbeat — set first, before any early return
  const dateKey = dateKeyOf(now);
  const summary: TickSummary = {
    dateKey,
    dayType: "",
    bellEmitted: 0,
    classNotePromptsEmitted: 0,
    escalationsEmitted: 0,
    attendanceTiersRun: [],
    librarySweepRan: false,
    observationEscalationRan: false,
    netSnapshotRan: false,
    healthSnapshotRan: false,
    reviewSnapshotRan: false,
    hwPendingEmitted: 0,
    reviewStatsEmitted: 0,
    reviewQualityEmitted: 0,
    asWeekPendingEmitted: 0,
    hwDueFlipped: 0,
    hwAutoIssued: 0,
    asAutoIssued: 0,
    asDraftCreated: 0,
    gwSummaryEmitted: 0,
    lessonBehindEmitted: 0,
    hwAutoChased: 0,
    hwWeeklyDigestEmitted: 0,
    ctOverdueDigestEmitted: 0,
    taskTemplatesCreated: 0,
    taskDigestsEmitted: 0,
    taskOverdueEmitted: 0,
    taskGivenSummaryEmitted: 0,
    staffMistakeDailySent: 0,
    examSeatDayEmitted: 0,
    examAttendanceSynced: 0,
    supportProfileSweeps: 0,
    improvementPendingEmitted: 0,
    improvementMissedEmitted: 0,
    meetingNoteRemindersEmitted: 0,
    meetingSummaryRemindersEmitted: 0,
    markEscalationEmitted: 0,
    dailyReportEmitted: 0,
    dailyReportSharesExpired: 0,
    lessonMissedEmitted: 0,
    reviewBacklogEmitted: 0,
    reviewOverdueEmitted: 0,
  };

  // --- Classroom-observation response escalation (CO-3) — the teacher-response ladder
  // on RELEASED-but-unanswered observations. CALENDAR-day cadence (no school-calendar
  // lookup), so it runs once per CALENDAR day BEFORE the school-day gate (like
  // offboarding); the engine is lazy + idempotent (per (observation, stage) ledger).
  await family("observation escalation", async () => {
    summary.observationEscalationRan = await runOnce(dateKey, "OBSESC", async () => {
      await runObservationEscalation(now);
    });
  });

  // --- Homework-honesty sweep (GH-3, D-#1522): once per calendar day, the first tick after midnight.
  // Idempotent; Office-only cases, NO message to anyone. Best-effort like every family.
  await family("homework integrity sweep", async () => {
    await runOnce(dateKey, "HWINT", async () => {
      await sweepHomeworkIntegrity();
    });
  });

  // --- Staff mistake record (D-#940): explanations past their deadline become counted
  // mistakes and the person is checked against the warning ladder. Every tick, every
  // calendar day (a deadline can pass over a weekend); one cheap query when nothing is due.
  await family("staff mistake settle", async () => {
    await settleOverdueMistakes(now);
  });
  // Support profile (docs/prd-child-support-profile.md §9.7, §2.4): an unseen safeguarding referral
  // is re-noticed hourly in school hours (throttled inside); the daily sweeps run once a day. Any day.
  await family("support profile", async () => {
    summary.supportProfileSweeps += await runSupportProfileSweeps(now, (key, fn) => runOnce(dateKey, key, fn));
  });
  // D-#1020: the end-of-day report — who made which mistake today — once, at 18:00, any day.
  // minutesOfDay(now), not `nowMin`: this runs before the school-day gate where `nowMin` is
  // declared, and reading it here threw (TDZ) on every tick — family() swallowed it.
  await family("staff mistake daily", async () => {
    if (!windowOpen(minutesOfDay(now), STAFF_MISTAKE_DAILY_MINUTES)) return;
    await runOnce(dateKey, "SMDAILY", async () => {
      summary.staffMistakeDailySent = await dispatchStaffMistakeDaily(now);
    });
  });

  // Exam results: finish a result message that was cut off in the middle (the server stopped while it was
  // going out). Every tick, any calendar day; one cheap query when nothing is waiting.
  await family("exam result notice", async () => {
    await resumeResultNotices(now);
  });

  // Owner 29 Nov 2026: exam-day MORNING seat notice — the invigilator / support teacher get the day's
  // room, each seated child's guardian gets the child's room. Any calendar day (an exam day may not be an
  // ordinary school day), hence before the gate. From 06:30 Dhaka, once a day: a tick before 06:30
  // returns without marking, so it never consumes the day. Per-recipient dedupe makes a restart safe.
  await family("exam seat day notice", async () => {
    if (minutesOfDay(now) < 6 * 60 + 30) return;
    await runOnce(dateKey, "EXSEATDAY", async () => {
      summary.examSeatDayEmitted = await emitExamSeatDayNotices(now);
    });
  });

  // D-#1709: exam-day attendance comes from the exam (invigilator absentees + viva absent taps). The
  // returns and taps sync it as they happen; this pass is the safety net, once a day after 18:00 Dhaka
  // (a tick before 18:00 returns without marking). Calendar cadence: an exam day may be a non-school day.
  await family("exam attendance sync", async () => {
    if (minutesOfDay(now) < 18 * 60) return;
    await runOnce(dateKey, "EXAMATT", async () => {
      const r = await syncExamAttendance(dateKey);
      summary.examAttendanceSynced = r.created + r.updated;
    });
  });

  // --- VM network snapshot (SH-2, D-#414) — one row a day holding the cumulative
  // /proc/net/dev counters, so month-to-date egress can be derived as deltas. Must run
  // on EVERY calendar day (traffic does not stop on a holiday), hence its place above
  // the school-day gate; idempotent on the date key, and a no-op off Linux.
  await family("net snapshot", async () => {
    summary.netSnapshotRan = await runOnce(dateKey, "NETSNAP", async () => {
      await captureNetSnapshot(now);
    });
  });

  // --- Daily health gauges (SH-4, D-#416) — storage/disk/Drive/RSS, so the panel can
  // show a trend and a projection rather than one number with no direction. Calendar
  // cadence for the same reason as the counters: storage grows on holidays too.
  await family("health snapshot", async () => {
    summary.healthSnapshotRan = await runOnce(dateKey, "HEALTHSNAP", async () => {
      await captureDailyHealth(now);
    });
  });

  // --- Review-program daily snapshot (RS-3) - per reviewer done/remaining for the supervision
  // chart. Calendar cadence (a reviewer can finish work on a Friday), once a day after 21:00
  // Dhaka, before the school-day gate; idempotent upsert on (program, batch, reviewer, day).
  await family("review snapshot", async () => {
    if (minutesOfDay(now) < REVIEW_SNAPSHOT_MINUTES) return;
    summary.reviewSnapshotRan = await runOnce(dateKey, "REVIEWSNAP", async () => {
      await captureReviewSnapshots(now);
    });
  });

  // --- Offboarding access revocation (HR-5/H6.3, D-#117) — the SYSTEM disables the
  // login + revokes all scope grants on the last working day. Reuses THIS ticker (no
  // new scheduler); runs once per CALENDAR day BEFORE the school-day gate (an exit's
  // last working day can fall on any day), lazy + idempotent inside the service.
  await family("offboarding access", async () => {
    await runOnce(dateKey, "OFFBOARD", async () => {
      await runDueOffboardingRevocations(now);
    });
  });

  // --- Daily-report shares past their end day (D-#1054) — calendar cadence (an end day can
  // fall on a holiday), before the school-day gate; takes back exactly the share's own grants.
  await family("daily report share expiry", async () => {
    await runOnce(dateKey, "DRSHARE", async () => {
      summary.dailyReportSharesExpired = await sweepExpiredShares(dateKey);
    });
  });

  const dayType = await resolveDayType(now);
  summary.dayType = dayType;
  if (dayType === "OFF" || dayType === "HOLIDAY") {
    startVoiceTranscriptSweep(); // transcripts keep retrying on non-school days (not awaited)
    startTelegramNoticeSweep(); // "your ticket is fixed" notices (TB-1; throttled, not awaited)
    // The lesson-plan countdown still goes on OFF/HOLIDAY days (owner 17 Dec 2026), pace-only.
    await reviewBacklogFamily(now, dateKey, dayType, summary);
    // A class opening on a holiday: the teacher of a still-unmarked open group is reminded,
    // timed from the opening's start. Nothing else is added to the holiday.
    if (dayType === "HOLIDAY") {
      await family("attendance reminder (class opening)", async () => {
        const open = await openGroupsOn(dateKey);
        if (open.length === 0) return;
        const due = openGroupReminderTimes(open);
        for (const dueMin of new Set(due.map((g) => g.dueMin))) {
          if (!windowOpen(minutesOfDay(now), dueMin)) continue;
          const ran = await runOnce(dateKey, `ATT-OPEN:${dueMin}`, async () => {
            await dispatchAttendanceReminders("T1210", dateKey, now);
          });
          if (ran) summary.attendanceTiersRun.push("T1210");
        }
      });
    }
    return summary; // N2.5 — silent otherwise
  }
  const nowMin = minutesOfDay(now);

  // --- Daily school report (D-#1050/#1052) — saved once at the send time on a school day,
  // then the Principal + shared people are notified. No report on OFF/HOLIDAY (gate above).
  await family("daily report", async () => {
    if (nowMin < 14 * 60) return; // never before the earliest allowed send time — no settings read all morning
    const settings = await getDailyReportSettings();
    if (!windowOpen(nowMin, settings.sendMinutes, DAILY_REPORT_STALE_MINUTES)) return;
    await runOnce(dateKey, "DAILYREPORT", async () => {
      summary.dailyReportEmitted = await runDailyReport(now);
    });
  });

  // --- Homework auto-DUE — every GIVEN record whose due morning has arrived flips
  // to DUE, once per school day (the manual "Mark due" stays valid; the sweep's
  // state filter makes the overlap harmless). Runs behind the school-day gate so
  // OFF/HOLIDAY days flip nothing; a holiday-straddled due date is caught by the
  // first school-day sweep after it.
  await family("homework auto-due", async () => {
    await runOnce(dateKey, "HWDUE", async () => {
      summary.hwDueFlipped = await sweepHomeworkDue(now);
      if (summary.hwDueFlipped > 0) {
        console.log(`[scheduler] homework auto-due: ${summary.hwDueFlipped} record(s) → DUE`);
      }
    });
  });

  // --- Homework auto-ISSUE (D-#314) — every tick inside the 12:00–17:00 window,
  // NOT runOnce: a class becomes ready whenever its last declaration/nil or its
  // attendance lands, so the sweep keeps retrying. Each pass is idempotent (a
  // reconciled day is filtered out; a raced confirm throws and defers) and each
  // success notifies the confirmer once (dedupeKey per class+day).
  await family("homework auto-issue", async () => {
    const hour = now.getHours();
    if (hour < HW_AUTO_ISSUE_START_HOUR || hour >= HW_AUTO_ISSUE_END_HOUR) return;
    const res = await sweepHomeworkAutoIssue(now);
    summary.hwAutoIssued = res.issued;
    if (res.issued > 0) {
      console.log(`[scheduler] homework auto-issue: ${res.issued} class-day(s) confirmed+issued`);
    }
  });

  // --- Assignment auto-ISSUE (D-#839) — every school-day tick, no hour window: the
  // roster is captured at delivery (no attendance to wait for), and a Thursday-evening
  // last delivery must still issue before Sunday's due-day pass. NOT runOnce — a week
  // becomes ready whenever its last delivery/nil lands. Idempotent: confirm claims
  // each draft atomically; an uncovered or over-cap week simply waits.
  await family("assignment auto-issue", async () => {
    // AL-7: a SENT tailored assignment's tracker item is delivered by the system first (switch on, delivery day reached), so
    // the sweep below sees every rotation cell delivered and issues the week. A failure here never blocks the sweep.
    try {
      await deliverTailoredItems(now);
    } catch (err) {
      console.error("[scheduler] tailored assignment delivery failed (next tick retries):", err);
    }
    const res = await sweepAssignmentAutoIssue(now);
    summary.asAutoIssued = res.issued;
    if (res.issued > 0) {
      console.log(`[scheduler] assignment auto-issue: ${res.issued} section-week(s) confirmed+issued`);
    }
  });

  // --- ASDRAFT (AL-7, prd-academic-loop-2027 §4.1) — `asDraftLeadDays` school days before the resolved delivery day, from
  // `asDraftHour`: one DRAFT weekly assignment per rotation subject (Class 1–5, mastery on), a notice to each subject teacher,
  // the swap card to the class teacher + Office. Skips a SUSPENDED week and an ASSIGNMENT_GENERATION pause. The cheap gate
  // (switch on, hour reached) runs every tick; the pass itself once per process per day and is idempotent (a second run
  // finds the drafts and creates nothing). With the switch OFF nothing runs.
  await family("assignment draft (ASDRAFT)", async () => {
    if (!(await asDraftReady(now))) return;
    await runOnce(dateKey, "ASDRAFT", async () => {
      const res = await runAsDraft(now);
      summary.asDraftCreated = res.created;
      if (res.created > 0) console.log(`[scheduler] ASDRAFT: ${res.created} weekly assignment draft(s) built`);
    });
  });

  // --- GWSUM (AL-10, prd-academic-loop-2027 §5 D5, R31) — `guardianSummaryDow` from `guardianSummaryHour` (Wed 18:00; a holiday
  // rolls it to the first open day): ONE message PER CHILD per guardian with that week's confirmed marks + level words,
  // weak / improving topics and what to practise; a child with no confirmed marks gets nothing. The D-#452 digest (Thursday
  // 17:00) is a different family, untouched. The cheap gate runs every tick; the pass once per process per day, idempotent by
  // its `GWS:<week>:<student>:<guardian>` dedupe key. With the switch OFF nothing runs.
  await family("guardian weekly summary (GWSUM)", async () => {
    if (!(await guardianSummaryReady(now))) return;
    await runOnce(dateKey, "GWSUM", async () => {
      const res = await runGuardianWeeklySummary(now);
      summary.gwSummaryEmitted = res.notified;
      if (res.notified > 0) console.log(`[scheduler] GWSUM: ${res.students} child(ren), ${res.notified} guardian notification(s)`);
    });
  });

  // --- Mark-submission escalation (D-#890) — 09:30 on an assignment due day: snapshot
  // what is still unmarked and push Office + Principal (`mark_submission:alerts`). runOnce
  // guards the reads; the snapshot's unique dateKey and the per-recipient dedupe key guard
  // the rows. Nothing due or nothing unmarked = nothing sent.
  await family("mark submission escalation", async () => {
    if (!windowOpen(nowMin, MARK_ESCALATION_MINUTES)) return;
    await runOnce(dateKey, "MKSE", async () => {
      summary.markEscalationEmitted = await runMarkEscalation(now);
    });
  });

  // --- Homework auto-CHASE (owner ruling 2026-08-04) — 17:30, once per school
  // day: every record still GIVEN/DUE with chaseCount 0 whose due day arrived
  // (3-day lookback) gets ONE system chase, so "the teacher never ran the pass"
  // no longer means "the guardian never heard". Emits only through
  // transitionRecord → the D-#260 emitter's own per-day dedupe; no entry in
  // schedulerDedupeKeys needed. Behind the OFF/HOLIDAY gate; a missed evening
  // is caught by the next school day's rung via the lookback.
  await family("homework auto-chase", async () => {
    if (!windowOpen(nowMin, HW_AUTO_CHASE_MINUTES)) return;
    await runOnce(dateKey, "HWCHASE", async () => {
      summary.hwAutoChased = await sweepHomeworkAutoChase(now);
      if (summary.hwAutoChased > 0) {
        console.log(`[scheduler] homework auto-chase: ${summary.hwAutoChased} record(s) → CHASE`);
      }
    });
  });

  // --- Weekly guardian homework digest (D-#452) — 17:00 on the LAST OPEN day
  // of the Sun–Thu week: this week's still-unsubmitted homework subject-wise +
  // today's fresh homework as the weekend heads-up, one row per guardian×child.
  // Wide 240-min stale window (no next rung to self-heal a weekly cadence) and
  // a WEEK-scoped emit dedupe, so a restart inside the window re-fires safely.
  await family("homework weekly digest", async () => {
    if (!windowOpen(nowMin, HW_WEEKLY_DIGEST_MINUTES, HW_WEEKLY_DIGEST_STALE_MINUTES)) return;
    if (!(await isHomeworkWeeklyDigestDay(now))) return;
    if (await isPausedNow("HOMEWORK_REQUIRED", now)) return; // D-#1655
    await runOnce(dateKey, "HWWD", async () => {
      const res = await dispatchHomeworkWeeklyDigest(now);
      summary.hwWeeklyDigestEmitted = res.notified;
      if (res.notified > 0) {
        console.log(
          `[scheduler] hw weekly digest: ${res.students} student(s), ${res.notified} guardian notification(s)`,
        );
      }
    });
  });

  // --- Guardian work claims (D-#710; was D-#554's 11:30/13:00 rungs): ONE 10:30
  // digest to every Principal + Office user + the Principal-named extras, carrying
  // the count and a per-teacher breakdown. A claim still open tomorrow appears in
  // tomorrow's digest with one more day on it — that IS the chasing. The three
  // families share the 10:30 window and run IN THIS ORDER on the same tick:
  //
  // 1. WC-7 safety net: re-resolve every open claim, so a change that never went
  //    through `grantTeaching` — a routine edit, a deactivated user, a moved
  //    student — still reaches whoever can act, and the digest counts against them.
  await family("work claim reassign sweep", async () => {
    if (!windowOpen(nowMin, WORK_CLAIM_DIGEST_MIN)) return;
    await runOnce(dateKey, "WCREASSIGN", async () => {
      const res = await reassignAllOpenClaims();
      if (res.moved > 0) {
        console.log(`[scheduler] work claims reassigned: ${res.moved}/${res.examined}`);
      }
    });
  });

  // 2. Queue hygiene: claims nobody answered inside the window leave the queue and
  //    stay in the audit log — BEFORE the digest, so it never counts a claim that
  //    is expiring that same minute.
  await family("work claim expiry", async () => {
    if (!windowOpen(nowMin, WORK_CLAIM_DIGEST_MIN)) return;
    await runOnce(dateKey, "WCEXP", async () => {
      const expired = await expireStaleWorkClaims(now);
      if (expired > 0) console.log(`[scheduler] work claims expired: ${expired}`);
    });
  });

  // 3. The digest itself.
  await family("work claim digest", async () => {
    if (!windowOpen(nowMin, WORK_CLAIM_DIGEST_MIN)) return;
    await runOnce(dateKey, "WCDIGEST", async () => {
      const res = await runWorkClaimDigest(now);
      if (res.openCount > 0) {
        console.log(`[scheduler] work claim digest: ${res.openCount} open, ${res.notified} row(s)`);
      }
    });
  });

  // --- BELL_REMINDER (N2.1) — per active grid, ~5 min before each period end.
  await family("bell", async () => {
    const audienceKeys = (await PeriodGrid.distinct("audienceKey", { active: true })) as string[];
    for (const audienceKey of audienceKeys) {
      const schedule = await bellSchedule(now, audienceKey);
      for (const trigger of schedule) {
        if (!trigger.bellAdminId) continue; // no duty assigned → nobody to remind
        if (dayType === "QURAN_ONLY" && trigger.track !== "quran") continue; // D-#50
        const dueMin = hhmmToMinutes(trigger.endHHMM) - BELL_LEAD_MINUTES;
        if (!windowOpen(nowMin, dueMin)) continue;
        const res = await emit({
          recipientUserId: trigger.bellAdminId,
          kind: "BELL_REMINDER",
          titleBn: await renderTemplate("bell.reminder.title"),
          bodyBn: await renderTemplate("bell.reminder.body", {
            periodNumber: trigger.periodNumber,
            endHHMM: trigger.endHHMM,
          }),
          refs: { date: dateKey, audienceKey, periodNumber: trigger.periodNumber },
          dedupeKey: schedulerDedupeKeys.bell(dateKey, audienceKey, trigger.periodNumber, trigger.bellAdminId),
        });
        if (res.created) summary.bellEmitted += 1;
      }
    }
  });

  // --- CLASS_NOTE_PROMPT ladder (N2.3) — recomputed per rung, so a note
  // published between rungs drops off and an all-published teacher gets nothing.
  await family("class-note ladder", async () => {
    const hour = CLASS_NOTE_RUNG_HOURS.find((h) => windowOpen(nowMin, h * 60));
    if (hour === undefined) return;
    const missing = await unwrittenClassNoteSlots(now);
    const byTeacher = new Map<string, IRoutineSlot[]>();
    for (const slot of missing) {
      const teacherId = slot.teacherId!.toString();
      const list = byTeacher.get(teacherId) ?? [];
      list.push(slot);
      byTeacher.set(teacherId, list);
    }
    for (const [teacherId, slots] of byTeacher) {
      const lines = slots
        .map((s) => `পিরিয়ড ${s.periodNumber} — ${subjectBn(s.subject)}`)
        .join("; ");
      const res = await emit({
        recipientUserId: teacherId,
        kind: "CLASS_NOTE_PROMPT",
        titleBn: await renderTemplate("classNote.prompt.title"),
        bodyBn: await renderTemplate("classNote.prompt.body", { count: slots.length, lines }),
        refs: { date: dateKey, hour },
        dedupeKey: schedulerDedupeKeys.classNotePrompt(dateKey, hour, teacherId),
      });
      if (res.created) summary.classNotePromptsEmitted += 1;
    }
  });

  // --- CLASS_NOTE_ESCALATION (N2.4) — 15:00 Office, 16:00 Principal.
  await family("class-note escalation", async () => {
    const rung = ESCALATION_RUNGS.find((r) => windowOpen(nowMin, r.hour * 60));
    if (!rung) return;
    const missing = await unwrittenClassNoteSlots(now);
    if (missing.length === 0) return; // nothing missing ⇒ no escalation

    // Labels: teacher names + group (section / subject-group) names.
    const teacherIds = [...new Set(missing.map((s) => s.teacherId!.toString()))];
    const teachers = (await User.find({ _id: { $in: teacherIds } })
      .select("name")
      .lean()) as unknown as Array<{ _id: IdLike; name: string }>;
    const teacherName = new Map(teachers.map((t) => [t._id.toString(), t.name]));
    const sectionIds = missing.filter((s) => s.groupType === "section").map((s) => s.groupId);
    const sections = (await Section.find({ _id: { $in: sectionIds } })
      .select("nameBn")
      .lean()) as unknown as Array<{ _id: IdLike; nameBn: string }>;
    const groupIds = missing.filter((s) => s.groupType === "subjectgroup").map((s) => s.groupId);
    const groups = (await SubjectGroup.find({ _id: { $in: groupIds } })
      .select("nameBn")
      .lean()) as unknown as Array<{ _id: IdLike; nameBn: string }>;
    const groupName = new Map(
      [...sections, ...groups].map((g) => [g._id.toString(), g.nameBn]),
    );

    const lines = missing
      .map(
        (s) =>
          `${teacherName.get(s.teacherId!.toString()) ?? "?"} — ${groupName.get(s.groupId.toString()) ?? "?"} — পিরিয়ড ${s.periodNumber} (${subjectBn(s.subject)})`,
      )
      .join("; ");
    const titleBn = await renderTemplate("classNote.escalation.title");
    const bodyBn = await renderTemplate("classNote.escalation.body", { count: missing.length, lines });

    const recipients = (await User.find(actingAsFilter([rung.role]))
      .select("_id")
      .lean()) as unknown as Array<{ _id: IdLike }>;
    for (const recipient of recipients) {
      const res = await emit({
        recipientUserId: recipient._id.toString(),
        kind: "CLASS_NOTE_ESCALATION",
        titleBn,
        bodyBn,
        refs: { date: dateKey, hour: rung.hour },
        dedupeKey: schedulerDedupeKeys.classNoteEscalation(dateKey, rung.hour, recipient._id.toString()),
      });
      if (res.created) summary.escalationsEmitted += 1;
    }
  });

  // --- Homework pending-confirm ladder — a section's homework is declared but not yet
  // confirmed/issued. Reminders nudge everyone who can confirm it — the class teacher,
  // the per-section delegate, AND every school-wide homework supervisor — at 13:00/13:30/
  // 14:00; escalations alert Office at 14:00 and the Principal at 16:00, ONE row per
  // still-pending section. Recomputed per rung (a section confirmed between rungs drops
  // off), idempotent via per-(rung, section, recipient) dedupe keys.
  await family("homework pending confirm", async () => {
    const reminderMin = latestOpenMinute(nowMin, HW_CONFIRM_REMINDER_MINUTES);
    const escRung = HW_CONFIRM_ESCALATION_RUNGS.find((r) => windowOpen(nowMin, r.min));
    if (reminderMin === undefined && !escRung) return;
    // D-#1655: deliberately NOT paused — the source only lists days with a still-declared item, so
    // inside a HOMEWORK_REQUIRED window it nudges only for what a teacher actually declared (and
    // the coverage gate is skipped on that day, so the confirm can succeed).
    const pending = await pendingHomeworkSections(now);
    if (pending.length === 0) return;

    if (reminderMin !== undefined) {
      // School-wide homework supervisors get reminded about every still-pending section too.
      const supervisorIds = ((await User.find({ homeworkSupervisor: true, active: true })
        .select("_id")
        .lean()) as unknown as Array<{ _id: IdLike }>).map((u) => u._id.toString());
      for (const sec of pending) {
        // The class teacher AND the per-section delegate AND every supervisor — deduped.
        const recipients = [
          ...new Set([sec.classTeacherId, sec.homeworkConfirmerId, ...supervisorIds].filter(Boolean) as string[]),
        ];
        for (const recipientId of recipients) {
          const res = await emit({
            recipientUserId: recipientId,
            kind: "HW_PENDING_REMINDER",
            titleBn: "বাড়ির কাজ নিশ্চিত করা বাকি",
            bodyBn: `${sec.nameBn} — আজকের বাড়ির কাজ এখনো নিশ্চিত/ইস্যু করা হয়নি। অনুগ্রহ করে রিকনসাইল করে নিশ্চিত করুন।`,
            refs: { date: dateKey, sectionId: sec.sectionId },
            dedupeKey: schedulerDedupeKeys.homeworkPendingReminder(dateKey, reminderMin, sec.sectionId, recipientId),
          });
          if (res.created) summary.hwPendingEmitted += 1;
        }
      }
    }

    if (escRung) {
      const recipients = (await User.find(actingAsFilter([escRung.role]))
        .select("_id")
        .lean()) as unknown as Array<{ _id: IdLike }>;
      const ctIds = [...new Set(pending.map((s) => s.classTeacherId).filter(Boolean))] as string[];
      const teachers = (await User.find({ _id: { $in: ctIds } })
        .select("name")
        .lean()) as unknown as Array<{ _id: IdLike; name: string }>;
      const teacherName = new Map(teachers.map((t) => [t._id.toString(), t.name]));
      for (const sec of pending) {
        const ctLabel = sec.classTeacherId ? teacherName.get(sec.classTeacherId) ?? "—" : "—";
        for (const r of recipients) {
          const res = await emit({
            recipientUserId: r._id.toString(),
            kind: "HW_PENDING_ESCALATION",
            titleBn: "বাড়ির কাজ নিশ্চিত হয়নি",
            bodyBn: `${sec.nameBn} (ক্লাস টিচার: ${ctLabel}) — আজকের বাড়ির কাজ এখনো নিশ্চিত করা হয়নি।`,
            refs: { date: dateKey, sectionId: sec.sectionId },
            dedupeKey: schedulerDedupeKeys.homeworkPendingEscalation(dateKey, escRung.min, sec.sectionId, r._id.toString()),
          });
          if (res.created) summary.hwPendingEmitted += 1;
        }
      }
    }
  });

  // --- Assignment week pending (D-#1679) — 09:00 once per school day: a section's assignment week
  // still has DRAFT items a day after delivery (auto-issue waits for every subject), so the class
  // teacher (Office when the section has none) is told which subject is missing and to confirm.
  // Skipped inside an ASSIGNMENT_CHASE pause window. Per-day, per-recipient dedupe key.
  await family("assignment week pending", async () => {
    if (!windowOpen(nowMin, AS_WEEK_REMINDER_MINUTES)) return;
    if (await isPausedNow("ASSIGNMENT_CHASE", now)) return;
    await runOnce(dateKey, "ASWPR", async () => {
      const weeks = await pendingAssignmentWeeks(now);
      if (weeks.length === 0) return;
      let officeIds: string[] | null = null;
      for (const w of weeks) {
        let recipients: string[];
        if (w.classTeacherId) recipients = [w.classTeacherId];
        else {
          if (officeIds === null) {
            officeIds = ((await User.find(actingAsFilter(["OFFICE"])).select("_id").lean()) as unknown as Array<{ _id: IdLike }>).map(
              (u) => u._id.toString(),
            );
          }
          recipients = officeIds;
        }
        for (const recipientId of recipients) {
          const res = await emit({
            recipientUserId: recipientId,
            kind: "AS_WEEK_PENDING_REMINDER",
            titleBn: "অ্যাসাইনমেন্ট সপ্তাহ নিশ্চিত করা বাকি",
            bodyBn: weekReminderBodyBn(w),
            refs: {
              academicYearId: w.academicYearId,
              sectionId: w.sectionId,
              classId: w.classId,
              weekNumber: w.weekNumber,
              ...(w.month != null && w.weekOfMonth != null ? { month: w.month, weekOfMonth: w.weekOfMonth } : {}),
            },
            dedupeKey: schedulerDedupeKeys.asWeekPendingReminder(dateKey, w.sectionId, w.weekNumber, recipientId),
          });
          if (res.created) summary.asWeekPendingEmitted += 1;
        }
      }
    });
  });

  // --- Review daily statistics (owner 22 Nov 2026) — 20:30 Dhaka EVERY day (reviewers also work at home
  // on off days), no school-day gate and no pause window (reviews are not paused). Each reviewer is told
  // ONLY their own numbers; who gets one is decided in dailyStatsRecipients. Day + recipient dedupe key.
  await family("review daily stats", async () => {
    if (!windowOpen(nowMin, REVIEW_STATS_MINUTES)) return;
    await runOnce(dateKey, "RVDS", async () => {
      const recipients = await dailyStatsRecipients(now);
      for (const r of recipients) {
        const res = await emit({
          recipientUserId: r.userId,
          kind: "REVIEW_DAILY_STATS",
          titleBn: "আজকের পর্যালোচনার হিসাব",
          bodyBn: statsBodyBn(r.today, r.yesterday),
          refs: { date: dateKey },
          dedupeKey: schedulerDedupeKeys.reviewDailyStats(dateKey, r.userId),
        });
        if (res.created) summary.reviewStatsEmitted += 1;
      }
    });
  });

  // --- Review speed / rubber-stamp alert (owner GO 25 Nov 2026, D-#1684) — same 20:30 window, AFTER the
  // reviewers' own pushes. ONE message to each holder of review_program:supervise, only when someone is
  // AMBER or RED today; nobody flagged = nothing sent. Reviewers never receive it. Recipient + day key.
  await family("review quality alert", async () => {
    if (!windowOpen(nowMin, REVIEW_STATS_MINUTES)) return;
    await runOnce(dateKey, "RVQA", async () => {
      const alert = await qualityAlertForToday(now);
      if (!alert) return;
      for (const recipientId of alert.recipientIds) {
        const res = await emit({
          recipientUserId: recipientId,
          kind: "REVIEW_DAILY_STATS",
          titleBn: alert.titleBn,
          bodyBn: alert.bodyBn,
          refs: { date: dateKey },
          dedupeKey: reviewQualityDedupeKey(recipientId, dateKey),
        });
        if (res.created) summary.reviewQualityEmitted += 1;
      }
    });
  });

  // --- Class-test overdue digest (D-#603) — 08:00, FULL days, Office + Principal.
  //
  // ONE rolled-up row per recipient per day, NOT one per pending exam: a per-item
  // fan-out would drop 20+ rows into the office inbox every morning, and a channel
  // that noisy stops being read. The counts are the message; the per-exam detail is
  // one tap away on the dashboard the row deep-links to.
  if (dayType === "FULL") {
    await family("class-test overdue digest", async () => {
      if (!windowOpen(nowMin, CT_OVERDUE_DIGEST_MINUTES)) return;
      // runOnce, not just the emit dedupe: the 30-minute stale window spans ~30
      // ticks, and `overdueCounts` is a real aggregate over every printed exam.
      // The dedupeKey would suppress the 29 duplicate NOTIFICATIONS but not the 29
      // duplicate QUERIES. runOnce only marks after a clean pass, so a failure
      // still retries on the next tick.
      await runOnce(dateKey, "CTOD", async () => {
        const counts = await overdueCounts({ asOf: now });
        if (counts.overdue === 0) return; // nothing late ⇒ say nothing
        // D-#1003: the digest names nobody; the staff mistake record does, once per test.
        if (counts.awaitingSubmit > 0) await recordLateClassTestMarks(now);

        const titleBn = await renderTemplate("class_test.overdue_digest.title");
        const bodyBn = await renderTemplate("class_test.overdue_digest.body", {
          Count: counts.overdue,
          AwaitingSubmit: counts.awaitingSubmit,
          AwaitingPublish: counts.awaitingPublish,
        });
        const recipientIds = await holderIdsOf(CT_OVERDUE_DIGEST_PERMISSION);
        for (const recipientId of recipientIds) {
          const res = await emit({
            recipientUserId: recipientId,
            kind: "CLASS_TEST_OVERDUE_DIGEST",
            titleBn,
            bodyBn,
            refs: { date: dateKey },
            dedupeKey: schedulerDedupeKeys.classTestOverdueDigest(dateKey, recipientId),
          });
          if (res.created) summary.ctOverdueDigestEmitted += 1;
        }
      });
    });

    // --- Improvement actions (SP-4, D-#738) — 11:00, FULL days. One rolled-up row per
    // Office/Principal when a teacher task of today is still unticked (so they can act
    // the same day), and the class teacher's "guardian missed 3 days" alerts. runOnce
    // guards the reads (the D-#603 lesson); the dedupe keys guard the rows.
    await family("improvement 11:00 sweep", async () => {
      if (!windowOpen(nowMin, IMPROVEMENT_DIGEST_MINUTES)) return;
      await runOnce(dateKey, "IMPR", async () => {
        summary.improvementPendingEmitted = await emitImprovementPendingDigest(now);
        summary.improvementMissedEmitted = await emitImprovementGuardianMissed(now);
      });
    });

    // --- Parents'-meeting comments (MC-2, D-#756) — 08:00, FULL days, from 3 days before
    // each due date until the meeting: one row per subject teacher with notes left and per
    // class teacher with summaries ready. runOnce guards the reads; dedupe keys the rows.
    await family("meeting comment reminders", async () => {
      if (!windowOpen(nowMin, MEETING_REMINDER_MINUTES)) return;
      await runOnce(dateKey, "MCR", async () => {
        const r = await emitMeetingCommentReminders(now);
        summary.meetingNoteRemindersEmitted = r.notes;
        summary.meetingSummaryRemindersEmitted = r.summaries;
      });
    });

    // --- Missed lessons (LP-4 D-#828, GH-4 D-#1528) — 13:00, FULL days: one row per guardian × child naming
    // the lesson-plan sessions taught today while the child was listed absent, so the family can go
    // over them at home. runOnce guards the reads; the dedupe key (child, day, guardian) guards rows.
    await family("lesson missed", async () => {
      if (!windowOpen(nowMin, LESSON_MISSED_MINUTES)) return;
      await runOnce(dateKey, "LPMISS", async () => {
        summary.lessonMissedEmitted = await dispatchLessonMissed(now);
      });
    });

    // --- LPBEHIND (AL-11, prd-academic-loop-2027 §3.3 / journey A5, R14) — weekly, 08:30 on the FIRST open school day of the
    // week (a holiday Sunday rolls it to Monday): the Principal gets one notice per শাখা × subject that is
    // `termBehindAlertWeeks`+ weeks behind its term target. A class × subject with no target is never listed. Runs
    // REGARDLESS of the release switch (§3.6). runOnce guards the reads; the dedupe key (week, শাখা × subject, recipient)
    // guards the rows, so a second run that week sends nothing.
    await family("lesson behind target (LPBEHIND)", async () => {
      if (!windowOpen(nowMin, LPBEHIND_MINUTES)) return;
      for (let back = now.getDay(); back > 0; back--) {
        const earlier = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
        if ((await resolveDayType(earlier)) === "FULL") return; // an earlier open day of this week already carried it
      }
      await runOnce(dateKey, "LPBEHIND", async () => {
        const res = await runLessonBehind(now);
        summary.lessonBehindEmitted = res.notified;
        if (res.notified > 0) console.log(`[scheduler] LPBEHIND: ${res.behind} section x subject behind target, ${res.notified} notice(s)`);
      });
    });
  }

  // --- Work board (WB-1/WB-2, D-#701) — manual tasks only; auto cards keep their
  // source modules' reminders. Behind the school-day gate like the class-note prompts:
  //   templates  once per school day, first tick — "daily cash entry" is born early
  //   07:30      one due digest per person with open work (today + overdue)
  //   16:00      one overdue notice per recipient (assignee AND assigner)
  // runOnce guards the QUERIES (the D-#603 lesson); the dedupe keys guard the rows.
  await family("task templates", async () => {
    await runOnce(dateKey, "TASKTPL", async () => {
      summary.taskTemplatesCreated = await materializeTaskTemplates(now);
      if (summary.taskTemplatesCreated > 0) {
        console.log(`[scheduler] task templates: ${summary.taskTemplatesCreated} task(s) created for ${dateKey}`);
      }
    });
  });
  await family("task due digest", async () => {
    if (!windowOpen(nowMin, TASK_DIGEST_MINUTES)) return;
    await runOnce(dateKey, "TASKDIG", async () => {
      summary.taskDigestsEmitted = await dispatchTaskDigest(now);
    });
  });
  await family("task overdue", async () => {
    if (!windowOpen(nowMin, TASK_OVERDUE_MINUTES)) return;
    await runOnce(dateKey, "TASKOD", async () => {
      summary.taskOverdueEmitted = await dispatchTaskOverdue(now);
    });
  });
  // D-#966: "tasks you gave" to each assigner, 08:00 and 17:00.
  for (const [part, at] of [["AM", TASK_GIVEN_AM_MINUTES], ["PM", TASK_GIVEN_PM_MINUTES]] as const) {
    await family(`task given summary ${part}`, async () => {
      if (!windowOpen(nowMin, at)) return;
      await runOnce(dateKey, `TASKGS:${part}`, async () => {
        summary.taskGivenSummaryEmitted += await dispatchTaskGivenSummary(now, part);
      });
    });
  }

  // --- Review backlog reminder (H-2) — see reviewBacklogFamily: full on a school day, pace-only otherwise.
  await reviewBacklogFamily(now, dateKey, dayType, summary);

  // --- Attendance tiers (D-#96/#99) — CALL the AT-4 engine, one truth.
  // FULL days only (the dispatcher gates again itself — belt and braces).
  if (dayType === "FULL") {
    await family("attendance tiers", async () => {
      for (const [tier, dueMin] of Object.entries(ATTENDANCE_TIER_MINUTES) as Array<
        [AttendanceReminderTier, number]
      >) {
        if (!windowOpen(nowMin, dueMin)) continue;
        const ran = await runOnce(dateKey, `ATT:${tier}`, async () => {
          await dispatchAttendanceReminders(tier, dateKey);
        });
        if (ran) summary.attendanceTiersRun.push(tier);
      }
    });
  }

  // --- Library sweep (D-#96) — CALL the LB-5 dispatcher, one truth. Runs on
  // QURAN_ONLY days too: the overdue rung ladder counts them as school days.
  await family("library sweep", async () => {
    const hour = LIBRARY_SWEEP_HOURS.find((h) => windowOpen(nowMin, h * 60));
    if (hour === undefined) return;
    summary.librarySweepRan = await runOnce(dateKey, `LIB:${hour}`, async () => {
      await dispatchLibraryReminders(now);
    });
  });

  // --- Review voice-note transcripts (VN-T1, D-#1662): retry sweep, LAST in the tick and NOT awaited —
  // Gemini is slow and must never delay the other families. An in-process flag skips a tick while a
  // sweep is still running; the sweep itself takes at most 2 clips per run.
  startVoiceTranscriptSweep();
  // --- Telegram bot (TB-1, D-#1666): tell reporters their closed tickets. Throttled to 15 min, NOT awaited.
  startTelegramNoticeSweep();

  return summary;
}

// ---------------------------------------------------------------------------
// The ticker (D-#73 — single-instance, started from server start() only)
// ---------------------------------------------------------------------------

let tickerHandle: NodeJS.Timeout | null = null;

/** Start the 60s ticker (idempotent — a second call is a no-op; D-#73
 *  single-instance). Runs one immediate pass so a restart mid-window
 *  self-heals without waiting a minute. Never started under jest. */
export function startNotificationTicker(intervalMs = 60_000): void {
  if (tickerHandle) return;
  // The tick reads wall-clock hours/minutes in the SERVER's local timezone
  // (D-#73 single-node posture). The trigger times are Asia/Dhaka — a VM in
  // UTC would fire everything ~6h off, silently. Fail LOUD at startup so a
  // misconfigured host is obvious in the logs rather than discovered live.
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz !== "Asia/Dhaka") {
      console.warn(
        `[scheduler] server timezone is "${tz}", expected "Asia/Dhaka" — ` +
          `trigger times (bell/attendance/class-note) will fire at the wrong ` +
          `wall-clock time. Set TZ=Asia/Dhaka on the host.`,
      );
    }
  } catch {
    /* Intl unavailable — skip the advisory check, never block startup. */
  }
  const safeTick = () =>
    void runSchedulerTick().catch((err) => console.error("[scheduler] tick failed:", err));
  tickerHandle = setInterval(safeTick, intervalMs);
  tickerHandle.unref?.(); // never holds the process open by itself
  safeTick();
}

export function stopNotificationTicker(): void {
  if (tickerHandle) clearInterval(tickerHandle);
  tickerHandle = null;
}
