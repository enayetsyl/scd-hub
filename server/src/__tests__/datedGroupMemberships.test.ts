/**
 * YC-8 — dated Quran/Arabic group memberships. A child moved on 3 January keeps their
 * December days on the old group in history, ranking, rosters and marks; January reads the
 * new group. In-memory MongoDB, real services. Invented children only.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import * as devClock from "../lib/devClock";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";
import { Enrolment } from "../modules/foundation/models/Enrolment";
import { SubjectGroup } from "../modules/routine/models/SubjectGroup";
import { SubjectGroupMembership } from "../modules/routine/models/SubjectGroupMembership";
import { SubjectGroupPastMembership } from "../modules/routine/models/SubjectGroupPastMembership";
import { StudentAttendanceDay } from "../modules/attendance/models/StudentAttendanceDay";
import { Audit } from "../modules/platform/models/Audit";
import {
  groupMemberIdsOn,
  membershipOn,
  moveGroupMembers,
  undoGroupMoves,
  type GroupMove,
} from "../modules/routine/services/GroupMembershipService";
import { copyRetiredGroupAttendance, recordGroupDeparture } from "../modules/routine/services/GroupRetireAttendanceService";
import { rosterForUnit, resolveUnitsForIds, quranGroupByStudent } from "../modules/attendance/attendanceUnit";
import { absentNoApplication, studentAttendanceHistory } from "../modules/attendance/services/AttendanceReportService";
import { rankStudents, rankStudentsByGroupBreakdown } from "../modules/attendance/services/AttendanceRankingService";
import { absentOnRegister } from "../modules/trackers/services/deliveryAttendanceCheck";

jest.setTimeout(120_000);

let mongo: MongoMemoryServer;
const marker = new Types.ObjectId();
const ACTOR = new Types.ObjectId().toString();
const EFFECTIVE = "2027-01-03";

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
  jest.spyOn(devClock, "appNow").mockReturnValue(new Date("2027-01-10T06:00:00Z"));
  await Promise.all(Object.values(mongoose.models).map((model) => model.deleteMany({})));
});
afterEach(() => jest.restoreAllMocks());

const insert = async (model: mongoose.Model<any>, doc: Record<string, unknown>): Promise<string> =>
  (await model.collection.insertOne(doc)).insertedId.toString();
const oid = (id: string) => new Types.ObjectId(id);

async function group(code: string, track: "quran" | "arabic" = "quran"): Promise<string> {
  return insert(SubjectGroup, { track, level: "Qaida", gender: "mixed", code, nameBn: code, active: true });
}
let classId = "";
let sectionId = "";
async function school(): Promise<void> {
  classId = await insert(Class, { level: 2, nameBn: "দ্বিতীয়" });
  sectionId = await insert(Section, { classId: oid(classId), code: "ALL", nameBn: "মূল", active: true });
}
let seq = 0;
async function child(groupId?: string): Promise<string> {
  seq += 1;
  const id = await insert(Student, {
    name: `Child ${seq}`, schoolId: `T-${seq}`, classId: oid(classId), sectionId: oid(sectionId), active: true,
  });
  if (groupId) await SubjectGroupMembership.collection.insertOne({ groupId: oid(groupId), studentId: oid(id), track: "quran" });
  return id;
}
const groupDay = (groupId: string, dateKey: string, absent: string[] = []) =>
  insert(StudentAttendanceDay, { subjectGroupId: oid(groupId), dateKey, absentStudentIds: absent.map(oid), markedBy: marker, markedAt: new Date() });
const sectionDay = (dateKey: string, absent: string[] = []) =>
  insert(StudentAttendanceDay, { sectionId: oid(sectionId), dateKey, absentStudentIds: absent.map(oid), markedBy: marker, markedAt: new Date() });

const to = (studentId: string, toGroupId: string | null): GroupMove => ({ studentId, track: "quran", toGroupId });
const move = (moves: GroupMove[], key = EFFECTIVE) => moveGroupMembers(moves, key, ACTOR);
const unit = (unitId: string) => ({ unitType: "subjectgroup" as const, unitId });
const rosterIds = async (groupId: string, dateKey?: string) =>
  (await rosterForUnit(unit(groupId), dateKey)).map((s) => s.id).sort();
const history = async (id: string) =>
  (await studentAttendanceHistory(id, "2026-12-01", "2027-01-31")).days.map((d) => [d.dateKey, d.absent]);
const snapshot = async () => ({
  current: (await SubjectGroupMembership.find().lean()).map((m) => `${m.studentId}>${m.groupId}`).sort(),
  past: await SubjectGroupPastMembership.countDocuments(),
});

/** Child X sits in A, a stayer sits in B. A missed X on 20 Dec, B missed X on 4 Jan. */
async function moved() {
  await school();
  const [a, b] = [await group("A"), await group("B")];
  const x = await child(a);
  const stayer = await child(b);
  await groupDay(a, "2026-12-20", [x]);
  await groupDay(a, "2026-12-21");
  await groupDay(b, "2026-12-20");
  await groupDay(b, "2026-12-22");
  const result = await move([to(x, b)]);
  await groupDay(a, "2027-01-04");
  await groupDay(b, "2027-01-04", [x]);
  return { a, b, x, stayer, result };
}

describe("a child moved from A to B on 3 January", () => {
  it("history reads A in December and B in January", async () => {
    const { x } = await moved();
    expect(await history(x)).toEqual([["2026-12-20", true], ["2026-12-21", false], ["2027-01-04", true]]);
  });

  it("history reads the same through dated enrolments", async () => {
    const { x, stayer } = await moved();
    for (const id of [x, stayer]) {
      await insert(Enrolment, {
        studentId: oid(id), academicYearId: new Types.ObjectId(), classId: oid(classId), sectionId: oid(sectionId),
        status: "ACTIVE", classLevel: 2, startKey: "2026-01-01",
      });
    }
    expect(await history(x)).toEqual([["2026-12-20", true], ["2026-12-21", false], ["2027-01-04", true]]);
    expect(await rosterIds(await groupCode("A"), "2026-12-20")).toEqual([x]);
    const absent = await absentNoApplication(null, "2026-12-01", "2027-01-31");
    expect(absent.map((r) => r.dateKeys)).toEqual([["2026-12-20", "2027-01-04"]]);
    const dec = await rankStudents({ window: "month", anchorKey: "2026-12-15", axis: "school" });
    expect(dec.rows.find((r) => r.id === x)).toMatchObject({ heldDays: 2, absentDays: 1 });
  });

  it("the school ranking counts each month on that month's group", async () => {
    const { x } = await moved();
    const row = async (anchorKey: string) =>
      (await rankStudents({ window: "month", anchorKey, axis: "school" })).rows.find((r) => r.id === x);
    expect(await row("2026-12-15")).toMatchObject({ heldDays: 2, absentDays: 1 });
    expect(await row("2027-01-05")).toMatchObject({ heldDays: 1, absentDays: 1 });
  });

  it("group rankings keep December on A and January on B", async () => {
    const { a, b, x, stayer } = await moved();
    const ids = async (anchorKey: string, groupId: string) =>
      (await rankStudents({ window: "month", anchorKey, axis: "group", axisValue: groupId })).rows.map((r) => r.id).sort();
    expect(await ids("2026-12-15", a)).toEqual([x]);
    expect(await ids("2026-12-15", b)).toEqual([stayer]);
    expect(await ids("2027-01-05", a)).toEqual([]);
    expect(await ids("2027-01-05", b)).toEqual([x, stayer].sort());

    const dec = await rankStudentsByGroupBreakdown({ window: "month", anchorKey: "2026-12-15", track: "quran" });
    expect(dec.groups.map((g) => [g.code, g.memberCount, g.rows.map((r) => [r.id, r.heldDays, r.absentDays])])).toEqual([
      ["A", 1, [[x, 2, 1]]],
      ["B", 1, [[stayer, 2, 0]]],
    ]);
    expect(dec.studentsRanked).toBe(2);
  });

  it("a retired old group still shows its December days", async () => {
    const { a, x } = await moved();
    await SubjectGroup.updateOne({ _id: a }, { $set: { active: false } });
    const dec = await rankStudents({ window: "month", anchorKey: "2026-12-15", axis: "track", axisValue: "quran" });
    expect(dec.rows.find((r) => r.id === x)).toMatchObject({ heldDays: 2, absentDays: 1 });
  });

  it("rosters, units and the register check follow the date", async () => {
    const { a, b, x, stayer } = await moved();
    expect(await rosterIds(a, "2026-12-20")).toEqual([x]);
    expect(await rosterIds(b, "2026-12-20")).toEqual([stayer]);
    expect(await rosterIds(a, "2027-01-04")).toEqual([]);
    expect(await rosterIds(b, "2027-01-04")).toEqual([x, stayer].sort());
    expect(await rosterIds(b)).toEqual([x, stayer].sort());
    expect((await resolveUnitsForIds([x], "2027-01-02")).get(x)?.unitId).toBe(a);
    expect((await resolveUnitsForIds([x], EFFECTIVE)).get(x)?.unitId).toBe(b);
    expect((await quranGroupByStudent([x])).get(x)).toBe(b);
    expect(await absentOnRegister([x], "2026-12-20")).toEqual([x]);
  });
});

async function groupCode(code: string): Promise<string> {
  return String((await SubjectGroup.findOne({ code }).lean())!._id);
}

describe("moveGroupMembers", () => {
  it("merges two old groups into one new group, each keeping their own December", async () => {
    await school();
    const [a, b, c] = [await group("A"), await group("B"), await group("C")];
    const [x, y] = [await child(a), await child(b)];
    await groupDay(a, "2026-12-20", [x]);
    await groupDay(b, "2026-12-20");
    await move([to(x, c), to(y, c)]);
    expect(await history(x)).toEqual([["2026-12-20", true]]);
    expect(await history(y)).toEqual([["2026-12-20", false]]);
    expect(await groupMemberIdsOn(c, "2026-12-20")).toEqual([]);
    expect((await groupMemberIdsOn(c, EFFECTIVE)).sort()).toEqual([x, y].sort());
    expect(await groupMemberIdsOn(a, "2027-01-02")).toEqual([x]);
  });

  it("a child with no old group keeps the section days of December", async () => {
    await school();
    const b = await group("B");
    const x = await child();
    await sectionDay("2026-12-20", [x]);
    await groupDay(b, "2026-12-20");
    await move([to(x, b)]);
    await groupDay(b, "2027-01-04");
    expect(await history(x)).toEqual([["2026-12-20", true], ["2027-01-04", false]]);
    expect((await membershipOn([x], "quran", "2026-12-20")).has(x)).toBe(false);
    expect(await rosterIds(b, "2026-12-20")).toEqual([]);
  });

  it("moving to no group keeps December and reads the section afterwards", async () => {
    await school();
    const a = await group("A");
    const x = await child(a);
    await groupDay(a, "2026-12-20", [x]);
    await move([to(x, null)]);
    await groupDay(a, "2027-01-04");
    await sectionDay("2027-01-04");
    expect(await history(x)).toEqual([["2026-12-20", true], ["2027-01-04", false]]);
    expect((await quranGroupByStudent([x])).has(x)).toBe(false);
    expect((await resolveUnitsForIds([x], EFFECTIVE)).get(x)?.unitType).toBe("section");
  });

  it("running the same moves twice changes nothing, and an unchanged child adds nothing", async () => {
    await school();
    const [a, b] = [await group("A"), await group("B")];
    const [x, y] = [await child(a), await child(b)];
    const first = await move([to(x, b), to(y, b)]);
    expect(first.moved).toBe(1);
    const after = await snapshot();
    const second = await move([to(x, b), to(y, b)]);
    expect(second).toMatchObject({ moved: 0, undo: [] });
    expect(await snapshot()).toEqual(after);
    expect(after.past).toBe(1);
    expect(await Audit.countDocuments({ eventKind: "GROUP_MEMBERS_MOVED" })).toBe(1);
  });

  it("undo restores everything, and a second undo changes nothing", async () => {
    await school();
    const [a, b] = [await group("A"), await group("B")];
    const [x, y, z] = [await child(a), await child(), await child(a)];
    const before = await snapshot();
    const { undo } = await move([to(x, b), to(y, b), to(z, null)]);
    expect(await undoGroupMoves(undo, ACTOR)).toEqual({ restored: 3 });
    expect(await snapshot()).toEqual(before);
    expect(await undoGroupMoves(undo, ACTOR)).toEqual({ restored: 0 });
    expect(await snapshot()).toEqual(before);
  });

  it("refuses to undo a move that a later move has built on", async () => {
    await school();
    const [a, b, c] = [await group("A"), await group("B"), await group("C")];
    const x = await child(a);
    const first = await move([to(x, b)]);
    await move([to(x, c)], "2027-01-05");
    const before = await snapshot();
    await expect(undoGroupMoves(first.undo, ACTOR)).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
  });

  it("refuses a future date, a date before an earlier change, and a bad target - writing nothing", async () => {
    await school();
    const [a, b] = [await group("A"), await group("B")];
    const arabic = await group("AR", "arabic");
    const retired = await group("OLD");
    await SubjectGroup.updateOne({ _id: retired }, { $set: { active: false } });
    const [x, y] = [await child(a), await child(a)];
    await expect(move([to(x, b)], "2027-01-11")).rejects.toThrow("2027-01-11");
    await expect(move([to(x, b), to(y, arabic)])).rejects.toThrow();
    await expect(move([to(x, b), to(y, retired)])).rejects.toThrow();
    await expect(move([to(x, b), to(x, null)])).rejects.toThrow();
    expect(await snapshot()).toMatchObject({ past: 0 });
    await move([to(x, b)]);
    const before = await snapshot();
    await expect(move([to(y, b), to(x, a)], "2027-01-01")).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
  });

  it("a correction on the same day leaves no trace of the wrong group", async () => {
    await school();
    const [a, b, c] = [await group("A"), await group("B"), await group("C")];
    const x = await child(a);
    await move([to(x, b)]);
    await move([to(x, c)]);
    expect(await groupMemberIdsOn(b, EFFECTIVE)).toEqual([]);
    expect((await membershipOn([x], "quran", "2027-01-02")).get(x)).toBe(a);
    expect((await membershipOn([x], "quran", EFFECTIVE)).get(x)).toBe(c);
    expect(await SubjectGroupPastMembership.countDocuments()).toBe(1);
  });
});

describe("retiring a group after a dated move", () => {
  it("copies no days to the new groups", async () => {
    await school();
    const [a, b] = [await group("A"), await group("B")];
    const x = await child(a);
    await groupDay(a, "2026-12-20", [x]);
    await recordGroupDeparture(a, x);
    await move([to(x, b)]);
    const out = await copyRetiredGroupAttendance(a, ACTOR);
    expect(out).toEqual({ copied: [], skipped: [] });
    expect(await StudentAttendanceDay.countDocuments({ subjectGroupId: oid(b) })).toBe(0);
    expect(await history(x)).toEqual([["2026-12-20", true]]);
  });
});
