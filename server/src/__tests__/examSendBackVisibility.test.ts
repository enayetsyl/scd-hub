/**
 * Exam results sent back for correction leave the guardian's view at once (todo 798), on an in-memory
 * MongoDB: real publish service, real guardian reads, real PDF route. Fake data only.
 */
import express from "express";
import jwt from "jsonwebtoken";
import mongoose, { Types } from "mongoose";
import request from "supertest";
import { MongoMemoryServer } from "mongodb-memory-server";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Class } from "../modules/foundation/models/Class";
import { Guardian } from "../modules/foundation/models/Guardian";
import { GuardianLink } from "../modules/foundation/models/GuardianLink";
import { User } from "../modules/foundation/models/User";
import { Student } from "../modules/foundation/models/Student";
import { Exam } from "../modules/exams/models/Exam";
import { ExamMark } from "../modules/exams/models/ExamMark";
import { ExamPaper } from "../modules/exams/models/ExamPaper";
import { ExamReportComment } from "../modules/exams/models/ExamReportComment";
import { reportCardPdfRouter } from "../modules/exams/routes/reportCardPdf";
import { approveExamResults, assertPublished, sendBackExamResults, submitExamResults, unpublishExamResults } from "../modules/exams/services/ExamPublishService";
import { enterMarks } from "../modules/exams/services/ExamMarkService";
import { reopenPaper } from "../modules/exams/services/ExamRecheckService";
import { guardianChildResults, guardianResultsAvailable } from "../modules/exams/services/GuardianResultsService";
import { buildClassReportCards, buildReportCard } from "../modules/exams/services/ReportCardService";
import { Notification } from "../modules/notifications/models/Notification";
import { Audit } from "../modules/platform/models/Audit";

jest.setTimeout(120_000);

const ACTOR = new Types.ObjectId().toString();
const guardianId = new Types.ObjectId();
const studentId = new Types.ObjectId();
const classId = new Types.ObjectId();
const yearId = new Types.ObjectId();
const SID = studentId.toString();
const GUARDIAN = { auth: { role: "GUARDIAN", userId: guardianId.toString() } } as never;

const app = express().use("/pdf/report-card", reportCardPdfRouter);
const tokenOf = (role: string, userId: string) => jwt.sign({ role, userId }, process.env.JWT_SECRET ?? "dev-secret");
const pdf = (path: string, role: string, userId: string) =>
  request(app).get(`/pdf/report-card/${path}`).set("Authorization", `Bearer ${tokenOf(role, userId)}`);

let mongo: MongoMemoryServer;
let examId: string;
let paperId: Types.ObjectId;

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
  await AcademicYear.collection.insertOne({ _id: yearId, label: "2026", current: true, startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31") });
  await Class.collection.insertOne({ _id: classId, level: 4, nameBn: "চতুর্থ", academicYearId: yearId });
  await Student.collection.insertOne({ _id: studentId, schoolId: "T-001", name: "Test Child", classId, active: true });
  await Guardian.collection.insertOne({ _id: guardianId, name: "Test Guardian", active: true });
  await GuardianLink.collection.insertOne({ guardianId, studentId, relation: "FATHER", active: true });
  const exam = await Exam.create({ academicYearId: yearId, term: "ANNUAL", name: "Test Annual", status: "MARKING", createdBy: ACTOR });
  examId = exam._id.toString();
  const paper = await ExamPaper.create({
    examId, classId, subject: "BAN", components: [{ component: "FINAL", maxMarks: 100 }], paperFullMarks: 100, tabulatedAt: new Date(), tabulatedBy: ACTOR,
  });
  paperId = paper._id;
  await ExamMark.create({ examId, paperId, studentId, component: "FINAL", status: "PRESENT", rawMark: 80, enteredBy: ACTOR });
  await ExamReportComment.collection.insertOne({ examId: exam._id, studentId, comment: "Test comment" });
  await submitExamResults(examId, ACTOR);
  await approveExamResults(examId, ACTOR);
});

/** The totals the guardian's result screen shows, one per listed exam. */
const guardianTotals = async () => (await guardianChildResults(GUARDIAN, SID)).map((c) => c.totals.totalObtained);
const guardianNotices = () => Notification.countDocuments({ recipientGuardianId: guardianId });

test("while published the guardian sees the card, the home switch and the PDF", async () => {
  expect(await guardianTotals()).toEqual([80]);
  expect(await guardianResultsAvailable(GUARDIAN, SID)).toBe(true);
  expect((await pdf(`${examId}/${SID}`, "GUARDIAN", guardianId.toString())).status).toBe(200);
});

test("sent back: every guardian read is closed at once, and no new message goes out", async () => {
  const before = await guardianNotices();
  expect(before).toBe(1);
  await sendBackExamResults(examId, "one total is wrong", ACTOR);

  expect(await guardianTotals()).toEqual([]);
  expect(await guardianResultsAvailable(GUARDIAN, SID)).toBe(false);
  await expect(assertPublished(examId)).rejects.toThrow(/এখনও প্রকাশিত হয়নি/);
  expect((await pdf(`${examId}/${SID}`, "GUARDIAN", guardianId.toString())).status).toBe(403);
  expect((await pdf(`${examId}?classId=${classId}`, "GUARDIAN", guardianId.toString())).status).toBe(403);
  expect(await guardianNotices()).toBe(before);
});

test("sent back: staff still read the cards and the PDF, and no mark or comment is lost", async () => {
  const marks = await ExamMark.find({ examId }).lean();
  await sendBackExamResults(examId, "one total is wrong", ACTOR);

  expect(await ExamMark.find({ examId }).lean()).toEqual(marks);
  const card = await buildReportCard(examId, SID);
  expect(card).toMatchObject({ publishedAt: null, comment: "Test comment", totals: { totalObtained: 80 } });
  expect(await buildClassReportCards(examId, classId.toString())).toHaveLength(1);
  expect((await pdf(`${examId}/${SID}`, "PRINCIPAL", ACTOR)).status).toBe(200);
});

test("sent back: the audit row says the results were visible and which version was pulled", async () => {
  await sendBackExamResults(examId, " one total is wrong ", ACTOR);
  const rows = await Audit.find({ eventKind: "EXAM_RESULTS_SENT_BACK" }).lean();
  expect(rows).toHaveLength(1);
  expect(rows[0]!.meta).toEqual({ reason: "one total is wrong", wasPublished: true, publishedVersion: 1 });
});

test("sent back before it was ever published: audited as not visible", async () => {
  await Exam.updateOne({ _id: examId }, { $unset: { publishedAt: 1 }, $set: { publishedVersion: 0, status: "TABULATED" } });
  await sendBackExamResults(examId, "check again", ACTOR);
  const row = await Audit.findOne({ eventKind: "EXAM_RESULTS_SENT_BACK" }).lean();
  expect(row!.meta).toEqual({ reason: "check again", wasPublished: false, publishedVersion: 0 });
});

test("correct, submit, publish again: the guardian sees the corrected card once, version 2, and one corrected notice", async () => {
  await sendBackExamResults(examId, "one total is wrong", ACTOR);
  // It cannot skip the queue: publishing needs a fresh submit.
  await expect(approveExamResults(examId, ACTOR)).rejects.toThrow(/জমা পড়েনি/);

  await reopenPaper(paperId.toString(), "one total is wrong", ACTOR);
  await enterMarks(paperId.toString(), [{ studentId: SID, component: "FINAL", status: "PRESENT", rawMark: 85 }], ACTOR);
  expect(await guardianTotals()).toEqual([]); // the half-corrected mark stays hidden
  await ExamPaper.updateOne({ _id: paperId }, { $set: { tabulatedAt: new Date(), tabulatedBy: ACTOR } });

  await submitExamResults(examId, ACTOR);
  expect(await guardianTotals()).toEqual([]); // submitted is not published
  const exam = await approveExamResults(examId, ACTOR);

  expect(exam.publishedVersion).toBe(2);
  expect(await guardianTotals()).toEqual([85]);
  expect(await guardianResultsAvailable(GUARDIAN, SID)).toBe(true);
  expect(await guardianNotices()).toBe(2); // the first notice and the corrected one (examRepublish.test.ts)
});

// ---- Approver notices: one per submission ----

const approverId = new Types.ObjectId();
const addApprover = () => User.collection.insertOne({ _id: approverId, name: "Test Head", role: "PRINCIPAL", active: true } as never);
const approverNotices = () => Notification.countDocuments({ recipientUserId: approverId, kind: "EXAM_RESULT_SUBMITTED" });

test("corrected results submitted again: every submission tells the approver, once", async () => {
  await addApprover();
  await sendBackExamResults(examId, "one total is wrong", ACTOR);
  await submitExamResults(examId, ACTOR);
  expect(await approverNotices()).toBe(1);
  await expect(submitExamResults(examId, ACTOR)).rejects.toThrow(/অনুমোদনের অপেক্ষায়/); // a second press
  expect(await approverNotices()).toBe(1);

  await sendBackExamResults(examId, "still wrong", ACTOR);
  await submitExamResults(examId, ACTOR);
  expect(await approverNotices()).toBe(2);
});

// ---- Overlapping actions: the rival finishes between this action's read and its write ----

const CHANGED = /অন্য কেউ/;
const stateOf = async () => {
  const e = (await Exam.findById(examId).lean())!;
  return { status: e.status, submitted: !!e.submittedAt, published: !!e.publishedAt, version: e.publishedVersion };
};
const auditCount = (eventKind: string) => Audit.countDocuments({ eventKind });
/** Run `action`, with `rival` completing right after the action has read the exam. */
async function overlapped(action: () => Promise<unknown>, rival: () => Promise<unknown>): Promise<unknown> {
  const real = Exam.findById.bind(Exam);
  const spy = jest.spyOn(Exam, "findById").mockImplementationOnce(((id: string) =>
    (async () => {
      const seen = await real(id);
      await rival();
      return seen;
    })()) as never);
  try {
    return await action();
  } finally {
    spy.mockRestore();
  }
}
const sendBack = () => sendBackExamResults(examId, "one total is wrong", ACTOR);
const submit = () => submitExamResults(examId, ACTOR);
const approve = () => approveExamResults(examId, ACTOR);
const unpublish = () => unpublishExamResults(examId, ACTOR);
/** From the published start to "submitted, waiting for approval". */
const toPending = async () => {
  await sendBack();
  await submit();
};

test("send-back lands during an approve: the approve is refused and the results stay hidden", async () => {
  await toPending();
  await expect(overlapped(approve, sendBack)).rejects.toThrow(CHANGED);
  expect(await stateOf()).toEqual({ status: "MARKING", submitted: false, published: false, version: 1 });
  expect(await guardianTotals()).toEqual([]);
  expect(await auditCount("EXAM_RESULTS_PUBLISHED")).toBe(1); // only the first publish
  await submit(); // not stuck
});

test("approve lands during a send-back: the send-back is refused, and can be done again", async () => {
  await toPending();
  await expect(overlapped(sendBack, approve)).rejects.toThrow(CHANGED);
  expect(await stateOf()).toEqual({ status: "PUBLISHED", submitted: true, published: true, version: 2 });
  expect(await auditCount("EXAM_RESULTS_SENT_BACK")).toBe(1); // only the one in toPending
  await sendBack(); // not stuck
  expect(await guardianTotals()).toEqual([]);
});

test("sent back AND submitted again during an approve: the old approve does not publish the new submission", async () => {
  await toPending();
  await expect(
    overlapped(approve, async () => {
      await new Promise((r) => setTimeout(r, 5)); // a later submit time
      await toPending();
    }),
  ).rejects.toThrow(CHANGED);
  expect(await stateOf()).toEqual({ status: "TABULATED", submitted: true, published: false, version: 1 });
});

test("two approves at once: published once, one version", async () => {
  await toPending();
  await expect(overlapped(approve, approve)).rejects.toThrow(CHANGED);
  expect(await stateOf()).toMatchObject({ published: true, version: 2 });
  await expect(approve()).rejects.toThrow(/আগেই প্রকাশিত/);
});

test("two submits at once: one submission, one notice", async () => {
  await addApprover();
  await sendBack();
  await expect(overlapped(submit, submit)).rejects.toThrow(CHANGED);
  expect(await approverNotices()).toBe(1);
  expect(await auditCount("EXAM_RESULTS_SUBMITTED")).toBe(2); // the first one and this one
});

test("unpublish and send-back overlap, both orders: the later write is refused, the results stay hidden", async () => {
  await expect(overlapped(unpublish, sendBack)).rejects.toThrow(CHANGED);
  expect(await stateOf()).toEqual({ status: "MARKING", submitted: false, published: false, version: 1 });

  await submit();
  await approve();
  await expect(overlapped(sendBack, unpublish)).rejects.toThrow(CHANGED);
  expect(await stateOf()).toEqual({ status: "APPROVED", submitted: true, published: false, version: 2 });
});
