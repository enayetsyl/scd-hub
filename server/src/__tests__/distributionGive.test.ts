/** Giving items to children and corrections. In-memory MongoDB; invented names. */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { AppContext } from "../context";
import { ForbiddenError } from "../middleware/authz";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";
import { Audit } from "../modules/platform/models/Audit";
import { DistributionPlan } from "../modules/distribution/models/DistributionPlan";
import { DistributionSectionPlan } from "../modules/distribution/models/DistributionSectionPlan";
import { DistributionChildRecord } from "../modules/distribution/models/DistributionChildRecord";
import {
  correctDistribution, giveDistribution, setDistributionArabicBook,
} from "../modules/distribution/services/DistributionGiveService";
import { DistributionError } from "../modules/distribution/distributionText";

let mongo: MongoMemoryServer;
const id = () => new Types.ObjectId();
const teacherId = id();
const ctxOf = (role: string, userId = String(id()), extra: Record<string, unknown> = {}) =>
  ({ auth: { userId, role, ...extra } }) as unknown as AppContext;
const teacher = ctxOf("TEACHER", String(teacherId));
const office = ctxOf("OFFICE");

let mine: Types.ObjectId;
let second: Types.ObjectId;
let foreign: Types.ObjectId;
let classId: Types.ObjectId;
let planId: Types.ObjectId;
let serial = 0;
let keySerial = 0;
const key = () => `save-key-${++keySerial}`;

const child = async (sectionId = mine, extra: Record<string, unknown> = {}) =>
  String((await Student.create({ schoolId: `T${++serial}`, name: `Child ${serial}`, classId, sectionId, ...extra }))._id);
const record = (studentId: string) => DistributionChildRecord.findOne({ planId, studentId }).lean();
const row = (studentId: string, qty: number, givenBefore = 0) => ({ studentId, qty, givenBefore });
const give = (rows: ReturnType<typeof row>[], extra: Partial<Parameters<typeof giveDistribution>[1]> = {}, ctx = teacher) =>
  giveDistribution(ctx, { sectionId: String(mine), itemKey: "book", rows, clientKey: key(), ...extra });
const fix = (studentId: string, newTotal: number, givenBefore: number, clientKey = key(), ctx = teacher) =>
  correctDistribution(ctx, { studentId, itemKey: "book", newTotal, givenBefore, reasonBn: "wrong count", clientKey });
const code = async (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => "ok",
    (e) => (e instanceof DistributionError ? e.code : e instanceof ForbiddenError ? "FORBIDDEN" : String(e)),
  );

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([DistributionChildRecord.init(), DistributionPlan.init(), Student.init()]);
  const year = await AcademicYear.create({
    label: "2027", startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31"), current: true,
  });
  classId = (await Class.create({ level: 1, nameBn: "ক", academicYearId: year._id }))._id;
  mine = (await Section.create({ classId, code: "A", nameBn: "A", classTeacherId: teacherId }))._id;
  second = (await Section.create({ classId, code: "B", nameBn: "B", classTeacherId: teacherId }))._id;
  foreign = (await Section.create({ classId, code: "C", nameBn: "C", classTeacherId: id() }))._id;
  planId = (await DistributionPlan.create({
    academicYearId: year._id,
    createdById: id(),
    items: [
      { key: "book", nameBn: "ক", order: 1, active: true },
      { key: "arabic", nameBn: "খ", order: 2, active: true },
      { key: "old", nameBn: "গ", order: 3, active: false },
    ],
  }))._id;
  for (const sectionId of [mine, second, foreign]) {
    await DistributionSectionPlan.create({ planId, sectionId, numbers: { book: 3, arabic: 1, old: 1 } });
  }
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

/** After every test: each total is the sum of that child's entries. */
afterEach(async () => {
  for (const rec of await DistributionChildRecord.find().lean()) {
    const sums: Record<string, number> = {};
    for (const e of rec.entries) sums[e.itemKey] = (sums[e.itemKey] ?? 0) + e.qty;
    expect(rec.given).toEqual(sums);
  }
});

describe("giving", () => {
  test("all, part, the rest later; one audit row per call with counts only", async () => {
    const [a, b] = [await child(), await child()];
    await Audit.deleteMany({});
    expect(await give([row(a, 3), row(b, 1)])).toEqual({ savedCount: 2, alreadyCount: 0, conflicts: [] });
    expect(await give([row(b, 2, 1)])).toMatchObject({ savedCount: 1 });
    expect((await record(a))!.given).toEqual({ book: 3 });
    const rec = (await record(b))!;
    expect(rec.entries.map((e) => [e.qty, e.totalAfter, String(e.byUserId), String(e.sectionId)])).toEqual([
      [1, 1, String(teacherId), String(mine)],
      [2, 3, String(teacherId), String(mine)],
    ]);
    const audits = await Audit.find({ eventKind: "DISTRIBUTION_GIVEN" }).lean();
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits.map((x) => x.meta))).not.toContain("Child");
  });

  test("the same key again gives one entry", async () => {
    const a = await child();
    const clientKey = key();
    await give([row(a, 2)], { clientKey });
    expect(await give([row(a, 2)], { clientKey })).toEqual({ savedCount: 0, alreadyCount: 1, conflicts: [] });
    expect((await record(a))!.entries).toHaveLength(1);
  });

  test("the same key twice at the same time gives one entry", async () => {
    const kids = [await child(), await child(), await child()];
    const clientKey = key();
    const rows = kids.map((k) => row(k, 1));
    const results = await Promise.all([give(rows, { clientKey }), give(rows, { clientKey })]);
    expect(results[0].savedCount + results[1].savedCount).toBe(3);
    expect(results[0].alreadyCount + results[1].alreadyCount).toBe(3);
    expect(results.flatMap((r) => r.conflicts)).toEqual([]);
    for (const k of kids) expect((await record(k))!.entries).toHaveLength(1);
  });

  test("two people at once: one entry and one CHANGED", async () => {
    const a = await child();
    const results = await Promise.all([give([row(a, 1)]), give([row(a, 1)], {}, office)]);
    expect(results.map((r) => r.savedCount).sort()).toEqual([0, 1]);
    expect(results.flatMap((r) => r.conflicts)).toEqual([{ studentId: a, reason: "CHANGED", givenNow: 1, planned: 3 }]);
    expect((await record(a))!.entries).toHaveLength(1);
  });

  test("a half-saved list sent again is completed", async () => {
    const [a, b] = [await child(), await child()];
    const clientKey = key();
    await give([row(a, 3)], { clientKey });
    expect(await give([row(a, 3), row(b, 3)], { clientKey })).toEqual({ savedCount: 1, alreadyCount: 1, conflicts: [] });
  });

  test("over planned, by exception and by section number", async () => {
    const [a, b] = [await child(), await child()];
    await DistributionChildRecord.create({ planId, studentId: b, overrides: { book: 0 } });
    const res = await give([row(a, 4), row(b, 1)]);
    expect(res.conflicts).toEqual([
      { studentId: a, reason: "OVER", givenNow: 0, planned: 3 },
      { studentId: b, reason: "OVER", givenNow: 0, planned: 0 },
    ]);
    expect(res.savedCount).toBe(0);
  });

  test("a child moved or left meanwhile; the saved part of a repeat still counts", async () => {
    const [a, b, c] = [await child(), await child(), await child(mine, { active: false })];
    const clientKey = key();
    await give([row(a, 1)], { clientKey });
    await Student.updateMany({ _id: { $in: [a, b] } }, { sectionId: second });
    const res = await give([row(a, 1), row(b, 1), row(c, 1)], { clientKey });
    expect(res).toMatchObject({ savedCount: 0, alreadyCount: 1 });
    expect(res.conflicts.map((x) => [x.studentId, x.reason])).toEqual([[b, "NOT_IN_SECTION"], [c, "NOT_IN_SECTION"]]);
    expect(await record(c)).toBeNull();
  });

  test("the 200 entry limit", async () => {
    const a = await child();
    const entry = {
      itemKey: "arabic", kind: "GIVE", qty: 0, totalAfter: 0, sectionId: mine, byUserId: teacherId, at: new Date(), clientKey: "x",
    };
    await DistributionChildRecord.collection.insertOne({
      planId, studentId: new Types.ObjectId(a), overrides: {}, given: { arabic: 0 },
      entries: Array.from({ length: 200 }, () => entry),
    });
    expect(await code(give([row(a, 1)]))).toBe("TOO_MANY");
  });

  test("bad input", async () => {
    const a = await child();
    expect(await code(give([row(a, 1)], { itemKey: "old" }))).toBe("NO_ITEM");
    expect(await code(give([row(a, 1)], { itemKey: "nope" }))).toBe("NO_ITEM");
    expect(await code(give([]))).toBe("NO_ROWS");
    expect(await code(give(Array.from({ length: 61 }, () => row(String(id()), 1))))).toBe("BAD_ROWS");
    expect(await code(give([row(a, 1), row(a.toUpperCase(), 1)]))).toBe("BAD_ROWS");
    expect(await code(give([row("nope", 1)]))).toBe("BAD_ID");
    for (const r of [row(a, 0), row(a, 100), row(a, 1.5), row(a, 1, -1)]) expect(await code(give([r]))).toBe("BAD_QTY");
    expect(await code(give([row(a, 1)], { clientKey: "short" }))).toBe("BAD_KEY");
    expect(await record(a)).toBeNull();
  });

  test("another section and View as are refused", async () => {
    const a = await child(foreign);
    const sectionId = String(foreign);
    expect(await code(give([row(a, 1)], { sectionId }))).toBe("FORBIDDEN");
    expect(await code(fix(a, 1, 0))).toBe("FORBIDDEN");
    expect(await code(setDistributionArabicBook(teacher, { studentId: a, book: "QAIDA" }))).toBe("FORBIDDEN");
    expect(await give([row(a, 1)], { sectionId }, office)).toMatchObject({ savedCount: 1 });
    const viewAs = ctxOf("TEACHER", String(teacherId), { impersonatorId: String(id()) });
    const b = await child();
    expect(await code(give([row(b, 1)], {}, viewAs))).toBe("VIEW_AS");
    expect(await code(fix(b, 1, 0, key(), viewAs))).toBe("VIEW_AS");
    expect(await code(setDistributionArabicBook(viewAs, { studentId: b, book: "QAIDA" }))).toBe("VIEW_AS");
  });
});

describe("correction", () => {
  test("keeps the old entry; a repeat with the same key is harmless", async () => {
    const a = await child();
    await give([row(a, 3)]);
    const clientKey = key();
    await Audit.deleteMany({});
    expect(await fix(a, 2, 3, clientKey)).toBe(true);
    expect(await fix(a, 2, 3, clientKey)).toBe(true);
    const rec = (await record(a))!;
    expect(rec.given).toEqual({ book: 2 });
    expect(rec.entries.map((e) => [e.kind, e.qty, e.totalAfter, e.reasonBn])).toEqual([
      ["GIVE", 3, 3, undefined],
      ["FIX", -1, 2, "wrong count"],
    ]);
    expect(await Audit.countDocuments({ eventKind: "DISTRIBUTION_CORRECTED" })).toBe(1);
  });

  test("stale, unchanged, no reason, bad numbers, and from nothing", async () => {
    const a = await child();
    await give([row(a, 2)]);
    expect(await code(fix(a, 1, 3))).toBe("CHANGED");
    expect(await code(fix(a, 2, 2))).toBe("NO_CHANGE");
    expect(await code(fix(a, 100, 2))).toBe("BAD_QTY");
    expect(await code(fix(a, -1, 2))).toBe("BAD_QTY");
    expect(
      await code(correctDistribution(teacher, { studentId: a, itemKey: "book", newTotal: 1, givenBefore: 2, reasonBn: " x ", clientKey: key() })),
    ).toBe("NEED_REASON");
    expect(await code(fix(String(id()), 1, 0))).toBe("NO_STUDENT");
    const b = await child();
    expect(await fix(b, 1, 0)).toBe(true);
    expect((await record(b))!.given).toEqual({ book: 1 });
  });

  test("two corrections at once: one is saved", async () => {
    const a = await child();
    await give([row(a, 3)]);
    const results = await Promise.all([code(fix(a, 2, 3)), code(fix(a, 1, 3, key(), office))]);
    expect(results.sort()).toEqual(["CHANGED", "ok"]);
    expect((await record(a))!.entries).toHaveLength(2);
  });

  test("after a move it belongs to the section that gave", async () => {
    const a = await child();
    await give([row(a, 2)]);
    await Student.updateOne({ _id: a }, { sectionId: second });
    await fix(a, 1, 2);
    expect(String((await record(a))!.entries[1].sectionId)).toBe(String(mine));
  });

  test("a switched-off item only where something was given", async () => {
    const a = await child();
    const input = { studentId: a, itemKey: "old", newTotal: 1, givenBefore: 0, reasonBn: "wrong count", clientKey: key() };
    expect(await code(correctDistribution(teacher, input))).toBe("NO_ITEM");
  });
});

describe("arabic book", () => {
  test("choose, write on the entry, clear, refuse an unknown one", async () => {
    const a = await child();
    await setDistributionArabicBook(teacher, { studentId: a, book: "BOOK_2" });
    await give([row(a, 1)], { itemKey: "arabic" });
    expect((await record(a))!.entries[0].arabicBook).toBe("BOOK_2");
    await setDistributionArabicBook(teacher, { studentId: a, book: "" });
    expect((await record(a))!.arabicBook).toBeUndefined();
    expect(await code(setDistributionArabicBook(teacher, { studentId: a, book: "BOOK_9" }))).toBe("BAD_BOOK");
  });
});
