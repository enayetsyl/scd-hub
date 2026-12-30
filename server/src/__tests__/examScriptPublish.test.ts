/**
 * Guardians open their child's scanned exam paper (D-#1749), on an in-memory MongoDB: real services, real
 * `GET /files/:id` route (Drive stubbed), real GraphQL schema. Fake data only.
 *
 *   gate     own child only, only while published + released + not held, this year and the last
 *   publish  one message per child and guardian per publish; twice or two at once sends one
 *   hold     hides at once; a changed paper waits for the next publish
 */
import express from "express";
import jwt from "jsonwebtoken";
import mongoose, { Types } from "mongoose";
import request from "supertest";
import { graphql, type ExecutionResult } from "graphql";
import { MongoMemoryServer } from "mongodb-memory-server";

jest.mock("../modules/platform/services/DriveStore", () => {
  const actual = jest.requireActual("../modules/platform/services/DriveStore");
  return { ...actual, downloadFromDrive: async () => Buffer.from("jpeg-bytes"), uploadToDrive: async () => "d", deleteFromDrive: async () => undefined };
});

import { builder } from "../schema";
import "../modules/exams/resolvers/examScript";
import "../modules/exams/resolvers/examScriptPublish";
import { filesRouter } from "../routes/files";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Class } from "../modules/foundation/models/Class";
import { Guardian } from "../modules/foundation/models/Guardian";
import { GuardianLink } from "../modules/foundation/models/GuardianLink";
import { Student } from "../modules/foundation/models/Student";
import { Exam } from "../modules/exams/models/Exam";
import { ExamPaper } from "../modules/exams/models/ExamPaper";
import { ExamScript } from "../modules/exams/models/ExamScript";
import { StoredFile } from "../modules/platform/models/StoredFile";
import { Notification } from "../modules/notifications/models/Notification";
import { Audit } from "../modules/platform/models/Audit";
import { approveExamResults, sendBackExamResults, submitExamResults, unpublishExamResults } from "../modules/exams/services/ExamPublishService";
import {
  attachExamScriptPages,
  examScriptSheet,
  removeExamScriptPage,
  scanQueue,
  setExamScriptMissing,
} from "../modules/exams/services/ExamScriptService";
import {
  EXAM_SCRIPT_DENIED_BN,
  examScriptPublishState,
  guardianExamScripts,
  publishExamScripts,
  setExamScriptHold,
  unpublishExamScripts,
} from "../modules/exams/services/ExamScriptPublishService";

jest.setTimeout(180_000);

const SECRET = process.env.JWT_SECRET ?? "dev-secret";
const app = express().use("/files", filesRouter);
const schema = builder.toSchema();

const ACTOR = new Types.ObjectId().toString();
const year = { old: new Types.ObjectId(), prev: new Types.ObjectId(), now: new Types.ObjectId() };
const classId = new Types.ObjectId();
const child = new Types.ObjectId(); // the linked child
const other = new Types.ObjectId(); // another family's child
const mother = new Types.ObjectId();
const father = new Types.ObjectId();
const otherParent = new Types.ObjectId();
const SID = child.toString();
const OID = other.toString();

type Auth = { role: string; userId: string } | null;
const as = (auth: Auth) => ({ auth }) as never;
const guardian = (id: Types.ObjectId) => ({ role: "GUARDIAN", userId: id.toString() });
const MOTHER = as(guardian(mother));

let mongo: MongoMemoryServer;
let examId: string;
let ban: string;
let math: string;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

async function paper(subject: string, exam = examId): Promise<string> {
  const p = await ExamPaper.create({
    examId: exam, classId, subject, components: [{ component: "FINAL", maxMarks: 100 }], paperFullMarks: 100,
    tabulatedAt: new Date(), tabulatedBy: ACTOR,
  });
  return p._id.toString();
}

async function page(name = "fake-scan.jpg"): Promise<string> {
  const f = await StoredFile.create({ kind: "exam_script", mime: "image/jpeg", sizeBytes: 10, originalName: name, driveFileId: "drv", uploadedBy: ACTOR });
  return f._id.toString();
}

const scan = async (paperId: string, studentId = SID): Promise<string> => {
  const id = await page();
  await attachExamScriptPages(paperId, studentId, [id], ACTOR);
  return id;
};

const publishResults = async (): Promise<void> => {
  await submitExamResults(examId, ACTOR);
  await approveExamResults(examId, ACTOR);
};

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([Notification.syncIndexes(), ExamScript.syncIndexes()]);
  await AcademicYear.collection.insertMany([
    { _id: year.old, label: "2024", current: false, startDate: new Date("2024-01-01"), endDate: new Date("2024-12-31") },
    { _id: year.prev, label: "2025", current: false, startDate: new Date("2025-01-01"), endDate: new Date("2025-12-31") },
    { _id: year.now, label: "2026", current: true, startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31") },
  ]);
  await Class.collection.insertOne({ _id: classId, level: 4, nameBn: "চতুর্থ", academicYearId: year.now });
  await Student.collection.insertMany([
    { _id: child, schoolId: "T-001", name: "Test Child", nameBn: "পরীক্ষা শিশু", classId, active: true },
    { _id: other, schoolId: "T-002", name: "Other Child", classId, active: true },
  ]);
  await Guardian.collection.insertMany([
    { _id: mother, name: "Test Mother", identifierKind: "PHONE", identifier: "1", active: true },
    { _id: father, name: "Test Father", identifierKind: "PHONE", identifier: "2", active: true },
    { _id: otherParent, name: "Other Parent", identifierKind: "PHONE", identifier: "3", active: true },
  ]);
  await GuardianLink.collection.insertMany([
    { guardianId: mother, studentId: child, relation: "MOTHER", active: true },
    { guardianId: father, studentId: child, relation: "FATHER", active: true },
    { guardianId: otherParent, studentId: other, relation: "FATHER", active: true },
  ]);
  const exam = await Exam.create({ academicYearId: year.now, term: "ANNUAL", name: "Test Annual", status: "MARKING", createdBy: ACTOR });
  examId = exam._id.toString();
  ban = await paper("BAN");
  math = await paper("MATH");
});

const list = async (ctx = MOTHER, studentId = SID) => guardianExamScripts(ctx, studentId, examId);
const subjects = async () => (await list()).map((s) => s.subject);
const get = (fileId: string, auth: Auth) => {
  const r = request(app).get(`/files/${fileId}`);
  return auth ? r.set("Authorization", `Bearer ${jwt.sign(auth, SECRET)}`) : r;
};
const status = async (fileId: string, auth: Auth = guardian(mother)) => (await get(fileId, auth)).status;
const notices = () => Notification.find({ kind: "EXAM_SCRIPT_PUBLISHED" }).sort({ createdAt: 1 }).lean();
const noticesTo = async (id: Types.ObjectId) => (await notices()).filter((n) => String(n.recipientGuardianId) === String(id));

/** Absent from the list AND refused by the file route. */
async function expectHidden(fileId: string): Promise<void> {
  expect(await list()).toEqual([]);
  const res = await get(fileId, guardian(mother));
  expect(res.status).toBe(403);
  expect(res.body.error).toBe(EXAM_SCRIPT_DENIED_BN);
}

describe("who may open a paper", () => {
  let mine: string;
  let theirs: string;
  beforeEach(async () => {
    mine = await scan(ban);
    theirs = await scan(ban, OID);
    await publishResults();
    await publishExamScripts(examId, ACTOR);
  });

  it("the child's own guardian sees the list and opens the page, with no-store", async () => {
    expect(await list()).toEqual([{ subject: "BAN", subjectLabelBn: expect.any(String), pages: [{ fileId: mine, mime: "image/jpeg" }] }]);
    const res = await get(mine, guardian(mother));
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });

  it("another family's child is refused on the list and on the file", async () => {
    await expect(list(MOTHER, OID)).rejects.toThrow("অনুমতি নেই");
    const res = await get(theirs, guardian(mother));
    expect(res.status).toBe(403);
    expect(res.body.error).toBe(EXAM_SCRIPT_DENIED_BN);
  });

  it("not logged in is refused; so is an untagged file", async () => {
    expect(await status(mine, null)).toBe(403);
    await expect(list(as(null))).rejects.toThrow();
    expect(await status(await page())).toBe(403);
  });

  it("an inactive guardian or a closed link is refused", async () => {
    await GuardianLink.updateOne({ guardianId: mother, studentId: child }, { $set: { active: false } });
    expect(await status(mine)).toBe(403);
    await expect(list()).rejects.toThrow("অনুমতি নেই");
    await Guardian.updateOne({ _id: father }, { $set: { active: false } });
    expect(await status(mine, guardian(father))).toBe(403);
  });

  it("staff read as before: scan desk and exam readers; a login with neither is refused", async () => {
    expect(await status(mine, { role: "OFFICE", userId: ACTOR })).toBe(200);
    expect(await status(mine, { role: "TEACHER", userId: ACTOR })).toBe(200);
    expect(
      await status(mine, { role: "TEACHER", userId: ACTOR, revokedPermissions: ["exam_results:view"] } as never),
    ).toBe(403);
  });

  it("the guardian's answer carries no hold, note or file name; the schema has no such field", async () => {
    const text = JSON.stringify(await list());
    expect(text).not.toMatch(/fake-scan|hold|note|originalName|scanned|mark/i);
    const run = (field: string) =>
      graphql({
        schema,
        source: `{ guardianExamScripts(studentId: "${SID}", examId: "${examId}") { ${field} } }`,
        contextValue: { auth: guardian(mother) },
      }) as Promise<ExecutionResult>;
    expect((await run("subject subjectLabelBn pages { fileId mime }")).errors).toBeUndefined();
    for (const field of ["hold", "pages { originalName }", "missingNote"]) expect((await run(field)).errors).toBeDefined();
  });

  it("a child moved to a new class in a new current year still opens the paper", async () => {
    const nextYear = new Types.ObjectId();
    await AcademicYear.updateMany({}, { $set: { current: false } });
    await AcademicYear.collection.insertOne({ _id: nextYear, label: "2027", current: true, startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31") });
    await Student.updateOne({ _id: child }, { $set: { classId: new Types.ObjectId() } });
    expect(await subjects()).toEqual(["BAN"]);
    expect(await status(mine)).toBe(200);
  });

  it("an exam from two years ago is refused, on the list, the file and the publish", async () => {
    await Exam.updateOne({ _id: examId }, { $set: { academicYearId: year.old } });
    await expectHidden(mine);
    await expect(publishExamScripts(examId, ACTOR)).rejects.toThrow("গত বছরের");
  });
});

describe("hidden until shown", () => {
  it("before the papers are published", async () => {
    const mine = await scan(ban);
    await publishResults();
    await expectHidden(mine);
  });

  it("publish is refused while the results are not published, and changes nothing", async () => {
    const mine = await scan(ban);
    await expect(publishExamScripts(examId, ACTOR)).rejects.toThrow("আগে পরীক্ষার ফলাফল প্রকাশ");
    await expectHidden(mine);
    expect((await ExamScript.findOne().lean())!.releasedAt).toBeUndefined();
    expect(await notices()).toHaveLength(0);
  });

  it("results unpublished or sent back", async () => {
    const mine = await scan(ban);
    await publishResults();
    await publishExamScripts(examId, ACTOR);
    await unpublishExamResults(examId, ACTOR);
    await expectHidden(mine);
    await publishResults();
    expect(await status(mine)).toBe(200);
    await sendBackExamResults(examId, "correction", ACTOR);
    await expectHidden(mine);
  });

  it("nothing releasable: refused, and nothing changes", async () => {
    await publishResults();
    await setExamScriptMissing(ban, SID, true, "absent", ACTOR);
    await expect(publishExamScripts(examId, ACTOR)).rejects.toThrow("কোনো খাতা নেই");
    const exam = await Exam.findById(examId).lean();
    expect(exam!.scriptsPublishedAt).toBeUndefined();
    expect(exam!.scriptPublishSeq ?? 0).toBe(0);
    expect(await list()).toEqual([]);
  });

  it("a paper marked missing or left with no pages is absent", async () => {
    await setExamScriptMissing(ban, SID, true, "absent", ACTOR);
    const m = await scan(math);
    await publishResults();
    await publishExamScripts(examId, ACTOR);
    expect(await subjects()).toEqual(["MATH"]);
    await removeExamScriptPage(math, SID, m, ACTOR);
    await expectHidden(m);
  });

  it("old rows without the new fields are off", async () => {
    const mine = await page();
    await ExamScript.collection.insertOne({ examId: new Types.ObjectId(examId), paperId: new Types.ObjectId(ban), studentId: child, fileIds: [new Types.ObjectId(mine)] });
    await publishResults();
    await Exam.collection.updateOne({ _id: new Types.ObjectId(examId) }, { $unset: { scriptPublishSeq: "" } });
    await expectHidden(mine);
    await publishExamScripts(examId, ACTOR);
    expect(await status(mine)).toBe(200);
  });
});

describe("publish and its messages", () => {
  beforeEach(async () => {
    await scan(ban);
    await publishResults();
  });

  it("one message per child and guardian, with the agreed words; pressing twice adds none", async () => {
    await scan(ban, OID);
    await publishExamScripts(examId, ACTOR);
    await publishExamScripts(examId, ACTOR);
    expect(await notices()).toHaveLength(3);
    const [n] = await noticesTo(mother);
    expect(n!.titleBn).toBe("পরীক্ষার খাতা দেখুন");
    expect(n!.bodyBn).toMatch(/^Test Annual: পরীক্ষা শিশু-এর .+ বিষয়ের খাতা অ্যাপে প্রকাশিত হয়েছে। ফলাফল পাতা থেকে দেখুন। খাতার নম্বর ও অ্যাপের নম্বর আলাদা হলে অ্যাপের নম্বরই চূড়ান্ত।$/);
    expect(n!.refs).toMatchObject({ examId, studentId: SID });
    expect((await Exam.findById(examId).lean())!.scriptPublishSeq).toBe(1);
    expect(await Audit.countDocuments({ eventKind: "EXAM_SCRIPTS_PUBLISHED" })).toBe(1);
  });

  it("two presses at once send one message per child and guardian", async () => {
    await scan(math);
    await scan(ban, OID);
    await Promise.all([publishExamScripts(examId, ACTOR), publishExamScripts(examId, ACTOR)]);
    expect(await notices()).toHaveLength(3);
    expect((await noticesTo(mother))[0]!.bodyBn).toContain(", ");
    expect((await Exam.findById(examId).lean())!.scriptPublishSeq).toBe(1);
  });

  it("a late upload stays hidden until the next publish, then one message with only the new subject", async () => {
    await publishExamScripts(examId, ACTOR);
    const first = (await noticesTo(mother))[0]!.bodyBn;
    const late = await scan(math);
    expect(await subjects()).toEqual(["BAN"]);
    expect(await status(late)).toBe(403);
    expect(await examScriptPublishState(examId)).toMatchObject({ showingCount: 1, newCount: 1, messageChildren: 1 });
    await publishExamScripts(examId, ACTOR);
    expect(await subjects()).toEqual(["BAN", "MATH"]);
    const mine = await noticesTo(mother);
    expect(mine).toHaveLength(2);
    const banLabel = (await list()).find((s) => s.subject === "BAN")!.subjectLabelBn;
    expect(first).toContain(banLabel);
    expect(mine[1]!.bodyBn).not.toContain(banLabel);
  });

  it("adding or removing a page hides the paper until it is published again", async () => {
    await publishExamScripts(examId, ACTOR);
    const extra = await scan(ban);
    await expectHidden(extra);
    await publishExamScripts(examId, ACTOR);
    expect(await status(extra)).toBe(200);
    await removeExamScriptPage(ban, SID, extra, ACTOR);
    expect(await list()).toEqual([]);
  });

  it("unpublish then publish shows the papers again with no second message", async () => {
    const mine = (await ExamScript.findOne({ studentId: child }).lean())!.fileIds[0]!.toString();
    await publishExamScripts(examId, ACTOR);
    await unpublishExamScripts(examId, ACTOR);
    await expectHidden(mine);
    await expect(unpublishExamScripts(examId, ACTOR)).rejects.toThrow("চালু নেই");
    await publishExamScripts(examId, ACTOR);
    expect(await status(mine)).toBe(200);
    expect(await notices()).toHaveLength(2);
  });

  it("an inactive guardian or a closed link gets no message", async () => {
    await Guardian.updateOne({ _id: mother }, { $set: { active: false } });
    await GuardianLink.updateOne({ guardianId: father }, { $set: { active: false } });
    await publishExamScripts(examId, ACTOR);
    expect(await notices()).toHaveLength(0);
  });

  it("a failed send does not fail the publish or stop the others, and the next publish sends it", async () => {
    const real = Notification.updateOne.bind(Notification);
    const spy = jest.spyOn(Notification, "updateOne").mockImplementationOnce((() => {
      throw new Error("send failed");
    }) as never);
    const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
    await publishExamScripts(examId, ACTOR);
    spy.mockImplementation(real as never);
    expect(await notices()).toHaveLength(1);
    expect((await subjects())).toEqual(["BAN"]);
    await publishExamScripts(examId, ACTOR);
    expect(await notices()).toHaveLength(2);
    spy.mockRestore();
    quiet.mockRestore();
  });
});

describe("hold", () => {
  let mine: string;
  beforeEach(async () => {
    mine = await scan(ban);
    await publishResults();
  });

  it("hides a shown paper at once; lifting it waits for the next publish", async () => {
    await publishExamScripts(examId, ACTOR);
    await expect(setExamScriptHold(ban, SID, true, "  ", ACTOR)).rejects.toThrow("কারণ");
    await setExamScriptHold(ban, SID, true, "page is blurred", ACTOR);
    await expectHidden(mine);
    const student = (await examScriptSheet(ban)).students.find((s) => s.studentId === SID)!;
    expect(student).toMatchObject({ released: false, hold: { note: "page is blurred" } });
    expect((await scanQueue(examId)).find((r) => r.paperId === ban)).toMatchObject({ releasedCount: 0, waitingCount: 0, heldCount: 1 });
    await setExamScriptHold(ban, SID, false, null, ACTOR);
    await expectHidden(mine);
    await publishExamScripts(examId, ACTOR);
    expect(await status(mine)).toBe(200);
  });

  it("a held paper is not released and its family gets no message", async () => {
    await scan(math);
    await setExamScriptHold(ban, SID, true, "wait", ACTOR);
    await publishExamScripts(examId, ACTOR);
    expect(await subjects()).toEqual(["MATH"]);
    expect(await status(mine)).toBe(403);
    expect(await examScriptPublishState(examId)).toMatchObject({ showingCount: 1, newCount: 0, heldCount: 1, showingChildren: 1 });
  });

  it("the audit rows carry ids and counts only", async () => {
    await publishExamScripts(examId, ACTOR);
    await setExamScriptHold(ban, SID, true, "private words", ACTOR);
    await setExamScriptHold(ban, SID, false, null, ACTOR);
    await unpublishExamScripts(examId, ACTOR);
    const rows = await Audit.find({ eventKind: /^EXAM_SCRIPTS?_(PUBLISHED|UNPUBLISHED|HELD|HOLD_LIFTED)$/ }).lean();
    expect(rows.map((r) => r.eventKind).sort()).toEqual([
      "EXAM_SCRIPTS_PUBLISHED", "EXAM_SCRIPTS_UNPUBLISHED", "EXAM_SCRIPT_HELD", "EXAM_SCRIPT_HOLD_LIFTED",
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/private words|Test Child|পরীক্ষা শিশু/);
  });
});

describe("permissions (real schema)", () => {
  const run = (source: string, auth: Auth) => graphql({ schema, source, contextValue: { auth } }) as Promise<ExecutionResult>;
  const publish = () => `mutation { publishExamScripts(examId: "${examId}") { published } }`;
  const unpublish = () => `mutation { unpublishExamScripts(examId: "${examId}") { published } }`;
  const hold = () => `mutation { setExamScriptHold(paperId: "${ban}", studentId: "${SID}", hold: true, note: "x") { paper { heldCount } } }`;
  const PRINCIPAL = { role: "PRINCIPAL", userId: ACTOR };

  beforeEach(async () => {
    await scan(ban);
    await publishResults();
  });

  it("a teacher, the Office and a guardian cannot publish; a teacher and a guardian cannot hold", async () => {
    for (const auth of [{ role: "TEACHER", userId: ACTOR }, { role: "OFFICE", userId: ACTOR }, guardian(mother), null]) {
      expect((await run(publish(), auth)).errors).toBeDefined();
      expect((await run(unpublish(), auth)).errors).toBeDefined();
    }
    for (const auth of [{ role: "TEACHER", userId: ACTOR }, guardian(mother), null]) {
      expect((await run(hold(), auth)).errors).toBeDefined();
    }
    expect((await Exam.findById(examId).lean())!.scriptsPublishedAt).toBeUndefined();
    expect((await ExamScript.findOne().lean())!.hold).toBeUndefined();
  });

  it("the Principal publishes and the Office (scan desk) holds", async () => {
    expect((await run(publish(), PRINCIPAL)).errors).toBeUndefined();
    expect((await run(hold(), { role: "OFFICE", userId: ACTOR })).errors).toBeUndefined();
    expect((await run(unpublish(), PRINCIPAL)).errors).toBeUndefined();
  });
});
