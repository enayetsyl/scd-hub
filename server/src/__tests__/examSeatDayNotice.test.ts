/**
 * Exam-day morning seat notice (owner 29 Nov 2026) — real service on in-memory Mongo.
 * Published plan dated today -> invigilator, support teachers and each seated child's guardian;
 * unpublished / other-day plans -> nothing; a rerun repeats nothing; two children -> two notices.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { dhakaDayKey } from "../lib/dhakaDay";
import { ExamSeatPlan } from "../modules/exams/models/ExamSeatPlan";
import { Guardian } from "../modules/foundation/models/Guardian";
import { GuardianLink } from "../modules/foundation/models/GuardianLink";
import { Student } from "../modules/foundation/models/Student";
import { Notification } from "../modules/notifications/models/Notification";
import { emitExamSeatDayNotices } from "../modules/exams/services/ExamSeatPlanService";

jest.setTimeout(120_000);

let mongo: MongoMemoryServer;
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
  await Promise.all([ExamSeatPlan, Guardian, GuardianLink, Student, Notification].map((m) => (m as unknown as mongoose.Model<unknown>).deleteMany({})));
});

const NOW = new Date();
const TODAY = dhakaDayKey(NOW);
const OTHER = TODAY === "2099-01-01" ? "2099-01-02" : "2099-01-01";

async function student(name: string) {
  return (await Student.collection.insertOne({ name, schoolId: name, classId: new Types.ObjectId(), sectionId: new Types.ObjectId(), gender: "female", active: true })).insertedId;
}
async function guardianFor(...studentIds: Types.ObjectId[]) {
  const g = await Guardian.collection.insertOne({ identifierKind: "phone", identifier: `0191${Math.random()}`, name: "G", loginEnabled: true, active: true });
  for (const s of studentIds) await GuardianLink.collection.insertOne({ guardianId: g.insertedId, studentId: s, relation: "Mother", active: true });
  return g.insertedId;
}
async function plan(dateKey: string, a: Types.ObjectId, b: Types.ObjectId, published: boolean) {
  const inv = new Types.ObjectId();
  const boys = new Types.ObjectId();
  const girls = new Types.ObjectId();
  await ExamSeatPlan.collection.insertOne({
    examId: new Types.ObjectId(),
    dateKey,
    rooms: [{ no: 3, title: "কক্ষ ৩", layout: "TABLES", invigilatorUserId: inv, tables: [{ t: 2, row: 0, side: "L", seats: [a, b] }] }],
    support: { boysUserId: boys, girlsUserId: girls },
    publishedAt: published ? new Date() : null,
    comments: [],
  });
  return { inv, boys, girls };
}

describe("emitExamSeatDayNotices", () => {
  it("tells invigilator, support teachers and the guardians of today's published plan", async () => {
    const a = await student("Amina");
    const b = await student("Barira");
    const ga = await guardianFor(a);
    await guardianFor(b);
    const t = await plan(TODAY, a, b, true);
    expect(await emitExamSeatDayNotices(NOW)).toBe(5);
    const inv = await Notification.findOne({ recipientUserId: t.inv }).lean();
    expect(inv?.titleBn).toBe("আজকের পরীক্ষার দায়িত্ব");
    expect(inv?.bodyBn).toBe("আজ কক্ষ ৩ — কক্ষ ৩। শিক্ষার্থী ২ জন।");
    expect((await Notification.findOne({ recipientUserId: t.boys }).lean())?.bodyBn).toBe("আজ আপনি সহায়ক শিক্ষক — ছাত্র");
    expect((await Notification.findOne({ recipientUserId: t.girls }).lean())?.bodyBn).toBe("আজ আপনি সহায়ক শিক্ষক — ছাত্রী");
    const g = await Notification.findOne({ recipientGuardianId: ga }).lean();
    expect(g?.titleBn).toBe("আজকের পরীক্ষার কক্ষ");
    expect(g?.bodyBn).toContain("Amina");
    expect(g?.bodyBn).toContain("কক্ষ ৩");
    expect(g?.bodyBn).toContain("টেবিল ২");
  });

  it("ignores an unpublished plan and a plan of another day", async () => {
    const a = await student("Amina");
    const b = await student("Barira");
    await guardianFor(a, b);
    await plan(TODAY, a, b, false);
    await plan(OTHER, a, b, true);
    expect(await emitExamSeatDayNotices(NOW)).toBe(0);
    expect(await Notification.countDocuments({})).toBe(0);
  });

  it("a second run writes nothing new", async () => {
    const a = await student("Amina");
    const b = await student("Barira");
    await guardianFor(a);
    await plan(TODAY, a, b, true);
    const first = await emitExamSeatDayNotices(NOW);
    expect(first).toBe(4);
    expect(await emitExamSeatDayNotices(NOW)).toBe(0);
    expect(await Notification.countDocuments({})).toBe(4);
  });

  it("a guardian with two seated children gets two notices", async () => {
    const a = await student("Amina");
    const b = await student("Barira");
    const g = await guardianFor(a, b);
    await plan(TODAY, a, b, true);
    await emitExamSeatDayNotices(NOW);
    const rows = await Notification.find({ recipientGuardianId: g }).lean();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.bodyBn).join(" ")).toMatch(/Amina[\s\S]*Barira|Barira[\s\S]*Amina/);
  });
});
