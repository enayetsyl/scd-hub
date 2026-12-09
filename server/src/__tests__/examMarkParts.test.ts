/** MK-1 - per-question marks (parts) on enterMarks + the pure question-list builders. */
interface Row { _id: { toString(): string }; [k: string]: unknown }
const mockExams: Row[] = [];
const mockPapers: Row[] = [];
const mockMarks: Row[] = [];
const mockStudents: Row[] = [];
const mockSections: Row[] = [];
const mockTests: Row[] = [];
const mockResults: Row[] = [];
let mockSeq = 0;
const mockAudits: Array<Record<string, unknown>> = [];
let mockSubjectTeacher: string | null = null;

const idOf = (rv: unknown) =>
  rv && typeof rv === "object" && !Array.isArray(rv) && !(rv instanceof Date)
    ? (rv as { toString(): string }).toString()
    : rv;

function matchVal(rv: unknown, cond: unknown): boolean {
  if (cond && typeof cond === "object" && "$in" in (cond as object)) {
    return (cond as { $in: unknown[] }).$in.map(idOf).includes(idOf(rv));
  }
  return idOf(rv) === idOf(cond);
}
const matches = (r: Row, q: Record<string, unknown>) =>
  Object.entries(q).every(([k, v]) => matchVal(r[k], v));

function makeModel(store: Row[], prefix: string) {
  return {
    create: (doc: Record<string, unknown>) => {
      const seq = ++mockSeq;
      const row: Row = { ...doc, _id: { toString: () => `${prefix}-${seq}` }, save: () => Promise.resolve(row) };
      store.push(row);
      return Promise.resolve(row);
    },
    find: (q: Record<string, unknown> = {}) => {
      const hits = store.filter((r) => matches(r, q));
      const p = Promise.resolve(hits) as Promise<Row[]> & { sort: () => Promise<Row[]> };
      p.sort = () => Promise.resolve(hits);
      return p;
    },
    findOne: (q: Record<string, unknown> = {}) => Promise.resolve(store.find((r) => matches(r, q)) ?? null),
    // Mongoose accepts an ObjectId here, not just a string — normalise both sides.
    findById: (id: unknown) => Promise.resolve(store.find((r) => r._id.toString() === idOf(id)) ?? null),
    findByIdAndUpdate: (id: unknown, upd: { $set: Record<string, unknown> }) => {
      const row = store.find((r) => r._id.toString() === idOf(id));
      if (row) Object.assign(row, upd.$set);
      return Promise.resolve(row ?? null);
    },
  };
}


jest.mock("../modules/exams/models/Exam", () => ({ Exam: makeModel(mockExams, "ex") }));
jest.mock("../modules/exams/models/ExamPaper", () => ({ ExamPaper: makeModel(mockPapers, "pp") }));
jest.mock("../modules/exams/models/ExamMark", () => ({ ExamMark: makeModel(mockMarks, "mk"), MARK_SOURCES: ["MANUAL", "CT_PULL"] }));
jest.mock("../modules/foundation/models/Student", () => ({ Student: makeModel(mockStudents, "st") }));
jest.mock("../modules/foundation/models/Section", () => ({ Section: makeModel(mockSections, "sc") }));
jest.mock("../modules/trackers/models/ClassTest", () => ({ ClassTest: makeModel(mockTests, "ct") }));
jest.mock("../modules/trackers/models/ClassTestResult", () => ({ ClassTestResult: makeModel(mockResults, "cr") }));
jest.mock("../modules/trackers/subjectTeacher", () => ({ resolveSubjectTeacher: () => Promise.resolve(mockSubjectTeacher) }));
jest.mock("../modules/platform/services/AuditService", () => ({
  writeAudit: (p: Record<string, unknown>) => { mockAudits.push(p); return Promise.resolve(); },
}));

const mockQuestions = {
  questions: [
    { key: "q1", label: "১(ক)", maxMarks: 5 },
    { key: "q2", label: "১(খ)", maxMarks: 5 },
    { key: "q3", label: "২", maxMarks: 10 },
  ] as Array<{ key: string; label: string; maxMarks: number }>,
  reason: null as string | null,
  draftId: "d1",
};
jest.mock("../modules/exams/services/ExamPaperQuestionService", () => ({
  questionsForPaper: () => Promise.resolve(mockQuestions),
  questionListsFor: () => {
    const list = mockQuestions;
    return Promise.resolve({ perStudent: false, paper: list, forStudent: () => list, keys: () => list.questions.map((q: { key: string }) => q.key) });
  },
  questionsForStudent: () => Promise.resolve(mockQuestions),
}));

import * as MS from "../modules/exams/services/ExamMarkService";
import { matchDraft, buildQuestionList, validateParts, toBnDigits } from "../modules/exams/examPaperQuestions";

const ACTOR = "0000000000000000000000a1";
const PAPER = "0000000000000000000000c1";
const CLASS = "0000000000000000000000f1";
const S1 = "00000000000000000000a001";

beforeEach(() => {
  [mockExams, mockPapers, mockMarks, mockStudents].forEach((s) => (s.length = 0));
  mockSeq = 0;
  mockSubjectTeacher = null;
  mockQuestions.questions.splice(
    0,
    mockQuestions.questions.length,
    { key: "q1", label: "১(ক)", maxMarks: 5 },
    { key: "q2", label: "১(খ)", maxMarks: 5 },
    { key: "q3", label: "২", maxMarks: 10 },
  );
  mockPapers.push({
    _id: { toString: () => PAPER },
    examId: { toString: () => "e" },
    classId: { toString: () => CLASS },
    subject: "BAN",
    components: [{ component: "CT", maxMarks: 10 }, { component: "ADAB", maxMarks: 10 }, { component: "FINAL", maxMarks: 80 }],
    paperFullMarks: 20,
  });
  mockStudents.push({ _id: { toString: () => S1 }, classId: { toString: () => CLASS }, active: true });
});

const item = (key: string, over: Record<string, unknown> = {}) => ({ key, removed: false, marks: null, ...over });
const section = (seq: number, items: unknown[], over: Record<string, unknown> = {}) => ({
  seq, kind: "WRITTEN", marksEach: null, total: 0, splitMarks: false, items, ...over,
});
const asDraft = (sections: unknown[]) => ({ _id: { toString: () => "d1" }, sections }) as never;

describe("matchDraft", () => {
  const d = (over: Record<string, unknown> = {}) =>
    ({ year: 2026, term: "ANNUAL", classLevel: 3, subject: "BAN", status: "FINAL", ...over }) as never;
  const key = { year: 2026, term: "ANNUAL", classLevel: 3, subject: "BAN" } as never;
  test("matches the FINAL draft", () => {
    const hit = d();
    expect(matchDraft([d({ subject: "ENG" }), hit], key).draft).toBe(hit);
  });
  test("no draft for that class/subject", () => {
    expect(matchDraft([d({ classLevel: 4 })], key)).toEqual({ draft: null, reason: "NO_DRAFT" });
    expect(matchDraft([], key).reason).toBe("NO_DRAFT");
  });
  test("a draft still in review is NOT_FINAL", () => {
    expect(matchDraft([d({ status: "IN_REVIEW" })], key)).toEqual({ draft: null, reason: "NOT_FINAL" });
  });
});

describe("buildQuestionList", () => {
  test("live items in order, Bangla labels, item.marks over marksEach, ORAL + removed skipped", () => {
    const draft = asDraft([
      section(1, [item("a"), item("b"), item("gone", { removed: true })], { marksEach: 5 }),
      section(2, [item("c")], { total: 4 }),
      section(3, [item("o1")], { kind: "ORAL", marksEach: 99 }),
      section(10, [item("d", { marks: 1 }), item("e", { marks: 5 })], { splitMarks: true }),
    ]);
    const r = buildQuestionList(draft, 20);
    expect(r.reason).toBeNull();
    expect(r.questions).toEqual([
      { key: "a", label: "১(ক)", maxMarks: 5 },
      { key: "b", label: "১(খ)", maxMarks: 5 },
      { key: "c", label: "২", maxMarks: 4 },
      { key: "d", label: "১০(ক)", maxMarks: 1 },
      { key: "e", label: "১০(খ)", maxMarks: 5 },
    ]);
    expect(toBnDigits(10)).toBe("১০");
  });
  test("English papers (ENG, ENG2) show 1(a), 1(b), 2; Bangla unchanged; keys identical so old marks still match", () => {
    const draft = asDraft([section(1, [item("a"), item("b")], { marksEach: 5 }), section(2, [item("c")], { total: 10 })]);
    const en = buildQuestionList(draft, 20, "ENG");
    expect(en.questions.map((q) => q.label)).toEqual(["1(a)", "1(b)", "2"]);
    expect(buildQuestionList(draft, 20, "ENG2").questions.map((q) => q.label)).toEqual(["1(a)", "1(b)", "2"]);
    const bn = buildQuestionList(draft, 20, "BAN");
    expect(bn.questions.map((q) => q.label)).toEqual(["১(ক)", "১(খ)", "২"]);
    expect(buildQuestionList(draft, 20).questions.map((q) => q.label)).toEqual(["১(ক)", "১(খ)", "২"]);
    // storage is by key: a mark saved earlier under the Bangla list validates against the English list
    expect(en.questions.map((q) => q.key)).toEqual(bn.questions.map((q) => q.key));
    expect(validateParts([{ key: "a", mark: 5 }, { key: "b", mark: 4 }, { key: "c", mark: 10 }], en.questions)).toBe(19);
  });
  test("sum differing from the paper's full marks gives no list", () => {
    const draft = asDraft([section(1, [item("a"), item("b")], { marksEach: 5 })]);
    expect(buildQuestionList(draft, 20)).toEqual({ questions: [], reason: "SUM_MISMATCH", draftId: "d1" });
  });
  test("sections are listed by seq, not by the order they were stored in", () => {
    const draft = asDraft([
      section(2, [item("b1")], { marksEach: 3 }),
      section(1, [item("a1"), item("a2")], { marksEach: 2 }),
    ]);
    const r = buildQuestionList(draft, 7);
    expect(r.questions.map((q) => q.key)).toEqual(["a1", "a2", "b1"]);
    expect(r.questions.map((q) => q.label)).toEqual(["১(ক)", "১(খ)", "২"]);
  });

  test("unknown marks and empty written part", () => {
    expect(buildQuestionList(asDraft([section(1, [item("a"), item("b")])]), 10).reason).toBe("MARKS_UNKNOWN");
    expect(buildQuestionList(asDraft([section(1, [item("a")], { kind: "ORAL" })]), 10).reason).toBe("NO_WRITTEN_ITEMS");
  });
});

describe("validateParts", () => {
  test("sums valid parts", () => {
    expect(validateParts([{ key: "q1", mark: 5 }, { key: "q2", mark: 0 }, { key: "q3", mark: 0 }], mockQuestions.questions)).toBe(5);
  });
  test("refuses a list that leaves a question out", () => {
    expect(() => validateParts([{ key: "q1", mark: 1 }, { key: "q3", mark: 1 }], mockQuestions.questions)).toThrow(/সব প্রশ্নের/);
    expect(() => validateParts([], mockQuestions.questions)).toThrow(/সব প্রশ্নের/);
  });
  test("half marks are allowed (multiples of 0.5, even when the max is whole); the sum may end in .5", () => {
    const qs = mockQuestions.questions;
    expect(validateParts([{ key: "q1", mark: 2.5 }, { key: "q2", mark: 0.5 }, { key: "q3", mark: 3 }], qs)).toBe(6);
    expect(validateParts([{ key: "q1", mark: 2.5 }, { key: "q2", mark: 0 }, { key: "q3", mark: 0 }], qs)).toBe(2.5);
    expect(validateParts([{ key: "q1", mark: 5 }, { key: "q2", mark: 0 }, { key: "q3", mark: 0.5 }], qs)).toBe(5.5);
  });
  test("refuses other decimals (2.3), over max, negative, unknown key, duplicate, no questions", () => {
    const qs = mockQuestions.questions;
    expect(() => validateParts([{ key: "q1", mark: 2.3 }], qs)).toThrow(/পূর্ণ বা আধা নম্বর/);
    expect(() => validateParts([{ key: "q1", mark: 2.75 }], qs)).toThrow(/পূর্ণ বা আধা নম্বর/);
    expect(() => validateParts([{ key: "q1", mark: 5.5 }], qs)).toThrow(/বেশি হতে পারে না/);
    expect(() => validateParts([{ key: "q1", mark: 6 }], qs)).toThrow(/বেশি হতে পারে না/);
    expect(() => validateParts([{ key: "q1", mark: -1 }], qs)).toThrow(/ঋণাত্মক/);
    expect(() => validateParts([{ key: "zz", mark: 1 }], qs)).toThrow(/অজানা প্রশ্ন/);
    expect(() => validateParts([{ key: "q1", mark: 1 }, { key: "q1", mark: 2 }], qs)).toThrow(/দুইবার/);
    expect(() => validateParts([{ key: "q1", mark: 1 }], [])).toThrow();
  });
});

const ALL = [{ key: "q1", mark: 4 }, { key: "q2", mark: 5 }, { key: "q3", mark: 9 }];

describe("enterMarks with parts", () => {
  const enter = (e: Record<string, unknown>) =>
    MS.enterMarks(PAPER, [{ studentId: S1, component: "FINAL", status: "PRESENT", ...e } as never], ACTOR);

  test("rawMark becomes the sum of the parts and parts are stored", async () => {
    const [row] = await enter({ parts: [{ key: "q1", mark: 4 }, { key: "q2", mark: 5 }, { key: "q3", mark: 9 }] });
    expect(row.rawMark).toBe(18);
    expect(row.parts).toEqual([{ key: "q1", mark: 4 }, { key: "q2", mark: 5 }, { key: "q3", mark: 9 }]);
  });
  test("half marks add up: rawMark may end in .5", async () => {
    const [row] = await enter({ parts: [{ key: "q1", mark: 3.5 }, { key: "q2", mark: 5 }, { key: "q3", mark: 9 }] });
    expect(row.rawMark).toBe(17.5);
  });
  test("a plain total accepts .5 steps and refuses other decimals", async () => {
    const [row] = await enter({ rawMark: 17.5 });
    expect(row.rawMark).toBe(17.5);
    await expect(enter({ rawMark: 17.3 })).rejects.toThrow(/পূর্ণ বা আধা নম্বর/);
  });
  test("refuses 2.3 / over max / unknown key / a stated total that disagrees", async () => {
    await expect(enter({ parts: [{ key: "q1", mark: 2.3 }] })).rejects.toThrow(/পূর্ণ বা আধা নম্বর/);
    await expect(enter({ parts: [{ key: "q3", mark: 11 }] })).rejects.toThrow(/বেশি হতে পারে না/);
    await expect(enter({ parts: [{ key: "nope", mark: 1 }] })).rejects.toThrow(/অজানা প্রশ্ন/);
    await expect(enter({ rawMark: 7, parts: ALL })).rejects.toThrow(/মিলছে না/);
    expect(mockMarks.length).toBe(0);
  });
  test("parts need a question list, a FINAL component, and a PRESENT student", async () => {
    await expect(enter({ component: "CT", parts: [{ key: "q1", mark: 1 }] })).rejects.toThrow(/চূড়ান্ত/);
    await expect(enter({ status: "ABSENT", parts: [{ key: "q1", mark: 1 }] })).rejects.toThrow(/অনুপস্থিত/);
    mockQuestions.questions.splice(0, mockQuestions.questions.length);
    await expect(enter({ parts: [{ key: "q1", mark: 1 }] })).rejects.toThrow(/মোট নম্বর দিন/);
  });
  test("ABSENT clears earlier parts and rawMark", async () => {
    await enter({ parts: ALL });
    const [row] = await enter({ status: "ABSENT" });
    expect(row.parts).toEqual([]);
    expect(row.rawMark).toBeUndefined();
  });
  test("legacy rawMark-only entry still works and clears older parts", async () => {
    await enter({ parts: ALL });
    const [row] = await enter({ rawMark: 12 });
    expect(row.rawMark).toBe(12);
    expect(row.parts).toEqual([]);
  });
  test("a total-only entry equal to the stored mark is a no-op: parts are kept (old mark grid)", async () => {
    await enter({ parts: ALL });
    const [row] = await enter({ rawMark: 18 });
    expect(row.parts).toHaveLength(3);
    expect(row.rawMark).toBe(18);
    const [again] = await enter({ status: "PRESENT", rawMark: 18 });
    expect(again.parts).toHaveLength(3);
  });
  test("isNoopFinalEntry: same total + status only; parts, other components, other figures are real writes", () => {
    const stored = { status: "PRESENT", rawMark: 18 } as never;
    expect(MS.isNoopFinalEntry(stored, { component: "FINAL", status: "PRESENT", rawMark: 18 })).toBe(true);
    expect(MS.isNoopFinalEntry(stored, { component: "FINAL", status: "PRESENT", rawMark: 17 })).toBe(false);
    expect(MS.isNoopFinalEntry(stored, { component: "FINAL", status: "ABSENT" })).toBe(false);
    expect(MS.isNoopFinalEntry(stored, { component: "FINAL", status: "PRESENT", rawMark: 18, parts: [{ key: "q1", mark: 1 }] })).toBe(false);
    expect(MS.isNoopFinalEntry(stored, { component: "CT", status: "PRESENT", rawMark: 18 })).toBe(false);
    expect(MS.isNoopFinalEntry({ status: "ABSENT" } as never, { component: "FINAL", status: "ABSENT" })).toBe(true);
    expect(MS.isNoopFinalEntry(null, { component: "FINAL", status: "PRESENT", rawMark: 1 })).toBe(false);
  });
});
