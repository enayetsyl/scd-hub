/**
 * GuardianPortalService — the guardian read layer (GP-1, D-#68).
 *
 * Every function here serves a guardian-scoped query, AFTER the resolver has
 * passed `assertGuardianOfStudent` (link-scoped row authz, middleware/authz.ts).
 * Reads are operational/identity-plane ONLY (Student/Section/Class/SubjectGroup/
 * RoutineSlot/ClassNote/HomeworkItem/HomeworkStudentRecord) — this module NEVER
 * imports the corpus plane (ADR-005; the firewall test asserts it).
 *
 * D-#69 (no staffing/location detail): the guardian slot shape carries ONLY
 * subject + period + computed clock times. It is built FRESH here (never a
 * spread of a staff slot), so teacherId/roomId/cover can never leak. Slots come
 * from `slotsForDate` (no `RoutineSubstitution` read at all).
 */
import {
  DAY_TYPE_LABELS_BN,
  DAYS_OF_WEEK,
  ROSTER_CLASS_LABELS_BN,
  ROUTINE_SUBJECT_LABELS_BN,
  subjectLabel,
  HW_SUBJECT_LABELS_BN,
  LIFECYCLE_STATE_LABELS_BN,
  HW_RESULT_LABELS_BN,
  type DayType,
  type RosterClassLevel,
  type RoutineSubject,
  type HwSubject,
  type LifecycleState,
  type HwResult,
} from "@scd/shared";
import { StoredFile } from "../../platform/models/StoredFile";
import { parseDateKey } from "../../attendance/dates";
import { Guardian } from "../../foundation/models/Guardian";
import { GuardianLink } from "../../foundation/models/GuardianLink";
import { GuardianWorkClaim } from "../../trackers/models/GuardianWorkClaim";
import {
  workClaimEligible,
  workClaimHoldNoteBn,
  workClaimViewOf2,
  workClaimViewOf,
  type GuardianWorkClaimView,
  earliestClaimableDueDate,
} from "../../trackers/services/WorkClaimView";
// Re-exported so the guardian resolver keeps importing the claim view from the
// service it already talks to; the LOGIC lives in one place (WorkClaimView).
export { workClaimViewOf };
export type { GuardianWorkClaimView };
import { Student, type IStudent } from "../../foundation/models/Student";
import { Section } from "../../foundation/models/Section";
import { Class } from "../../foundation/models/Class";
import { SubjectGroup, type ISubjectGroup } from "../../routine/models/SubjectGroup";
import { SubjectGroupMembership } from "../../routine/models/SubjectGroupMembership";
import { membershipTimeline } from "../../routine/services/GroupMembershipService";
import { HolidayException } from "../../routine/models/HolidayException";
import { ScheduleWindow, type IScheduleWindow } from "../../routine/models/ScheduleWindow";
import { PeriodGrid, type IPeriodGrid } from "../../routine/models/PeriodGrid";
import { RoutineSlot } from "../../routine/models/RoutineSlot";
import { dayTypeFor } from "../../routine/calendar";
import { isLiveOn } from "../../routine/liveWindow";
import { computePeriodTimes, windowFor } from "../../routine/schedule";
import { slotsForDate } from "../../routine/services/RoutineSlotService";
import { classNotesForDate, classNotesForRange } from "../../routine/services/RoutineTriggerService";
import type { IClassNote } from "../../routine/models/ClassNote";
import { periodsOn, revisionOn } from "../../routine/periods";
import { openGroupsOn, openingsBetween, type OpenGroup } from "../../routine/services/ClassOpeningService";
import {
  studentAttendanceHistory,
  type StudentHistory,
} from "../../attendance/services/AttendanceReportService";
import {
  leaveApplicationsForStudent,
  submitLeaveApplication,
} from "../../attendance/services/LeaveApplicationService";
import { HomeworkItem, type IHomeworkItem } from "../../trackers/models/HomeworkItem";
import { HomeworkNilDeclaration } from "../../trackers/models/HomeworkNilDeclaration";
import { HomeworkStudentRecord } from "../../trackers/models/HomeworkStudentRecord";
import {
  getStudentDayLoad,
  type StudentDayLoadResult,
} from "../../trackers/services/HomeworkResubmissionService";
import { guardianDueFor } from "../../finance/services/FeeSupportService";
import { ForbiddenError } from "../../../middleware/authz";
import { ClassTest } from "../../trackers/models/ClassTest";
import { ClassTestQuestionRequest } from "../../trackers/models/ClassTestQuestionRequest";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { personName } from "../../../lib/personName";

// ---------------------------------------------------------------------------
// Shapes (narrow by design — built fresh, never spreads of staff documents)
// ---------------------------------------------------------------------------

export interface GuardianChildGroup {
  id: string;
  name: string;
}

export interface GuardianChild {
  studentId: string;
  name: string;
  nameBn: string;
  gender: string | null;
  classLevel: number;
  rosterClassLabel: string;
  sectionId: string;
  sectionCode: string;
  sectionName: string;
  quranGroup: GuardianChildGroup | null;
  arabicGroup: GuardianChildGroup | null;
}

/** D-#69: subject + period + time ONLY. No teacher, no room, no cover — the
 *  fields do not exist on this shape (a guardian client cannot even ask). */
export interface GuardianSlot {
  subject: RoutineSubject;
  subjectLabelBn: string;
  periodNumber: number;
  startHHMM: string | null;
  endHHMM: string | null;
}

export interface GuardianDay {
  dayType: DayType;
  dayTypeLabelBn: string;
  /** Set only when dayType is HOLIDAY (the exception's Bangla name). */
  holidayNameBn: string | null;
  slots: GuardianSlot[];
}

/** One day of the child's routine (GP-9, D-#506) — `GuardianDay` with its date, so
 *  the homework screen can say WHICH subjects had a period on a past day and
 *  therefore which of them never declared anything. */
export interface GuardianRoutineDay extends GuardianDay {
  dateKey: string;
}

export interface GuardianClassNoteHomework {
  hwId: string;
  subject: HwSubject;
  subjectLabelBn: string;
  qCount: number | null;
  timeDecl: number;
  /** DE-6 (D-#477/#478): WHAT the homework is. Null only on pre-D-#317 items. */
  description: string | null;
}

/** A file the teacher attached to the note — the guardian taps to open it. */
export interface GuardianClassNoteAttachment {
  id: string;
  name: string;
  mime: string;
}

export interface GuardianClassNote {
  subject: RoutineSubject;
  subjectLabelBn: string;
  periodNumber: number | null;
  taughtSummaryBn: string;
  homework: GuardianClassNoteHomework | null;
  /** Worksheets/handouts the teacher attached (guardian-readable follow-up). */
  attachments: GuardianClassNoteAttachment[];
}

export interface GuardianHomeworkRecord {
  recordId: string;
  hwId: string;
  subject: HwSubject;
  subjectLabelBn: string;
  /** The day THIS record reached the child (D-#682) — the record's own GIVEN
   *  stamp, so a resubmission or a re-delivery lands on the day it came home
   *  rather than on the original declaration's date. */
  dateGiven: string;
  /** The day the ITEM was declared. Equals `dateGiven` for an ordinary record. */
  itemDateGiven: string;
  /** Absent at issue, handed out later (ABSENT_REDELIVER → GIVEN). */
  redelivered: boolean;
  state: LifecycleState;
  stateLabelBn: string;
  givenAt: string | null;
  dueDate: string | null;
  submittedAt: string | null;
  checkedAt: string | null;
  returnedAt: string | null;
  chaseCount: number;
  result: HwResult | null;
  resultLabelBn: string | null;
  /** AL-5: a linked homework's total (½ marks) — the card shows "৮/১০ — ভালো"; null when it has no sheet. Never an answer. */
  earnedMarks?: number | null;
  availableMarks?: number | null;
  /** What was assigned (mandatory since D-#317; null on legacy rows). */
  description: string | null;
  /** Declared question count + estimated minutes — lets the lesson history show the day's load. */
  qCount: number | null;
  timeDecl: number;
  /** Set on a resubmission record — the prior record it re-issues (D-#43). */
  resubOf: string | null;
  topupFlag: boolean;
  topupQCount: number;
  topupTimeMin: number | null;
  /** StoredFile ids — populated by GP-A; null when no file is attached. */
  questionFileId: string | null;
  answerFileId: string | null;
  /** GC-3: may a guardian file "done at home" against this record right now?
   *  Server-computed so the app never has to know the D-#553 rule. */
  canClaim: boolean;
  /** Why the button is absent when the same-day floor is what is holding it
   *  (D-#683) — a sentence for the parent, null whenever nothing is held. */
  claimHoldBn: string | null;
  /** The latest claim on this record, if any. */
  claim: GuardianWorkClaimView | null;
  /** Declare-form multi-attachments on the item (≤5) — empty when none. */
  attachmentIds: string[];
}


export interface GuardianAttendanceDay {
  dateKey: string;
  absent: boolean;
  leaveCovered: boolean;
}

export interface GuardianAttendanceHistory {
  studentId: string;
  sectionId: string;
  days: GuardianAttendanceDay[];
  markedDays: number;
  absentDays: number;
  presentPct: number;
}

export interface GuardianFeeDue {
  studentId: string;
  studentName: string;
  guardianDue: number;
}

export interface GuardianLeaveApplication {
  id: string;
  studentId: string;
  fromKey: string;
  toKey: string;
  reason: string;
  submittedAt: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function dayBounds(date: Date): { start: Date; end: Date } {
  const s = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
  const e = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
  return { start: s, end: e };
}

/** The active HolidayException covering a date, if any (single calendar source —
 *  same query shape as routine/calendar.resolveDayType, but the doc is needed
 *  here for its Bangla name). */
async function activeHolidayFor(date: Date) {
  const { start, end } = dayBounds(date);
  return HolidayException.findOne({
    active: true,
    fromDate: { $lte: end },
    toDate: { $gte: start },
  }).lean();
}

async function requireStudent(studentId: string): Promise<IStudent> {
  const student = (await Student.findById(studentId).lean()) as unknown as IStudent | null;
  if (!student) throw new Error("Student not found");
  return student;
}

/** The child's Quran/Arabic groups over time (YC-8): `on(date)` = ≤1 per track that day,
 *  `all` = every group they were ever in. A retired group counts only for its past days. */
async function groupHistoryOf(studentId: string): Promise<{ all: ISubjectGroup[]; on: (date: Date) => ISubjectGroup[] }> {
  const timeline = await membershipTimeline([studentId]);
  const ids = timeline.everGroupIds(studentId);
  const groups = ids.length
    ? ((await SubjectGroup.find({ _id: { $in: ids } }).lean()) as unknown as ISubjectGroup[])
    : [];
  const byId = new Map(groups.map((g) => [g._id.toString(), g]));
  return {
    all: groups,
    on: (date) =>
      timeline.allOn(studentId, localDayKey(date)).flatMap((m) => {
        const g = byId.get(m.groupId);
        return g && (m.past || g.active !== false) ? [g] : [];
      }),
  };
}

/** The student's Quran/Arabic groups (≤1 per track, R1.4) on `date`. */
async function groupsOf(studentId: string, date: Date): Promise<ISubjectGroup[]> {
  return (await groupHistoryOf(studentId)).on(date);
}

/** Period clock times for the child's audience grid on a date (D-#55/#58):
 *  window → season + day-start, grid by (classLevels ∋ level, season), then
 *  computePeriodTimes. Returns a periodNumber → {startHHMM,endHHMM} map (empty
 *  when no grid exists — slots then render without times, never throw). */
export async function periodTimesFor(
  classLevel: number,
  date: Date,
): Promise<Map<number, { startHHMM: string; endHHMM: string }>> {
  const windows = (await ScheduleWindow.find({ active: true }).lean()) as unknown as IScheduleWindow[];
  const win = windowFor(date, windows);
  const season = win ? win.season : "regular";
  const dayStartMinutes = win ? win.dayStartMinutes : 420;
  const grid = (await PeriodGrid.findOne({
    classLevels: classLevel,
    season,
    active: true,
  }).lean()) as unknown as IPeriodGrid | null;
  const map = new Map<number, { startHHMM: string; endHHMM: string }>();
  if (!grid) return map;
  const periods = periodsOn(grid, date);
  for (const p of computePeriodTimes(dayStartMinutes, periods)) {
    map.set(p.number, { startHHMM: p.startHHMM, endHHMM: p.endHHMM });
  }
  return map;
}

function lastStampAt(
  stateDates: Array<{ state: string; at: Date }>,
  state: string,
): string | null {
  for (let i = stateDates.length - 1; i >= 0; i--) {
    if (stateDates[i].state === state) return new Date(stateDates[i].at).toISOString();
  }
  return null;
}

/** Whether the record ever passed through a state, however long ago. */
function everReached(
  stateDates: Array<{ state: string; at: Date }>,
  state: string,
): boolean {
  return stateDates.some((s) => s.state === state);
}

const idStr = (x: { toString(): string }) => x.toString();

// ---------------------------------------------------------------------------
// myChildren (GP-1 §4.1) — feeds the child switcher (J5.3)
// ---------------------------------------------------------------------------

export async function myChildren(guardianId: string): Promise<GuardianChild[]> {
  const guardian = await Guardian.findById(guardianId).lean();
  if (!guardian || !guardian.active) {
    throw new ForbiddenError("অভিভাবক অ্যাকাউন্টটি সক্রিয় নয়");
  }

  const links = await GuardianLink.find({ guardianId }).lean();
  const activeLinks = links.filter((l) => l.active !== false);
  if (activeLinks.length === 0) return [];

  const studentIds = activeLinks.map((l) => l.studentId);
  const students = (await Student.find({
    _id: { $in: studentIds },
    active: true,
  }).lean()) as unknown as IStudent[];
  if (students.length === 0) return [];

  const sectionIds = [...new Set(students.map((s) => s.sectionId.toString()))];
  const classIds = [...new Set(students.map((s) => s.classId.toString()))];
  const [sections, classes, memberships] = await Promise.all([
    Section.find({ _id: { $in: sectionIds } }).lean(),
    Class.find({ _id: { $in: classIds } }).lean(),
    SubjectGroupMembership.find({ studentId: { $in: studentIds } }).lean(),
  ]);
  const groupIds = [...new Set(memberships.map((m) => m.groupId.toString()))];
  const groups =
    groupIds.length > 0
      ? ((await SubjectGroup.find({ _id: { $in: groupIds }, active: true }).lean()) as unknown as ISubjectGroup[])
      : [];

  const sectionById = new Map(sections.map((s) => [s._id.toString(), s]));
  const classById = new Map(classes.map((c) => [c._id.toString(), c]));
  const groupById = new Map(groups.map((g) => [g._id.toString(), g]));
  const groupsByStudent = new Map<string, ISubjectGroup[]>();
  for (const m of memberships) {
    const g = groupById.get(m.groupId.toString());
    if (!g) continue;
    const key = m.studentId.toString();
    const list = groupsByStudent.get(key) ?? [];
    list.push(g);
    groupsByStudent.set(key, list);
  }

  return students.map((s) => {
    const section = sectionById.get(s.sectionId.toString());
    const cls = classById.get(s.classId.toString());
    const myGroups = groupsByStudent.get(s._id.toString()) ?? [];
    const quran = myGroups.find((g) => g.track === "quran") ?? null;
    const arabic = myGroups.find((g) => g.track === "arabic") ?? null;
    return {
      studentId: idStr(s._id),
      name: s.name,
      nameBn: s.nameBn ?? s.name,
      gender: s.gender ?? null,
      classLevel: cls?.level ?? 0,
      rosterClassLabel: cls
        ? ROSTER_CLASS_LABELS_BN[cls.level as RosterClassLevel] ?? String(cls.level)
        : "",
      sectionId: idStr(s.sectionId),
      sectionCode: section ? section.code : "",
      sectionName: section ? section.nameBn : "",
      quranGroup: quran ? { id: idStr(quran._id), name: quran.nameBn } : null,
      arabicGroup: arabic ? { id: idStr(arabic._id), name: arabic.nameBn } : null,
    };
  });
}

/** A holiday with a class opening: the one block of an open Quran group the child belongs to. */
const openBlock = (
  open: OpenGroup,
  slot: { subject: RoutineSubject; periodNumber: number },
  classLevel: number | undefined,
): GuardianSlot => ({
  subject: slot.subject,
  subjectLabelBn: subjectLabel(slot.subject, classLevel),
  periodNumber: slot.periodNumber,
  startHHMM: open.startTime,
  endHHMM: open.endTime,
});

async function holidaySlots(studentId: string, date: Date): Promise<GuardianSlot[]> {
  const openToday = await openGroupsOn(localDayKey(date));
  if (openToday.length === 0) return [];
  const quran = (await groupsOf(studentId, date)).find((g) => g.track === "quran");
  const open = openToday.find((g) => g.groupId === quran?._id.toString());
  if (!open) return [];
  const first = (await slotsForDate("subjectgroup", open.groupId, date)).find((s) => !s.isBreak);
  if (!first) return [];
  const student = await requireStudent(studentId);
  const cls = await Class.findById(student.classId).lean();
  return [openBlock(open, first, cls?.level)];
}

// ---------------------------------------------------------------------------
// childRoutine (GP-1 §4.2) — the child's resolved day, NARROW slots (D-#69)
// ---------------------------------------------------------------------------

export async function childRoutine(studentId: string, date: Date): Promise<GuardianDay> {
  const holiday = await activeHolidayFor(date);
  const dayType = dayTypeFor(date, holiday !== null);
  const base: GuardianDay = {
    dayType,
    dayTypeLabelBn: DAY_TYPE_LABELS_BN[dayType],
    holidayNameBn: holiday ? holiday.nameBn : null,
    slots: [],
  };
  // OFF: day-type + label, empty slot list. HOLIDAY: the same (GP-J3), unless a class
  // opening covers the child's Quran group that day.
  if (dayType === "OFF") return base;
  if (dayType === "HOLIDAY") return { ...base, slots: await holidaySlots(studentId, date) };

  const student = await requireStudent(studentId);
  const groups = await groupsOf(studentId, date);

  const slotDocs = [];
  if (dayType === "QURAN_ONLY") {
    // Saturday: Quran-group slots ONLY (D-#50); no Quran group → empty Saturday.
    for (const g of groups.filter((g) => g.track === "quran")) {
      slotDocs.push(...(await slotsForDate("subjectgroup", g._id.toString(), date)));
    }
  } else {
    // FULL: union of the child's Section slots + their SubjectGroup slots.
    slotDocs.push(...(await slotsForDate("section", student.sectionId.toString(), date)));
    for (const g of groups) {
      slotDocs.push(...(await slotsForDate("subjectgroup", g._id.toString(), date)));
    }
  }

  const cls = await Class.findById(student.classId).lean();
  const times = cls ? await periodTimesFor(cls.level, date) : new Map<number, { startHHMM: string; endHHMM: string }>();

  // Build the narrow guardian shape FRESH (D-#69: never spread a staff slot —
  // teacherId/roomId/cover must not even exist as keys).
  const slots: GuardianSlot[] = slotDocs
    .filter((s) => !s.isBreak)
    .map((s) => ({
      subject: s.subject,
      // Class 6 names the papers (বাংলা প্রথম পত্র …; YC-3, D-#1481).
      subjectLabelBn: subjectLabel(s.subject, cls?.level),
      periodNumber: s.periodNumber,
      startHHMM: times.get(s.periodNumber)?.startHHMM ?? null,
      endHHMM: times.get(s.periodNumber)?.endHHMM ?? null,
    }))
    .sort((a, b) => a.periodNumber - b.periodNumber);

  return { ...base, slots };
}

// ---------------------------------------------------------------------------
// childRoutineRange (GP-9, D-#506) — the SAME resolved day as `childRoutine`, for
// a whole window, in a FIXED number of queries.
//
// Why it exists: the homework screen has to name the subjects that had a period on
// a day in order to say "this one never declared anything". Calling `childRoutine`
// once per day would cost ~6 queries × 14 days — precisely the fan-out D-#476
// removed from the class-notes screen. So the day loop here reads nothing: every
// collection is loaded once for the window and the per-day work is pure.
// ---------------------------------------------------------------------------

/** Every active HolidayException overlapping the window, in one query. */
async function holidaysForRange(from: Date, to: Date) {

  const { start } = dayBounds(from);
  const { end } = dayBounds(to);
  return HolidayException.find({
    active: true,
    fromDate: { $lte: end },
    toDate: { $gte: start },
  }).lean();
}

/** period → clock times, for EVERY season, so a window that crosses a schedule
 *  window (Ramadan → regular) still costs two queries rather than two per day. */
async function periodTimesBySeasonFor(
  classLevel: number,
): Promise<{
  windows: IScheduleWindow[];
  gridBySeason: Map<string, IPeriodGrid>;
}> {
  const windows = (await ScheduleWindow.find({ active: true }).lean()) as unknown as IScheduleWindow[];
  const grids = (await PeriodGrid.find({
    classLevels: classLevel,
    active: true,
  }).lean()) as unknown as IPeriodGrid[];
  return { windows, gridBySeason: new Map(grids.map((g) => [g.season, g])) };
}

export async function childRoutineRange(
  studentId: string,
  from: Date,
  to: Date,
): Promise<GuardianRoutineDay[]> {
  assertGuardianRange(from, to);
  const student = await requireStudent(studentId);
  const history = await groupHistoryOf(studentId);
  const groups = history.all;

  // Every slot of every unit the child belongs to, ONCE. The per-day filter below
  // re-applies exactly what `slotsForDate` asks the database for — dayOfWeek plus
  // the day-granular effective window (`isLiveOn`, D-#502) — so a slot created or
  // retired mid-window lands on the right days and no others.
  const units: Array<{ groupType: "section" | "subjectgroup"; groupId: string; track?: string }> = [
    { groupType: "section", groupId: student.sectionId.toString() },
    ...groups.map((g) => ({
      groupType: "subjectgroup" as const,
      groupId: g._id.toString(),
      track: g.track,
    })),
  ];
  const slotDocs = (await RoutineSlot.find({
    active: true,
    $or: units.map((u) => ({ groupType: u.groupType, groupId: u.groupId })),
  }).lean()) as unknown as Array<{
    groupType: string;
    groupId: unknown;
    dayOfWeek: string;
    subject: RoutineSubject;
    periodNumber: number;
    isBreak?: boolean;
    effectiveFrom: Date;
    effectiveTo?: Date | null;
  }>;
  const holidays = await holidaysForRange(from, to);
  const openOn = holidays.length ? await openingsBetween(localDayKey(from), localDayKey(to)) : () => [];
  const cls = await Class.findById(student.classId).lean();
  const { windows, gridBySeason } = cls
    ? await periodTimesBySeasonFor(cls.level)
    : { windows: [] as IScheduleWindow[], gridBySeason: new Map<string, IPeriodGrid>() };
  /** Clock times, computed once per season + day-start + grid revision in the window. */
  const timesByKey = new Map<string, Map<number, { startHHMM: string; endHHMM: string }>>();

  const out: GuardianRoutineDay[] = [];
  const cursor = dayBounds(from).start;
  const last = dayBounds(to).start.getTime();
  for (let t = cursor.getTime(); t <= last; ) {
    const date = new Date(t);
    const { start, end } = dayBounds(date);
    const holiday =
      holidays.find(
        (h) => new Date(h.fromDate).getTime() <= end.getTime() && new Date(h.toDate).getTime() >= start.getTime(),
      ) ?? null;
    const dayType = dayTypeFor(date, holiday !== null);
    const day: GuardianRoutineDay = {
      dateKey: localDayKey(date),
      dayType,
      dayTypeLabelBn: DAY_TYPE_LABELS_BN[dayType],
      holidayNameBn: holiday ? holiday.nameBn : null,
      slots: [],
    };

    if (dayType !== "OFF" && dayType !== "HOLIDAY") {
      const dayOfWeek = DAYS_OF_WEEK[date.getDay()];
      // The child's groups of THIS day (YC-8); Saturday is Quran-group only (D-#50).
      const dayGroups = history.on(date);
      const dayGroupIds = new Set(dayGroups.map((g) => g._id.toString()));
      const quranGroupIds = new Set(dayGroups.filter((g) => g.track === "quran").map((g) => g._id.toString()));
      const win = windowFor(date, windows);
      const season = win ? win.season : "regular";
      const dayStartMinutes = win ? win.dayStartMinutes : 420;
      const grid = gridBySeason.get(season);
      const revision = grid ? revisionOn(grid, date) : undefined;
      const key = `${season}|${dayStartMinutes}|${revision ? new Date(revision.effectiveFrom).getTime() : "base"}`;
      let times = timesByKey.get(key);
      if (!times) {
        times = new Map<number, { startHHMM: string; endHHMM: string }>();
        if (grid) {
          for (const p of computePeriodTimes(dayStartMinutes, periodsOn(grid, date))) {
            times.set(p.number, { startHHMM: p.startHHMM, endHHMM: p.endHHMM });
          }
        }
        timesByKey.set(key, times);
      }
      day.slots = slotDocs
        .filter((s) => {
          if (s.isBreak) return false;
          if (s.dayOfWeek !== dayOfWeek) return false;
          if (!isLiveOn(s, date)) return false;
          // QURAN_ONLY Saturdays: the child's Quran group only, never the section.
          if (dayType === "QURAN_ONLY") {
            return s.groupType === "subjectgroup" && quranGroupIds.has(String(s.groupId));
          }
          return s.groupType !== "subjectgroup" || dayGroupIds.has(String(s.groupId));
        })
        // Built FRESH, never a spread of the slot document (D-#69) — a staff field
        // must not be able to ride along into a guardian payload.
        .map((s) => ({
          subject: s.subject,
          subjectLabelBn: subjectLabel(s.subject, cls?.level),
          periodNumber: s.periodNumber,
          startHHMM: times!.get(s.periodNumber)?.startHHMM ?? null,
          endHHMM: times!.get(s.periodNumber)?.endHHMM ?? null,
        }))
        .sort((a, b) => a.periodNumber - b.periodNumber);
    } else if (dayType === "HOLIDAY") {
      const quran = history.on(date).find((g) => g.track === "quran");
      const open = openOn(day.dateKey).find((g) => g.groupId === quran?._id.toString());
      if (open) {
        const first = slotDocs
          .filter(
            (s) =>
              !s.isBreak &&
              String(s.groupId) === open.groupId &&
              s.dayOfWeek === DAYS_OF_WEEK[date.getDay()] &&
              isLiveOn(s, date),
          )
          .sort((a, b) => a.periodNumber - b.periodNumber)[0];
        if (first) day.slots = [openBlock(open, first, cls?.level)];
      }
    }

    out.push(day);
    // Step by calendar day, not by +86.4e6 ms — a DST-shifting zone would drift.
    const next = new Date(date);
    next.setDate(next.getDate() + 1);
    t = next.getTime();
  }

  return out.sort((a, b) => b.dateKey.localeCompare(a.dateKey)); // newest day first
}

// ---------------------------------------------------------------------------
// childClassNotes (GP-1 §4.3) — published notes for the child's section + groups
// ---------------------------------------------------------------------------

export async function childClassNotes(studentId: string, date: Date): Promise<GuardianClassNote[]> {
  const student = await requireStudent(studentId);
  const groups = await groupsOf(studentId, date);

  const notes = [...(await classNotesForDate("section", student.sectionId.toString(), date))];
  for (const g of groups) {
    notes.push(...(await classNotesForDate("subjectgroup", g._id.toString(), date)));
  }
  return toGuardianClassNotes(notes);
}

/**
 * Shared shaping for both the single-day and the range read: batch-load the
 * period numbers, attachment names and homework items ONCE for whatever set of
 * notes it is handed. Extracted at D-#476 so the range query costs the same
 * three batched lookups a single day always did.
 */
async function toGuardianClassNotes(notes: IClassNote[]): Promise<GuardianClassNote[]> {
  if (notes.length === 0) return [];

  const slotIds = [...new Set(notes.map((n) => n.slotId.toString()))];
  const slots = await RoutineSlot.find({ _id: { $in: slotIds } }).lean();
  const periodBySlot = new Map(slots.map((s) => [s._id.toString(), s.periodNumber]));

  // Attachment names/mimes in ONE batched load (the admin list uses the same shape).
  const fileIds = [...new Set(notes.flatMap((n) => (n.attachmentIds ?? []).map((a) => a.toString())))];
  const files =
    fileIds.length > 0
      ? await StoredFile.find({ _id: { $in: fileIds } }).select("originalName mime").lean()
      : [];
  const fileById = new Map(files.map((f) => [f._id.toString(), f]));

  const hwIds = [
    ...new Set(notes.filter((n) => n.homeworkItemId).map((n) => n.homeworkItemId!.toString())),
  ];
  const items =
    hwIds.length > 0
      ? ((await HomeworkItem.find({ _id: { $in: hwIds } }).lean()) as unknown as IHomeworkItem[])
      : [];
  const itemById = new Map(items.map((i) => [i._id.toString(), i]));


  return notes.map((n) => {
    const item = n.homeworkItemId ? itemById.get(n.homeworkItemId.toString()) : undefined;
    const subject = n.subject as RoutineSubject;
    return {
      subject,
      subjectLabelBn: ROUTINE_SUBJECT_LABELS_BN[subject] ?? n.subject,
      periodNumber: periodBySlot.get(n.slotId.toString()) ?? null,
      taughtSummaryBn: n.taughtSummaryBn,
      homework: item
        ? {
            hwId: item.hwId,
            subject: item.subject,
            subjectLabelBn: HW_SUBJECT_LABELS_BN[item.subject] ?? item.subject,
            qCount: item.qCount ?? null,
            timeDecl: item.timeDecl,
            description: item.description ?? null,
          }
        : null,
      attachments: (n.attachmentIds ?? []).map((a) => {
        const f = fileById.get(a.toString());
        return { id: a.toString(), name: f?.originalName ?? "file", mime: f?.mime ?? "" };
      }),
    };
  });
}

// ---------------------------------------------------------------------------
// childClassNotesRange (D-#476) — the SAME notes over a window, grouped per day.
// The history screen used to fan out one childClassNotes call per day, which is
// why it could only ever afford a week; this returns the whole window in one
// round-trip so the guardian can page back through the term.
// ---------------------------------------------------------------------------

/** Longest window a guardian may ask for in one call. A term, not a year: it
 *  bounds the worst-case payload without ever being a limit a real parent hits
 *  (the app pages in 7-day steps). */
export const GUARDIAN_RANGE_MAX_DAYS = 92;

export interface GuardianClassNoteDay {
  dateKey: string;
  notes: GuardianClassNote[];
}

/** Local-calendar "YYYY-MM-DD" — matches `dayBounds`, which is what the notes
 *  were matched with, so a note can never land in the wrong day bucket. */
function localDayKey(d: Date): string {
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** Rejects an inverted or over-long window before it reaches the database. */
export function assertGuardianRange(from: Date, to: Date): void {
  if (from.getTime() > to.getTime()) throw new Error("from must not be after to");
  const days = Math.round((dayBounds(to).start.getTime() - dayBounds(from).start.getTime()) / 86_400_000) + 1;
  if (days > GUARDIAN_RANGE_MAX_DAYS) {
    throw new Error(`Range too wide: max ${GUARDIAN_RANGE_MAX_DAYS} days`);
  }
}

export async function childClassNotesRange(
  studentId: string,
  from: Date,
  to: Date,
): Promise<GuardianClassNoteDay[]> {
  assertGuardianRange(from, to);
  const student = await requireStudent(studentId);
  const history = await groupHistoryOf(studentId);

  // One query per group (a child has at most section + Quran + Arabic, more after a move), not one
  // per DAY — this is the whole point of the range read.
  const raw = [...(await classNotesForRange("section", student.sectionId.toString(), from, to))];
  for (const g of history.all) {
    const notes = await classNotesForRange("subjectgroup", g._id.toString(), from, to);
    // Only the notes of the days the child was in that group (YC-8).
    raw.push(...notes.filter((n) => history.on(new Date(n.date)).some((x) => x._id.toString() === g._id.toString())));
  }

  const shaped = await toGuardianClassNotes(raw);

  // Zip the shaped notes back onto their days — toGuardianClassNotes preserves
  // input order, so index i of the output is index i of `raw`.
  const byDay = new Map<string, GuardianClassNote[]>();
  raw.forEach((n, i) => {
    const key = localDayKey(new Date(n.date));
    const bucket = byDay.get(key);
    if (bucket) bucket.push(shaped[i]);
    else byDay.set(key, [shaped[i]]);
  });

  return [...byDay.entries()]
    .map(([dateKey, notes]) => ({
      dateKey,
      notes: notes.sort((a, b) => a.subject.localeCompare(b.subject)),
    }))
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey)); // newest day first
}

// ---------------------------------------------------------------------------
// childHomework (GP-1 §4.4) — FULL lifecycle, resubmission chain via hwId
// ---------------------------------------------------------------------------




export async function childHomework(
  studentId: string,
  from: Date,
  to: Date,
): Promise<GuardianHomeworkRecord[]> {
  const records = await HomeworkStudentRecord.find({ studentId }).lean();
  if (records.length === 0) return [];

  const itemIds = [...new Set(records.map((r) => r.hwItemId.toString()))];
  const items = (await HomeworkItem.find({
    _id: { $in: itemIds },
  }).lean()) as unknown as IHomeworkItem[];
  const itemById = new Map(items.map((i) => [i._id.toString(), i]));

  // The claim window, resolved ONCE for the whole page (D-#553) — the same
  // helper fileWorkClaim uses, so the button and the guard agree exactly.
  const now = new Date();
  const earliestClaimable = await earliestClaimableDueDate(now);

  // ONE query for every record's claim, not one per row — the D-#476 lesson.
  // Latest-first so the map keeps the most recent attempt per record.
  const claimRows = (await GuardianWorkClaim.find({
    recordId: { $in: records.map((r) => r._id) },
  })
    .sort({ claimedAt: -1 })
    .lean()) as unknown as Array<Record<string, any>>;
  const claimByRecord = new Map<string, Record<string, any>>();
  const attemptsByRecord = new Map<string, number>();
  for (const c of claimRows) {
    const key = c.recordId.toString();
    if (!claimByRecord.has(key)) claimByRecord.set(key, c);
    attemptsByRecord.set(key, (attemptsByRecord.get(key) ?? 0) + 1);
  }

  const { start } = dayBounds(from);
  const { end } = dayBounds(to);

  const out: GuardianHomeworkRecord[] = [];
  for (const r of records) {
    const item = itemById.get(r.hwItemId.toString());
    if (!item) continue;
    // D-#682: the day THIS RECORD reached the child, not the day the item was
    // declared. They differ exactly twice, and both are the cases that were
    // invisible: a resubmission (a new record on an old HW_ID, handed back when
    // the teacher marked the first attempt WRONG) and a re-delivery to a child
    // who was absent. Keying the parent's list on the item's date filed both
    // under the ORIGINAL declaration — out of the 7-day home window entirely,
    // or buried a fortnight back on the full screen — so families never saw the
    // work come home and the tracker chased them for not returning it.
    const givenStamp = lastStampAt(r.stateDates, "GIVEN");
    const given = new Date(givenStamp ?? item.dateGiven);
    if (given < start || given > end) continue;
    out.push({
      recordId: idStr(r._id),
      hwId: r.hwId,
      subject: item.subject,
      subjectLabelBn: HW_SUBJECT_LABELS_BN[item.subject] ?? item.subject,
      dateGiven: given.toISOString(),
      // When the item was first declared — kept so the card can still say which
      // declaration a resubmission descends from.
      itemDateGiven: new Date(item.dateGiven).toISOString(),
      // The child was absent at issue and the teacher handed it out later.
      redelivered: everReached(r.stateDates, "ABSENT_REDELIVER") && !!givenStamp,
      state: r.state,
      stateLabelBn: LIFECYCLE_STATE_LABELS_BN[r.state] ?? r.state,
      givenAt: lastStampAt(r.stateDates, "GIVEN"),
      dueDate: r.dueDate ? new Date(r.dueDate).toISOString() : null,
      submittedAt: lastStampAt(r.stateDates, "SUBMITTED"),
      checkedAt: lastStampAt(r.stateDates, "CHECKED"),
      returnedAt: lastStampAt(r.stateDates, "RETURNED"),
      chaseCount: r.chaseCount,
      result: r.result ?? null,
      resultLabelBn: r.result ? HW_RESULT_LABELS_BN[r.result] ?? null : null,
      earnedMarks: r.earnedMarks ?? null,
      availableMarks: r.availableMarks ?? null,
      description: item.description ?? null,
      qCount: item.qCount ?? null,
      timeDecl: item.timeDecl,
      resubOf: r.resubOf ? idStr(r.resubOf) : null,
      topupFlag: r.topupFlag,
      topupQCount: r.topupQids?.length ?? 0,
      topupTimeMin: r.topupTime ?? null,
      // GP-A StoredFile refs — null when no file is attached.
      questionFileId: item.questionFileId ? item.questionFileId.toString() : null,
      answerFileId: r.answerFileId ? r.answerFileId.toString() : null,
      attachmentIds: (item.attachmentIds ?? []).map((id) => id.toString()),
      canClaim: workClaimEligible(r.state, claimByRecord.get(idStr(r._id)), attemptsByRecord.get(idStr(r._id)) ?? 0, r.dueDate, earliestClaimable, now),
      claimHoldBn: workClaimHoldNoteBn(r.dueDate, now),
      claim: workClaimViewOf2(claimByRecord.get(idStr(r._id)), attemptsByRecord.get(idStr(r._id)) ?? 0),
    });
  }

  // Newest day first; inside a day group by HW_ID. A resubmission no longer
  // sorts next to the attempt it replaces — since D-#682 it carries its OWN
  // hand-out date and belongs on the day it came home. The tie-break stays for
  // the case that still matters: two rows on the SAME day (GP-J5).
  out.sort(
    (a, b) =>
      b.dateGiven.localeCompare(a.dateGiven) ||
      a.hwId.localeCompare(b.hwId) ||
      (a.resubOf ? 1 : 0) - (b.resubOf ? 1 : 0),
  );
  return out;
}

// ---------------------------------------------------------------------------
// childHomeworkNilDays (D-#299) — the class's explicit "no homework today"
// declarations in a range, so a parent sees "deliberately none" instead of
// wondering whether the child is hiding something.
// ---------------------------------------------------------------------------

export interface GuardianHwNilDay {
  dateKey: string;
  subject: string;
  subjectLabelBn: string;
  reason: string;
}

export async function childHomeworkNilDays(
  studentId: string,
  fromKey: string,
  toKey: string,
): Promise<GuardianHwNilDay[]> {
  const student = (await Student.findById(studentId).select("sectionId").lean()) as {
    sectionId?: { toString(): string };
  } | null;
  if (!student?.sectionId) return [];
  // The child's OWN section: a split class (C4 Boys / Girls) declares "no homework" per
  // section, so a class-wide read would show a girl the boys' marker.
  const rows = await HomeworkNilDeclaration.find({
    sectionId: student.sectionId,
    dateKey: { $gte: fromKey, $lte: toKey },
  }).lean();
  return rows
    .map((r) => ({
      dateKey: r.dateKey,
      subject: r.subject,
      subjectLabelBn: HW_SUBJECT_LABELS_BN[r.subject] ?? r.subject,
      reason: r.reason,
    }))
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey) || a.subject.localeCompare(b.subject));
}

// ---------------------------------------------------------------------------
// childDayLoad (GP-1 §4.4) — base + top-up vs the LOCKED 120 (guardian-gated
// wrapper over getStudentDayLoad; NOT the staff tracker:read query)
// ---------------------------------------------------------------------------

export async function childDayLoad(studentId: string, date: Date): Promise<StudentDayLoadResult> {
  const student = await requireStudent(studentId);
  return getStudentDayLoad(student.classId.toString(), studentId, date);
}

// ---------------------------------------------------------------------------
// Guardian riders for attendance / fees / leave (GP-3+)
// ---------------------------------------------------------------------------

export async function childAttendanceHistory(
  studentId: string,
  fromKey: string,
  toKey: string,
): Promise<GuardianAttendanceHistory> {
  parseDateKey(fromKey);
  parseDateKey(toKey);
  const history = await studentAttendanceHistory(studentId, fromKey, toKey);
  return history;
}

/** null for a child whose fees have not started: no due, no prompt. Asked per child, so siblings are as usual. */
export async function childFeeDue(studentId: string): Promise<GuardianFeeDue | null> {
  const student = await requireStudent(studentId);
  if (student.feesNotStarted) return null;
  return {
    studentId,
    studentName: personName(student),
    guardianDue: await guardianDueFor(studentId),
  };
}

export async function childLeaveApplications(
  studentId: string,
  fromKey: string,
  toKey: string,
): Promise<GuardianLeaveApplication[]> {
  parseDateKey(fromKey);
  parseDateKey(toKey);
  const rows = await leaveApplicationsForStudent(studentId, fromKey, toKey);
  return rows.map((r) => ({
    id: r._id.toString(),
    studentId: r.studentId.toString(),
    fromKey: r.fromKey,
    toKey: r.toKey,
    reason: r.reason,
    submittedAt: new Date(r.submittedAt).toISOString(),
  }));
}

export async function submitGuardianLeaveApplication(
  studentId: string,
  fromKey: string,
  toKey: string,
  reason: string,
  actorId: string,
): Promise<GuardianLeaveApplication> {
  const app = await submitLeaveApplication(studentId, fromKey, toKey, reason, actorId);
  return {
    id: app._id.toString(),
    studentId: app.studentId.toString(),
    fromKey: app.fromKey,
    toKey: app.toKey,
    reason: app.reason,
    submittedAt: new Date(app.submittedAt).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// D-#472 — the child's UPCOMING class tests: what has been confirmed and sent to
// print, from today (Dhaka) up to and INCLUDING the exam day. The card disappears
// by itself the day after the exam — no cleanup job, no stale notice.
// ---------------------------------------------------------------------------

export interface ChildUpcomingClassTest {
  id: string;
  subject: string;
  subjectLabelBn: string;
  chapter: string | null;
  testNumber: number | null;
  examDate: string;
  totalMarks: number | null;
  durationMinutes: number | null;
  /** Whole days from today (Dhaka) to the exam; 0 = today. */
  daysAway: number;
}

export async function childUpcomingClassTests(studentId: string): Promise<ChildUpcomingClassTest[]> {
  const student = (await Student.findById(studentId).select("sectionId").lean()) as {
    sectionId?: { toString(): string };
  } | null;
  if (!student?.sectionId) return [];

  // Today's Dhaka day, as a UTC instant at its start — the same boundary the rest of
  // the tracker reads use, so "today's exam still shows" holds everywhere.
  const todayKey = dhakaDayKey(new Date());
  const todayStart = new Date(`${todayKey}T00:00:00.000Z`);

  const tests = (await ClassTest.find({
    sectionId: student.sectionId,
    examDate: { $gte: todayStart },
    active: { $ne: false },
  })
    .sort({ examDate: 1 })
    .lean()) as unknown as Array<{
    _id: { toString(): string };
    subject: string;
    examDate: Date;
    totalMarks?: number;
    testNumber?: number;
    notes?: string;
  }>;
  if (tests.length === 0) return [];

  // chapter + duration live on the question REQUEST (the D-#472 single path), so join
  // them in rather than re-parsing the `notes` string createRequest composed.
  const reqs = (await ClassTestQuestionRequest.find({
    classTestId: { $in: tests.map((t) => t._id) },
  })
    .select("classTestId chapter durationMinutes testNumber")
    .lean()) as unknown as Array<{
    classTestId: { toString(): string };
    chapter?: string;
    durationMinutes?: number;
    testNumber?: number;
  }>;
  const byTest = new Map(reqs.map((r) => [r.classTestId.toString(), r]));

  return tests.map((t) => {
    const req = byTest.get(t._id.toString());
    const examKey = dhakaDayKey(new Date(t.examDate));
    return {
      id: t._id.toString(),
      subject: t.subject,
      subjectLabelBn: HW_SUBJECT_LABELS_BN[t.subject as HwSubject] ?? t.subject,
      chapter: req?.chapter ?? null,
      testNumber: req?.testNumber ?? t.testNumber ?? null,
      examDate: new Date(t.examDate).toISOString(),
      totalMarks: t.totalMarks ?? null,
      durationMinutes: req?.durationMinutes ?? null,
      daysAway: Math.round(
        (new Date(`${examKey}T00:00:00.000Z`).getTime() - todayStart.getTime()) / 86_400_000,
      ),
    };
  });
}
