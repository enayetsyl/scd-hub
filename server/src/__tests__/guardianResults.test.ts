/**
 * Guardian results (owner 23 Dec 2026): the gates of guardianChildResults / guardianResultsAvailable
 * and the year change. Real `assertGuardianOfStudent`; models are in-memory stubs. Fake data only.
 */
interface Row { _id: { toString(): string }; [k: string]: unknown }
const id = (v: string) => ({ toString: () => v });
const S = (v: unknown) => String(v);

const mockExams: Row[] = [];
const mockPapers: Row[] = [];
const mockMarks: Row[] = [];
const mockYears: Row[] = [];
const mockLinks: Row[] = [];
const mockBuilt: Array<{ examId: string; studentId: string; classId: string | undefined }> = [];

const chain = <T,>(rows: T[]) => {
  const p = Promise.resolve(rows) as Promise<T[]> & { select: () => typeof p; sort: () => typeof p };
  p.select = () => p;
  p.sort = () => p;
  return p;
};

jest.mock("../modules/exams/models/Exam", () => ({
  Exam: {
    find: (q: { publishedAt?: unknown; academicYearId?: { $in: unknown[] } }) =>
      chain(
        mockExams
          .filter((e) => !q.publishedAt || (e.publishedAt !== undefined && e.publishedAt !== null))
          .filter((e) => !q.academicYearId || q.academicYearId.$in.map(S).includes(S(e.academicYearId)))
          .sort((a, b) => (b.publishedAt as Date).getTime() - (a.publishedAt as Date).getTime()),
      ),
  },
}));
jest.mock("../modules/exams/models/ExamPaper", () => ({
  ExamPaper: { find: (q: { examId: unknown }) => chain(mockPapers.filter((p) => S(p.examId) === S(q.examId))) },
}));
jest.mock("../modules/exams/models/ExamMark", () => ({
  ExamMark: {
    find: (q: { studentId: unknown; paperId: { $in: unknown[] } }) =>
      chain(mockMarks.filter((m) => S(m.studentId) === S(q.studentId) && q.paperId.$in.map(S).includes(S(m.paperId)))),
  },
}));
jest.mock("../modules/foundation/models/AcademicYear", () => ({
  AcademicYear: { find: () => chain([...mockYears].sort((a, b) => (b.startDate as number) - (a.startDate as number))) },
}));
jest.mock("../modules/foundation/models/Guardian", () => ({
  Guardian: { findById: () => ({ lean: async () => ({ active: true }) }) },
}));
jest.mock("../modules/foundation/models/GuardianLink", () => ({
  GuardianLink: {
    findOne: (q: { guardianId: unknown; studentId: unknown }) => ({
      lean: async () => mockLinks.find((l) => S(l.guardianId) === S(q.guardianId) && S(l.studentId) === S(q.studentId)) ?? null,
    }),
  },
}));
jest.mock("../modules/exams/services/ReportCardService", () => ({
  buildReportCard: async (examId: string, studentId: string, _q: unknown, classId?: { toString(): string }) => {
    mockBuilt.push({ examId, studentId, classId: classId?.toString() });
    return { examId, student: { id: studentId } };
  },
}));
jest.mock("../modules/exams/services/ExamService", () => {
  class ExamError extends Error {}
  return { ExamError };
});

import { guardianChildResults, guardianResultsAvailable } from "../modules/exams/services/GuardianResultsService";

const ctxOf = (role: string, userId: string) => ({ auth: { role, userId } }) as never;
const KID1 = "00000000000000000000aa01";
const KID2 = "00000000000000000000aa02";
const GUARDIAN = ctxOf("GUARDIAN", "g1");

beforeEach(() => {
  [mockExams, mockPapers, mockMarks, mockYears, mockLinks].forEach((a) => (a.length = 0));
  mockBuilt.length = 0;
  mockYears.push(
    { _id: id("y2027"), current: true, startDate: 2027 },
    { _id: id("y2026"), current: false, startDate: 2026 },
    { _id: id("y2025"), current: false, startDate: 2025 },
  );
  mockLinks.push({ _id: id("l1"), guardianId: "g1", studentId: KID1, active: true });
  // Annual 2026 (published), sat in class "c4"; a draft exam; a published exam from 2025.
  mockExams.push(
    { _id: id("ann26"), academicYearId: id("y2026"), publishedAt: new Date("2026-12-24") },
    { _id: id("draft26"), academicYearId: id("y2026") },
    { _id: id("old25"), academicYearId: id("y2025"), publishedAt: new Date("2025-12-24") },
  );
  mockPapers.push(
    { _id: id("p1"), examId: id("ann26"), classId: id("c4") },
    { _id: id("p2"), examId: id("draft26"), classId: id("c4") },
    { _id: id("p3"), examId: id("old25"), classId: id("c3") },
  );
  mockMarks.push(
    { _id: id("m1"), studentId: id(KID1), paperId: id("p1") },
    { _id: id("m2"), studentId: id(KID1), paperId: id("p2") },
    { _id: id("m3"), studentId: id(KID1), paperId: id("p3") },
  );
});

describe("gates", () => {
  test("another family's child is Forbidden (both queries)", async () => {
    await expect(guardianChildResults(GUARDIAN, KID2)).rejects.toThrow(/অনুমতি নেই/);
    await expect(guardianResultsAvailable(GUARDIAN, KID2)).rejects.toThrow(/অনুমতি নেই/);
  });

  test("a staff caller is Forbidden (both queries)", async () => {
    await expect(guardianChildResults(ctxOf("TEACHER", "t1"), KID1)).rejects.toThrow(/শুধুমাত্র অভিভাবক/);
    await expect(guardianResultsAvailable(ctxOf("PRINCIPAL", "p1"), KID1)).rejects.toThrow(/শুধুমাত্র অভিভাবক/);
  });

  test("an unpublished exam is never listed", async () => {
    const cards = await guardianChildResults(GUARDIAN, KID1);
    expect(cards.map((c) => c.examId)).not.toContain("draft26");
  });

  test("unpublished only: nothing available, empty list", async () => {
    mockExams.splice(0, mockExams.length, { _id: id("draft26"), academicYearId: id("y2026") });
    expect(await guardianResultsAvailable(GUARDIAN, KID1)).toBe(false);
    expect(await guardianChildResults(GUARDIAN, KID1)).toEqual([]);
  });
});

describe("year change", () => {
  test("a child promoted to the next class still sees last year's published exam, built on the class they sat it in", async () => {
    // Current class is now c5 (January 2027); there are no papers for c5 on Annual 2026.
    const cards = await guardianChildResults(GUARDIAN, KID1);
    expect(cards.map((c) => c.examId)).toEqual(["ann26"]); // 2025 is older than the previous year, so it is left out
    const ann = mockBuilt.find((b) => b.examId === "ann26")!;
    expect(ann.classId).toBe("c4"); // the class of the exam, not the child's current class
    expect(await guardianResultsAvailable(GUARDIAN, KID1)).toBe(true);
  });

  test("only the current and previous academic year are listed", async () => {
    mockYears.splice(0, mockYears.length,
      { _id: id("y2028"), current: true, startDate: 2028 },
      { _id: id("y2027"), current: false, startDate: 2027 },
      { _id: id("y2026"), current: false, startDate: 2026 },
    );
    expect(await guardianChildResults(GUARDIAN, KID1)).toEqual([]); // 2026 and 2025 are both too old
  });

  test("an exam the child has no marks in is left out", async () => {
    mockMarks.length = 0;
    expect(await guardianChildResults(GUARDIAN, KID1)).toEqual([]);
    expect(await guardianResultsAvailable(GUARDIAN, KID1)).toBe(false);
  });
});
