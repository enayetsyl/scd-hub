/**
 * Attendance unit (AF-1..AF-4, D-#278) — WHERE a student's attendance is captured.
 *
 * Attendance is taken in the student's FIRST CLASS of the day, because that is where
 * they physically are at day-start. The first class differs by level (seed-routine.ts,
 * D-#48/#54/#56):
 *
 *   Class 1–5   → P1+P2 is the Quran double, scheduled on a CROSS-SECTION Quran
 *                 `SubjectGroup` (gender/level-split: Qaida/Najera/Hifz…). One section's
 *                 students span MANY Quran groups, so there is no single "first Quran
 *                 teacher per section" — capture is therefore PER QURAN GROUP.
 *   Nursery/KG  → every period (incl. their single Quran period) is on the SECTION's own
 *                 routine, so capture stays section-keyed; only the marker changes.
 *
 * So each student resolves to exactly ONE **attendance unit** per day:
 *   { subjectgroup, quranGroupId }  — Class 1–5 with a Quran membership
 *   { section, sectionId }          — Nursery/KG, or a 1–5 student with no Quran group
 *
 * `StudentAttendanceDay` already models this (`sectionId` XOR `subjectGroupId`, the §7
 * shaping) — one record per (unit, day). DISPLAY never exposes the group: reports roll
 * every unit's marks back up to class → section (see AttendanceReportService).
 *
 * Identity/operational plane (ADR-005) — no corpus path.
 */
import { Class } from "../foundation/models/Class";
import { Student } from "../foundation/models/Student";
import { groupMemberIdsOn, membershipOn, membershipTimeline } from "../routine/services/GroupMembershipService";
import { routineForDate } from "../routine/services/RoutineSlotService";
import { StaffCoverSlot } from "../hr/models/StaffCoverSlot";
import { dateKeyOf } from "./dates";
import { enrolmentsInUse, placementsOn, type PlacementFilter } from "../foundation/services/EnrolmentService";

export type UnitType = "section" | "subjectgroup";

export interface AttendanceUnit {
  unitType: UnitType;
  unitId: string;
}

/**
 * D-#292 — the first-class capture system (D-#278) went LIVE on prod 2026-07-13.
 * Dates BEFORE this resolve with the LEGACY shape: capture per SECTION (full
 * roster, no Quran-group split) and marker = admin assignment → class teacher
 * (no routine step) — so backdated attendance reads/writes/alerts attribute to
 * the teacher who was actually responsible back then, not retroactively to
 * today's first-period teacher.
 */
export const ATTENDANCE_UNIT_CUTOVER_KEY = "2026-07-13";

/** True for dates before the D-#278 go-live — resolve with the legacy shape. */
export const isLegacyAttendanceDate = (dateKey: string): boolean =>
  dateKey < ATTENDANCE_UNIT_CUTOVER_KEY;

/** Nursery = −1, KG = 0 (ROSTER_CLASS_LEVELS); Class 1–5 are ≥ 1. */
export const isNurseryKg = (level: number): boolean => level <= 0;

/** Stable key for map lookups / dedupe. */
export const unitKey = (u: AttendanceUnit): string => `${u.unitType}:${u.unitId}`;

export const sameUnit = (a: AttendanceUnit, b: AttendanceUnit): boolean =>
  a.unitType === b.unitType && a.unitId === b.unitId;

/** A student as far as unit resolution cares. */
export interface StudentLite {
  id: string;
  sectionId: string;
  classId: string;
}

const toLite = (s: {
  _id: { toString(): string };
  sectionId: { toString(): string };
  classId: { toString(): string };
}): StudentLite => ({
  id: s._id.toString(),
  sectionId: s.sectionId.toString(),
  classId: s.classId.toString(),
});

/** studentId → their Quran group id on `dateKey` (no dateKey = now). Batched. */
export async function quranGroupByStudent(studentIds: string[], dateKey?: string): Promise<Map<string, string>> {
  if (studentIds.length === 0) return new Map();
  return membershipOn(studentIds, "quran", dateKey);
}

/** classId → level, batched. */
async function levelsByClassId(classIds: string[]): Promise<Map<string, number>> {
  if (classIds.length === 0) return new Map();
  const classes = await Class.find({ _id: { $in: classIds } }).select("level").lean();
  return new Map(classes.map((c) => [c._id.toString(), c.level]));
}

/**
 * Resolve each student's attendance unit (AF2.1) — ONE batched pass, no per-student
 * DB hit. A 1–5 student with no Quran membership falls back to their section (D-#278
 * open-item default), so they are never unmarkable.
 *
 * `dateKey` (optional) makes the shape DATE-AWARE (D-#292): a pre-cutover date
 * resolves everyone to their SECTION — the shape attendance actually had then. It also
 * reads the Quran group the child was in ON that date (YC-8).
 */
export async function resolveUnits(
  students: StudentLite[],
  dateKey?: string,
): Promise<Map<string, AttendanceUnit>> {
  const out = new Map<string, AttendanceUnit>();
  if (students.length === 0) return out;
  if (dateKey && isLegacyAttendanceDate(dateKey)) {
    for (const s of students) out.set(s.id, { unitType: "section", unitId: s.sectionId });
    return out;
  }
  const [levelById, quranByStudent] = await Promise.all([
    levelsByClassId([...new Set(students.map((s) => s.classId))]),
    quranGroupByStudent(students.map((s) => s.id), dateKey),
  ]);
  for (const s of students) {
    const level = levelById.get(s.classId) ?? 0;
    const quranGroupId = quranByStudent.get(s.id);
    out.set(
      s.id,
      !isNurseryKg(level) && quranGroupId
        ? { unitType: "subjectgroup", unitId: quranGroupId }
        : { unitType: "section", unitId: s.sectionId },
    );
  }
  return out;
}

/** For readers that walk MANY dates: each child's unit per date, loaded once (YC-8).
 *  No legacy rule here - the D-#292 cutover stays the caller's. */
export interface UnitTimeline {
  unitOn(student: StudentLite, dateKey: string): AttendanceUnit;
  /** Every unit the child could have been captured in: the section + each Quran group ever. */
  unitsOf(student: StudentLite): AttendanceUnit[];
}

export async function unitTimeline(students: StudentLite[]): Promise<UnitTimeline> {
  const [levelById, timeline] = await Promise.all([
    levelsByClassId([...new Set(students.map((s) => s.classId))]),
    membershipTimeline([...new Set(students.map((s) => s.id))], "quran"),
  ]);
  const section = (s: StudentLite): AttendanceUnit => ({ unitType: "section", unitId: s.sectionId });
  const inGroups = (s: StudentLite) => !isNurseryKg(levelById.get(s.classId) ?? 0);
  return {
    unitOn: (s, dateKey) => {
      const m = inGroups(s) ? timeline.on(s.id, "quran", dateKey) : undefined;
      return m ? { unitType: "subjectgroup", unitId: m.groupId } : section(s);
    },
    unitsOf: (s) => [
      section(s),
      ...(inGroups(s)
        ? timeline.everGroupIds(s.id).map((unitId): AttendanceUnit => ({ unitType: "subjectgroup", unitId }))
        : []),
    ],
  };
}

/** `unitTimeline` for ids (today's section pointer, like `resolveUnitsForIds`). */
export async function unitTimelineForIds(
  studentIds: string[],
): Promise<(studentId: string, dateKey: string) => AttendanceUnit | undefined> {
  const students = studentIds.length
    ? (await Student.find({ _id: { $in: studentIds } }).select("_id sectionId classId").lean()).map(toLite)
    : [];
  const byId = new Map(students.map((s) => [s.id, s]));
  const timeline = await unitTimeline(students);
  return (studentId, dateKey) => {
    const s = byId.get(studentId);
    return s ? timeline.unitOn(s, dateKey) : undefined;
  };
}

/** Resolve units for a set of student ids (loads the students first). */
export async function resolveUnitsForIds(studentIds: string[], dateKey?: string): Promise<Map<string, AttendanceUnit>> {
  if (studentIds.length === 0) return new Map();
  const students = await Student.find({ _id: { $in: studentIds } })
    .select("_id sectionId classId")
    .lean();
  return resolveUnits(students.map(toLite), dateKey);
}

/** One student's unit (single-student paths: history, guardian). */
export async function unitForStudent(studentId: string): Promise<AttendanceUnit | null> {
  const units = await resolveUnitsForIds([studentId]);
  return units.get(studentId) ?? null;
}

/**
 * YC-2: the children placed on `dateKey` (enrolment of that date, else today's pointer
 * for a child with no enrolment at all) as unit-resolution lites, sorted by id.
 */
export async function studentLitesOn(dateKey: string, filter: PlacementFilter = {}): Promise<StudentLite[]> {
  const placed = await placementsOn(dateKey, filter);
  return [...placed.values()].map((p) => ({ id: p.studentId, sectionId: p.sectionId, classId: p.classId }));
}

/**
 * The ACTIVE students a unit is responsible for — the marker's roster and the
 * validation set for a write.
 *   subjectgroup → its Quran members
 *   section      → active students of the section
 * BOTH are then narrowed to the students whose RESOLVED unit is this unit, so the
 * roster is exactly the set the reports will read back from this unit's record:
 *   • a Nursery/KG child placed in a Quran group is captured in their SECTION, so
 *     they must not appear on (or be markable from) the group's roster — otherwise
 *     the group's marker could record an absence the roll-up would silently drop;
 *   • a Class 1–5 section's roster is only its Quran-group-less leftovers.
 */
export async function rosterForUnit(unit: AttendanceUnit, dateKey?: string): Promise<StudentLite[]> {
  // D-#292: a pre-cutover date is section-shaped — the section's FULL roster (no
  // Quran-group narrowing, so backfilled days can name any of its students);
  // a subjectgroup unit did not exist then and has nothing to mark.
  if (dateKey && isLegacyAttendanceDate(dateKey) && unit.unitType === "subjectgroup") return [];

  let lites: StudentLite[];
  if (dateKey && (await enrolmentsInUse())) {
    // YC-2 (D-#1461): a date reads WHO SAT WHERE THAT DAY - the enrolment covering it
    // (a child with no enrolment at all falls back to today's pointer). Before the
    // year change this equals the live roster; after it, a 2026 day keeps its 2026
    // children, so amending it still accepts them.
    if (unit.unitType === "subjectgroup") {
      const ids = await groupMemberIdsOn(unit.unitId, dateKey);
      if (ids.length === 0) return [];
      lites = await studentLitesOn(dateKey, { studentIds: ids });
    } else {
      lites = await studentLitesOn(dateKey, { sectionIds: [unit.unitId] });
    }
  } else if (unit.unitType === "subjectgroup") {
    const ids = await groupMemberIdsOn(unit.unitId, dateKey);
    if (ids.length === 0) return [];
    const students = await Student.find({ _id: { $in: ids }, active: true })
      .select("_id sectionId classId")
      .lean();
    lites = students.map(toLite);
  } else {
    const students = await Student.find({ sectionId: unit.unitId, active: true })
      .select("_id sectionId classId")
      .lean();
    lites = students.map(toLite);
  }
  const units = await resolveUnits(lites, dateKey);
  return lites.filter((s) => {
    const u = units.get(s.id);
    return u !== undefined && sameUnit(u, unit);
  });
}

// ---------------------------------------------------------------------------
// Routine-derived first-class teacher (cover-aware)
// ---------------------------------------------------------------------------

/** The covering teacher wins over the substantive one for that date (R4.4).
 *  Precedence: RoutineSubstitution (routine-module cover, already overlaid by
 *  routineForDate) → approved HR leave-cover (StaffCoverSlot) → the slot's own
 *  teacher. */
const effectiveTeacher = (
  s: {
    coverTeacherId: string | null;
    teacherId?: { toString(): string } | null;
  },
  hrCoverTeacherId: string | null,
): string | null =>
  s.coverTeacherId ?? hrCoverTeacherId ?? (s.teacherId ? s.teacherId.toString() : null);

/**
 * slotId → approved HR leave-cover teacher for `date` (StaffCoverSlot, PXG-1).
 * The HR leave flow records covers per (date, period) meeting WITHOUT writing a
 * RoutineSubstitution, so the marker must consult it too — otherwise a teacher
 * covering the first period never inherits the attendance duty and nobody can
 * mark the unit that day (prod finding, 2026-07-13). A Quran-group cover is
 * record-only (no proxy grant, D-#268) but still names the covering teacher.
 */
async function hrCoverTeacherBySlot(slotIds: string[], date: Date): Promise<Map<string, string>> {
  if (slotIds.length === 0) return new Map();
  const rows = await StaffCoverSlot.find({
    routineSlotId: { $in: slotIds },
    dateKey: dateKeyOf(date),
    status: "approved",
    finalCoverTeacherUserId: { $ne: null },
  })
    .select("routineSlotId finalCoverTeacherUserId")
    .lean();
  return new Map(rows.map((r) => [r.routineSlotId.toString(), r.finalCoverTeacherUserId!.toString()]));
}

interface OrderableSlot {
  _id: { toString(): string };
  periodNumber: number;
  effectiveFrom: Date;
}

/**
 * DETERMINISTIC first-slot order. `routineForDate` sorts by `periodNumber` alone, and
 * effective-dating lets two rows for the same (group, day, period) be live at once
 * (e.g. overlapping windows left by a routine edit). Mongo then breaks that tie
 * arbitrarily, so the "first class teacher" — and therefore the attendance marker and
 * its red alert — would flip between identical requests. Ties resolve to the NEWEST
 * effective slot (the later edit wins), then to the highest `_id`, so the marker is
 * stable across refreshes.
 */
export function compareSlotOrder(a: OrderableSlot, b: OrderableSlot): number {
  if (a.periodNumber !== b.periodNumber) return a.periodNumber - b.periodNumber;
  const byEffective = new Date(b.effectiveFrom).getTime() - new Date(a.effectiveFrom).getTime();
  if (byEffective !== 0) return byEffective;
  return b._id.toString().localeCompare(a._id.toString());
}

/**
 * Teacher of a Quran group's FIRST Quran period on a date (AF3.1) — the marker for
 * Class 1–5. Cover-overlaid by `routineForDate`, then deterministically ordered.
 */
export async function firstQuranSlotTeacher(groupId: string, date: Date): Promise<string | null> {
  const slots = (await routineForDate("subjectgroup", groupId, date)).slice().sort(compareSlotOrder);
  const hrCovers = await hrCoverTeacherBySlot(slots.map((s) => s._id.toString()), date);
  for (const s of slots) {
    if (s.isBreak || s.track !== "quran") continue;
    const teacher = effectiveTeacher(s, hrCovers.get(s._id.toString()) ?? null);
    if (teacher) return teacher;
  }
  return null;
}

/**
 * Teacher of a section's FIRST period on a date (AF1.1) — the marker for Nursery/KG
 * (whose period 1 is a general subject; their Quran period is P3/P5, so this is
 * deliberately "first period", not "first Quran period").
 */
export async function firstPeriodTeacher(sectionId: string, date: Date): Promise<string | null> {
  const slots = (await routineForDate("section", sectionId, date)).slice().sort(compareSlotOrder);
  const hrCovers = await hrCoverTeacherBySlot(slots.map((s) => s._id.toString()), date);
  for (const s of slots) {
    if (s.isBreak) continue;
    const teacher = effectiveTeacher(s, hrCovers.get(s._id.toString()) ?? null);
    if (teacher) return teacher;
  }
  return null;
}
