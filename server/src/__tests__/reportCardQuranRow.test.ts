/**
 * Report card — the Quran row for Class 1-5 (owner 23 Dec 2026, R4) and the guardian gate.
 *
 * A student with no QURAN paper gets a QURAN row from the Quran oral exam: obtained = the mark,
 * full marks = the level paper's, grade from mark/full, one ORAL cell, the level shown. Absent =
 * "Abs" with no point or letter. Highest = max in the same class AND level. The row is in the
 * Total but not in the GPA. Fake names only (public repo).
 */
interface Row { _id: { toString(): string }; [k: string]: unknown }
const id = (v: string) => ({ toString: () => v });

const mockExam: Row = { _id: id("ex1"), name: "Annual 2026", term: "ANNUAL", academicYearId: id("ay1"), failRule: "ANY_SUBJECT_F" };
const mockPapers: Row[] = [];
const mockMarks: Row[] = [];
const mockStudents: Row[] = [];
let mockQuran: Array<Record<string, unknown>> = [];
let mockPlan: { status: string; marksLockedAt: Date | null } | null = null;

// The plan lookup honours the filter the service sends (status + locked), as Mongo would.
jest.mock("../modules/quran-exam/models/QuranExamPlan", () => ({
  QuranExamPlan: {
    findOne: (q: { status?: string; marksLockedAt?: { $ne: null } }) => ({
      select: async () =>
        mockPlan && (!q.status || q.status === mockPlan.status) && (!q.marksLockedAt || mockPlan.marksLockedAt !== null) ? { _id: "plan" } : null,
    }),
  },
}));
jest.mock("../modules/exams/models/Exam", () => ({ Exam: { findById: async () => mockExam } }));
jest.mock("../modules/exams/models/ExamPaper", () => ({ ExamPaper: { find: async () => mockPapers } }));
jest.mock("../modules/exams/models/ExamMark", () => ({ ExamMark: { find: async () => mockMarks } }));
jest.mock("../modules/exams/models/ExamReportComment", () => ({ ExamReportComment: { findOne: async () => null } }));
jest.mock("../modules/foundation/models/AcademicYear", () => ({ AcademicYear: { findById: async () => ({ label: "2026" }) } }));
jest.mock("../modules/foundation/models/Class", () => ({
  Class: { findById: () => ({ select: async () => ({ level: 4 }) }) },
}));
jest.mock("../modules/foundation/models/Student", () => ({
  Student: {
    findById: async (sid: unknown) => mockStudents.find((s) => s._id.toString() === String(sid)) ?? null,
    find: (q: { _id: { $in: unknown[] } }) => ({
      select: async () => mockStudents.filter((s) => q._id.$in.map(String).includes(s._id.toString())),
    }),
  },
}));
jest.mock("../modules/exams/services/ExamMarkService", () => ({
  componentValueOf: (m: { value: number }) => m.value,
}));
jest.mock("../modules/exams/services/ExamService", () => {
  class ExamError extends Error {}
  return { ExamError };
});
jest.mock("../modules/platform/services/AuditService", () => ({ writeAudit: async () => undefined }));
jest.mock("../modules/quran-exam/services/QuranExamService", () => ({
  quranExamResults: async () => mockQuran,
}));

import { DEFAULT_GRADE_SCALE } from "@scd/shared";
import { buildReportCard } from "../modules/exams/services/ReportCardService";

const CLASS = id("cls4");
const student = (sid: string, schoolId: string) => ({ _id: id(sid), schoolId, name: `Kid ${schoolId}`, classId: CLASS });
const paper = (pid: string, subject: string) => ({
  _id: id(pid), examId: id("ex1"), classId: CLASS, subject,
  components: [{ component: "FINAL", maxMarks: 100 }],
});
const mark = (sid: string, pid: string, value: number): Row => ({ _id: id(`m-${sid}-${pid}`), studentId: id(sid), paperId: id(pid), component: "FINAL", value, status: "PRESENT" });
const q = (studentId: string, level: string, fullMarks: number, mk: number | null, absent = false) => ({
  studentId, studentName: "x", classLabelBn: "", level, fullMarks, mark: mk, done: 1, sittings: 1, absent, tanbih: null, fath: null,
});

beforeEach(() => {
  mockExam.gradeScale = [...DEFAULT_GRADE_SCALE];
  mockPapers.length = 0;
  mockMarks.length = 0;
  mockStudents.length = 0;
  mockStudents.push(student("s1", "1001"), student("s2", "1002"), student("s3", "1003"), student("s4", "1004"));
  mockPapers.push(paper("p-ban", "BAN"), paper("p-ara", "ARABIC"));
  for (const sid of ["s1", "s2", "s3", "s4"]) mockMarks.push(mark(sid, "p-ban", 90));
  mockMarks.push(mark("s1", "p-ara", 10)); // Arabic F for s1 — must not zero the GPA
  mockQuran = [];
  mockPlan = { status: "PUBLISHED", marksLockedAt: new Date() };
});

describe("R4. Quran row from the Quran oral exam (Class 1-5)", () => {
  test("a Hifz student: mark out of 30, graded on mark/full, level shown, one ORAL cell", async () => {
    mockQuran = [q("s1", "Hifz 3", 30, 19), q("s2", "Hifz 3", 30, 27), q("s3", "Najera", 100, 85)];
    const card = await buildReportCard("ex1", "s1");
    const row = card.rows.find((r) => r.subject === "QURAN")!;
    expect(row).toMatchObject({ obtained: 19, fullMarks: 30, level: "Hifz 3", highest: 27 });
    expect(row.percent).toBe(63.33); // 19/30
    expect(row.letter).toBe("A_MINUS");
    expect(row.point).toBe(3.5);
    expect(row.cells).toEqual([{ component: "ORAL", value: 19, absent: false }]);
    expect(row.paperId).toBe("");
  });

  test("highest is the max of the same class AND level; Najera is printed Nazira", async () => {
    mockQuran = [q("s1", "Hifz 3", 30, 19), q("s2", "Hifz 3", 30, 27), q("s3", "Najera", 100, 85), q("s4", "Najera", 100, 60)];
    const nazira = await buildReportCard("ex1", "s3");
    const row = nazira.rows.find((r) => r.subject === "QURAN")!;
    expect(row.level).toBe("Nazira");
    expect(row.highest).toBe(85);
    expect(row.letter).toBe("A_PLUS");
  });

  test("an absent student: Abs, obtained 0, no point or letter, still in the Total", async () => {
    mockQuran = [q("s1", "Hifz 3", 30, null, true), q("s2", "Hifz 3", 30, 27)];
    const card = await buildReportCard("ex1", "s1");
    const row = card.rows.find((r) => r.subject === "QURAN")!;
    expect(row).toMatchObject({ obtained: 0, fullMarks: 30, point: null, letter: null, highest: 27 });
    expect(row.cells).toEqual([{ component: "ORAL", value: null, absent: true }]);
    expect(card.totals.totalFullMarks).toBe(100 + 100 + 30);
    expect(card.totals.failedBySubject).toBe(false);
  });

  test("a student with no Quran-exam result gets no Quran row", async () => {
    mockQuran = [q("s2", "Hifz 3", 30, 27)];
    const card = await buildReportCard("ex1", "s1");
    expect(card.rows.some((r) => r.subject === "QURAN")).toBe(false);
  });

  test("a student who already has a QURAN paper keeps it (Nursery/KG), no second row", async () => {
    mockPapers.push(paper("p-qur", "QURAN"));
    mockMarks.push(mark("s1", "p-qur", 70));
    mockQuran = [q("s1", "Hifz 3", 30, 19)];
    const card = await buildReportCard("ex1", "s1");
    expect(card.rows.filter((r) => r.subject === "QURAN")).toHaveLength(1);
    expect(card.rows.find((r) => r.subject === "QURAN")!.obtained).toBe(70);
  });

  test("GPA ignores Quran and Arabic: Arabic F + Quran row never zero it; class level is on the card", async () => {
    mockQuran = [q("s1", "Hifz 3", 30, 5)]; // 17% -> F in Quran too
    const card = await buildReportCard("ex1", "s1");
    expect(card.totals.failedBySubject).toBe(false);
    expect(card.totals.gpa).toBe(5); // Bangla 90 only
    expect(card.totals.totalObtained).toBe(90 + 10 + 5);
    expect(card.student.classLevel).toBe(4);
  });
});

describe("R4 gate. only a PUBLISHED plan with locked marks reaches a card", () => {
  test("a DRAFT plan gives no Quran row", async () => {
    mockPlan = { status: "DRAFT", marksLockedAt: new Date() };
    mockQuran = [q("s1", "Hifz 3", 30, 19)];
    expect((await buildReportCard("ex1", "s1")).rows.some((r) => r.subject === "QURAN")).toBe(false);
  });

  test("a PUBLISHED plan whose marks are not locked gives no Quran row", async () => {
    mockPlan = { status: "PUBLISHED", marksLockedAt: null };
    mockQuran = [q("s1", "Hifz 3", 30, 19)];
    expect((await buildReportCard("ex1", "s1")).rows.some((r) => r.subject === "QURAN")).toBe(false);
  });

  test("no plan at all gives no Quran row", async () => {
    mockPlan = null;
    mockQuran = [q("s1", "Hifz 3", 30, 19)];
    expect((await buildReportCard("ex1", "s1")).rows.some((r) => r.subject === "QURAN")).toBe(false);
  });

  test("a sitting still scheduled (null mark, not absent) gives no row — Abs only when absent", async () => {
    mockQuran = [q("s1", "Hifz 3", 30, null, false)];
    const card = await buildReportCard("ex1", "s1");
    expect(card.rows.some((r) => r.subject === "QURAN")).toBe(false);
    expect(card.totals.totalFullMarks).toBe(200);
  });
});
