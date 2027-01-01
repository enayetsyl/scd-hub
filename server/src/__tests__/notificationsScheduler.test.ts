/**
 * N-2 — the D-#73/#74 in-process trigger scheduler (prd-notifications §8 N2.*).
 *
 * N2.1 — bell ~5 min before each period end → bell-duty admin, once per period
 *        (dedupeKey); no duty assigned ⇒ nothing; Saturday ⇒ quran-track only
 * N2.3 — class-note ladder 12/13/14: one combined prompt per teacher, recomputed
 *        per rung (published notes drop off; all-published teacher gets nothing)
 * N2.4 — escalation 15:00 → all OFFICE, 16:00 → all PRINCIPAL, combined
 *        teacher+group+period list; nothing missing ⇒ no escalation
 * N2.5 — OFF/HOLIDAY days emit nothing at all
 * N2.6 — stale-skip (> 30 min past = never fired) + restart-safety (emission is
 *        dedupe-keyed; the once-per-day guard only saves dispatcher re-scans)
 * D-#96/#99 — attendance tiers CALL dispatchAttendanceReminders (12:10/12:45/
 *        14:00), the library sweep CALLS dispatchLibraryReminders — one truth
 *
 * DB-free: every model + the dispatchers + the seam are mocked; the scheduler
 * logic and its pure timing helpers are real.
 */
const mockResolveDayType = jest.fn();
const mockBellSchedule = jest.fn();
const mockUnwritten = jest.fn();
const mockGridDistinct = jest.fn();
const mockSubjectGroupFind = jest.fn();
const mockSectionFind = jest.fn();
const mockUserFind = jest.fn();
const mockDispatchAttendance = jest.fn();
const mockDispatchLibrary = jest.fn();
const mockPendingHomework = jest.fn();
const mockPendingAsWeeks = jest.fn();
const mockSweepHomeworkDue = jest.fn();
const mockOverdueCounts = jest.fn();
const mockSweepHomeworkAutoChase = jest.fn();
const mockIsDigestDay = jest.fn();
const mockDispatchDigest = jest.fn();
const mockEmit = jest.fn();
const mockPausedNow = jest.fn();

// D-#1655: pause windows are DB-backed; the scheduler only asks "is this kind paused now?".
jest.mock("../modules/academic-pause/services/AcademicPauseService", () => ({
  isPausedNow: (k: unknown, d: unknown) => mockPausedNow(k, d),
}));
jest.mock("../modules/routine/calendar", () => ({
  resolveDayType: (d: unknown) => mockResolveDayType(d),
}));
jest.mock("../modules/routine/services/RoutineTriggerService", () => ({
  bellSchedule: (d: unknown, a: unknown) => mockBellSchedule(d, a),
  unwrittenClassNoteSlots: (d: unknown, t?: unknown) => mockUnwritten(d, t),
}));
jest.mock("../modules/routine/models/PeriodGrid", () => ({
  PeriodGrid: { distinct: (f: unknown, q: unknown) => mockGridDistinct(f, q) },
}));
jest.mock("../modules/routine/models/SubjectGroup", () => ({
  SubjectGroup: { find: (f: unknown) => ({ select: () => ({ lean: () => mockSubjectGroupFind(f) }) }) },
}));
jest.mock("../modules/foundation/models/Section", () => ({
  Section: { find: (f: unknown) => ({ select: () => ({ lean: () => mockSectionFind(f) }) }) },
}));
jest.mock("../modules/foundation/models/User", () => ({
  User: { find: (f: unknown) => ({ select: () => ({ lean: () => mockUserFind(f) }) }) },
}));
jest.mock("../modules/attendance/services/AttendanceReminderService", () => ({
  dispatchAttendanceReminders: (t: unknown, k: unknown) => mockDispatchAttendance(t, k),
}));
// A holiday tick asks for class openings; none here (own tests: classOpening.test.ts).
jest.mock("../modules/routine/services/ClassOpeningService", () => ({
  openGroupsOn: jest.fn().mockResolvedValue([]),
}));
jest.mock("../modules/library/services/LibraryReminderService", () => ({
  dispatchLibraryReminders: (n: unknown) => mockDispatchLibrary(n),
}));
// HR-5: the ticker now also sweeps due offboarding access revocations (H6.3). Mock
// it so the scheduler test stays DB-free (the sweep itself is covered in offboarding.test.ts).
jest.mock("../modules/hr/services/OffboardingService", () => ({
  runDueOffboardingRevocations: jest.fn().mockResolvedValue(0),
}));
// GH-3: the ticker also runs the homework-honesty sweep. Mock it so the scheduler test stays DB-free
// (the sweep itself is covered in homeworkIntegrity.test.ts).
jest.mock("../modules/homework-integrity/services/IntegrityService", () => ({
  sweepYear: jest.fn().mockResolvedValue({ checked: 0, opened: 0, updated: 0, reopened: 0 }),
}));
// CO-3: the ticker also runs the observation response-escalation sweep. Mock it so the
// scheduler test stays DB-free (the sweep itself is covered in observationEscalation.test.ts).
jest.mock("../modules/classroom-observation/services/ObservationEscalationService", () => ({
  runObservationEscalation: jest.fn().mockResolvedValue({
    scanned: 0,
    reminder1: 0,
    reminder2: 0,
    principalFlag: 0,
    alreadyDispatched: 0,
  }),
}));
// The homework pending-confirm ladder reads pending sections from the reconciliation
// service. Mock it so the scheduler test stays DB-free (the query is covered separately).
jest.mock("../modules/trackers/services/HomeworkReconciliationService", () => ({
  pendingHomeworkSections: (d: unknown) => mockPendingHomework(d),
}));
// D-#1679: the assignment-week reminder reads DB-backed drafts - stubbed (own tests: assignmentWeekReminder.test.ts).
jest.mock("../modules/trackers/services/AssignmentWeekReminderService", () => ({
  pendingAssignmentWeeks: (d: unknown) => mockPendingAsWeeks(d),
  weekReminderBodyBn: () => "body",
  AS_WEEK_REMINDER_MINUTES: 9 * 60,
}));
// The ticker also runs the homework auto-DUE sweep (GIVEN → DUE on the due morning).
// Mock it so the scheduler test stays DB-free (the sweep is covered in homeworkDueSweep.test.ts).
// GC-5 / D-#710: the ticker runs the 10:30 work-claim digest and the expiry
// sweep. Stubbed here like every other sweep this suite drives — the digest has
// its own tests in workClaimSweep.test.ts.
// D-#940: the staff mistake settle family (a real model call would hang this DB-free suite).
jest.mock("../modules/staff-mistakes/services/StaffMistakeService", () => ({
  settleOverdueMistakes: jest.fn().mockResolvedValue(0),
}));
// RS-3: the review-program daily snapshot family (DB-backed - stubbed so this suite stays DB-free;
// its own tests are in reviewProgress.test.ts).
const mockCaptureReviewSnapshots = jest.fn((_now: Date) => Promise.resolve(0));
jest.mock("../modules/review-program/services/ReviewProgressService", () => ({
  captureReviewSnapshots: (n: Date) => mockCaptureReviewSnapshots(n),
}));
// D-#1052/#1054: the daily report + share-expiry families (own tests in dailyReport.test.ts).
const mockRunDailyReport = jest.fn((_now: Date) => Promise.resolve(0));
const mockDailyReportSettings = jest.fn(() => Promise.resolve({ sendMinutes: 18 * 60, headlineSections: [] as string[], notifyPrincipal: true }));
const mockSweepShares = jest.fn((_key: string) => Promise.resolve(0));
jest.mock("../modules/daily-report/services/DailyReportService", () => ({
  getSettings: () => mockDailyReportSettings(),
  runDailyReport: (now: Date) => mockRunDailyReport(now),
}));
jest.mock("../modules/daily-report/services/DailyReportShareService", () => ({
  sweepExpiredShares: (key: string) => mockSweepShares(key),
}));
// Support profile (D-#1564): hourly safeguarding re-notices + daily sweeps.
jest.mock("../modules/support-profile/services/supportSweeps", () => ({
  runSupportProfileSweeps: jest.fn().mockResolvedValue(0),
}));
// D-#1020: the 18:00 end-of-day mistake report.
jest.mock("../modules/staff-mistakes/services/StaffMistakeDailyService", () => ({
  dispatchStaffMistakeDaily: jest.fn().mockResolvedValue(0),
  STAFF_MISTAKE_DAILY_MINUTES: 18 * 60,
}));
jest.mock("../modules/trackers/services/WorkClaimSweepService", () => ({
  runWorkClaimDigest: jest.fn().mockResolvedValue({ openCount: 0, notified: 0 }),
  expireStaleWorkClaims: jest.fn().mockResolvedValue(0),
}));
jest.mock("../modules/trackers/services/HomeworkDueSweepService", () => ({
  sweepHomeworkDue: (d: unknown) => mockSweepHomeworkDue(d),
}));
// The 08:00 class-test overdue digest (D-#603) — mocked for the same reason as the
// sweeps above: `overdueCounts` is a real aggregate over every printed exam, and
// this suite is DB-free. Its own maths is covered in classTestSummary.test.ts.
jest.mock("../modules/trackers/services/ClassTestSummaryService", () => ({
  overdueCounts: (f: unknown) => mockOverdueCounts(f),
  recordLateClassTestMarks: jest.fn().mockResolvedValue(0),
}));
// The 17:30 end-of-due-day system chase (owner ruling 2026-08-04) — mocked so the
// scheduler test stays DB-free (the sweep is covered in homeworkChaseSweep.test.ts).
jest.mock("../modules/trackers/services/HomeworkChaseSweepService", () => ({
  sweepHomeworkAutoChase: (d: unknown) => mockSweepHomeworkAutoChase(d),
  HW_AUTO_CHASE_MINUTES: 17 * 60 + 30,
  HW_AUTO_CHASE_LOOKBACK_DAYS: 3,
}));
// D-#452: the weekly guardian digest (covered in homeworkWeeklyDigest.test.ts) —
// mocked so the scheduler test stays DB-free.
jest.mock("../modules/trackers/services/HomeworkWeeklyDigestService", () => ({
  isHomeworkWeeklyDigestDay: (d: unknown) => mockIsDigestDay(d),
  dispatchHomeworkWeeklyDigest: (d: unknown) => mockDispatchDigest(d),
}));
// D-#314: the auto-ISSUE sweep (covered in homeworkAutoIssue.test.ts) — mocked
// as a quiet no-op so 12:00–17:00 ticks stay DB-free here.
jest.mock("../modules/trackers/services/HomeworkAutoIssueService", () => ({
  sweepHomeworkAutoIssue: () => Promise.resolve({ issued: 0, deferred: 0 }),
  HW_AUTO_ISSUE_START_HOUR: 12,
  HW_AUTO_ISSUE_END_HOUR: 17,
}));
// D-#839: the assignment-week auto-issue sweep (covered in assignmentAutoIssue.test.ts)
// runs every school-day tick — a quiet no-op here keeps the suite DB-free.
const mockAsAutoIssue = jest.fn().mockResolvedValue({ issued: 0, deferred: 0 });
jest.mock("../modules/trackers/services/AssignmentAutoIssueService", () => ({
  sweepAssignmentAutoIssue: (now: unknown) => mockAsAutoIssue(now),
}));
// D-#890: the 09:30 unmarked-assignment escalation (covered in markSubmissionGuard.test.ts)
// is DB-backed — stubbed so this suite stays DB-free.
const mockMarkEscalation = jest.fn().mockResolvedValue(0);
// AL-7: the ASDRAFT family (covered in al7AssignmentSuggestion.test.ts) is DB-backed — gated off here so this suite stays DB-free.
const mockAsDraftReady = jest.fn().mockResolvedValue(false);
const mockRunAsDraft = jest.fn().mockResolvedValue({ created: 0, existing: 0, manual: 0, failed: 0 });
jest.mock("../modules/mastery/services/AssignmentSuggestionService", () => ({
  asDraftReady: (now: unknown) => mockAsDraftReady(now),
  runAsDraft: (now: unknown) => mockRunAsDraft(now),
  deliverTailoredItems: () => Promise.resolve(0),
}));
// AL-10: the GWSUM family (covered in al10Guardian.test.ts) is DB-backed — gated off here so this suite stays DB-free.
jest.mock("../modules/mastery/services/GuardianWeeklySummaryService", () => ({
  guardianSummaryReady: () => Promise.resolve(false),
  runGuardianWeeklySummary: () => Promise.resolve({ students: 0, notified: 0 }),
}));
// AL-11: the LPBEHIND family (covered in al11Targets.test.ts) is DB-backed — stubbed so this suite stays DB-free.
jest.mock("../modules/lesson-progress/services/SyllabusTargetService", () => ({
  LPBEHIND_MINUTES: 8 * 60 + 30,
  runLessonBehind: () => Promise.resolve({ behind: 0, notified: 0 }),
}));
// Owner 29 Nov 2026: the exam-day seat notice reads real plans - stubbed (own tests: examSeatDayNotice.test.ts).
jest.mock("../modules/exams/services/ExamSeatPlanService", () => ({
  emitExamSeatDayNotices: () => Promise.resolve(0),
}));
// D-#1709: the evening exam-attendance sync reads real plans - stubbed (own tests: examDayAttendance.test.ts).
jest.mock("../modules/exams/services/ExamAttendanceService", () => ({
  syncExamAttendance: () => Promise.resolve({ created: 0, updated: 0 }),
}));
// The unfinished exam-result messages are read from real exams - stubbed (own tests: examRepublish.test.ts).
jest.mock("../modules/exams/services/ExamPublishService", () => ({ resumeResultNotices: () => Promise.resolve(0) }));
jest.mock("../modules/trackers/services/MarkReminderService", () => ({
  MARK_ESCALATION_MINUTES: 9 * 60 + 30,
  runMarkEscalation: (now: unknown) => mockMarkEscalation(now),
}));
jest.mock("../modules/notifications/services/NotificationService", () => ({
  emit: (input: unknown) => mockEmit(input),
}));
// Work board (WB-1/WB-2, D-#701): the three task jobs are DB-backed; stubbed here like
// every other family so this suite stays about the tick's own gating and ordering.
jest.mock("../modules/workboard/services/TaskTemplateService", () => ({
  materializeTaskTemplates: () => Promise.resolve(0),
}));
jest.mock("../modules/workboard/services/TaskSweepService", () => ({
  dispatchTaskDigest: () => Promise.resolve(0),
  dispatchTaskOverdue: () => Promise.resolve(0),
  dispatchTaskGivenSummary: () => Promise.resolve(0),
  TASK_DIGEST_MINUTES: 7 * 60 + 30,
  TASK_OVERDUE_MINUTES: 16 * 60,
  TASK_GIVEN_AM_MINUTES: 8 * 60,
  TASK_GIVEN_PM_MINUTES: 17 * 60,
}));
// SP-4 (D-#738) — the 11:00 improvement sweep reads real models; stubbed like the work board.
const mockImprovementPending = jest.fn((_now: Date) => Promise.resolve(0));
const mockImprovementMissed = jest.fn((_now: Date) => Promise.resolve(0));
jest.mock("../modules/improvement/services/ImprovementSweepService", () => ({
  emitPendingDigest: (now: Date) => mockImprovementPending(now),
  emitGuardianMissed: (now: Date) => mockImprovementMissed(now),
  IMPROVEMENT_DIGEST_MINUTES: 11 * 60,
}));
// MC-2 (D-#756) — the 08:00 meeting-comment reminders read real models; stubbed the same way.
const mockMeetingReminders = jest.fn((_now: Date) => Promise.resolve({ notes: 0, summaries: 0 }));
// LP-4 (D-#828) / GH-4 — the 13:00 missed-lesson family reads real models; stubbed like the rest.
const mockLessonMissed = jest.fn(async (_now: Date) => 0);
jest.mock("../modules/lesson-progress/services/GuardianLessonService", () => ({
  dispatchLessonMissed: (now: Date) => mockLessonMissed(now),
  LESSON_MISSED_MINUTES: 13 * 60,
}));
jest.mock("../modules/comments/services/MeetingChainService", () => ({
  emitMorningReminders: (now: Date) => mockMeetingReminders(now),
  MEETING_REMINDER_MINUTES: 8 * 60,
}));
// H-2 — the 08:00 reviewer backlog reminder reads the hub (DB-backed); stubbed like every family.
// A new family WITHOUT a stub here hangs this suite. Own tests: reviewBacklog.test.ts.
const mockReviewBacklog = jest.fn((_dateKey: string, _opts?: unknown) => Promise.resolve({ reviewersNotified: 0, supervisorsNotified: 0 }));
jest.mock("../modules/review-program/services/ReviewBacklogService", () => ({
  dispatchReviewBacklog: (k: string, o?: unknown) => mockReviewBacklog(k, o),
  REVIEW_BACKLOG_MINUTES: 8 * 60,
}));
// Review daily statistics (owner 22 Nov 2026): DB-backed recipients, stubbed like every family
// (own tests: reviewStats.test.ts). A new family WITHOUT a stub here hangs this suite.
const mockStatsRecipients = jest.fn((_now: Date) => Promise.resolve([] as unknown[]));
jest.mock("../modules/review-program/services/ReviewStatsService", () => ({
  dailyStatsRecipients: (n: Date) => mockStatsRecipients(n),
  statsBodyBn: () => "stats-body",
  REVIEW_STATS_MINUTES: 20 * 60 + 30,
}));
// Review speed / rubber-stamp alert (D-#1684): DB-backed, stubbed like every family (own tests: reviewQuality.test.ts).
const mockQualityAlert = jest.fn((_now: Date) => Promise.resolve(null as unknown));
jest.mock("../modules/review-program/services/ReviewQualityService", () => ({
  qualityAlertForToday: (n: Date) => mockQualityAlert(n),
  reviewQualityDedupeKey: (r: string, d: string) => `review-quality:${r}:${d}`,
}));
// VN-T1 — the voice-transcript retry sweep reads the DB; stubbed like every family.
jest.mock("../modules/content/services/ReviewVoiceTranscriptService", () => ({
  startVoiceTranscriptSweep: () => false,
}));
// TB-1 — the Telegram closed-ticket sweep reads the DB and GitHub; stubbed like every family.
jest.mock("../modules/telegram/services/TelegramNoticeSweep", () => ({
  startTelegramNoticeSweep: () => false,
}));
// PM §5.5 — recipients picked by action (holderIdsOf) read the User model with a sort the
// User stub above does not have; stubbed so each family names the action it asks about.
const mockHolderIdsOf = jest.fn((_perm: string) => Promise.resolve([] as string[]));
jest.mock("../modules/access-control/services/holders", () => ({
  holderIdsOf: (perm: string) => mockHolderIdsOf(perm),
  holdersOf: async () => [],
}));

import {
  runSchedulerTick,
  resetSchedulerMemory,
  windowOpen,
  minutesOfDay,
  schedulerDedupeKeys,
  STALE_MINUTES,
  getTickerHealth,
} from "../modules/notifications/services/SchedulerService";
import { dispatchStaffMistakeDaily } from "../modules/staff-mistakes/services/StaffMistakeDailyService";

const oid = (s: string) => ({ toString: () => s });
// 2026-06-15 is a Monday (FULL when mocked so).
const at = (hour: number, minute: number) => new Date(2026, 5, 15, hour, minute);
const DATE = "2026-06-15";

beforeEach(() => {
  jest.clearAllMocks();
  resetSchedulerMemory();
  mockResolveDayType.mockResolvedValue("FULL");
  mockBellSchedule.mockResolvedValue([]);
  mockUnwritten.mockResolvedValue([]);
  mockGridDistinct.mockResolvedValue([]);
  mockSubjectGroupFind.mockResolvedValue([]);
  mockSectionFind.mockResolvedValue([]);
  mockUserFind.mockResolvedValue([]);
  mockHolderIdsOf.mockResolvedValue([]);
  mockQualityAlert.mockResolvedValue(null);
  mockDispatchAttendance.mockResolvedValue({});
  mockDispatchLibrary.mockResolvedValue({ dueSoonEmitted: 0, overdueEmitted: 0 });
  mockPendingHomework.mockResolvedValue([]);
  mockPendingAsWeeks.mockResolvedValue([]);
  mockSweepHomeworkDue.mockResolvedValue(0);
  mockOverdueCounts.mockResolvedValue({ overdue: 0, awaitingSubmit: 0, awaitingPublish: 0 });
  mockSweepHomeworkAutoChase.mockResolvedValue(0);
  mockIsDigestDay.mockResolvedValue(false);
  mockPausedNow.mockResolvedValue(false);
  mockDispatchDigest.mockResolvedValue({ students: 0, notified: 0 });
  mockEmit.mockResolvedValue({ created: true, dedupeKey: "x" });
  mockRunDailyReport.mockResolvedValue(0);
  mockDailyReportSettings.mockResolvedValue({ sendMinutes: 18 * 60, headlineSections: [], notifyPrincipal: true });
  mockSweepShares.mockResolvedValue(0);
});

// ---------------------------------------------------------------------------
// Weekly guardian homework digest (17:00 last open day, D-#452)
// ---------------------------------------------------------------------------

describe("homework weekly digest family", () => {
  it("17:00 on a digest day — dispatches once and counts the notifications", async () => {
    mockIsDigestDay.mockResolvedValue(true);
    mockDispatchDigest.mockResolvedValue({ students: 12, notified: 9 });
    const s = await runSchedulerTick(at(17, 0));
    expect(s.hwWeeklyDigestEmitted).toBe(9);
    expect(mockDispatchDigest).toHaveBeenCalledTimes(1);
  });

  it("16:59 — the window is not open yet", async () => {
    mockIsDigestDay.mockResolvedValue(true);
    const s = await runSchedulerTick(at(16, 59));
    expect(s.hwWeeklyDigestEmitted).toBe(0);
    expect(mockDispatchDigest).not.toHaveBeenCalled();
  });

  it("20:55 — still inside the WIDE stale window (a weekly rung has no next rung)", async () => {
    mockIsDigestDay.mockResolvedValue(true);
    mockDispatchDigest.mockResolvedValue({ students: 1, notified: 1 });
    const s = await runSchedulerTick(at(20, 55));
    expect(s.hwWeeklyDigestEmitted).toBe(1);
  });

  it("21:05 — past the 240-min stale window: skipped", async () => {
    mockIsDigestDay.mockResolvedValue(true);
    const s = await runSchedulerTick(at(21, 5));
    expect(mockDispatchDigest).not.toHaveBeenCalled();
    expect(s.hwWeeklyDigestEmitted).toBe(0);
  });

  it("HOMEWORK_REQUIRED paused today — no digest (D-#1655)", async () => {
    mockIsDigestDay.mockResolvedValue(true);
    mockPausedNow.mockImplementation(async (k: string) => k === "HOMEWORK_REQUIRED");
    const s = await runSchedulerTick(at(17, 0));
    expect(mockDispatchDigest).not.toHaveBeenCalled();
    expect(s.hwWeeklyDigestEmitted).toBe(0);
  });

  it("an unrelated pause kind does not silence the digest", async () => {
    mockIsDigestDay.mockResolvedValue(true);
    mockDispatchDigest.mockResolvedValue({ students: 1, notified: 1 });
    mockPausedNow.mockImplementation(async (k: string) => k === "CLASS_NOTE_CHASE");
    const s = await runSchedulerTick(at(17, 0));
    expect(s.hwWeeklyDigestEmitted).toBe(1);
  });

  it("not a digest day — silent even at 17:00", async () => {
    mockIsDigestDay.mockResolvedValue(false);
    await runSchedulerTick(at(17, 0));
    expect(mockDispatchDigest).not.toHaveBeenCalled();
  });

  it("OFF/HOLIDAY — the school-day gate keeps the digest silent", async () => {
    mockResolveDayType.mockResolvedValue("HOLIDAY");
    mockIsDigestDay.mockResolvedValue(true);
    await runSchedulerTick(at(17, 0));
    expect(mockDispatchDigest).not.toHaveBeenCalled();
  });

  it("runOnce — a second tick the same day does not re-dispatch", async () => {
    mockIsDigestDay.mockResolvedValue(true);
    mockDispatchDigest.mockResolvedValue({ students: 3, notified: 3 });
    await runSchedulerTick(at(17, 0));
    const s2 = await runSchedulerTick(at(17, 1));
    expect(mockDispatchDigest).toHaveBeenCalledTimes(1);
    expect(s2.hwWeeklyDigestEmitted).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Daily school report (D-#1050/#1052/#1054)
// ---------------------------------------------------------------------------

describe("daily school report family", () => {
  it("18:00 on a school day — makes the report once and counts the notifications", async () => {
    mockRunDailyReport.mockResolvedValue(2);
    const s = await runSchedulerTick(at(18, 0));
    expect(s.dailyReportEmitted).toBe(2);
    await runSchedulerTick(at(18, 1));
    expect(mockRunDailyReport).toHaveBeenCalledTimes(1);
  });

  it("17:59 — not yet; the morning never even reads the settings", async () => {
    await runSchedulerTick(at(17, 59));
    expect(mockRunDailyReport).not.toHaveBeenCalled();
    await runSchedulerTick(at(9, 0));
    expect(mockDailyReportSettings).toHaveBeenCalledTimes(1);
  });

  it("follows the send time in settings and is made up to 4 hours late after a restart", async () => {
    mockDailyReportSettings.mockResolvedValue({ sendMinutes: 19 * 60, headlineSections: [], notifyPrincipal: true });
    await runSchedulerTick(at(18, 30));
    expect(mockRunDailyReport).not.toHaveBeenCalled();
    await runSchedulerTick(at(22, 59));
    expect(mockRunDailyReport).toHaveBeenCalledTimes(1);
  });

  it("OFF/HOLIDAY — no report, but expired shares are still swept (calendar cadence)", async () => {
    mockResolveDayType.mockResolvedValue("HOLIDAY");
    await runSchedulerTick(at(18, 0));
    expect(mockRunDailyReport).not.toHaveBeenCalled();
    expect(mockSweepShares).toHaveBeenCalledWith(DATE);
  });
});

// ---------------------------------------------------------------------------
// Homework auto-CHASE rung (17:30 end-of-due-day system chase, 2026-08-04 ruling)
// ---------------------------------------------------------------------------

describe("homework auto-chase rung", () => {
  it("17:30 — runs the sweep once and counts the chases", async () => {
    mockSweepHomeworkAutoChase.mockResolvedValue(3);
    const s = await runSchedulerTick(at(17, 30));
    expect(s.hwAutoChased).toBe(3);
    expect(mockSweepHomeworkAutoChase).toHaveBeenCalledTimes(1);
  });

  it("before the rung (17:29) — silent", async () => {
    const s = await runSchedulerTick(at(17, 29));
    expect(s.hwAutoChased).toBe(0);
    expect(mockSweepHomeworkAutoChase).not.toHaveBeenCalled();
  });

  it("stale (18:05, > 30 min past) — skipped, never backfilled that evening", async () => {
    const s = await runSchedulerTick(at(18, 5));
    expect(s.hwAutoChased).toBe(0);
    expect(mockSweepHomeworkAutoChase).not.toHaveBeenCalled();
  });

  it("runOnce — a second tick in the window does not re-run the sweep", async () => {
    mockSweepHomeworkAutoChase.mockResolvedValue(2);
    await runSchedulerTick(at(17, 30));
    const s2 = await runSchedulerTick(at(17, 35));
    expect(mockSweepHomeworkAutoChase).toHaveBeenCalledTimes(1);
    expect(s2.hwAutoChased).toBe(0);
  });

  it("OFF/HOLIDAY — the school-day gate keeps the sweep silent", async () => {
    mockResolveDayType.mockResolvedValue("HOLIDAY");
    const s = await runSchedulerTick(at(17, 30));
    expect(s.hwAutoChased).toBe(0);
    expect(mockSweepHomeworkAutoChase).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Homework pending-confirm ladder (13:00/13:30/14:00 confirmer, 14:00 Office, 16:00 Principal)
// ---------------------------------------------------------------------------

describe("homework pending-confirm ladder", () => {
  const pendingSection = (over: Record<string, unknown> = {}) => ({
    sectionId: "secA",
    classId: "clsA",
    nameBn: "ক্লাস ১",
    classTeacherId: "ct1",
    homeworkConfirmerId: null,
    ...over,
  });

  // User.find is hit for THREE distinct queries in this family — branch by query so a
  // test can set supervisors and escalation recipients independently.
  let supervisors: Array<{ _id: { toString(): string } }> = [];
  let escalationRecipients: Array<{ _id: { toString(): string } }> = [];
  beforeEach(() => {
    supervisors = [];
    escalationRecipients = [];
    mockUserFind.mockImplementation(
      (f: { homeworkSupervisor?: boolean; role?: string; $or?: unknown[] } | undefined) => {
        if (f && f.homeworkSupervisor) return Promise.resolve(supervisors);
        // D-#468: the escalation lookup is now actingAsFilter([...]) — a role/template
        // $or rather than a bare `role` field. Match either so the mock tracks the seam.
        if (f && (f.role || f.$or)) return Promise.resolve(escalationRecipients);
        return Promise.resolve([]); // _id → name lookups
      },
    );
  });

  it("13:00 — reminds the class teacher of each still-pending section", async () => {
    mockPendingHomework.mockResolvedValue([pendingSection()]);
    const s = await runSchedulerTick(at(13, 0));
    expect(s.hwPendingEmitted).toBe(1);
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: "ct1", kind: "HW_PENDING_REMINDER" }),
    );
  });

  it("HOMEWORK_REQUIRED paused — a section with a DECLARED item is still nudged, one with none is not (D-#1655)", async () => {
    mockPausedNow.mockImplementation(async (k: string) => k === "HOMEWORK_REQUIRED");
    mockPendingHomework.mockResolvedValue([pendingSection()]);
    const s = await runSchedulerTick(at(13, 0));
    expect(s.hwPendingEmitted).toBe(1);
    expect(mockPendingHomework).toHaveBeenCalled();
    mockEmit.mockClear();
    mockPendingHomework.mockResolvedValue([]); // nothing declared → nothing pending → no nudge
    const s2 = await runSchedulerTick(at(13, 30));
    expect(s2.hwPendingEmitted).toBe(0);
  });

  it("reminds BOTH the class teacher AND the delegate (delegate is additive)", async () => {
    mockPendingHomework.mockResolvedValue([pendingSection({ homeworkConfirmerId: "deleg1" })]);
    const s = await runSchedulerTick(at(13, 30));
    expect(s.hwPendingEmitted).toBe(2);
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: "ct1", kind: "HW_PENDING_REMINDER" }),
    );
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: "deleg1", kind: "HW_PENDING_REMINDER" }),
    );
  });

  it("also reminds every school-wide homework supervisor", async () => {
    mockPendingHomework.mockResolvedValue([pendingSection()]);
    supervisors = [{ _id: oid("sv1") }];
    const s = await runSchedulerTick(at(13, 0));
    expect(s.hwPendingEmitted).toBe(2); // class teacher + supervisor
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: "sv1", kind: "HW_PENDING_REMINDER" }),
    );
  });

  it("14:00 — confirmer gets a reminder AND Office gets the escalation (per section)", async () => {
    mockPendingHomework.mockResolvedValue([pendingSection()]);
    escalationRecipients = [{ _id: oid("office1") }]; // supervisors stays empty
    const s = await runSchedulerTick(at(14, 0));
    expect(s.hwPendingEmitted).toBe(2);
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: "ct1", kind: "HW_PENDING_REMINDER" }),
    );
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: "office1", kind: "HW_PENDING_ESCALATION" }),
    );
  });

  it("16:00 — only the Principal is escalated (no more confirmer reminder)", async () => {
    mockPendingHomework.mockResolvedValue([pendingSection()]);
    escalationRecipients = [{ _id: oid("prin1") }];
    const s = await runSchedulerTick(at(16, 0));
    expect(s.hwPendingEmitted).toBe(1);
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: "prin1", kind: "HW_PENDING_ESCALATION" }),
    );
    expect(mockEmit).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "HW_PENDING_REMINDER" }),
    );
  });

  it("nothing pending ⇒ no homework emits", async () => {
    mockPendingHomework.mockResolvedValue([]);
    const s = await runSchedulerTick(at(13, 0));
    expect(s.hwPendingEmitted).toBe(0);
  });

  it("a section with no class teacher AND no delegate (and no supervisor) is skipped", async () => {
    mockPendingHomework.mockResolvedValue([pendingSection({ classTeacherId: null })]);
    const s = await runSchedulerTick(at(13, 0));
    expect(s.hwPendingEmitted).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Assignment week pending reminder (D-#1679) - 09:00, class teacher
// ---------------------------------------------------------------------------

describe("assignment week pending reminder (D-#1679)", () => {
  const week = (over: Record<string, unknown> = {}) => ({
    academicYearId: "y1",
    sectionId: "secA",
    classId: "clsA",
    weekNumber: 7,
    nameBn: "ক্লাস ৩",
    classTeacherId: "ct1",
    draftSubjects: ["MATH"],
    missingSubjects: ["ENGLISH"],
    ...over,
  });

  it("09:00 - dispatches and tells the class teacher", async () => {
    mockPendingAsWeeks.mockResolvedValue([week()]);
    const s = await runSchedulerTick(at(9, 0));
    expect(mockPendingAsWeeks).toHaveBeenCalledTimes(1);
    expect(s.asWeekPendingEmitted).toBe(1);
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserId: "ct1",
        kind: "AS_WEEK_PENDING_REMINDER",
        refs: { academicYearId: "y1", sectionId: "secA", classId: "clsA", weekNumber: 7 },
      }),
    );
  });

  it("08:59 and 10:00 - outside the 09:00 window, not called", async () => {
    mockPendingAsWeeks.mockResolvedValue([week()]);
    await runSchedulerTick(at(8, 59));
    resetSchedulerMemory();
    await runSchedulerTick(at(10, 0));
    expect(mockPendingAsWeeks).not.toHaveBeenCalled();
  });

  it("skipped inside an ASSIGNMENT_CHASE pause window", async () => {
    mockPausedNow.mockImplementation(async (k: string) => k === "ASSIGNMENT_CHASE");
    mockPendingAsWeeks.mockResolvedValue([week()]);
    const s = await runSchedulerTick(at(9, 0));
    expect(mockPendingAsWeeks).not.toHaveBeenCalled();
    expect(s.asWeekPendingEmitted).toBe(0);
  });

  it("a section with no class teacher goes to every OFFICE user", async () => {
    mockPendingAsWeeks.mockResolvedValue([week({ classTeacherId: null })]);
    mockUserFind.mockResolvedValue([{ _id: oid("off1") }, { _id: oid("off2") }]);
    const s = await runSchedulerTick(at(9, 0));
    expect(s.asWeekPendingEmitted).toBe(2);
    const keys = mockEmit.mock.calls.map((c) => c[0].dedupeKey);
    expect(new Set(keys).size).toBe(2);
  });

  it("nothing pending means nothing emitted", async () => {
    const s = await runSchedulerTick(at(9, 0));
    expect(s.asWeekPendingEmitted).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Review daily statistics (owner 22 Nov 2026) - 20:30, every day
// ---------------------------------------------------------------------------

describe("review daily statistics", () => {
  const rec = {
    userId: "rev1",
    today: { chapterPlans: 1, sessionPlans: 0, questions: 2, total: 3 },
    yesterday: { chapterPlans: 0, sessionPlans: 0, questions: 1, total: 1 },
  };

  it("20:30 - dispatches and notifies each recipient once, with a recipient-scoped dedupe key", async () => {
    mockStatsRecipients.mockResolvedValue([rec, { ...rec, userId: "rev2" }]);
    const s = await runSchedulerTick(at(20, 30));
    expect(mockStatsRecipients).toHaveBeenCalledTimes(1);
    expect(s.reviewStatsEmitted).toBe(2);
    const calls = mockEmit.mock.calls.map((c) => c[0]).filter((e) => e.kind === "REVIEW_DAILY_STATS");
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((e) => e.dedupeKey)).size).toBe(2);
    expect(calls[0]).toEqual(expect.objectContaining({ recipientUserId: "rev1", bodyBn: "stats-body" }));
  });

  it("speed alert: flagged -> one notification per supervise holder with a recipient-scoped key", async () => {
    mockQualityAlert.mockResolvedValue({ recipientIds: ["sup1", "sup2"], titleBn: "t", bodyBn: "b" });
    const s = await runSchedulerTick(at(20, 30));
    expect(s.reviewQualityEmitted).toBe(2);
    const calls = mockEmit.mock.calls.map((c) => c[0]).filter((e) => String(e.dedupeKey).startsWith("review-quality:"));
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.recipientUserId)).toEqual(["sup1", "sup2"]);
    expect(new Set(calls.map((c) => c.dedupeKey)).size).toBe(2);
    expect(calls[0]).toEqual(expect.objectContaining({ kind: "REVIEW_DAILY_STATS", titleBn: "t", bodyBn: "b" }));
  });

  it("speed alert: nobody flagged -> nothing sent; runs once a day", async () => {
    const s = await runSchedulerTick(at(20, 30));
    await runSchedulerTick(at(20, 31));
    expect(s.reviewQualityEmitted).toBe(0);
    expect(mockEmit.mock.calls.filter((c) => String(c[0].dedupeKey).startsWith("review-quality:"))).toHaveLength(0);
    expect(mockQualityAlert).toHaveBeenCalledTimes(1);
  });

  it("20:29 and 22:00 - outside the 20:30 window, not called", async () => {
    mockStatsRecipients.mockResolvedValue([rec]);
    await runSchedulerTick(at(20, 29));
    resetSchedulerMemory();
    await runSchedulerTick(at(22, 0));
    expect(mockStatsRecipients).not.toHaveBeenCalled();
  });

  it("runs once a day: a second tick in the window does not call again", async () => {
    mockStatsRecipients.mockResolvedValue([rec]);
    await runSchedulerTick(at(20, 30));
    await runSchedulerTick(at(20, 31));
    expect(mockStatsRecipients).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Class-test overdue digest (D-#603) — 08:00, FULL days, Office + Principal
// ---------------------------------------------------------------------------

describe("class-test overdue digest (D-#603)", () => {
  // PM §5.5: the recipients are the holders of class_test:remind (Office + Principal by default).
  const OFFICE = "office-1";
  const PRINCIPAL = "principal-1";

  it("sends ONE digest per recipient at 08:00, not one per pending exam", async () => {
    mockOverdueCounts.mockResolvedValue({ overdue: 7, awaitingSubmit: 5, awaitingPublish: 2 });
    mockHolderIdsOf.mockResolvedValue([OFFICE, PRINCIPAL]);

    const s = await runSchedulerTick(at(8, 0));
    expect(s.ctOverdueDigestEmitted).toBe(2); // two people, seven exams → two rows
    expect(mockHolderIdsOf).toHaveBeenCalledWith("class_test:remind");
    const kinds = mockEmit.mock.calls.map((c) => c[0].kind);
    expect(kinds.filter((k: string) => k === "CLASS_TEST_OVERDUE_DIGEST")).toHaveLength(2);
  });

  it("puts the RECIPIENT in the dedupe key so the second person is not swallowed", async () => {
    mockOverdueCounts.mockResolvedValue({ overdue: 3, awaitingSubmit: 3, awaitingPublish: 0 });
    mockHolderIdsOf.mockResolvedValue([OFFICE, PRINCIPAL]);

    await runSchedulerTick(at(8, 0));
    const keys = mockEmit.mock.calls
      .filter((c) => c[0].kind === "CLASS_TEST_OVERDUE_DIGEST")
      .map((c) => c[0].dedupeKey);
    expect(keys).toEqual([`CTOD:${DATE}:office-1`, `CTOD:${DATE}:principal-1`]);
    expect(new Set(keys).size).toBe(2);
  });

  it("stays silent when nothing is overdue", async () => {
    mockOverdueCounts.mockResolvedValue({ overdue: 0, awaitingSubmit: 0, awaitingPublish: 0 });
    mockHolderIdsOf.mockResolvedValue([OFFICE]);
    const s = await runSchedulerTick(at(8, 0));
    expect(s.ctOverdueDigestEmitted).toBe(0);
  });

  it("queries ONCE per day, not once per tick in the 30-minute stale window", async () => {
    mockOverdueCounts.mockResolvedValue({ overdue: 4, awaitingSubmit: 4, awaitingPublish: 0 });
    mockHolderIdsOf.mockResolvedValue([OFFICE]);

    await runSchedulerTick(at(8, 0));
    await runSchedulerTick(at(8, 1));
    await runSchedulerTick(at(8, 20));
    expect(mockOverdueCounts).toHaveBeenCalledTimes(1);
  });

  it("does not fire before 08:00", async () => {
    mockOverdueCounts.mockResolvedValue({ overdue: 4, awaitingSubmit: 4, awaitingPublish: 0 });
    mockHolderIdsOf.mockResolvedValue([OFFICE]);
    await runSchedulerTick(at(7, 45));
    expect(mockOverdueCounts).not.toHaveBeenCalled();
  });

  // The deadline that makes a report late counts FULL days only, so a Saturday
  // digest would report a number that has not moved since Thursday.
  it.each(["OFF", "HOLIDAY", "QURAN_ONLY"] as const)("does NOT run on a %s day", async (dayType) => {
    mockResolveDayType.mockResolvedValue(dayType);
    mockOverdueCounts.mockResolvedValue({ overdue: 4, awaitingSubmit: 4, awaitingPublish: 0 });
    await runSchedulerTick(at(8, 0));
    expect(mockOverdueCounts).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Improvement actions 11:00 sweep (SP-4, D-#738)
// ---------------------------------------------------------------------------

describe("improvement 11:00 sweep (D-#738)", () => {
  it("runs both halves at 11:00 on a FULL day and reports their counts", async () => {
    mockImprovementPending.mockResolvedValue(2);
    mockImprovementMissed.mockResolvedValue(1);
    const s = await runSchedulerTick(at(11, 0));
    expect(s.improvementPendingEmitted).toBe(2);
    expect(s.improvementMissedEmitted).toBe(1);
  });

  it("reads ONCE per day across the stale window", async () => {
    await runSchedulerTick(at(11, 0));
    await runSchedulerTick(at(11, 5));
    await runSchedulerTick(at(11, 25));
    expect(mockImprovementPending).toHaveBeenCalledTimes(1);
    expect(mockImprovementMissed).toHaveBeenCalledTimes(1);
  });

  it("does not fire before 11:00", async () => {
    await runSchedulerTick(at(10, 55));
    expect(mockImprovementPending).not.toHaveBeenCalled();
  });

  it.each(["OFF", "HOLIDAY", "QURAN_ONLY"] as const)("does NOT run on a %s day", async (dayType) => {
    mockResolveDayType.mockResolvedValue(dayType);
    await runSchedulerTick(at(11, 0));
    expect(mockImprovementPending).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Parents'-meeting comment reminders (MC-2, D-#756)
// ---------------------------------------------------------------------------

describe("meeting comment 08:00 reminders (D-#756)", () => {
  it("runs at 08:00 on a FULL day and reports both counts", async () => {
    mockMeetingReminders.mockResolvedValue({ notes: 3, summaries: 1 });
    const s = await runSchedulerTick(at(8, 0));
    expect(s.meetingNoteRemindersEmitted).toBe(3);
    expect(s.meetingSummaryRemindersEmitted).toBe(1);
  });

  it("reads ONCE per day across the stale window", async () => {
    await runSchedulerTick(at(8, 0));
    await runSchedulerTick(at(8, 10));
    expect(mockMeetingReminders).toHaveBeenCalledTimes(1);
  });

  it("does not fire before 08:00", async () => {
    await runSchedulerTick(at(7, 55));
    expect(mockMeetingReminders).not.toHaveBeenCalled();
  });

  it.each(["OFF", "HOLIDAY"] as const)("does NOT run on a %s day", async (dayType) => {
    mockResolveDayType.mockResolvedValue(dayType);
    await runSchedulerTick(at(8, 0));
    expect(mockMeetingReminders).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Missed-lesson guardian notice (LP-4 D-#828; moved to 13:00 by GH-4, D-#1528)
// ---------------------------------------------------------------------------

describe("missed-lesson 13:00 notice (GH-4)", () => {
  it("runs at 13:00 on a FULL day and reports the count", async () => {
    mockLessonMissed.mockResolvedValue(4);
    const s = await runSchedulerTick(at(13, 0));
    expect(s.lessonMissedEmitted).toBe(4);
  });

  it("does not fire at 12:55 or at the old 18:00 hour's start, and reads ONCE per day", async () => {
    await runSchedulerTick(at(12, 55));
    expect(mockLessonMissed).not.toHaveBeenCalled();
    await runSchedulerTick(at(13, 0));
    await runSchedulerTick(at(13, 10));
    await runSchedulerTick(at(18, 0));
    expect(mockLessonMissed).toHaveBeenCalledTimes(1);
  });

  it.each(["OFF", "HOLIDAY", "QURAN_ONLY"] as const)("does NOT run on a %s day", async (dayType) => {
    mockResolveDayType.mockResolvedValue(dayType);
    await runSchedulerTick(at(13, 0));
    expect(mockLessonMissed).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Homework auto-DUE sweep (GIVEN → DUE on the due morning, once per school day)
// ---------------------------------------------------------------------------

describe("homework auto-DUE sweep", () => {
  it("runs once per school day and reports the flip count", async () => {
    mockSweepHomeworkDue.mockResolvedValue(4);
    const s1 = await runSchedulerTick(at(8, 0));
    expect(mockSweepHomeworkDue).toHaveBeenCalledTimes(1);
    expect(s1.hwDueFlipped).toBe(4);

    // Second tick, same day → the once-per-day guard skips the sweep.
    const s2 = await runSchedulerTick(at(8, 1));
    expect(mockSweepHomeworkDue).toHaveBeenCalledTimes(1);
    expect(s2.hwDueFlipped).toBe(0);
  });

  it.each(["OFF", "HOLIDAY"] as const)("does NOT run on a %s day", async (dayType) => {
    mockResolveDayType.mockResolvedValue(dayType);
    await runSchedulerTick(at(8, 0));
    expect(mockSweepHomeworkDue).not.toHaveBeenCalled();
  });
});

describe("assignment auto-ISSUE sweep (D-#839)", () => {
  it("runs on EVERY school-day tick, evening included, and reports the issue count", async () => {
    mockAsAutoIssue.mockResolvedValueOnce({ issued: 2, deferred: 1 });
    const s1 = await runSchedulerTick(at(9, 0));
    expect(s1.asAutoIssued).toBe(2);
    const s2 = await runSchedulerTick(at(19, 30)); // not runOnce, no hour window
    expect(mockAsAutoIssue).toHaveBeenCalledTimes(2);
    expect(s2.asAutoIssued).toBe(0);
  });

  it.each(["OFF", "HOLIDAY"] as const)("does NOT run on a %s day", async (dayType) => {
    mockResolveDayType.mockResolvedValue(dayType);
    await runSchedulerTick(at(9, 0));
    expect(mockAsAutoIssue).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Pure timing helpers (D-#73 stale policy)
// ---------------------------------------------------------------------------

describe("review snapshot family (RS-3)", () => {
  it("runs once a day after 21:00, even on a day off, and not before", async () => {
    mockResolveDayType.mockResolvedValue("OFF");
    expect((await runSchedulerTick(at(20, 59))).reviewSnapshotRan).toBe(false);
    expect(mockCaptureReviewSnapshots).not.toHaveBeenCalled();
    expect((await runSchedulerTick(at(21, 0))).reviewSnapshotRan).toBe(true);
    expect((await runSchedulerTick(at(21, 5))).reviewSnapshotRan).toBe(false);
    expect(mockCaptureReviewSnapshots).toHaveBeenCalledTimes(1);
  });
});

describe("windowOpen / minutesOfDay", () => {
  it("fires from the due minute through due+30, never before, never after", () => {
    expect(windowOpen(719, 720)).toBe(false); // a minute early
    expect(windowOpen(720, 720)).toBe(true); // on the minute
    expect(windowOpen(720 + STALE_MINUTES, 720)).toBe(true); // last valid minute
    expect(windowOpen(720 + STALE_MINUTES + 1, 720)).toBe(false); // stale (N2.6)
  });

  it("minutesOfDay is local clock minutes", () => {
    expect(minutesOfDay(at(12, 5))).toBe(725);
  });
});

// ---------------------------------------------------------------------------
// MON-4 — ticker heartbeat (the off-box watchdog reads this)
// ---------------------------------------------------------------------------

describe("MON-4 — ticker heartbeat (getTickerHealth)", () => {
  it("is null before any tick (reset in beforeEach)", () => {
    expect(getTickerHealth()).toEqual({ lastTickAt: null, ageSeconds: null });
  });

  it("records the last tick (set first, before the school-day gate) + computes staleness", async () => {
    mockResolveDayType.mockResolvedValue("OFF"); // even a silent day still counts as a live tick
    const tickMoment = at(8, 0);
    await runSchedulerTick(tickMoment);
    const health = getTickerHealth(at(8, 2)); // 120s later
    expect(health.lastTickAt).toBe(tickMoment.toISOString());
    expect(health.ageSeconds).toBe(120);
  });
});

// ---------------------------------------------------------------------------
// N2.5 — silent days
// ---------------------------------------------------------------------------

describe("N2.5 — OFF/HOLIDAY ticks emit nothing", () => {
  it.each(["OFF", "HOLIDAY"] as const)("%s → no emits, no dispatcher calls", async (dayType) => {
    mockResolveDayType.mockResolvedValue(dayType);
    const s = await runSchedulerTick(at(12, 15));
    expect(s.dayType).toBe(dayType);
    expect(mockEmit).not.toHaveBeenCalled();
    expect(mockDispatchAttendance).not.toHaveBeenCalled();
    expect(mockDispatchLibrary).not.toHaveBeenCalled();
    expect(mockGridDistinct).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// N2.1 — bell
// ---------------------------------------------------------------------------

describe("N2.1 — bell reminder", () => {
  beforeEach(() => {
    mockGridDistinct.mockResolvedValue(["class_1_5"]);
  });

  it("fires ~5 min before a period end to the duty admin, dedupe-keyed", async () => {
    mockBellSchedule.mockResolvedValue([
      { periodNumber: 3, endHHMM: "09:40", isBreak: false, track: "general", bellAdminId: "admin1" },
      { periodNumber: 4, endHHMM: "10:15", isBreak: false, track: "general", bellAdminId: "admin1" },
    ]);
    const s = await runSchedulerTick(at(9, 36)); // due = 09:35; in window
    expect(s.bellEmitted).toBe(1);
    expect(mockEmit).toHaveBeenCalledTimes(1);
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserId: "admin1",
        kind: "BELL_REMINDER",
        refs: expect.objectContaining({ date: DATE, audienceKey: "class_1_5", periodNumber: 3 }),
        dedupeKey: schedulerDedupeKeys.bell(DATE, "class_1_5", 3, "admin1"),
      }),
    );
  });

  it("no bell-duty admin assigned → nothing to send", async () => {
    mockBellSchedule.mockResolvedValue([
      { periodNumber: 3, endHHMM: "09:40", isBreak: false, track: "general", bellAdminId: null },
    ]);
    const s = await runSchedulerTick(at(9, 36));
    expect(s.bellEmitted).toBe(0);
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it("N2.6 — a bell whose moment passed > 30 min ago is skipped, never backfilled", async () => {
    mockBellSchedule.mockResolvedValue([
      { periodNumber: 1, endHHMM: "07:35", isBreak: false, track: "quran", bellAdminId: "admin1" },
    ]);
    const s = await runSchedulerTick(at(14, 0)); // hours later
    expect(s.bellEmitted).toBe(0);
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it("Saturday (QURAN_ONLY, D-#50) scopes the bell to quran-track periods", async () => {
    mockResolveDayType.mockResolvedValue("QURAN_ONLY");
    mockBellSchedule.mockResolvedValue([
      { periodNumber: 1, endHHMM: "09:40", isBreak: false, track: "quran", bellAdminId: "admin1" },
      { periodNumber: 2, endHHMM: "09:40", isBreak: false, track: "general", bellAdminId: "admin1" },
    ]);
    const s = await runSchedulerTick(at(9, 36));
    expect(s.bellEmitted).toBe(1);
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({ refs: expect.objectContaining({ periodNumber: 1 }) }),
    );
  });
});

// ---------------------------------------------------------------------------
// N2.3 — class-note ladder
// ---------------------------------------------------------------------------

describe("N2.3 — class-note prompt ladder (12/13/14)", () => {
  it("one combined prompt per teacher at a rung, dedupe CNP:{date}:{hour}:{teacher}", async () => {
    mockUnwritten.mockResolvedValue([
      { _id: oid("sl1"), teacherId: oid("t1"), groupType: "section", groupId: oid("g1"), periodNumber: 2, subject: "MATH" },
      { _id: oid("sl2"), teacherId: oid("t1"), groupType: "section", groupId: oid("g1"), periodNumber: 5, subject: "ENG" },
      { _id: oid("sl3"), teacherId: oid("t2"), groupType: "subjectgroup", groupId: oid("g2"), periodNumber: 1, subject: "QURAN" },
    ]);
    const s = await runSchedulerTick(at(13, 10));
    expect(s.classNotePromptsEmitted).toBe(2);
    // the work-list is recomputed for the WHOLE staff (no teacherId filter)
    expect(mockUnwritten).toHaveBeenCalledWith(expect.any(Date), undefined);
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserId: "t1",
        kind: "CLASS_NOTE_PROMPT",
        bodyBn: expect.stringContaining("পিরিয়ড"),
        refs: expect.objectContaining({ date: DATE, hour: 13 }),
        dedupeKey: schedulerDedupeKeys.classNotePrompt(DATE, 13, "t1"),
      }),
    );
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserId: "t2",
        dedupeKey: schedulerDedupeKeys.classNotePrompt(DATE, 13, "t2"),
      }),
    );
  });

  it("all notes published ⇒ the rung emits nothing", async () => {
    mockUnwritten.mockResolvedValue([]);
    const s = await runSchedulerTick(at(12, 0));
    expect(s.classNotePromptsEmitted).toBe(0);
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it("between rungs (e.g. 12:45) nothing fires — the missed rung is caught by the next one", async () => {
    mockUnwritten.mockResolvedValue([
      { _id: oid("sl1"), teacherId: oid("t1"), groupType: "section", groupId: oid("g1"), periodNumber: 2, subject: "MATH" },
    ]);
    const s = await runSchedulerTick(at(12, 45));
    expect(s.classNotePromptsEmitted).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// N2.4 — escalation
// ---------------------------------------------------------------------------

describe("N2.4 — class-note escalation (15:00 Office / 16:00 Principal)", () => {
  const missingSlot = {
    _id: oid("sl1"),
    teacherId: oid("t1"),
    groupType: "section" as const,
    groupId: oid("sec1"),
    periodNumber: 4,
    subject: "MATH",
  };

  beforeEach(() => {
    mockSectionFind.mockResolvedValue([{ _id: oid("sec1"), nameBn: "প্রথম শ্রেণি" }]);
  });

  it("15:00 → every OFFICE user gets the combined teacher+group+period list", async () => {
    mockUnwritten.mockResolvedValue([missingSlot]);
    // first find = teacher names, second = recipients (role query)
    mockUserFind
      .mockResolvedValueOnce([{ _id: oid("t1"), name: "Karim" }])
      .mockResolvedValueOnce([{ _id: oid("o1") }, { _id: oid("o2") }]);

    const s = await runSchedulerTick(at(15, 5));
    expect(s.escalationsEmitted).toBe(2);
    expect(mockUserFind).toHaveBeenLastCalledWith(expect.objectContaining({ active: true, $or: [{ role: { $in: ["OFFICE"] } }, { additionalTemplates: { $in: ["OFFICE"] } }] }));
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserId: "o1",
        kind: "CLASS_NOTE_ESCALATION",
        bodyBn: expect.stringContaining("Karim"),
        dedupeKey: schedulerDedupeKeys.classNoteEscalation(DATE, 15, "o1"),
      }),
    );
    const body = (mockEmit.mock.calls[0][0] as { bodyBn: string }).bodyBn;
    expect(body).toContain("প্রথম শ্রেণি");
    expect(body).toContain("পিরিয়ড 4");
  });

  it("16:00 → every PRINCIPAL user", async () => {
    mockUnwritten.mockResolvedValue([missingSlot]);
    mockUserFind
      .mockResolvedValueOnce([{ _id: oid("t1"), name: "Karim" }])
      .mockResolvedValueOnce([{ _id: oid("p1") }]);

    const s = await runSchedulerTick(at(16, 10));
    expect(s.escalationsEmitted).toBe(1);
    expect(mockUserFind).toHaveBeenLastCalledWith(
      expect.objectContaining({ active: true, $or: [{ role: { $in: ["PRINCIPAL"] } }, { additionalTemplates: { $in: ["PRINCIPAL"] } }] }),
    );
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({ dedupeKey: schedulerDedupeKeys.classNoteEscalation(DATE, 16, "p1") }),
    );
  });

  it("nothing missing ⇒ no escalation at all", async () => {
    mockUnwritten.mockResolvedValue([]);
    const s = await runSchedulerTick(at(15, 0));
    expect(s.escalationsEmitted).toBe(0);
    expect(mockEmit).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// D-#96/#99 — the dispatcher calls (one truth)
// ---------------------------------------------------------------------------

describe("attendance tiers — the ticker CALLS the AT-4 engine (D-#99)", () => {
  it("12:15 → dispatchAttendanceReminders('T1210', today); other tiers untouched", async () => {
    const s = await runSchedulerTick(at(12, 15));
    expect(s.attendanceTiersRun).toEqual(["T1210"]);
    expect(mockDispatchAttendance).toHaveBeenCalledTimes(1);
    expect(mockDispatchAttendance).toHaveBeenCalledWith("T1210", DATE);
  });

  it("12:50 → T1245; 14:20 → T1400", async () => {
    await runSchedulerTick(at(12, 50));
    expect(mockDispatchAttendance).toHaveBeenLastCalledWith("T1245", DATE);
    await runSchedulerTick(at(14, 20));
    expect(mockDispatchAttendance).toHaveBeenLastCalledWith("T1400", DATE);
  });

  it("a second tick in the same window does not re-run the dispatcher (process guard); a 'restart' re-runs it — the engine is idempotent", async () => {
    await runSchedulerTick(at(12, 15));
    await runSchedulerTick(at(12, 16));
    expect(mockDispatchAttendance).toHaveBeenCalledTimes(1);
    resetSchedulerMemory(); // simulated restart (N2.6 — dedupe absorbs re-sends)
    await runSchedulerTick(at(12, 17));
    expect(mockDispatchAttendance).toHaveBeenCalledTimes(2);
  });

  it("a dispatcher failure is retried on the next tick (guard not marked)", async () => {
    mockDispatchAttendance.mockRejectedValueOnce(new Error("atlas hiccup"));
    await runSchedulerTick(at(12, 15));
    await runSchedulerTick(at(12, 16));
    expect(mockDispatchAttendance).toHaveBeenCalledTimes(2);
  });

  it("not run outside FULL days (Saturday is bell/library only)", async () => {
    mockResolveDayType.mockResolvedValue("QURAN_ONLY");
    await runSchedulerTick(at(12, 15));
    expect(mockDispatchAttendance).not.toHaveBeenCalled();
  });
});

describe("library sweep — the ticker CALLS the LB-5 dispatcher (D-#96)", () => {
  it("fires on the hour points, once per process-day per hour", async () => {
    const s = await runSchedulerTick(at(9, 5));
    expect(s.librarySweepRan).toBe(true);
    expect(mockDispatchLibrary).toHaveBeenCalledTimes(1);
    await runSchedulerTick(at(9, 6)); // same hour window → guarded
    expect(mockDispatchLibrary).toHaveBeenCalledTimes(1);
    await runSchedulerTick(at(10, 2)); // next hour point → runs again (idempotent inside)
    expect(mockDispatchLibrary).toHaveBeenCalledTimes(2);
  });

  it("runs on QURAN_ONLY days too (overdue rungs count them as school days)", async () => {
    mockResolveDayType.mockResolvedValue("QURAN_ONLY");
    const s = await runSchedulerTick(at(9, 0));
    expect(s.librarySweepRan).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Staff mistake daily report (18:00 every day, D-#1020)
// ---------------------------------------------------------------------------

describe("staff mistake daily report (D-#1020)", () => {
  const dispatch = dispatchStaffMistakeDaily as unknown as jest.Mock;

  it("18:00 — dispatches once and counts the reports", async () => {
    dispatch.mockResolvedValueOnce(2);
    const s = await runSchedulerTick(at(18, 0));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(s.staffMistakeDailySent).toBe(2);
  });

  it("not before 18:00, and once a day however many ticks", async () => {
    await runSchedulerTick(at(17, 59));
    expect(dispatch).not.toHaveBeenCalled();
    await runSchedulerTick(at(18, 0));
    await runSchedulerTick(at(18, 10));
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("runs on a holiday too (it sits before the school-day gate)", async () => {
    mockResolveDayType.mockResolvedValue("HOLIDAY");
    await runSchedulerTick(at(18, 0));
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Review backlog reminder (H-2, review_backlog_daily) — 08:00 school days only
// ---------------------------------------------------------------------------

describe("review backlog 08:00 reminder (H-2)", () => {
  // 2026-06-14 is a Sunday (a school day); 06-12 Friday; 06-13 Saturday.
  const day = (d: number, h: number, m: number) => new Date(2026, 5, d, h, m);

  it("fires at 08:00 on a school day and reports both counts", async () => {
    mockReviewBacklog.mockResolvedValueOnce({ reviewersNotified: 4, supervisorsNotified: 1 });
    const s = await runSchedulerTick(at(8, 0));
    expect(mockReviewBacklog).toHaveBeenCalledWith(DATE, {});
    expect(s.reviewBacklogEmitted).toBe(4);
    expect(s.reviewOverdueEmitted).toBe(1);
  });

  it("does not fire before 08:00 or after the 30-minute window", async () => {
    await runSchedulerTick(at(7, 55));
    await runSchedulerTick(at(8, 45));
    expect(mockReviewBacklog).not.toHaveBeenCalled();
  });

  it("runs ONCE per day across the stale window", async () => {
    await runSchedulerTick(at(8, 0));
    await runSchedulerTick(at(8, 10));
    expect(mockReviewBacklog).toHaveBeenCalledTimes(1);
  });

  // Owner 17 Dec 2026: the lesson-plan countdown goes every day; off-school days are pace-only.
  it.each(["OFF", "HOLIDAY", "QURAN_ONLY"] as const)("runs pace-only on a %s day", async (dayType) => {
    mockResolveDayType.mockResolvedValue(dayType);
    await runSchedulerTick(at(8, 0));
    expect(mockReviewBacklog).toHaveBeenCalledWith(DATE, { paceOnly: true });
  });

  it("runs pace-only on a Friday and a Saturday even when the calendar says FULL; full on Sunday", async () => {
    await runSchedulerTick(day(12, 8, 0));
    await runSchedulerTick(day(13, 8, 0));
    expect(mockReviewBacklog.mock.calls.map((c) => c[1])).toEqual([{ paceOnly: true }, { paceOnly: true }]);
    await runSchedulerTick(day(14, 8, 0));
    expect(mockReviewBacklog).toHaveBeenCalledTimes(3);
    expect(mockReviewBacklog.mock.calls[2][1]).toEqual({});
  });
});
