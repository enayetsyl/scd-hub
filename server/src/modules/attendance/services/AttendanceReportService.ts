/**
 * AttendanceReportService (AT-5, D-#67; rolled up by D-#278) — the §8 reporting surface.
 *
 *   absenteeReport          — per class → per section: count + names + ROLL +
 *                             ID numbers (the external SMS sheet's replacement,
 *                             AT2.5; residential column dropped, D-#63).
 *   studentAttendanceHistory — one student's per-day record + % over a range.
 *   absentNoApplication     — the first-class "absent & no leave application"
 *                             state (AT3.2): absent dates with no covering
 *                             StudentLeaveApplication.
 *   unmarkedSections        — sections expected to be marked that aren't
 *                             (AT4.2's detection, surfaced as the §8 log).
 *
 * ROLL-UP (D-#278): capture happens per **attendance unit** — a Class 1–5 student's
 * Quran group, or a Nursery/KG student's section. Every read here resolves each
 * student to their unit and reads that unit's day record, then presents the result
 * in the SAME class → section shape callers have always received. The Quran group is
 * never a display axis; no caller sees a "group" concept.
 *
 * Identity-plane reads, RBAC'd at the resolver (manage = all; class teacher =
 * own section, §8/§11). NO corpus path (ADR-005).
 */
import { resolveDayType } from "../../routine/calendar";
import { openGroupsOn, type OpenGroup } from "../../routine/services/ClassOpeningService";
import { isPausedOn } from "../../academic-pause/services/AcademicPauseService";
import { parseDateKey } from "../dates";
import { StudentAttendanceDay, type IStudentAttendanceDay } from "../models/StudentAttendanceDay";
import { StudentLeaveApplication, type IStudentLeaveApplication } from "../models/StudentLeaveApplication";
import { Section } from "../../foundation/models/Section";
import { Class } from "../../foundation/models/Class";
import { Student } from "../../foundation/models/Student";
import { User } from "../../foundation/models/User";
import { applicationCovers } from "./LeaveApplicationService";
import { markerForUnit, AttendanceError } from "./StudentAttendanceService";
import { resolveUnits, studentLitesOn, unitKey, unitTimeline, type AttendanceUnit, type StudentLite, type UnitTimeline } from "../attendanceUnit";
import { examUnitStatusFn } from "../examDayStatus";
import { enrolmentsInUse, placementSpans, spanOn, spansByStudent } from "../../foundation/services/EnrolmentService";
import { SubjectGroup } from "../../routine/models/SubjectGroup";
import { currentYearSectionFilter } from "../../foundation/services/currentYear";

// ---------------------------------------------------------------------------
// Shared: day-record ⇄ unit plumbing
// ---------------------------------------------------------------------------

type DayLike = Pick<IStudentAttendanceDay, "dateKey"> & {
  sectionId?: { toString(): string } | null;
  subjectGroupId?: { toString(): string } | null;
  absentStudentIds: Array<{ toString(): string }>;
};

/** The unit a stored day record belongs to (§7 shaping: exactly one id is set). */
const unitKeyOfDay = (d: DayLike): string =>
  d.sectionId ? `section:${d.sectionId.toString()}` : `subjectgroup:${d.subjectGroupId!.toString()}`;

const toLite = (s: {
  _id: { toString(): string };
  sectionId: { toString(): string };
  classId: { toString(): string };
}): StudentLite => ({
  id: s._id.toString(),
  sectionId: s.sectionId.toString(),
  classId: s.classId.toString(),
});

type PlacedStudent = {
  _id: { toString(): string };
  name: string;
  nameBn?: string | null;
  rollNumber?: string | null;
  schoolId: string;
  sectionId: { toString(): string };
  classId: { toString(): string };
};

/**
 * YC-2 (D-#1461): the children placed on `dateKey` with their identity fields, their
 * class / section being THAT DAY's (the enrolment covering it; a child with no
 * enrolment at all keeps today's pointer). Before the year change this is exactly
 * `Student.find({ active: true, ... })`.
 */
async function studentsPlacedOn(
  dateKey: string,
  filter: { sectionIds?: string[] } = {},
): Promise<PlacedStudent[]> {
  const lites = await studentLitesOn(dateKey, filter);
  if (lites.length === 0) return [];
  const docs = (await Student.find({ _id: { $in: lites.map((l) => l.id) } })
    .select("_id name nameBn rollNumber schoolId")
    .lean()) as unknown as Array<Omit<PlacedStudent, "sectionId" | "classId">>;
  const byId = new Map(docs.map((d) => [d._id.toString(), d]));
  return lites.flatMap((l) => {
    const d = byId.get(l.id);
    return d ? [{ ...d, sectionId: l.sectionId, classId: l.classId }] : [];
  });
}

/** Mongo `$or` selecting every day record belonging to any of `units`. */
const unitsQuery = (units: AttendanceUnit[]): Record<string, unknown>[] =>
  units.map((u) => (u.unitType === "section" ? { sectionId: u.unitId } : { subjectGroupId: u.unitId }));

// ---------------------------------------------------------------------------
// Absentee report (AT2.5 / §8 rows 1–2)
// ---------------------------------------------------------------------------

export interface AbsenteeEntry {
  studentId: string;
  name: string;
  nameBn: string | null;
  rollNumber: string | null;
  schoolId: string;
  leaveCovered: boolean;
}

export interface SectionAbsentees {
  sectionId: string;
  sectionCode: string;
  sectionNameBn: string;
  absentCount: number;
  /** D-#872: covered-and-present in THIS section — a split class (বালক / বালিকা)
   *  reads each half's present/absent pair, not only the class total. */
  presentCount: number;
  absentees: AbsenteeEntry[];
}

export interface ClassAbsentees {
  classId: string;
  classLevel: number;
  classNameBn: string;
  absentCount: number;
  /** D-#318: covered-and-present count — shown beside the absent badge. */
  presentCount: number;
  sections: SectionAbsentees[];
}

/**
 * Class → section absentee report for a date. Reads EVERY unit's day record for the
 * date, then attributes each absent student to their own class/section — so a Class 3
 * student marked absent by their Qaida Quran teacher lands in "Class 3 · ALL".
 * A section is listed once at least one of its students' units has been marked.
 */
export async function absenteeReport(dateKey: string): Promise<ClassAbsentees[]> {
  parseDateKey(dateKey);
  const days = (await StudentAttendanceDay.find({ dateKey }).lean()) as unknown as DayLike[];
  if (days.length === 0) return [];

  const markedUnits = new Set(days.map(unitKeyOfDay));
  const absentIds = new Set(days.flatMap((d) => d.absentStudentIds.map((id) => id.toString())));

  const students = (await enrolmentsInUse())
    ? await studentsPlacedOn(dateKey)
    : await Student.find({ active: true }).select("_id name nameBn rollNumber schoolId sectionId classId").lean();
  const lites = students.map(toLite);
  const units = await resolveUnits(lites, dateKey); // D-#292: legacy dates are section-shaped

  // Only students whose OWN unit was marked count as covered by this date's capture.
  const covered = students.filter((s) => {
    const u = units.get(s._id.toString());
    return u !== undefined && markedUnits.has(unitKey(u));
  });
  if (covered.length === 0) return [];

  const coveredAbsent = covered.filter((s) => absentIds.has(s._id.toString()));
  const apps = coveredAbsent.length
    ? await StudentLeaveApplication.find({
        studentId: { $in: coveredAbsent.map((s) => s._id) },
        fromKey: { $lte: dateKey },
        toKey: { $gte: dateKey },
      }).lean()
    : [];

  const sectionIds = [...new Set(covered.map((s) => s.sectionId.toString()))];
  const sections = await Section.find({ _id: { $in: sectionIds } }).lean();
  const classes = await Class.find({ _id: { $in: sections.map((s) => s.classId) } }).lean();
  const sectionById = new Map(sections.map((s) => [s._id.toString(), s]));
  const classById = new Map(classes.map((c) => [c._id.toString(), c]));

  // section → its covered absentees
  const absenteesBySection = new Map<string, AbsenteeEntry[]>();
  for (const sectionId of sectionIds) absenteesBySection.set(sectionId, []);
  for (const student of coveredAbsent) {
    const list = absenteesBySection.get(student.sectionId.toString());
    if (!list) continue;
    list.push({
      studentId: student._id.toString(),
      name: student.name,
      nameBn: student.nameBn ?? null,
      rollNumber: student.rollNumber ?? student.schoolId, // roll = ID (D-#80)
      schoolId: student.schoolId,
      leaveCovered: applicationCovers(apps, student._id.toString(), dateKey),
    });
  }

  // D-#318: covered-and-present per class — the badge next to "Absent".
  const presentByClass = new Map<string, number>();
  const presentBySection = new Map<string, number>(); // D-#872
  for (const s of covered) {
    if (absentIds.has(s._id.toString())) continue;
    const key = s.classId.toString();
    presentByClass.set(key, (presentByClass.get(key) ?? 0) + 1);
    const sk = s.sectionId.toString();
    presentBySection.set(sk, (presentBySection.get(sk) ?? 0) + 1);
  }

  const byClass = new Map<string, ClassAbsentees>();
  for (const sectionId of sectionIds) {
    const section = sectionById.get(sectionId);
    if (!section) continue;
    const cls = classById.get(section.classId.toString());
    if (!cls) continue;
    const classKey = cls._id.toString();
    let entry = byClass.get(classKey);
    if (!entry) {
      entry = {
        classId: classKey,
        classLevel: cls.level,
        classNameBn: cls.nameBn,
        absentCount: 0,
        presentCount: presentByClass.get(classKey) ?? 0,
        sections: [],
      };
      byClass.set(classKey, entry);
    }
    const absentees = (absenteesBySection.get(sectionId) ?? []).sort((a, b) =>
      (a.rollNumber ?? a.schoolId).localeCompare(b.rollNumber ?? b.schoolId, undefined, { numeric: true }),
    );
    entry.sections.push({
      sectionId,
      sectionCode: section.code,
      sectionNameBn: section.nameBn,
      absentCount: absentees.length,
      presentCount: presentBySection.get(sectionId) ?? 0,
      absentees,
    });
    entry.absentCount += absentees.length;
  }

  return [...byClass.values()]
    .map((c) => ({ ...c, sections: c.sections.sort((a, b) => a.sectionCode.localeCompare(b.sectionCode)) }))
    .sort((a, b) => a.classLevel - b.classLevel);
}

// ---------------------------------------------------------------------------
// Class presence snapshot (D-#279) — the Principal/Office Today dashboard row
// ---------------------------------------------------------------------------

export interface ClassPresence {
  classId: string;
  classLevel: number;
  classNameBn: string;
  /** Active students of the class whose attendance UNIT has been marked. */
  markedCount: number;
  presentCount: number;
  absentCount: number;
  /** Active students on the roster, marked or not. */
  totalCount: number;
  /** True once every student of the class has been captured (all their units marked). */
  complete: boolean;
}

type PresenceTally = Pick<
  ClassPresence,
  "markedCount" | "presentCount" | "absentCount" | "totalCount" | "complete"
>;

/**
 * The roll-up shared by the class and section presence reads: every active student,
 * resolved to their attendance unit for the date, tallied under `keyOf`.
 * `presentCount` counts only students whose unit was actually marked — an unmarked
 * Quran group is *pending*, never silently "present".
 */
async function presenceTallies(
  dateKey: string,
  keyOf: (s: { sectionId: { toString(): string }; classId: { toString(): string } }) => string,
): Promise<Map<string, PresenceTally>> {
  parseDateKey(dateKey);
  const [days, students] = await Promise.all([
    StudentAttendanceDay.find({ dateKey }).select("sectionId subjectGroupId absentStudentIds").lean() as unknown as Promise<DayLike[]>,
    (async () =>
      (await enrolmentsInUse())
        ? studentsPlacedOn(dateKey)
        : Student.find({ active: true }).select("_id sectionId classId").lean())(),
  ]);
  const rows = new Map<string, PresenceTally>();
  if (students.length === 0) return rows;

  const markedUnits = new Set(days.map(unitKeyOfDay));
  const absentIds = new Set(days.flatMap((d) => d.absentStudentIds.map((id) => id.toString())));
  const units = await resolveUnits(students.map(toLite), dateKey); // D-#292

  for (const s of students) {
    const key = keyOf(s);
    let row = rows.get(key);
    if (!row) {
      row = { markedCount: 0, presentCount: 0, absentCount: 0, totalCount: 0, complete: true };
      rows.set(key, row);
    }
    row.totalCount += 1;
    const unit = units.get(s._id.toString());
    if (!unit || !markedUnits.has(unitKey(unit))) {
      row.complete = false; // this child's first class hasn't reported yet
      continue;
    }
    row.markedCount += 1;
    if (absentIds.has(s._id.toString())) row.absentCount += 1;
    else row.presentCount += 1;
  }
  return rows;
}

/**
 * Per-class present/absent counts for a date, rolled up from every attendance unit
 * (D-#278/#279).
 */
export async function classPresenceForDate(dateKey: string): Promise<ClassPresence[]> {
  const tallies = await presenceTallies(dateKey, (s) => s.classId.toString());
  if (tallies.size === 0) return [];

  const classes = await Class.find({ _id: { $in: [...tallies.keys()] } })
    .select("level nameBn")
    .lean();

  return classes
    .filter((cls) => tallies.has(cls._id.toString()))
    .map((cls) => ({
      classId: cls._id.toString(),
      classLevel: cls.level,
      classNameBn: cls.nameBn,
      ...tallies.get(cls._id.toString())!,
    }))
    .sort((a, b) => a.classLevel - b.classLevel);
}

export interface SectionPresence extends PresenceTally {
  sectionId: string;
}

/**
 * Per-SECTION present/absent counts for a date — the same roll-up as
 * `classPresenceForDate`, keyed by each student's CURRENT section. A per-present
 * print for one section of a split class (C4/C5 বালক/বালিকা from 2026-10-01) must
 * count that section alone; the class count prints for both. Only sections holding
 * active students appear.
 */
export async function sectionPresenceForDate(dateKey: string): Promise<SectionPresence[]> {
  const tallies = await presenceTallies(dateKey, (s) => s.sectionId.toString());
  return [...tallies].map(([sectionId, t]) => ({ sectionId, ...t }));
}

// ---------------------------------------------------------------------------
// D-#318 — a TEACHER's own sections for a date (brief counts + absentee names)
// ---------------------------------------------------------------------------

export interface SectionAttendance {
  sectionId: string;
  sectionNameBn: string;
  classLevel: number;
  presentCount: number;
  absentCount: number;
  totalCount: number;
  /** True once every student of the section has been captured (all units marked). */
  complete: boolean;
  absentees: AbsenteeEntry[];
}

/**
 * Per-SECTION counts + absentee names for a date, restricted to the given
 * sections — the teacher-facing read (D-#318). The caller derives the section
 * set from the teacher's OWN scopes (resolver) — this never widens access:
 * a teacher sees exactly the sections they already read elsewhere.
 */
export async function sectionsAttendanceForDate(
  sectionIds: string[],
  dateKey: string,
): Promise<SectionAttendance[]> {
  parseDateKey(dateKey);
  if (sectionIds.length === 0) return [];
  const [days, students, sections] = await Promise.all([
    StudentAttendanceDay.find({ dateKey }).select("sectionId subjectGroupId absentStudentIds").lean() as unknown as Promise<DayLike[]>,
    (async () =>
      (await enrolmentsInUse())
        ? studentsPlacedOn(dateKey, { sectionIds })
        : Student.find({ sectionId: { $in: sectionIds }, active: true })
            .select("_id name nameBn rollNumber schoolId sectionId classId")
            .lean())(),
    Section.find({ _id: { $in: sectionIds } }).select("nameBn classId").lean(),
  ]);
  if (students.length === 0) return [];

  const markedUnits = new Set(days.map(unitKeyOfDay));
  const absentIds = new Set(days.flatMap((d) => d.absentStudentIds.map((id) => id.toString())));
  const units = await resolveUnits(students.map(toLite), dateKey);

  const classes = await Class.find({ _id: { $in: sections.map((s) => s.classId) } })
    .select("level")
    .lean();
  const levelOf = new Map(classes.map((c) => [c._id.toString(), c.level]));

  const coveredAbsent = students.filter((s) => {
    const u = units.get(s._id.toString());
    return u !== undefined && markedUnits.has(unitKey(u)) && absentIds.has(s._id.toString());
  });
  const apps = coveredAbsent.length
    ? await StudentLeaveApplication.find({
        studentId: { $in: coveredAbsent.map((s) => s._id) },
        fromKey: { $lte: dateKey },
        toKey: { $gte: dateKey },
      }).lean()
    : [];

  const rows = new Map<string, SectionAttendance>();
  for (const sec of sections) {
    rows.set(sec._id.toString(), {
      sectionId: sec._id.toString(),
      sectionNameBn: sec.nameBn,
      classLevel: levelOf.get(sec.classId.toString()) ?? 0,
      presentCount: 0,
      absentCount: 0,
      totalCount: 0,
      complete: true,
      absentees: [],
    });
  }
  for (const s of students) {
    const row = rows.get(s.sectionId.toString());
    if (!row) continue;
    row.totalCount += 1;
    const unit = units.get(s._id.toString());
    if (!unit || !markedUnits.has(unitKey(unit))) {
      row.complete = false;
      continue;
    }
    if (absentIds.has(s._id.toString())) {
      row.absentCount += 1;
      row.absentees.push({
        studentId: s._id.toString(),
        name: s.name,
        nameBn: s.nameBn ?? null,
        rollNumber: s.rollNumber ?? s.schoolId,
        schoolId: s.schoolId,
        leaveCovered: applicationCovers(apps, s._id.toString(), dateKey),
      });
    } else {
      row.presentCount += 1;
    }
  }
  for (const row of rows.values()) {
    row.absentees.sort((a, b) =>
      (a.rollNumber ?? a.schoolId).localeCompare(b.rollNumber ?? b.schoolId, undefined, { numeric: true }),
    );
  }
  return [...rows.values()].filter((r) => r.totalCount > 0).sort((a, b) => a.classLevel - b.classLevel);
}

// ---------------------------------------------------------------------------
// Single-student history (§8 row 3)
// ---------------------------------------------------------------------------

export interface StudentDayEntry {
  dateKey: string;
  absent: boolean;
  leaveCovered: boolean;
}

export interface StudentHistory {
  studentId: string;
  sectionId: string;
  days: StudentDayEntry[];
  markedDays: number;
  absentDays: number;
  /** Present days over marked days, 0–100. */
  presentPct: number;
}

/** Pure roll-up over the student's marked days (unit-tested directly). */
export function buildStudentHistory(
  studentId: string,
  sectionId: string,
  days: Array<Pick<IStudentAttendanceDay, "dateKey"> & { absentStudentIds: Array<{ toString(): string }> }>,
  applications: Array<Pick<IStudentLeaveApplication, "fromKey" | "toKey"> & { studentId: { toString(): string } }>,
): StudentHistory {
  const entries: StudentDayEntry[] = days
    .map((d) => {
      const absent = d.absentStudentIds.some((id) => id.toString() === studentId);
      return {
        dateKey: d.dateKey,
        absent,
        leaveCovered: absent && applicationCovers(applications, studentId, d.dateKey),
      };
    })
    .sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  const markedDays = entries.length;
  const absentDays = entries.filter((e) => e.absent).length;
  return {
    studentId,
    sectionId,
    days: entries,
    markedDays,
    absentDays,
    presentPct: markedDays === 0 ? 0 : Math.round(((markedDays - absentDays) / markedDays) * 100),
  };
}

/**
 * Per-day present/absent + % over a date range, read through the student's attendance
 * unit. Both the unit's records AND the student's section records are considered, then
 * de-duplicated per day preferring the unit OF THAT DAY — so a range spanning a group move
 * (YC-8) or the D-#278
 * cutover (Class 1–5 was section-captured before, Quran-group-captured after) reads
 * continuously with no backfill.
 */
export async function studentAttendanceHistory(
  studentId: string,
  fromKey: string,
  toKey: string,
): Promise<StudentHistory> {
  if (!(await enrolmentsInUse())) return studentAttendanceHistoryLive(studentId, fromKey, toKey);
  parseDateKey(fromKey);
  parseDateKey(toKey);
  const student = await Student.findById(studentId).lean();
  if (!student) throw new AttendanceError("Student not found");

  // YC-2 (D-#1461): each day reads the unit of the section the child sat in THAT day
  // (their enrolment; today's pointer only when they have no enrolment at all), and YC-8:
  // the Quran group of THAT day.
  const spans = await placementSpans({ studentIds: [studentId], includeInactive: true }, { from: fromKey, to: toKey });
  const days = await daysOfChild(spans, fromKey, toKey);
  const byDate = preferOwnUnit(days.records, (dateKey) => {
    const sp = spanOn(spans, dateKey);
    return sp ? days.timeline.unitOn({ id: studentId, sectionId: sp.sectionId, classId: sp.classId }, dateKey) : null;
  }, (dateKey) => spanOn(spans, dateKey)!.sectionId);

  const apps = await StudentLeaveApplication.find({
    studentId,
    fromKey: { $lte: toKey },
    toKey: { $gte: fromKey },
  }).lean();
  const last = spans.length ? spans[spans.length - 1].sectionId : student.sectionId.toString();
  return buildStudentHistory(studentId, last, [...byDate.values()], apps);
}

/** Pre-YC-2 history: today's unit and section (no enrolment rows in use). */
async function studentAttendanceHistoryLive(
  studentId: string,
  fromKey: string,
  toKey: string,
): Promise<StudentHistory> {
  parseDateKey(fromKey);
  parseDateKey(toKey);
  const student = await Student.findById(studentId).lean();
  if (!student) throw new AttendanceError("Student not found");

  const lite = toLite(student);
  const days = await daysOfChild([{ studentId, sectionId: lite.sectionId, classId: lite.classId }], fromKey, toKey);
  const byDate = preferOwnUnit(days.records, (dateKey) => days.timeline.unitOn(lite, dateKey), () => lite.sectionId);

  const apps = await StudentLeaveApplication.find({
    studentId,
    fromKey: { $lte: toKey },
    toKey: { $gte: fromKey },
  }).lean();
  return buildStudentHistory(studentId, student.sectionId.toString(), [...byDate.values()], apps);
}

/** The records of every unit one child could have been captured in over the range. */
async function daysOfChild(
  places: Array<{ studentId: string; sectionId: string; classId: string }>,
  fromKey: string,
  toKey: string,
): Promise<{ records: DayLike[]; timeline: UnitTimeline }> {
  const lites = places.map((p) => ({ id: p.studentId, sectionId: p.sectionId, classId: p.classId }));
  const timeline = await unitTimeline(lites);
  const lookup = [...new Map(lites.flatMap((l) => timeline.unitsOf(l)).map((u) => [unitKey(u), u])).values()];
  const records = lookup.length
    ? ((await StudentAttendanceDay.find({
        $or: unitsQuery(lookup),
        dateKey: { $gte: fromKey, $lte: toKey },
      }).lean()) as unknown as DayLike[])
    : [];
  return { records, timeline };
}

/** One record per date: the child's own unit of that date, else their section's (the D-#278
 *  cutover). `unitOn` null = not placed that day. */
function preferOwnUnit(
  records: DayLike[],
  unitOn: (dateKey: string) => AttendanceUnit | null,
  sectionOn: (dateKey: string) => string,
): Map<string, DayLike> {
  const byDate = new Map<string, DayLike>();
  for (const d of records) {
    const own = unitOn(d.dateKey);
    if (!own) continue;
    const k = unitKeyOfDay(d);
    const isOwn = k === unitKey(own);
    if (!isOwn && k !== unitKey({ unitType: "section", unitId: sectionOn(d.dateKey) })) continue;
    if (!byDate.has(d.dateKey) || isOwn) byDate.set(d.dateKey, d);
  }
  return byDate;
}

// ---------------------------------------------------------------------------
// Absent & no application (AT3.2 / §8 row 4)
// ---------------------------------------------------------------------------

export interface AbsentNoApplicationEntry {
  studentId: string;
  name: string;
  nameBn: string | null;
  rollNumber: string | null;
  schoolId: string;
  sectionId: string;
  dateKeys: string[];
}

/** Absent dates with NO covering leave application, per student. Scope to one
 *  section (class teacher) or all (manage) via `sectionId`. Reads each student
 *  through their attendance unit; the payload stays section-shaped. */
export async function absentNoApplication(
  sectionId: string | null,
  fromKey: string,
  toKey: string,
): Promise<AbsentNoApplicationEntry[]> {
  if (!(await enrolmentsInUse())) return absentNoApplicationLive(sectionId, fromKey, toKey);
  parseDateKey(fromKey);
  parseDateKey(toKey);

  // YC-2 (D-#1461): who sat in the section (or the school) on each day of the range -
  // the enrolment spans; a child with no enrolment at all keeps today's pointer.
  const spans = await placementSpans(sectionId ? { sectionIds: [sectionId] } : {}, { from: fromKey, to: toKey });
  if (spans.length === 0) return [];
  const spansOf = spansByStudent(spans);
  const students = (await Student.find({ _id: { $in: [...spansOf.keys()] } })
    .select("_id name nameBn rollNumber schoolId")
    .lean()) as unknown as Array<Omit<PlacedStudent, "sectionId" | "classId">>;
  if (students.length === 0) return [];

  // Each child's unit per DATE (class / section from the span, Quran group of that day, YC-8).
  const spanLites = spans.map((sp) => ({ id: sp.studentId, sectionId: sp.sectionId, classId: sp.classId }));
  const timeline = await unitTimeline(spanLites);
  const inScope = new Set(students.map((s) => s._id.toString()));
  // Query BOTH shapes (the history approach): a range straddling the D-#292 cutover
  // has pre-cutover days stored under the students' SECTIONS, not their Quran groups.
  const legacySectionUnits: AttendanceUnit[] = [...new Set(spans.map((s) => s.sectionId))].map((id) => ({
    unitType: "section",
    unitId: id,
  }));
  const distinctUnits = [
    ...new Map([...spanLites.flatMap((l) => timeline.unitsOf(l)), ...legacySectionUnits].map((u) => [unitKey(u), u])).values(),
  ];

  const days = (await StudentAttendanceDay.find({
    $or: unitsQuery(distinctUnits),
    dateKey: { $gte: fromKey, $lte: toKey },
  }).lean()) as unknown as DayLike[];
  if (days.length === 0) return [];

  const absentIds = [
    ...new Set(
      days.flatMap((d) => d.absentStudentIds.map((id) => id.toString())).filter((id) => inScope.has(id)),
    ),
  ];
  if (absentIds.length === 0) return [];

  const apps = await StudentLeaveApplication.find({
    studentId: { $in: absentIds },
    fromKey: { $lte: toKey },
    toKey: { $gte: fromKey },
  }).lean();

  const datesByStudent = new Map<string, string[]>();
  for (const day of days) {
    const dayUnit = unitKeyOfDay(day);
    for (const id of day.absentStudentIds) {
      const sid = id.toString();
      if (!inScope.has(sid)) continue;
      // Only count a student in the record of their OWN unit - of the span that day.
      const sp = spanOn(spansOf.get(sid) ?? [], day.dateKey);
      const own = sp ? timeline.unitOn({ id: sid, sectionId: sp.sectionId, classId: sp.classId }, day.dateKey) : undefined;
      if (!own || unitKey(own) !== dayUnit) continue;
      if (applicationCovers(apps, sid, day.dateKey)) continue;
      const list = datesByStudent.get(sid);
      if (list) list.push(day.dateKey);
      else datesByStudent.set(sid, [day.dateKey]);
    }
  }
  if (datesByStudent.size === 0) return [];

  return students
    .filter((s) => datesByStudent.has(s._id.toString()))
    .map((s) => {
      const own = spansOf.get(s._id.toString()) ?? [];
      return {
        studentId: s._id.toString(),
        name: s.name,
        nameBn: s.nameBn ?? null,
        rollNumber: s.rollNumber ?? s.schoolId, // roll = ID (D-#80)
        schoolId: s.schoolId,
        sectionId: own[own.length - 1].sectionId,
        dateKeys: (datesByStudent.get(s._id.toString()) ?? []).sort(),
      };
    })
    .sort((a, b) => b.dateKeys.length - a.dateKeys.length || a.name.localeCompare(b.name));
}

/** Pre-YC-2 absent-without-application: today's section and unit. */
async function absentNoApplicationLive(
  sectionId: string | null,
  fromKey: string,
  toKey: string,
): Promise<AbsentNoApplicationEntry[]> {
  parseDateKey(fromKey);
  parseDateKey(toKey);

  const students = await Student.find({ active: true, ...(sectionId ? { sectionId } : {}) })
    .select("_id name nameBn rollNumber schoolId sectionId classId")
    .lean();
  if (students.length === 0) return [];

  const lites = students.map(toLite);
  const timeline = await unitTimeline(lites);
  const liteById = new Map(lites.map((l) => [l.id, l]));
  const inScope = new Set(students.map((s) => s._id.toString()));
  // Query BOTH shapes (the history approach): a range straddling the D-#292 cutover
  // has pre-cutover days stored under the students' SECTIONS, not their Quran groups.
  const legacySectionUnits: AttendanceUnit[] = [
    ...new Set(students.map((s) => s.sectionId.toString())),
  ].map((id) => ({ unitType: "section", unitId: id }));
  const distinctUnits = [
    ...new Map([...lites.flatMap((l) => timeline.unitsOf(l)), ...legacySectionUnits].map((u) => [unitKey(u), u])).values(),
  ];

  const days = (await StudentAttendanceDay.find({
    $or: unitsQuery(distinctUnits),
    dateKey: { $gte: fromKey, $lte: toKey },
  }).lean()) as unknown as DayLike[];
  if (days.length === 0) return [];

  const absentIds = [
    ...new Set(
      days.flatMap((d) => d.absentStudentIds.map((id) => id.toString())).filter((id) => inScope.has(id)),
    ),
  ];
  if (absentIds.length === 0) return [];

  const apps = await StudentLeaveApplication.find({
    studentId: { $in: absentIds },
    fromKey: { $lte: toKey },
    toKey: { $gte: fromKey },
  }).lean();

  const datesByStudent = new Map<string, string[]>();
  for (const day of days) {
    const dayUnit = unitKeyOfDay(day);
    for (const id of day.absentStudentIds) {
      const sid = id.toString();
      if (!inScope.has(sid)) continue;
      // Only count a student in the record of their OWN unit of that day.
      const own = timeline.unitOn(liteById.get(sid)!, day.dateKey);
      if (!own || unitKey(own) !== dayUnit) continue;
      if (applicationCovers(apps, sid, day.dateKey)) continue;
      const list = datesByStudent.get(sid);
      if (list) list.push(day.dateKey);
      else datesByStudent.set(sid, [day.dateKey]);
    }
  }
  if (datesByStudent.size === 0) return [];

  return students
    .filter((s) => datesByStudent.has(s._id.toString()))
    .map((s) => ({
      studentId: s._id.toString(),
      name: s.name,
      nameBn: s.nameBn ?? null,
      rollNumber: s.rollNumber ?? s.schoolId, // roll = ID (D-#80)
      schoolId: s.schoolId,
      sectionId: s.sectionId.toString(),
      dateKeys: (datesByStudent.get(s._id.toString()) ?? []).sort(),
    }))
    .sort((a, b) => b.dateKeys.length - a.dateKeys.length || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Unmarked-section log (AT4.2 detection / §8 row 6)
// ---------------------------------------------------------------------------

export interface UnmarkedSection {
  sectionId: string;
  sectionCode: string;
  sectionNameBn: string;
  classLevel: number;
  classNameBn: string;
  markerTeacherId: string | null;
  markerName: string | null;
  /** Every still-unmarked unit's marker for this section (D-#278) — a Class 1–5
   *  section is complete only when ALL Quran groups holding its students are marked,
   *  so the chase list may name several teachers. */
  pendingMarkerNames: string[];
  /** WHICH units are still missing — named. For a Class 1–5 section these are its Quran
   *  GROUPS (the thing the Office actually has to chase); for Nursery/KG it is the
   *  section itself. Naming only the class was useless: the Office could not tell which
   *  Quran teacher to chase (live-testing find). */
  pendingUnits: PendingUnit[];
}

export interface PendingUnit {
  unitType: string;
  unitId: string;
  /** The Quran group's name, or the section's class·section label. */
  label: string;
  markerTeacherId: string | null;
  markerName: string | null;
}

/**
 * Active sections still unmarked for the date — a section counts as unmarked while ANY
 * unit holding its students lacks a day record (D-#278). Empty on non-FULL days:
 * attendance isn't expected (AT4.1, D-#50).
 *
 * `withMarkers: false` (D-#751) skips the per-unit marker resolution — a sequential
 * 2–6 queries per pending unit — for callers that only count the sections (the
 * admin dashboard); `markerTeacherId`/`markerName` then come back null.
 */
export async function unmarkedSections(
  dateKey: string,
  opts: { withMarkers?: boolean } = {},
): Promise<UnmarkedSection[]> {
  const withMarkers = opts.withMarkers ?? true;
  const dayType = await resolveDayType(parseDateKey(dateKey));
  if (dayType !== "FULL") return [];
  if (await isPausedOn("STUDENT_ATTENDANCE", dateKey)) return []; // academic pause: attendance not expected

  const [sections, marked, students] = await Promise.all([
    Section.find({ active: true, ...(await currentYearSectionFilter()) }).lean(),
    StudentAttendanceDay.find({ dateKey }).select("sectionId subjectGroupId").lean(),
    Student.find({ active: true }).select("_id sectionId classId").lean(),
  ]);
  const markedUnits = new Set((marked as unknown as DayLike[]).map(unitKeyOfDay));
  const units = await resolveUnits(students.map(toLite), dateKey); // D-#292: legacy dates are section-shaped
  // D-#1709: a unit on an exam-period day (EXAM or NO_EXAM) is never chased for a teacher mark.
  const examStatusOf = await examUnitStatusFn(dateKey, { lites: students.map(toLite), units });

  // section → the distinct units its students are captured in
  const unitsBySection = new Map<string, Map<string, AttendanceUnit>>();
  for (const s of students) {
    const sid = s.sectionId.toString();
    const unit = units.get(s._id.toString());
    if (!unit) continue;
    let m = unitsBySection.get(sid);
    if (!m) {
      m = new Map();
      unitsBySection.set(sid, m);
    }
    m.set(unitKey(unit), unit);
  }

  const classes = await Class.find({ _id: { $in: sections.map((s) => s.classId) } }).lean();
  const classById = new Map(classes.map((c) => [c._id.toString(), c]));

  // Quran-group names, so the chase list can say WHICH group is missing — naming only
  // the class left the Office unable to tell which Quran teacher to chase.
  const groupIds = [
    ...new Set(
      [...unitsBySection.values()].flatMap((m) =>
        [...m.values()].filter((u) => u.unitType === "subjectgroup").map((u) => u.unitId),
      ),
    ),
  ];
  const groups = groupIds.length
    ? await SubjectGroup.find({ _id: { $in: groupIds } }).select("nameBn code").lean()
    : [];
  const groupNameById = new Map(groups.map((g) => [g._id.toString(), g.nameBn || g.code]));

  const out: UnmarkedSection[] = [];
  for (const section of sections) {
    const sid = section._id.toString();
    const sectionUnits = unitsBySection.get(sid);
    // A section with no active students has nothing to mark — never flag it, or it
    // would sit in the chase list forever with no way to clear it.
    if (!sectionUnits || sectionUnits.size === 0) continue;
    const stillPending = [...sectionUnits.values()].filter(
      (u) => !markedUnits.has(unitKey(u)) && examStatusOf(u) === "NONE",
    );
    if (stillPending.length === 0) continue;

    const cls = classById.get(section.classId.toString());
    const sectionLabel = cls?.nameBn ? `${cls.nameBn} — ${section.nameBn}` : section.nameBn;

    const pendingUnits: PendingUnit[] = [];
    for (const unit of stillPending) {
      const marker = withMarkers ? await markerForUnit(unit, dateKey) : { teacherId: null };
      const teacher = marker.teacherId ? await User.findById(marker.teacherId).select("name").lean() : null;
      pendingUnits.push({
        unitType: unit.unitType,
        unitId: unit.unitId,
        label:
          unit.unitType === "subjectgroup"
            ? groupNameById.get(unit.unitId) ?? unit.unitId
            : sectionLabel,
        markerTeacherId: marker.teacherId,
        markerName: teacher?.name ?? null,
      });
    }

    out.push({
      sectionId: sid,
      sectionCode: section.code,
      sectionNameBn: section.nameBn,
      classLevel: cls?.level ?? 0,
      classNameBn: cls?.nameBn ?? "",
      markerTeacherId: pendingUnits[0]?.markerTeacherId ?? null,
      markerName: pendingUnits[0]?.markerName ?? null,
      pendingMarkerNames: pendingUnits.map((u) => u.markerName).filter((n): n is string => n !== null),
      pendingUnits,
    });
  }
  return out.sort((a, b) => a.classLevel - b.classLevel || a.sectionCode.localeCompare(b.sectionCode));
}

/** The groups of a holiday's class opening that still have no day record, each in the
 *  shape the reminder engine reads from `unmarkedSections` (the unit id as `sectionId`). */
export async function unmarkedOpenGroups(
  dateKey: string,
  open: OpenGroup[],
): Promise<Array<Pick<UnmarkedSection, "sectionId" | "sectionNameBn" | "markerTeacherId">>> {
  const ids = open.map((g) => g.groupId);
  const [marked, groups, examStatusOf] = await Promise.all([
    StudentAttendanceDay.find({ dateKey, subjectGroupId: { $in: ids } }).select("subjectGroupId").lean(),
    SubjectGroup.find({ _id: { $in: ids } }).select("nameBn code").lean(),
    examUnitStatusFn(dateKey),
  ]);
  const markedUnits = new Set((marked as unknown as DayLike[]).map(unitKeyOfDay));
  const out = [];
  for (const group of groups) {
    const unit: AttendanceUnit = { unitType: "subjectgroup", unitId: group._id.toString() };
    if (markedUnits.has(unitKey(unit)) || examStatusOf(unit) !== "NONE") continue;
    const marker = await markerForUnit(unit, dateKey);
    out.push({ sectionId: unit.unitId, sectionNameBn: group.nameBn || group.code, markerTeacherId: marker.teacherId });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Admin unit list for a date (D-#292) — the Principal/Office mark/amend surface
// ---------------------------------------------------------------------------

export interface AdminUnitDay {
  unitType: string;
  unitId: string;
  /** The Quran group's name, or the class·section label (D-#292 legacy dates are all sections). */
  label: string;
  /** Class·section context line for group units (which sections its students span). */
  sublabel: string | null;
  marked: boolean;
  markerTeacherId: string | null;
  markerName: string | null;
  studentCount: number;
}

/**
 * EVERY populated attendance unit for a date with its marked state + marker —
 * the Principal/Office mark-any-class/any-day surface (D-#292). Date-aware: a
 * pre-cutover date lists SECTIONS (the shape attendance had then); marked units
 * are included (tap → amend), unlike `unmarkedSections` which chases gaps only.
 * A holiday lists only the groups a class opening opens.
 */
export async function attendanceUnitsForDate(dateKey: string): Promise<AdminUnitDay[]> {
  const dayType = await resolveDayType(parseDateKey(dateKey));
  const open = dayType === "HOLIDAY" ? await openGroupsOn(dateKey) : [];
  if (dayType !== "FULL" && open.length === 0) return [];
  const openKeys = new Set(open.map((g) => unitKey({ unitType: "subjectgroup", unitId: g.groupId })));

  const byEnrolment = await enrolmentsInUse();
  const [currentSections, marked, students] = await Promise.all([
    Section.find({ active: true, ...(await currentYearSectionFilter()) }).lean(),
    StudentAttendanceDay.find({ dateKey }).select("sectionId subjectGroupId").lean(),
    byEnrolment
      ? studentsPlacedOn(dateKey) // YC-2: a past day lists that day's sections
      : Student.find({ active: true }).select("_id sectionId classId").lean(),
  ]);
  // Labels for that day's sections too (a 2026 day after the year change).
  const have = new Set(currentSections.map((s) => s._id.toString()));
  const missing = byEnrolment
    ? [...new Set(students.map((s) => s.sectionId.toString()))].filter((id) => !have.has(id))
    : [];
  const sections = missing.length
    ? [...currentSections, ...(await Section.find({ _id: { $in: missing } }).lean())]
    : currentSections;
  const markedUnits = new Set((marked as unknown as DayLike[]).map(unitKeyOfDay));
  const units = await resolveUnits(students.map(toLite), dateKey);

  // Distinct populated units + which class·sections each spans + student counts.
  const byUnit = new Map<string, { unit: AttendanceUnit; sectionIds: Set<string>; count: number }>();
  for (const s of students) {
    const unit = units.get(s._id.toString());
    if (!unit) continue;
    const k = unitKey(unit);
    const entry = byUnit.get(k) ?? byUnit.set(k, { unit, sectionIds: new Set(), count: 0 }).get(k)!;
    entry.sectionIds.add(s.sectionId.toString());
    entry.count += 1;
  }

  const classes = await Class.find({ _id: { $in: sections.map((s) => s.classId) } }).lean();
  const classById = new Map(classes.map((c) => [c._id.toString(), c]));
  const sectionById = new Map(sections.map((s) => [s._id.toString(), s]));
  const sectionLabel = (sid: string): string => {
    const section = sectionById.get(sid);
    if (!section) return sid;
    const cls = classById.get(section.classId.toString());
    return cls?.nameBn ? `${cls.nameBn} — ${section.nameBn}` : section.nameBn;
  };

  const groupIds = [...byUnit.values()]
    .filter((e) => e.unit.unitType === "subjectgroup")
    .map((e) => e.unit.unitId);
  const groups = groupIds.length
    ? await SubjectGroup.find({ _id: { $in: groupIds } }).select("nameBn code").lean()
    : [];
  const groupNameById = new Map(groups.map((g) => [g._id.toString(), g.nameBn || g.code]));

  const out: AdminUnitDay[] = [];
  // D-#1709: a NO_EXAM day in the exam period takes no attendance, so the unit is off the Office list.
  // An EXAM day stays listed: its record comes from the exam and Office may still correct it.
  const examStatusOf = await examUnitStatusFn(dateKey, { lites: students.map(toLite), units });
  for (const { unit, sectionIds, count } of byUnit.values()) {
    if (examStatusOf(unit) === "NO_EXAM") continue;
    if (dayType === "HOLIDAY" && !openKeys.has(unitKey(unit))) continue;
    const marker = await markerForUnit(unit, dateKey);
    const teacher = marker.teacherId
      ? await User.findById(marker.teacherId).select("name").lean()
      : null;
    const spanned = [...sectionIds].map(sectionLabel).sort();
    out.push({
      unitType: unit.unitType,
      unitId: unit.unitId,
      label:
        unit.unitType === "subjectgroup"
          ? groupNameById.get(unit.unitId) ?? unit.unitId
          : sectionLabel(unit.unitId),
      sublabel: unit.unitType === "subjectgroup" ? spanned.join(" · ") : null,
      marked: markedUnits.has(unitKey(unit)),
      markerTeacherId: marker.teacherId,
      markerName: teacher?.name ?? null,
      studentCount: count,
    });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}
