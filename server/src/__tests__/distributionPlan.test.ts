/** Distribution plan settings through GraphQL. In-memory MongoDB; invented names. */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

import { builder } from "../schema";
import "../modules/distribution/resolvers/distribution";
import { DISTRIBUTION_ERRORS } from "../modules/distribution/distributionText";
import { DistributionPlan } from "../modules/distribution/models/DistributionPlan";
import { DistributionSectionPlan } from "../modules/distribution/models/DistributionSectionPlan";
import { DistributionChildRecord } from "../modules/distribution/models/DistributionChildRecord";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";
import { User } from "../modules/foundation/models/User";

type Who = { userId: string; role: string } | null;

let mongo: MongoMemoryServer;
const office = { userId: String(new Types.ObjectId()), role: "OFFICE" };
const principal = { userId: String(new Types.ObjectId()), role: "PRINCIPAL" };
const teacher = { userId: String(new Types.ObjectId()), role: "TEACHER" };
const guardian = { userId: String(new Types.ObjectId()), role: "GUARDIAN" };

const schema = builder.toSchema();
const run = async (source: string, variableValues: Record<string, unknown>, who: Who = office) =>
  (await graphql({ schema, source, variableValues, contextValue: { auth: who } })) as ExecutionResult<any>;
/** "ok" or the refusal text. */
const said = async (p: Promise<ExecutionResult<any>>) => (await p).errors?.[0]?.message ?? "ok";

const ITEM = `mutation($itemKey: String, $nameBn: String!, $active: Boolean!) { saveDistributionItem(itemKey: $itemKey, nameBn: $nameBn, active: $active) }`;
const NUMBERS = `mutation($sectionId: String!, $lines: [DistributionNumberInput!]!) { setDistributionNumbers(sectionId: $sectionId, lines: $lines) }`;
const TEACHER = `mutation($sectionId: String!, $teacherId: String) { setDistributionTeacher(sectionId: $sectionId, teacherId: $teacherId) }`;
const EXCEPTION = `mutation($studentId: String!, $itemKey: String!, $qty: Int) { setDistributionException(studentId: $studentId, itemKey: $itemKey, qty: $qty) }`;

let sectionId = "";
let studentId = "";
let teacherUserId = "";

const items = async () => (await DistributionPlan.findOne().lean())!.items;
const sectionRow = async () => DistributionSectionPlan.findOne({ sectionId }).lean();
const record = async () => DistributionChildRecord.findOne({ studentId }).lean();

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([DistributionPlan.init(), DistributionSectionPlan.init(), DistributionChildRecord.init()]);
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const year = await AcademicYear.create({ label: "2027", startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31"), current: true });
  const cls = await Class.create({ level: 1, nameBn: "ক", academicYearId: year._id });
  sectionId = String((await Section.create({ classId: cls._id, code: "A", nameBn: "ক" }))._id);
  studentId = String((await Student.create({ schoolId: "SYN-1", name: "Syn Child", classId: cls._id, sectionId }))._id);
  teacherUserId = String((await User.create({ name: "Syn Teacher", role: "TEACHER", phone: "01000000001", passwordHash: "x" }))._id);
  await DistributionPlan.create({
    academicYearId: year._id,
    createdById: new Types.ObjectId(),
    items: [
      { key: "book", nameBn: "Book", order: 1, active: true },
      { key: "bag", nameBn: "Bag", order: 2, active: true },
    ],
  });
});

describe("items", () => {
  test("a new item is added last, renamed, switched off and on", async () => {
    expect(await said(run(ITEM, { nameBn: "  Ruler   set ", active: true }))).toBe("ok");
    const added = (await items())[2];
    expect(added).toMatchObject({ nameBn: "Ruler set", order: 3, active: true });
    expect(added.key).toMatch(/^x[a-z0-9]{8}$/);

    expect(await said(run(ITEM, { itemKey: "bag", nameBn: "School bag", active: false }))).toBe("ok");
    expect((await items())[1]).toMatchObject({ key: "bag", nameBn: "School bag", order: 2, active: false });
    expect(await said(run(ITEM, { itemKey: "bag", nameBn: "School bag", active: true }))).toBe("ok");
    expect((await items())[1].active).toBe(true);
    expect(await items()).toHaveLength(3);
  });

  test("the same name is refused, also for an item that is off; bad name and unknown key", async () => {
    await run(ITEM, { itemKey: "bag", nameBn: "Bag", active: false });
    expect(await said(run(ITEM, { nameBn: "bag ", active: true }))).toBe(DISTRIBUTION_ERRORS.SAME_NAME);
    expect(await said(run(ITEM, { itemKey: "book", nameBn: "Bag", active: true }))).toBe(DISTRIBUTION_ERRORS.SAME_NAME);
    expect(await said(run(ITEM, { nameBn: "   ", active: true }))).toBe(DISTRIBUTION_ERRORS.BAD_NAME);
    expect(await said(run(ITEM, { nameBn: "a".repeat(61), active: true }))).toBe(DISTRIBUTION_ERRORS.BAD_NAME);
    expect(await said(run(ITEM, { itemKey: "nothing", nameBn: "New", active: true }))).toBe(DISTRIBUTION_ERRORS.NO_ITEM);
    expect(await items()).toHaveLength(2);
  });

  test("two people at once: both items are kept, one of two equal names is refused", async () => {
    const two = await Promise.all([said(run(ITEM, { nameBn: "Pen", active: true })), said(run(ITEM, { nameBn: "Cup", active: true }))]);
    expect(two).toEqual(["ok", "ok"]);
    expect(await items()).toHaveLength(4);

    const equal = await Promise.all([said(run(ITEM, { nameBn: "Eraser", active: true })), said(run(ITEM, { nameBn: "Eraser", active: true }))]);
    expect(equal.sort()).toEqual(["ok", DISTRIBUTION_ERRORS.SAME_NAME].sort());
    expect(await items()).toHaveLength(5);
  });
});

describe("numbers", () => {
  test("only the listed items change, also when two save at once", async () => {
    const both = await Promise.all([
      said(run(NUMBERS, { sectionId, lines: [{ itemKey: "book", qty: 3 }] })),
      said(run(NUMBERS, { sectionId, lines: [{ itemKey: "bag", qty: 1 }] })),
    ]);
    expect(both).toEqual(["ok", "ok"]);
    expect((await sectionRow())!.numbers).toEqual({ book: 3, bag: 1 });
    await run(NUMBERS, { sectionId, lines: [{ itemKey: "book", qty: 0 }] });
    expect((await sectionRow())!.numbers).toEqual({ book: 0, bag: 1 });
  });

  test("refusals write nothing", async () => {
    const line = (qty: number, itemKey = "book") => ({ itemKey, qty });
    expect(await said(run(NUMBERS, { sectionId, lines: [] }))).toBe(DISTRIBUTION_ERRORS.NO_ROWS);
    expect(await said(run(NUMBERS, { sectionId, lines: [line(1), line(2)] }))).toBe(DISTRIBUTION_ERRORS.BAD_ROWS);
    expect(await said(run(NUMBERS, { sectionId, lines: [line(100)] }))).toBe(DISTRIBUTION_ERRORS.BAD_QTY);
    expect(await said(run(NUMBERS, { sectionId, lines: [line(-1)] }))).toBe(DISTRIBUTION_ERRORS.BAD_QTY);
    expect(await said(run(NUMBERS, { sectionId, lines: [line(1, "nothing")] }))).toBe(DISTRIBUTION_ERRORS.NO_ITEM);
    await run(ITEM, { itemKey: "bag", nameBn: "Bag", active: false });
    expect(await said(run(NUMBERS, { sectionId, lines: [line(1, "bag")] }))).toBe(DISTRIBUTION_ERRORS.NO_ITEM);
    expect(await said(run(NUMBERS, { sectionId: String(new Types.ObjectId()), lines: [line(1)] }))).toBe(DISTRIBUTION_ERRORS.NO_SECTION);
    expect(await sectionRow()).toBeNull();
  });
});

describe("responsible teacher", () => {
  test("set, then cleared by null or empty text; the numbers stay", async () => {
    await run(NUMBERS, { sectionId, lines: [{ itemKey: "book", qty: 3 }] });
    for (const empty of [null, ""]) {
      expect(await said(run(TEACHER, { sectionId, teacherId: teacherUserId }))).toBe("ok");
      expect(String((await sectionRow())!.responsibleTeacherId)).toBe(teacherUserId);
      expect(await said(run(TEACHER, { sectionId, teacherId: empty }))).toBe("ok");
      expect((await sectionRow())!.responsibleTeacherId).toBeUndefined();
    }
    expect((await sectionRow())!.numbers).toEqual({ book: 3 });
  });

  test("works before the section has a row; unknown or inactive teacher refused", async () => {
    expect(await said(run(TEACHER, { sectionId, teacherId: teacherUserId }))).toBe("ok");
    expect((await sectionRow())!.numbers).toEqual({});
    expect(await said(run(TEACHER, { sectionId, teacherId: "nope" }))).toBe(DISTRIBUTION_ERRORS.BAD_ID);
    expect(await said(run(TEACHER, { sectionId, teacherId: String(new Types.ObjectId()) }))).toBe(DISTRIBUTION_ERRORS.NO_TEACHER);
    await User.updateOne({ _id: teacherUserId }, { active: false });
    expect(await said(run(TEACHER, { sectionId, teacherId: teacherUserId }))).toBe(DISTRIBUTION_ERRORS.NO_TEACHER);
  });
});

describe("exception per child", () => {
  test("set (0 too), and back to the section number", async () => {
    expect(await said(run(EXCEPTION, { studentId, itemKey: "bag", qty: 1 }))).toBe("ok");
    expect(await said(run(EXCEPTION, { studentId, itemKey: "book", qty: 0 }))).toBe("ok");
    expect((await record())!.overrides).toEqual({ bag: 1, book: 0 });
    expect(await said(run(EXCEPTION, { studentId, itemKey: "bag", qty: null }))).toBe("ok");
    expect((await record())!.overrides).toEqual({ book: 0 });
    expect((await record())!.given).toEqual({});
  });

  test("what was given stays", async () => {
    const plan = (await DistributionPlan.findOne().lean())!;
    await DistributionChildRecord.create({ planId: plan._id, studentId, given: { book: 2 } });
    await run(EXCEPTION, { studentId, itemKey: "book", qty: 1 });
    expect((await record())!.given).toEqual({ book: 2 });
    expect(await DistributionChildRecord.countDocuments()).toBe(1);
  });

  test("refusals", async () => {
    expect(await said(run(EXCEPTION, { studentId: "nope", itemKey: "book", qty: 1 }))).toBe(DISTRIBUTION_ERRORS.BAD_ID);
    expect(await said(run(EXCEPTION, { studentId, itemKey: "nothing", qty: 1 }))).toBe(DISTRIBUTION_ERRORS.NO_ITEM);
    expect(await said(run(EXCEPTION, { studentId, itemKey: "book", qty: 100 }))).toBe(DISTRIBUTION_ERRORS.BAD_QTY);
    await Student.updateOne({ _id: studentId }, { active: false });
    expect(await said(run(EXCEPTION, { studentId, itemKey: "book", qty: 1 }))).toBe(DISTRIBUTION_ERRORS.NO_STUDENT);
    expect(await record()).toBeNull();
  });
});

describe("only manage", () => {
  test("a teacher, a guardian and no login are refused on all four; the Principal is not", async () => {
    const calls: [string, Record<string, unknown>][] = [
      [ITEM, { nameBn: "Pen", active: true }],
      [NUMBERS, { sectionId, lines: [{ itemKey: "book", qty: 1 }] }],
      [TEACHER, { sectionId, teacherId: teacherUserId }],
      [EXCEPTION, { studentId, itemKey: "book", qty: 1 }],
    ];
    for (const who of [teacher, guardian, null]) {
      for (const [source, vars] of calls) expect(await said(run(source, vars, who))).not.toBe("ok");
    }
    expect(await items()).toHaveLength(2);
    expect(await sectionRow()).toBeNull();
    expect(await record()).toBeNull();
    for (const [source, vars] of calls) expect(await said(run(source, vars, principal))).toBe("ok");
  });
});
