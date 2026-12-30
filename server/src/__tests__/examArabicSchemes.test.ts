/**
 * MK-6 — Arabic marking lists: an ARABIC paper's question list is per STUDENT (their Arabic group's
 * scheme; Nursery / KG by class). Covers the pure mapping, the per-student resolution, and every consumer
 * of the list: enterMarks (parts), the saved rule (submit / board), the check sheet + saveScriptCheck, the
 * differences' targets and the board counts. Non-ARABIC papers keep the paper-level list.
 */
interface Row { _id: { toString(): string }; [k: string]: unknown }
const mockBatches: Row[] = [];
const mockPapers: Row[] = [];
const mockExams: Row[] = [];
const mockMarks: Row[] = [];
const mockStudents: Row[] = [];
const mockYears: Row[] = [];
const mockClasses: Row[] = [];
const mockDrafts: Row[] = [];
const mockGroups: Row[] = [];
const mockMemberships: Row[] = [];
const mockAudits: Array<Record<string, unknown>> = [];
let mockSeq = 0;

const idOf = (rv: unknown) =>
  rv && typeof rv === "object" && !Array.isArray(rv) && !(rv instanceof Date)
    ? (rv as { toString(): string }).toString()
    : rv;
function matchVal(rv: unknown, cond: unknown): boolean {
  if (cond && typeof cond === "object" && !(cond instanceof Date) && "$ne" in (cond as object)) {
    return idOf(rv) !== idOf((cond as { $ne: unknown }).$ne);
  }
  if (cond && typeof cond === "object" && !(cond instanceof Date) && "$in" in (cond as object)) {
    return (cond as { $in: unknown[] }).$in.map(idOf).includes(idOf(rv));
  }
  return idOf(rv) === idOf(cond);
}
const matches = (r: Row, q: Record<string, unknown>) => Object.entries(q).every(([k, v]) => matchVal(r[k], v));

function makeModel(store: Row[], prefix: string) {
  return {
    create: (doc: Record<string, unknown>) => {
      const seq = ++mockSeq;
      const row: Row = { ...doc, _id: { toString: () => `${prefix}-${seq}` } };
      row.save = () => Promise.resolve(row);
      store.push(row);
      return Promise.resolve(row);
    },
    find: (q: Record<string, unknown> = {}) => {
      const hits = store.filter((r) => matches(r, q));
      const p = Promise.resolve(hits) as Promise<Row[]> & { sort: () => Promise<Row[]>; select: () => { lean: () => Promise<Row[]> } };
      p.sort = () => Promise.resolve(hits);
      p.select = () => ({ lean: () => Promise.resolve(hits) });
      return p;
    },
    findOne: (q: Record<string, unknown> = {}) => Promise.resolve(store.find((r) => matches(r, q)) ?? null),
    findById: (id: unknown) => Promise.resolve(store.find((r) => r._id.toString() === idOf(id)) ?? null),
    findByIdAndUpdate: (id: unknown, upd: { $set: Record<string, unknown> }) => {
      const row = store.find((r) => r._id.toString() === idOf(id));
      if (row) Object.assign(row, upd.$set);
      return Promise.resolve(row ?? null);
    },
  };
}

jest.mock("../modules/exams/models/ExamScriptBatch", () => ({
  ExamScriptBatch: makeModel(mockBatches, "sb"),
  SCRIPT_BATCH_OPEN: ["ISSUED", "ACCEPTED", "SUBMITTED", "RETURNED"],
}));
jest.mock("../modules/exams/models/ExamPaper", () => ({ ExamPaper: makeModel(mockPapers, "pp") }));
jest.mock("../modules/exams/models/Exam", () => ({ Exam: makeModel(mockExams, "ex") }));
jest.mock("../modules/exams/models/ExamMark", () => ({ ExamMark: makeModel(mockMarks, "mk"), MARK_SOURCES: ["MANUAL", "CT_PULL"] }));
jest.mock("../modules/exams/models/ExamCustodyEvent", () => ({ ExamCustodyEvent: makeModel([], "cu") }));
jest.mock("../modules/foundation/models/User", () => ({ User: makeModel([], "us") }));
jest.mock("../modules/foundation/models/Student", () => ({ Student: makeModel(mockStudents, "st") }));
jest.mock("../modules/foundation/models/AcademicYear", () => ({ AcademicYear: makeModel(mockYears, "ay") }));
jest.mock("../modules/foundation/models/Class", () => ({ Class: makeModel(mockClasses, "cl") }));
jest.mock("../modules/exam-papers/models/ExamPaperDraft", () => ({ ExamPaperDraft: makeModel(mockDrafts, "dr") }));
jest.mock("../modules/routine/models/SubjectGroup", () => ({ SubjectGroup: makeModel(mockGroups, "sg") }));
jest.mock("../modules/routine/models/SubjectGroupMembership", () => ({ SubjectGroupMembership: makeModel(mockMemberships, "sm") }));
jest.mock("../modules/foundation/models/Section", () => ({ Section: makeModel([], "sc") }));
jest.mock("../modules/trackers/models/ClassTest", () => ({ ClassTest: makeModel([], "ct") }));
jest.mock("../modules/trackers/models/ClassTestResult", () => ({ ClassTestResult: makeModel([], "cr") }));
jest.mock("../modules/trackers/subjectTeacher", () => ({ resolveSubjectTeacher: () => Promise.resolve(null) }));
jest.mock("../modules/platform/services/AuditService", () => ({
  writeAudit: (p: Record<string, unknown>) => { mockAudits.push(p); return Promise.resolve(); },
}));
jest.mock("../modules/notifications/services/NotificationService", () => ({ emit: () => Promise.resolve() }));
jest.mock("../modules/access-control/services/holders", () => ({ holdersOf: () => Promise.resolve([]) }));
jest.mock("../modules/exams/services/ExamAssignmentService", () => ({ assignExamDuty: () => Promise.resolve({}) }));

import {
  arabicListFor,
  arabicSchemeSetFor,
  schemeCodeForClassLevel,
  schemeCodeForGroupLevel,
} from "../modules/exams/arabicSchemes";
import { questionListsFor, questionsForStudent } from "../modules/exams/services/ExamPaperQuestionService";
import * as MS from "../modules/exams/services/ExamMarkService";
import * as CK from "../modules/exams/services/ExamCheckService";
import { markIsSaved } from "../modules/exams/services/ExamScriptBatchService";
import { computeBoardRow, examScriptBoard, type BoardRowInput } from "../modules/exams/services/ExamBoardService";

const SET = arabicSchemeSetFor(2026, "ANNUAL")!;
const keysOf = (code: keyof typeof SET) => SET[code].questions.map((q) => q.key);
const fullParts = (code: keyof typeof SET) => SET[code].questions.map((q) => ({ key: q.key, mark: q.max }));

const ACTOR = "0000000000000000000000a1";
const TEACHER = "0000000000000000000000b2";
const EXAM = "0000000000000000000000d1";
const PAPER = "0000000000000000000000c1";
const PAPER_KG = "0000000000000000000000c2";
const PAPER_BAN = "0000000000000000000000c3";
const CLASS3 = "0000000000000000000000e3";
const CLASSKG = "0000000000000000000000e0";
const S = (n: number) => `00000000000000000000f0${String(n).padStart(2, "0")}`;
const oid = (id: string) => ({ toString: () => id });

// S1 Book 1, S2 Book 2 (boys), S3 Book 2 (girls), S4 Book 3, S5 Quranic, S6 no Arabic group
beforeEach(() => {
  [mockBatches, mockPapers, mockExams, mockMarks, mockStudents, mockYears, mockClasses, mockDrafts, mockGroups, mockMemberships]
    .forEach((s) => (s.length = 0));
  mockAudits.length = 0;
  mockSeq = 0;
  mockExams.push({ _id: oid(EXAM), academicYearId: "ay-1", term: "ANNUAL" });
  mockYears.push({ _id: oid("ay-1"), label: "2026", startDate: new Date(Date.UTC(2026, 0, 1)) });
  mockClasses.push({ _id: oid(CLASS3), level: 3, nameBn: "তৃতীয়" }, { _id: oid(CLASSKG), level: 0, nameBn: "কেজি" });
  const paper = (id: string, classId: string, subject: string, full: number) =>
    mockPapers.push({
      _id: oid(id), examId: oid(EXAM), classId: oid(classId), subject, paperFullMarks: full,
      components: [{ component: "FINAL", maxMarks: full }],
    });
  paper(PAPER, CLASS3, "ARABIC", 100);
  paper(PAPER_KG, CLASSKG, "ARABIC", 100);
  paper(PAPER_BAN, CLASS3, "BAN", 100);
  const groups: Array<[string, string, string]> = [
    ["g1", "Book 1", "mixed"], ["g2b", "Book 2", "boys"], ["g2g", "Book 2", "girls"], ["g3", "Book 3", "mixed"], ["gq", "Quranic Arabic", "mixed"],
  ];
  for (const [id, level, gender] of groups) mockGroups.push({ _id: oid(id), track: "arabic", level, gender });
  // a QURAN group must never be read as the Arabic group
  mockGroups.push({ _id: oid("gquran"), track: "quran", level: "Hifz 1", gender: "mixed" });
  const member = (n: number, g: string, track = "arabic") =>
    mockMemberships.push({ _id: oid(`m${n}${g}`), studentId: oid(S(n)), groupId: oid(g), track });
  member(1, "g1"); member(2, "g2b"); member(3, "g2g"); member(4, "g3"); member(5, "gq");
  member(6, "gquran", "quran");
  for (let n = 1; n <= 6; n++) {
    mockStudents.push({ _id: oid(S(n)), classId: oid(CLASS3), active: true, schoolId: String(n), name: `S${n}` });
  }
  mockStudents.push({ _id: oid(S(7)), classId: oid(CLASSKG), active: true, schoolId: "7", name: "S7" });
});

describe("scheme data and mapping (pure)", () => {
  test("every 2026 scheme adds up to its full marks; only NUR is not 100", () => {
    for (const [code, s] of Object.entries(SET)) {
      expect(s.questions.reduce((a, q) => a + q.max, 0)).toBe(s.fullMarks);
      if (code !== "NUR") expect(s.fullMarks).toBe(100);
    }
    expect(SET.NUR.fullMarks).toBe(40);
  });
  test("there is no scheme set for another year or term", () => {
    expect(arabicSchemeSetFor(2025, "ANNUAL")).toBeNull();
    expect(arabicSchemeSetFor(2026, "HALF_YEARLY")).toBeNull();
  });
  test("group level -> scheme; both Book 2 groups are BOOK2", () => {
    expect(schemeCodeForGroupLevel("Book 1")).toBe("BOOK1");
    expect(schemeCodeForGroupLevel("Book 2")).toBe("BOOK2");
    expect(schemeCodeForGroupLevel("  book  3 ")).toBe("BOOK3");
    expect(schemeCodeForGroupLevel("Quranic Arabic")).toBe("QURANIC");
    expect(schemeCodeForGroupLevel("Level 4")).toBe("QURANIC");
    expect(schemeCodeForGroupLevel("Hifz 1")).toBeNull();
    expect(schemeCodeForGroupLevel(undefined)).toBeNull();
  });
  test("Nursery and KG go by class", () => {
    expect(schemeCodeForClassLevel(-1)).toBe("NUR");
    expect(schemeCodeForClassLevel(0)).toBe("KG");
    expect(schemeCodeForClassLevel(3)).toBeNull();
  });
  test("arabicListFor: class scheme wins at Nursery/KG; a scheme that is not the paper's total falls back (SUM_MISMATCH)", () => {
    const kg = arabicListFor(SET, 0, undefined, 100);
    expect(kg.reason).toBeNull();
    expect(kg.bookLabel).toBe("রাওদাতুল আতফাল ২");
    // revised KG paper (6 Dec 2026): 10 questions x 10 items, 1 mark each
    expect(kg.questions).toHaveLength(100);
    expect(kg.questions.every((q) => q.maxMarks === 1)).toBe(true);
    expect(kg.questions[10]).toMatchObject({ key: "q2-1", label: "২(ক)" });
    expect(kg.questions[99]).toMatchObject({ key: "q10-10", label: "১০(ঞ)" });
    const nur = arabicListFor(SET, -1, undefined, 100);
    expect(nur).toMatchObject({ questions: [], reason: "SUM_MISMATCH" });
    expect(arabicListFor(SET, -1, undefined, 40).reason).toBeNull(); // data-driven: right when the paper is /40
    expect(arabicListFor(SET, 3, undefined, 100)).toMatchObject({ questions: [], reason: "NO_ARABIC_GROUP", bookLabel: null });
    expect(arabicListFor(SET, 3, "Hifz 1", 100).reason).toBe("NO_ARABIC_GROUP");
  });
});

describe("per-student resolution", () => {
  test("a class-3 ARABIC paper: Book 1 and Book 2 students get different lists; both Book-2 groups share one", async () => {
    const lists = await questionListsFor(mockPapers[0] as never, [S(1), S(2), S(3), S(4), S(5), S(6)]);
    expect(lists.perStudent).toBe(true);
    expect(lists.paper).toMatchObject({ questions: [], reason: "PER_STUDENT" });
    const k = (n: number) => lists.forStudent(S(n)).questions.map((q) => q.key);
    expect(k(1)).toEqual(keysOf("BOOK1"));
    expect(k(2)).toEqual(keysOf("BOOK2"));
    expect(k(3)).toEqual(keysOf("BOOK2"));
    expect(k(4)).toEqual(keysOf("BOOK3"));
    expect(k(5)).toEqual(keysOf("QURANIC"));
    expect(k(1)).not.toEqual(k(2));
    expect(lists.forStudent(S(1)).bookLabel).toBe("বুক ১");
    expect(lists.forStudent(S(3)).bookLabel).toBe("বুক ২");
  });
  test("no Arabic group (only a Quran group) -> total box with a reason", async () => {
    const l = await questionsForStudent(mockPapers[0] as never, S(6));
    expect(l).toMatchObject({ questions: [], reason: "NO_ARABIC_GROUP" });
  });
  test("a KG ARABIC paper uses the KG scheme for every student, no group needed", async () => {
    const l = await questionsForStudent(mockPapers[1] as never, S(7));
    expect(l.bookLabel).toBe("রাওদাতুল আতফাল ২");
    expect(l.questions.map((q) => q.key)).toEqual(keysOf("KG"));
  });
  test("a non-ARABIC paper keeps the paper-level list for every student (here: no draft)", async () => {
    const lists = await questionListsFor(mockPapers[2] as never, [S(1), S(2)]);
    expect(lists.perStudent).toBe(false);
    expect(lists.forStudent(S(1))).toBe(lists.forStudent(S(2)));
    expect(lists.forStudent(S(1)).reason).toBe("NO_DRAFT");
  });
  test("an ARABIC paper of an exam with no scheme set (another year) keeps today's behaviour", async () => {
    mockYears[0].label = "2025";
    const lists = await questionListsFor(mockPapers[0] as never, [S(1)]);
    expect(lists.perStudent).toBe(false);
    expect(lists.paper.reason).toBe("NO_DRAFT");
  });
});

describe("enterMarks validates parts against the student's own list", () => {
  const enter = (n: number, parts: Array<{ key: string; mark: number }>) =>
    MS.enterMarks(PAPER, [{ studentId: S(n), component: "FINAL", status: "PRESENT", parts } as never], ACTOR);

  test("each student's full list is accepted and sums to 100", async () => {
    expect((await enter(1, fullParts("BOOK1")))[0].rawMark).toBe(100);
    expect((await enter(2, fullParts("BOOK2")))[0].rawMark).toBe(100);
    expect((await enter(3, fullParts("BOOK2")))[0].rawMark).toBe(100);
    expect((await enter(4, fullParts("BOOK3")))[0].rawMark).toBe(100);
    expect((await enter(5, fullParts("QURANIC")))[0].rawMark).toBe(100);
  });
  test("another book's list is refused for that student", async () => {
    await expect(enter(1, fullParts("BOOK2"))).rejects.toThrow();
    await expect(enter(2, fullParts("BOOK1"))).rejects.toThrow();
    expect(mockMarks.length).toBe(0);
  });
  test("a student with no Arabic group takes no parts (total box)", async () => {
    await expect(enter(6, fullParts("BOOK1"))).rejects.toThrow(/মোট নম্বর দিন/);
    const [row] = await MS.enterMarks(PAPER, [{ studentId: S(6), component: "FINAL", status: "PRESENT", rawMark: 55 } as never], ACTOR);
    expect(row.rawMark).toBe(55);
  });
  test("one call can mix students of different books", async () => {
    const rows = await MS.enterMarks(
      PAPER,
      [
        { studentId: S(1), component: "FINAL", status: "PRESENT", parts: fullParts("BOOK1") },
        { studentId: S(4), component: "FINAL", status: "PRESENT", parts: fullParts("BOOK3") },
      ] as never,
      ACTOR,
    );
    expect(rows.map((r) => r.rawMark)).toEqual([100, 100]);
  });
  test("KG: a 1-mark item takes a half mark, not a quarter or more than 1", async () => {
    const parts = fullParts("KG");
    const half = 0;
    parts[half] = { ...parts[half], mark: 0.5 };
    const [row] = await MS.enterMarks(PAPER_KG, [{ studentId: S(7), component: "FINAL", status: "PRESENT", parts } as never], ACTOR);
    expect(row.rawMark).toBe(99.5);
    parts[half] = { ...parts[half], mark: 0.75 };
    await expect(
      MS.enterMarks(PAPER_KG, [{ studentId: S(7), component: "FINAL", status: "PRESENT", parts } as never], ACTOR),
    ).rejects.toThrow(/পূর্ণ বা আধা নম্বর/);
    parts[half] = { ...parts[half], mark: 1.5 };
    await expect(
      MS.enterMarks(PAPER_KG, [{ studentId: S(7), component: "FINAL", status: "PRESENT", parts } as never], ACTOR),
    ).rejects.toThrow(/বেশি হতে পারে না/);
  });
});

describe("the saved rule (submit / board) is per student", () => {
  const since = new Date(0);
  const mark = (n: number, parts: Array<{ key: string; mark: number }>) => ({
    studentId: oid(S(n)), component: "FINAL", status: "PRESENT", rawMark: 100, parts, enteredAt: new Date(),
  });
  test("markIsSaved takes a lookup: the student's own list decides", async () => {
    const lists = await questionListsFor(mockPapers[0] as never, [S(1), S(2)]);
    const keys = lists.keys();
    expect(typeof keys).toBe("function");
    expect(markIsSaved(mark(1, fullParts("BOOK1")), since, keys)).toBe(true);
    expect(markIsSaved(mark(2, fullParts("BOOK1")), since, keys)).toBe(false); // Book-1 parts for a Book-2 student
    expect(markIsSaved(mark(2, fullParts("BOOK2")), since, keys)).toBe(true);
    expect(markIsSaved(mark(1, fullParts("BOOK1").slice(1)), since, keys)).toBe(false); // a question missing
  });
  test("a student with no group and a plain total counts as saved", async () => {
    const lists = await questionListsFor(mockPapers[0] as never, [S(6)]);
    expect(markIsSaved({ ...mark(6, []), rawMark: 55 }, since, lists.keys())).toBe(true);
  });
  test("a fixed key list (every other paper) behaves as before", () => {
    expect(markIsSaved(mark(1, [{ key: "a", mark: 1 }]), since, ["a"])).toBe(true);
    expect(markIsSaved(mark(1, [{ key: "a", mark: 1 }]), since, ["a", "b"])).toBe(false);
    expect(markIsSaved(mark(1, []), since, null)).toBe(true);
  });
});

describe("board counts", () => {
  test("saved counts use each student's own list", async () => {
    const lists = await questionListsFor(mockPapers[0] as never, [S(1), S(2)]);
    const batch = {
      _id: oid("b1"), paperId: oid(PAPER), round: 1, status: "SUBMITTED", issuedAt: new Date(0), submittedAt: new Date(),
      studentIds: [oid(S(1)), oid(S(2))],
    };
    const mk = (n: number, code: keyof typeof SET) => ({
      studentId: oid(S(n)), paperId: oid(PAPER), component: "FINAL", status: "PRESENT", rawMark: 100,
      parts: fullParts(code), enteredAt: new Date(),
    });
    const input = (marks: unknown[]): BoardRowInput => ({
      paper: { _id: PAPER, classId: oid(CLASS3), sectionId: undefined, subject: "ARABIC", components: [{ component: "FINAL", maxMarks: 100 }] } as never,
      classStudents: [{ _id: oid(S(1)) }, { _id: oid(S(2)) }],
      batches: [batch as never],
      marks: marks as never,
      custodyEvents: [],
      questionKeys: lists.keys(),
      className: "তৃতীয়",
      classLevel: 3,
    });
    expect(computeBoardRow(input([mk(1, "BOOK1"), mk(2, "BOOK2")])).rounds[0].saved).toBe(2);
    expect(computeBoardRow(input([mk(1, "BOOK1"), mk(2, "BOOK1")])).rounds[0].saved).toBe(1); // wrong book for S2
  });
});

describe("examScriptBoard (models mocked) resolves each student's list", () => {
  const D = (n: number) => new Date(Date.UTC(2026, 10, n));
  const mk = (n: number, code: keyof typeof SET): Row => ({
    _id: oid(`bm${n}`), examId: oid(EXAM), paperId: oid(PAPER), studentId: oid(S(n)), component: "FINAL",
    status: "PRESENT", rawMark: 100, parts: fullParts(code), enteredAt: D(3),
  });
  test("two groups, plus a student who has left (inactive) but is still in the batch", async () => {
    // S8 left the school: inactive, Book 3, still in the live batch
    mockStudents.push({ _id: oid(S(8)), classId: oid(CLASS3), active: false, schoolId: "8", name: "S8" });
    mockMemberships.push({ _id: oid("m8"), studentId: oid(S(8)), groupId: oid("g3"), track: "arabic" });
    mockBatches.push({
      _id: oid("bb1"), examId: oid(EXAM), paperId: oid(PAPER), round: 1, status: "SUBMITTED", issuedAt: D(1), submittedAt: D(5),
      teacherUserId: oid(TEACHER), studentIds: [oid(S(1)), oid(S(2)), oid(S(8))],
    });
    mockMarks.push(mk(1, "BOOK1"), mk(2, "BOOK2"), mk(8, "BOOK3"));
    const rows = await examScriptBoard(EXAM);
    const row = rows.find((r) => r.paperId === PAPER)!;
    expect(row.rounds[0].assigned).toBe(3);
    expect(row.rounds[0].saved).toBe(3); // S8's Book-3 list is resolved even though S8 is inactive
  });
  test("a wrong book's parts are not counted as saved", async () => {
    mockBatches.push({
      _id: oid("bb1"), examId: oid(EXAM), paperId: oid(PAPER), round: 1, status: "SUBMITTED", issuedAt: D(1), submittedAt: D(5),
      teacherUserId: oid(TEACHER), studentIds: [oid(S(1)), oid(S(2))],
    });
    mockMarks.push(mk(1, "BOOK1"), mk(2, "BOOK1"));
    const row = (await examScriptBoard(EXAM)).find((r) => r.paperId === PAPER)!;
    expect(row.rounds[0].saved).toBe(1);
  });
});

describe("inputs and groups", () => {
  test("a group that is switched off or not arabic does not give a list", async () => {
    mockGroups.find((g) => g._id.toString() === "g1")!.active = false;
    expect((await questionsForStudent(mockPapers[0] as never, S(1))).reason).toBe("NO_ARABIC_GROUP");
  });
  test("SUM_MISMATCH carries the scheme's own total (list /40 vs paper /100)", () => {
    expect(arabicListFor(SET, -1, undefined, 100)).toMatchObject({ reason: "SUM_MISMATCH", listTotal: 40 });
  });
  test("enterMarks with parts refuses a malformed student id before any lookup", async () => {
    await expect(
      MS.enterMarks(PAPER, [{ studentId: "not-an-id", component: "FINAL", status: "PRESENT", parts: fullParts("BOOK1") } as never], ACTOR),
    ).rejects.toThrow(/পরিচয় সঠিক নয়/);
  });
});

describe("differences are decided against the student's own question", () => {
  test("max and key come from that student's list", async () => {
    const q0 = SET.BOOK2.questions[0];
    mockBatches.push({
      _id: oid("bd2"), examId: oid(EXAM), paperId: oid(PAPER), round: 2, status: "SUBMITTED", issuedAt: new Date(0), submittedAt: new Date(),
      teacherUserId: oid(TEACHER), studentIds: [oid(S(2))],
    });
    const row: Row = {
      _id: oid("mkd"), paperId: oid(PAPER), studentId: oid(S(2)), component: "FINAL", status: "PRESENT", rawMark: 100,
      parts: fullParts("BOOK2"), enteredAt: new Date(),
      checks: [{ round: 2, byUserId: oid(TEACHER), at: new Date(), items: [{ key: q0.key, ok: false, mark: 0 }] }],
    };
    row.save = () => Promise.resolve(row);
    mockMarks.push(row);
    const d = (mark: number, key = q0.key) => CK.decideDifference({ paperId: PAPER, studentId: S(2), key, mark }, ACTOR);
    await expect(d(q0.max + 1)).rejects.toThrow(/বেশি হতে পারে না/);
    await d(0);
    expect((row.parts as Array<{ key: string; mark: number }>).find((p) => p.key === q0.key)!.mark).toBe(0);
    expect(row.rawMark).toBe(99);
  });
});

describe("check sheet and checks per student", () => {
  const batch = (): Row => {
    const b: Row = {
      _id: oid("b2"), paperId: oid(PAPER), examId: oid(EXAM), round: 2, status: "ACCEPTED",
      teacherUserId: oid(TEACHER), studentIds: [oid(S(1)), oid(S(2)), oid(S(6))], issuedAt: new Date(0),
    };
    mockBatches.push(b);
    return b;
  };
  const markRow = (n: number, parts: Array<{ key: string; mark: number }>, rawMark = 100): Row => {
    const row: Row = {
      _id: oid(`mk${n}`), paperId: oid(PAPER), studentId: oid(S(n)), component: "FINAL", status: "PRESENT",
      rawMark, parts, enteredAt: new Date(Date.now() + 1000),
    };
    row.save = () => Promise.resolve(row);
    mockMarks.push(row);
    return row;
  };

  test("the sheet gives each student their own targets, book name and reason", async () => {
    const b = batch();
    markRow(1, fullParts("BOOK1"));
    markRow(2, fullParts("BOOK2"));
    markRow(6, [], 55);
    const sheet = await CK.checkSheet(b._id.toString(), TEACHER, false);
    expect(sheet.totalBox).toBe(false);
    const by = new Map(sheet.students.map((s) => [s.studentId, s]));
    expect(by.get(S(1))!.targets!.map((t) => t.key)).toEqual(keysOf("BOOK1"));
    expect(by.get(S(2))!.targets!.map((t) => t.key)).toEqual(keysOf("BOOK2"));
    expect(by.get(S(1))!.bookLabel).toBe("বুক ১");
    expect(by.get(S(6))!.targets).toEqual([{ key: "__total", label: "মোট", maxMarks: 100 }]);
    expect(by.get(S(6))!.listReason).toBe("NO_ARABIC_GROUP");
  });
  test("saveScriptCheck checks against the student's own questions", async () => {
    const b = batch();
    markRow(1, fullParts("BOOK1"));
    markRow(2, fullParts("BOOK2"));
    const ticks = (code: keyof typeof SET) => keysOf(code).map((key) => ({ key, ok: true }));
    await CK.saveScriptCheck(b._id.toString(), S(1), { items: ticks("BOOK1") }, TEACHER);
    await CK.saveScriptCheck(b._id.toString(), S(2), { items: ticks("BOOK2") }, TEACHER);
    // Book 1's questions for a Book 2 student: refused
    await expect(CK.saveScriptCheck(b._id.toString(), S(2), { items: ticks("BOOK1") }, TEACHER)).rejects.toThrow();
    // a cross is validated against that student's own maximum
    const first = SET.BOOK2.questions[0];
    const items = ticks("BOOK2").map((i) => (i.key === first.key ? { key: i.key, ok: false, mark: first.max + 1 } : i));
    await expect(CK.saveScriptCheck(b._id.toString(), S(2), { items }, TEACHER)).rejects.toThrow();
  });
  test("a student with no group is checked as one total", async () => {
    const b = batch();
    markRow(6, [], 55);
    await CK.saveScriptCheck(b._id.toString(), S(6), { items: [{ key: "__total", ok: true }] }, TEACHER);
    expect(mockMarks[0].checks).toHaveLength(1);
  });
});
