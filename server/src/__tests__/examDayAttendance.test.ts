/**
 * Exam-day attendance (owner 2 Dec 2026, D-#1709) - real services on in-memory Mongo.
 *
 *   status    EXAM / NO_EXAM / NONE per class and per unit (a mixed unit is EXAM)
 *   marking   a teacher is refused on both exam-period statuses, and still marks an ordinary day
 *   worklists the unit leaves myMarkingUnits, unmarkedSections, attendanceUnitsForDate, unmarkedMarkingDays
 *   sync      a returned room with absentees -> records; oral absent -> records; never overwrites a
 *             person's record; idempotent
 *   return    an absentee who is not seated in the room is refused; a valid return writes the day
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { AppContext } from "../context";
import { Exam } from "../modules/exams/models/Exam";
import { ExamRoutine } from "../modules/exams/models/ExamRoutine";
import { ExamSeatPlan } from "../modules/exams/models/ExamSeatPlan";
import { ExamCustodyEvent } from "../modules/exams/models/ExamCustodyEvent";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";
import { User } from "../modules/foundation/models/User";
import { Audit } from "../modules/platform/models/Audit";
import { AttendanceCorrectionNote } from "../modules/attendance/models/AttendanceCorrectionNote";
import { StaffMistake } from "../modules/staff-mistakes/models/StaffMistake";
import { StudentAttendanceDay } from "../modules/attendance/models/StudentAttendanceDay";
import { VivaPaper } from "../modules/viva/models/VivaPaper";
import { VivaMark } from "../modules/viva/models/VivaMark";
import { acknowledgeHandover } from "../modules/exams/services/ExamCustodyService";
import { giveEnvelope, returnRoomScripts } from "../modules/exams/services/ExamEnvelopeService";
import { syncExamAttendance } from "../modules/exams/services/ExamAttendanceService";
import {
  EXAM_DAY_REFUSAL,
  NO_EXAM_REFUSAL,
  examDayInfo,
  resetExamDayCache,
  statusOfClasses,
  unitExamStatus,
} from "../modules/attendance/examDayStatus";
import {
  markAttendanceUnit,
  myMarkingUnits,
  sectionUnit,
  amendAttendanceUnit,
} from "../modules/attendance/services/StudentAttendanceService";
import { attendanceUnitsForDate, unmarkedSections } from "../modules/attendance/services/AttendanceReportService";
import { unmarkedMarkingDays } from "../modules/attendance/attendanceBacklog";

jest.setTimeout(120_000);

let mongo: MongoMemoryServer;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

// 2099-11-30 Mon (outside the exam) .. 12-01 Tue (exam: class 2 only) .. 12-02 Wed (nursery oral) .. 12-03 Thu.
const D0 = "2099-11-30";
const D1 = "2099-12-01";
const D2 = "2099-12-02";
const at = (dateKey: string): Date => new Date(`${dateKey}T10:00:00`);

const OFFICE_PERMS = ["exam_routine:manage", "exam_routine:view"];
const teacherCtx = (userId: string): AppContext =>
  ({ auth: { userId, role: "TEACHER", permissions: ["exam_routine:view", "exam_custody:hand_over", "exam_custody:acknowledge"] } }) as unknown as AppContext;
const officeCtx = (userId: string): AppContext =>
  ({ auth: { userId, role: "OFFICE", permissions: OFFICE_PERMS } }) as unknown as AppContext;

let phone = 0;
async function user(name: string, role = "TEACHER"): Promise<string> {
  phone += 1;
  return (await User.collection.insertOne({ name, role, active: true, phone: `0171${String(4000000 + phone)}` })).insertedId.toString();
}

interface World {
  teacherA: string;
  teacherB: string;
  razia: string;
  office: string;
  principal: string;
  exam: Types.ObjectId;
  c2: Types.ObjectId;
  c3: Types.ObjectId;
  nur: Types.ObjectId;
  secA: string; // class 2, exam on D1
  secB: string; // class 3, no exam on D1
  secN: string; // nursery, oral on D2
  secMixed: string; // students of class 2 AND class 3
  a1: string;
  a2: string;
  b1: string;
  n1: string;
  n2: string;
  m2: string;
  m3: string;
}

async function world(): Promise<World> {
  resetExamDayCache();
  await Promise.all(
    [Exam, ExamRoutine, ExamSeatPlan, ExamCustodyEvent, Class, Section, Student, User, Audit, StudentAttendanceDay, VivaPaper, VivaMark, AttendanceCorrectionNote, StaffMistake].map((m) =>
      (m as unknown as mongoose.Model<unknown>).deleteMany({}),
    ),
  );
  const teacherA = await user("Teacher A");
  const teacherB = await user("Teacher B");
  const razia = await user("Razia");
  const office = await user("Office Clerk", "OFFICE");
  const principal = await user("Principal", "PRINCIPAL");
  const yearId = new Types.ObjectId();
  const exam = (await Exam.collection.insertOne({
    academicYearId: yearId,
    term: "ANNUAL",
    name: "Annual 2099",
    startDateKey: D1,
    endDateKey: "2099-12-03",
    createdBy: new Types.ObjectId(),
  })).insertedId;
  const cls = async (level: number, nameBn: string) =>
    (await Class.collection.insertOne({ level, nameBn, academicYearId: yearId, active: true })).insertedId;
  const c2 = await cls(2, "২য় শ্রেণি");
  const c3 = await cls(3, "৩য় শ্রেণি");
  const nur = await cls(-1, "নার্সারি");
  const sec = async (classId: Types.ObjectId, code: string, teacher: string | null) =>
    (await Section.collection.insertOne({
      code,
      nameBn: code,
      classId,
      active: true,
      ...(teacher ? { classTeacherId: new Types.ObjectId(teacher) } : {}),
    })).insertedId;
  const secA = await sec(c2, "2A", teacherA);
  const secB = await sec(c3, "3A", teacherB);
  const secN = await sec(nur, "NA", await user("Teacher N"));
  const secMixed = await sec(c2, "MX", await user("Teacher M"));
  let n = 0;
  const stu = async (name: string, classId: Types.ObjectId, sectionId: Types.ObjectId) => {
    n += 1;
    return (await Student.collection.insertOne({ name, schoolId: String(100 + n), classId, sectionId, gender: "female", active: true })).insertedId.toString();
  };
  const a1 = await stu("Amina", c2, secA);
  const a2 = await stu("Barira", c2, secA);
  const b1 = await stu("Camila", c3, secB);
  const n1 = await stu("Dina", nur, secN);
  const n2 = await stu("Eva", nur, secN);
  const m2 = await stu("Fatima", c2, secMixed);
  const m3 = await stu("Ghazala", c3, secMixed);
  await ExamRoutine.collection.insertOne({
    examId: exam,
    noteBn: "",
    updatedBy: new Types.ObjectId(),
    slots: [
      { classId: c2, dateKey: D1, subject: "BAN", kind: "WRITTEN", start: "07:30", end: "10:30", note: "" },
      { classId: nur, dateKey: D2, subject: "QURAN", kind: "ORAL", start: "", end: "", note: "" },
    ],
  });
  return {
    teacherA, teacherB, razia, office, principal, exam, c2, c3, nur,
    secA: secA.toString(), secB: secB.toString(), secN: secN.toString(), secMixed: secMixed.toString(),
    a1, a2, b1, n1, n2, m2, m3,
  };
}

/** A published plan with one room (invigilator Razia) seating a1 + a2, and the envelope given + accepted. */
async function roomReadyForReturn(w: World): Promise<{ planId: string }> {
  const plan = await ExamSeatPlan.collection.insertOne({
    examId: w.exam,
    dateKey: D1,
    publishedAt: new Date(),
    support: {},
    comments: [],
    rooms: [
      {
        no: 1,
        title: "কক্ষ ১",
        layout: "TABLES",
        invigilatorUserId: new Types.ObjectId(w.razia),
        tables: [{ t: 1, row: 0, side: "L", seats: [new Types.ObjectId(w.a1), new Types.ObjectId(w.a2)] }],
      },
    ],
  });
  const planId = plan.insertedId.toString();
  const given = await giveEnvelope(officeCtx(w.office), planId, 1);
  await acknowledgeHandover(given.envelope!.eventId, 2, null, w.razia);
  return { planId };
}

const dayOf = (sectionId: string, dateKey: string) => StudentAttendanceDay.findOne({ sectionId, dateKey }).lean();

describe("exam-day status", () => {
  it("is EXAM / NO_EXAM inside the exam period by class, NONE outside it", async () => {
    const w = await world();
    const d1 = await examDayInfo(D1);
    expect(d1.inPeriod).toBe(true);
    expect(statusOfClasses(d1, [String(w.c2)])).toBe("EXAM");
    expect(statusOfClasses(d1, [String(w.c3)])).toBe("NO_EXAM");
    expect(statusOfClasses(d1, [])).toBe("NONE");
    expect(statusOfClasses(await examDayInfo(D0), [String(w.c2)])).toBe("NONE");
  });

  it("an exam with no routine slots, or none inside its period, is NONE", async () => {
    const w = await world();
    await Exam.collection.insertOne({ academicYearId: new Types.ObjectId(), term: "ANNUAL", name: "Empty", startDateKey: "2098-01-01", endDateKey: "2098-01-05", createdBy: new Types.ObjectId() });
    expect((await examDayInfo("2098-01-02")).inPeriod).toBe(false);
    const e2 = await Exam.collection.insertOne({ academicYearId: new Types.ObjectId(), term: "ANNUAL", name: "Outside", startDateKey: "2097-01-01", endDateKey: "2097-01-05", createdBy: new Types.ObjectId() });
    await ExamRoutine.collection.insertOne({ examId: e2.insertedId, noteBn: "", updatedBy: new Types.ObjectId(), slots: [{ classId: w.c2, dateKey: "2097-02-01", subject: "BAN", kind: "WRITTEN", start: "", end: "", note: "" }] });
    expect((await examDayInfo("2097-01-03")).inPeriod).toBe(false);
  });

  it("a unit holding students of both an exam class and a no-exam class is EXAM", async () => {
    const w = await world();
    expect(await unitExamStatus(sectionUnit(w.secA), D1)).toBe("EXAM");
    expect(await unitExamStatus(sectionUnit(w.secB), D1)).toBe("NO_EXAM");
    expect(await unitExamStatus(sectionUnit(w.secMixed), D1)).toBe("EXAM");
    expect(await unitExamStatus(sectionUnit(w.secA), D0)).toBe("NONE");
  });
});

describe("teacher marking", () => {
  it("is refused on an exam day and on a no-exam day, and works on an ordinary day", async () => {
    const w = await world();
    await expect(markAttendanceUnit(teacherCtx(w.teacherA), sectionUnit(w.secA), D1, [], at(D1))).rejects.toThrow(EXAM_DAY_REFUSAL);
    await expect(markAttendanceUnit(teacherCtx(w.teacherB), sectionUnit(w.secB), D1, [], at(D1))).rejects.toThrow(NO_EXAM_REFUSAL);
    const day = await markAttendanceUnit(teacherCtx(w.teacherA), sectionUnit(w.secA), D0, [w.a2], at(D0));
    expect(day.absentStudentIds.map(String)).toEqual([w.a2]);
  });

  it("Office amend stays allowed on an exam day", async () => {
    const w = await world();
    const day = await amendAttendanceUnit(sectionUnit(w.secA), D1, [w.a2], w.office, at(D1));
    expect(day.absentStudentIds.map(String)).toEqual([w.a2]);
  });
});

describe("worklists", () => {
  it("leave the unit out on an exam-period day and keep it on an ordinary day", async () => {
    const w = await world();
    expect(await myMarkingUnits(w.teacherA, D1)).toEqual([]);
    expect(await myMarkingUnits(w.teacherB, D1)).toEqual([]);
    expect((await myMarkingUnits(w.teacherA, D0)).map((u) => u.unitId)).toEqual([w.secA]);

    const un1 = (await unmarkedSections(D1, { withMarkers: false })).map((s) => s.sectionId);
    expect(un1).not.toContain(w.secA);
    expect(un1).not.toContain(w.secB);
    const un0 = (await unmarkedSections(D0, { withMarkers: false })).map((s) => s.sectionId);
    expect(un0).toEqual(expect.arrayContaining([w.secA, w.secB]));

    const units1 = (await attendanceUnitsForDate(D1)).map((u) => u.unitId);
    expect(units1).toContain(w.secA); // EXAM units stay listed for Office corrections
    expect(units1).not.toContain(w.secB);
    expect((await attendanceUnitsForDate(D0)).map((u) => u.unitId)).toEqual(expect.arrayContaining([w.secA, w.secB]));

    expect(await unmarkedMarkingDays(w.teacherA, [D0, D1])).toEqual([D0]);
    expect(await unmarkedMarkingDays(w.teacherB, [D0, D1])).toEqual([D0]);
  });
});

describe("syncExamAttendance", () => {
  it("does nothing outside an exam period", async () => {
    await world();
    expect(await syncExamAttendance(D0)).toMatchObject({ examDay: false, created: 0 });
  });

  it("a returned room: seated children present except the named absentees; idempotent", async () => {
    const w = await world();
    const { planId } = await roomReadyForReturn(w);
    const back = await returnRoomScripts(teacherCtx(w.razia), planId, 1, 1, 0, [w.a2]);
    expect(back.absentStudentIds).toEqual([w.a2]);
    expect(back.students.map((s) => s.studentId).sort()).toEqual([w.a1, w.a2].sort());

    // The hand-back already wrote the day (best-effort sync).
    const day = await dayOf(w.secA, D1);
    expect(day).toMatchObject({ source: "EXAM" });
    expect(day!.absentStudentIds.map(String)).toEqual([w.a2]);
    expect(String(day!.markedBy)).toBe(w.principal);
    expect(await Audit.countDocuments({ eventKind: "ATTENDANCE_MARKED", "meta.source": "EXAM" })).toBe(1);

    const again = await syncExamAttendance(D1);
    expect(again).toMatchObject({ created: 0, updated: 0, unchanged: 1 });
    expect(await StudentAttendanceDay.countDocuments({ dateKey: D1 })).toBe(1);
  });

  it("a room not yet returned counts everyone seated as present", async () => {
    const w = await world();
    await roomReadyForReturn(w);
    const r = await syncExamAttendance(D1);
    expect(r).toMatchObject({ created: 1, students: 2, absent: 0 });
    expect((await dayOf(w.secA, D1))!.absentStudentIds).toHaveLength(0);
  });

  it("never overwrites a record a person made; Office amend takes an EXAM record over", async () => {
    const w = await world();
    const { planId } = await roomReadyForReturn(w);
    await StudentAttendanceDay.collection.insertOne({
      sectionId: new Types.ObjectId(w.secA),
      dateKey: D1,
      absentStudentIds: [],
      markedBy: new Types.ObjectId(w.teacherA),
      markedAt: new Date(),
    });
    await returnRoomScripts(teacherCtx(w.razia), planId, 1, 1, 0, [w.a2]);
    const manual = await dayOf(w.secA, D1);
    expect(manual!.absentStudentIds).toHaveLength(0);
    expect(manual!.source).toBeUndefined();
    expect((await syncExamAttendance(D1)).skippedManual).toBe(1);

    // An EXAM record amended by the Office is no longer EXAM, so a later sync leaves it.
    await StudentAttendanceDay.deleteMany({ dateKey: D1 });
    await syncExamAttendance(D1);
    expect((await dayOf(w.secA, D1))!.source).toBe("EXAM");
    await amendAttendanceUnit(sectionUnit(w.secA), D1, [w.a1], w.office, at(D1));
    expect((await dayOf(w.secA, D1))!.source).toBeUndefined();
    // The record was the exam sync's (marked as the Principal): correcting it is nobody's mistake.
    expect(await AttendanceCorrectionNote.countDocuments()).toBe(0);
    expect(await StaffMistake.countDocuments()).toBe(0);
    await syncExamAttendance(D1);
    expect((await dayOf(w.secA, D1))!.absentStudentIds.map(String)).toEqual([w.a1]);
  });

  it("a unit mixing an exam class and a no-exam class is skipped, not recorded", async () => {
    const w = await world();
    await ExamSeatPlan.collection.insertOne({
      examId: w.exam,
      dateKey: D1,
      publishedAt: new Date(),
      support: {},
      comments: [],
      rooms: [{ no: 1, title: "r", layout: "TABLES", tables: [{ t: 1, row: 0, side: "L", seats: [new Types.ObjectId(w.m2), new Types.ObjectId(w.m3)] }] }],
    });
    const r = await syncExamAttendance(D1);
    expect(r).toMatchObject({ created: 0, skippedMixed: 1 });
    expect(await dayOf(w.secMixed, D1)).toBeNull();
  });

  it("a written absence wins over the oral everyone-present when a class sits both that day", async () => {
    const w = await world();
    await ExamRoutine.collection.updateOne(
      { examId: w.exam },
      { $push: { slots: { $each: [
        { classId: w.nur, dateKey: D1, subject: "QURAN", kind: "ORAL", start: "", end: "", note: "" },
        { classId: w.nur, dateKey: D1, subject: "ARABIC", kind: "WRITTEN", start: "07:30", end: "09:00", note: "" },
      ] } } } as never,
    );
    resetExamDayCache();
    const plan = await ExamSeatPlan.collection.insertOne({
      examId: w.exam,
      dateKey: D1,
      publishedAt: new Date(),
      support: {},
      comments: [],
      rooms: [{ no: 1, title: "r", layout: "CIRCLE", tables: [{ t: 1, row: 0, side: "C", seats: [new Types.ObjectId(w.n1), new Types.ObjectId(w.n2)] }] }],
    });
    await ExamCustodyEvent.collection.insertOne({
      examId: w.exam,
      stage: "SCRIPT_RETURN",
      status: "PENDING_ACK",
      envelope: { seatPlanId: plan.insertedId, dateKey: D1, roomNo: 1, roomTitle: "r", counts: [], absentStudentIds: [new Types.ObjectId(w.n1)] },
    });
    const paper = await VivaPaper.collection.insertOne({ examId: w.exam, classId: w.nur, subject: "QURAN", dateKey: D1, fullMarks: 10, items: [], sets: [], drawSeq: 0, examiners: [], inRoutine: true, updatedBy: new Types.ObjectId() });
    await VivaMark.collection.insertOne({ paperId: paper.insertedId, studentId: new Types.ObjectId(w.n2), absent: false, marks: [] });
    await syncExamAttendance(D1);
    expect((await dayOf(w.secN, D1))!.absentStudentIds.map(String)).toEqual([w.n1]);
  });

  it("oral: the class is present except the children tapped absent on the viva paper", async () => {
    const w = await world();
    const paper = await VivaPaper.collection.insertOne({
      examId: w.exam,
      classId: w.nur,
      subject: "QURAN",
      dateKey: D2,
      fullMarks: 10,
      items: [],
      sets: [],
      drawSeq: 0,
      examiners: [],
      inRoutine: true,
      updatedBy: new Types.ObjectId(),
    });
    await VivaMark.collection.insertOne({ paperId: paper.insertedId, studentId: new Types.ObjectId(w.n1), absent: true, marks: [] });
    const r = await syncExamAttendance(D2);
    expect(r).toMatchObject({ created: 1, students: 2, absent: 1 });
    const day = await dayOf(w.secN, D2);
    expect(day).toMatchObject({ source: "EXAM" });
    expect(day!.absentStudentIds.map(String)).toEqual([w.n1]);
    // Nursery has an oral today and nothing else is recorded for the other classes.
    expect(await StudentAttendanceDay.countDocuments({ dateKey: D2 })).toBe(1);
  });
});

describe("script return validation", () => {
  it("refuses an absentee who is not seated in that room", async () => {
    const w = await world();
    const { planId } = await roomReadyForReturn(w);
    await expect(returnRoomScripts(teacherCtx(w.razia), planId, 1, 1, 0, [w.b1])).rejects.toThrow("এই কক্ষে বসেননি");
    expect(await ExamCustodyEvent.countDocuments({ stage: "SCRIPT_RETURN" })).toBe(0);
  });
});
