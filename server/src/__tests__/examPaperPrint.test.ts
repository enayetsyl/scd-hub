/**
 * EF-5 (D-#1694) — a FINAL exam paper goes to the Office print queue by itself.
 *
 *   final     the reviewer's final approval creates ONE job: source EXAM_PAPER, purpose EXAM, copies =
 *             the class's active students (CLASS_ENROLLED), requester = the reviewer; idempotent
 *   reopen    cancels a still-REQUESTED job; flags a PRINTED one (stale + note); re-final makes a new job
 *   internal  the GraphQL create path cannot file an EXAM_PAPER job
 *   office    adjust copies needs a reason and is kept as history; envelope + place saved
 *   pdf       /pdf/exam-paper/:id is 200 for manage and for the Office on a FINAL paper, 403 for a teacher
 *
 * In-memory MongoDB, real services.
 */
import mongoose from "mongoose";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { AppContext } from "../context";
import { User } from "../modules/foundation/models/User";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { PrintRequest } from "../modules/printing/models/PrintRequest";
import { ExamPaperDraft } from "../modules/exam-papers/models/ExamPaperDraft";
import { ExamPaperSuggestion } from "../modules/exam-papers/models/ExamPaperSuggestion";
import { ExamPaperConfig } from "../modules/exam-papers/models/ExamPaperConfig";
import {
  approveExamPaperFinal,
  approveExamPaperItems,
  assignExamPaperReviewer,
  finalizeExamPaper,
  importExamPaperDraft,
  returnExamPaperToReviewer,
  submitExamPaperReview,
} from "../modules/exam-papers/services/ExamPaperDraftService";
import {
  adjustPrintCopies,
  createPrintRequest,
  markPrinted,
  reprintPrintRequest,
  setPrintEnvelope,
} from "../modules/printing/services/PrintRequestService";
import { examPaperPdfRouter } from "../modules/exam-papers/routes/examPaperPdf";

jest.setTimeout(120_000);

let mongo: MongoMemoryServer;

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
  await Promise.all(
    [User, Class, Section, Student, AcademicYear, PrintRequest, ExamPaperDraft, ExamPaperSuggestion, ExamPaperConfig].map((m) =>
      (m as unknown as mongoose.Model<unknown>).deleteMany({}),
    ),
  );
});

const ctxOf = (userId: string, role: string): AppContext => ({ auth: { userId, role } } as unknown as AppContext);

async function staff(role: "TEACHER" | "OFFICE" | "PRINCIPAL", name: string): Promise<AppContext> {
  const u = await User.create({ role, name, email: `${name.toLowerCase()}@t.test`, active: true, passwordHash: "x" });
  return ctxOf(String(u._id), role);
}

function draft(key: string) {
  return {
    schema: "scd.exam-paper-draft/v1",
    key,
    exam: { term: "ANNUAL", year: 2026, nameBn: "বার্ষিক পরীক্ষা ২০২৬" },
    classLevel: 3,
    subject: "BAN",
    titleBn: "বার্ষিক পরীক্ষা ২০২৬ · তৃতীয় শ্রেণি · বাংলা",
    fullMarks: 4,
    syllabusRows: [{ seq: 1, label: "সঠিক উত্তর", itemType: "mcq", component: null, count: 2, marksEach: 2, total: 4 }],
    sections: [
      {
        seq: 1, syllabusRowSeq: 1, kind: "WRITTEN", instructionBn: "সঠিক উত্তর বেছে নাও", count: 2, marksEach: 2, total: 4,
        items: [
          { key: "s1-1", text: "প্রশ্ন ১", options: ["ক", "খ", "গ", "ঘ"], answer: "ক", source: "MP2026", sourceRef: "মোহাম্মদপুর ২০২৬ · ১(ক)" },
          { key: "s1-2", text: "প্রশ্ন ২", options: ["ক", "খ", "গ", "ঘ"], answer: "খ", source: "NEW" },
        ],
      },
    ],
  };
}

async function seedClass(activeStudents: number): Promise<void> {
  const year = await AcademicYear.create({ label: "2026", startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31"), current: true });
  const cls = await Class.create({ level: 3, nameBn: "তৃতীয়", academicYearId: year._id });
  const sec = await Section.create({ classId: cls._id, code: "A", nameBn: "মূল" });
  for (let i = 0; i < activeStudents + 1; i++) {
    await Student.create({ schoolId: `S${i}`, name: `Kid ${i}`, classId: cls._id, sectionId: sec._id, active: i < activeStudents });
  }
}

async function loopTo(key: string) {
  const principal = await staff("PRINCIPAL", "Principal");
  const office = await staff("OFFICE", "Office");
  const fida = await staff("TEACHER", "Fida");
  const p = await importExamPaperDraft(principal, draft(key));
  await assignExamPaperReviewer(principal, [p.id], fida.auth!.userId);
  await submitExamPaperReview(fida, p.id, "ok");
  await approveExamPaperItems(principal, p.id, null, true);
  await returnExamPaperToReviewer(principal, p.id);
  return { principal, office, fida, id: p.id };
}

describe("EF-5 exam paper print job", () => {
  test("FINAL creates one enrolled-count job; reopen cancels it; re-final makes a new one", async () => {
    await seedClass(5); // 5 active + 1 inactive
    const { principal, fida, id } = await loopTo("annual-2026-L3-BAN");
    expect(await PrintRequest.countDocuments({})).toBe(0);

    await approveExamPaperFinal(fida, id);
    const jobs = await PrintRequest.find({});
    expect(jobs).toHaveLength(1);
    const job = jobs[0];
    expect(job.sourceType).toBe("EXAM_PAPER");
    expect(job.purpose).toBe("EXAM");
    expect(String(job.examPaperDraftId)).toBe(id);
    expect(job.copiesMode).toBe("CLASS_ENROLLED");
    expect(job.copies).toBe(5);
    expect(job.status).toBe("REQUESTED");
    expect(String(job.requestedBy)).toBe(fida.auth!.userId);

    // Reopen: the waiting job is cancelled.
    await finalizeExamPaper(principal, id, false);
    expect((await PrintRequest.findById(job._id))!.status).toBe("CANCELLED");

    // Back to FINAL: a fresh job (the cancelled one does not count).
    await submitExamPaperReview(fida, id, "again");
    await approveExamPaperItems(principal, id, null, true);
    await returnExamPaperToReviewer(principal, id);
    await approveExamPaperFinal(fida, id);
    const live = await PrintRequest.find({ status: "REQUESTED" });
    expect(live).toHaveLength(1);
    expect(String(live[0]._id)).not.toBe(String(job._id));
  });

  test("a PRINTED job is flagged, not cancelled, on reopen", async () => {
    await seedClass(3);
    const { principal, office, fida, id } = await loopTo("annual-2026-L3-BAN-b");
    await approveExamPaperFinal(fida, id);
    const job = (await PrintRequest.findOne({}))!;
    await markPrinted(String(job._id), office.auth!.userId);
    await finalizeExamPaper(principal, id, false);
    const after = (await PrintRequest.findById(job._id))!;
    expect(after.status).toBe("PRINTED");
    expect(after.examPaperStale).toBe(true);
    expect(after.notes).toMatch(/আবার খোলা/);
  });

  test("reprint needs a FINAL, non-stale paper; re-final after a reprint still makes an enrolled job", async () => {
    await seedClass(3);
    const { principal, office, fida, id } = await loopTo("annual-2026-L3-BAN-c");
    await approveExamPaperFinal(fida, id);
    const job = (await PrintRequest.findOne({}))!;
    await markPrinted(String(job._id), office.auth!.userId);
    const reprint = await reprintPrintRequest({
      sourceRequestId: String(job._id), neededByKey: "2026-11-20", actorId: office.auth!.userId, isOffice: true,
    });
    expect(reprint.copiesMode).toBe("FIXED");
    // Reopen: the original is flagged stale and the draft is no longer FINAL.
    await finalizeExamPaper(principal, id, false);
    await expect(
      reprintPrintRequest({ sourceRequestId: String(job._id), neededByKey: "2026-11-20", actorId: office.auth!.userId, isOffice: true }),
    ).rejects.toThrow(/চূড়ান্ত নয়/);
    // Back to FINAL: the FIXED reprint must not hide the need for a fresh enrolled job.
    await submitExamPaperReview(fida, id, "again");
    await approveExamPaperItems(principal, id, null, true);
    await returnExamPaperToReviewer(principal, id);
    await approveExamPaperFinal(fida, id);
    const enrolled = await PrintRequest.find({ copiesMode: "CLASS_ENROLLED", status: "REQUESTED" });
    expect(enrolled).toHaveLength(1);
  });

  test("the request mutation path cannot file an EXAM_PAPER job", async () => {
    await expect(
      createPrintRequest({
        title: "x", purpose: "EXAM", sourceType: "EXAM_PAPER", examPaperDraftId: String(new mongoose.Types.ObjectId()),
        requestedBy: String(new mongoose.Types.ObjectId()),
      }),
    ).rejects.toThrow(/automatically/);
  });

  test("adjust copies needs a reason and is kept; envelope + place saved", async () => {
    await seedClass(4);
    const { office, fida, id } = await loopTo("annual-2026-L3-BAN-c");
    await approveExamPaperFinal(fida, id);
    const jobId = String((await PrintRequest.findOne({}))!._id);
    const officeId = office.auth!.userId;

    await expect(adjustPrintCopies(jobId, officeId, 6, "  ")).rejects.toThrow();
    await expect(adjustPrintCopies(jobId, officeId, 0, "ভুল")).rejects.toThrow();
    const a = await adjustPrintCopies(jobId, officeId, 6, "দুইজন নতুন ভর্তি");
    expect(a.copies).toBe(6);
    expect(a.copiesChanges).toHaveLength(1);
    expect(a.copiesChanges![0]).toMatchObject({ from: 4, to: 6, reason: "দুইজন নতুন ভর্তি" });

    const e = await setPrintEnvelope(jobId, officeId, "খাম-৩", "আলমারি ২, তাক ১");
    expect(e.envelopeName).toBe("খাম-৩");
    expect(e.storageLocation).toBe("আলমারি ২, তাক ১");

    await markPrinted(jobId, officeId);
    await expect(adjustPrintCopies(jobId, officeId, 7, "দেরি")).rejects.toThrow();
  });
});

describe("EF-5 /pdf/exam-paper", () => {
  const app = express();
  app.use("/pdf/exam-paper", examPaperPdfRouter);
  const tokenFor = (userId: string, role: string) => `Bearer ${jwt.sign({ userId, role }, process.env.JWT_SECRET ?? "dev-secret")}`;

  test("manage and Office read it, a teacher does not; the PDF is real", async () => {
    await seedClass(2);
    const { principal, office, fida, id } = await loopTo("annual-2026-L3-BAN-d");
    const url = `/pdf/exam-paper/${id}`;

    const asPrincipal = await request(app).get(url).set("Authorization", tokenFor(principal.auth!.userId, "PRINCIPAL"));
    expect(asPrincipal.status).toBe(200);
    expect(asPrincipal.headers["content-type"]).toMatch(/application\/pdf/);
    expect(Buffer.from(asPrincipal.body).subarray(0, 4).toString()).toBe("%PDF");

    // The Office only reads a FINAL paper.
    const early = await request(app).get(url).set("Authorization", tokenFor(office.auth!.userId, "OFFICE"));
    expect(early.status).toBe(403);
    await approveExamPaperFinal(fida, id);
    const asOffice = await request(app).get(url).set("Authorization", tokenFor(office.auth!.userId, "OFFICE"));
    expect(asOffice.status).toBe(200);

    const asTeacher = await request(app).get(url).set("Authorization", tokenFor(fida.auth!.userId, "TEACHER"));
    expect(asTeacher.status).toBe(403);
    expect((await request(app).get(url)).status).toBe(401);
  });
});
