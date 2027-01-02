/** Giving out books and supplies: the five reads. In-memory MongoDB; invented names and IDs only. */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

import { builder } from "../schema";
import "../modules/distribution/resolvers/distribution";
import type { AppContext } from "../context";
import { ForbiddenError } from "../middleware/authz";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";
import { User } from "../modules/foundation/models/User";
import { DistributionChildRecord } from "../modules/distribution/models/DistributionChildRecord";
import { DistributionHandover } from "../modules/distribution/models/DistributionHandover";
import { DistributionPlan } from "../modules/distribution/models/DistributionPlan";
import { DistributionSectionPlan } from "../modules/distribution/models/DistributionSectionPlan";
import {
  distributionAccount, distributionChild, distributionMissingPage, distributionOverview, distributionSection,
} from "../modules/distribution/services/DistributionReadService";
import { correctDistribution } from "../modules/distribution/services/DistributionGiveService";

let mongo: MongoMemoryServer;
const id = () => new Types.ObjectId();
const teacherId = id();
const otherTeacherId = id();

const authOf = (role: string, userId = id(), extra: Record<string, unknown> = {}) => ({ userId: String(userId), role, ...extra });
const ctxOf = (auth: ReturnType<typeof authOf>) => ({ auth }) as unknown as AppContext;
const teacher = ctxOf(authOf("TEACHER", teacherId));
const office = ctxOf(authOf("OFFICE"));

const schema = builder.toSchema();
const gql = async (source: string, auth: ReturnType<typeof authOf> | null) =>
  (await graphql({ schema, source, contextValue: { auth } })) as ExecutionResult<any>;

let planId: Types.ObjectId;
let one: Types.ObjectId; // class 1, the teacher's
let two: Types.ObjectId; // class 2, another teacher's
const kid: Record<string, Types.ObjectId> = {};

async function addChild(key: string, schoolId: string, classId: Types.ObjectId, sectionId: Types.ObjectId, extra = {}) {
  kid[key] = id();
  await Student.collection.insertOne({ _id: kid[key], schoolId, name: `Syn ${key}`, classId, sectionId, active: true, ...extra });
}

const entry = (itemKey: string, qty: number, totalAfter: number, sectionId: Types.ObjectId, at: string, extra = {}) => ({
  itemKey, kind: "GIVE", qty, totalAfter, sectionId, byUserId: teacherId, at: new Date(at), clientKey: `key-${at}`, ...extra,
});

const handover = (kind: "OUT" | "BACK", status: string, lines: object[], sectionId = one, plan = planId) =>
  DistributionHandover.create({
    planId: plan, sectionId, kind, status, lines, sentById: id(), sentAt: new Date(), clientKey: String(id()),
  });

const lineOf = async (sectionId: Types.ObjectId, itemKey: string) =>
  (await distributionAccount(office, String(sectionId))).lines.find((l) => l.itemKey === itemKey);

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await User.collection.insertMany([
    { _id: teacherId, name: "Syn Teacher", role: "TEACHER", email: "t1@example.test" },
    { _id: otherTeacherId, name: "Syn Other", role: "TEACHER", email: "t2@example.test" },
  ]);
  const dates = { startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31") };
  const year = await AcademicYear.create({ label: "2027", ...dates, current: true });
  const c1 = await Class.create({ level: 1, nameBn: "ক", academicYearId: year._id });
  const c2 = await Class.create({ level: 2, nameBn: "খ", academicYearId: year._id });
  // Class 2 is made first: the order must come from the level, not from insertion.
  two = (await Section.create({ classId: c2._id, code: "A", nameBn: "খ শাখা", classTeacherId: otherTeacherId }))._id;
  one = (await Section.create({ classId: c1._id, code: "A", nameBn: "ক শাখা", classTeacherId: teacherId }))._id;

  const plan = await DistributionPlan.create({
    academicYearId: year._id,
    createdById: id(),
    items: [
      { key: "cw", nameBn: "খ", order: 2, active: true },
      { key: "book", nameBn: "ক", order: 1, active: true },
      { key: "bag", nameBn: "গ", order: 3, active: true },
      { key: "old", nameBn: "ঘ", order: 4, active: false },
    ],
  });
  planId = plan._id;
  await DistributionSectionPlan.create({ planId, sectionId: one, numbers: { book: 3, cw: 5, old: 9 } });
  await DistributionSectionPlan.create({ planId, sectionId: two, numbers: { book: 4 } });

  await addChild("ten", "10", c1._id, one);
  await addChild("nine", "9", c1._id, one, { nameBn: "নমুনা" });
  await addChild("moved", "20", c2._id, two);
  await addChild("left", "30", c1._id, one, { active: false });

  // "ten": no bag by the section number, own exceptions.
  await DistributionChildRecord.create({
    planId, studentId: kid.ten, overrides: { bag: 1, cw: 0 }, given: { book: 1, old: 2 }, arabicBook: "QAIDA",
    entries: [
      entry("old", 2, 2, one, "2027-01-02T04:00:00.000Z"),
      entry("book", 1, 1, one, "2027-01-03T04:00:00.000Z"),
    ],
  });
  // Given in section one, now in section two (class 2 plans 4 books).
  await DistributionChildRecord.create({
    planId, studentId: kid.moved, given: { book: 3 }, entries: [entry("book", 3, 3, one, "2027-01-03T05:00:00.000Z")],
  });
  await DistributionChildRecord.create({
    planId, studentId: kid.left, given: { book: 2 }, entries: [entry("book", 2, 2, one, "2027-01-03T06:00:00.000Z")],
  });

  await handover("OUT", "CONFIRMED", [{ itemKey: "book", qty: 10, confirmedQty: 9 }, { itemKey: "cw", qty: 2, confirmedQty: 2 }]);
  await handover("OUT", "SENT", [{ itemKey: "cw", qty: 1 }]);
  await handover("OUT", "CANCELLED", [{ itemKey: "book", qty: 50 }]);
  await handover("BACK", "CONFIRMED", [{ itemKey: "book", qty: 1, confirmedQty: 1 }]);
  await handover("BACK", "SENT", [{ itemKey: "book", qty: 2 }]);
  await handover("OUT", "CONFIRMED", [{ itemKey: "book", qty: 70, confirmedQty: 70 }], one, id()); // another year's plan
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

describe("section view", () => {
  test("numbers, exceptions, order and names", async () => {
    const view = await distributionSection(teacher, String(one));
    expect(view.items.map((i) => i.key)).toEqual(["book", "cw", "bag"]);
    expect(view.numbers).toEqual([{ itemKey: "book", qty: 3 }, { itemKey: "cw", qty: 5 }, { itemKey: "bag", qty: 0 }]);
    expect(view.teacherId).toBeNull();
    expect(view.teacherName).toBe("Syn Teacher");
    expect(view.canWrite).toBe(true);
    expect(view.children.map((c) => [c.schoolId, c.name, c.arabicBook])).toEqual([
      ["9", "নমুনা", null],
      ["10", "Syn ten", "QAIDA"],
    ]);
    expect(view.children[1].cells).toEqual([
      { itemKey: "book", planned: 3, given: 1, missing: 2, exception: false },
      { itemKey: "cw", planned: 0, given: 0, missing: 0, exception: true },
      { itemKey: "bag", planned: 1, given: 0, missing: 1, exception: true },
    ]);
  });

  test("a child who has left is listed apart only while the total is not 0", async () => {
    await addChild("leftEmpty", "31", (await Section.findById(one).lean())!.classId, one, { active: false });
    const view = await distributionSection(teacher, String(one));
    expect(view.leftChildren).toEqual([{ studentId: String(kid.left), schoolId: "30", name: "Syn left" }]);
    expect(view.children.map((c) => c.schoolId)).toEqual(["9", "10"]);

    const child = await distributionChild(teacher, String(kid.left));
    expect(child).toMatchObject({ active: false, canWrite: true });
    expect(child.cells.map((c) => c.missing)).toEqual([0, 0, 0]);
    expect((await distributionChild(teacher, String(kid.nine))).active).toBe(true);

    const change = (givenBefore: number, newTotal: number) => correctDistribution(teacher, {
      studentId: String(kid.left), itemKey: "book", newTotal, givenBefore, reasonBn: "never came", clientKey: `left-key-${newTotal}`,
    });
    const before = (await lineOf(one, "book"))!;
    await change(2, 0);
    expect((await distributionSection(teacher, String(one))).leftChildren).toEqual([]);
    expect(await lineOf(one, "book")).toMatchObject({ given: before.given - 2, left: before.left + 2 });
    await change(0, 2);
  });

  test("View as can read but not write", async () => {
    const viewAs = ctxOf(authOf("TEACHER", teacherId, { impersonatorId: String(id()) }));
    expect((await distributionSection(viewAs, String(one))).canWrite).toBe(false);
  });

  test("a moved child follows the new section's number and keeps what was given", async () => {
    const view = await distributionSection(office, String(two));
    expect(view.children[0].cells[0]).toEqual({ itemKey: "book", planned: 4, given: 3, missing: 1, exception: false });
  });
});

describe("account", () => {
  test("taken, waiting, given by entry section, returns, left and needed", async () => {
    // Given 1 + 3 (moved) + 2 (left). Left = 9 - 6 - 1 - 2 = 0. Missing now: 3 + 2.
    expect(await lineOf(one, "book")).toEqual({
      itemKey: "book", needed: 5, taken: 9, waiting: 0, given: 6, returned: 1, returnWaiting: 2, left: 0,
    });
    // Missing 5, holds 2, 1 on the way.
    expect(await lineOf(one, "cw")).toMatchObject({ taken: 2, waiting: 1, left: 2, needed: 2 });
    expect((await distributionAccount(office, String(one))).lines.map((l) => l.itemKey)).toEqual(["book", "cw", "bag", "old"]);
  });

  test("a switched-off item keeps its line while the stock is not 0, and is never needed", async () => {
    // Section one plans 9 of "old" per child; 2 were given and none was taken.
    expect(await lineOf(one, "old")).toMatchObject({ needed: 0, given: 2, left: -2 });
    expect(await lineOf(two, "old")).toBeUndefined();
    const taken = await handover("OUT", "CONFIRMED", [{ itemKey: "old", qty: 2, confirmedQty: 2 }]);
    expect(await lineOf(one, "old")).toBeUndefined();
    await taken.deleteOne();
  });

  test("left may be negative; it does not raise needed", async () => {
    await DistributionChildRecord.create({
      planId, studentId: id(), given: { bag: 2 }, entries: [entry("bag", 2, 2, one, "2027-01-04T04:00:00.000Z")],
    });
    expect(await lineOf(one, "bag")).toMatchObject({ given: 2, left: -2, needed: 1 });
    expect(await lineOf(two, "book")).toMatchObject({ given: 0, left: 0, needed: 1 });
  });
});

describe("overview", () => {
  test("school totals and section badges", async () => {
    const o = await distributionOverview(office);
    expect(o?.yearLabel).toBe("2027");
    expect(o?.items.map((i) => [i.key, i.active])).toEqual([["book", true], ["cw", true], ["bag", true], ["old", false]]);
    expect(o?.sections.map((s) => s.classLevel)).toEqual([1, 2]);
    expect(o?.sections[0]).toMatchObject({
      sectionId: String(one), teacherId: String(teacherId), teacherName: "Syn Teacher", childCount: 2,
      planned: 12, given: 1, missing: 11, childrenMissing: 2, waitingToReceive: 1, waitingReturns: 1,
    });
    expect(o?.totals).toEqual([
      { itemKey: "book", planned: 10, given: 4, missing: 6 },
      { itemKey: "cw", planned: 5, given: 0, missing: 5 },
      { itemKey: "bag", planned: 1, given: 0, missing: 1 },
    ]);
  });

  test("a teacher sees only own sections", async () => {
    const o = await distributionOverview(teacher);
    expect(o?.sections.map((s) => s.sectionId)).toEqual([String(one)]);
    expect(o?.totals[0]).toEqual({ itemKey: "book", planned: 6, given: 1, missing: 5 });
  });
});

describe("missing list", () => {
  const rowsOf = async (ctx: AppContext, args = {}) =>
    (await distributionMissingPage(ctx, args)).rows.map((r) => `${r.schoolId}:${r.itemKey}:${r.missing}`);

  test("by section, school ID and item order", async () => {
    expect(await rowsOf(office)).toEqual(["9:book:3", "9:cw:5", "10:book:2", "10:bag:1", "20:book:1"]);
  });

  test("filters, blank arguments and paging", async () => {
    expect(await rowsOf(office, { itemKey: "book" })).toEqual(["9:book:3", "10:book:2", "20:book:1"]);
    expect(await rowsOf(office, { sectionId: String(two), itemKey: "" })).toEqual(["20:book:1"]);
    expect(await rowsOf(teacher, { sectionId: "" })).toHaveLength(4);
    const page = await distributionMissingPage(office, { page: 2, pageSize: 2 });
    expect(page).toMatchObject({ total: 5, page: 2, pageSize: 2 });
    expect(page.rows.map((r) => r.schoolId)).toEqual(["10", "10"]);
    await expect(distributionMissingPage(office, { itemKey: "old" })).rejects.toMatchObject({ code: "NO_ITEM" });
  });
});

describe("one child", () => {
  test("cells keep an inactive item that was given; entries newest first", async () => {
    const child = await distributionChild(teacher, String(kid.ten));
    expect(child).toMatchObject({ schoolId: "10", classLevel: 1, arabicBook: "QAIDA", canWrite: true });
    expect(child.cells.map((c) => c.itemKey)).toEqual(["book", "cw", "bag", "old"]);
    expect(child.cells[3]).toEqual({ itemKey: "old", planned: 0, given: 2, missing: 0, exception: false });
    expect(child.entries.map((e) => e.itemKey)).toEqual(["book", "old"]);
    expect(child.entries[0]).toMatchObject({
      byName: "Syn Teacher", at: "2027-01-03T04:00:00.000Z", classLevel: 1, sectionNameBn: "ক শাখা", reasonBn: null,
    });
  });

  test("a child with no record, a bad id and an unknown id", async () => {
    const child = await distributionChild(teacher, String(kid.nine));
    expect(child.entries).toEqual([]);
    expect(child.cells.map((c) => c.itemKey)).toEqual(["book", "cw", "bag"]);
    await expect(distributionChild(office, "nope")).rejects.toMatchObject({ code: "BAD_ID" });
    await expect(distributionChild(office, String(id()))).rejects.toMatchObject({ code: "NO_STUDENT" });
  });
});

describe("GraphQL", () => {
  const FORBIDDEN_CALLS = () => [
    `{ distributionSection(sectionId: "${two}") { sectionId } }`,
    `{ distributionAccount(sectionId: "${two}") { sectionId } }`,
    `{ distributionMissingPage(sectionId: "${two}") { total } }`,
    `{ distributionChild(studentId: "${kid.moved}") { studentId } }`,
  ];

  test("another section is refused", async () => {
    for (const source of FORBIDDEN_CALLS()) {
      const res = await gql(source, authOf("TEACHER", teacherId));
      expect(res.errors?.[0]?.originalError).toBeInstanceOf(ForbiddenError);
    }
  });

  test("a guardian is refused", async () => {
    const res = await gql("{ distributionOverview { planId } }", authOf("GUARDIAN", teacherId));
    expect(res.errors).toHaveLength(1);
  });

  test("own section reads through", async () => {
    const res = await gql(
      `{ distributionSection(sectionId: "${one}") { teacherId canWrite children { name cells { missing } } } }`,
      authOf("TEACHER", teacherId),
    );
    expect(res.errors).toBeUndefined();
    expect(res.data?.distributionSection.children).toHaveLength(2);
  });

  test("no plan this year: the overview is null", async () => {
    await AcademicYear.updateMany({}, { current: false });
    const res = await gql("{ distributionOverview { planId } }", authOf("OFFICE"));
    await AcademicYear.updateOne({ label: "2027" }, { current: true });
    expect(res.errors).toBeUndefined();
    expect(res.data?.distributionOverview).toBeNull();
  });
});
