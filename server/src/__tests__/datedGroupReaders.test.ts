/**
 * YC-8 — the other past-date readers after a move, and the two app mutations
 * (addGroupMember / removeGroupMember) writing the dated periods. In-memory MongoDB.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";
import * as devClock from "../lib/devClock";
import { Student } from "../modules/foundation/models/Student";
import { SubjectGroup } from "../modules/routine/models/SubjectGroup";
import { SubjectGroupMembership } from "../modules/routine/models/SubjectGroupMembership";
import { SubjectGroupPastMembership } from "../modules/routine/models/SubjectGroupPastMembership";
import { ClassNote } from "../modules/routine/models/ClassNote";
import { moveGroupMembers, membershipOn } from "../modules/routine/services/GroupMembershipService";
import { rosterStudentIds } from "../modules/trackers/classTestAnchor";
import { groupSaturday } from "../modules/saturday-revision/services/RevisionService";
import { childClassNotes, childClassNotesRange } from "../modules/guardian/services/GuardianPortalService";
import { arabicGroupLevels } from "../modules/exams/services/ExamPaperQuestionService";
import { builder } from "../schema";
import "../modules/routine/resolvers/routine";

jest.setTimeout(120_000);

let mongo: MongoMemoryServer;
const ACTOR = new Types.ObjectId().toString();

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
const group = (code: string, track = "quran", level = "Hifz 1") =>
  insert(SubjectGroup, { track, level, gender: "mixed", code, nameBn: code, active: true });
let seq = 0;
async function child(groupId?: string, track = "quran"): Promise<string> {
  seq += 1;
  const id = await insert(Student, {
    name: `Child ${seq}`, schoolId: `R-${seq}`, classId: new Types.ObjectId(), sectionId: new Types.ObjectId(), active: true,
  });
  if (groupId) await SubjectGroupMembership.collection.insertOne({ groupId: oid(groupId), studentId: oid(id), track });
  return id;
}

describe("past-date readers after a move", () => {
  async function movedChild() {
    const [a, b] = [await group("A"), await group("B")];
    const x = await child(a);
    await moveGroupMembers([{ studentId: x, track: "quran", toGroupId: b }], "2027-01-03", ACTOR);
    return { a, b, x };
  }

  it("class-test marks roster is the group on the exam date", async () => {
    const { a, b, x } = await movedChild();
    const roster = (groupId: string, examDate: string) =>
      rosterStudentIds({ subjectGroupId: oid(groupId), examDate: new Date(examDate) } as never);
    expect(await roster(a, "2026-12-20T00:00:00Z")).toEqual([x]);
    expect(await roster(b, "2026-12-20T00:00:00Z")).toEqual([]);
    expect(await roster(b, "2027-01-05T00:00:00Z")).toEqual([x]);
  });

  it("the Saturday revision grid lists that Saturday's members", async () => {
    const { a, b, x } = await movedChild();
    const ids = async (g: string, day: string) => (await groupSaturday(g, new Date(`${day}T00:00:00Z`))).map((r) => r.studentId);
    expect(await ids(a, "2027-01-02")).toEqual([x]);
    expect(await ids(b, "2027-01-02")).toEqual([]);
    expect(await ids(b, "2027-01-09")).toEqual([x]);
  });

  it("a guardian still sees the old group's notes on old days, not the new group's", async () => {
    const { a, b, x } = await movedChild();
    const note = (groupId: string, day: string, text: string) =>
      insert(ClassNote, {
        slotId: new Types.ObjectId(), groupType: "subjectgroup", groupId: oid(groupId), date: new Date(`${day}T06:00:00`),
        subject: "QURAN", taughtSummaryBn: text, publishedBy: new Types.ObjectId(), publishedAt: new Date(),
      });
    await note(a, "2026-12-20", "a-dec");
    await note(b, "2026-12-20", "b-dec");
    await note(a, "2027-01-05", "a-jan");
    await note(b, "2027-01-05", "b-jan");
    const range = await childClassNotesRange(x, new Date("2026-12-01T06:00:00"), new Date("2027-01-31T06:00:00"));
    expect(range.map((d) => [d.dateKey, d.notes.map((n) => n.taughtSummaryBn)])).toEqual([
      ["2027-01-05", ["b-jan"]],
      ["2026-12-20", ["a-dec"]],
    ]);
    expect((await childClassNotes(x, new Date("2026-12-20T06:00:00"))).map((n) => n.taughtSummaryBn)).toEqual(["a-dec"]);
  });

  it("an exam reads the Arabic book of its own date", async () => {
    const [one, two] = [await group("AR1", "arabic", "Book 1"), await group("AR2", "arabic", "Book 2")];
    const x = await child(one, "arabic");
    await moveGroupMembers([{ studentId: x, track: "arabic", toGroupId: two }], "2027-01-03", ACTOR);
    expect((await arabicGroupLevels([x], "2026-12-10")).get(x)).toBe("Book 1");
    expect((await arabicGroupLevels([x])).get(x)).toBe("Book 2");
  });
});

describe("the app's add / remove member", () => {
  const run = (source: string): Promise<ExecutionResult> =>
    graphql({ schema: builder.toSchema(), source, contextValue: { auth: { role: "PRINCIPAL", userId: ACTOR } } }) as Promise<ExecutionResult>;
  const add = async (g: string, s: string) => expect((await run(`mutation { addGroupMember(groupId: "${g}", studentId: "${s}") }`)).errors).toBeUndefined();
  const remove = async (g: string, s: string) => expect((await run(`mutation { removeGroupMember(groupId: "${g}", studentId: "${s}") }`)).errors).toBeUndefined();
  const on = async (s: string, day: string) => (await membershipOn([s], "quran", day)).get(s);

  it("remove keeps the past on the old group; add does not claim the past", async () => {
    const [a, b] = [await group("A"), await group("B")];
    const x = await child(a);
    await remove(a, x);
    await add(b, x);
    expect(await on(x, "2027-01-09")).toBe(a); // yesterday
    expect(await on(x, "2027-01-10")).toBe(b); // today
    await add(b, x);
    expect(await SubjectGroupPastMembership.countDocuments()).toBe(1);
  });

  it("a first group given today is not read back into December, even if corrected at once", async () => {
    const [a, b] = [await group("A"), await group("B")];
    const x = await child();
    await add(a, x);
    await remove(a, x);
    await add(b, x);
    expect(await on(x, "2026-12-20")).toBeUndefined();
    expect(await on(x, "2027-01-10")).toBe(b);
  });
});
