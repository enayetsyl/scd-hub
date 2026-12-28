/** Numbered routine versions: numbering, publish safety, snapshot, state, diff and permissions. */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import "../registerResolvers";
import { builder } from "../schema";
import { Audit } from "../modules/platform/models/Audit";
import { RoutineVersion, type IRoutineVersion, type RoutineVersionSlot } from "../modules/routine/models/RoutineVersion";
import {
  createRoutineVersionDraft,
  publishRoutineVersion,
  updateRoutineVersionDraft,
  routineVersionState,
  previousVersion,
  diffSnapshots,
} from "../modules/routine/services/RoutineVersionService";
import { authOf, runner } from "./supportFixtures";

const oid = () => new Types.ObjectId();
const day = (key: string) => new Date(key);
const run = runner(builder.toSchema());

const ids = {
  year: oid(), nextYear: oid(), cls3: oid(), cls4: oid(), clsNext: oid(),
  sec3: oid(), sec4: oid(), secNext: oid(), quran: oid(), room: oid(),
  principal: oid(), teacher: oid(), other: oid(), guardian: oid(),
};
let mongo: MongoMemoryServer;

const slot = (over: Record<string, unknown>) => ({
  groupType: "section", groupId: ids.sec3, classId: ids.cls3, dayOfWeek: "SUN", periodNumber: 1, subject: "MATH",
  track: "general", isBreak: false, teacherId: ids.teacher, effectiveFrom: day("2026-01-01"), active: true,
  createdBy: ids.principal, ...over,
});

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await RoutineVersion.init(); // the unique indexes are part of what is tested
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  const db = mongoose.connection.db!;
  for (const c of await db.collections()) await c.deleteMany({});
  await db.collection("academicyears").insertMany([
    { _id: ids.year, label: "A", startDate: day("2026-01-01"), current: true },
    { _id: ids.nextYear, label: "B", startDate: day("2027-01-01"), current: false },
  ]);
  await db.collection("classes").insertMany([
    { _id: ids.cls3, level: 3, nameBn: "Three", academicYearId: ids.year },
    { _id: ids.cls4, level: 4, nameBn: "Four", academicYearId: ids.year },
    { _id: ids.clsNext, level: 3, nameBn: "Next", academicYearId: ids.nextYear },
  ]);
  await db.collection("sections").insertMany([
    { _id: ids.sec3, classId: ids.cls3, nameBn: "A" },
    { _id: ids.sec4, classId: ids.cls4, nameBn: "B" },
    { _id: ids.secNext, classId: ids.clsNext, nameBn: "C" },
  ]);
  await db.collection("subjectgroups").insertOne({ _id: ids.quran, nameBn: "Quran 1", track: "quran", code: "Q1" });
  await db.collection("rooms").insertOne({ _id: ids.room, code: "R1", nameBn: "Room 1" });
  await db.collection("users").insertMany([
    { _id: ids.teacher, name: "Test Teacher" },
    { _id: ids.other, name: "Other Teacher" },
  ]);
  const period = (number: number, durationMin: number) => ({ number, durationMin, isBreak: false, track: "general", nameBn: `P${number}` });
  await db.collection("periodgrids").insertOne({
    audienceKey: "class_1_5", classLevels: [1, 2, 3, 4, 5], season: "regular", active: true,
    periods: [period(1, 45), period(2, 40)],
    revisions: [{ effectiveFrom: day("2027-01-03"), periods: [period(1, 30), period(2, 40)] }],
  });
  await db.collection("routineslots").insertMany([
    slot({ roomId: ids.room }),
    // Another class at the same day and period.
    slot({ groupId: ids.sec4, classId: ids.cls4, subject: "BAN", teacherId: ids.other }),
    slot({ groupType: "subjectgroup", groupId: ids.quran, classId: undefined, periodNumber: 2, subject: "QURAN", track: "quran", teacherId: ids.other }),
    // Ended before the start date, ends on it, starts after it, removed, and another year's section.
    slot({ dayOfWeek: "MON", effectiveTo: day("2026-05-31") }),
    slot({ dayOfWeek: "TUE", effectiveTo: day("2026-06-01") }),
    slot({ dayOfWeek: "WED", effectiveFrom: day("2026-06-02") }),
    slot({ dayOfWeek: "THU", active: false }),
    slot({ groupId: ids.secNext, classId: ids.clsNext, periodNumber: 2 }),
  ]);
});

const draft = (from = "2026-06-01", title = "Routine") =>
  createRoutineVersionDraft({ academicYearId: String(ids.year), title, note: "", effectiveFrom: day(from), actorId: String(ids.principal) });
const publish = (v: IRoutineVersion) => publishRoutineVersion(String(v._id), String(ids.principal));
const stored = async (v: IRoutineVersion) => (await RoutineVersion.findById(v._id).lean())!;

describe("drafts and publishing", () => {
  it("numbers versions per year", async () => {
    expect((await publish(await draft("2026-06-01"))).number).toBe(1);
    expect((await publish(await draft("2026-07-01"))).number).toBe(2);
    const next = await createRoutineVersionDraft({
      academicYearId: String(ids.nextYear), title: "Next", effectiveFrom: day("2027-01-03"), actorId: String(ids.principal),
    });
    expect((await publish(next)).number).toBe(1);
  });

  it("allows one draft per Dhaka day, whatever the time of day", async () => {
    const first = await draft("2026-06-01T02:00:00+06:00");
    expect(first.effectiveFrom).toEqual(day("2026-06-01"));
    expect(first.number).toBeUndefined();
    await expect(draft("2026-06-01T23:00:00+06:00")).rejects.toThrow("A draft already exists");
    const second = await draft("2026-07-01");
    await expect(updateRoutineVersionDraft({ id: String(second._id), effectiveFrom: day("2026-06-01") })).rejects.toThrow("A draft already exists");
    // Once published, a new draft may start on the same day.
    await publish(first);
    await expect(draft("2026-06-01")).resolves.toBeDefined();
  });

  it("refuses a second publish and any later edit, changing nothing", async () => {
    const v = await draft();
    await publish(v);
    const before = await stored(v);
    await expect(publish(v)).rejects.toThrow("already published");
    await expect(updateRoutineVersionDraft({ id: String(v._id), title: "New" })).rejects.toThrow("cannot be changed");
    expect(await stored(v)).toEqual(before);
  });

  it("gives one number when the same draft is published twice at once", async () => {
    const v = await draft();
    const results = await Promise.allSettled([publish(v), publish(v)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await stored(v)).number).toBe(1);
    expect(await Audit.countDocuments({ eventKind: "ROUTINE_VERSION_PUBLISHED" })).toBe(1);
  });

  it("gives different numbers to two drafts published at once", async () => {
    const a = await draft("2026-06-01");
    const b = await draft("2026-07-01");
    const both = await Promise.all([publish(a), publish(b)]);
    expect(both.map((v) => v.number).sort()).toEqual([1, 2]);
  });

  it("writes audit rows for create and publish", async () => {
    await publish(await draft());
    const rows = await Audit.find().sort({ eventAt: 1 }).lean();
    expect(rows.map((r) => r.eventKind)).toEqual(["ROUTINE_VERSION_CREATED", "ROUTINE_VERSION_PUBLISHED"]);
  });
});

describe("snapshot", () => {
  it("holds the slots in force on the start day, with names and times", async () => {
    const { snapshot } = await publish(await draft());
    const slots = snapshot!.slots;
    expect(slots.map((s) => `${s.dayOfWeek}${s.periodNumber}:${s.sectionName ?? s.subjectGroupName}`)).toEqual([
      "SUN1:Four · B", "SUN1:Three · A", "SUN2:Quran 1", "TUE1:Three · A",
    ]);
    expect(slots[1]).toMatchObject({
      sectionId: String(ids.sec3), subjectGroupId: null, teacherName: "Test Teacher", roomName: "Room 1",
      startMinutes: 420, endMinutes: 465,
    });
    expect(slots[2]).toMatchObject({ sectionId: null, subjectGroupId: String(ids.quran), startMinutes: 465, endMinutes: 505 });
    expect(snapshot!.periodLists[0].audienceKey).toBe("class_1_5");
    expect(snapshot!.periodLists[0].periods[0]).toMatchObject({ startMinutes: 420, endMinutes: 465 });
  });

  it("uses the period times of the start day", async () => {
    const next = await createRoutineVersionDraft({
      academicYearId: String(ids.year), title: "Later", effectiveFrom: day("2027-01-03"), actorId: String(ids.principal),
    });
    const { snapshot } = await publish(next);
    expect(snapshot!.periodLists[0].periods[0]).toMatchObject({ durationMin: 30, endMinutes: 450 });
  });

  it("does not change when the slots are edited later", async () => {
    const v = await draft();
    await publish(v);
    const before = (await stored(v)).snapshot;
    await mongoose.connection.db!.collection("routineslots").updateMany({}, { $set: { subject: "ENG", teacherId: ids.other } });
    await mongoose.connection.db!.collection("users").updateMany({}, { $set: { name: "Renamed" } });
    expect((await stored(v)).snapshot).toEqual(before);
  });
});

describe("state and order by date", () => {
  const v = (number: number, from: string, status: "DRAFT" | "PUBLISHED" = "PUBLISHED") =>
    ({ _id: oid(), academicYearId: ids.year, number, effectiveFrom: day(from), status }) as IRoutineVersion;
  const one = v(1, "2026-01-01");
  const two = v(2, "2026-06-01");
  const three = v(3, "2026-06-01");
  const later = v(4, "2026-09-01");
  const unpublished = v(0, "2026-06-02", "DRAFT");
  const all = [one, two, three, later, unpublished];
  const states = (today: string) => all.map((x) => routineVersionState(x, all, new Date(today)));

  it("is live from its start day; the higher number wins a shared day", () => {
    expect(states("2026-06-15T12:00:00+06:00")).toEqual(["SUPERSEDED", "SUPERSEDED", "LIVE", "UPCOMING", null]);
    expect(states("2026-05-31T23:00:00+06:00")).toEqual(["LIVE", "UPCOMING", "UPCOMING", "UPCOMING", null]);
    expect(states("2026-06-01T00:30:00+06:00")[2]).toBe("LIVE");
  });

  it("finds the version before it by start day, then number", () => {
    const lateNumber = v(5, "2026-03-01");
    expect(previousVersion(two, [...all, lateNumber])).toBe(lateNumber);
    expect(previousVersion(three, all)).toBe(two);
    expect(previousVersion(one, all)).toBeNull();
  });
});

describe("diffSnapshots", () => {
  const s = (over: Partial<RoutineVersionSlot> = {}): RoutineVersionSlot => ({
    dayOfWeek: "SUN", periodNumber: 1, startMinutes: 420, endMinutes: 465, sectionId: "a", sectionName: "A",
    subjectGroupId: null, subjectGroupName: null, subject: "MATH", track: "general", isBreak: false,
    teacherId: "t1", teacherName: "One", roomId: null, roomName: null, ...over,
  });
  const snap = (...slots: RoutineVersionSlot[]) => ({ slots, periodLists: [] });
  const otherClass = s({ sectionId: "b", sectionName: "B", subject: "BAN" });

  it("keeps classes at the same day and period apart", () => {
    const diff = diffSnapshots(snap(s(), otherClass), snap(s(), { ...otherClass, teacherId: "t2" }));
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.changed).toEqual([{ before: otherClass, after: { ...otherClass, teacherId: "t2" }, fields: ["teacher"] }]);
  });

  it("reports subject, room and time changes, additions and removals", () => {
    const moved = s({ subject: "ENG", roomId: "r", startMinutes: 430, endMinutes: 475 });
    const added = s({ periodNumber: 2 });
    const diff = diffSnapshots(snap(s(), otherClass), snap(moved, added));
    expect(diff.changed).toEqual([{ before: s(), after: moved, fields: ["subject", "room", "time"] }]);
    expect(diff.added).toEqual([added]);
    expect(diff.removed).toEqual([otherClass]);
  });

  it("handles two slots in one place", () => {
    const second = s({ subject: "ARABIC", teacherId: "t2" });
    expect(diffSnapshots(snap(s(), second), snap(second, s()))).toEqual({ added: [], removed: [], changed: [] });
    expect(diffSnapshots(snap(s(), second), snap(s()))).toEqual({ added: [], removed: [second], changed: [] });
  });
});

describe("GraphQL permissions", () => {
  const principal = () => authOf(ids.principal, "PRINCIPAL");
  const teacher = (extra: Record<string, unknown> = {}) => authOf(ids.teacher, "TEACHER", extra);

  const LIST = `query($y: String!) { routineVersions(academicYearId: $y) { id number state slots { dayOfWeek } } }`;
  const ONE = `query($id: String!) { routineVersion(id: $id) { state slots { teacherId sectionName } periodLists { audienceKey periods { startMinutes } } } }`;
  const MINE = `query($id: String!) { myRoutineInVersion(id: $id) { teacherId } }`;
  const CHANGES = `query($id: String!) { routineVersionChanges(id: $id) { previousNumber added { dayOfWeek } removed { dayOfWeek } changed { fields before { teacherName } after { teacherName } } } }`;
  const CREATE = `mutation($y: String!, $d: String!) { createRoutineVersion(academicYearId: $y, title: "T", effectiveFrom: $d) { id status state slots { dayOfWeek } } }`;
  const UPDATE = `mutation($id: String!) { updateRoutineVersion(id: $id, note: "changed") { note } }`;
  const PUBLISH = `mutation($id: String!) { publishRoutineVersion(id: $id) { number state } }`;

  async function seed() {
    const first = await publish(await draft("2026-01-01"));
    await mongoose.connection.db!.collection("routineslots").updateOne({ dayOfWeek: "SUN", subject: "BAN" }, { $set: { teacherId: ids.teacher } });
    const second = await publish(await draft("2026-02-01"));
    const open = await draft("2026-03-01");
    return { first: String(first._id), second: String(second._id), open: String(open._id) };
  }

  it("shows a viewer only published versions and only their own slots", async () => {
    const v = await seed();
    const list = await run(LIST, teacher(), { y: String(ids.year) });
    expect(list.errors).toBeUndefined();
    expect(list.data!.routineVersions.map((x: any) => [x.number, x.state])).toEqual([[2, "LIVE"], [1, "SUPERSEDED"]]);
    const one = (await run(ONE, teacher(), { id: v.second })).data!.routineVersion;
    expect(one.slots.length).toBeGreaterThan(0);
    expect(one.slots.every((s: any) => s.teacherId === String(ids.teacher))).toBe(true);
    expect(one.periodLists[0].periods[0].startMinutes).toBe(420);
    const mine = (await run(MINE, teacher(), { id: v.second })).data!.myRoutineInVersion;
    expect(mine.length).toBe(one.slots.length);
    expect((await run(ONE, teacher(), { id: v.open })).errors?.[0].message).toBe("Routine version not found");
    expect((await run(MINE, teacher(), { id: v.open })).errors).toBeDefined();
    expect((await run(CHANGES, teacher(), { id: v.second })).errors).toBeDefined();
  });

  it("refuses a viewer every mutation", async () => {
    const v = await seed();
    expect((await run(CREATE, teacher(), { y: String(ids.year), d: "2026-04-01" })).errors).toBeDefined();
    expect((await run(UPDATE, teacher(), { id: v.open })).errors).toBeDefined();
    expect((await run(PUBLISH, teacher(), { id: v.open })).errors).toBeDefined();
    expect(await RoutineVersion.countDocuments({ status: "DRAFT", note: "" })).toBe(1);
  });

  it("shows routine:view_all every slot and the changes, but no drafts", async () => {
    const v = await seed();
    const all = teacher({ grantedPermissions: ["routine:view_all"] });
    expect((await run(ONE, all, { id: v.second })).data!.routineVersion.slots).toHaveLength(5);
    const changes = (await run(CHANGES, all, { id: v.second })).data!.routineVersionChanges;
    expect(changes).toEqual({
      previousNumber: 1, added: [], removed: [],
      changed: [{ fields: ["teacher"], before: { teacherName: "Other Teacher" }, after: { teacherName: "Test Teacher" } }],
    });
    expect((await run(CHANGES, all, { id: v.first })).data!.routineVersionChanges.previousNumber).toBeNull();
    expect((await run(ONE, all, { id: v.open })).errors).toBeDefined();
  });

  it("lets routine:edit create, list, open, update and publish drafts", async () => {
    const made = await run(CREATE, principal(), { y: String(ids.year), d: "2026-04-01" });
    expect(made.errors).toBeUndefined();
    expect(made.data!.createRoutineVersion).toMatchObject({ status: "DRAFT", state: null, slots: [] });
    const id = made.data!.createRoutineVersion.id;
    expect((await run(LIST, principal(), { y: String(ids.year) })).data!.routineVersions).toHaveLength(1);
    expect((await run(ONE, principal(), { id })).errors).toBeUndefined();
    expect((await run(UPDATE, principal(), { id })).data!.updateRoutineVersion.note).toBe("changed");
    expect((await run(PUBLISH, principal(), { id })).data!.publishRoutineVersion).toEqual({ number: 1, state: "LIVE" });
    expect((await run(CREATE, principal(), { y: String(ids.year), d: "2026-02-30" })).errors?.[0].message).toBe("Invalid effectiveFrom");
  });

  it("refuses a guardian and a signed-out caller everywhere", async () => {
    const v = await seed();
    const guardian = authOf(ids.guardian, "GUARDIAN", { grantedPermissions: ["routine:view", "routine:view_all", "routine:edit"] });
    const calls: Array<[string, Record<string, unknown>]> = [
      [LIST, { y: String(ids.year) }], [ONE, { id: v.second }], [MINE, { id: v.second }], [CHANGES, { id: v.second }],
      [CREATE, { y: String(ids.year), d: "2026-04-01" }], [UPDATE, { id: v.open }], [PUBLISH, { id: v.open }],
    ];
    for (const auth of [guardian, null]) {
      for (const [q, vars] of calls) expect((await run(q, auth, vars)).errors).toBeDefined();
    }
  });
});
