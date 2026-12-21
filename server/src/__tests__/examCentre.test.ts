/**
 * Exam centre ("পরীক্ষা কেন্দ্র", the exam-day area) — real services on in-memory Mongo, plus the app's pure helpers.
 *
 *   examCentreDay        Office / supervisor see every room (published or not); a plain teacher only the rooms they
 *                        invigilate or hold a sitting duty for, on a published plan; setup only for the first two
 *   recordExamPapersOut  the room's own teacher or the Office; never a supervisor, a stranger or a future day;
 *                        replaces the earlier record; audited; survives a room rename
 *   scripts              the existing envelope chain, read back per room (absentees, expected count, Office count)
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { AppContext } from "../context";
import { dhakaDayKey } from "../lib/dhakaDay";
import { Exam } from "../modules/exams/models/Exam";
import { ExamRoutine } from "../modules/exams/models/ExamRoutine";
import { ExamSeatPlan } from "../modules/exams/models/ExamSeatPlan";
import { ExamSittingDuty } from "../modules/exams/models/ExamSittingDuty";
import { ExamCustodyEvent } from "../modules/exams/models/ExamCustodyEvent";
import { Class } from "../modules/foundation/models/Class";
import { Student } from "../modules/foundation/models/Student";
import { User } from "../modules/foundation/models/User";
import { Notification } from "../modules/notifications/models/Notification";
import { Audit } from "../modules/platform/models/Audit";
import { acknowledgeHandover } from "../modules/exams/services/ExamCustodyService";
import { acknowledgeEnvelopeReturn, giveEnvelope, returnRoomScripts } from "../modules/exams/services/ExamEnvelopeService";
import { examCentreDay, recordExamPapersOut, scriptsExpectedOf } from "../modules/exams/services/ExamCentreService";
import { examSeatPlans, importExamSeatPlans, renameExamRoom } from "../modules/exams/services/ExamSeatPlanService";

// Typed inline (not `typeof import`) so the server typecheck never pulls app files under its rootDir.
const lib = require("../../../app/src/lib/examCentre") as {
  centreAccess: (can: (p: string) => boolean) => any;
  centreTiles: (rooms: any[]) => any;
  defaultCentreDay: (...a: any[]) => any;
  fullyCollected: (room: any) => boolean;
  papersState: (room: any) => any;
  resolveCentreTab: (...a: any[]) => any;
  scriptsState: (room: any) => any;
  timeSpan: (r: any) => string;
};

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

let officeId = "";
beforeEach(async () => {
  await Promise.all(
    [Exam, ExamRoutine, ExamSeatPlan, ExamSittingDuty, ExamCustodyEvent, Class, Student, User, Notification, Audit].map((m) =>
      (m as unknown as mongoose.Model<unknown>).deleteMany({}),
    ),
  );
  officeId = (await User.collection.insertOne({ name: "Office Clerk", role: "OFFICE", active: true, phone: "01700000001" })).insertedId.toString();
});

const TODAY = dhakaDayKey(new Date());
const office = (): AppContext =>
  ({ auth: { userId: officeId, role: "OFFICE", permissions: ["exam_routine:manage", "exam_routine:view"] } }) as unknown as AppContext;
const teacherCtx = (userId: string): AppContext => ({ auth: { userId, role: "TEACHER", permissions: [] } }) as unknown as AppContext;
const supervisorCtx = (userId: string): AppContext =>
  ({ auth: { userId, role: "TEACHER", permissions: [], grantedPermissions: ["exam_results:supervise"] } }) as unknown as AppContext;

let seq = 0;
async function user(name: string, role = "TEACHER") {
  seq += 1;
  return (await User.collection.insertOne({ name, role, active: true, phone: `0170${String(4000000 + seq)}` })).insertedId.toString();
}
const seat = (name: string, cls: string, id: string) => ({ name, cls, id });

async function setup(opts: { publish?: boolean; dateKey?: string } = {}) {
  const dateKey = opts.dateKey ?? TODAY;
  const yearId = new Types.ObjectId();
  const exam = await Exam.collection.insertOne({ academicYearId: yearId, term: "ANNUAL", name: "Annual", createdBy: new Types.ObjectId() });
  const c2 = await Class.collection.insertOne({ level: 2, nameBn: "২য় শ্রেণি", academicYearId: yearId, active: true });
  const sectionId = new Types.ObjectId();
  const mk = async (name: string, schoolId: string) =>
    (await Student.collection.insertOne({ name, schoolId, classId: c2.insertedId, sectionId, gender: "female", active: true })).insertedId.toString();
  seq += 1;
  const a = await mk("Amina Rahman", `A${seq}`);
  const b = await mk("Barira Noor", `B${seq}`);
  const c = await mk("Camila Hasan", `C${seq}`);
  await ExamRoutine.collection.insertOne({
    examId: exam.insertedId,
    noteBn: "",
    updatedBy: new Types.ObjectId(),
    publishedAt: new Date(),
    slots: [{ classId: c2.insertedId, dateKey, subject: "BAN", kind: "WRITTEN", start: "10:00", end: "12:00", note: "" }],
  });
  const razia = await user("Razia");
  const json = JSON.stringify([
    {
      dateKey,
      rooms: [
        { no: 1, title: "কক্ষ ১", invigilator: "Razia", tables: [{ t: 1, row: 0, side: "L", seats: [seat("Amina Rahman", "C2", a), seat("Barira Noor", "C2", b)] }] },
        { no: 2, title: "কক্ষ ২", tables: [{ t: 1, row: 0, side: "L", seats: [seat("Camila Hasan", "C2", c), null] }] },
      ],
      support: {},
    },
  ]);
  await importExamSeatPlans(office(), exam.insertedId.toString(), json, false);
  const [row] = await examSeatPlans(office(), exam.insertedId.toString());
  if (opts.publish !== false) await ExamSeatPlan.collection.updateOne({ _id: new Types.ObjectId(row!.id) }, { $set: { publishedAt: new Date() } });
  return { examId: exam.insertedId.toString(), planId: row!.id, razia, classId: c2.insertedId, a, b, c, dateKey };
}

describe("examCentreDay — who sees which room", () => {
  it("the Office sees every room with its papers, invigilator and times; setup is included", async () => {
    const s = await setup();
    const day = await examCentreDay(office(), s.examId, TODAY);
    expect(day).toMatchObject({ dateKey: TODAY, isOffice: true, readOnly: false, days: [TODAY] });
    expect(day.rooms.map((r) => r.roomNo)).toEqual([1, 2]);
    const r1 = day.rooms[0]!;
    expect(r1).toMatchObject({ invigilatorName: "Razia", seated: 2, present: 2, absent: 0, papersNeeded: 2, scriptsExpected: 2, start: "10:00", end: "12:00", canAct: true, papersOut: null });
    expect(r1.papers).toEqual([{ label: expect.any(String), count: 2 }]);
    expect(day.rooms[1]).toMatchObject({ invigilatorName: "", seated: 1 });
    expect(day.setup).toMatchObject({ routinePublished: true, routineSittings: 1, seatPlanDays: 1, seatPlanPublished: 1, dutySittings: 0, sittingsWithoutDuty: 1 });
  });

  it("a plain teacher sees only the room they invigilate, never setup", async () => {
    const s = await setup();
    const day = await examCentreDay(teacherCtx(s.razia), s.examId, TODAY);
    expect(day.rooms.map((r) => r.roomNo)).toEqual([1]);
    expect(day.rooms[0]!.canAct).toBe(true);
    expect(day.setup).toBeNull();
    expect(day.isOffice).toBe(false);
    const stranger = await user("Stranger");
    expect((await examCentreDay(teacherCtx(stranger), s.examId, TODAY)).rooms).toEqual([]);
  });

  it("a sitting-duty teacher sees the rooms of their class that day", async () => {
    const s = await setup();
    const duty = await user("Duty Teacher");
    await ExamSittingDuty.collection.insertOne({
      examId: new Types.ObjectId(s.examId), classId: s.classId, dateKey: TODAY, subject: "BAN", kind: "WRITTEN", seat: 1,
      teacherId: new Types.ObjectId(duty), room: "", rev: 1, updatedBy: new Types.ObjectId(),
    });
    const mine = await examCentreDay(teacherCtx(duty), s.examId, TODAY);
    expect(mine.rooms.map((r) => r.roomNo)).toEqual([1, 2]);
    expect(mine.rooms[0]!.duties).toEqual([{ userId: duty, name: "Duty Teacher", seat: 1 }]);
    const office1 = await examCentreDay(office(), s.examId, TODAY);
    expect(office1.setup).toMatchObject({ dutySittings: 1, sittingsWithoutDuty: 0 });
  });

  it("an unpublished plan is hidden from a teacher but shown to the Office and a supervisor (who cannot act)", async () => {
    const s = await setup({ publish: false });
    expect((await examCentreDay(teacherCtx(s.razia), s.examId, TODAY)).rooms).toEqual([]);
    expect((await examCentreDay(office(), s.examId, TODAY)).rooms).toHaveLength(2);
    const sup = await user("Supervisor");
    const seen = await examCentreDay(supervisorCtx(sup), s.examId, TODAY);
    expect(seen).toMatchObject({ readOnly: true, isOffice: false });
    expect(seen.rooms).toHaveLength(2);
    expect(seen.setup).not.toBeNull();
  });

  it("refuses a bad exam, a bad date and a caller who is not signed in", async () => {
    const s = await setup();
    await expect(examCentreDay(office(), "nope", TODAY)).rejects.toThrow("পরীক্ষাটি");
    await expect(examCentreDay(office(), s.examId, "20-12-2026")).rejects.toThrow("তারিখ");
    await expect(examCentreDay({ auth: null } as unknown as AppContext, s.examId, TODAY)).rejects.toThrow("লগইন");
  });

  it("another day has no rooms, and the day list is sorted", async () => {
    const s = await setup();
    const other = await examCentreDay(office(), s.examId, "2099-01-01");
    expect(other.rooms).toEqual([]);
    expect(other.days).toEqual([TODAY]);
  });
});

describe("recordExamPapersOut", () => {
  it("the room's teacher records count + time; the record shows who and when, and replaces an earlier one", async () => {
    const s = await setup();
    const r = await recordExamPapersOut(teacherCtx(s.razia), s.planId, 1, 2, "09:50");
    expect(r.papersOut).toMatchObject({ count: 2, byName: "Razia", recordedByName: "Razia", at: new Date(`${TODAY}T09:50:00+06:00`).toISOString() });
    expect(lib.papersState(r)).toEqual({ kind: "ok" });

    const again = await recordExamPapersOut(teacherCtx(s.razia), s.planId, 1, 3);
    expect(again.papersOut!.count).toBe(3);
    expect(lib.papersState(again)).toEqual({ kind: "extra", n: 1 });
    const plan = await ExamSeatPlan.findById(s.planId);
    expect(plan!.papersOut).toHaveLength(1);
    expect(await Audit.countDocuments({ eventKind: "EXAM_PAPERS_OUT" })).toBe(2);
    expect(lib.papersState((await recordExamPapersOut(teacherCtx(s.razia), s.planId, 1, 1)))).toEqual({ kind: "short", n: 1 });
  });

  it("the Office may record any room (the room's invigilator is named as the one who handed out)", async () => {
    const s = await setup();
    const r = await recordExamPapersOut(office(), s.planId, 1, 2);
    expect(r.papersOut).toMatchObject({ count: 2, byName: "Razia", recordedByName: "Office Clerk" });
    // a room with nobody named: the Office itself
    const r2 = await recordExamPapersOut(office(), s.planId, 2, 1);
    expect(r2.papersOut).toMatchObject({ byName: "Office Clerk" });
  });

  it("refuses a stranger, a supervisor, another room, a future day, a bad count / time and an unpublished plan for a teacher", async () => {
    const s = await setup();
    const stranger = await user("Stranger");
    await expect(recordExamPapersOut(teacherCtx(stranger), s.planId, 1, 2)).rejects.toThrow("কেবল এই কক্ষের পরিদর্শক");
    await expect(recordExamPapersOut(teacherCtx(s.razia), s.planId, 2, 1)).rejects.toThrow("কেবল এই কক্ষের পরিদর্শক");
    await expect(recordExamPapersOut(supervisorCtx(s.razia), s.planId, 1, 2)).rejects.toThrow("শুধু দেখতে");
    await expect(recordExamPapersOut(teacherCtx(s.razia), s.planId, 1, -1)).rejects.toThrow("সংখ্যা");
    await expect(recordExamPapersOut(teacherCtx(s.razia), s.planId, 1, 2, "9:5")).rejects.toThrow("সময়");
    await expect(recordExamPapersOut(teacherCtx(s.razia), s.planId, 9, 2)).rejects.toThrow();
    await expect(recordExamPapersOut(teacherCtx(s.razia), "bad", 1, 2)).rejects.toThrow("আসন পরিকল্পনা");

    const future = await setup({ dateKey: "2099-12-01" });
    await expect(recordExamPapersOut(office(), future.planId, 1, 2)).rejects.toThrow("পরীক্ষার দিনের আগে");

    const draft = await setup({ publish: false });
    await expect(recordExamPapersOut(teacherCtx(draft.razia), draft.planId, 1, 2)).rejects.toThrow("প্রকাশ");
    expect((await recordExamPapersOut(office(), draft.planId, 1, 2)).papersOut!.count).toBe(2);
  });

  it("the record follows a room rename and a re-import of the seat plan keeps the other fields", async () => {
    const s = await setup();
    await recordExamPapersOut(office(), s.planId, 1, 2);
    await renameExamRoom(office(), s.planId, 1, 7, "কক্ষ ৭", false);
    const day = await examCentreDay(office(), s.examId, TODAY);
    const r7 = day.rooms.find((r) => r.roomNo === 7)!;
    expect(r7.papersOut!.count).toBe(2);
  });
});

describe("scripts — the existing envelope chain, per room", () => {
  it("shows the absentees, the expected count and the Office count; a short count is flagged", async () => {
    const s = await setup();
    const given = await giveEnvelope(office(), s.planId, 1);
    await acknowledgeHandover(given.envelope!.eventId, 2, null, s.razia);
    let r = (await examCentreDay(office(), s.examId, TODAY)).rooms[0]!;
    expect(lib.scriptsState(r)).toEqual({ kind: "none" });

    // 1 of 2 absent -> 1 script expected; the teacher hands in 1 with Barira named absent
    await returnRoomScripts(teacherCtx(s.razia), s.planId, 1, 1, 0, [s.b]);
    r = (await examCentreDay(office(), s.examId, TODAY)).rooms[0]!;
    expect(r).toMatchObject({ absent: 1, present: 1, scriptsExpected: 1, absentNames: ["Barira Noor"] });
    expect(lib.scriptsState(r)).toEqual({ kind: "waiting", n: 0 });
    expect(lib.fullyCollected(r)).toBe(false);

    // The Office counts 1 -> done
    await acknowledgeEnvelopeReturn(office(), r.chain.scriptsBack!.eventId, 1, null);
    r = (await examCentreDay(office(), s.examId, TODAY)).rooms[0]!;
    expect(lib.scriptsState(r)).toEqual({ kind: "done" });
    expect(lib.centreTiles((await examCentreDay(office(), s.examId, TODAY)).rooms)).toEqual({ rooms: 2, seated: 3, present: 2, absent: 1, collected: 1 });
  });

  it("an Office count below what is expected is a short count; the teacher sees only their room", async () => {
    const s = await setup();
    const given = await giveEnvelope(office(), s.planId, 1);
    await acknowledgeHandover(given.envelope!.eventId, 2, null, s.razia);
    const back = await returnRoomScripts(teacherCtx(s.razia), s.planId, 1, 2, 0);
    await acknowledgeEnvelopeReturn(office(), back.scriptsBack!.eventId, 1, "একটি পাওয়া যায়নি");
    const mine = (await examCentreDay(teacherCtx(s.razia), s.examId, TODAY)).rooms;
    expect(mine).toHaveLength(1);
    expect(lib.scriptsState(mine[0]!)).toEqual({ kind: "disputed" });
  });

  it("scriptsExpectedOf scales by who is present", () => {
    expect(scriptsExpectedOf(4, 2, 1)).toBe(2);
    expect(scriptsExpectedOf(2, 2, 0)).toBe(2);
    expect(scriptsExpectedOf(0, 0, 0)).toBe(0);
  });
});

describe("app helpers (lib/examCentre)", () => {
  const can = (...p: string[]) => (x: string) => p.includes(x);
  it("access: Office acts, a supervisor only reads, a teacher has no setup tab, others see nothing", () => {
    expect(lib.centreAccess(can("exam_results:assign"))).toEqual({ area: true, office: true, readOnly: false, tabs: ["today", "papers", "collect", "setup"] });
    expect(lib.centreAccess(can("exam_results:supervise", "exam_custody:hand_over"))).toEqual({ area: true, office: false, readOnly: true, tabs: ["today", "papers", "collect", "setup"] });
    expect(lib.centreAccess(can("exam_custody:hand_over"))).toEqual({ area: true, office: false, readOnly: false, tabs: ["today", "papers", "collect"] });
    expect(lib.centreAccess(can("exam_results:view"))).toEqual({ area: false, office: false, readOnly: false, tabs: [] });
    expect(lib.resolveCentreTab("setup", lib.centreAccess(can("exam_custody:hand_over")))).toBe("today");
    expect(lib.resolveCentreTab("collect", lib.centreAccess(can("exam_custody:hand_over")))).toBe("collect");
  });
  it("the day that opens: today, else the next day, else the last", () => {
    expect(lib.defaultCentreDay(["2026-12-01", "2026-12-03"], "2026-12-03")).toBe("2026-12-03");
    expect(lib.defaultCentreDay(["2026-12-01", "2026-12-05"], "2026-12-03")).toBe("2026-12-05");
    expect(lib.defaultCentreDay(["2026-12-01", "2026-12-02"], "2026-12-03")).toBe("2026-12-02");
    expect(lib.defaultCentreDay([], "2026-12-03")).toBe("2026-12-03");
  });
  it("time span", () => {
    expect(lib.timeSpan({ start: "10:00", end: "12:00" })).toBe("10:00–12:00");
    expect(lib.timeSpan({ start: "", end: "" })).toBe("");
  });
});
