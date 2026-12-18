/**
 * EF-2 tests (D-#1691): papers from the routine, recheck VERIFY mode, duty assignment gate.
 * DB-free: the models are small in-memory stand-ins (the examRecheck.test.ts pattern).
 */
interface Row { _id: { toString(): string }; [k: string]: unknown }
const mockPapers: Row[] = [];
const mockMarks: Row[] = [];
const mockExams: Row[] = [];
const mockRoutines: Row[] = [];
const mockClasses: Row[] = [];
const mockUsers: Row[] = [];
const mockAssignments: Row[] = [];
const mockCustody: Row[] = [];
const mockStudents: Row[] = [];
const mockSyllabi: Row[] = [];
const mockVivas: Row[] = [];
let mockSeq = 0;
const mockAudits: Array<Record<string, unknown>> = [];

const idOf = (rv: unknown) =>
  rv && typeof rv === "object" && !Array.isArray(rv) && !(rv instanceof Date)
    ? (rv as { toString(): string }).toString()
    : rv;
const matches = (r: Row, q: Record<string, unknown>) =>
  Object.entries(q).every(([k, v]) => idOf(r[k]) === idOf(v));

function makeModel(store: Row[], prefix: string) {
  return {
    create: (doc: Record<string, unknown>) => {
      const seq = ++mockSeq;
      const row: Row = { ...doc, _id: { toString: () => `${prefix}${String(seq).padStart(23, "0")}` }, save: () => Promise.resolve(row) };
      store.push(row);
      return Promise.resolve(row);
    },
    find: (q: Record<string, unknown> = {}) => {
      const hits = store.filter((r) => matches(r, q));
      const p = Promise.resolve(hits) as Promise<Row[]> & { sort: () => Promise<Row[]> };
      p.sort = () => Promise.resolve(hits);
      return p;
    },
    findOne: (q: Record<string, unknown> = {}) => {
      const hit = store.find((r) => matches(r, q)) ?? null;
      const p = Promise.resolve(hit) as Promise<Row | null> & { lean: () => Promise<Row | null> };
      p.lean = () => Promise.resolve(hit);
      return p;
    },
    findById: (id: unknown) => Promise.resolve(store.find((r) => r._id.toString() === idOf(id)) ?? null),
    findByIdAndUpdate: (id: unknown, upd: { $set: Record<string, unknown> }) => {
      const row = store.find((r) => r._id.toString() === idOf(id));
      if (row) Object.assign(row, upd.$set);
      return Promise.resolve(row ?? null);
    },
  };
}

jest.mock("../modules/exams/models/ExamPaper", () => ({ ExamPaper: makeModel(mockPapers, "a") }));
jest.mock("../modules/exams/models/ExamMark", () => ({ ExamMark: makeModel(mockMarks, "b"), MARK_SOURCES: ["MANUAL", "CT_PULL"] }));
jest.mock("../modules/exams/models/Exam", () => ({ Exam: makeModel(mockExams, "c") }));
jest.mock("../modules/exams/models/ExamRoutine", () => ({ ExamRoutine: makeModel(mockRoutines, "d") }));
jest.mock("../modules/exams/models/ExamAssignment", () => ({
  ExamAssignment: {
    // the gate queries `role: { $in: roles }` — the generic matcher does not know $in
    findOne: (q: { paperId: unknown; userId: unknown; role: { $in: string[] } }) =>
      Promise.resolve(
        mockAssignments.find(
          (r) => idOf(r.paperId) === idOf(q.paperId) && idOf(r.userId) === idOf(q.userId) && q.role.$in.includes(r.role as string),
        ) ?? null,
      ),
  },
}));
jest.mock("../modules/exams/models/ExamCustodyEvent", () => ({ ExamCustodyEvent: makeModel(mockCustody, "f") }));
jest.mock("../modules/exams/models/ExamSyllabus", () => ({ ExamSyllabus: makeModel(mockSyllabi, "7") }));
jest.mock("../modules/viva/models/VivaPaper", () => ({ VivaPaper: makeModel(mockVivas, "8") }));
jest.mock("../modules/foundation/models/Class", () => ({ Class: makeModel(mockClasses, "1") }));
jest.mock("../modules/foundation/models/User", () => ({ User: makeModel(mockUsers, "2") }));
jest.mock("../modules/foundation/models/Student", () => ({ Student: makeModel(mockStudents, "3") }));
jest.mock("../modules/platform/services/AuditService", () => ({
  writeAudit: (p: Record<string, unknown>) => { mockAudits.push(p); return Promise.resolve(); },
}));

// MK-2: setup reads the script scale from the question paper; the lookup itself is covered in examScriptBatch.test.
let mockScale: number | null = null;
jest.mock("../modules/exams/services/ExamPaperQuestionService", () => ({
  questionsForPaper: () => Promise.resolve({ questions: [], reason: "NO_DRAFT", draftId: null }),
  questionListsFor: () => {
    const list = { questions: [], reason: "NO_DRAFT", draftId: null };
    return Promise.resolve({ perStudent: false, paper: list, forStudent: () => list, keys: () => list.questions.map((q: { key: string }) => q.key) });
  },
  questionsForStudent: () => Promise.resolve({ questions: [], reason: "NO_DRAFT", draftId: null }),
  scaleFromQuestionPaper: () => Promise.resolve(mockScale),
}));

import * as ES from "../modules/exams/services/ExamService";
import * as RS from "../modules/exams/services/ExamRecheckService";
import { assertAssignedTo } from "../modules/exams/services/ExamAssignmentService";
import { defaultPaperShape } from "../modules/exams/examDefaults";

const ACTOR = "0000000000000000000000a1";
const EXAM = "0000000000000000000000d1";
const PAPER = "0000000000000000000000c1";
const S1 = "00000000000000000000a001";
const CL_NUR = "00000000000000000000e001";
const CL_C3 = "00000000000000000000e003";
const CL_C1 = "00000000000000000000e011";

const slot = (classId: string, subject: string, dateKey: string, kind = "WRITTEN") => ({
  classId: { toString: () => classId }, subject, dateKey, kind, start: "", end: "", note: "",
});

beforeEach(() => {
  [mockPapers, mockMarks, mockExams, mockRoutines, mockClasses, mockUsers, mockAssignments, mockCustody, mockStudents, mockSyllabi, mockVivas]
    .forEach((s) => (s.length = 0));
  mockAudits.length = 0;
  mockScale = null;
  mockSeq = 0;
  mockExams.push({ _id: { toString: () => EXAM }, status: "PLANNED", save() { return Promise.resolve(this); } });
  mockClasses.push(
    { _id: { toString: () => CL_NUR }, level: -1 },
    { _id: { toString: () => CL_C3 }, level: 3 },
    { _id: { toString: () => CL_C1 }, level: 1 },
  );
});

describe("defaultPaperShape", () => {
  test("Nursery FINAL/100, KG and C3 Maths ADAB10+FINAL90, others CT10+ADAB10+FINAL80", () => {
    expect(defaultPaperShape(-1, "BAN").components).toEqual([{ component: "FINAL", maxMarks: 100 }]);
    expect(defaultPaperShape(0, "BAN").paperFullMarks).toBe(90);
    expect(defaultPaperShape(3, "MATH").components.map((c) => c.component)).toEqual(["ADAB", "FINAL"]);
    expect(defaultPaperShape(3, "BAN").components.map((c) => c.component)).toEqual(["CT", "ADAB", "FINAL"]);
    expect(defaultPaperShape(1, "ENG").paperFullMarks).toBe(80);
  });
});

describe("setupExamPapersFromRoutine", () => {
  const seedRoutine = () =>
    mockRoutines.push({
      _id: { toString: () => "d1" },
      examId: { toString: () => EXAM },
      slots: [
        slot(CL_NUR, "BAN", "2026-12-01", "ORAL"),
        slot(CL_NUR, "BAN", "2026-12-02"),
        slot(CL_C3, "MATH", "2026-12-02"),
        slot(CL_C1, "ENG", "2026-12-03"),
        slot(CL_C1, "ENG", "2026-12-01"),
      ],
    });

  test("creates one paper per (class, subject) written slot, oral slots make none", async () => {
    seedRoutine();
    const r = await ES.setupExamPapersFromRoutine(EXAM, ACTOR);
    expect(r).toEqual({ created: 3, kept: 0, skipped: 0 });
    expect(mockPapers).toHaveLength(3);
    const c1 = mockPapers.find((p) => p.subject === "ENG")!;
    expect(c1.examDateKey).toBe("2026-12-01"); // earliest sitting wins
    expect((c1.components as unknown[]).length).toBe(3);
    expect(mockAudits.some((a) => a.eventKind === "EXAM_PAPERS_SETUP")).toBe(true);
  });

  test("MK-2: a paper made from the routine takes its scale from the question paper", async () => {
    seedRoutine();
    mockScale = 100;
    await ES.setupExamPapersFromRoutine(EXAM, ACTOR);
    expect(mockPapers.every((p) => p.paperFullMarks === 100)).toBe(true);
    // components are untouched — only the scale of the script moves
    const c1 = mockPapers.find((p) => p.subject === "ENG")!;
    expect((c1.components as Array<{ component: string; maxMarks: number }>).find((c) => c.component === "FINAL")!.maxMarks).toBe(80);
  });

  test("is idempotent and never reshapes a paper that exists", async () => {
    seedRoutine();
    await ES.setupExamPapersFromRoutine(EXAM, ACTOR);
    const nur = mockPapers.find((p) => p.subject === "BAN")!;
    nur.paperFullMarks = 50;
    const again = await ES.setupExamPapersFromRoutine(EXAM, ACTOR);
    expect(again).toEqual({ created: 0, kept: 3, skipped: 0 });
    expect(mockPapers).toHaveLength(3);
    expect(nur.paperFullMarks).toBe(50);
  });

  describe("ORAL slots (owner 18 Dec 2026)", () => {
    const CL_KG = "00000000000000000000e000";
    const comps = (subject: string, classId = CL_NUR) =>
      (mockPapers.find((p) => p.subject === subject && idOf(p.classId) === classId)!.components as Array<{ component: string; maxMarks: number }>);
    beforeEach(() => {
      mockClasses.push({ _id: { toString: () => CL_KG }, level: 0 });
      mockRoutines.push({
        _id: { toString: () => "d1" },
        examId: { toString: () => EXAM },
        slots: [
          slot(CL_NUR, "BAN", "2026-12-02"),
          slot(CL_NUR, "BAN", "2026-11-26", "ORAL"),
          slot(CL_NUR, "QURAN", "2026-12-02", "ORAL"),
          slot(CL_KG, "QURAN", "2026-12-01", "ORAL"),
        ],
      });
      mockSyllabi.push({ _id: { toString: () => "s" }, examId: { toString: () => EXAM }, classId: { toString: () => CL_NUR }, subject: "BAN", marks: [{ label: "মৌখিক", itemType: "oral", total: 10 }] });
      mockSyllabi.push({ _id: { toString: () => "s" }, examId: { toString: () => EXAM }, classId: { toString: () => CL_NUR }, subject: "QURAN", marks: [{ label: "মৌখিক", itemType: "oral", total: 50 }] });
      mockVivas.push({ _id: { toString: () => "v" }, examId: { toString: () => EXAM }, classId: { toString: () => CL_KG }, subject: "QURAN", fullMarks: 100 });
    });

    test("a written + oral subject gets FINAL (100 - oral) + ORAL; an oral-only subject gets an ORAL-only paper", async () => {
      const r = await ES.setupExamPapersFromRoutine(EXAM, ACTOR);
      expect(r).toEqual({ created: 3, kept: 0, skipped: 0 });
      expect(comps("BAN")).toEqual([{ component: "FINAL", maxMarks: 90 }, { component: "ORAL", maxMarks: 10 }]);
      expect(mockPapers.find((p) => p.subject === "BAN")!.paperFullMarks).toBe(90);
      expect(mockPapers.find((p) => p.subject === "BAN")!.examDateKey).toBe("2026-12-02"); // the written sitting
      expect(comps("QURAN")).toEqual([{ component: "ORAL", maxMarks: 50 }]);
      // KG Quran has no syllabus oral row: the viva paper's full marks (100) are the max
      expect(comps("QURAN", CL_KG)).toEqual([{ component: "ORAL", maxMarks: 100 }]);
    });

    test("Nursery Arabic: the syllabus total is 50, so the paper is FINAL 40 + ORAL 10 (not 90 + 10)", async () => {
      mockRoutines.length = 0;
      mockRoutines.push({
        _id: { toString: () => "d1" },
        examId: { toString: () => EXAM },
        slots: [slot(CL_NUR, "ARABIC", "2026-12-03"), slot(CL_NUR, "ARABIC", "2026-12-01", "ORAL")],
      });
      mockSyllabi.push({
        _id: { toString: () => "sa" }, examId: { toString: () => EXAM }, classId: { toString: () => CL_NUR }, subject: "ARABIC", fullMarks: 50,
        marks: [{ label: "ক্লাস টেস্ট", total: 10 }, { label: "মৌখিক", itemType: "oral", total: 10 }],
      });
      const r = await ES.setupExamPapersFromRoutine(EXAM, ACTOR);
      expect(r).toEqual({ created: 1, kept: 0, skipped: 0 });
      expect(comps("ARABIC")).toEqual([{ component: "FINAL", maxMarks: 40 }, { component: "ORAL", maxMarks: 10 }]);
      expect(mockPapers.find((p) => p.subject === "ARABIC")!.paperFullMarks).toBe(40);
    });

    test("an oral that leaves FINAL at zero or less is reported in skipped, not silently dropped", async () => {
      mockRoutines.length = 0;
      mockRoutines.push({
        _id: { toString: () => "d1" },
        examId: { toString: () => EXAM },
        slots: [slot(CL_NUR, "BAN", "2026-12-03"), slot(CL_NUR, "BAN", "2026-12-01", "ORAL")],
      });
      mockSyllabi.length = 0;
      mockSyllabi.push({ _id: { toString: () => "sb" }, examId: { toString: () => EXAM }, classId: { toString: () => CL_NUR }, subject: "BAN", fullMarks: 10, marks: [{ label: "মৌখিক", itemType: "oral", total: 10 }] });
      const r = await ES.setupExamPapersFromRoutine(EXAM, ACTOR);
      expect(r).toEqual({ created: 0, kept: 0, skipped: 1 });
      expect(mockPapers).toHaveLength(0);
    });

    test("an oral slot for a non-routine subject does not inflate skipped", async () => {
      mockRoutines.length = 0;
      mockRoutines.push({ _id: { toString: () => "d1" }, examId: { toString: () => EXAM }, slots: [slot(CL_NUR, "NOPE", "2026-12-01", "ORAL"), slot(CL_NUR, "BAN", "2026-12-02")] });
      const r = await ES.setupExamPapersFromRoutine(EXAM, ACTOR);
      expect(r).toEqual({ created: 1, kept: 0, skipped: 0 });
    });

    test("an oral-only slot with no known oral marks makes no paper (reported)", async () => {
      mockVivas.length = 0;
      const r = await ES.setupExamPapersFromRoutine(EXAM, ACTOR);
      expect(r.skipped).toBe(1);
      expect(mockPapers.some((p) => idOf(p.classId) === CL_KG)).toBe(false);
    });
  });

  test("refuses with no routine", async () => {
    await expect(ES.setupExamPapersFromRoutine(EXAM, ACTOR)).rejects.toThrow(ES.ExamError);
  });
});

describe("recheck VERIFY mode", () => {
  const paper = () =>
    mockPapers.push({
      _id: { toString: () => PAPER },
      examId: { toString: () => EXAM },
      classId: { toString: () => CL_C1 },
      subject: "ENG",
      components: [{ component: "FINAL", maxMarks: 80 }],
      paperFullMarks: 100,
    });
  const mark = (over: Record<string, unknown> = {}) =>
    mockMarks.push({
      _id: { toString: () => `m${mockMarks.length + 1}` },
      paperId: { toString: () => PAPER },
      studentId: { toString: () => S1 },
      component: "FINAL",
      status: "PRESENT",
      rawMark: 70,
      ...over,
    });

  test("default VERIFY shows the checker's mark on an unanswered row", async () => {
    paper(); mark();
    const rows = await RS.recheckWorksheet(PAPER, false);
    expect(rows[0].checkerRawMark).toBe(70);
    expect(await RS.recheckModeForPaper(PAPER)).toBe("VERIFY");
  });

  test("confirm copies the checker's figure: no divergence, row counts as rechecked", async () => {
    paper(); mark();
    expect(await RS.confirmRecheckMatches(PAPER, [{ studentId: S1, component: "FINAL" }], ACTOR)).toBe(1);
    expect(mockMarks[0].recheckRawMark).toBe(70);
    expect(mockMarks[0].recheckStatus).toBe("PRESENT");
    expect(await RS.divergenceReport(PAPER)).toHaveLength(0);
    expect(mockAudits.some((a) => a.eventKind === "EXAM_RECHECK_CONFIRMED")).toBe(true);
  });

  test("typing the script's different mark makes a divergence", async () => {
    paper(); mark();
    await RS.enterRecheckMarks(PAPER, [{ studentId: S1, component: "FINAL", status: "PRESENT", rawMark: 72 }], ACTOR);
    const div = await RS.divergenceReport(PAPER);
    expect(div).toHaveLength(1);
    expect(div[0].checkerRawMark).toBe(70);
    expect(div[0].recheckRawMark).toBe(72);
  });

  test("BLIND hides the checker's mark and refuses a confirm", async () => {
    paper(); mark();
    mockExams[0].recheckMode = "BLIND";
    const rows = await RS.recheckWorksheet(PAPER, false);
    expect(rows[0].checkerRawMark).toBeNull();
    await expect(RS.confirmRecheckMatches(PAPER, [{ studentId: S1, component: "FINAL" }], ACTOR)).rejects.toThrow(ES.ExamError);
  });

  test("setExamRecheckMode stores the mode and audits; unknown mode refused", async () => {
    await ES.setExamRecheckMode(EXAM, "BLIND", ACTOR);
    expect(mockExams[0].recheckMode).toBe("BLIND");
    expect(mockAudits.some((a) => a.eventKind === "EXAM_RECHECK_MODE_SET")).toBe(true);
    await expect(ES.setExamRecheckMode(EXAM, "NOPE" as never, ACTOR)).rejects.toThrow(ES.ExamError);
  });

  test("confirm refuses a row the checker never filled", async () => {
    paper();
    await expect(RS.confirmRecheckMatches(PAPER, [{ studentId: S1, component: "FINAL" }], ACTOR)).rejects.toThrow(ES.ExamError);
  });
});

describe("duty gate", () => {
  test("assertAssignedTo refuses a teacher with no RECHECKER row", async () => {
    await expect(assertAssignedTo(PAPER, ACTOR, ["RECHECKER"])).rejects.toThrow(ES.ExamError);
    mockAssignments.push({
      _id: { toString: () => "e1" },
      paperId: { toString: () => PAPER },
      userId: { toString: () => ACTOR },
      role: "RECHECKER",
    });
    await expect(assertAssignedTo(PAPER, ACTOR, ["RECHECKER"])).resolves.toBeUndefined();
  });
});
