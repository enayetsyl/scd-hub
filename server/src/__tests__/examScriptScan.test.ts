/**
 * EF-3 (D-#1692) — exam script scan before archive, real services on in-memory Mongo.
 *
 *   queue     per paper: roster / scanned / missing / pending counts
 *   attach    pages bind to one rostered student, a page is never shared, only exam_script files
 *   missing   khata nei resolves a student without pages; refused while pages exist
 *   archive   source EXAM is refused until every rostered student is scanned or missing, then files once
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { Exam } from "../modules/exams/models/Exam";
import { ExamPaper } from "../modules/exams/models/ExamPaper";
import { ExamScript } from "../modules/exams/models/ExamScript";
import { Class } from "../modules/foundation/models/Class";
import { Student } from "../modules/foundation/models/Student";
import { StoredFile } from "../modules/platform/models/StoredFile";
import { Audit } from "../modules/platform/models/Audit";
import { ScriptBundle } from "../modules/archive/models/ScriptBundle";
import { StorageBox } from "../modules/archive/models/StorageBox";
import { createBox, fileBundle } from "../modules/archive/services/ArchiveService";
import {
  attachExamScriptPages,
  examScriptSheet,
  removeExamScriptPage,
  scanQueue,
  setExamScriptMissing,
} from "../modules/exams/services/ExamScriptService";

jest.setTimeout(120_000);

let mongo: MongoMemoryServer;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  // ScriptBundle's partial unique index ($ne) is not supported by the in-memory server; the friendly
  // duplicate guard in fileBundle is what this suite exercises.
  await Promise.all(
    Object.values(mongoose.models)
      .filter((model) => model.modelName !== "ScriptBundle")
      .map((model) => model.init()),
  );
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await Promise.all(
    [Exam, ExamPaper, ExamScript, Class, Student, StoredFile, Audit, ScriptBundle, StorageBox].map((m) =>
      (m as unknown as mongoose.Model<unknown>).deleteMany({}),
    ),
  );
});

const actor = new Types.ObjectId().toString();

async function page(name = "scan.jpg"): Promise<string> {
  const f = await StoredFile.collection.insertOne({
    kind: "exam_script",
    mime: "image/jpeg",
    sizeBytes: 10,
    originalName: name,
    driveFileId: "drv",
    uploadedBy: new Types.ObjectId(),
    createdAt: new Date(),
  });
  return f.insertedId.toString();
}

async function setup() {
  const yearId = new Types.ObjectId();
  const exam = await Exam.collection.insertOne({
    academicYearId: yearId,
    term: "ANNUAL",
    name: "Annual 2099",
    startDateKey: "2099-12-01",
    createdBy: new Types.ObjectId(),
  });
  const c2 = await Class.collection.insertOne({ level: 2, nameBn: "২য় শ্রেণি", academicYearId: yearId, active: true });
  const mk = async (name: string, roll: string, active = true) =>
    (await Student.collection.insertOne({ name, schoolId: `S${roll}`, rollNumber: roll, classId: c2.insertedId, gender: "female", active })).insertedId.toString();
  const a = await mk("Amina", "1");
  const b = await mk("Barira", "2");
  await mk("Left School", "3", false);
  const paper = await ExamPaper.collection.insertOne({
    examId: exam.insertedId,
    classId: c2.insertedId,
    subject: "BAN",
    components: [{ component: "FINAL", maxMarks: 100 }],
    paperFullMarks: 100,
    examDateKey: "2099-12-01",
  });
  return { examId: exam.insertedId.toString(), paperId: paper.insertedId.toString(), a, b };
}

async function box(): Promise<string> {
  const b = await createBox({ locationNote: "Shelf 1", actorId: actor });
  return b.id;
}

describe("exam script scan (EF-3)", () => {
  it("queue counts the active roster only, scanned, missing and pending", async () => {
    const s = await setup();
    let rows = await scanQueue(s.examId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rosterCount: 2, scannedCount: 0, missingCount: 0, pendingCount: 2, complete: false, classLabelBn: expect.any(String) });
    await attachExamScriptPages(s.paperId, s.a, [await page(), await page()], actor);
    await setExamScriptMissing(s.paperId, s.b, true, "absent", actor);
    rows = await scanQueue(s.examId);
    expect(rows[0]).toMatchObject({ scannedCount: 1, missingCount: 1, pendingCount: 0, pageCount: 2, complete: true });
  });

  it("the roster shows the student ID and sorts it numerically (mixed 0059 / 103)", async () => {
    const s = await setup();
    const cls = (await ExamPaper.findById(s.paperId))!.classId;
    for (const id of ["103", "0059"]) {
      await Student.collection.insertOne({ name: `Kid ${id}`, schoolId: id, classId: cls, gender: "male", active: true });
    }
    const sheet = await examScriptSheet(s.paperId);
    const ids = sheet.students.map((x) => x.schoolId);
    expect(ids.indexOf("0059")).toBeLessThan(ids.indexOf("103"));
    expect(ids.every((x) => typeof x === "string" && x.length > 0)).toBe(true);
  });

  it("a page binds to one student only, and only an exam_script file", async () => {
    const s = await setup();
    const p = await page();
    await attachExamScriptPages(s.paperId, s.a, [p], actor);
    await expect(attachExamScriptPages(s.paperId, s.b, [p], actor)).rejects.toThrow("অন্য শিক্ষার্থীর");
    const other = await StoredFile.collection.insertOne({
      kind: "classtest_script",
      mime: "image/jpeg",
      sizeBytes: 1,
      originalName: "x.jpg",
      driveFileId: "d",
      uploadedBy: new Types.ObjectId(),
    });
    await expect(attachExamScriptPages(s.paperId, s.b, [other.insertedId.toString()], actor)).rejects.toThrow("স্ক্যান ফাইল");
    // a student outside the class roster is refused
    await expect(attachExamScriptPages(s.paperId, new Types.ObjectId().toString(), [await page()], actor)).rejects.toThrow("শ্রেণিতে নেই");
    const sheet = await removeExamScriptPage(s.paperId, s.a, p, actor);
    expect(sheet.students.find((x) => x.studentId === s.a)!.pages).toHaveLength(0);
    expect(await Audit.countDocuments({ eventKind: "EXAM_SCRIPT_TAGGED" })).toBe(2);
  });

  it("missing resolves a student, is refused while pages exist, and adding pages clears it", async () => {
    const s = await setup();
    await attachExamScriptPages(s.paperId, s.a, [await page()], actor);
    await expect(setExamScriptMissing(s.paperId, s.a, true, null, actor)).rejects.toThrow("পৃষ্ঠা আছে");
    await setExamScriptMissing(s.paperId, s.b, true, "lost", actor);
    let sheet = await examScriptSheet(s.paperId);
    expect(sheet.students.find((x) => x.studentId === s.b)).toMatchObject({ missing: true, missingNote: "lost" });
    await attachExamScriptPages(s.paperId, s.b, [await page()], actor);
    sheet = await examScriptSheet(s.paperId);
    expect(sheet.students.find((x) => x.studentId === s.b)!.missing).toBe(false);
  });

  it("archive refuses an EXAM paper until every script is scanned or missing, then files once", async () => {
    const s = await setup();
    const boxId = await box();
    const file = (): Promise<unknown> =>
      fileBundle({ sourceKind: "EXAM", sourceRefId: s.paperId, scriptCount: 2, boxId, actorId: actor, actorCanManage: true });
    await expect(file()).rejects.toThrow("সব খাতা স্ক্যান হয়নি");
    await attachExamScriptPages(s.paperId, s.a, [await page()], actor);
    await expect(file()).rejects.toThrow("সব খাতা স্ক্যান হয়নি");
    await setExamScriptMissing(s.paperId, s.b, true, "absent", actor);
    const bundle = (await file()) as { sourceKind: string; sourceLabel: string; subject: string; testNumber: number; sectionId: string };
    expect(bundle).toMatchObject({ sourceKind: "EXAM", subject: "BAN", testNumber: 0, sectionId: "" });
    expect(bundle.sourceLabel).toContain("Annual 2099");
    await expect(file()).rejects.toThrow("আগেই সংরক্ষিত");
    // once filed, the scan can no longer change and the queue shows it archived
    await expect(setExamScriptMissing(s.paperId, s.b, false, null, actor)).rejects.toThrow("আর্কাইভ");
    expect((await scanQueue(s.examId))[0]!.archived).toBe(true);
  });
});
