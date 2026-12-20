/**
 * MK-4 — 2nd / 3rd check: ✓/✗ validation, differences that never change the mark, Office's decisions,
 * submit for rounds 2/3, and the tabulation gate with and without script batches.
 */
interface Row { _id: { toString(): string }; [k: string]: unknown }
const mockBatches: Row[] = [];
const mockPapers: Row[] = [];
const mockExams: Row[] = [];
const mockMarks: Row[] = [];
const mockEvents: Row[] = [];
const mockUsers: Row[] = [];
const mockStudents: Row[] = [];
const mockYears: Row[] = [];
const mockClasses: Row[] = [];
const mockDrafts: Row[] = [];
const mockAudits: Array<Record<string, unknown>> = [];
const mockNotes: Array<Record<string, unknown>> = [];
const mockDuties: Array<Record<string, unknown>> = [];
let mockSeq = 0;
let mockDutyClash = false;
let mockQuestionList: { questions: Array<{ key: string; label: string; maxMarks: number }>; reason: string | null; draftId: string | null } = {
  questions: [],
  reason: "NO_DRAFT",
  draftId: null,
};

const idOf = (rv: unknown) =>
  rv && typeof rv === "object" && !Array.isArray(rv) && !(rv instanceof Date)
    ? (rv as { toString(): string }).toString()
    : rv;
function matchVal(rv: unknown, cond: unknown): boolean {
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
      const p = Promise.resolve(hits) as Promise<Row[]> & { sort: () => Promise<Row[]> };
      p.sort = () => Promise.resolve(hits);
      return p;
    },
    findOne: (q: Record<string, unknown> = {}) => Promise.resolve(store.find((r) => matches(r, q)) ?? null),
    findById: (id: unknown) => Promise.resolve(store.find((r) => r._id.toString() === idOf(id)) ?? null),
  };
}

jest.mock("../modules/exams/models/ExamScriptBatch", () => ({
  ExamScriptBatch: makeModel(mockBatches, "sb"),
  SCRIPT_BATCH_OPEN: ["ISSUED", "ACCEPTED", "SUBMITTED", "RETURNED"],
}));
jest.mock("../modules/exams/models/ExamPaper", () => ({ ExamPaper: makeModel(mockPapers, "pp") }));
jest.mock("../modules/exams/models/Exam", () => ({ Exam: makeModel(mockExams, "ex") }));
jest.mock("../modules/exams/models/ExamMark", () => ({ ExamMark: makeModel(mockMarks, "mk"), MARK_SOURCES: ["MANUAL", "CT_PULL"] }));
jest.mock("../modules/exams/models/ExamCustodyEvent", () => ({ ExamCustodyEvent: makeModel(mockEvents, "cu") }));
jest.mock("../modules/foundation/models/User", () => ({ User: makeModel(mockUsers, "us") }));
jest.mock("../modules/foundation/models/Student", () => ({ Student: makeModel(mockStudents, "st") }));
jest.mock("../modules/foundation/models/AcademicYear", () => ({ AcademicYear: makeModel(mockYears, "ay") }));
jest.mock("../modules/foundation/models/Class", () => ({ Class: makeModel(mockClasses, "cl") }));
jest.mock("../modules/exam-papers/models/ExamPaperDraft", () => ({ ExamPaperDraft: makeModel(mockDrafts, "dr") }));
jest.mock("../modules/exams/services/ExamPaperQuestionService", () => ({
  questionsForPaper: () => Promise.resolve(mockQuestionList),
  questionListsFor: () => {
    const list = mockQuestionList;
    return Promise.resolve({ perStudent: false, paper: list, forStudent: () => list, keys: () => list.questions.map((q: { key: string }) => q.key) });
  },
  questionsForStudent: () => Promise.resolve(mockQuestionList),
  scaleFromQuestionPaper: () => Promise.resolve(null),
}));
jest.mock("../modules/foundation/models/Section", () => ({ Section: makeModel([], "sc") }));
jest.mock("../modules/platform/services/AuditService", () => ({
  writeAudit: (p: Record<string, unknown>) => { mockAudits.push(p); return Promise.resolve(); },
}));
jest.mock("../modules/notifications/services/NotificationService", () => ({
  emit: (p: Record<string, unknown>) => { mockNotes.push(p); return Promise.resolve(); },
}));
jest.mock("../modules/access-control/services/holders", () => ({ holdersOf: () => Promise.resolve([]) }));
jest.mock("../modules/exams/services/ExamAssignmentService", () => ({
  assignExamDuty: (input: Record<string, unknown>) => {
    if (mockDutyClash) throw new (jest.requireActual("../modules/exams/services/ExamService").ExamError)("clash");
    mockDuties.push(input);
    return Promise.resolve({});
  },
}));

import * as BS from "../modules/exams/services/ExamScriptBatchService";
import { acknowledgeHandover, cancelHandover } from "../modules/exams/services/ExamCustodyService";
import { ExamError } from "../modules/exams/services/ExamService";
import * as CK from "../modules/exams/services/ExamCheckService";
import { tabulationReadiness, tabulatePaper } from "../modules/exams/services/ExamRecheckService";
import { validateCheck, differencesOf, applyFigure, checkTargets } from "../modules/exams/examChecks";

const OFFICE = "0000000000000000000000a1";
const T1 = "0000000000000000000000b1";
const T2 = "0000000000000000000000b2";
const T3 = "0000000000000000000000b3";
const EXAM = "0000000000000000000000d1";
const PAPER = "0000000000000000000000c1";
const CLASS = "0000000000000000000000e1";
const S = (n: number) => `00000000000000000000f0${String(n).padStart(2, "0")}`;

beforeEach(() => {
  [mockBatches, mockPapers, mockExams, mockMarks, mockEvents, mockUsers, mockStudents, mockYears, mockClasses, mockDrafts]
    .forEach((s) => (s.length = 0));
  mockAudits.length = 0;
  mockNotes.length = 0;
  mockDuties.length = 0;
  mockSeq = 0;
  mockDutyClash = false;
  mockQuestionList = {
    questions: [
      { key: "q1", label: "১", maxMarks: 30 },
      { key: "q2", label: "২", maxMarks: 70 },
    ],
    reason: null,
    draftId: null,
  };
  mockExams.push({ _id: { toString: () => EXAM }, academicYearId: "ay-x", term: "ANNUAL" });
  mockPapers.push({
    _id: { toString: () => PAPER },
    examId: { toString: () => EXAM },
    classId: { toString: () => CLASS },
    subject: "BAN",
    paperFullMarks: 100,
    components: [{ component: "FINAL", maxMarks: 80 }],
  });
  for (const id of [OFFICE, T1, T2, T3]) mockUsers.push({ _id: { toString: () => id }, name: id });
  for (let i = 1; i <= 12; i++) {
    mockStudents.push({ _id: { toString: () => S(i) }, classId: { toString: () => CLASS }, active: true, schoolId: String(i), name: `S${i}` });
  }
});

const mk = async (round: number, teacher: string, students: number[]): Promise<Row> =>
  (await BS.createScriptBatch(
    { paperId: PAPER, round, teacherUserId: teacher, studentIds: students.map(S) },
    OFFICE,
  )) as unknown as Row;

/** Walk a round-1 batch to SUBMITTED the way MK-3 will. */
const submit = (b: Row) => { b.status = "SUBMITTED"; };


// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const P1 = [{ key: "q1", mark: 20 }, { key: "q2", mark: 50 }];

/** A first-check mark row (has save(), like a real document), entered after the batch was issued. */
const markRow = (n: number, over: Record<string, unknown> = {}): Row => {
  const row: Row = {
    _id: { toString: () => `m-${n}-${mockMarks.length}` },
    paperId: { toString: () => PAPER },
    studentId: { toString: () => S(n) },
    component: "FINAL",
    status: "PRESENT",
    rawMark: 70,
    parts: P1.map((p) => ({ ...p })),
    enteredAt: new Date(Date.now() + 1000),
    ...over,
  };
  row.save = () => Promise.resolve(row);
  mockMarks.push(row);
  return row;
};

/** Round 1 by T1 for the given students: accepted, marks saved, submitted. */
const round1 = async (students: number[], over: Record<string, unknown> = {}): Promise<Row> => {
  const b = await mk(1, T1, students);
  await BS.acceptScriptBatch(b._id.toString(), students.length, null, T1);
  for (const n of students) markRow(n, over);
  await BS.submitScriptBatch(b._id.toString(), T1);
  return b;
};

/** Round 2 by T2, accepted. */
const round2 = async (students: number[]): Promise<Row> => {
  const b = await mk(2, T2, students);
  await BS.acceptScriptBatch(b._id.toString(), students.length, null, T2);
  return b;
};

const ticks = [{ key: "q1", ok: true }, { key: "q2", ok: true }];
const save = (batch: Row, n: number, input: { absentOk?: boolean | null; items: Array<{ key: string; ok: boolean; mark?: number | null }> }, by = T2) =>
  CK.saveScriptCheck(batch._id.toString(), S(n), input, by);
const markOf = (n: number): Row => mockMarks.find((m) => String(m.studentId) === S(n)) as Row;

// ---------------------------------------------------------------------------
// pure rules
// ---------------------------------------------------------------------------

describe("validateCheck (pure)", () => {
  const targets = checkTargets([{ key: "q1", label: "১", maxMarks: 30 }, { key: "q2", label: "২", maxMarks: 70 }], 100);
  const first = { status: "PRESENT", rawMark: 70, parts: P1 };

  test("all ticks are valid; a cross needs a whole or half number within the max and different from the figure", () => {
    expect(validateCheck({ items: ticks }, first, targets).items).toEqual([{ key: "q1", ok: true }, { key: "q2", ok: true }]);
    expect(validateCheck({ items: [{ key: "q1", ok: false, mark: 25 }, { key: "q2", ok: true }] }, first, targets).items[0])
      .toEqual({ key: "q1", ok: false, mark: 25 });
    expect(validateCheck({ items: [{ key: "q1", ok: false, mark: 24.5 }, { key: "q2", ok: true }] }, first, targets).items[0])
      .toEqual({ key: "q1", ok: false, mark: 24.5 }); // a half mark is fine
    expect(() => validateCheck({ items: [{ key: "q1", ok: false }, { key: "q2", ok: true }] }, first, targets)).toThrow(); // no number
    expect(() => validateCheck({ items: [{ key: "q1", ok: false, mark: 31 }, { key: "q2", ok: true }] }, first, targets)).toThrow(); // > max
    expect(() => validateCheck({ items: [{ key: "q1", ok: false, mark: 2.3 }, { key: "q2", ok: true }] }, first, targets)).toThrow(/পূর্ণ বা আধা নম্বর/);
    expect(() => validateCheck({ items: [{ key: "q1", ok: false, mark: -1 }, { key: "q2", ok: true }] }, first, targets)).toThrow();
    expect(() => validateCheck({ items: [{ key: "q1", ok: false, mark: 20 }, { key: "q2", ok: true }] }, first, targets)).toThrow(/✓/); // same number
  });

  test("every question exactly once; no foreign key", () => {
    expect(() => validateCheck({ items: [{ key: "q1", ok: true }] }, first, targets)).toThrow();
    expect(() => validateCheck({ items: [...ticks, { key: "q1", ok: true }] }, first, targets)).toThrow();
    expect(() => validateCheck({ items: [{ key: "q1", ok: true }, { key: "zz", ok: true }] }, first, targets)).toThrow();
  });

  test("a present student takes no absentOk; an absent one needs it", () => {
    expect(() => validateCheck({ absentOk: true, items: ticks }, first, targets)).toThrow();
    const absent = { status: "ABSENT" };
    expect(() => validateCheck({ items: [] }, absent, targets)).toThrow();
    expect(validateCheck({ absentOk: true, items: [] }, absent, targets)).toEqual({ absentOk: true, items: [] });
    expect(() => validateCheck({ absentOk: true, items: ticks }, absent, targets)).toThrow(); // marks make no sense when absent is right
    expect(() => validateCheck({ absentOk: false, items: ticks }, absent, targets)).toThrow(); // ✗ needs the marks
    expect(
      validateCheck({ absentOk: false, items: [{ key: "q1", ok: false, mark: 10 }, { key: "q2", ok: false, mark: 40.5 }] }, absent, targets).absentOk,
    ).toBe(false);
  });

  test("a paper without a question list is checked as one total box", () => {
    const tb = checkTargets([], 100);
    expect(tb).toEqual([{ key: "__total", label: "মোট", maxMarks: 100 }]);
    expect(validateCheck({ items: [{ key: "__total", ok: false, mark: 64 }] }, { status: "PRESENT", rawMark: 70 }, tb).items[0].mark).toBe(64);
    expect(validateCheck({ items: [{ key: "__total", ok: false, mark: 64.5 }] }, { status: "PRESENT", rawMark: 70 }, tb).items[0].mark).toBe(64.5);
    expect(() => validateCheck({ items: [{ key: "__total", ok: false, mark: 101 }] }, { status: "PRESENT", rawMark: 70 }, tb)).toThrow();
  });

  test("applyFigure replaces one part and re-sums (halves included); the total box has no parts", () => {
    expect(applyFigure(P1, "q1", 25)).toEqual({ parts: [{ key: "q1", mark: 25 }, { key: "q2", mark: 50 }], rawMark: 75 });
    expect(applyFigure(P1, "q1", 24.5).rawMark).toBe(74.5);
    expect(applyFigure([], "__total", 64)).toEqual({ parts: [], rawMark: 64 });
  });

  test("differencesOf: only handed-in checks count; a decision after the cross closes it, a later cross re-opens it", () => {
    const t0 = new Date(1000), t1 = new Date(2000), t2 = new Date(3000);
    const mark = {
      status: "PRESENT", rawMark: 70, parts: P1,
      checks: [{ round: 2, byUserId: "x", at: t0, items: [{ key: "q1", ok: false, mark: 25 }, { key: "q2", ok: true }] }],
      decisions: [] as Array<{ key: string; mark?: number; prevMark?: number; byUserId: unknown; at: Date }>,
    };
    expect(differencesOf("s", mark, new Map())).toEqual([]); // batch not handed in
    const open = differencesOf("s", mark, new Map([["2:s", t0]]));
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ key: "q1", firstMark: 20, open: true });
    mark.decisions.push({ key: "q1", mark: 25, prevMark: 20, byUserId: "o", at: t1 });
    expect(differencesOf("s", mark, new Map([["2:s", t0]]))[0]).toMatchObject({ open: false, decidedMark: 25, firstMark: 20 });
    mark.checks.push({ round: 3, byUserId: "y", at: t2, items: [{ key: "q1", ok: false, mark: 22 }, { key: "q2", ok: true }] });
    expect(differencesOf("s", mark, new Map([["2:s", t0], ["3:s", t2]]))[0].open).toBe(true);
  });

  test("a check is as new as the later of its save and its batch hand-in: a decision made in between does not cover it", () => {
    const t0 = new Date(1000), tDecision = new Date(2000), tSubmitted = new Date(3000);
    const mark = {
      status: "PRESENT", rawMark: 70, parts: P1,
      checks: [{ round: 3, byUserId: "y", at: t0, items: [{ key: "q1", ok: false, mark: 22 }, { key: "q2", ok: true }] }],
      decisions: [{ key: "q1", mark: 25, prevMark: 20, byUserId: "o", at: tDecision }],
    };
    expect(differencesOf("s", mark, new Map([["3:s", tSubmitted]]))[0].open).toBe(true);
    expect(differencesOf("s", mark, new Map([["3:s", t0]]))[0].open).toBe(false);
  });

  test("standing figure, agreeing rounds and dismissals are reported", () => {
    const mark = {
      status: "PRESENT", rawMark: 75, parts: [{ key: "q1", mark: 25 }, { key: "q2", mark: 50 }],
      checks: [
        { round: 2, byUserId: "x", at: new Date(1000), items: [{ key: "q1", ok: false, mark: 25 }, { key: "q2", ok: true }] },
        { round: 3, byUserId: "y", at: new Date(3000), items: [{ key: "q1", ok: true }, { key: "q2", ok: true }] },
      ],
      decisions: [{ key: "q1", mark: 25, prevMark: 20, byUserId: "o", at: new Date(2000) }],
    };
    const d = differencesOf("s", mark, new Map([["2:s", new Date(1500)], ["3:s", new Date(3500)]]))[0];
    expect(d).toMatchObject({ firstMark: 20, standingMark: 25, agreeRounds: [3], open: false, dismissed: false });
    const dis = differencesOf("s", { ...mark, decisions: [{ key: "q1", byUserId: "o", at: new Date(2000) }] }, new Map([["2:s", new Date(1500)]]))[0];
    expect(dis).toMatchObject({ dismissed: true, open: false });
  });
});

// ---------------------------------------------------------------------------
// saving a check
// ---------------------------------------------------------------------------

describe("saveScriptCheck", () => {
  test("a ✓ / ✗ check is stored on the mark and NEVER changes the mark", async () => {
    await round1([1]);
    const r2 = await round2([1]);
    await save(r2, 1, { items: [{ key: "q1", ok: false, mark: 25 }, { key: "q2", ok: true }] });
    const m = markOf(1);
    expect(m.rawMark).toBe(70);
    expect(m.parts).toEqual(P1);
    expect((m.checks as Array<Record<string, unknown>>)).toHaveLength(1);
    expect((m.checks as Array<Record<string, unknown>>)[0]).toMatchObject({ round: 2, items: [{ key: "q1", ok: false, mark: 25 }, { key: "q2", ok: true }] });
    expect(mockAudits.some((a) => a.eventKind === "EXAM_SCRIPT_CHECK_SAVED")).toBe(true);
  });

  test("a half-mark cross is stored; 2.3 is refused with the half-mark rule", async () => {
    await round1([1]);
    const r2 = await round2([1]);
    await expect(save(r2, 1, { items: [{ key: "q1", ok: false, mark: 2.3 }, { key: "q2", ok: true }] })).rejects.toThrow(/পূর্ণ বা আধা নম্বর/);
    await save(r2, 1, { items: [{ key: "q1", ok: false, mark: 24.5 }, { key: "q2", ok: true }] });
    expect((markOf(1).checks as Array<{ items: Array<{ mark?: number }> }>)[0].items[0].mark).toBe(24.5);
  });

  test("one check per round per student: saving again replaces it while the batch is ACCEPTED", async () => {
    await round1([1]);
    const r2 = await round2([1]);
    await save(r2, 1, { items: [{ key: "q1", ok: false, mark: 25 }, { key: "q2", ok: true }] });
    await save(r2, 1, { items: ticks });
    const checks = markOf(1).checks as Array<{ items: Array<{ ok: boolean }> }>;
    expect(checks).toHaveLength(1);
    expect(checks[0].items.every((i) => i.ok)).toBe(true);
  });

  test("refused: batch not accepted, someone else's batch, a student outside it, round 1, after submit", async () => {
    await round1([1, 2]);
    const r2 = await mk(2, T2, [1]);
    await expect(save(r2, 1, { items: ticks })).rejects.toThrow(ExamError); // ISSUED
    await BS.acceptScriptBatch(r2._id.toString(), 1, null, T2);
    await expect(save(r2, 1, { items: ticks }, T3)).rejects.toThrow(ExamError); // not T3's
    await expect(save(r2, 2, { items: ticks })).rejects.toThrow(ExamError); // 2 is not in this batch
    await save(r2, 1, { items: ticks });
    await BS.submitScriptBatch(r2._id.toString(), T2);
    await expect(save(r2, 1, { items: ticks })).rejects.toThrow(ExamError); // submitted
    const r1b = mockBatches[0];
    await expect(CK.saveScriptCheck(r1b._id.toString(), S(1), { items: ticks }, T1)).rejects.toThrow(ExamError); // round 1
  });

  test("a student whose first check has no mark cannot be checked", async () => {
    const b1 = await mk(1, T1, [1]);
    submit(b1); // forced: no mark saved
    const r2 = await round2([1]);
    await expect(save(r2, 1, { items: ticks })).rejects.toThrow(/নম্বরই নেই/);
  });

  test("a total-box paper is checked with one ✓/✗", async () => {
    mockQuestionList = { questions: [], reason: "NO_DRAFT", draftId: null };
    await round1([1], { parts: undefined });
    const r2 = await round2([1]);
    await save(r2, 1, { items: [{ key: "__total", ok: false, mark: 64 }] });
    expect((markOf(1).checks as Array<{ items: unknown[] }>)[0].items).toEqual([{ key: "__total", ok: false, mark: 64 }]);
    const sheet = await CK.checkSheet(r2._id.toString(), T2, false);
    expect(sheet.totalBox).toBe(true);
    expect(sheet.students[0].figures).toEqual([{ key: "__total", mark: 70 }]);
  });
});

describe("checkSheet", () => {
  test("shows the standing figures, a round-3 checker sees round 2, the teacher sees their own check", async () => {
    await round1([1]);
    const r2 = await round2([1]);
    await save(r2, 1, { items: [{ key: "q1", ok: false, mark: 25 }, { key: "q2", ok: true }] });
    const s2 = await CK.checkSheet(r2._id.toString(), T2, false);
    expect(s2.students[0].figures).toEqual(P1);
    expect(s2.students[0].mine?.items[0]).toEqual({ key: "q1", ok: false, mark: 25 });
    expect(s2.students[0].earlier).toEqual([]);
    await BS.submitScriptBatch(r2._id.toString(), T2);
    const r3 = await mk(3, T3, [1]);
    await BS.acceptScriptBatch(r3._id.toString(), 1, null, T3);
    const s3 = await CK.checkSheet(r3._id.toString(), T3, false);
    expect(s3.students[0].earlier).toHaveLength(1);
    expect(s3.students[0].earlier[0]).toMatchObject({ round: 2 });
    await expect(CK.checkSheet(r3._id.toString(), T1, false)).rejects.toThrow(ExamError); // not their batch
    await expect(CK.checkSheet(r3._id.toString(), OFFICE, true)).resolves.toBeTruthy(); // a manager may read
  });

  test("not before the teacher accepted; not for a round-1 batch", async () => {
    const b1 = await round1([1]);
    const r2 = await mk(2, T2, [1]);
    await expect(CK.checkSheet(r2._id.toString(), T2, false)).rejects.toThrow(ExamError);
    await expect(CK.checkSheet(b1._id.toString(), OFFICE, true)).rejects.toThrow(ExamError);
  });
});

// ---------------------------------------------------------------------------
// submit / return for rounds 2 and 3
// ---------------------------------------------------------------------------

describe("submit and return, rounds 2/3", () => {
  test("refused until every student has a saved check; then SUBMITTED, Office told how many ✗", async () => {
    await round1([1, 2]);
    const r2 = await round2([1, 2]);
    await save(r2, 1, { items: [{ key: "q1", ok: false, mark: 25 }, { key: "q2", ok: true }] });
    await expect(BS.submitScriptBatch(r2._id.toString(), T2)).rejects.toThrow(ExamError);
    expect(r2.status).toBe("ACCEPTED");
    await save(r2, 2, { items: ticks });
    mockNotes.length = 0;
    await BS.submitScriptBatch(r2._id.toString(), T2);
    expect(r2.status).toBe("SUBMITTED");
    const note = mockNotes.find((n) => n.kind === "SCHOOL_NOTICE");
    expect(note).toMatchObject({ recipientUserId: OFFICE, refs: { screenTarget: "ExamsTab/ExamScriptBatches" } });
    expect(String(note?.bodyBn)).toContain("পার্থক্য");
  });

  test("a check saved before the batch was issued does not count", async () => {
    await round1([1]);
    const m = markOf(1);
    m.checks = [{ round: 2, byUserId: { toString: () => T2 }, at: new Date(Date.now() - 60_000), items: [{ key: "q1", ok: true }, { key: "q2", ok: true }] }];
    const r2 = await round2([1]);
    await expect(BS.submitScriptBatch(r2._id.toString(), T2)).rejects.toThrow(ExamError);
  });

  test("the scripts go back as RECHECK_RETURN and Office receiving closes the batch", async () => {
    await round1([1]);
    const r2 = await round2([1]);
    await save(r2, 1, { items: ticks });
    await BS.submitScriptBatch(r2._id.toString(), T2);
    await BS.returnScriptBatch(r2._id.toString(), 1, T2);
    expect(mockEvents[mockEvents.length - 1]).toMatchObject({ stage: "RECHECK_RETURN", declaredCount: 1 });
    await BS.receiveScriptBatch(r2._id.toString(), 1, null, OFFICE);
    expect(r2.status).toBe("RETURNED");
  });

  test("round 3 needs round 2 handed in; its teacher is neither earlier teacher; it is submitted like round 2", async () => {
    await round1([1]);
    const r2 = await round2([1]);
    await expect(mk(3, T3, [1])).rejects.toThrow(ExamError); // round 2 not submitted
    await save(r2, 1, { items: [{ key: "q1", ok: false, mark: 25 }, { key: "q2", ok: true }] });
    await BS.submitScriptBatch(r2._id.toString(), T2);
    await expect(mk(3, T1, [1])).rejects.toThrow(ExamError);
    await expect(mk(3, T2, [1])).rejects.toThrow(ExamError);
    const r3 = await mk(3, T3, [1]);
    expect(mockEvents[mockEvents.length - 1]).toMatchObject({ stage: "RECHECK_ISSUE" });
    await BS.acceptScriptBatch(r3._id.toString(), 1, null, T3);
    await save(r3, 1, { items: [{ key: "q1", ok: false, mark: 22 }, { key: "q2", ok: true }] }, T3);
    await BS.submitScriptBatch(r3._id.toString(), T3);
    expect(r3.status).toBe("SUBMITTED");
    expect(markOf(1).checks).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// differences and decisions
// ---------------------------------------------------------------------------

describe("differences and decisions", () => {
  const withCross = async (): Promise<Row> => {
    await round1([1]);
    const r2 = await round2([1]);
    await save(r2, 1, { items: [{ key: "q1", ok: false, mark: 25 }, { key: "q2", ok: true }] });
    return r2;
  };

  test("a ✗ is listed only once its batch is handed in, with both numbers; the mark stays", async () => {
    const r2 = await withCross();
    expect(await CK.differencesForPaper(PAPER)).toEqual([]); // still ACCEPTED
    await BS.submitScriptBatch(r2._id.toString(), T2);
    const d = await CK.differencesForPaper(PAPER);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ studentId: S(1), key: "q1", firstMark: 20, open: true });
    expect(d[0].checks).toEqual([expect.objectContaining({ round: 2, mark: 25 })]);
    expect(markOf(1).rawMark).toBe(70);
  });

  test("exam-wide list: every paper's differences, with who did the 1st check and who made each cross", async () => {
    const r2 = await withCross();
    await BS.submitScriptBatch(r2._id.toString(), T2);
    const g = await CK.differencesForExam(EXAM);
    expect(g).toHaveLength(1);
    expect(g[0].paper._id.toString()).toBe(PAPER);
    expect(g[0].diffs[0]).toMatchObject({ studentId: S(1), key: "q1", open: true, decidedByUserId: null });
    expect(g[0].diffs[0].checks).toEqual([expect.objectContaining({ round: 2, mark: 25, byUserId: T2 })]);
    expect(g[0].firstByUserId.get(S(1))).toBe(T1);
    await CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 25 }, OFFICE);
    const after = await CK.differencesForExam(EXAM);
    expect(after[0].diffs[0]).toMatchObject({ open: false, decidedByUserId: OFFICE });
  });

  test("exam-wide list: an exam with no difference is empty; another exam's papers are not mixed in", async () => {
    await round1([1]);
    expect(await CK.differencesForExam(EXAM)).toEqual([]);
    expect(await CK.differencesForExam("0000000000000000000000d9")).toEqual([]);
  });

  test("decide: the part and rawMark change, the decision is stored, the old figures go to the audit row", async () => {
    const r2 = await withCross();
    await BS.submitScriptBatch(r2._id.toString(), T2);
    await CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 25, note: "দেখে নিয়েছি" }, OFFICE);
    const m = markOf(1);
    expect(m.rawMark).toBe(75);
    expect(m.parts).toEqual([{ key: "q1", mark: 25 }, { key: "q2", mark: 50 }]);
    expect((m.decisions as Array<Record<string, unknown>>)[0]).toMatchObject({ key: "q1", mark: 25, prevMark: 20, note: "দেখে নিয়েছি" });
    expect(String((m.decisions as Array<{ byUserId: unknown }>)[0].byUserId)).toBe(OFFICE);
    const audit = mockAudits.find((a) => a.eventKind === "EXAM_DIFFERENCE_DECIDED");
    expect(audit?.meta).toMatchObject({ before: { rawMark: 70, parts: P1 }, after: { rawMark: 75 } });
    const d = await CK.differencesForPaper(PAPER);
    expect(d[0]).toMatchObject({ open: false, decidedMark: 25, firstMark: 20 });
    await expect(CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 20 }, OFFICE)).rejects.toThrow(ExamError); // already decided
  });

  test("a half-mark decision re-sums to a .5 total; 2.3 is refused", async () => {
    const r2 = await withCross();
    await BS.submitScriptBatch(r2._id.toString(), T2);
    await expect(CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 24.3 }, OFFICE)).rejects.toThrow(/পূর্ণ বা আধা নম্বর/);
    await CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 24.5 }, OFFICE);
    expect(markOf(1).rawMark).toBe(74.5);
  });

  test("Office may keep the 1st-check number; out-of-range / non-differences are refused", async () => {
    const r2 = await withCross();
    await BS.submitScriptBatch(r2._id.toString(), T2);
    await expect(CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 31 }, OFFICE)).rejects.toThrow(ExamError);
    await expect(CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q2", mark: 50 }, OFFICE)).rejects.toThrow(ExamError); // no ✗ on q2
    await expect(CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1" }, OFFICE)).rejects.toThrow(ExamError); // no number
    await CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 20 }, OFFICE); // keep the first
    expect(markOf(1).rawMark).toBe(70);
    expect((await CK.differencesForPaper(PAPER))[0].open).toBe(false);
  });

  test("a decision on a still-ACCEPTED batch is refused (the difference does not exist yet)", async () => {
    await withCross();
    await expect(CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 25 }, OFFICE)).rejects.toThrow(ExamError);
  });

  test("a round-3 cross re-opens a decided difference", async () => {
    const r2 = await withCross();
    await BS.submitScriptBatch(r2._id.toString(), T2);
    await CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 25 }, OFFICE);
    const r3 = await mk(3, T3, [1]);
    await BS.acceptScriptBatch(r3._id.toString(), 1, null, T3);
    await new Promise((r) => setTimeout(r, 5));
    await save(r3, 1, { items: [{ key: "q1", ok: false, mark: 22 }, { key: "q2", ok: true }] }, T3);
    await BS.submitScriptBatch(r3._id.toString(), T3);
    const d = (await CK.differencesForPaper(PAPER))[0];
    expect(d.open).toBe(true);
    expect(d.firstMark).toBe(20); // the original figure stays visible
    expect(d.checks.map((c) => c.round)).toEqual([2, 3]);
    await CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 22 }, OFFICE);
    expect(markOf(1).rawMark).toBe(72);
  });

  test("a tabulated paper takes no decision", async () => {
    const r2 = await withCross();
    await BS.submitScriptBatch(r2._id.toString(), T2);
    mockPapers[0].tabulatedAt = new Date();
    await expect(CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 25 }, OFFICE)).rejects.toThrow(ExamError);
  });

  test("total-box paper: the decision sets rawMark directly", async () => {
    mockQuestionList = { questions: [], reason: "NO_DRAFT", draftId: null };
    await round1([1], { parts: undefined });
    const r2 = await round2([1]);
    await save(r2, 1, { items: [{ key: "__total", ok: false, mark: 64 }] });
    await BS.submitScriptBatch(r2._id.toString(), T2);
    await CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "__total", mark: 64 }, OFFICE);
    expect(markOf(1).rawMark).toBe(64);
    expect(markOf(1).parts).toEqual([]);
  });
});

describe("absent students", () => {
  const absentFlow = async (absentOk: boolean): Promise<Row> => {
    const b = await mk(1, T1, [1]);
    await BS.acceptScriptBatch(b._id.toString(), 1, null, T1);
    markRow(1, { status: "ABSENT", rawMark: undefined, parts: undefined });
    await BS.submitScriptBatch(b._id.toString(), T1);
    const r2 = await round2([1]);
    await save(
      r2, 1,
      absentOk ? { absentOk: true, items: [] } : { absentOk: false, items: [{ key: "q1", ok: false, mark: 18 }, { key: "q2", ok: false, mark: 44.5 }] },
    );
    await BS.submitScriptBatch(r2._id.toString(), T2);
    return r2;
  };

  test("✓ absent: no difference", async () => {
    await absentFlow(true);
    expect(await CK.differencesForPaper(PAPER)).toEqual([]);
  });

  test("✗ absent (the student sat): a difference; mark stays ABSENT until Office decides", async () => {
    await absentFlow(false);
    const d = await CK.differencesForPaper(PAPER);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ key: "__absent", open: true });
    expect(markOf(1).status).toBe("ABSENT");
  });

  test("Office: the student sat → PRESENT with the checker's marks (halves kept); or keeps ABSENT", async () => {
    await absentFlow(false);
    await expect(CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "__absent" }, OFFICE)).rejects.toThrow(ExamError); // must say which
    await CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "__absent", present: true }, OFFICE);
    expect(markOf(1)).toMatchObject({ status: "PRESENT", rawMark: 62.5, parts: [{ key: "q1", mark: 18 }, { key: "q2", mark: 44.5 }] });
    expect((await CK.differencesForPaper(PAPER)).every((d) => !d.open)).toBe(true);
  });

  test("Office keeps the student absent", async () => {
    await absentFlow(false);
    await CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "__absent", present: false, note: "খাতা নেই" }, OFFICE);
    expect(markOf(1).status).toBe("ABSENT");
    const d = (await CK.differencesForPaper(PAPER))[0];
    expect(d).toMatchObject({ open: false, decidedKeptAbsent: true });
  });
});

// ---------------------------------------------------------------------------
// the tabulation gate
// ---------------------------------------------------------------------------

describe("tabulation gate", () => {
  test("a paper without batches has no script-check blockers (the old rules apply)", async () => {
    markRow(1);
    expect(await CK.scriptCheckBlockers(PAPER)).toEqual([]);
    expect((await tabulationReadiness(PAPER)).scriptCheckBlockers).toEqual([]);
  });

  test("with batches every script needs a handed-in round-2 check", async () => {
    await round1([1, 2]);
    expect(await CK.scriptCheckBlockers(PAPER)).toEqual([expect.stringContaining("দ্বিতীয় চেক")]);
    const r2 = await round2([1]); // student 2 still has none
    await save(r2, 1, { items: ticks });
    expect((await CK.scriptCheckBlockers(PAPER))[0]).toContain("দ্বিতীয় চেক"); // batch not handed in
    await BS.submitScriptBatch(r2._id.toString(), T2);
    expect(await CK.scriptCheckBlockers(PAPER)).toEqual([expect.stringContaining("দ্বিতীয় চেক")]); // student 2
    const r2b = await round2([2]);
    await save(r2b, 2, { items: ticks });
    await BS.submitScriptBatch(r2b._id.toString(), T2);
    expect(await CK.scriptCheckBlockers(PAPER)).toEqual([]);
  });

  test("an undecided difference blocks; deciding it clears the block", async () => {
    await round1([1]);
    const r2 = await round2([1]);
    await save(r2, 1, { items: [{ key: "q1", ok: false, mark: 25 }, { key: "q2", ok: true }] });
    await BS.submitScriptBatch(r2._id.toString(), T2);
    expect(await CK.scriptCheckBlockers(PAPER)).toEqual([expect.stringContaining("সিদ্ধান্ত")]);
    await CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 25 }, OFFICE);
    expect(await CK.scriptCheckBlockers(PAPER)).toEqual([]);
  });

  test("an opened round-3 batch must be handed in", async () => {
    await round1([1]);
    const r2 = await round2([1]);
    await save(r2, 1, { items: ticks });
    await BS.submitScriptBatch(r2._id.toString(), T2);
    const r3 = await mk(3, T3, [1]);
    expect(await CK.scriptCheckBlockers(PAPER)).toEqual([expect.stringContaining("তৃতীয় চেক")]);
    await BS.acceptScriptBatch(r3._id.toString(), 1, null, T3);
    await save(r3, 1, { items: ticks }, T3);
    await BS.submitScriptBatch(r3._id.toString(), T3);
    expect(await CK.scriptCheckBlockers(PAPER)).toEqual([]);
  });

  test("a cancelled batch does not make a paper 'batched'", async () => {
    const b = await mk(1, T1, [1]);
    markRow(1, { enteredAt: new Date(0) });
    expect((await CK.scriptCheckBlockers(PAPER)).length).toBeGreaterThan(0);
    await BS.cancelScriptBatch(b._id.toString(), "x", OFFICE);
    expect(await CK.scriptCheckBlockers(PAPER)).toEqual([]);
  });

  test("readiness is not ready and tabulatePaper refuses while a script-check blocker stands", async () => {
    await round1([1]);
    mockStudents.length = 0;
    mockStudents.push({ _id: { toString: () => S(1) }, classId: { toString: () => CLASS }, active: true, schoolId: "1", name: "S1" });
    const r = await tabulationReadiness(PAPER);
    expect(r.ready).toBe(false);
    expect(r.scriptCheckBlockers[0]).toContain("দ্বিতীয় চেক");
    await expect(tabulatePaper(PAPER, OFFICE)).rejects.toThrow(ExamError);
    expect(mockPapers[0].tabulatedAt).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// MK-4 review fixes
// ---------------------------------------------------------------------------

describe("deciding while a later check is out (race)", () => {
  test("refused while a round-3 batch holding the student is ISSUED or ACCEPTED; allowed once it is handed in", async () => {
    await round1([1]);
    const r2 = await round2([1]);
    await save(r2, 1, { items: [{ key: "q1", ok: false, mark: 25 }, { key: "q2", ok: true }] });
    await BS.submitScriptBatch(r2._id.toString(), T2);
    const r3 = await mk(3, T3, [1]);
    await expect(CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 25 }, OFFICE)).rejects.toThrow(/৩য় চেক চলছে/);
    await BS.acceptScriptBatch(r3._id.toString(), 1, null, T3);
    await save(r3, 1, { items: [{ key: "q1", ok: false, mark: 22 }, { key: "q2", ok: true }] }, T3);
    await expect(CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 25 }, OFFICE)).rejects.toThrow(/৩য় চেক চলছে/);
    await BS.submitScriptBatch(r3._id.toString(), T3);
    await CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 22 }, OFFICE);
    expect(markOf(1).rawMark).toBe(72);
  });
});

describe("a decision never zeroes a total", () => {
  const withCross = async (): Promise<Row> => {
    await round1([1]);
    const r2 = await round2([1]);
    await save(r2, 1, { items: [{ key: "q1", ok: false, mark: 25 }, { key: "q2", ok: true }] });
    await BS.submitScriptBatch(r2._id.toString(), T2);
    return r2;
  };

  test("a PRESENT student whose first-check figures miss a question cannot be ticked", async () => {
    await round1([1]);
    markOf(1).parts = [{ key: "q1", mark: 20 }]; // q2 missing
    const r2 = await round2([1]);
    await expect(save(r2, 1, { items: ticks })).rejects.toThrow(/অসম্পূর্ণ/);
  });

  test("a total-only mark on a paper that has a question list cannot be ticked either", async () => {
    await round1([1]);
    markOf(1).parts = []; // total only
    const r2 = await round2([1]);
    await expect(save(r2, 1, { items: ticks })).rejects.toThrow(/অসম্পূর্ণ/);
  });

  test("deciding a question the mark no longer has is refused; dismissing with a note closes it, and the mark stays", async () => {
    await withCross();
    markOf(1).parts = [{ key: "q2", mark: 50 }]; // q1 vanished
    await expect(CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 25 }, OFFICE)).rejects.toThrow(/তালিকায় নেই/);
    await expect(CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", dismiss: true }, OFFICE)).rejects.toThrow(ExamError); // note needed
    await CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", dismiss: true, note: "প্রশ্ন বাদ" }, OFFICE);
    expect(markOf(1).rawMark).toBe(70);
    expect((await CK.differencesForPaper(PAPER))[0]).toMatchObject({ open: false, dismissed: true });
    expect(await CK.scriptCheckBlockers(PAPER)).toEqual([]);
  });

  test("a student switched to ABSENT meanwhile: a mark decision is refused, dismiss closes it", async () => {
    await withCross();
    const m = markOf(1);
    m.status = "ABSENT"; m.rawMark = undefined; m.parts = [];
    await expect(CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 25 }, OFFICE)).rejects.toThrow(ExamError);
    await CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", dismiss: true, note: "অনুপস্থিতই থাকবে" }, OFFICE);
    expect(markOf(1).status).toBe("ABSENT");
    expect(await CK.scriptCheckBlockers(PAPER)).toEqual([]);
  });

  test("a decision clears the old recheck resolved figure so the report card follows it", async () => {
    await withCross();
    Object.assign(markOf(1), { resolvedRawMark: 70, resolvedStatus: "PRESENT", resolvedBy: "x", resolvedAt: new Date() });
    await CK.decideDifference({ paperId: PAPER, studentId: S(1), key: "q1", mark: 25 }, OFFICE);
    expect(markOf(1).resolvedRawMark).toBeUndefined();
    expect(markOf(1).resolvedStatus).toBeUndefined();
    expect(markOf(1).rawMark).toBe(75);
  });

  test("paperHasBatches drives the old-recheck block (live batches only)", async () => {
    expect(await CK.paperHasBatches(PAPER)).toBe(false);
    const b = await mk(1, T1, [1]);
    expect(await CK.paperHasBatches(PAPER)).toBe(true);
    await BS.cancelScriptBatch(b._id.toString(), "x", OFFICE);
    expect(await CK.paperHasBatches(PAPER)).toBe(false);
  });
});

describe("the gate cannot block forever", () => {
  test("4a: only the active roster counts — a mark of a student who left is ignored", async () => {
    await round1([1]);
    const r2 = await round2([1]);
    await save(r2, 1, { items: ticks });
    await BS.submitScriptBatch(r2._id.toString(), T2);
    markRow(99); // not on the roster
    expect(await CK.scriptCheckBlockers(PAPER)).toEqual([]);
    mockStudents.find((st) => st.schoolId === "2")!.active = false;
    markRow(2); // an inactive student
    expect(await CK.scriptCheckBlockers(PAPER)).toEqual([]);
  });

  test("4b: an Office-entered first-check mark (no round-1 batch) can go straight to round 2", async () => {
    markRow(1, { enteredBy: { toString: () => OFFICE } });
    const r2 = await mk(2, T2, [1]);
    expect(r2.status).toBe("ISSUED");
    // but not by the person who typed it, and not without a mark
    markRow(2, { enteredBy: { toString: () => T3 } });
    await expect(mk(2, T3, [2])).rejects.toThrow(/তিনিই আবার/);
    await expect(mk(2, T2, [3])).rejects.toThrow(/প্রথম চেকের নম্বর/);
  });

  test("4b: with a round-1 batch the old rule still holds (it must be handed in first)", async () => {
    await mk(1, T1, [1]);
    markRow(1);
    await expect(mk(2, T2, [1])).rejects.toThrow(/প্রথম চেক জমা/);
  });

  describe("4c: Office hands in a stuck batch", () => {
    test("every student saved → SUBMITTED, audited as forced with the reason; round 2 too", async () => {
      await round1([1]);
      const r2 = await round2([1]);
      await save(r2, 1, { items: ticks });
      const r1b = await mk(1, T1, [2]);
      await BS.acceptScriptBatch(r1b._id.toString(), 1, null, T1);
      markRow(2);
      const out = await BS.forceSubmitScriptBatch(r1b._id.toString(), "শিক্ষক ছুটিতে", false, OFFICE);
      expect(out.status).toBe("SUBMITTED");
      const a = mockAudits.filter((x) => x.eventKind === "EXAM_SCRIPT_BATCH_SUBMITTED").pop();
      expect(a?.meta).toMatchObject({ forced: true, reason: "শিক্ষক ছুটিতে" });
      await BS.forceSubmitScriptBatch(r2._id.toString(), "ছুটি", false, OFFICE);
      expect(r2.status).toBe("SUBMITTED");
    });

    test("a reason is required; only ACCEPTED batches", async () => {
      const b = await mk(1, T1, [1]);
      await expect(BS.forceSubmitScriptBatch(b._id.toString(), "x", false, OFFICE)).rejects.toThrow(ExamError); // ISSUED
      await BS.acceptScriptBatch(b._id.toString(), 1, null, T1);
      markRow(1);
      await expect(BS.forceSubmitScriptBatch(b._id.toString(), "  ", false, OFFICE)).rejects.toThrow(ExamError);
      await BS.forceSubmitScriptBatch(b._id.toString(), "ok", false, OFFICE);
      await expect(BS.forceSubmitScriptBatch(b._id.toString(), "ok", false, OFFICE)).rejects.toThrow(ExamError);
    });

    test("unsaved students block it unless the manager leaves them out; they are then freed for another batch", async () => {
      const b = await mk(1, T1, [1, 2, 3]);
      await BS.acceptScriptBatch(b._id.toString(), 3, null, T1);
      markRow(1);
      await expect(BS.forceSubmitScriptBatch(b._id.toString(), "r", false, OFFICE)).rejects.toThrow(/অসংরক্ষিতদের বাদ/);
      expect(b.status).toBe("ACCEPTED");
      await BS.forceSubmitScriptBatch(b._id.toString(), "r", true, OFFICE);
      expect(b.status).toBe("SUBMITTED");
      expect((b.studentIds as unknown[]).map(String)).toEqual([S(1)]);
      await expect(mk(1, T2, [2, 3])).resolves.toBeTruthy();
    });

    test("nothing saved → refused (take the batch back instead)", async () => {
      const b = await mk(1, T1, [1, 2]);
      await BS.acceptScriptBatch(b._id.toString(), 2, null, T1);
      await expect(BS.forceSubmitScriptBatch(b._id.toString(), "r", true, OFFICE)).rejects.toThrow(ExamError);
      expect(b.status).toBe("ACCEPTED");
    });
  });
});
