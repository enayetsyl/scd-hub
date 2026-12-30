/**
 * Exam results published again, and what is refused while they are published (owner 30 Dec 2026), on an
 * in-memory MongoDB with the real services and the real GraphQL gates. Fake data only.
 *   Q1 C — one "corrected results" message per re-publish; Q2 A — who may press the buttons;
 *   Q3 A — re-opening a paper or setting the stage back is refused while families see the results.
 */
import mongoose, { Types } from "mongoose";
import { graphql, type ExecutionResult } from "graphql";
import { MongoMemoryServer } from "mongodb-memory-server";
import { Guardian } from "../modules/foundation/models/Guardian";
import { GuardianLink } from "../modules/foundation/models/GuardianLink";
import { Student } from "../modules/foundation/models/Student";
import { Exam } from "../modules/exams/models/Exam";
import { ExamMark } from "../modules/exams/models/ExamMark";
import { ExamPaper } from "../modules/exams/models/ExamPaper";
import {
  approveExamResults, notifyGuardiansOfCorrection, sendBackExamResults, submitExamResults, unpublishExamResults,
} from "../modules/exams/services/ExamPublishService";
import { reopenPaper } from "../modules/exams/services/ExamRecheckService";
import { setExamStatus } from "../modules/exams/services/ExamService";
import { Notification } from "../modules/notifications/models/Notification";
import { registerChannel } from "../modules/notifications/services/NotificationService";
import { Audit } from "../modules/platform/models/Audit";
import { editMessageTemplate } from "../modules/templates/services/MessageTemplateService";
import { builder } from "../schema";
import "../modules/exams/resolvers/exam";
import "../modules/exams/resolvers/examPublish";
import "../modules/exams/resolvers/examRecheck";

jest.setTimeout(120_000);

const ACTOR = new Types.ObjectId().toString();
const classId = new Types.ObjectId();
const [kid1, kid2, lateKid, otherKid] = [0, 1, 2, 3].map(() => new Types.ObjectId());
const [mum, dad, closed, lateMum, otherMum] = [0, 1, 2, 3, 4].map(() => new Types.ObjectId());

const pushed: string[] = [];
registerChannel({ name: "test-push", deliver: async (row) => void pushed.push(row.titleBn) });

let mongo: MongoMemoryServer;
let examId: string;
let paperId: string;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([Notification.syncIndexes(), ExamMark.syncIndexes()]);
  pushed.length = 0;
  await Student.collection.insertMany([
    { _id: kid1, schoolId: "T-1", name: "Kid One", nameBn: "কিড ওয়ান", classId, active: true },
    { _id: kid2, schoolId: "T-2", name: "Kid Two", classId, active: true },
    { _id: lateKid, schoolId: "T-3", name: "Joined Later", classId, active: true }, // in the class, no mark in this exam
    { _id: otherKid, schoolId: "T-4", name: "Other Class", classId: new Types.ObjectId(), active: true },
  ]);
  await Guardian.collection.insertMany([mum, dad, lateMum, otherMum].map((_id) => ({ _id, name: "G", active: true, identifier: String(_id) })));
  await Guardian.collection.insertOne({ _id: closed, name: "G", active: false, identifier: String(closed) });
  await GuardianLink.collection.insertMany([
    { guardianId: mum, studentId: kid1, active: true },
    { guardianId: mum, studentId: kid2, active: true },
    { guardianId: dad, studentId: kid1, active: true },
    { guardianId: dad, studentId: kid2, active: false },
    { guardianId: closed, studentId: kid1, active: true },
    { guardianId: lateMum, studentId: lateKid, active: true },
    { guardianId: otherMum, studentId: otherKid, active: true },
  ]);
  const exam = await Exam.create({ academicYearId: new Types.ObjectId(), term: "ANNUAL", name: "Test Annual", status: "MARKING", createdBy: ACTOR });
  examId = exam.id;
  const paper = await ExamPaper.create({
    examId, classId, subject: "BAN", components: [{ component: "FINAL", maxMarks: 100 }], paperFullMarks: 100, tabulatedAt: new Date("2026-12-20T05:00:00Z"), tabulatedBy: ACTOR,
  });
  paperId = paper.id;
  for (const studentId of [kid1, kid2]) await ExamMark.create({ examId, paperId, studentId, component: "FINAL", status: "PRESENT", rawMark: 80, enteredBy: ACTOR });
  await submitExamResults(examId, ACTOR);
});

const approve = () => approveExamResults(examId, ACTOR);
const submit = () => submitExamResults(examId, ACTOR);
const sendBack = () => sendBackExamResults(examId, "one total is wrong", ACTOR);
const unpublish = () => unpublishExamResults(examId, ACTOR);
const reopen = () => reopenPaper(paperId, "one total is wrong", ACTOR);
const toMarking = () => setExamStatus(examId, "MARKING", ACTOR);
const FIRST = "ফলাফল প্রকাশিত হয়েছে";
const CORRECTED = "সংশোধিত ফলাফল প্রকাশিত হয়েছে";
const notices = async (titleBn: string) =>
  (await Notification.find({ titleBn }).lean()).map((n) => `${n.recipientGuardianId}/${n.refs?.studentId}`).sort();
const FAMILIES = [`${mum}/${kid1}`, `${mum}/${kid2}`, `${dad}/${kid1}`].sort();
const exam = async () => (await Exam.findById(examId).lean())!;
const isLocked = async () => !!(await ExamPaper.findById(paperId).lean())!.tabulatedAt;

/** Run `action`, with `rival` completing right after the action's next `model.method` call has read. */
async function between(model: any, method: string, action: () => Promise<unknown>, rival: () => Promise<unknown>): Promise<unknown> {
  const real = model[method].bind(model);
  const spy = jest.spyOn(model, method).mockImplementationOnce((...a: unknown[]) =>
    (async () => {
      const seen = await real(...a);
      await rival();
      return seen;
    })());
  try {
    return await action();
  } finally {
    spy.mockRestore();
  }
}

describe("Q1: the corrected-results message", () => {
  test("a first publish sends the first message only", async () => {
    await approve();
    expect(await notices(FIRST)).toEqual([...FAMILIES, `${lateMum}/${lateKid}`].sort());
    expect(await notices(CORRECTED)).toEqual([]);
  });

  test("sent back before any publish, then published: still a first publish", async () => {
    await sendBack();
    await submit();
    await approve();
    expect(await notices(CORRECTED)).toEqual([]);
    expect((await notices(FIRST)).length).toBe(4);
  });

  test("sent back and published again: each family whose child has marks gets one, by the same channel", async () => {
    await approve();
    pushed.length = 0;
    await sendBack();
    await submit();
    expect(pushed).toEqual([]);
    await approve();
    expect(await notices(CORRECTED)).toEqual(FAMILIES);
    expect((await notices(FIRST)).length).toBe(4); // no second first message
    expect(pushed).toEqual([CORRECTED, CORRECTED, CORRECTED]);
    const row = await Notification.findOne({ titleBn: CORRECTED, recipientGuardianId: dad }).lean();
    expect(row).toMatchObject({
      kind: "EXAM_RESULT_PUBLISHED", // same kind, so the same settings and the same screen on tap
      bodyBn: "Test Annual — কিড ওয়ান-এর সংশোধিত ফলাফল প্রকাশিত হয়েছে। নতুন ফলাফল দেখুন।",
      refs: { examId, studentId: kid1.toString() },
    });
  });

  test("unpublished and published again: one; every later re-publish sends its own one", async () => {
    await approve();
    for (const n of [1, 2]) {
      await unpublish();
      await approve();
      expect((await notices(CORRECTED)).length).toBe(3 * n);
    }
  });

  test("old notifications already deleted: the re-publish still sends one corrected message and no first one", async () => {
    await approve();
    await unpublish();
    await Notification.deleteMany({});
    await approve();
    expect(await notices(CORRECTED)).toEqual(FAMILIES);
    expect(await notices(FIRST)).toEqual([]);
  });

  test("double tap: ten approves at once publish once and send one message per family", async () => {
    await approve();
    await unpublish();
    const r = await Promise.allSettled(Array.from({ length: 10 }, approve));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await notices(CORRECTED)).toEqual(FAMILIES);
    await expect(approve()).rejects.toThrow(/আগেই প্রকাশিত/); // a retry
    expect(await notices(CORRECTED)).toEqual(FAMILIES);
  });

  test("the sending step run twice for the same re-publish sends nothing more", async () => {
    await approve();
    await unpublish();
    const again = await approve();
    expect(await notifyGuardiansOfCorrection(again)).toBe(0);
    expect(await notices(CORRECTED)).toEqual(FAMILIES);
  });

  test("the text comes from the editable message template", async () => {
    await editMessageTemplate({ key: "exam.resultCorrected.body", bnBody: "{studentName}: নতুন লেখা", langMode: "BN", actorId: ACTOR });
    await approve();
    await unpublish();
    await approve();
    const row = await Notification.findOne({ titleBn: CORRECTED, recipientGuardianId: dad }).lean();
    expect(row!.bodyBn).toBe("কিড ওয়ান: নতুন লেখা");
  });
});

describe("Q3: refused while the results are published", () => {
  const BACK_FIRST = /আগে ফলাফল সংশোধনের জন্য ফেরত পাঠান/;

  test("re-opening a paper: refused, nothing written; allowed after the send-back", async () => {
    await approve();
    await expect(reopen()).rejects.toThrow(BACK_FIRST);
    expect(await isLocked()).toBe(true);
    expect(await Audit.countDocuments({ eventKind: "EXAM_PAPER_TABULATION_REOPENED" })).toBe(0);
    await sendBack();
    await reopen();
    expect(await isLocked()).toBe(false);
  });

  test("setting the stage back: refused for every earlier stage; archiving is allowed, and coming back from it is not", async () => {
    await approve();
    for (const s of ["PLANNED", "IN_PROGRESS", "MARKING"] as const) await expect(setExamStatus(examId, s, ACTOR)).rejects.toThrow(BACK_FIRST);
    expect((await exam()).status).toBe("PUBLISHED");
    expect(await Audit.countDocuments({ eventKind: "EXAM_STATUS_CHANGED" })).toBe(0);
    await setExamStatus(examId, "ARCHIVED", ACTOR);
    await expect(toMarking()).rejects.toThrow(BACK_FIRST);
    await sendBack();
    await toMarking();
    expect((await exam()).status).toBe("MARKING");
  });

  test("race: the publish lands after the stage change has read the exam", async () => {
    await expect(between(Exam, "findById", toMarking, approve)).rejects.toThrow(BACK_FIRST);
    expect((await exam()).status).toBe("PUBLISHED");
  });

  test("race: the publish lands after the re-open has read the exam: the paper stays locked, stamps unchanged", async () => {
    const before = await ExamPaper.findById(paperId).lean();
    // The paper is unlocked only after this read, so the publish finds every paper locked and goes through.
    await expect(between(Exam, "findById", reopen, approve)).rejects.toThrow(BACK_FIRST);
    const after = await ExamPaper.findById(paperId).lean();
    expect(after).toMatchObject({ tabulatedAt: before!.tabulatedAt, tabulatedBy: before!.tabulatedBy });
    expect((await exam()).publishedAt).toBeTruthy();
    expect(await Audit.countDocuments({ eventKind: "EXAM_PAPER_TABULATION_REOPENED" })).toBe(0);
  });

  test("race: the re-open lands after the publish has checked the papers: the publish is refused, nobody is told", async () => {
    await expect(between(ExamPaper, "find", approve, reopen)).rejects.toThrow(/অন্য কেউ/);
    expect((await exam()).publishedAt).toBeUndefined();
    expect(await isLocked()).toBe(false);
    expect(await Notification.countDocuments({ recipientGuardianId: { $ne: null } })).toBe(0);
  });

  test("race: the re-open lands while the results are being submitted: the submit is refused", async () => {
    await sendBack();
    await expect(between(ExamPaper, "find", submit, reopen)).rejects.toThrow(/অন্য কেউ/);
    expect((await exam()).submittedAt).toBeUndefined();
  });

  test("a paper re-opened after the submission must be locked again before publishing", async () => {
    await reopen();
    await expect(approve()).rejects.toThrow(/সংকলিত হয়নি/);
    await ExamPaper.updateOne({ _id: paperId }, { $set: { tabulatedAt: new Date(), tabulatedBy: ACTOR } });
    await approve();
    expect((await exam()).publishedVersion).toBe(1);
  });

  test("really at the same time, many rounds: never published with an open paper", async () => {
    for (let i = 0; i < 25; i++) {
      await Exam.updateOne({ _id: examId }, { $set: { submittedAt: new Date() }, $unset: { publishedAt: 1 } });
      await ExamPaper.updateOne({ _id: paperId }, { $set: { tabulatedAt: new Date(), tabulatedBy: ACTOR } });
      const [a, r] = await Promise.allSettled([approve(), reopen()]);
      const published = !!(await exam()).publishedAt;
      expect(published && !(await isLocked())).toBe(false);
      expect(published).toBe(a.status === "fulfilled");
      expect(await isLocked()).toBe(r.status === "rejected");
    }
  });
});

describe("Q2: who may do it (the server's gates, unchanged)", () => {
  const schema = builder.toSchema();
  const as = (role: string, grantedPermissions: string[] = []) => ({
    req: { headers: {} }, res: {}, auth: { userId: ACTOR, role, additionalTemplates: [], grantedPermissions, revokedPermissions: [] },
  });
  const run = (source: string, contextValue: unknown) => graphql({ schema, source, contextValue }) as Promise<ExecutionResult>;
  const SEND_BACK = () => `mutation { sendBackExamResults(examId: "${examId}", reason: "wrong") { publishedAt } }`;
  const UNPUBLISH = () => `mutation { unpublishExamResults(examId: "${examId}") { publishedAt } }`;
  const REOPEN = () => `mutation { reopenExamPaper(paperId: "${paperId}", reason: "wrong") { tabulatedAt } }`;

  test("a teacher, the Office and a guardian cannot send back or unpublish; the Principal can", async () => {
    await approve();
    for (const role of ["TEACHER", "OFFICE", "GUARDIAN"]) {
      for (const q of [SEND_BACK(), UNPUBLISH()]) expect((await run(q, as(role))).errors).toHaveLength(1);
    }
    expect((await exam()).publishedAt).toBeTruthy();
    expect(await run(UNPUBLISH(), as("PRINCIPAL"))).toEqual({ data: { unpublishExamResults: { publishedAt: null } } });
    expect(await run(SEND_BACK(), as("PRINCIPAL"))).toEqual({ data: { sendBackExamResults: { publishedAt: null } } });
  });

  test("re-open: not a teacher; the Office yes, but not while published, and it reads the plain refusal", async () => {
    expect((await run(REOPEN(), as("TEACHER"))).errors).toHaveLength(1);
    await approve();
    expect((await run(REOPEN(), as("OFFICE"))).errors![0]!.message).toMatch(/আগে ফলাফল সংশোধনের জন্য ফেরত পাঠান/);
    await sendBack();
    expect(await run(REOPEN(), as("OFFICE"))).toEqual({ data: { reopenExamPaper: { tabulatedAt: null } } });
  });
});
