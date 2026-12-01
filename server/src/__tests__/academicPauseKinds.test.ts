/**
 * Owner 2026-12-01 — the three pause kinds added after D-#1655: STUDENT_ATTENDANCE, CLASS_TEST_CHASE,
 * TEACHING_NUDGES. The window store is tested in academicPause.test.ts; here the pause service is
 * stubbed so each gated caller is driven inside a window with no DB (a DB touch throws).
 */
const mockPausedOn = jest.fn();
const mockPausedNow = jest.fn();
jest.mock("../modules/academic-pause/services/AcademicPauseService", () => ({
  isPausedOn: (k: string, d: string) => mockPausedOn(k, d),
  isPausedOnDate: async () => false,
  isPausedNow: (k: string, d: Date) => mockPausedNow(k, d),
  loadPausePredicate: async () => () => false,
}));

import * as calendar from "../modules/routine/calendar";
import { Section } from "../modules/foundation/models/Section";
import { ClassTest } from "../modules/trackers/models/ClassTest";
import { ClassroomObservation } from "../modules/classroom-observation/models/ClassroomObservation";
import { LessonDelivery } from "../modules/lesson-progress/models/LessonDelivery";
import { unmarkedSections } from "../modules/attendance/services/AttendanceReportService";
import { dispatchAttendanceReminders } from "../modules/attendance/services/AttendanceReminderService";
import { overdueCounts, overdueChaseList, recordLateClassTestMarks } from "../modules/trackers/services/ClassTestSummaryService";
import { runObservationEscalation } from "../modules/classroom-observation/services/ObservationEscalationService";
import { dispatchLessonMissed } from "../modules/lesson-progress/services/GuardianLessonService";
import { runLessonBehind } from "../modules/lesson-progress/services/SyllabusTargetService";

const boom = (): never => {
  throw new Error("DB touched inside a paused day");
};

beforeEach(() => {
  jest.restoreAllMocks();
  mockPausedOn.mockReset().mockResolvedValue(false);
  mockPausedNow.mockReset().mockResolvedValue(false);
});

describe("STUDENT_ATTENDANCE", () => {
  beforeEach(() => {
    jest.spyOn(calendar, "resolveDayType").mockResolvedValue("FULL" as never);
    mockPausedOn.mockImplementation(async (k: string) => k === "STUDENT_ATTENDANCE");
    jest.spyOn(Section, "find").mockImplementation(boom as never);
  });

  it("unmarkedSections is empty on a paused FULL day and reads no sections", async () => {
    expect(await unmarkedSections("2026-12-02")).toEqual([]);
    expect(mockPausedOn).toHaveBeenCalledWith("STUDENT_ATTENDANCE", "2026-12-02");
  });

  it("dispatchAttendanceReminders reminds nobody on a paused FULL day", async () => {
    const r = await dispatchAttendanceReminders("T1210", "2026-12-02");
    expect(r.isFullDay).toBe(true);
    expect(r.unmarkedCount).toBe(0);
    expect(r.dispatchedSections).toBe(0);
    expect(r.recipientCount).toBe(0);
  });
});

describe("CLASS_TEST_CHASE", () => {
  it("the overdue digest count, chase list and late-marks record are silent and read nothing", async () => {
    mockPausedNow.mockImplementation(async (k: string) => k === "CLASS_TEST_CHASE");
    jest.spyOn(ClassTest, "find").mockImplementation(boom as never);
    const now = new Date("2026-12-02T05:00:00Z");
    expect(await overdueCounts({ asOf: now })).toEqual({ open: 0, overdue: 0, awaitingSubmit: 0, awaitingPublish: 0 });
    expect(await overdueChaseList({ asOf: now })).toEqual({ entries: [], unreachableCount: 0 });
    expect(await recordLateClassTestMarks(now)).toBe(0);
  });
});

describe("TEACHING_NUDGES", () => {
  const now = new Date("2026-12-02T05:00:00Z");
  beforeEach(() => mockPausedNow.mockImplementation(async (k: string) => k === "TEACHING_NUDGES"));

  it("the observation response ladder scans nothing", async () => {
    jest.spyOn(ClassroomObservation, "find").mockImplementation(boom as never);
    expect(await runObservationEscalation(now)).toEqual({ scanned: 0, reminder1: 0, reminder2: 0, principalFlag: 0, alreadyDispatched: 0 });
  });

  it("missed-lesson notices and behind-target alerts send nothing", async () => {
    jest.spyOn(LessonDelivery, "find").mockImplementation(boom as never);
    expect(await dispatchLessonMissed(now)).toBe(0);
    expect(await runLessonBehind(now)).toEqual({ behind: 0, notified: 0 });
  });
});
