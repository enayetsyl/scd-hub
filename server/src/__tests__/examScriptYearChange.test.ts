/**
 * Scanned papers after the year change (D-#1749 on top of the roster rules of D-#1747), on an in-memory MongoDB:
 * real roster code (services/examClass.ts), real scan and publish services, real `GET /files/:id` (Drive stubbed).
 * Fake data only. Annual 2026 is published, then the children move to their 2027 classes and one leaves.
 */
import express from "express";
import jwt from "jsonwebtoken";
import mongoose, { Types } from "mongoose";
import request from "supertest";
import { MongoMemoryServer } from "mongodb-memory-server";

jest.mock("../modules/platform/services/DriveStore", () => {
  const actual = jest.requireActual("../modules/platform/services/DriveStore");
  return { ...actual, downloadFromDrive: async () => Buffer.from("jpeg-bytes"), uploadToDrive: async () => "d", deleteFromDrive: async () => undefined };
});

import { filesRouter } from "../routes/files";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Enrolment } from "../modules/foundation/models/Enrolment";
import { Guardian } from "../modules/foundation/models/Guardian";
import { GuardianLink } from "../modules/foundation/models/GuardianLink";
import { Student } from "../modules/foundation/models/Student";
import { Exam } from "../modules/exams/models/Exam";
import { ExamMark } from "../modules/exams/models/ExamMark";
import { ExamPaper } from "../modules/exams/models/ExamPaper";
import { ExamScript } from "../modules/exams/models/ExamScript";
import { enterMarks } from "../modules/exams/services/ExamMarkService";
import { approveExamResults, submitExamResults } from "../modules/exams/services/ExamPublishService";
import { tabulatePaper } from "../modules/exams/services/ExamRecheckService";
import {
  attachExamScriptPages,
  examScriptSheet,
  removeExamScriptPage,
  scanQueue,
} from "../modules/exams/services/ExamScriptService";
import {
  examScriptPublishState,
  guardianExamScripts,
  publishExamScripts,
  setExamScriptHold,
} from "../modules/exams/services/ExamScriptPublishService";
import { myChildren } from "../modules/guardian/services/GuardianPortalService";
import { Notification } from "../modules/notifications/models/Notification";
import { StoredFile } from "../modules/platform/models/StoredFile";
import { seedClasses, seedSections, seedYears, type ClassFixture, type SectionFixture, type YearFixture } from "./fixtures/yearChange";

jest.setTimeout(180_000);

const SECRET = process.env.JWT_SECRET ?? "dev-secret";
const app = express().use("/files", filesRouter);
const ACTOR = new Types.ObjectId().toString();

let mongo: MongoMemoryServer;
let years: YearFixture;
let cls: ClassFixture;
let sec: SectionFixture;
let up: string, repeat: string, gone: string;
let examId: string, math: string, bangla: string;
/** One guardian per child, so every answer and message belongs to one family. */
let mum: Record<string, Types.ObjectId>;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const kid = async (n: number, name: string, classId: Types.ObjectId, sectionId: Types.ObjectId, academicYearId: Types.ObjectId, startKey: string) => {
  const s = await Student.create({ schoolId: `T-${n}`, name, classId, sectionId, active: true });
  await Enrolment.create({ studentId: s._id, academicYearId, classId, classLevel: 3, sectionId, status: "ACTIVE", startKey });
  return s.id as string;
};

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([Notification.syncIndexes(), ExamMark.syncIndexes(), ExamScript.syncIndexes()]);
  years = await seedYears();
  cls = await seedClasses(years);
  sec = await seedSections(cls);
  up = await kid(1, "Moves Up", cls.c3Y2026, sec.s3Y2026, years.y2026, "2026-01-01");
  repeat = await kid(2, "Repeats", cls.c3Y2026, sec.s3Y2026, years.y2026, "2026-01-01");
  gone = await kid(3, "Leaves", cls.c3Y2026, sec.s3Y2026, years.y2026, "2026-01-01");
  mum = {};
  for (const [i, id] of [up, repeat, gone].entries()) {
    mum[id] = new Types.ObjectId();
    await Guardian.collection.insertOne({ _id: mum[id], name: `Mum ${i}`, identifierKind: "PHONE", identifier: String(i), active: true });
    await GuardianLink.collection.insertOne({ guardianId: mum[id], studentId: new Types.ObjectId(id), relation: "MOTHER", active: true });
  }
  examId = (await Exam.create({ academicYearId: years.y2026, term: "ANNUAL", name: "Test Annual", startDateKey: "2026-12-01", endDateKey: "2026-12-10", status: "MARKING", createdBy: ACTOR })).id;
  const mk = async (subject: string) =>
    (await ExamPaper.create({ examId, classId: cls.c3Y2026, subject, components: [{ component: "FINAL", maxMarks: 100 }], paperFullMarks: 100 })).id as string;
  math = await mk("MATH");
  bangla = await mk("BAN");
  for (const paperId of [math, bangla]) {
    await enterMarks(paperId, [up, repeat, gone].map((studentId) => ({ studentId, component: "FINAL" as const, status: "PRESENT" as const, rawMark: 60 })), ACTOR);
    await tabulatePaper(paperId, ACTOR);
  }
});

const publishResults = async () => {
  await submitExamResults(examId, ACTOR);
  await approveExamResults(examId, ACTOR);
};

/** `up` is promoted, `repeat` repeats, `gone` leaves; 2027 becomes the current year. */
async function yearChange() {
  const move = async (id: string, classId: Types.ObjectId, sectionId: Types.ObjectId, outcome: string) => {
    await Enrolment.updateOne({ studentId: id, status: "ACTIVE" }, { $set: { status: "CLOSED", endKey: "2027-01-02", outcome } });
    await Enrolment.create({ studentId: id, academicYearId: years.y2027, classId, classLevel: 3, sectionId, status: "ACTIVE", startKey: "2027-01-03" });
    await Student.updateOne({ _id: id }, { $set: { classId, sectionId } });
  };
  await move(up, cls.c4Y2027, sec.s4Y2027, "PROMOTED");
  await move(repeat, cls.c3Y2027, sec.s3Y2027, "REPEATED");
  await Enrolment.updateOne({ studentId: gone }, { $set: { status: "CLOSED", endKey: "2027-01-02", outcome: "LEFT" } });
  await Student.updateOne({ _id: gone }, { $set: { active: false } });
  await AcademicYear.updateMany({}, { $set: { current: false } });
  await AcademicYear.updateOne({ _id: years.y2027 }, { $set: { current: true } });
}

const scan = async (paperId: string, studentId: string): Promise<string> => {
  const f = await StoredFile.create({ kind: "exam_script", mime: "image/jpeg", sizeBytes: 10, originalName: "fake-scan.jpg", driveFileId: "drv", uploadedBy: ACTOR });
  await attachExamScriptPages(paperId, studentId, [f.id], ACTOR);
  return f.id as string;
};

const guardianOf = (studentId: string) => ({ role: "GUARDIAN", userId: mum[studentId].toString() });
const list = (studentId: string) => guardianExamScripts({ auth: guardianOf(studentId) } as never, studentId, examId);
const subjects = async (studentId: string) => (await list(studentId)).map((s) => s.subject);
const status = async (fileId: string, studentId: string) =>
  (await request(app).get(`/files/${fileId}`).set("Authorization", `Bearer ${jwt.sign(guardianOf(studentId), SECRET)}`)).status;
const noticesTo = (studentId: string) =>
  Notification.find({ kind: "EXAM_SCRIPT_PUBLISHED", recipientGuardianId: mum[studentId] }).sort({ createdAt: 1 }).lean();
const listed = async (paperId: string) => (await examScriptSheet(paperId)).students.map((s) => s.studentId);

test("a: a late upload for a promoted child is hidden until the next publish, then one message with only that subject", async () => {
  await scan(math, up);
  await publishResults();
  await publishExamScripts(examId, ACTOR);
  const [first] = await noticesTo(up);
  await yearChange();

  const late = await scan(bangla, up);
  expect(await subjects(up)).toEqual(["MATH"]);
  expect(await status(late, up)).toBe(403);
  expect(await examScriptPublishState(examId)).toMatchObject({ newCount: 1, messageChildren: 1 });

  await publishExamScripts(examId, ACTOR);
  await publishExamScripts(examId, ACTOR);
  const all = await list(up);
  const label = (s: string) => all.find((x) => x.subject === s)!.subjectLabelBn;
  const messages = await noticesTo(up);
  expect(messages).toHaveLength(2);
  expect(first!.bodyBn).toContain(label("MATH"));
  expect(messages[1]!.bodyBn).toContain(label("BAN"));
  expect(messages[1]!.bodyBn).not.toContain(label("MATH"));
  expect(all.map((s) => s.subject).sort()).toEqual(["BAN", "MATH"]);
  expect(await status(late, up)).toBe(200);
});

test("b: the sheet still lists the promoted and repeating child; hold, lift and remove page work", async () => {
  const page1 = await scan(math, up);
  const page2 = await scan(math, up);
  await publishResults();
  await publishExamScripts(examId, ACTOR);
  await yearChange();

  expect(await listed(math)).toEqual([up, repeat]);
  expect((await scanQueue(examId)).map((r) => r.rosterCount)).toEqual([2, 2]);

  await setExamScriptHold(math, up, true, "blurred", ACTOR);
  expect((await examScriptSheet(math)).students[0]).toMatchObject({ studentId: up, released: false, hold: { note: "blurred" } });
  expect(await list(up)).toEqual([]);
  expect(await status(page1, up)).toBe(403);
  await setExamScriptHold(math, up, false, null, ACTOR);
  await publishExamScripts(examId, ACTOR);
  expect(await status(page1, up)).toBe(200);

  const sheet = await removeExamScriptPage(math, up, page2, ACTOR);
  expect(sheet.students[0]!.pages.map((p) => p.fileId)).toEqual([page1]);
  expect(sheet.students[0]).toMatchObject({ released: false });
  expect(await status(page1, up)).toBe(403);
});

test("c: a child new in 2027 (no 2026 marks) is not in the sheet and cannot be given a paper", async () => {
  await publishResults();
  await yearChange();
  const fresh = await kid(9, "New In 2027", cls.c3Y2027, sec.s3Y2027, years.y2027, "2027-01-03");
  // Also one wrongly put on the old year's class: the marks still say they did not sit the exam.
  const misplaced = await kid(10, "New In Old Class", cls.c3Y2026, sec.s3Y2026, years.y2027, "2027-01-03");

  expect(await listed(math)).toEqual([up, repeat]);
  for (const id of [fresh, misplaced]) await expect(scan(math, id)).rejects.toThrow("শ্রেণিতে নেই");
  expect(await ExamScript.countDocuments({ studentId: { $in: [fresh, misplaced] } })).toBe(0);
});

test("d: a child who left, with a released paper: the link still opens it, no message, no new upload", async () => {
  const page = await scan(math, gone);
  await publishResults();
  await publishExamScripts(examId, ACTOR); // one message, while still at the school
  expect(await noticesTo(gone)).toHaveLength(1);
  await yearChange();

  // The guardian-link rule asks for an active guardian and an active link, not an active child.
  expect(await subjects(gone)).toEqual(["MATH"]);
  expect(await status(page, gone)).toBe(200);
  // The app's child list leaves them out, so there is no screen that leads there.
  expect(await myChildren(mum[gone].toString())).toEqual([]);
  // No message: publishing again, after a new paper for somebody else, tells only that family.
  await scan(math, up);
  await publishExamScripts(examId, ACTOR);
  expect(await noticesTo(up)).toHaveLength(1);
  expect(await noticesTo(gone)).toHaveLength(1);

  // Staff no longer see them on the sheet, and cannot add or remove pages.
  expect(await listed(math)).toEqual([up, repeat]);
  await expect(scan(bangla, gone)).rejects.toThrow("শ্রেণিতে নেই");
  await expect(removeExamScriptPage(math, gone, page, ACTOR)).rejects.toThrow("শ্রেণিতে নেই");
  // Closing the link is what takes the paper away.
  await GuardianLink.updateOne({ studentId: gone }, { $set: { active: false } });
  expect(await status(page, gone)).toBe(403);
});
