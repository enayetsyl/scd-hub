/**
 * ExamAttendanceService - student attendance taken from the exam itself (owner 2 Dec 2026, D-#1709).
 *
 * On an exam day nobody marks attendance: a child who sat the exam is present. The invigilator
 * names the room's absentees when the scripts are handed back (`envelope.absentStudentIds` on the
 * SCRIPT_RETURN custody event), and the oral examiner taps `VivaMark.absent`. This service turns
 * those facts into `StudentAttendanceDay` rows (`source: "EXAM"`), one per attendance unit.
 *
 *   Written - every seated child of a PUBLISHED seat plan of the date is present, except the
 *             absentees named on a returned room (a room not yet returned counts as present).
 *   Oral    - the class's children are present, except those tapped absent on the VivaPaper.
 *   Rules   - idempotent; a record whose `source` is not EXAM (a teacher's or an Office amend) is
 *             never touched; a child with no exam information (unseated, no oral) is not marked.
 *
 * Identity/operational plane (ADR-005) - no corpus path.
 */
import { Types } from "mongoose";
import { writeAudit } from "../../platform/services/AuditService";
import { User } from "../../foundation/models/User";
import { Student } from "../../foundation/models/Student";
import { StudentAttendanceDay } from "../../attendance/models/StudentAttendanceDay";
import { resolveUnits, rosterForUnit, studentLitesOn, unitKey, type AttendanceUnit } from "../../attendance/attendanceUnit";
import { examDayInfo } from "../../attendance/examDayStatus";
import { VivaPaper } from "../../viva/models/VivaPaper";
import { VivaMark } from "../../viva/models/VivaMark";
import { ExamCustodyEvent } from "../models/ExamCustodyEvent";
import { ExamRoutine } from "../models/ExamRoutine";
import { ExamSeatPlan } from "../models/ExamSeatPlan";
import { Exam } from "../models/Exam";

export interface ExamAttendanceSummary {
  dateKey: string;
  /** False when the date is outside every exam period (nothing to do). */
  examDay: boolean;
  /** Units with a record created by this run. */
  created: number;
  /** Units whose EXAM record changed. */
  updated: number;
  /** Units whose EXAM record was already right. */
  unchanged: number;
  /** Units left alone because their roster holds a child of a class with no exam that day (a mixed Quran group). */
  skippedMixed: number;
  /** Units left alone because a teacher's / Office's record exists. */
  skippedManual: number;
  /** Children the run had exam information for. */
  students: number;
  absent: number;
}

const empty = (dateKey: string, examDay: boolean): ExamAttendanceSummary => ({
  dateKey,
  examDay,
  created: 0,
  updated: 0,
  unchanged: 0,
  skippedManual: 0,
  skippedMixed: 0,
  students: 0,
  absent: 0,
});

/** Mongo filter selecting a unit's day row. */
const unitFilter = (u: AttendanceUnit): Record<string, unknown> =>
  u.unitType === "section" ? { sectionId: u.unitId } : { subjectGroupId: u.unitId };

/** studentId -> true (present) / false (absent) from the day's exam facts. PURE of writes. */
async function examFacts(dateKey: string): Promise<Map<string, boolean>> {
  const facts = new Map<string, boolean>();
  const setFact = (id: string, present: boolean): void => {
    // Present wins: a child who sat ANY paper that day attended.
    if (present || !facts.has(id)) facts.set(id, present);
  };

  // Written: seated children of the published plans.
  const plans = await ExamSeatPlan.find({ dateKey, publishedAt: { $ne: null } }).lean();
  if (plans.length) {
    const returns = await ExamCustodyEvent.find({
      "envelope.seatPlanId": { $in: plans.map((p) => p._id) },
      stage: "SCRIPT_RETURN",
      status: { $ne: "CANCELLED" },
    })
      .select("envelope")
      .lean();
    const absentByRoom = new Map<string, Set<string>>();
    for (const e of returns) {
      if (!e.envelope) continue;
      absentByRoom.set(
        `${String(e.envelope.seatPlanId)}|${e.envelope.roomNo}`,
        new Set((e.envelope.absentStudentIds ?? []).map(String)),
      );
    }
    for (const p of plans) {
      for (const r of p.rooms) {
        const absent = absentByRoom.get(`${String(p._id)}|${r.no}`) ?? new Set<string>();
        for (const t of r.tables) {
          for (const seat of t.seats ?? []) {
            if (!seat) continue;
            const id = String(seat);
            setFact(id, !absent.has(id));
          }
        }
      }
    }
  }

  // Oral: the class's children, minus those tapped absent on the paper.
  const exams = await Exam.find({ startDateKey: { $lte: dateKey }, endDateKey: { $gte: dateKey } }).select("_id").lean();
  const routines = exams.length
    ? await ExamRoutine.find({ examId: { $in: exams.map((e) => e._id) } }).select("slots").lean()
    : [];
  const oralClassIds = new Set<string>();
  const writtenClassIds = new Set<string>();
  for (const r of routines) {
    for (const s of r.slots ?? []) {
      if (s.dateKey !== dateKey) continue;
      if (s.kind === "ORAL") oralClassIds.add(String(s.classId));
      else writtenClassIds.add(String(s.classId));
    }
  }
  // A class that also sits a written paper today is judged by the seat plan alone: a written
  // absence must not be hidden by the oral "everyone present".
  for (const c of writtenClassIds) oralClassIds.delete(c);
  if (oralClassIds.size) {
    const papers = await VivaPaper.find({ dateKey, inRoutine: true, classId: { $in: [...oralClassIds].map((c) => new Types.ObjectId(c)) } })
      .select("_id")
      .lean();
    const absentRows = papers.length
      ? await VivaMark.find({ paperId: { $in: papers.map((p) => p._id) }, absent: true }).select("studentId").lean()
      : [];
    const oralAbsent = new Set(absentRows.map((m) => String(m.studentId)));
    const roster = await studentLitesOn(dateKey, { classIds: [...oralClassIds] });
    for (const s of roster) setFact(s.id, !oralAbsent.has(s.id));
  }
  return facts;
}

/**
 * Write the day's EXAM attendance. Safe to call any number of times and on any date (outside an
 * exam period it does nothing). `dryRun` counts what it would do without writing.
 */
export async function syncExamAttendance(dateKey: string, opts: { dryRun?: boolean } = {}): Promise<ExamAttendanceSummary> {
  const info = await examDayInfo(dateKey);
  if (!info.inPeriod || info.examClassIds.size === 0) return empty(dateKey, false);
  const out = empty(dateKey, true);

  const facts = await examFacts(dateKey);
  if (facts.size === 0) return out;

  const principal = await User.findOne({ role: "PRINCIPAL", active: true }).select("_id").sort({ _id: 1 }).lean();
  if (!principal) {
    console.error("[exam-attendance] no active Principal user to write as - skipped", dateKey);
    return out;
  }

  const students = await Student.find({ _id: { $in: [...facts.keys()] }, active: true }).select("_id sectionId classId").lean();
  const lites = students.map((s) => ({ id: String(s._id), sectionId: String(s.sectionId), classId: String(s.classId) }));
  const units = await resolveUnits(lites, dateKey);

  const byUnit = new Map<string, { unit: AttendanceUnit; absent: Set<string> }>();
  for (const s of lites) {
    const unit = units.get(s.id);
    if (!unit) continue;
    const k = unitKey(unit);
    const entry = byUnit.get(k) ?? byUnit.set(k, { unit, absent: new Set() }).get(k)!;
    out.students += 1;
    if (facts.get(s.id) === false) {
      entry.absent.add(s.id);
      out.absent += 1;
    }
  }

  const now = new Date();
  for (const { unit, absent } of byUnit.values()) {
    // A unit mixing exam and no-exam classes cannot be recorded truthfully: skip, the day is not counted.
    const roster = await rosterForUnit(unit, dateKey);
    if (roster.some((s) => !info.examClassIds.has(s.classId))) {
      out.skippedMixed += 1;
      continue;
    }
    const existing = await StudentAttendanceDay.findOne({ ...unitFilter(unit), dateKey });
    if (existing && existing.source !== "EXAM") {
      out.skippedManual += 1;
      continue;
    }
    const absentIds = [...absent].sort();
    if (existing) {
      const same =
        existing.absentStudentIds.length === absentIds.length &&
        [...existing.absentStudentIds.map(String)].sort().every((id, i) => id === absentIds[i]);
      if (same) {
        out.unchanged += 1;
        continue;
      }
      out.updated += 1;
      if (opts.dryRun) continue;
      existing.absentStudentIds = absentIds.map((id) => new Types.ObjectId(id));
      existing.markedAt = now;
      await existing.save();
      await auditRow(existing._id, principal._id, unit, dateKey, absentIds.length, true);
      continue;
    }
    out.created += 1;
    if (opts.dryRun) continue;
    const day = await StudentAttendanceDay.create({
      ...(unit.unitType === "section" ? { sectionId: new Types.ObjectId(unit.unitId) } : { subjectGroupId: new Types.ObjectId(unit.unitId) }),
      dateKey,
      absentStudentIds: absentIds.map((id) => new Types.ObjectId(id)),
      markedBy: principal._id,
      markedAt: now,
      source: "EXAM",
    });
    await auditRow(day._id, principal._id, unit, dateKey, absentIds.length, false);
  }
  return out;
}

async function auditRow(
  dayId: Types.ObjectId,
  actorId: Types.ObjectId,
  unit: AttendanceUnit,
  dateKey: string,
  absent: number,
  replaced: boolean,
): Promise<void> {
  await writeAudit({
    eventKind: "ATTENDANCE_MARKED",
    actorId: String(actorId),
    actorRole: "SYSTEM",
    targetId: dayId,
    targetKind: "StudentAttendanceDay",
    meta: { unitType: unit.unitType, unitId: unit.unitId, dateKey, absent, amended: false, replaced, source: "EXAM" },
  });
}
