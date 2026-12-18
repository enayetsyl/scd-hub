/**
 * remindScriptBatch (paper tracker) — real service on in-memory Mongo: the recipient and screen target,
 * the RETURNED / CANCELLED / return-recorded refusals, and the once-per-Dhaka-day dedupe.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { ExamScriptBatch } from "../modules/exams/models/ExamScriptBatch";
import { Notification } from "../modules/notifications/models/Notification";
import { remindScriptBatch } from "../modules/exams/services/ExamScriptBatchService";
import { MY_SCRIPTS_SCREEN_TARGET } from "../modules/exams/services/ExamScriptGroupService";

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
  await Promise.all([ExamScriptBatch, Notification].map((m) => (m as unknown as mongoose.Model<unknown>).deleteMany({})));
});

const teacher = new Types.ObjectId();
async function batch(extra: Record<string, unknown> = {}): Promise<string> {
  const r = await ExamScriptBatch.collection.insertOne({
    examId: new Types.ObjectId(), paperId: new Types.ObjectId(), round: 1, teacherUserId: teacher,
    studentIds: [new Types.ObjectId(), new Types.ObjectId()], status: "ACCEPTED", issuedBy: new Types.ObjectId(),
    issuedAt: new Date(), ...extra,
  });
  return String(r.insertedId);
}

describe("remindScriptBatch", () => {
  it("sends one notice to the holder that opens their own screen", async () => {
    const id = await batch();
    expect(await remindScriptBatch(id)).toBe(true);
    const rows = await Notification.find({});
    expect(rows).toHaveLength(1);
    expect(String(rows[0].recipientUserId)).toBe(String(teacher));
    expect(rows[0].refs?.screenTarget).toBe(MY_SCRIPTS_SCREEN_TARGET);
  });

  it("a second reminder on the same Dhaka day is a no-op; the next Dhaka day sends again", async () => {
    const id = await batch();
    // 20:00 UTC and 23:00 UTC of 10 Dec are 02:00 and 05:00 on 11 Dec in Dhaka — the SAME Dhaka day.
    const a = new Date("2026-12-10T20:00:00Z");
    const b = new Date("2026-12-10T23:00:00Z");
    expect(await remindScriptBatch(id, undefined, a)).toBe(true);
    expect(await remindScriptBatch(id, undefined, b)).toBe(false);
    // 12 Dec 01:00 UTC is 12 Dec 07:00 in Dhaka — a new Dhaka day.
    expect(await remindScriptBatch(id, undefined, new Date("2026-12-12T01:00:00Z"))).toBe(true);
    expect(await Notification.countDocuments({})).toBe(2);
  });

  it("refuses a RETURNED, a CANCELLED and a return-recorded batch, and a bad id", async () => {
    await expect(remindScriptBatch(await batch({ status: "RETURNED" }))).rejects.toThrow();
    await expect(remindScriptBatch(await batch({ status: "CANCELLED" }))).rejects.toThrow();
    await expect(
      remindScriptBatch(await batch({ status: "SUBMITTED", returnCustodyEventId: new Types.ObjectId() })),
    ).rejects.toThrow();
    await expect(remindScriptBatch("nope")).rejects.toThrow();
    expect(await Notification.countDocuments({})).toBe(0);
  });

  it("a handed-in batch whose return is not yet recorded can still be reminded", async () => {
    expect(await remindScriptBatch(await batch({ status: "SUBMITTED" }))).toBe(true);
  });
});
