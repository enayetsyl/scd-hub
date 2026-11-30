/**
 * Room envelope handover ("খাম দিন", owner 30 Nov 2026) — real services on in-memory Mongo.
 *
 *   give      refuses no-permission / no-invigilator / empty room / a second live envelope; notifies the invigilator
 *   accept    the existing acknowledge: equal -> ACKNOWLEDGED, different -> note required -> DISPUTED
 *   return    only that room's invigilator, only after accepting, scripts once, unused optional
 *   office    accepts the returned scripts (anyActor), never the teacher who handed them back
 *   status    envelope / scripts / unused per room; events stay exam-wide so no per-paper balance moves
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { AppContext } from "../context";
import { Exam } from "../modules/exams/models/Exam";
import { ExamRoutine } from "../modules/exams/models/ExamRoutine";
import { ExamSeatPlan } from "../modules/exams/models/ExamSeatPlan";
import { ExamCustodyEvent } from "../modules/exams/models/ExamCustodyEvent";
import { Class } from "../modules/foundation/models/Class";
import { Student } from "../modules/foundation/models/Student";
import { User } from "../modules/foundation/models/User";
import { Notification } from "../modules/notifications/models/Notification";
import { Audit } from "../modules/platform/models/Audit";
import { acknowledgeHandover } from "../modules/exams/services/ExamCustodyService";
import {
  acknowledgeEnvelopeReturn,
  envelopeLineOf,
  examEnvelopeStatus,
  giveEnvelope,
  myExamEnvelopeStatus,
  returnRoomScripts,
} from "../modules/exams/services/ExamEnvelopeService";
import { importExamSeatPlans, publishExamSeatPlan, examSeatPlans } from "../modules/exams/services/ExamSeatPlanService";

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

beforeEach(async () => {
  await Promise.all(
    [Exam, ExamRoutine, ExamSeatPlan, ExamCustodyEvent, Class, Student, User, Notification, Audit].map((m) =>
      (m as unknown as mongoose.Model<unknown>).deleteMany({}),
    ),
  );
  officeId = (await User.collection.insertOne({ name: "Office Clerk", role: "OFFICE", active: true, phone: "01700000001" })).insertedId.toString();
});

const D1 = "2099-12-01";
const OFFICE_PERMS = ["exam_routine:manage", "exam_routine:view"];

let officeId = "";
const office = (userId: string = officeId): AppContext =>
  ({ auth: { userId, role: "OFFICE", permissions: OFFICE_PERMS } }) as unknown as AppContext;
const teacherCtx = (userId: string): AppContext =>
  ({ auth: { userId, role: "TEACHER", permissions: ["exam_routine:view", "exam_custody:hand_over", "exam_custody:acknowledge"] } }) as unknown as AppContext;

let seq = 0;
async function user(name: string, role = "TEACHER") {
  seq += 1;
  const r = await User.collection.insertOne({ name, role, active: true, phone: `0170${String(3000000 + seq)}` });
  return r.insertedId.toString();
}

const seat = (name: string, cls: string, id: string) => ({ name, cls, id });

async function setup() {
  const yearId = new Types.ObjectId();
  const exam = await Exam.collection.insertOne({ academicYearId: yearId, term: "ANNUAL", name: "Annual 2099", createdBy: new Types.ObjectId() });
  const c2 = await Class.collection.insertOne({ level: 2, nameBn: "২য় শ্রেণি", academicYearId: yearId, active: true });
  const sectionId = new Types.ObjectId();
  const mk = async (name: string, schoolId: string) =>
    (await Student.collection.insertOne({ name, schoolId, classId: c2.insertedId, sectionId, gender: "female", active: true })).insertedId.toString();
  const a = await mk("Amina Rahman", "0059");
  const b = await mk("Barira Noor", "0103");
  const c = await mk("Camila Hasan", "0201");
  await ExamRoutine.collection.insertOne({
    examId: exam.insertedId,
    noteBn: "",
    updatedBy: new Types.ObjectId(),
    slots: [{ classId: c2.insertedId, dateKey: D1, subject: "BAN", kind: "WRITTEN", start: "07:30", end: "10:30", note: "" }],
  });
  const razia = await user("Razia");
  const json = JSON.stringify([
    {
      dateKey: D1,
      rooms: [
        { no: 1, title: "কক্ষ ১", invigilator: "Razia", tables: [{ t: 1, row: 0, side: "L", seats: [seat("Amina Rahman", "C2", a), seat("Barira Noor", "C2", b)] }] },
        // students but nobody to hand the envelope to
        { no: 2, title: "কক্ষ ২", tables: [{ t: 1, row: 0, side: "L", seats: [seat("Camila Hasan", "C2", c), null] }] },
        // an invigilator but no student
        { no: 3, title: "কক্ষ ৩", invigilator: "Razia", tables: [{ t: 1, row: 0, side: "L", seats: [null, null] }] },
      ],
      support: {},
    },
  ]);
  await importExamSeatPlans(office(), exam.insertedId.toString(), json, false);
  const [row] = await examSeatPlans(office(), exam.insertedId.toString());
  // "খাম দিন" needs a published plan (the invigilator's duty screen lists published plans only).
  await ExamSeatPlan.collection.updateOne({ _id: new Types.ObjectId(row!.id) }, { $set: { publishedAt: new Date() } });
  return { examId: exam.insertedId.toString(), planId: row!.id, razia };
}

const room = async (planId: string, no: number) => (await examEnvelopeStatus(planId)).find((r) => r.roomNo === no);

describe("room envelope handover", () => {
  it("refuses without permission, without an invigilator, for an empty room, and a second live envelope", async () => {
    const s = await setup();
    await expect(giveEnvelope(teacherCtx(s.razia), s.planId, 1)).rejects.toThrow("অনুমতি");
    await expect(giveEnvelope(office(), s.planId, 2)).rejects.toThrow("পরিদর্শক");
    await expect(giveEnvelope(office(), s.planId, 3)).rejects.toThrow();

    const given = await giveEnvelope(office(), s.planId, 1);
    expect(given.envelope).toMatchObject({ declared: 2, counted: null, status: "PENDING_ACK", toName: "Razia" });
    expect(given.counts).toEqual([{ label: expect.any(String), count: 2 }]);
    await expect(giveEnvelope(office(), s.planId, 1)).rejects.toThrow("আগেই দেওয়া");

    // The invigilator is told through the existing handover notification.
    const notes = await Notification.find({ kind: "EXAM_CUSTODY_HANDOVER" });
    expect(notes).toHaveLength(1);
    expect(String(notes[0]!.recipientUserId)).toBe(s.razia);
  });

  it("a withdrawn envelope can be given again", async () => {
    const s = await setup();
    const first = await giveEnvelope(office(), s.planId, 1);
    await ExamCustodyEvent.updateOne({ _id: first.envelope!.eventId }, { $set: { status: "CANCELLED" } });
    const again = await giveEnvelope(office(), s.planId, 1);
    expect(again.envelope!.eventId).not.toBe(first.envelope!.eventId);
  });

  it("the invigilator accepts: a mismatch needs a note and is kept as DISPUTED; equal is ACKNOWLEDGED", async () => {
    const s = await setup();
    const given = await giveEnvelope(office(), s.planId, 1);
    const id = given.envelope!.eventId;
    await expect(acknowledgeHandover(id, 1, null, s.razia)).rejects.toThrow("কারণ");
    // Only the named receiver.
    await expect(acknowledgeHandover(id, 2, null, new Types.ObjectId().toString())).rejects.toThrow("কেবল তিনিই");
    const ok = await acknowledgeHandover(id, 2, null, s.razia);
    expect(ok.status).toBe("ACKNOWLEDGED");
    expect((await room(s.planId, 1))!.envelope).toMatchObject({ declared: 2, counted: 2, status: "ACKNOWLEDGED" });
  });

  it("a disputed envelope still lets the room hand its scripts back", async () => {
    const s = await setup();
    const given = await giveEnvelope(office(), s.planId, 1);
    await acknowledgeHandover(given.envelope!.eventId, 1, "একটি কম ছিল", s.razia);
    expect((await room(s.planId, 1))!.envelope).toMatchObject({ declared: 2, counted: 1, status: "DISPUTED", note: "একটি কম ছিল" });
    const back = await returnRoomScripts(teacherCtx(s.razia), s.planId, 1, 2, 0);
    expect(back.scriptsBack).toMatchObject({ declared: 2, status: "PENDING_ACK" });
  });

  it("scripts back: only the room's invigilator, only after accepting, once; unused is optional", async () => {
    const s = await setup();
    const given = await giveEnvelope(office(), s.planId, 1);
    await expect(returnRoomScripts(teacherCtx(s.razia), s.planId, 1, 2, 0)).rejects.toThrow("আগে খাম গ্রহণ");
    await acknowledgeHandover(given.envelope!.eventId, 2, null, s.razia);

    const other = await user("Other");
    await expect(returnRoomScripts(teacherCtx(other), s.planId, 1, 2, 0)).rejects.toThrow("কেবল এই কক্ষের পরিদর্শক");
    await expect(returnRoomScripts(teacherCtx(s.razia), s.planId, 1, -1, 0)).rejects.toThrow("সংখ্যা");

    const back = await returnRoomScripts(teacherCtx(s.razia), s.planId, 1, 1, 1);
    expect(back.scriptsBack).toMatchObject({ declared: 1, status: "PENDING_ACK", toName: expect.any(String) });
    expect(back.unusedBack).toMatchObject({ declared: 1, status: "PENDING_ACK" });
    await expect(returnRoomScripts(teacherCtx(s.razia), s.planId, 1, 1, 0)).rejects.toThrow("আগেই জমা");

  });

  it("no unused papers -> no unused event", async () => {
    const s = await setup();
    const g = await giveEnvelope(office(), s.planId, 1);
    await acknowledgeHandover(g.envelope!.eventId, 2, null, s.razia);
    const b = await returnRoomScripts(teacherCtx(s.razia), s.planId, 1, 2, 0);
    expect(b.unusedBack).toBeNull();
  });

  it("the Office accepts the returned scripts (any Office holder, with its own count); never the teacher", async () => {
    const s = await setup();
    const giver = officeId;
    const given = await giveEnvelope(office(giver), s.planId, 1);
    await acknowledgeHandover(given.envelope!.eventId, 2, null, s.razia);
    const back = await returnRoomScripts(teacherCtx(s.razia), s.planId, 1, 2, 1);
    const scriptsId = back.scriptsBack!.eventId;
    const unusedId = back.unusedBack!.eventId;

    // The returned events are addressed to the Office user who gave the envelope.
    expect((await ExamCustodyEvent.findById(scriptsId))!.toUserId.toString()).toBe(giver);

    await expect(acknowledgeEnvelopeReturn(teacherCtx(s.razia), scriptsId, 2, null)).rejects.toThrow("অনুমতি");
    // The envelope itself is not a returned item.
    await expect(acknowledgeEnvelopeReturn(office(), given.envelope!.eventId, 2, null)).rejects.toThrow("খাতা জমার");

    // A different Office user signs; a mismatch needs the note.
    const colleague = office(new Types.ObjectId().toString());
    await expect(acknowledgeEnvelopeReturn(colleague, scriptsId, 1, null)).rejects.toThrow("কারণ");
    const done = await acknowledgeEnvelopeReturn(colleague, scriptsId, 2, null);
    expect(done.scriptsBack).toMatchObject({ declared: 2, counted: 2, status: "ACKNOWLEDGED" });
    const disputed = await acknowledgeEnvelopeReturn(colleague, unusedId, 0, "একটিও পাইনি");
    expect(disputed.unusedBack).toMatchObject({ declared: 1, counted: 0, status: "DISPUTED" });
    await expect(acknowledgeEnvelopeReturn(colleague, scriptsId, 2, null)).rejects.toThrow("আগেই নিষ্পত্তি");
  });

  it("the Office user who is also the one handing back cannot sign their own return", async () => {
    const s = await setup();
    const given = await giveEnvelope(office(), s.planId, 1);
    await acknowledgeHandover(given.envelope!.eventId, 2, null, s.razia);
    const back = await returnRoomScripts(teacherCtx(s.razia), s.planId, 1, 2, 0);
    const asRazia = { auth: { userId: s.razia, role: "OFFICE", permissions: OFFICE_PERMS } } as unknown as AppContext;
    await expect(acknowledgeEnvelopeReturn(asRazia, back.scriptsBack!.eventId, 2, null)).rejects.toThrow("নিজে");
  });

  it("status shape per room, the invigilator's own read, and exam-wide events (no per-paper balance moves)", async () => {
    const s = await setup();
    const before = await examEnvelopeStatus(s.planId);
    // Rooms with no student are left out.
    expect(before.map((r) => r.roomNo)).toEqual([1, 2]);
    expect(before[0]).toMatchObject({ planId: s.planId, dateKey: D1, total: 2, invigilatorName: "Razia", envelope: null, scriptsBack: null, unusedBack: null });

    const given = await giveEnvelope(office(), s.planId, 1);
    await acknowledgeHandover(given.envelope!.eventId, 2, null, s.razia);
    await returnRoomScripts(teacherCtx(s.razia), s.planId, 1, 2, 1);

    // The caller's own rooms need a PUBLISHED plan (the fixture publishes it — giving an envelope requires that).
    await ExamSeatPlan.collection.updateOne({ _id: new Types.ObjectId(s.planId) }, { $set: { publishedAt: null } });
    expect(await myExamEnvelopeStatus(teacherCtx(s.razia))).toEqual([]);
    await publishExamSeatPlan(office(), s.planId, true);
    const mine = await myExamEnvelopeStatus(teacherCtx(s.razia));
    expect(mine.map((r) => r.roomNo)).toEqual([1]);
    expect(mine[0]!.envelope!.status).toBe("ACKNOWLEDGED");
    expect(mine[0]!.scriptsBack!.status).toBe("PENDING_ACK");

    const events = await ExamCustodyEvent.find({});
    expect(events).toHaveLength(3);
    expect(events.every((e) => !e.paperId)).toBe(true);
    expect(events.map((e) => e.stage).sort()).toEqual(["QUESTION_ISSUE", "QUESTION_RETURN_UNUSED", "SCRIPT_RETURN"]);
    expect(envelopeLineOf(events[0]!.envelope)).toMatch(/^কক্ষ ১ · .+ ×২$/);
  });
});
