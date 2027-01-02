/**
 * EF-1 (D-#1690) — exam seat plan, real services on in-memory Mongo.
 *
 *   import     resolves a seat by ObjectId, by schoolId (numeric: "0059" = "59") or by name in the
 *              class; reports what did not match; refuses to overwrite a published day without force
 *   swap       swaps two seats (also into an empty seat, also inside one table)
 *   envelopes  count per paper per room, Arabic by the child's own book
 *   flags      same-paper neighbours across table, front-back and aisle
 *   visibility unpublished plans are invisible to a teacher and a guardian; a guardian sees only own child
 *   publish    tells each teacher and each guardian once, never again
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { AppContext } from "../context";
import { Exam } from "../modules/exams/models/Exam";
import { ExamRoutine } from "../modules/exams/models/ExamRoutine";
import { ExamSeatPlan } from "../modules/exams/models/ExamSeatPlan";
import { Class } from "../modules/foundation/models/Class";
import { Guardian } from "../modules/foundation/models/Guardian";
import { GuardianLink } from "../modules/foundation/models/GuardianLink";
import { Student } from "../modules/foundation/models/Student";
import { User } from "../modules/foundation/models/User";
import { SubjectGroup } from "../modules/routine/models/SubjectGroup";
import { SubjectGroupMembership } from "../modules/routine/models/SubjectGroupMembership";
import { Notification } from "../modules/notifications/models/Notification";
import { Audit } from "../modules/platform/models/Audit";
import {
  addExamSeatPlanComment,
  renameExamRoom,
  resolveExamSeatPlanComment,
  examSeatPlan,
  examSeatPlans,
  examSeatSearch,
  guardianExamSeats,
  importExamSeatPlans,
  myExamSeatDuties,
  publishExamSeatPlan,
  setRoomInvigilator,
  setSupport,
  swapSeats,
} from "../modules/exams/services/ExamSeatPlanService";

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
    [Exam, ExamRoutine, ExamSeatPlan, Class, Student, User, Guardian, GuardianLink, SubjectGroup, SubjectGroupMembership, Notification, Audit].map((m) =>
      (m as unknown as mongoose.Model<unknown>).deleteMany({}),
    ),
  );
});

const D1 = "2099-12-01";
const D2 = "2099-12-03";

const manager = (): AppContext =>
  ({ auth: { userId: new Types.ObjectId().toString(), role: "OFFICE", permissions: ["exam_routine:manage", "exam_routine:view"] } }) as unknown as AppContext;
const teacherCtx = (userId: string): AppContext =>
  ({ auth: { userId, role: "TEACHER", permissions: ["exam_routine:view"] } }) as unknown as AppContext;
const guardianCtx = (guardianId: string): AppContext =>
  ({ auth: { userId: guardianId, role: "GUARDIAN", permissions: ["guardian:read_child"] } }) as unknown as AppContext;

let seq = 0;
async function teacher(name: string) {
  seq += 1;
  const r = await User.collection.insertOne({ name, role: "TEACHER", active: true, phone: `0170${String(2000000 + seq)}` });
  return r.insertedId.toString();
}

async function guardianOf(studentId: string) {
  seq += 1;
  const g = await Guardian.collection.insertOne({
    identifierKind: "phone",
    identifier: `0191${seq}`,
    name: `G${seq}`,
    loginEnabled: true,
    active: true,
  });
  await GuardianLink.collection.insertOne({ guardianId: g.insertedId, studentId: new Types.ObjectId(studentId), relation: "Father", active: true });
  return g.insertedId.toString();
}

async function setup() {
  const yearId = new Types.ObjectId();
  const exam = await Exam.collection.insertOne({ academicYearId: yearId, term: "ANNUAL", name: "Annual 2099", createdBy: new Types.ObjectId() });
  const c2 = await Class.collection.insertOne({ level: 2, nameBn: "২য় শ্রেণি", academicYearId: yearId, active: true });
  const c3 = await Class.collection.insertOne({ level: 3, nameBn: "৩য় শ্রেণি", academicYearId: yearId, active: true });
  const sectionId = new Types.ObjectId();
  const mk = async (name: string, schoolId: string, classId: Types.ObjectId) =>
    (await Student.collection.insertOne({ name, schoolId, classId, sectionId, gender: "female", active: true })).insertedId.toString();
  const amina = await mk("Amina Rahman", "0059", c2.insertedId);
  const barira = await mk("Barira Noor", "103", c2.insertedId);
  const camila = await mk("Camila Hasan", "0201", c3.insertedId);
  const dina = await mk("Dina Akter", "0202", c3.insertedId);
  await ExamRoutine.collection.insertOne({
    examId: exam.insertedId,
    noteBn: "",
    updatedBy: new Types.ObjectId(),
    slots: [
      { classId: c2.insertedId, dateKey: D1, subject: "BAN", kind: "WRITTEN", start: "07:30", end: "10:30", note: "" },
      { classId: c3.insertedId, dateKey: D1, subject: "MATH", kind: "WRITTEN", start: "07:30", end: "10:30", note: "" },
      { classId: c2.insertedId, dateKey: D2, subject: "ARABIC", kind: "WRITTEN", start: "07:30", end: "10:30", note: "" },
      { classId: c3.insertedId, dateKey: D2, subject: "ARABIC", kind: "WRITTEN", start: "07:30", end: "10:30", note: "" },
    ],
  });
  return { examId: exam.insertedId.toString(), c2: c2.insertedId.toString(), c3: c3.insertedId.toString(), amina, barira, camila, dina };
}

const day = (dateKey: string, tables: unknown[], extra: Record<string, unknown> = {}) => ({
  dateKey,
  rooms: [{ no: 1, title: "কক্ষ ১", tables, invigilator: "Razia", ...extra }],
  support: { boys: "Yousuf", girls: "Nuha" },
});
const seat = (name: string, cls: string, id: string) => ({ name, cls, id });

describe("exam seat plan (EF-1)", () => {
  it("imports by ObjectId, by schoolId (0059 = 59) and by name; reports the rest; staff by name", async () => {
    const s = await setup();
    const razia = await teacher("Razia");
    await teacher("Yousuf");
    const json = JSON.stringify([
      day(D1, [
        // ObjectId, schoolId "59" (stored as "0059"), schoolId "0103" (stored as "103")
        { t: 1, row: 0, side: "L", seats: [seat("Amina Rahman", "C2", s.amina), seat("Barira Noor", "C2", "0103")] },
        // an id that matches nobody -> falls to the exact name within the class; the 2nd is unknown
        { t: 2, row: 0, side: "R", seats: [seat("Camila Hasan", "C3", "9999"), seat("Nobody Here", "C3", "7777")] },
        { t: 3, row: 1, side: "L", seats: [seat("Dina Akter", "C3", "202"), null] },
      ]),
    ]);
    const rep = await importExamSeatPlans(manager(), s.examId, json, false);
    expect(rep.created).toBe(1);
    expect(rep.unmatchedSeats).toHaveLength(1);
    expect(rep.unmatchedSeats[0]!.name).toBe("Nobody Here");
    // Nuha is not a user -> reported; Yousuf and Razia resolved.
    expect(rep.unmatchedStaff).toEqual(["Nuha"]);

    const [row] = await examSeatPlans(manager(), s.examId);
    expect(row!.studentCount).toBe(4);
    const plan = await examSeatPlan(manager(), row!.id);
    expect(plan.rooms[0]!.invigilatorUserId).toBe(razia);
    expect(plan.rooms[0]!.tables[0]!.seats.map((x) => x.name)).toEqual(["Amina Rahman", "Barira Noor"]);
    expect(plan.rooms[0]!.tables[1]!.seats.map((x) => x.name)).toEqual(["Camila Hasan", ""]);
    expect(plan.rooms[0]!.tables[2]!.seats[0]!.name).toBe("Dina Akter");
  });

  it("a published day is kept on re-import unless force", async () => {
    const s = await setup();
    const tables = [{ t: 1, row: 0, side: "L", seats: [seat("Amina Rahman", "C2", s.amina), null] }];
    await importExamSeatPlans(manager(), s.examId, JSON.stringify([day(D1, tables)]), false);
    const [row] = await examSeatPlans(manager(), s.examId);
    await publishExamSeatPlan(manager(), row!.id, true);
    const again = await importExamSeatPlans(manager(), s.examId, JSON.stringify([day(D1, tables)]), false);
    expect(again.skippedPublished).toEqual([D1]);
    expect(again.updated).toBe(0);
    const forced = await importExamSeatPlans(manager(), s.examId, JSON.stringify([day(D1, tables)]), true);
    expect(forced.updated).toBe(1);
    expect((await examSeatPlans(manager(), s.examId))[0]!.published).toBe(false);
  });

  it("swaps two seats, into an empty seat, and inside one table", async () => {
    const s = await setup();
    const tables = [
      { t: 1, row: 0, side: "L", seats: [seat("Amina Rahman", "C2", s.amina), seat("Camila Hasan", "C3", s.camila)] },
      { t: 2, row: 0, side: "R", seats: [null, seat("Dina Akter", "C3", s.dina)] },
    ];
    await importExamSeatPlans(manager(), s.examId, JSON.stringify([day(D1, tables)]), false);
    const [row] = await examSeatPlans(manager(), s.examId);
    let plan = await swapSeats(manager(), row!.id, { roomNo: 1, t: 1, i: 0 }, { roomNo: 1, t: 2, i: 0 });
    expect(plan.rooms[0]!.tables[0]!.seats.map((x) => x.name)).toEqual(["", "Camila Hasan"]);
    expect(plan.rooms[0]!.tables[1]!.seats.map((x) => x.name)).toEqual(["Amina Rahman", "Dina Akter"]);
    plan = await swapSeats(manager(), row!.id, { roomNo: 1, t: 2, i: 0 }, { roomNo: 1, t: 2, i: 1 });
    expect(plan.rooms[0]!.tables[1]!.seats.map((x) => x.name)).toEqual(["Dina Akter", "Amina Rahman"]);
    await expect(swapSeats(manager(), row!.id, { roomNo: 1, t: 9, i: 0 }, { roomNo: 1, t: 1, i: 0 })).rejects.toThrow("আসনটি পাওয়া যায়নি");
  });

  it("envelopes count per paper per room (Arabic by book); flags same-paper neighbours", async () => {
    const s = await setup();
    // D1: C2 Bangla, C3 Maths. Two C2 children share a table -> a SIDE flag; a C3 child behind Amina is fine.
    const tables = [
      { t: 1, row: 0, side: "L", seats: [seat("Amina Rahman", "C2", s.amina), seat("Barira Noor", "C2", s.barira)] },
      { t: 2, row: 1, side: "L", seats: [seat("Camila Hasan", "C3", s.camila), seat("Dina Akter", "C3", s.dina)] },
    ];
    await importExamSeatPlans(manager(), s.examId, JSON.stringify([day(D1, tables)]), false);
    const rows = await examSeatPlans(manager(), s.examId);
    const plan = await examSeatPlan(manager(), rows[0]!.id);
    expect(plan.envelopes.envelopeCount).toBe(1);
    expect(plan.envelopes.rooms[0]!.total).toBe(4);
    expect(plan.envelopes.labels.map((l) => [l.label, l.count]).sort()).toEqual(
      [
        ["২য় শ্রেণি — বাংলা", 2],
        ["৩য় শ্রেণি — গণিত", 2],
      ].sort(),
    );
    const kinds = plan.flags.map((f) => f.kind).sort();
    expect(kinds).toEqual(["SIDE", "SIDE"]);

    // D2: Arabic. Amina + Camila (different classes) both in Book 2 across the aisle -> AISLE flag by BOOK;
    // Barira in Book 1 is fine.
    const grp = await SubjectGroup.collection.insertOne({ track: "arabic", level: "Book 2", gender: "girls", code: "AR2G", nameBn: "Book 2 (বালিকা)", active: true });
    const grp1 = await SubjectGroup.collection.insertOne({ track: "arabic", level: "Book 1", gender: "girls", code: "AR1G", nameBn: "Book 1 (বালিকা)", active: true });
    for (const [st, g] of [[s.amina, grp], [s.camila, grp], [s.barira, grp1]] as const) {
      await SubjectGroupMembership.collection.insertOne({ groupId: g.insertedId, studentId: new Types.ObjectId(st), track: "arabic" });
    }
    const t2 = [
      { t: 1, row: 0, side: "L", seats: [seat("Barira Noor", "C2", s.barira), seat("Amina Rahman", "C2", s.amina)] },
      { t: 2, row: 0, side: "R", seats: [seat("Camila Hasan", "C3", s.camila), null] },
    ];
    await importExamSeatPlans(manager(), s.examId, JSON.stringify([day(D2, t2)]), false);
    const d2 = (await examSeatPlans(manager(), s.examId)).find((r) => r.dateKey === D2)!;
    const plan2 = await examSeatPlan(manager(), d2.id);
    expect(plan2.envelopes.labels.map((l) => [l.label, l.count]).sort()).toEqual([["আরবি — Book 1", 1], ["আরবি — Book 2", 2]]);
    expect(plan2.flags.map((f) => f.kind)).toEqual(["AISLE"]);
    expect(plan2.flags[0]!.label).toBe("আরবি — Book 2");
  });

  it("a circle room keeps one seat per place; a second seat is reported", async () => {
    const s = await setup();
    const tables = [{ t: 1, row: 0, side: "C", seats: [seat("Amina Rahman", "C2", s.amina), seat("Barira Noor", "C2", s.barira)] }];
    const rep = await importExamSeatPlans(manager(), s.examId, JSON.stringify([day(D1, tables, { layout: "circle" })]), false);
    expect(rep.unmatchedSeats.map((x) => x.name)).toEqual(["Barira Noor"]);
    const [row] = await examSeatPlans(manager(), s.examId);
    expect(row!.studentCount).toBe(1);
  });

  it("a floor circle of one class is never flagged (Nursery sits together by design)", async () => {
    const s = await setup();
    const tables = [
      { t: 1, row: 0, side: "C", seats: [seat("Amina Rahman", "C2", s.amina)] },
      { t: 2, row: 0, side: "C", seats: [seat("Barira Noor", "C2", s.barira)] },
    ];
    await importExamSeatPlans(manager(), s.examId, JSON.stringify([day(D1, tables, { layout: "circle" })]), false);
    const [row] = await examSeatPlans(manager(), s.examId);
    const plan = await examSeatPlan(manager(), row!.id);
    expect(plan.flags).toEqual([]);
  });

  it("two written papers on one day count as two envelope columns", async () => {
    const s = await setup();
    await ExamRoutine.collection.updateOne(
      { examId: new Types.ObjectId(s.examId) },
      { $push: { slots: { classId: new Types.ObjectId(s.c2), dateKey: D1, subject: "MATH", kind: "WRITTEN", start: "11:00", end: "12:00", note: "" } } } as never,
    );
    const tables = [{ t: 1, row: 0, side: "L", seats: [seat("Amina Rahman", "C2", s.amina), seat("Barira Noor", "C2", s.barira)] }];
    await importExamSeatPlans(manager(), s.examId, JSON.stringify([day(D1, tables)]), false);
    const rows = await examSeatPlans(manager(), s.examId);
    const plan = await examSeatPlan(manager(), rows[0]!.id);
    const labels = plan.envelopes.labels.map((l) => l.label);
    expect(labels.some((l) => l.includes(" + "))).toBe(false);
    expect(plan.envelopes.labels.every((l) => l.count === 2)).toBe(true);
    expect(labels).toHaveLength(2);
  });

  it("setting an invigilator or the support teachers is audited", async () => {
    const s = await setup();
    const razia = await teacher("Razia");
    const tables = [{ t: 1, row: 0, side: "L", seats: [seat("Amina Rahman", "C2", s.amina), null] }];
    await importExamSeatPlans(manager(), s.examId, JSON.stringify([day(D1, tables)]), false);
    const [row] = await examSeatPlans(manager(), s.examId);
    await setRoomInvigilator(manager(), row!.id, 1, razia);
    await setSupport(manager(), row!.id, razia, null);
    expect(await Audit.countDocuments({ eventKind: "EXAM_SEAT_PLAN_STAFF_SET" })).toBe(2);
  });

  it("unpublished is invisible to teacher and guardian; a guardian sees only the own child", async () => {
    const s = await setup();
    const razia = await teacher("Razia");
    const other = await teacher("Other");
    const gAmina = await guardianOf(s.amina);
    const gCamila = await guardianOf(s.camila);
    const tables = [
      { t: 1, row: 0, side: "L", seats: [seat("Amina Rahman", "C2", s.amina), null] },
      { t: 2, row: 0, side: "R", seats: [null, seat("Camila Hasan", "C3", s.camila)] },
    ];
    await importExamSeatPlans(manager(), s.examId, JSON.stringify([day(D1, tables)]), false);
    const [row] = await examSeatPlans(manager(), s.examId);

    expect(await myExamSeatDuties(teacherCtx(razia), null)).toEqual([]);
    expect(await guardianExamSeats(guardianCtx(gAmina), s.amina)).toEqual([]);

    await publishExamSeatPlan(manager(), row!.id, true);
    const mine = await myExamSeatDuties(teacherCtx(razia), s.examId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ kind: "ROOM", roomNo: 1, studentCount: 2, dateKey: D1 });
    expect(await myExamSeatDuties(teacherCtx(other), null)).toEqual([]);

    const seats = await guardianExamSeats(guardianCtx(gAmina), s.amina);
    expect(seats).toEqual([expect.objectContaining({ dateKey: D1, roomNo: 1, tableNo: 1, tableSide: "L", seatNo: 1 })]);
    expect((await guardianExamSeats(guardianCtx(gCamila), s.camila))[0]).toMatchObject({ tableNo: 2, tableSide: "R", seatNo: 2 });
    // a guardian cannot read another family's child, and a teacher cannot call the guardian query
    await expect(guardianExamSeats(guardianCtx(gAmina), s.camila)).rejects.toThrow();
    await expect(guardianExamSeats(teacherCtx(razia), s.amina)).rejects.toThrow();
    // once published a teacher may read the day (read-only; the unpublished case is in "teacher view + search")
    expect((await examSeatPlan(teacherCtx(razia), row!.id)).published).toBe(true);
  });

  it("publish tells each teacher and each guardian once; a re-publish repeats nothing", async () => {
    const s = await setup();
    const razia = await teacher("Razia");
    const yousuf = await teacher("Yousuf");
    const gAmina = await guardianOf(s.amina);
    const gBarira = await guardianOf(s.barira);
    const tables = [{ t: 1, row: 0, side: "L", seats: [seat("Amina Rahman", "C2", s.amina), seat("Barira Noor", "C2", s.barira)] }];
    await importExamSeatPlans(manager(), s.examId, JSON.stringify([day(D1, tables)]), false);
    const [row] = await examSeatPlans(manager(), s.examId);

    await publishExamSeatPlan(manager(), row!.id, true);
    const all = await Notification.find({ kind: "EXAM_SEAT_PLAN_PUBLISHED" });
    expect(all).toHaveLength(4);
    expect(all.filter((n) => n.recipientUserId && [razia, yousuf].includes(String(n.recipientUserId)))).toHaveLength(2);
    expect(all.filter((n) => n.recipientGuardianId && [gAmina, gBarira].includes(String(n.recipientGuardianId)))).toHaveLength(2);

    await publishExamSeatPlan(manager(), row!.id, false);
    await publishExamSeatPlan(manager(), row!.id, true);
    expect(await Notification.countDocuments({ kind: "EXAM_SEAT_PLAN_PUBLISHED" })).toBe(4);
    expect(await Audit.countDocuments({ eventKind: "EXAM_SEAT_PLAN_PUBLISHED" })).toBe(3);
  });

  it("an empty plan cannot be published", async () => {
    const s = await setup();
    await importExamSeatPlans(manager(), s.examId, JSON.stringify([day(D1, [{ t: 1, row: 0, side: "L", seats: [null, null] }])]), false);
    const [row] = await examSeatPlans(manager(), s.examId);
    await expect(publishExamSeatPlan(manager(), row!.id, true)).rejects.toThrow("কোনো শিক্ষার্থী নেই");
  });

  describe("room correction + check comments", () => {
    const planRooms = (extra: unknown[] = []) => [
      { no: 12, title: "নতুন কক্ষ", tables: [{ t: 1, row: 0, side: "L", seats: [null, null] }], invigilator: "Razia" },
      ...extra,
    ];
    async function twoDays() {
      const s = await setup();
      const body = (dateKey: string, extra: unknown[] = []) => ({ dateKey, rooms: planRooms(extra), support: {} });
      await importExamSeatPlans(
        manager(),
        s.examId,
        JSON.stringify([body(D1), body(D2, [{ no: 5, title: "কক্ষ ৫", tables: [{ t: 1, row: 0, side: "L", seats: [null, null] }] }])]),
        false,
      );
      const rows = await examSeatPlans(manager(), s.examId);
      return { s, d1: rows.find((r) => r.dateKey === D1)!.id, d2: rows.find((r) => r.dateKey === D2)!.id };
    }
    const principal = async () => {
      const r = await User.collection.insertOne({ name: "Principal", role: "PRINCIPAL", active: true, phone: `0171${Date.now() % 10000000}` });
      return r.insertedId.toString();
    };

    it("renames one day, or all days of the exam; a published day may be corrected", async () => {
      const { d1, d2 } = await twoDays();
      let p = await renameExamRoom(manager(), d1, 12, 7, "  কক্ষ ৭  ", false);
      expect(p.rooms.map((r) => [r.no, r.title])).toEqual([[7, "কক্ষ ৭"]]);
      expect((await examSeatPlan(manager(), d2)).rooms.map((r) => r.no).sort((a, b) => a - b)).toEqual([5, 12]);

      p = await renameExamRoom(manager(), d2, 12, 9, "কক্ষ ৯", true);
      expect(p.rooms.map((r) => r.no).sort((a, b) => a - b)).toEqual([5, 9]);
      // D1 had no room 12 any more (renamed above): it is untouched by the all-days run.
      expect((await examSeatPlan(manager(), d1)).rooms.map((r) => r.no)).toEqual([7]);
      expect(await Audit.countDocuments({ eventKind: "EXAM_SEAT_ROOM_RENAMED" })).toBe(2);

      // Published plan: a correction still goes through.
      await ExamSeatPlan.updateOne({ _id: d1 }, { publishedAt: new Date() });
      p = await renameExamRoom(manager(), d1, 7, 8, "কক্ষ ৮", false);
      expect(p.rooms[0]!.no).toBe(8);
    });

    it("refuses a number that another room already uses (naming the date) and a bad title", async () => {
      const { d2 } = await twoDays();
      await expect(renameExamRoom(manager(), d2, 12, 5, "কক্ষ ৫", false)).rejects.toThrow(D2);
      await expect(renameExamRoom(manager(), d2, 12, 6, "   ", false)).rejects.toThrow("কক্ষের নাম");
      await expect(renameExamRoom(manager(), d2, 12, 6, "x".repeat(81), false)).rejects.toThrow("কক্ষের নাম");
      expect((await examSeatPlan(manager(), d2)).rooms.map((r) => r.no).sort((a, b) => a - b)).toEqual([5, 12]);
    });

    it("all-days collision on ANY affected day refuses the whole change", async () => {
      const { d1, d2 } = await twoDays();
      // Renaming room 12 -> 5 on all days: D2 already has a 5.
      await expect(renameExamRoom(manager(), d1, 12, 5, "কক্ষ ৫", true)).rejects.toThrow(D2);
      expect((await examSeatPlan(manager(), d1)).rooms.map((r) => r.no)).toEqual([12]);
      expect(d2).toBeTruthy();
    });

    it("adds and resolves comments; open count in the summary; newest first", async () => {
      const { d1 } = await twoDays();
      let p = await addExamSeatPlanComment(manager(), d1, "  কক্ষ ১২-এর নম্বর ভুল  ", 12);
      p = await addExamSeatPlanComment(manager(), d1, "সব ঠিক আছে কিনা আবার দেখুন", null);
      expect(p.comments).toHaveLength(2);
      expect(p.comments[0]!.text).toBe("সব ঠিক আছে কিনা আবার দেখুন");
      expect(p.comments[1]!.roomNo).toBe(12);
      expect(p.comments[1]!.text).toBe("কক্ষ ১২-এর নম্বর ভুল");
      await expect(addExamSeatPlanComment(manager(), d1, "x", 99)).rejects.toThrow("কক্ষটি");
      await expect(addExamSeatPlanComment(manager(), d1, "   ", null)).rejects.toThrow("মন্তব্য");
      expect((await examSeatPlans(manager(), (await ExamSeatPlan.findById(d1))!.examId.toString())).find((r) => r.id === d1)!.openCommentCount).toBe(2);

      p = await resolveExamSeatPlanComment(manager(), d1, p.comments[1]!.id, true);
      expect(p.comments.find((c) => c.roomNo === 12)!.resolved).toBe(true);
      expect((await examSeatPlans(manager(), (await ExamSeatPlan.findById(d1))!.examId.toString())).find((r) => r.id === d1)!.openCommentCount).toBe(1);
      p = await resolveExamSeatPlanComment(manager(), d1, p.comments[1]!.id, false);
      expect(p.comments.every((c) => !c.resolved)).toBe(true);
    });

    it("a comment tells the Principal once and never its own author", async () => {
      const { d1 } = await twoDays();
      const pr = await principal();
      await addExamSeatPlanComment(manager(), d1, "ভুল আছে", 12);
      const rows = await Notification.find({ kind: "EXAM_SEAT_PLAN_COMMENT" });
      expect(rows).toHaveLength(1);
      expect(String(rows[0]!.recipientUserId)).toBe(pr);
      // Resolving does not notify again.
      const plan = await examSeatPlan(manager(), d1);
      await resolveExamSeatPlanComment(manager(), d1, plan.comments[0]!.id, true);
      expect(await Notification.countDocuments({ kind: "EXAM_SEAT_PLAN_COMMENT" })).toBe(1);
      // The Principal commenting is not told about their own comment.
      const own = { auth: { userId: pr, role: "PRINCIPAL", permissions: ["exam_routine:manage"] } } as unknown as AppContext;
      await addExamSeatPlanComment(own, d1, "আমার নিজের মন্তব্য", null);
      expect(await Notification.countDocuments({ kind: "EXAM_SEAT_PLAN_COMMENT" })).toBe(1);
    });

    it("a teacher without exam_routine:manage cannot rename or comment", async () => {
      const { d1 } = await twoDays();
      const t = teacherCtx(await teacher("Razia"));
      await expect(renameExamRoom(t, d1, 12, 3, "কক্ষ ৩", false)).rejects.toThrow("অনুমতি");
      await expect(addExamSeatPlanComment(t, d1, "hi", null)).rejects.toThrow("অনুমতি");
      await expect(resolveExamSeatPlanComment(t, d1, new Types.ObjectId().toString(), true)).rejects.toThrow("অনুমতি");
    });
  });

  describe("teacher view + search (3 Dec 2026)", () => {
    async function twoDays() {
      const s = await setup();
      const tables = [
        { t: 1, row: 0, side: "L", seats: [seat("Amina Rahman", "C2", s.amina), seat("Barira Noor", "C2", s.barira)] },
        { t: 2, row: 0, side: "R", seats: [seat("Camila Hasan", "C3", s.camila), null] },
      ];
      await importExamSeatPlans(manager(), s.examId, JSON.stringify([day(D1, tables), day(D2, tables)]), false);
      const rows = await examSeatPlans(manager(), s.examId);
      return { s, d1: rows.find((r) => r.dateKey === D1)!.id, d2: rows.find((r) => r.dateKey === D2)!.id };
    }

    it("a teacher lists published days only; the unpublished id is not found; comments are hidden", async () => {
      const { s, d1, d2 } = await twoDays();
      const t = teacherCtx(await teacher("Razia"));
      expect(await examSeatPlans(t, s.examId)).toEqual([]);
      await publishExamSeatPlan(manager(), d1, true);
      await addExamSeatPlanComment(manager(), d1, "check room 1", 1);
      const list = await examSeatPlans(t, s.examId);
      expect(list.map((r) => r.id)).toEqual([d1]);
      expect(list[0]!.openCommentCount).toBe(0);
      await expect(examSeatPlan(t, d2)).rejects.toThrow("পাওয়া যায়নি");
      const plan = await examSeatPlan(t, d1);
      expect(plan.comments).toEqual([]);
      expect(plan.rooms[0]!.tables).toHaveLength(2);
      // the manager still sees the comment and the unpublished day
      expect((await examSeatPlan(manager(), d1)).comments).toHaveLength(1);
      expect((await examSeatPlan(manager(), d2)).published).toBe(false);
    });

    it("a teacher cannot swap seats", async () => {
      const { d1 } = await twoDays();
      await publishExamSeatPlan(manager(), d1, true);
      const t = teacherCtx(await teacher("Razia"));
      await expect(swapSeats(t, d1, { roomNo: 1, t: 1, i: 0 }, { roomNo: 1, t: 1, i: 1 })).rejects.toThrow("অনুমতি");
    });

    it("search by a name part shows published days only for a teacher, all days for the manager", async () => {
      const { s, d1 } = await twoDays();
      await publishExamSeatPlan(manager(), d1, true);
      const t = teacherCtx(await teacher("Razia"));
      const hits = await examSeatSearch(t, s.examId, "  amin ");
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({ name: "Amina Rahman", schoolId: "0059", classLabelBn: "২য় শ্রেণি" });
      expect(hits[0]!.days).toHaveLength(1);
      expect(hits[0]!.days[0]).toMatchObject({ dateKey: D1, roomNo: 1, tableNo: 1, tableSide: "L", seatNo: 1, published: true });
      const all = await examSeatSearch(manager(), s.examId, "amin");
      expect(all[0]!.days.map((d) => d.published)).toEqual([true, false]);
      // case-insensitive, sorted by name
      expect((await examSeatSearch(t, s.examId, "RA")).map((h) => h.name)).toEqual(["Amina Rahman", "Barira Noor"]);
    });

    it('search "59" finds ID "0059" and "103" finds "103"; a day with no published plan finds nothing for a teacher', async () => {
      const { s, d1 } = await twoDays();
      const t = teacherCtx(await teacher("Razia"));
      expect(await examSeatSearch(t, s.examId, "59")).toEqual([]);
      await publishExamSeatPlan(manager(), d1, true);
      expect((await examSeatSearch(t, s.examId, "59")).map((h) => h.name)).toEqual(["Amina Rahman"]);
      expect((await examSeatSearch(t, s.examId, "0059")).map((h) => h.name)).toEqual(["Amina Rahman"]);
      expect((await examSeatSearch(t, s.examId, "103")).map((h) => h.name)).toEqual(["Barira Noor"]);
      // Bangla digits work too
      expect((await examSeatSearch(t, s.examId, "৫৯")).map((h) => h.name)).toEqual(["Amina Rahman"]);
      // Dina is not seated anywhere
      expect(await examSeatSearch(t, s.examId, "Dina")).toEqual([]);
    });

    it("needs at least 2 characters; a guardian cannot search", async () => {
      const { s, d1 } = await twoDays();
      await publishExamSeatPlan(manager(), d1, true);
      const t = teacherCtx(await teacher("Razia"));
      await expect(examSeatSearch(t, s.examId, " a ")).rejects.toThrow("২ অক্ষর");
      await expect(examSeatSearch(guardianCtx(await guardianOf(s.amina)), s.examId, "Amina")).rejects.toThrow("অনুমতি");
    });
  });
});
