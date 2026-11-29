/** currentExamId — the exam the exam screens open on (running exam beats a newer-created far one). */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { Exam } from "../modules/exams/models/Exam";
import { ExamRoutine } from "../modules/exams/models/ExamRoutine";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { currentExamId } from "../modules/exams/services/ExamService";

jest.setTimeout(120_000);
let mongo: MongoMemoryServer;
const uid = new Types.ObjectId();
const cls = new Types.ObjectId();

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([Exam.deleteMany({}), ExamRoutine.deleteMany({}), AcademicYear.deleteMany({})]);
});

async function mkExam(ay: Types.ObjectId, term: string, name: string, dates: string[], createdAt: Date) {
  const e = await Exam.create({ academicYearId: ay, term, name, createdBy: uid, createdAt });
  if (dates.length) {
    await ExamRoutine.create({
      examId: e._id,
      updatedBy: uid,
      slots: dates.map((dateKey) => ({ classId: cls, dateKey, subject: "BANGLA", kind: "WRITTEN", start: "10:00", end: "12:00", note: "" })),
    });
  }
  return String(e._id);
}
const ay = (current = true) => AcademicYear.create({ label: "Y" + Math.random(), startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31"), current });

describe("currentExamId", () => {
  it("a 2026 exam with Dec-2026 slots beats a newer 2027 exam", async () => {
    const y = await ay();
    const y27 = await ay(false);
    const a26 = await mkExam(y._id, "ANNUAL", "Annual 2026", ["2026-12-01", "2026-12-10"], new Date("2026-01-01"));
    await mkExam(y27._id, "HALF_YEARLY", "Half 2027", ["2027-01-10"], new Date("2026-11-20"));
    await mkExam(y27._id, "ANNUAL", "Annual 2027", ["2027-11-20"], new Date("2026-11-25"));
    expect(await currentExamId(new Date("2026-11-29T06:00:00Z"))).toBe(a26);
  });

  it("a past-only exam older than 21 days loses to an upcoming one", async () => {
    const y = await ay();
    await mkExam(y._id, "HALF_YEARLY", "Old", ["2026-09-01"], new Date("2026-08-01"));
    const up = await mkExam(y._id, "ANNUAL", "Up", ["2026-12-20"], new Date("2026-08-02"));
    expect(await currentExamId(new Date("2026-11-29T06:00:00Z"))).toBe(up);
  });

  it("falls back to the newest exam of the current year, else null", async () => {
    expect(await currentExamId(new Date("2026-11-29T06:00:00Z"))).toBeNull();
    const y = await ay();
    await mkExam(y._id, "HALF_YEARLY", "A", [], new Date("2026-01-01"));
    const b = await mkExam(y._id, "ANNUAL", "B", [], new Date("2026-02-01"));
    expect(await currentExamId(new Date("2026-11-29T06:00:00Z"))).toBe(b);
  });
});
