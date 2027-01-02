/**
 * Exam-day attendance status (owner 2 Dec 2026, D-#1709).
 *
 * Inside an exam's date range a class is either EXAM (its exam routine has a WRITTEN or ORAL slot
 * that day) or NO_EXAM. Attendance on an EXAM day comes from the exam itself (ExamAttendanceService),
 * on a NO_EXAM day it is not taken at all, so a teacher never marks either; outside every exam
 * period the status is NONE and attendance behaves as before.
 *
 * A unit's status folds its roster's classes: EXAM if any has an exam, NO_EXAM if every one of
 * them is NO_EXAM, NONE when the date is outside every exam period.
 *
 * Identity/operational plane (ADR-005) - no corpus path.
 */
import { Exam } from "../exams/models/Exam";
import { ExamRoutine } from "../exams/models/ExamRoutine";
import {
  unitKey,
  resolveUnits,
  rosterForUnit,
  studentLitesOn,
  type AttendanceUnit,
  type StudentLite,
} from "./attendanceUnit";

export type ExamDayStatus = "NONE" | "EXAM" | "NO_EXAM";

export const NO_EXAM_REFUSAL = "আজ এই শ্রেণির পরীক্ষা নেই — উপস্থিতি নেওয়া হবে না";
export const EXAM_DAY_REFUSAL = "আজ পরীক্ষার দিন — উপস্থিতি পরীক্ষা থেকে আপনা-আপনি নেওয়া হবে";

export interface ExamDayInfo {
  /** The date sits inside at least one exam's start..end range. */
  inPeriod: boolean;
  /** Classes with a routine slot (written or oral) on the date. */
  examClassIds: Set<string>;
}

const TTL_MS = 20_000;
const cache = new Map<string, { at: number; info: ExamDayInfo }>();

/** Drop the cached day info (tests, and after a routine edit if ever needed). */
export function resetExamDayCache(): void {
  cache.clear();
}

/** The day's exam facts: at most two small queries, cached for a few seconds. */
export async function examDayInfo(dateKey: string): Promise<ExamDayInfo> {
  const hit = cache.get(dateKey);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.info;
  const exams = await Exam.find({ startDateKey: { $lte: dateKey }, endDateKey: { $gte: dateKey } })
    .select("_id startDateKey endDateKey")
    .lean();
  const routines = exams.length
    ? await ExamRoutine.find({ examId: { $in: exams.map((e) => e._id) } })
        .select("examId slots")
        .lean()
    : [];
  const info = infoOn(dateKey, exams, routines);
  cache.set(dateKey, { at: Date.now(), info });
  return info;
}

type ExamLite = { _id: unknown; startDateKey?: string | null; endDateKey?: string | null };
type RoutineLite = { examId: unknown; slots?: Array<{ dateKey: string; classId: unknown }> | null };

/** PURE: one day's facts from the exams covering it and their routines. */
function infoOn(dateKey: string, exams: ExamLite[], routines: RoutineLite[]): ExamDayInfo {
  const info: ExamDayInfo = { inPeriod: false, examClassIds: new Set() };
  const byExam = new Map(exams.map((e) => [String(e._id), e]));
  for (const r of routines) {
    const exam = byExam.get(String(r.examId));
    if (!exam) continue;
    for (const s of r.slots ?? []) {
      // An exam whose routine has no slot inside its own period has no routine yet: ordinary days.
      if (s.dateKey >= (exam.startDateKey ?? "") && s.dateKey <= (exam.endDateKey ?? "")) info.inPeriod = true;
      if (s.dateKey === dateKey) info.examClassIds.add(String(s.classId));
    }
  }
  return info;
}

/** `examDayInfo` for every day of [fromKey, toKey] from at most two queries (not cached). */
export async function examDayInfoRange(fromKey: string, toKey: string): Promise<(dateKey: string) => ExamDayInfo> {
  const exams = await Exam.find({ startDateKey: { $lte: toKey }, endDateKey: { $gte: fromKey } })
    .select("_id startDateKey endDateKey")
    .lean();
  const routines = exams.length
    ? await ExamRoutine.find({ examId: { $in: exams.map((e) => e._id) } })
        .select("examId slots")
        .lean()
    : [];
  return (dateKey) =>
    infoOn(
      dateKey,
      exams.filter((e) => (e.startDateKey ?? "") <= dateKey && dateKey <= (e.endDateKey ?? "")),
      routines,
    );
}

/** PURE: the status of a set of classes on a day. */
export function statusOfClasses(info: ExamDayInfo, classIds: Iterable<string>): ExamDayStatus {
  if (!info.inPeriod) return "NONE";
  let any = false;
  for (const id of classIds) {
    any = true;
    if (info.examClassIds.has(id)) return "EXAM";
  }
  return any ? "NO_EXAM" : "NONE";
}

/** unitKey -> classIds of the students resolved into it. PURE. */
export function classIdsByUnit(
  lites: StudentLite[],
  units: Map<string, AttendanceUnit>,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const s of lites) {
    const u = units.get(s.id);
    if (!u) continue;
    const k = unitKey(u);
    const set = out.get(k) ?? out.set(k, new Set()).get(k)!;
    set.add(s.classId);
  }
  return out;
}

/**
 * A worklist's per-unit status function for ONE date. Loads the day's roster only when the date is
 * inside an exam period (an ordinary day costs the one cached info query). Pass `lites`/`units` when
 * the caller already resolved them, to avoid a second pass.
 */
export async function examUnitStatusFn(
  dateKey: string,
  given?: { lites: StudentLite[]; units: Map<string, AttendanceUnit> },
): Promise<(unit: AttendanceUnit) => ExamDayStatus> {
  const info = await examDayInfo(dateKey);
  if (!info.inPeriod) return () => "NONE";
  let lites = given?.lites;
  let units = given?.units;
  if (!lites || !units) {
    lites = await studentLitesOn(dateKey);
    units = await resolveUnits(lites, dateKey);
  }
  const byUnit = classIdsByUnit(lites, units);
  return (unit) => statusOfClasses(info, byUnit.get(unitKey(unit)) ?? []);
}

/** One unit's status on a date (the write-path guard). */
export async function unitExamStatus(unit: AttendanceUnit, dateKey: string): Promise<ExamDayStatus> {
  const info = await examDayInfo(dateKey);
  if (!info.inPeriod) return "NONE";
  const roster = await rosterForUnit(unit, dateKey);
  return statusOfClasses(info, roster.map((s) => s.classId));
}
