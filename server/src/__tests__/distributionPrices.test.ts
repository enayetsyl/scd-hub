/** Book prices (বইয়ের দাম). In-memory MongoDB; invented names and invented prices only. */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

import { builder } from "../schema";
import "../modules/distribution/resolvers/distribution";
import "../modules/distribution/resolvers/distributionPrices";
import type { AppContext } from "../context";
import { ForbiddenError } from "../middleware/authz";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";
import { User } from "../modules/foundation/models/User";
import { DistributionChildRecord } from "../modules/distribution/models/DistributionChildRecord";
import { DistributionPlan } from "../modules/distribution/models/DistributionPlan";
import { DistributionPrice } from "../modules/distribution/models/DistributionPrice";
import { DistributionSectionPlan } from "../modules/distribution/models/DistributionSectionPlan";
import {
  copyDistributionPrices, deleteDistributionPrice, distributionPriceHistoryPage, distributionPriceHome,
  distributionPricesPage, moveDistributionPrice, saveDistributionPrice, type SavePriceInput,
} from "../modules/distribution/services/DistributionPriceService";
import { correctDistribution, giveDistribution } from "../modules/distribution/services/DistributionGiveService";
import { distributionAccount, distributionChild } from "../modules/distribution/services/DistributionReadService";
import { DistributionError } from "../modules/distribution/distributionText";

let mongo: MongoMemoryServer;
const id = () => new Types.ObjectId();
const teacherId = id();
const officeId = id();

const authOf = (role: string, userId = String(id()), extra: Record<string, unknown> = {}) => ({ userId, role, ...extra });
const ctxOf = (auth: ReturnType<typeof authOf> | null) => ({ auth }) as unknown as AppContext;
const teacher = ctxOf(authOf("TEACHER", String(teacherId)));
const office = ctxOf(authOf("OFFICE", String(officeId)));

const schema = builder.toSchema();
const gql = async (source: string, auth: ReturnType<typeof authOf> | null) =>
  (await graphql({ schema, source, contextValue: { auth } })) as ExecutionResult<any>;

const code = async (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => "ok",
    (e) => (e instanceof DistributionError ? e.code : e instanceof ForbiddenError ? "FORBIDDEN" : String(e)),
  );

let year: string;
let nextYear: string;
let nursery: Types.ObjectId;
let nurserySection: Types.ObjectId;
let mine: Types.ObjectId; // class 1, the teacher's
let classOne: Types.ObjectId;
let planId: Types.ObjectId;
let serial = 0;
let keySerial = 0;
const key = () => `save-key-${++keySerial}`;

const child = async (sectionId = mine, classId = classOne) =>
  String((await Student.create({ schoolId: `T${++serial}`, name: `Child ${serial}`, classId, sectionId }))._id);

const input = (extra: Partial<SavePriceInput>): SavePriceInput => ({
  academicYearId: year, classLevel: 1, nameBn: "নমুনা", active: true, ...extra,
});
const rowBy = async (nameBn: string, classLevel = 1, academicYearId = year) =>
  (await DistributionPrice.findOne({ academicYearId, classLevel, nameBn: nameBn.normalize("NFC") }).lean())!;
/** Adds a row and returns its id. */
const add = async (extra: Partial<SavePriceInput>) => {
  await saveDistributionPrice(office, input(extra));
  return String((await rowBy(extra.nameBn ?? "নমুনা", extra.classLevel ?? 1))._id);
};
const edit = async (priceId: string, extra: Partial<SavePriceInput>) => {
  const row = (await DistributionPrice.findById(priceId).lean())!;
  return saveDistributionPrice(
    office,
    input({
      id: priceId, classLevel: row.classLevel, nameBn: row.nameBn, price: row.price, itemKey: row.itemKey,
      active: row.active, version: row.__v, ...extra,
    }),
  );
};

const give = (studentId: string, itemKey: string, qty: number, givenBefore = 0, sectionId = mine) =>
  giveDistribution(office, {
    sectionId: String(sectionId), itemKey, rows: [{ studentId, qty, givenBefore }], clientKey: key(),
  });
const fix = (studentId: string, itemKey: string, newTotal: number, givenBefore: number) =>
  correctDistribution(office, { studentId, itemKey, newTotal, givenBefore, reasonBn: "wrong count", clientKey: key() });
const entriesOf = async (studentId: string) =>
  (await DistributionChildRecord.findOne({ planId, studentId }).lean())!.entries;
const amountOfChild = async (studentId: string) => (await distributionChild(office, studentId)).amount;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([DistributionPrice.init(), DistributionChildRecord.init(), DistributionPlan.init()]);
  await User.collection.insertMany([
    { _id: teacherId, name: "Syn Teacher", role: "TEACHER", email: "t1@example.test" },
    { _id: officeId, name: "Syn Office", role: "OFFICE", email: "o1@example.test" },
  ]);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).filter((c) => c.collectionName !== "users").map((c) => c.deleteMany({})));
  const y = await AcademicYear.create({
    label: "2027", startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31"), current: true,
  });
  const n = await AcademicYear.create({
    label: "2028", startDate: new Date("2028-01-01"), endDate: new Date("2028-12-31"), current: false,
  });
  year = String(y._id);
  nextYear = String(n._id);
  nursery = (await Class.create({ level: -1, nameBn: "ন", academicYearId: y._id }))._id;
  classOne = (await Class.create({ level: 1, nameBn: "ক", academicYearId: y._id }))._id;
  const classTwo = (await Class.create({ level: 2, nameBn: "খ", academicYearId: y._id }))._id;
  nurserySection = (await Section.create({ classId: nursery, code: "A", nameBn: "A", classTeacherId: id() }))._id;
  mine = (await Section.create({ classId: classOne, code: "A", nameBn: "A", classTeacherId: teacherId }))._id;
  const other = (await Section.create({ classId: classTwo, code: "A", nameBn: "A", classTeacherId: id() }))._id;
  planId = (await DistributionPlan.create({
    academicYearId: y._id,
    createdById: id(),
    items: [
      { key: "book", nameBn: "বোর্ড বই: নমুনা", order: 1, active: true },
      { key: "sban", nameBn: "অন্য নাম", order: 2, active: true },
      { key: "x1", nameBn: "সহায়ক বই: নমুনা", order: 3, active: true },
      { key: "cw", nameBn: "খাতা", order: 4, active: true },
    ],
  }))._id;
  for (const sectionId of [nurserySection, mine, other]) {
    await DistributionSectionPlan.create({ planId, sectionId, numbers: { book: 2, sban: 1, x1: 2, cw: 5 } });
  }
});

describe("the list", () => {
  test("empty price is not 0, and the total is the plain sum of what is there", async () => {
    await add({ nameBn: "ক", price: 10 });
    await add({ nameBn: "খাতা ৫টি", price: 25, itemKey: "cw" });
    await add({ nameBn: "গ" });
    await add({ nameBn: "ঘ", price: 0 });
    await add({ nameBn: "ঙ", price: 830, active: false });
    expect((await rowBy("গ")).price).toBeNull();
    expect((await rowBy("ঘ")).price).toBe(0);
    const home = (await distributionPriceHome(office))!;
    expect(home.yearId).toBe(year);
    expect(home.classes.map((c) => c.classLevel)).toEqual([-1, 0, 1, 2, 3, 4, 5, 6]);
    expect(home.classes.find((c) => c.classLevel === 1)).toEqual({ classLevel: 1, total: 35, missingCount: 1, rowCount: 4 });
    expect(home.nextYear).toEqual({ id: nextYear, label: "2028", hasPrices: false });
    expect(home.items.map((i) => [i.key, i.countByDefault])).toEqual([
      ["book", false], ["sban", true], ["x1", true], ["cw", false],
    ]);
    const page = await distributionPricesPage(office, { academicYearId: year, classLevel: 1, page: 2, pageSize: 2 });
    expect(page).toMatchObject({ total: 5, page: 2, pageSize: 2 });
    expect(page.rows.map((r) => [r.price, r.itemKey, r.itemNameBn])).toEqual([[null, null, null], [0, null, null]]);
  });

  test("the tick: preset for the helper books only, refused without a link", async () => {
    await add({ nameBn: "ক", itemKey: "sban" });
    await add({ nameBn: "খ", itemKey: "x1" });
    await add({ nameBn: "গ", itemKey: "book" });
    await add({ nameBn: "ঘ", classLevel: 2, itemKey: "sban", countForChild: false });
    expect((await rowBy("ক")).countForChild).toBe(true);
    expect((await rowBy("খ")).countForChild).toBe(true);
    expect((await rowBy("গ")).countForChild).toBe(false);
    expect((await rowBy("ঘ", 2)).countForChild).toBe(false);
    expect(await code(saveDistributionPrice(office, input({ nameBn: "ঙ", countForChild: true })))).toBe("TICK_NEEDS_ITEM");
    // Unlinking clears the tick; a new link presets it again.
    const priceId = String((await rowBy("ক"))._id);
    await edit(priceId, { itemKey: "" });
    expect(await rowBy("ক")).toMatchObject({ countForChild: false });
    expect((await rowBy("ক")).itemKey).toBeUndefined();
    await edit(priceId, { itemKey: "cw", countForChild: true });
    expect((await rowBy("ক")).countForChild).toBe(true);
  });

  test("bad input, one row per item, and the same name twice", async () => {
    await add({ nameBn: "ক", itemKey: "book" });
    for (const price of [1.5, -1, 100001]) {
      expect(await code(saveDistributionPrice(office, input({ nameBn: "খ", price })))).toBe("BAD_PRICE");
    }
    expect(await code(saveDistributionPrice(office, input({ nameBn: "  " })))).toBe("BAD_NAME");
    expect(await code(saveDistributionPrice(office, input({ nameBn: " ক " })))).toBe("SAME_NAME");
    expect(await code(saveDistributionPrice(office, input({ nameBn: "খ", itemKey: "nope" })))).toBe("NO_ITEM");
    expect(await code(saveDistributionPrice(office, input({ nameBn: "খ", itemKey: "book" })))).toBe("LINK_TAKEN");
    expect(await code(saveDistributionPrice(office, input({ id: "nope" })))).toBe("BAD_ID");
    expect(await code(saveDistributionPrice(office, input({ classLevel: 7 })))).toBe("FORBIDDEN");
    expect(await code(saveDistributionPrice(office, input({ academicYearId: "" })))).toBe("BAD_ID");
    const res = await gql(
      `mutation { saveDistributionPrice(academicYearId: "${year}", classLevel: 1, nameBn: "খ", price: 1.5, active: true) }`,
      authOf("OFFICE"),
    );
    expect(res.errors).toHaveLength(1);
    expect(await DistributionPrice.countDocuments()).toBe(1);
  });

  test("history has who, when, old and new; a stale version is refused; no change writes nothing", async () => {
    const priceId = await add({ nameBn: "ক", price: 10 });
    await edit(priceId, { price: 25 });
    await edit(priceId, { nameBn: "খ" });
    expect(await code(edit(priceId, { price: 830, version: 0 }))).toBe("CHANGED");
    expect(await code(edit(priceId, { price: 830, version: null }))).toBe("CHANGED");
    await edit(priceId, {});
    const page = await distributionPriceHistoryPage(office, { priceId });
    expect(page.total).toBe(3);
    expect(page.rows.map((r) => [r.what, r.priceFrom, r.priceTo, r.nameFrom, r.nameTo, r.byName])).toEqual([
      [["NAME"], 25, 25, "ক", "খ", "Syn Office"],
      [["PRICE"], 10, 25, null, null, "Syn Office"],
      [["ADDED"], null, 10, null, null, "Syn Office"],
    ]);
    expect(Number.isNaN(Date.parse(page.rows[0].at))).toBe(false);
    await edit(priceId, { active: false });
    expect((await distributionPriceHistoryPage(office, { priceId, pageSize: 1 })).rows[0].what).toEqual(["OFF"]);
  });

  test("move swaps neighbours and does nothing at the edge", async () => {
    const [a, b] = [await add({ nameBn: "ক" }), await add({ nameBn: "খ" })];
    const names = async () =>
      (await distributionPricesPage(office, { academicYearId: year, classLevel: 1 })).rows.map((r) => r.nameBn);
    expect(await moveDistributionPrice(office, { id: a, up: true })).toBe(true);
    expect(await names()).toEqual(["ক", "খ"]);
    await moveDistributionPrice(office, { id: b, up: true });
    expect(await names()).toEqual(["খ", "ক"]);
  });
});

describe("giving and amounts", () => {
  test("the saved price stays; an empty one stays empty; unticked items save it too", async () => {
    const helper = await add({ nameBn: "ক", itemKey: "sban", price: 10 });
    const empty = await add({ nameBn: "খ", itemKey: "x1" });
    const board = await add({ nameBn: "গ", itemKey: "book", price: 25 });
    const kid = await child();
    await give(kid, "sban", 1);
    await give(kid, "x1", 1);
    await give(kid, "book", 1);
    await edit(helper, { price: 830 });
    await edit(empty, { price: 25 });

    expect((await entriesOf(kid)).map((e) => [e.itemKey, e.price, String(e.priceRowId)])).toEqual([
      ["sban", 10, helper], ["x1", null, empty], ["book", 25, board],
    ]);
    // Given: 10 + one with no price (the unticked board book is left out). To get: 1 x1 at 25.
    expect(await amountOfChild(kid)).toEqual({
      givenCount: 2, givenTaka: 10, toGetCount: 1, toGetTaka: 25, noPriceCount: 1,
    });
  });

  test("an item with no price row stores neither field", async () => {
    const kid = await child();
    await give(kid, "sban", 1);
    const [entry] = await entriesOf(kid);
    expect("price" in entry).toBe(false);
    expect("priceRowId" in entry).toBe(false);
    expect(await amountOfChild(kid)).toBeNull();
    // A price added later counts the old unit, but without an amount.
    await add({ nameBn: "ক", itemKey: "sban", price: 10 });
    expect(await amountOfChild(kid)).toEqual({ givenCount: 1, givenTaka: 0, toGetCount: 0, toGetTaka: 0, noPriceCount: 1 });
  });

  test("two copies count twice", async () => {
    await add({ nameBn: "ক", itemKey: "x1", price: 25 });
    const kid = await child();
    await give(kid, "x1", 2);
    expect(await amountOfChild(kid)).toEqual({ givenCount: 2, givenTaka: 50, toGetCount: 0, toGetTaka: 0, noPriceCount: 0 });
  });

  test("a correction up uses today's price; down removes the newest units", async () => {
    const priceId = await add({ nameBn: "ক", itemKey: "x1", price: 10 });
    const kid = await child();
    await give(kid, "x1", 1);
    await edit(priceId, { price: 25 });
    await fix(kid, "x1", 3, 1);
    expect(await amountOfChild(kid)).toMatchObject({ givenCount: 3, givenTaka: 60 });
    await fix(kid, "x1", 1, 3);
    expect(await amountOfChild(kid)).toMatchObject({ givenCount: 1, givenTaka: 10, toGetCount: 1, toGetTaka: 25 });
    const down = (await entriesOf(kid)).at(-1)!;
    expect("price" in down || "priceRowId" in down).toBe(false);
  });

  test("Nursery shows an amount when its row is ticked", async () => {
    const priceId = await add({ nameBn: "ক", classLevel: -1, itemKey: "book", price: 10 });
    const kid = await child(nurserySection, nursery);
    expect(await amountOfChild(kid)).toBeNull();
    await edit(priceId, { countForChild: true });
    expect(await amountOfChild(kid)).toEqual({ givenCount: 0, givenTaka: 0, toGetCount: 2, toGetTaka: 20, noPriceCount: 0 });
  });

  test("the section amount is the sum of its children; null without view_all", async () => {
    await add({ nameBn: "ক", itemKey: "sban", price: 10 });
    await add({ nameBn: "খ", itemKey: "x1" });
    const [a, b] = [await child(), await child()];
    await give(a, "sban", 1);
    await give(b, "x1", 1);
    const [ca, cb] = [(await amountOfChild(a))!, (await amountOfChild(b))!];
    const { amount } = await distributionAccount(office, String(mine));
    expect(amount).toEqual({
      givenCount: ca.givenCount + cb.givenCount,
      givenTaka: ca.givenTaka + cb.givenTaka,
      toGetCount: ca.toGetCount + cb.toGetCount,
      toGetTaka: ca.toGetTaka + cb.toGetTaka,
      noPriceCount: ca.noPriceCount + cb.noPriceCount,
    });
    expect(amount).toMatchObject({ givenTaka: 10, toGetTaka: 10 });
    expect((await distributionAccount(teacher, String(mine))).amount).toBeNull();
    expect((await distributionChild(teacher, a)).amount).toEqual(ca);
  });

  test("a used row cannot be deleted, an unused one can; a list of conflicts marks nothing", async () => {
    const [used, unused] = [await add({ nameBn: "ক", itemKey: "sban" }), await add({ nameBn: "খ", itemKey: "x1" })];
    const kid = await child();
    await give(kid, "sban", 1);
    expect((await give(kid, "x1", 1, 1)).conflicts).toHaveLength(1);
    expect(await code(deleteDistributionPrice(office, { id: used }))).toBe("PRICE_USED");
    expect(await deleteDistributionPrice(office, { id: unused })).toBe(true);
    expect(await code(deleteDistributionPrice(office, { id: unused }))).toBe("NO_PRICE_ROW");
    expect(await DistributionPrice.countDocuments()).toBe(1);
  });
});

describe("a used row stays on its item", () => {
  test("no other link and no unlink; the replacement may carry the same name", async () => {
    const used = await add({ nameBn: "ক", itemKey: "sban", price: 10 });
    const kid = await child();
    await give(kid, "sban", 1);
    const before = await amountOfChild(kid);
    expect(before).toMatchObject({ givenCount: 1, givenTaka: 10 });
    expect(await code(edit(used, { itemKey: "book" }))).toBe("LINK_USED");
    expect(await code(edit(used, { itemKey: null }))).toBe("LINK_USED");
    await edit(used, { active: false, countForChild: true });
    await add({ nameBn: "ক", itemKey: "book", price: 25 });
    expect(await DistributionPrice.countDocuments({ nameBn: "ক", active: true, itemKey: "book" })).toBe(1);
    expect(await amountOfChild(kid)).toEqual(before);
    expect(await code(edit(used, { active: true, countForChild: true }))).toBe("SAME_NAME");
  });

  test("the name of an item that was taken off the list still shows", async () => {
    await add({ nameBn: "ক", itemKey: "cw" });
    await DistributionPlan.updateOne({ _id: planId, "items.key": "cw" }, { $set: { "items.$.active": false } });
    const page = await distributionPricesPage(office, { academicYearId: year, classLevel: 1 });
    expect(page.rows[0].itemNameBn).toBe("খাতা");
    expect((await distributionPriceHome(office))!.items.map((i) => i.key)).not.toContain("cw");
  });
});

describe("copy to the next year", () => {
  const seed = async () => {
    await add({ nameBn: "ক", itemKey: "sban", price: 10 });
    await add({ nameBn: "খ", classLevel: 2, active: false });
    await DistributionPrice.updateMany({}, { used: true });
  };

  test("copies every row once, unused, with one history entry", async () => {
    await seed();
    expect(await copyDistributionPrices(office, { fromYearId: year })).toBe(nextYear);
    const copies = await DistributionPrice.find({ academicYearId: nextYear }).sort({ classLevel: 1 }).lean();
    expect(copies.map((c) => [c.classLevel, c.price, c.itemKey, c.countForChild, c.order, c.active, c.used])).toEqual([
      [1, 10, "sban", true, 1, true, false],
      [2, null, undefined, false, 1, false, false],
    ]);
    expect(copies[0].changes.map((c) => [c.what, c.priceFrom, c.priceTo])).toEqual([[["COPIED"], 10, 10]]);
    expect(await code(copyDistributionPrices(office, { fromYearId: year }))).toBe("NEXT_HAS_PRICES");
  });

  test("refused without a next year or with nothing to copy", async () => {
    expect(await code(copyDistributionPrices(office, { fromYearId: year }))).toBe("NOTHING_TO_COPY");
    await seed();
    await copyDistributionPrices(office, { fromYearId: year });
    expect(await code(copyDistributionPrices(office, { fromYearId: nextYear }))).toBe("NO_NEXT_YEAR");
  });

  test("two copies at once give one list", async () => {
    await seed();
    const results = await Promise.all([
      code(copyDistributionPrices(office, { fromYearId: year })),
      code(copyDistributionPrices(office, { fromYearId: year })),
    ]);
    expect(results.filter((r) => r === "ok").length).toBeLessThanOrEqual(1);
    expect(results.filter((r) => r !== "ok" && r !== "NEXT_HAS_PRICES")).toEqual([]);
    expect(await DistributionPrice.countDocuments({ academicYearId: nextYear })).toBe(2);
  });
});

describe("who may do what", () => {
  test("a teacher sees only the current plan's year and own classes", async () => {
    const own = await add({ nameBn: "ক", price: 10 });
    const others = await add({ nameBn: "খ", classLevel: 2, price: 25 });
    const home = (await distributionPriceHome(teacher))!;
    expect(home.years.map((y) => y.id)).toEqual([year]);
    expect(home.classes).toEqual([{ classLevel: 1, total: 10, missingCount: 0, rowCount: 1 }]);
    expect(home.nextYear).toBeNull();
    expect((await distributionPricesPage(teacher, { academicYearId: year, classLevel: 1 })).total).toBe(1);
    expect((await distributionPriceHistoryPage(teacher, { priceId: own })).total).toBe(1);
    expect(await code(distributionPricesPage(teacher, { academicYearId: year, classLevel: 2 }))).toBe("FORBIDDEN");
    expect(await code(distributionPricesPage(teacher, { academicYearId: nextYear, classLevel: 1 }))).toBe("FORBIDDEN");
    expect(await code(distributionPriceHome(teacher, nextYear))).toBe("FORBIDDEN");
    expect(await code(distributionPriceHistoryPage(teacher, { priceId: others }))).toBe("FORBIDDEN");
  });

  const CALLS = (priceId: string) => [
    `{ distributionPriceHome { yearId } }`,
    `{ distributionPricesPage(academicYearId: "${year}", classLevel: 1) { total } }`,
    `{ distributionPriceHistoryPage(priceId: "${priceId}") { total } }`,
    `mutation { saveDistributionPrice(academicYearId: "${year}", classLevel: 1, nameBn: "গ", active: true) }`,
    `mutation { moveDistributionPrice(id: "${priceId}", up: true) }`,
    `mutation { deleteDistributionPrice(id: "${priceId}") }`,
    `mutation { copyDistributionPrices(fromYearId: "${year}") }`,
  ];

  test("view alone cannot change anything", async () => {
    const priceId = await add({ nameBn: "ক" });
    await add({ nameBn: "খ" });
    for (const source of CALLS(priceId).slice(3)) {
      const res = await gql(source, authOf("TEACHER", String(teacherId)));
      expect(res.errors?.[0]?.message).toMatch(/not authorized/i);
    }
    expect(await DistributionPrice.countDocuments()).toBe(2);
  });

  test("a guardian and no login are refused everywhere, by resolver and service", async () => {
    const priceId = await add({ nameBn: "ক" });
    for (const auth of [authOf("GUARDIAN", String(teacherId)), null]) {
      for (const source of CALLS(priceId)) expect((await gql(source, auth)).errors).toHaveLength(1);
      const ctx = ctxOf(auth);
      expect(await code(distributionPriceHome(ctx))).toBe("FORBIDDEN");
      expect(await code(distributionPricesPage(ctx, { academicYearId: year, classLevel: 1 }))).toBe("FORBIDDEN");
      expect(await code(distributionPriceHistoryPage(ctx, { priceId }))).toBe("FORBIDDEN");
      expect(await code(saveDistributionPrice(ctx, input({ nameBn: "গ" })))).toBe("FORBIDDEN");
      expect(await code(deleteDistributionPrice(ctx, { id: priceId }))).toBe("FORBIDDEN");
    }
    expect(await DistributionPrice.countDocuments()).toBe(1);
  });

  test("View as cannot write", async () => {
    const priceId = await add({ nameBn: "ক" });
    const viewAs = ctxOf(authOf("OFFICE", String(officeId), { impersonatorId: String(id()) }));
    expect(await code(saveDistributionPrice(viewAs, input({ nameBn: "খ" })))).toBe("VIEW_AS");
    expect(await code(moveDistributionPrice(viewAs, { id: priceId, up: true }))).toBe("VIEW_AS");
    expect(await code(deleteDistributionPrice(viewAs, { id: priceId }))).toBe("VIEW_AS");
    expect(await code(copyDistributionPrices(viewAs, { fromYearId: year }))).toBe("VIEW_AS");
    expect((await distributionPriceHome(viewAs))!.yearId).toBe(year);
  });
});
