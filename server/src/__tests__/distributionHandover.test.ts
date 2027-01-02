/** Hand-overs between the office and a teacher. In-memory MongoDB; invented names. */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { AppContext } from "../context";
import { ForbiddenError } from "../middleware/authz";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { User } from "../modules/foundation/models/User";
import { Audit } from "../modules/platform/models/Audit";
import { DistributionPlan } from "../modules/distribution/models/DistributionPlan";
import { DistributionHandover } from "../modules/distribution/models/DistributionHandover";
import {
  acceptDistributionReturn, cancelDistributionHandover, distributionHandoversPage, handOverDistribution,
  receiveDistribution, returnDistribution,
} from "../modules/distribution/services/DistributionHandoverService";
import { DistributionError } from "../modules/distribution/distributionText";

let mongo: MongoMemoryServer;
const id = () => new Types.ObjectId();
const teacherId = id();
const otherTeacherId = id();
const officeId = id();
const ctxOf = (role: string, userId: Types.ObjectId, extra: Record<string, unknown> = {}) =>
  ({ auth: { userId: String(userId), role, ...extra } }) as unknown as AppContext;
const teacher = ctxOf("TEACHER", teacherId);
const otherTeacher = ctxOf("TEACHER", otherTeacherId);
const office = ctxOf("OFFICE", officeId);
const office2 = ctxOf("OFFICE", id());

let mine: string;
let foreign: string;
let keySerial = 0;
const key = () => `send-key-${++keySerial}`;
const lines = (book: number, cw?: number) => [
  { itemKey: "book", qty: book },
  ...(cw === undefined ? [] : [{ itemKey: "cw", qty: cw }]),
];
const out = (extra: Partial<Parameters<typeof handOverDistribution>[1]> = {}, ctx = office) =>
  handOverDistribution(ctx, { sectionId: mine, lines: lines(10, 5), clientKey: key(), ...extra });
const back = (ctx = teacher, sectionId = mine) => returnDistribution(ctx, { sectionId, lines: lines(2), clientKey: key() });
const code = async (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => "ok",
    (e) => (e instanceof DistributionError ? e.code : e instanceof ForbiddenError ? "FORBIDDEN" : String(e)),
  );

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await DistributionHandover.init();
  const year = await AcademicYear.create({
    label: "2027", startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31"), current: true,
  });
  const cls = await Class.create({ level: 2, nameBn: "ক", academicYearId: year._id });
  mine = String((await Section.create({ classId: cls._id, code: "A", nameBn: "A", classTeacherId: teacherId }))._id);
  foreign = String((await Section.create({ classId: cls._id, code: "B", nameBn: "B", classTeacherId: otherTeacherId }))._id);
  await User.create([
    { _id: teacherId, name: "Invented Teacher", email: "t@example.test", passwordHash: "x", role: "TEACHER" },
    { _id: officeId, name: "Invented Office", email: "o@example.test", passwordHash: "x", role: "OFFICE" },
  ]);
  await DistributionPlan.create({
    academicYearId: year._id,
    createdById: id(),
    items: [
      { key: "book", nameBn: "ক", order: 1, active: true },
      { key: "cw", nameBn: "খ", order: 2, active: true },
      { key: "old", nameBn: "গ", order: 3, active: false },
    ],
  });
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await DistributionHandover.deleteMany({});
  await Audit.deleteMany({});
});

describe("office to teacher", () => {
  test("send, then the teacher confirms a different count", async () => {
    const sent = await out({ noteBn: "  first lot  " });
    expect(sent).toMatchObject({
      kind: "OUT", status: "SENT", classLevel: 2, sectionNameBn: "A", noteBn: "first lot",
      sentByName: "Invented Office", canConfirm: false, canCancel: true, hasDifference: false,
      lines: [{ itemKey: "book", qty: 10, confirmedQty: null }, { itemKey: "cw", qty: 5, confirmedQty: null }],
    });
    const done = await receiveDistribution(teacher, { handoverId: sent.id, lines: lines(9, 5) });
    expect(done).toMatchObject({
      status: "CONFIRMED", hasDifference: true, confirmedByName: "Invented Teacher", canConfirm: false, canCancel: false,
    });
    expect(done.lines.map((l) => l.confirmedQty)).toEqual([9, 5]);
    expect((await Audit.find().lean()).map((a) => a.eventKind).sort()).toEqual(["DISTRIBUTION_HANDED_OVER", "DISTRIBUTION_RECEIVED"]);
  });

  test("own sending is refused", async () => {
    const sent = await out();
    expect(await code(receiveDistribution(office, { handoverId: sent.id, lines: lines(10, 5) }))).toBe("SELF_CONFIRM");
  });

  test("another section's teacher cannot confirm or cancel; the office can with edit_all", async () => {
    const sent = await out();
    expect(await code(receiveDistribution(otherTeacher, { handoverId: sent.id, lines: lines(10, 5) }))).toBe("FORBIDDEN");
    expect(await code(cancelDistributionHandover(teacher, { handoverId: sent.id, reasonBn: "not mine" }))).toBe("FORBIDDEN");
    expect(await code(receiveDistribution(office2, { handoverId: sent.id, lines: lines(10, 5) }))).toBe("ok");
  });

  test("double confirm: the same counts are harmless, anything else is ALREADY_DONE", async () => {
    const sent = await out();
    const input = { handoverId: sent.id, lines: lines(10, 5) };
    const both = await Promise.all([receiveDistribution(teacher, input), receiveDistribution(teacher, input)]);
    expect(both.map((r) => r.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
    expect(await code(receiveDistribution(teacher, { handoverId: sent.id, lines: lines(8, 5) }))).toBe("ALREADY_DONE");
    expect(await code(receiveDistribution(office2, input))).toBe("ALREADY_DONE");
    expect(await Audit.countDocuments({ eventKind: "DISTRIBUTION_RECEIVED" })).toBe(1);
  });

  test("two people at once: one confirms", async () => {
    const sent = await out();
    const results = await Promise.all([
      code(receiveDistribution(teacher, { handoverId: sent.id, lines: lines(10, 5) })),
      code(cancelDistributionHandover(office, { handoverId: sent.id, reasonBn: "wrong section" })),
    ]);
    expect(results.sort()).toEqual(["ALREADY_DONE", "ok"]);
  });

  test("cancel only while waiting", async () => {
    const sent = await out();
    expect(await code(cancelDistributionHandover(office, { handoverId: sent.id, reasonBn: " " }))).toBe("NEED_REASON");
    const input = { handoverId: sent.id, reasonBn: "wrong numbers" };
    expect(await cancelDistributionHandover(office, input)).toMatchObject({
      status: "CANCELLED", cancelReasonBn: "wrong numbers", cancelledByName: "Invented Office",
    });
    expect((await cancelDistributionHandover(office, input)).status).toBe("CANCELLED");
    expect(await code(receiveDistribution(teacher, { handoverId: sent.id, lines: lines(10, 5) }))).toBe("ALREADY_DONE");
    const second = await out();
    await receiveDistribution(teacher, { handoverId: second.id, lines: lines(10, 5) });
    expect(await code(cancelDistributionHandover(office, { handoverId: second.id, reasonBn: "too late" }))).toBe("ALREADY_DONE");
  });

  test("double send gives one hand-over", async () => {
    const clientKey = key();
    const both = await Promise.all([out({ clientKey }), out({ clientKey })]);
    expect(both[0].id).toBe(both[1].id);
    expect((await out({ clientKey })).id).toBe(both[0].id);
    expect(await DistributionHandover.countDocuments()).toBe(1);
    expect(await Audit.countDocuments({ eventKind: "DISTRIBUTION_HANDED_OVER" })).toBe(1);
    // A key that was used for another section must not pass silently.
    expect(await code(out({ clientKey, sectionId: foreign }))).toBe("BAD_KEY");
  });

  test("bad input", async () => {
    expect(await code(out({ lines: [] }))).toBe("NO_ROWS");
    expect(await code(out({ lines: lines(0, 0) }))).toBe("NO_ROWS");
    expect(await code(out({ lines: lines(1000) }))).toBe("BAD_QTY");
    expect(await code(out({ lines: lines(-1) }))).toBe("BAD_QTY");
    expect(await code(out({ lines: [...lines(1), ...lines(2)] }))).toBe("BAD_ROWS");
    expect(await code(out({ lines: [{ itemKey: "old", qty: 1 }] }))).toBe("NO_ITEM");
    expect(await code(out({ clientKey: "short" }))).toBe("BAD_KEY");
    expect(await code(out({ sectionId: "nope" }))).toBe("BAD_ID");
    expect((await out({ lines: lines(3, 0) })).lines).toHaveLength(1);
    const sent = await out();
    for (const bad of [lines(10), [...lines(10), ...lines(10)], [...lines(10, 5), { itemKey: "old", qty: 1 }]]) {
      expect(await code(receiveDistribution(teacher, { handoverId: sent.id, lines: bad }))).toBe("LINES_MISMATCH");
    }
    expect(await code(receiveDistribution(teacher, { handoverId: sent.id, lines: lines(10, 1000) }))).toBe("BAD_QTY");
    expect(await code(receiveDistribution(teacher, { handoverId: String(id()), lines: lines(1) }))).toBe("NO_HANDOVER");
  });
});

describe("teacher to office", () => {
  test("return and accept", async () => {
    const sent = await back();
    expect(sent).toMatchObject({ kind: "BACK", status: "SENT", canConfirm: false, canCancel: true });
    // "receive" must not decide a return.
    expect(await code(receiveDistribution(office, { handoverId: sent.id, lines: lines(2) }))).toBe("NO_HANDOVER");
    const done = await acceptDistributionReturn(office, { handoverId: sent.id, lines: lines(2) });
    expect(done).toMatchObject({ status: "CONFIRMED", hasDifference: false });
    expect((await Audit.find().lean()).map((a) => a.eventKind).sort()).toEqual(["DISTRIBUTION_RETURNED", "DISTRIBUTION_RETURN_ACCEPTED"]);
  });

  test("a switched-off item goes back while the teacher holds some; it is never handed out", async () => {
    const old = (qty: number) => [{ itemKey: "old", qty }];
    const send = (qty: number, clientKey = key()) => returnDistribution(teacher, { sectionId: mine, lines: old(qty), clientKey });
    expect(await code(send(1))).toBe("NO_ITEM");
    const plan = (await DistributionPlan.findOne().lean())!;
    await DistributionHandover.create({
      planId: plan._id, sectionId: mine, kind: "OUT", status: "CONFIRMED", sentById: officeId, sentAt: new Date(), clientKey: key(),
      lines: [{ itemKey: "old", qty: 4, confirmedQty: 4 }],
    });
    expect(await code(out({ lines: old(1) }))).toBe("NO_ITEM");
    expect(await code(returnDistribution(office, { sectionId: foreign, lines: old(1), clientKey: key() }))).toBe("NO_ITEM");
    const clientKey = key();
    const sent = await send(4, clientKey);
    expect(sent.lines).toEqual([{ itemKey: "old", qty: 4, confirmedQty: null }]);
    // All on its way back: nothing more to send, but the same send again is still answered.
    expect(await code(send(1))).toBe("NO_ITEM");
    expect((await send(4, clientKey)).id).toBe(sent.id);
    expect((await acceptDistributionReturn(office, { handoverId: sent.id, lines: old(4) })).status).toBe("CONFIRMED");
  });

  test("another section is refused; the sender cancels their own", async () => {
    expect(await code(back(teacher, foreign))).toBe("FORBIDDEN");
    const sent = await back();
    expect(await code(cancelDistributionHandover(otherTeacher, { handoverId: sent.id, reasonBn: "not mine" }))).toBe("FORBIDDEN");
    expect((await cancelDistributionHandover(teacher, { handoverId: sent.id, reasonBn: "sent too early" })).status).toBe("CANCELLED");
  });

  test("View as writes nothing", async () => {
    const viewAs = ctxOf("TEACHER", teacherId, { impersonatorId: String(id()) });
    const sent = await out();
    const input = { handoverId: sent.id, lines: lines(10, 5) };
    expect(await code(back(viewAs))).toBe("VIEW_AS");
    expect(await code(receiveDistribution(viewAs, input))).toBe("VIEW_AS");
    expect(await code(acceptDistributionReturn(viewAs, input))).toBe("VIEW_AS");
    expect(await code(cancelDistributionHandover(viewAs, { handoverId: sent.id, reasonBn: "reason" }))).toBe("VIEW_AS");
    expect(await code(out({}, viewAs))).toBe("VIEW_AS");
    const page = await distributionHandoversPage(viewAs, {});
    expect(page.rows[0]).toMatchObject({ canConfirm: false, canCancel: false });
  });
});

describe("the list", () => {
  test("newest first, paged, own sections only without view_all", async () => {
    const first = await out();
    await out({ sectionId: foreign });
    const last = await out();
    const all = await distributionHandoversPage(office, { sectionId: "", pageSize: 2 });
    expect(all).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(all.rows[0].id).toBe(last.id);
    const own = await distributionHandoversPage(teacher, { page: null });
    expect(own.rows.map((r) => r.id)).toEqual([last.id, first.id]);
    expect(own.rows[0]).toMatchObject({ canConfirm: true, canCancel: false });
    expect((await distributionHandoversPage(office, { sectionId: foreign })).total).toBe(1);
    expect(await code(distributionHandoversPage(teacher, { sectionId: foreign }))).toBe("FORBIDDEN");
  });
});
