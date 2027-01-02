/** শিক্ষার্থী তালিকা: the three reads behind `students:directory`. In-memory MongoDB; invented names and IDs only. */
import { readFileSync } from "fs";
import path from "path";
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

import { builder } from "../schema";
import "../modules/foundation/resolvers/studentList";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { ScopeGrant } from "../modules/foundation/models/ScopeGrant";
import { Student } from "../modules/foundation/models/Student";
import { User } from "../modules/foundation/models/User";
import { SubjectGroup } from "../modules/routine/models/SubjectGroup";
import { SubjectGroupMembership } from "../modules/routine/models/SubjectGroupMembership";
import { SubjectGroupPastMembership } from "../modules/routine/models/SubjectGroupPastMembership";
import { todayKey } from "../modules/routine/services/GroupMembershipService";

let mongo: MongoMemoryServer;
const id = () => new Types.ObjectId();
const teacherId = id();
const otherTeacherId = id();

const authOf = (role: string, userId = id(), extra: Record<string, unknown> = {}) => ({ userId: String(userId), role, ...extra });
const teacher = authOf("TEACHER", teacherId);
const otherTeacher = authOf("TEACHER", otherTeacherId);
const office = authOf("OFFICE");

const schema = builder.toSchema();
const gql = async (source: string, auth: ReturnType<typeof authOf> | null) =>
  (await graphql({ schema, source, contextValue: { auth } })) as ExecutionResult<any>;

const ROW = "id schoolId name nameBn classId classLevel classNameBn sectionId sectionCode sectionNameBn";
const CARD = `${ROW} gender classTeacherName quranGroupNameBn quranGroupLevel quranGroupGender arabicGroupNameBn arabicGroupLevel arabicGroupGender canOpenProfile`;
const CLASSES = "{ studentListClasses { classId level nameBn count sections { sectionId code nameBn count } } }";
const q = (v: unknown) => JSON.stringify(v);

const page = async (args: Record<string, unknown> = {}, auth = teacher) => {
  const list = Object.entries(args).map(([k, v]) => `${k}: ${q(v)}`).join(", ");
  const res = await gql(`{ studentListPage${list ? `(${list})` : ""} { total page pageSize rows { ${ROW} } } }`, auth);
  expect(res.errors).toBeUndefined();
  return res.data!.studentListPage;
};
const ids = async (args: Record<string, unknown> = {}) => (await page(args)).rows.map((r: any) => r.schoolId);
const card = async (studentId: string, auth = teacher) => {
  const res = await gql(`{ studentListCard(studentId: ${q(studentId)}) { ${CARD} } }`, auth);
  expect(res.errors).toBeUndefined();
  return res.data!.studentListCard;
};

const kid: Record<string, string> = {};
let one: string; // class 1
let two: string; // class 2
let sectionA: string; // class 1, the teacher's
let sectionB: string; // class 1, another teacher's

const SECRETS = ["01700000000", "Secretpur", "2019-03-04", "Syn Guardian", "O+NEG"];

async function addChild(key: string, schoolId: string, name: string, classId: string, extra: Record<string, unknown> = {}) {
  const _id = id();
  kid[key] = String(_id);
  await Student.collection.insertOne({
    _id, schoolId, name, classId: new Types.ObjectId(classId), active: true,
    phone: SECRETS[0], address: SECRETS[1], dob: new Date(SECRETS[2]), guardianName: SECRETS[3], bloodGroup: SECRETS[4],
    ...extra,
  });
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await User.collection.insertMany([
    { _id: teacherId, name: "Syn Teacher", role: "TEACHER", email: "t1@example.test" },
    { _id: otherTeacherId, name: "Syn Other", role: "TEACHER", email: "t2@example.test" },
  ]);
  const dates = { startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31") };
  const year = await AcademicYear.create({ label: "2027", ...dates, current: true });
  const past = await AcademicYear.create({ label: "2026", ...dates, current: false });
  const c2 = await Class.create({ level: 2, nameBn: "দুই", academicYearId: year._id });
  const c1 = await Class.create({ level: 1, nameBn: "এক", academicYearId: year._id });
  const empty = await Class.create({ level: 3, nameBn: "তিন", academicYearId: year._id });
  const old = await Class.create({ level: 4, nameBn: "চার", academicYearId: past._id });
  one = String(c1._id);
  two = String(c2._id);
  sectionB = String((await Section.create({ classId: c1._id, code: "B", nameBn: "খ", classTeacherId: otherTeacherId }))._id);
  sectionA = String((await Section.create({ classId: c1._id, code: "A", nameBn: "ক", classTeacherId: teacherId }))._id);
  const s2 = String((await Section.create({ classId: c2._id, code: "A", nameBn: "ক", classTeacherId: otherTeacherId }))._id);
  await Section.create({ classId: c1._id, code: "C", nameBn: "গ" }); // no children
  // The profile gate reads grants, not the class-teacher field alone.
  await ScopeGrant.collection.insertOne({ teacherId, kind: "teaching", active: true, classId: c1._id, sectionId: new Types.ObjectId(sectionA), subjectId: id() });
  const sec = (s: string) => ({ sectionId: new Types.ObjectId(s) });

  // nameBn uses the single code point য় (U+09DF).
  await addChild("ten", "10", "Syn Same", one, { ...sec(sectionA), nameBn: "নমুনা\u09DF", gender: "female" });
  await addChild("nine", "9", "Syn Same", one, sec(sectionA));
  await addChild("abul", "11", "Abul Syn", one, sec(sectionB));
  await addChild("noSec", "42", "Aaron (Test)", one);
  await addChild("ghost", "43", "Ghost Syn", one, sec(String(id())));
  await addChild("second", "50", "Beta Syn", two, sec(s2));
  await addChild("left", "60", "Left Syn", one, { ...sec(sectionA), active: false });
  await addChild("old", "61", "Old Syn", String(old._id), sec(String(id())));
  await addChild("leftOnly", "62", "Gone Syn", String(empty._id), { active: false });

  const group = async (code: string, track: string, extra: Record<string, unknown> = {}) =>
    (await SubjectGroup.create({ track, level: `Level ${code}`, gender: "girls", code, nameBn: `দল ${code}`, ...extra }))._id;
  const now = await group("Q1", "quran");
  const before = await group("Q2", "quran", { active: false });
  const arabic = await group("A1", "arabic");
  const retired = await group("A2", "arabic", { active: false });
  const join = (key: string, groupId: Types.ObjectId, track: string) =>
    SubjectGroupMembership.create({ studentId: new Types.ObjectId(kid[key]), groupId, track });
  await join("ten", now, "quran");
  await join("ten", arabic, "arabic");
  await join("nine", now, "quran");
  await join("nine", retired, "arabic");
  await SubjectGroupPastMembership.create({
    studentId: new Types.ObjectId(kid.nine), groupId: before, track: "quran", fromKey: "2026-01-01", toKey: todayKey(), reason: "MOVED",
  });
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

describe("who may read", () => {
  const all = () => [CLASSES, "{ studentListPage { total } }", `{ studentListCard(studentId: "${kid.ten}") { id } }`];

  test("a teacher sees a class they do not teach; the office too", async () => {
    expect(await ids({ classId: two })).toEqual(["50"]);
    expect((await page({}, office)).total).toBe(6);
    expect((await card(kid.second)).schoolId).toBe("50");
  });

  test.each([
    ["a guardian", () => authOf("GUARDIAN")],
    ["a guardian with a stored grant", () => authOf("GUARDIAN", id(), { grantedPermissions: ["students:directory"] })],
    ["a teacher with the right revoked", () => authOf("TEACHER", id(), { revokedPermissions: ["students:directory"] })],
    ["no login", () => null],
  ])("%s is refused on all three", async (_label, who) => {
    for (const source of all()) {
      const res = await gql(source, who());
      expect(res.errors?.length).toBeGreaterThan(0);
      expect(Object.values(res.data ?? {}).every((v) => v === null)).toBe(true);
    }
  });
});

describe("nothing private leaves", () => {
  test("the new types expose exactly these fields", () => {
    const fields = (name: string) => Object.keys((schema.getType(name) as any).getFields()).sort();
    const words = (s: string) => s.split(" ").sort();
    expect(fields("StudentListRow")).toEqual(words(ROW));
    expect(fields("StudentListCard")).toEqual(words(CARD));
    expect(fields("StudentListClass")).toEqual(words("classId level nameBn count sections"));
    expect(fields("StudentListSectionCount")).toEqual(words("sectionId code nameBn count"));
    expect(fields("StudentListPage")).toEqual(words("rows total page pageSize"));
  });

  test("seeded guardian, phone, dob, address and blood group are in no answer", async () => {
    const answers = [await gql(CLASSES, office), await page({}, office), ...(await Promise.all(Object.values(kid).map((k) => card(k, office))))];
    const text = q(answers);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });
});

describe("who is listed", () => {
  test("class counts: only classes and sections with children, by level and code", async () => {
    const res = await gql(CLASSES, teacher);
    expect(res.errors).toBeUndefined();
    expect(res.data!.studentListClasses).toMatchObject([
      {
        classId: one, level: 1, nameBn: "এক", count: 5,
        sections: [{ sectionId: sectionA, code: "A", count: 2 }, { sectionId: sectionB, code: "B", count: 1 }],
      },
      { classId: two, level: 2, count: 1, sections: [{ code: "A", count: 1 }] },
    ]);
    expect(res.data!.studentListClasses).toHaveLength(2);
  });

  test("a child who left or sits in a past year's class is nowhere", async () => {
    const listed = await ids();
    expect(listed).not.toContain("60");
    expect(listed).not.toContain("61");
    expect(await card(kid.left)).toBeNull();
    expect(await card(kid.old)).toBeNull();
  });

  test("a child with no section, an unknown section or no group still shows, with nulls", async () => {
    const rows = (await page()).rows as any[];
    for (const key of ["noSec", "ghost"]) {
      expect(rows.find((r) => r.id === kid[key])).toMatchObject({ sectionId: null, sectionCode: null, sectionNameBn: null });
      expect(await card(kid[key])).toMatchObject({
        sectionId: null, classTeacherName: null, quranGroupNameBn: null, arabicGroupNameBn: null, gender: null, nameBn: null,
      });
    }
  });
});

describe("list", () => {
  test("order: class, section (none last), name, then ID as a number", async () => {
    expect(await ids()).toEqual(["9", "10", "11", "42", "43", "50"]);
  });

  test("paging keeps the total", async () => {
    expect(await page({ page: 2, pageSize: 4 })).toMatchObject({ total: 6, page: 2, pageSize: 4 });
    expect(await ids({ page: 2, pageSize: 4 })).toEqual(["43", "50"]);
    expect((await page()).pageSize).toBe(50);
  });

  test("class and section filters", async () => {
    expect(await ids({ classId: one, sectionId: sectionB })).toEqual(["11"]);
    expect(await ids({ classId: two, sectionId: sectionB })).toEqual([]);
    expect(await ids({ classId: "", sectionId: "", search: "" })).toHaveLength(6);
  });

  test("a bad id gives an empty page or no card, never a cast error", async () => {
    expect(await page({ classId: "nope" })).toMatchObject({ total: 0, rows: [] });
    expect(await page({ sectionId: "nope" })).toMatchObject({ total: 0, rows: [] });
    expect(await card("nope")).toBeNull();
    expect(await card(String(id()))).toBeNull();
  });

  test.each([
    ["ID", "42", ["42"]],
    ["ID in Bangla digits", "৪২", ["42"]],
    ["English name, any case and spacing", "  syn   SAME ", ["9", "10"]],
    ["Bangla name, single code point", "নমুনা\u09DF", ["10"]],
    ["Bangla name, letter plus nukta", "নমুনা\u09AF\u09BC", ["10"]],
    ["regex characters", "(test)", ["42"]],
    ["a regex wildcard is only text", ".*", []],
  ])("search by %s", async (_label, search, expected) => {
    expect(await ids({ search })).toEqual(expected);
  });

  test("the number of reads does not grow with the rows", async () => {
    await page();
    let reads = 0;
    mongoose.set("debug", (_collection: string, method: string) => { if (/^(find|aggregate|count)/.test(method)) reads++; });
    const count = async (args: Record<string, unknown>) => {
      reads = 0;
      await page(args);
      return reads;
    };
    const few = await count({ pageSize: 50 });
    const extra = Array.from({ length: 20 }, (_, i) => `extra${i}`);
    for (const [i, key] of extra.entries()) await addChild(key, String(900 + i), `Syn Extra ${i}`, two);
    const many = await count({ pageSize: 50 });
    mongoose.set("debug", false);
    const added = await page();
    await Student.collection.deleteMany({ _id: { $in: extra.map((k) => new Types.ObjectId(kid[k])) } });
    for (const k of extra) delete kid[k];
    expect(added.rows).toHaveLength(26);
    expect(few).toBeGreaterThan(0);
    expect(many).toBe(few);
  });
});

describe("card", () => {
  test("groups, class teacher and gender", async () => {
    expect(await card(kid.ten)).toMatchObject({
      gender: "female", classTeacherName: "Syn Teacher",
      quranGroupNameBn: "দল Q1", quranGroupLevel: "Level Q1", quranGroupGender: "girls", arabicGroupNameBn: "দল A1",
    });
  });

  test("a dated period covering today wins; a retired current group is hidden", async () => {
    expect(await card(kid.nine)).toMatchObject({ quranGroupNameBn: "দল Q2", arabicGroupNameBn: null });
  });

  test("the profile button: own section's teacher and office only, and only with the right", async () => {
    expect((await card(kid.ten)).canOpenProfile).toBe(true);
    expect((await card(kid.ten, office)).canOpenProfile).toBe(true);
    expect((await card(kid.ten, otherTeacher)).canOpenProfile).toBe(false);
    const revoked = authOf("TEACHER", teacherId, { revokedPermissions: ["student_profile:view"] });
    expect((await card(kid.ten, revoked)).canOpenProfile).toBe(false);
    expect((await card(kid.noSec, office)).canOpenProfile).toBe(false);
  });
});

// The app has no test runner: static reads of the screen, like navGroups.test.ts.
describe("the screen", () => {
  const screen = readFileSync(path.resolve(__dirname, "../../../app/src/screens/student/StudentListScreen.tsx"), "utf8");

  test("coming back keeps class, section, search and page: nothing resets on focus, and the profile opens on top", () => {
    expect(screen).not.toMatch(/useFocusEffect|useIsFocused|addListener/);
    expect(screen).toContain('navigation.navigate("StudentProfile"');
  });

  test("an empty section, class teacher or group shows a dash", () => {
    expect(screen).toContain('const DASH = "—"');
    expect(screen.match(/sectionNameBn \?\? DASH/g)).toHaveLength(2);
    expect(screen).toContain("classTeacherName ?? DASH");
    expect(screen).toContain("if (!nameBn) return DASH");
  });
});
