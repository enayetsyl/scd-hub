/**
 * Oral (viva) marks in the exam result (owner 18 Dec 2026) — applyVivaPull, the lock hook,
 * the ORAL component's entry rules. DB-free (the examMark.test.ts stand-in pattern).
 */
interface Row { _id: { toString(): string }; [k: string]: unknown }
const mockPapers: Row[] = [];
const mockMarks: Row[] = [];
const mockStudents: Row[] = [];
const mockVivas: Row[] = [];
let mockVivaRows: Array<{ studentId: string; absent: boolean; touched: boolean; done: boolean; total: number }> = [];
let mockSeq = 0;
const mockAudits: Array<Record<string, unknown>> = [];

const idOf = (rv: unknown) =>
  rv && typeof rv === "object" && !Array.isArray(rv) && !(rv instanceof Date) ? (rv as { toString(): string }).toString() : rv;
const matches = (r: Row, q: Record<string, unknown>) => Object.entries(q).every(([k, v]) => idOf(r[k]) === idOf(v));

function makeModel(store: Row[], prefix: string) {
  return {
    create: (doc: Record<string, unknown>) => {
      const seq = ++mockSeq;
      const row: Row = { ...doc, _id: { toString: () => `${prefix}-${seq}` }, save: () => Promise.resolve(row) };
      store.push(row);
      return Promise.resolve(row);
    },
    find: (q: Record<string, unknown> = {}) => Promise.resolve(store.filter((r) => matches(r, q))),
    findOne: (q: Record<string, unknown> = {}) => Promise.resolve(store.find((r) => matches(r, q)) ?? null),
    deleteOne: (q: Record<string, unknown>) => {
      const i = store.findIndex((r) => matches(r, q));
      if (i >= 0) store.splice(i, 1);
      return Promise.resolve({ deletedCount: i >= 0 ? 1 : 0 });
    },
    findById: (id: unknown) => Promise.resolve(store.find((r) => r._id.toString() === idOf(id)) ?? null),
    findByIdAndUpdate: (id: unknown, upd: { $set: Record<string, unknown>; $unset?: Record<string, 1> }) => {
      const row = store.find((r) => r._id.toString() === idOf(id));
      if (row) {
        Object.assign(row, upd.$set);
        for (const k of Object.keys(upd.$unset ?? {})) delete row[k];
      }
      return Promise.resolve(row ?? null);
    },
  };
}

jest.mock("../modules/exams/models/Exam", () => ({ Exam: makeModel([], "ex") }));
jest.mock("../modules/exams/models/ExamPaper", () => ({ ExamPaper: makeModel(mockPapers, "pp") }));
jest.mock("../modules/exams/models/ExamMark", () => ({ ExamMark: makeModel(mockMarks, "mk"), MARK_SOURCES: ["MANUAL", "CT_PULL", "VIVA"] }));
jest.mock("../modules/foundation/models/Student", () => ({ Student: makeModel(mockStudents, "st") }));
jest.mock("../modules/foundation/models/Section", () => ({ Section: makeModel([], "sc") }));
jest.mock("../modules/trackers/models/ClassTest", () => ({ ClassTest: makeModel([], "ct") }));
jest.mock("../modules/trackers/models/ClassTestResult", () => ({ ClassTestResult: makeModel([], "cr") }));
jest.mock("../modules/trackers/subjectTeacher", () => ({ resolveSubjectTeacher: () => Promise.resolve(null) }));
jest.mock("../modules/viva/models/VivaPaper", () => ({ VivaPaper: makeModel(mockVivas, "vp") }));
jest.mock("../modules/viva/services/VivaService", () => ({
  vivaChildTotals: () => Promise.resolve({ paper: null, rows: mockVivaRows }),
}));
jest.mock("../modules/platform/services/AuditService", () => ({
  writeAudit: (p: Record<string, unknown>) => { mockAudits.push(p); return Promise.resolve(); },
}));

import * as MS from "../modules/exams/services/ExamMarkService";
import * as RS from "../modules/exams/services/ExamRecheckService";
import { ExamError } from "../modules/exams/services/ExamService";
import { isOralOnly } from "../modules/exams/examDefaults";

const ACTOR = "0000000000000000000000a1";
const PAPER = "0000000000000000000000c1";
const EXAM = "0000000000000000000000d1";
const CLASS = "0000000000000000000000f1";
const S1 = "00000000000000000000a001";
const S2 = "00000000000000000000a002";
const S3 = "00000000000000000000a003";

const oid = (s: string) => ({ toString: () => s });
const seedPaper = (components: Array<{ component: string; maxMarks: number }>, over: Record<string, unknown> = {}) =>
  mockPapers.push({ _id: oid(PAPER), examId: oid(EXAM), classId: oid(CLASS), subject: "BAN", components, paperFullMarks: 90, ...over });
const seedViva = (over: Record<string, unknown> = {}) =>
  mockVivas.push({ _id: oid("v1"), examId: oid(EXAM), classId: oid(CLASS), subject: "BAN", fullMarks: 10, lockedAt: new Date(), ...over });

beforeEach(() => {
  [mockPapers, mockMarks, mockStudents, mockVivas].forEach((s) => (s.length = 0));
  mockAudits.length = 0;
  mockSeq = 0;
  mockStudents.push(
    { _id: oid(S1), classId: oid(CLASS), active: true },
    { _id: oid(S2), classId: oid(CLASS), active: true },
    { _id: oid(S3), classId: oid(CLASS), active: true },
  );
  mockVivaRows = [
    { studentId: S1, absent: false, touched: true, done: true, total: 8.5 },
    { studentId: S2, absent: true, touched: false, done: false, total: 0 },
    { studentId: S3, absent: false, touched: false, done: false, total: 0 },
  ];
});

const FINAL_ORAL = [{ component: "FINAL", maxMarks: 90 }, { component: "ORAL", maxMarks: 10 }];

describe("ORAL as a component", () => {
  test("it is entered on its own scale; componentValueOf returns the raw figure", () => {
    const paper = { components: FINAL_ORAL, paperFullMarks: 90 } as never;
    expect(MS.entryScaleFor(paper, "ORAL")).toBe(10);
    expect(MS.componentValueOf({ component: "ORAL", status: "PRESENT", rawMark: 8.5 } as never, paper)).toBe(8.5);
    expect(MS.componentValueOf({ component: "ORAL", status: "ABSENT" } as never, paper)).toBe(0);
  });

  test("isOralOnly is true only when every component is ORAL", () => {
    expect(isOralOnly({ components: [{ component: "ORAL" }] })).toBe(true);
    expect(isOralOnly({ components: [{ component: "FINAL" }, { component: "ORAL" }] })).toBe(false);
    expect(isOralOnly({ components: [] })).toBe(false);
  });

  test("ORAL cannot be typed into the mark grid", async () => {
    seedPaper(FINAL_ORAL);
    await expect(
      MS.enterMarks(PAPER, [{ studentId: S1, component: "ORAL", status: "PRESENT", rawMark: 5 }], ACTOR),
    ).rejects.toThrow(/মৌখিক/);
  });
});

describe("applyVivaPull", () => {
  test("writes ORAL for every marked / absent child; a child with no oral marks stays blank, never 0", async () => {
    seedPaper(FINAL_ORAL);
    seedViva();
    const r = await MS.applyVivaPull(PAPER, ACTOR);
    expect(r).toEqual({ written: 1, absent: 1, blank: 1, incomplete: 0 });
    const m1 = mockMarks.find((m) => idOf(m.studentId) === S1)!;
    expect(m1).toMatchObject({ component: "ORAL", status: "PRESENT", rawMark: 8.5, source: "VIVA" });
    const m2 = mockMarks.find((m) => idOf(m.studentId) === S2)!;
    expect(m2).toMatchObject({ status: "ABSENT", source: "VIVA" });
    expect(m2.rawMark).toBeUndefined();
    expect(mockMarks.some((m) => idOf(m.studentId) === S3)).toBe(false);
    expect(mockAudits.some((a) => a.eventKind === "EXAM_ORAL_PULLED")).toBe(true);
  });

  test("an incomplete child (some questions marked, not all) is NOT written — it stays blank so tabulation flags it", async () => {
    seedPaper(FINAL_ORAL);
    seedViva();
    mockVivaRows[0] = { studentId: S1, absent: false, touched: true, done: false, total: 4 };
    const r = await MS.applyVivaPull(PAPER, ACTOR);
    expect(r).toEqual({ written: 0, absent: 1, blank: 1, incomplete: 1 });
    expect(mockMarks.some((m) => idOf(m.studentId) === S1)).toBe(false);
    expect(mockAudits.find((a) => a.eventKind === "EXAM_ORAL_PULLED")!.meta).toMatchObject({ incomplete: 1 });
  });

  test("a value pulled earlier is removed when the child later turns incomplete", async () => {
    seedPaper(FINAL_ORAL);
    seedViva();
    await MS.applyVivaPull(PAPER, ACTOR);
    mockVivaRows[0] = { studentId: S1, absent: false, touched: true, done: false, total: 4 };
    await MS.applyVivaPull(PAPER, ACTOR);
    expect(mockMarks.some((m) => idOf(m.studentId) === S1)).toBe(false);
  });

  test("a re-pull wipes recheck / resolution / override fields left on the row", async () => {
    seedPaper(FINAL_ORAL);
    seedViva();
    await MS.applyVivaPull(PAPER, ACTOR);
    Object.assign(mockMarks.find((m) => idOf(m.studentId) === S1)!, {
      recheckStatus: "PRESENT", recheckRawMark: 3, resolvedStatus: "PRESENT", resolvedRawMark: 2, resolvedAt: new Date(), overrideReason: "x",
    });
    await MS.applyVivaPull(PAPER, ACTOR);
    const m = mockMarks.find((x) => idOf(x.studentId) === S1)!;
    for (const k of ["recheckStatus", "recheckRawMark", "resolvedStatus", "resolvedRawMark", "resolvedAt", "overrideReason"]) expect(m[k]).toBeUndefined();
    expect(m.rawMark).toBe(8.5);
  });

  test("is idempotent and overwrites an earlier pulled value", async () => {
    seedPaper(FINAL_ORAL);
    seedViva();
    await MS.applyVivaPull(PAPER, ACTOR);
    mockVivaRows[0]!.total = 9;
    await MS.applyVivaPull(PAPER, ACTOR);
    expect(mockMarks).toHaveLength(2);
    expect(mockMarks.find((m) => idOf(m.studentId) === S1)!.rawMark).toBe(9);
  });

  test("refuses an unlocked viva paper, a paper with no ORAL part, a missing viva paper, a mismatched full mark", async () => {
    seedPaper(FINAL_ORAL);
    seedViva({ lockedAt: null });
    await expect(MS.applyVivaPull(PAPER, ACTOR)).rejects.toThrow(/লক/);
    mockVivas[0]!.lockedAt = new Date();
    mockVivas[0]!.fullMarks = 15;
    await expect(MS.applyVivaPull(PAPER, ACTOR)).rejects.toThrow(/পূর্ণমান/);
    mockVivas.length = 0;
    await expect(MS.applyVivaPull(PAPER, ACTOR)).rejects.toThrow(ExamError);
    mockPapers.length = 0;
    seedPaper([{ component: "FINAL", maxMarks: 100 }]);
    await expect(MS.applyVivaPull(PAPER, ACTOR)).rejects.toThrow(/মৌখিক অংশ নেই/);
    expect(mockMarks).toHaveLength(0);
  });

  test("an ORAL-only paper (Quran) pulls the same way", async () => {
    seedPaper([{ component: "ORAL", maxMarks: 50 }], { subject: "QURAN", paperFullMarks: 50 });
    seedViva({ subject: "QURAN", fullMarks: 50 });
    mockVivaRows = [{ studentId: S1, absent: false, touched: true, done: true, total: 47 }];
    expect((await MS.applyVivaPull(PAPER, ACTOR)).written).toBe(1);
  });

  test("the lock hook pulls when the exam paper has ORAL and does nothing otherwise", async () => {
    seedPaper(FINAL_ORAL);
    const viva = { examId: oid(EXAM), classId: oid(CLASS), subject: "BAN", fullMarks: 10, lockedAt: new Date(), _id: oid("v1") };
    expect((await MS.applyVivaPullForVivaPaper(viva as never, ACTOR))?.written).toBe(1);
    mockPapers.length = 0;
    mockMarks.length = 0;
    seedPaper([{ component: "FINAL", maxMarks: 100 }]);
    expect(await MS.applyVivaPullForVivaPaper(viva as never, ACTOR)).toBeNull();
    expect(mockMarks).toHaveLength(0);
  });
});

describe("ORAL has no recheck back door", () => {
  test("entering, confirming or resolving a recheck on ORAL is refused", async () => {
    seedPaper(FINAL_ORAL);
    await expect(RS.enterRecheckMarks(PAPER, [{ studentId: S1, component: "ORAL", status: "PRESENT", rawMark: 3 }], ACTOR)).rejects.toThrow(/মৌখিক/);
    await expect(RS.confirmRecheckMatches(PAPER, [{ studentId: S1, component: "ORAL" }], ACTOR)).rejects.toThrow(/মৌখিক/);
    await expect(RS.resolveDivergence(PAPER, S1, "ORAL", "PRESENT", 3, ACTOR)).rejects.toThrow(/মৌখিক/);
  });

  test("the recheck worksheet leaves ORAL rows out", async () => {
    seedPaper(FINAL_ORAL);
    await MS.applyVivaPull(PAPER, ACTOR).catch(() => undefined);
    mockMarks.push(
      { _id: oid("m1"), paperId: oid(PAPER), studentId: oid(S1), component: "ORAL", status: "PRESENT", rawMark: 5 },
      { _id: oid("m2"), paperId: oid(PAPER), studentId: oid(S1), component: "FINAL", status: "PRESENT", rawMark: 50 },
    );
    const rows = await RS.recheckWorksheet(PAPER);
    expect(rows.map((r) => r.component)).toEqual(["FINAL"]);
  });
});
