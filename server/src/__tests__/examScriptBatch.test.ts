/**
 * MK-2 — script batches: the batch rules, the custody handover on create / accept, the cancel
 * guard, the mark-entry gate, and the script scale read from the question paper.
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
import { scaleFromQuestionPaper } from "../modules/exams/services/ExamPaperQuestionService";
import { writtenTotal, pickDraftForScale } from "../modules/exams/examPaperQuestions";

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
  mockExams.push({ _id: { toString: () => EXAM }, academicYearId: "ay-x", term: "ANNUAL" });
  mockPapers.push({
    _id: { toString: () => PAPER },
    examId: { toString: () => EXAM },
    classId: { toString: () => CLASS },
    subject: "BAN",
    paperFullMarks: 100,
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

describe("create", () => {
  test("rounds 2 and 3 are open (MK-4): round 2 / 3 with no earlier batch is refused by the round rules, not by a 'coming later' message", async () => {
    await expect(mk(2, T2, [1])).rejects.toThrow(/প্রথম চেকের নম্বর/);
    await expect(mk(3, T3, [1])).rejects.toThrow(/দ্বিতীয় চেক জমা/);
    expect(mockBatches).toHaveLength(0);
  });

  test("a batch cannot be given to the person giving it; no duty row, handover or batch is made", async () => {
    await expect(mk(1, OFFICE, [1])).rejects.toThrow(ExamError);
    expect(mockDuties).toHaveLength(0);
    expect(mockEvents).toHaveLength(0);
    expect(mockBatches).toHaveLength(0);
  });

  test("round 1 records a CHECK_ISSUE handover with the count, PENDING_ACK, and puts the teacher on the paper as CHECKER", async () => {
    const b = await mk(1, T1, [1, 2, 3]);
    expect(b.status).toBe("ISSUED");
    expect(mockEvents).toHaveLength(1);
    expect(mockEvents[0]).toMatchObject({ stage: "CHECK_ISSUE", itemKind: "ANSWER_SCRIPT", declaredCount: 3, status: "PENDING_ACK" });
    expect(String(mockEvents[0].toUserId)).toBe(T1);
    expect(b.issueCustodyEventId).toBe(mockEvents[0]._id);
    expect(mockDuties[0]).toMatchObject({ userId: T1, role: "CHECKER", paperId: PAPER });
    expect(mockNotes.some((n) => n.kind === "EXAM_CUSTODY_HANDOVER" && n.recipientUserId === T1)).toBe(true);
    expect(mockAudits.some((a) => a.eventKind === "EXAM_SCRIPT_BATCH_CREATED")).toBe(true);
  });

  test("one open batch per student per paper per round", async () => {
    await mk(1, T1, [1, 2, 3]);
    await expect(mk(1, T2, [3, 4])).rejects.toThrow(ExamError);
    await expect(mk(1, T2, [4, 5])).resolves.toBeTruthy();
  });

  test("a cancelled batch frees its students", async () => {
    const b = await mk(1, T1, [1, 2]);
    await BS.cancelScriptBatch(b._id.toString(), "wrong teacher", OFFICE);
    await expect(mk(1, T2, [1, 2])).resolves.toBeTruthy();
  });

  test("a student outside the paper's roster is refused; an empty list is refused", async () => {
    await expect(mk(1, T1, [99])).rejects.toThrow(ExamError);
    await expect(mk(1, T1, [])).rejects.toThrow(ExamError);
  });

  test("round 2 needs the student's round-1 batch SUBMITTED", async () => {
    const r1 = await mk(1, T1, [1, 2]);
    await expect(mk(2, T2, [1, 2])).rejects.toThrow(ExamError); // still ISSUED
    r1.status = "ACCEPTED";
    await expect(mk(2, T2, [1, 2])).rejects.toThrow(ExamError);
    submit(r1);
    await expect(mk(2, T2, [1, 2])).resolves.toBeTruthy();
    expect(mockEvents[mockEvents.length - 1]).toMatchObject({ stage: "RECHECK_ISSUE", declaredCount: 2 });
    expect(mockDuties[mockDuties.length - 1]).toMatchObject({ userId: T2, role: "RECHECKER" });
  });

  test("a student with no round-1 batch cannot go to round 2", async () => {
    const r1 = await mk(1, T1, [1]);
    submit(r1);
    await expect(mk(2, T2, [1, 5])).rejects.toThrow(ExamError);
  });

  test("the round-2 teacher must not be the student's round-1 teacher", async () => {
    const r1 = await mk(1, T1, [1, 2]);
    submit(r1);
    await expect(mk(2, T1, [1, 2])).rejects.toThrow(ExamError);
    await expect(mk(2, T2, [1, 2])).resolves.toBeTruthy();
  });

  test("round 3 needs round 2 SUBMITTED and a teacher from neither earlier round", async () => {
    const r1 = await mk(1, T1, [1]);
    submit(r1);
    const r2 = await mk(2, T2, [1]);
    await expect(mk(3, T3, [1])).rejects.toThrow(ExamError); // round 2 not submitted
    submit(r2);
    await expect(mk(3, T1, [1])).rejects.toThrow(ExamError);
    await expect(mk(3, T2, [1])).rejects.toThrow(ExamError);
    await expect(mk(3, T3, [1])).resolves.toBeTruthy();
  });

  test("two teachers swap scripts on one paper: each checks the other's students (per-student rule)", async () => {
    submit(await mk(1, T1, [1, 2]));
    submit(await mk(1, T2, [3, 4]));
    // never one's own: T1 may not recheck student 1 (nothing is created)
    await expect(mk(2, T1, [1])).rejects.toThrow(/তিনিই আবার/);
    await expect(mk(2, T2, [1, 2])).resolves.toBeTruthy();
    await expect(mk(2, T1, [3, 4])).resolves.toBeTruthy();
  });

  test("round 2 for a mixed list is refused as a whole when one student fails the rule", async () => {
    submit(await mk(1, T1, [1, 2]));
    submit(await mk(1, T2, [3]));
    await expect(mk(2, T2, [1, 3])).rejects.toThrow(ExamError); // 3 is T2's own
    expect(mockBatches.filter((b) => b.round === 2)).toHaveLength(0);
  });

  test("a duty clash (checker vs rechecker on one paper) is surfaced and creates no batch or handover", async () => {
    mockDutyClash = true;
    await expect(mk(1, T1, [1])).rejects.toThrow(ExamError);
    expect(mockBatches).toHaveLength(0);
    expect(mockEvents).toHaveLength(0);
  });

  test("a tabulated paper takes no new batch", async () => {
    mockPapers[0].tabulatedAt = new Date();
    await expect(mk(1, T1, [1])).rejects.toThrow(ExamError);
  });
});

describe("accept", () => {
  test("matching count → batch ACCEPTED and the custody event ACKNOWLEDGED", async () => {
    const b = await mk(1, T1, [1, 2, 3]);
    await BS.acceptScriptBatch(b._id.toString(), 3, null, T1);
    expect(b.status).toBe("ACCEPTED");
    expect(b.acceptedCount).toBe(3);
    expect(mockEvents[0].status).toBe("ACKNOWLEDGED");
    expect(mockAudits.some((a) => a.eventKind === "EXAM_SCRIPT_BATCH_ACCEPTED")).toBe(true);
  });

  test("a different count needs a note, then lands as DISPUTED with both numbers kept", async () => {
    const b = await mk(1, T1, [1, 2, 3]);
    await expect(BS.acceptScriptBatch(b._id.toString(), 2, null, T1)).rejects.toThrow(ExamError);
    expect(b.status).toBe("ISSUED");
    await BS.acceptScriptBatch(b._id.toString(), 2, "one script missing", T1);
    expect(b.status).toBe("ACCEPTED");
    expect(mockEvents[0]).toMatchObject({ status: "DISPUTED", declaredCount: 3, countedCount: 2 });
  });

  test("only the batch's own teacher may accept, and only once", async () => {
    const b = await mk(1, T1, [1, 2]);
    await expect(BS.acceptScriptBatch(b._id.toString(), 2, null, T2)).rejects.toThrow(ExamError);
    await BS.acceptScriptBatch(b._id.toString(), 2, null, T1);
    await expect(BS.acceptScriptBatch(b._id.toString(), 2, null, T1)).rejects.toThrow(ExamError);
  });
});

describe("cancel", () => {
  test("a batch nobody accepted is cancelled and its pending handover is voided", async () => {
    const b = await mk(1, T1, [1, 2]);
    await BS.cancelScriptBatch(b._id.toString(), "changed my mind", OFFICE);
    expect(b.status).toBe("CANCELLED");
    expect(b.cancelReason).toBe("changed my mind");
    expect(mockEvents[0].status).toBe("CANCELLED");
    expect(mockAudits.some((a) => a.eventKind === "EXAM_SCRIPT_BATCH_CANCELLED")).toBe(true);
  });

  test("an accepted batch with no marks yet is cancelled; the acknowledged handover stays on record", async () => {
    const b = await mk(1, T1, [1, 2]);
    await BS.acceptScriptBatch(b._id.toString(), 2, null, T1);
    await BS.cancelScriptBatch(b._id.toString(), "reassign", OFFICE);
    expect(b.status).toBe("CANCELLED");
    expect(mockEvents[0].status).toBe("ACKNOWLEDGED");
  });

  test("a reason is required", async () => {
    const b = await mk(1, T1, [1]);
    await expect(BS.cancelScriptBatch(b._id.toString(), "  ", OFFICE)).rejects.toThrow(ExamError);
  });

  test("refused once marks are saved for the batch's students", async () => {
    const b = await mk(1, T1, [1, 2]);
    await BS.acceptScriptBatch(b._id.toString(), 2, null, T1);
    mockMarks.push({
      _id: { toString: () => "m1" },
      paperId: { toString: () => PAPER },
      studentId: { toString: () => S(2) },
      component: "FINAL",
      enteredAt: new Date(Date.now() + 1000),
    });
    await expect(BS.cancelScriptBatch(b._id.toString(), "too late", OFFICE)).rejects.toThrow(ExamError);
    expect(b.status).toBe("ACCEPTED");
  });

  test("marks of a student outside the batch do not block it", async () => {
    const b = await mk(1, T1, [1]);
    mockMarks.push({
      _id: { toString: () => "m2" },
      paperId: { toString: () => PAPER },
      studentId: { toString: () => S(7) },
      component: "FINAL",
      enteredAt: new Date(Date.now() + 1000),
    });
    await expect(BS.cancelScriptBatch(b._id.toString(), "ok", OFFICE)).resolves.toBeTruthy();
  });

  test("a saved round-2 check blocks the round-2 batch's cancel; a submitted batch cannot be cancelled", async () => {
    const r1 = await mk(1, T1, [1]);
    submit(r1);
    const r2 = await mk(2, T2, [1]);
    mockMarks.push({
      _id: { toString: () => "m3" },
      paperId: { toString: () => PAPER },
      studentId: { toString: () => S(1) },
      component: "FINAL",
      status: "PRESENT",
      rawMark: 40,
      checks: [{ round: 2, byUserId: { toString: () => T2 }, at: new Date(Date.now() + 1000), items: [{ key: "__total", ok: true }] }],
    });
    await expect(BS.cancelScriptBatch(r2._id.toString(), "x", OFFICE)).rejects.toThrow(ExamError);
    await expect(BS.cancelScriptBatch(r1._id.toString(), "x", OFFICE)).rejects.toThrow(ExamError);
  });
});

describe("mark-entry gate", () => {
  test("a paper with no batches keeps today's behaviour", async () => {
    await expect(BS.assertCheckerMayEnter(PAPER, T1, [S(1)])).resolves.toBeUndefined();
  });

  test("with batches: only the accepted batch's students, only for its own teacher", async () => {
    const b = await mk(1, T1, [1, 2]);
    await mk(1, T2, [3]);
    // not accepted yet
    await expect(BS.assertCheckerMayEnter(PAPER, T1, [S(1)])).rejects.toThrow(ExamError);
    await BS.acceptScriptBatch(b._id.toString(), 2, null, T1);
    await expect(BS.assertCheckerMayEnter(PAPER, T1, [S(1), S(2)])).resolves.toBeUndefined();
    await expect(BS.assertCheckerMayEnter(PAPER, T1, [S(3)])).rejects.toThrow(ExamError); // another teacher's student
    await expect(BS.assertCheckerMayEnter(PAPER, T1, [S(9)])).rejects.toThrow(ExamError); // in no batch
    await expect(BS.assertCheckerMayEnter(PAPER, T2, [S(1)])).rejects.toThrow(ExamError); // not T2's
  });

  test("a cancelled batch no longer counts as a batch", async () => {
    const b = await mk(1, T1, [1]);
    await BS.cancelScriptBatch(b._id.toString(), "x", OFFICE);
    await expect(BS.assertCheckerMayEnter(PAPER, T1, [S(1)])).resolves.toBeUndefined();
  });
});

describe("script scale from the question paper", () => {
  const sec = (kind: string, total: number) => ({ seq: 1, kind, total, items: [] });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const draft = (status: string, sections: unknown[], updatedAt = new Date(0)): any => ({
    _id: { toString: () => `d-${status}` }, year: 2026, term: "ANNUAL", classLevel: 3, subject: "BAN", status, sections, updatedAt,
  });

  test("writtenTotal sums only the WRITTEN sections; null when none", () => {
    expect(writtenTotal({ sections: [sec("WRITTEN", 60), sec("WRITTEN", 25), sec("ORAL", 15)] } as never)).toBe(85);
    expect(writtenTotal({ sections: [sec("ORAL", 10)] } as never)).toBeNull();
  });

  test("pickDraftForScale prefers FINAL, else the latest of any status", () => {
    const a = draft("IN_REVIEW", [], new Date(1));
    const b = draft("REVIEWED", [], new Date(5));
    const f = draft("FINAL", [], new Date(0));
    expect(pickDraftForScale([a, b])).toBe(b);
    expect(pickDraftForScale([a, b, f])).toBe(f);
    expect(pickDraftForScale([])).toBeNull();
  });

  test("scaleFromQuestionPaper finds the draft by year + term + class level + subject (any status)", async () => {
    mockYears.push({ _id: { toString: () => "ay-x" }, label: "2026", startDate: new Date("2026-01-01") });
    mockClasses.push({ _id: { toString: () => CLASS }, level: 3 });
    mockExams[0].academicYearId = "ay-x";
    mockDrafts.push(draft("IN_REVIEW", [sec("WRITTEN", 90)]));
    expect(await scaleFromQuestionPaper(mockPapers[0] as never)).toBe(90);
    mockDrafts.length = 0;
    expect(await scaleFromQuestionPaper(mockPapers[0] as never)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// MK-3 — submit, return, receive
// ---------------------------------------------------------------------------

/** A saved first-check mark for student n (entered after the batch was issued). */
const saveMark = (n: number, over: Record<string, unknown> = {}): void => {
  mockMarks.push({
    _id: { toString: () => `m-${n}-${mockMarks.length}` },
    paperId: { toString: () => PAPER },
    studentId: { toString: () => S(n) },
    component: "FINAL",
    status: "PRESENT",
    rawMark: 50,
    enteredAt: new Date(Date.now() + 1000),
    ...over,
  });
};

const accepted = async (students: number[]): Promise<Row> => {
  const b = await mk(1, T1, students);
  await BS.acceptScriptBatch(b._id.toString(), students.length, null, T1);
  return b;
};

describe("submit", () => {
  test("a student with no saved mark → refused, batch stays ACCEPTED", async () => {
    const b = await accepted([1, 2, 3]);
    saveMark(1);
    saveMark(2);
    await expect(BS.submitScriptBatch(b._id.toString(), T1)).rejects.toThrow(ExamError);
    expect(b.status).toBe("ACCEPTED");
    expect(mockNotes.some((n) => n.kind === "SCHOOL_NOTICE")).toBe(false);
  });

  test("every student saved or absent → SUBMITTED, audited, the issuer is told with the screen target", async () => {
    const b = await accepted([1, 2, 3]);
    saveMark(1);
    saveMark(2, { status: "ABSENT", rawMark: undefined });
    saveMark(3);
    await BS.submitScriptBatch(b._id.toString(), T1);
    expect(b.status).toBe("SUBMITTED");
    expect(b.submittedAt).toBeInstanceOf(Date);
    expect(mockAudits.some((a) => a.eventKind === "EXAM_SCRIPT_BATCH_SUBMITTED")).toBe(true);
    const note = mockNotes.find((n) => n.kind === "SCHOOL_NOTICE");
    expect(note).toMatchObject({ recipientUserId: OFFICE, refs: { screenTarget: "ExamsTab/ExamScriptBatches" } });
  });

  test("not the caller's own batch, or one not yet accepted, is refused", async () => {
    const b = await accepted([1]);
    saveMark(1);
    await expect(BS.submitScriptBatch(b._id.toString(), T2)).rejects.toThrow(ExamError);
    const c = await mk(1, T2, [5]);
    await expect(BS.submitScriptBatch(c._id.toString(), T2)).rejects.toThrow(ExamError); // ISSUED
  });

  test("a mark saved BEFORE the batch was issued does not count", async () => {
    const b = await accepted([1]);
    saveMark(1, { enteredAt: new Date(Date.now() - 60_000) });
    await expect(BS.submitScriptBatch(b._id.toString(), T1)).rejects.toThrow(ExamError);
  });

  test("a second submit is refused", async () => {
    const b = await accepted([1]);
    saveMark(1);
    await BS.submitScriptBatch(b._id.toString(), T1);
    await expect(BS.submitScriptBatch(b._id.toString(), T1)).rejects.toThrow(ExamError);
  });

  test("marks are refused after submit (the entry gate)", async () => {
    const b = await accepted([1]);
    saveMark(1);
    await expect(BS.assertCheckerMayEnter(PAPER, T1, [S(1)])).resolves.toBeUndefined();
    await BS.submitScriptBatch(b._id.toString(), T1);
    await expect(BS.assertCheckerMayEnter(PAPER, T1, [S(1)])).rejects.toThrow(ExamError);
  });

  test("markIsSaved: with a question list EVERY question must be present exactly once", () => {
    const since = new Date(0);
    const base = { studentId: "x", component: "FINAL", status: "PRESENT", rawMark: 40, enteredAt: new Date(5) };
    const keys = ["a", "b"];
    expect(BS.markIsSaved(base, since, null)).toBe(true);
    expect(BS.markIsSaved(base, since, [])).toBe(true);
    expect(BS.markIsSaved(base, since, keys)).toBe(false); // total only
    expect(BS.markIsSaved({ ...base, parts: [{ key: "a", mark: 40 }] }, since, keys)).toBe(false); // partial
    expect(BS.markIsSaved({ ...base, parts: [{ key: "a", mark: 1 }, { key: "a", mark: 2 }] }, since, keys)).toBe(false); // duplicate
    expect(BS.markIsSaved({ ...base, parts: [{ key: "a", mark: 1 }, { key: "z", mark: 2 }] }, since, keys)).toBe(false); // foreign key
    expect(BS.markIsSaved({ ...base, parts: [{ key: "b", mark: 1 }, { key: "a", mark: 2 }] }, since, keys)).toBe(true);
    expect(BS.markIsSaved({ ...base, status: "ABSENT", rawMark: undefined }, since, keys)).toBe(true);
    expect(BS.markIsSaved({ ...base, rawMark: null }, since, null)).toBe(false);
    expect(BS.markIsSaved({ ...base, component: "CT" }, since, null)).toBe(false);
  });
});

describe("return + receive", () => {
  const submitted = async (): Promise<Row> => {
    const b = await accepted([1, 2]);
    saveMark(1);
    saveMark(2);
    await BS.submitScriptBatch(b._id.toString(), T1);
    return b;
  };

  test("return handover → Office acknowledges → RETURNED", async () => {
    const b = await submitted();
    await BS.returnScriptBatch(b._id.toString(), 2, T1);
    const ev = mockEvents[mockEvents.length - 1];
    expect(ev).toMatchObject({ stage: "CHECK_RETURN", itemKind: "ANSWER_SCRIPT", declaredCount: 2, status: "PENDING_ACK" });
    expect(String(ev.toUserId)).toBe(OFFICE);
    expect(b.returnCustodyEventId).toBe(ev._id);
    expect(b.status).toBe("SUBMITTED");
    await BS.receiveScriptBatch(b._id.toString(), 2, null, OFFICE);
    expect(b.status).toBe("RETURNED");
    expect(ev.status).toBe("ACKNOWLEDGED");
    expect(String(b.receivedBy)).toBe(OFFICE);
    expect(mockAudits.some((a) => a.eventKind === "EXAM_SCRIPT_BATCH_RECEIVED")).toBe(true);
  });

  test("a different Office user may receive; a different count needs a note and lands DISPUTED, batch still RETURNED", async () => {
    const b = await submitted();
    await BS.returnScriptBatch(b._id.toString(), 2, T1);
    await expect(BS.receiveScriptBatch(b._id.toString(), 1, null, T3)).rejects.toThrow(ExamError);
    expect(b.status).toBe("SUBMITTED");
    await BS.receiveScriptBatch(b._id.toString(), 1, "one missing", T3);
    expect(b.status).toBe("RETURNED");
    expect(mockEvents[mockEvents.length - 1]).toMatchObject({ status: "DISPUTED", declaredCount: 2, countedCount: 1 });
  });

  test("return needs a submitted batch, own teacher, once; receive needs the return first", async () => {
    const b = await accepted([1]);
    await expect(BS.returnScriptBatch(b._id.toString(), 1, T1)).rejects.toThrow(ExamError); // not submitted
    saveMark(1);
    await BS.submitScriptBatch(b._id.toString(), T1);
    await expect(BS.receiveScriptBatch(b._id.toString(), 1, null, OFFICE)).rejects.toThrow(ExamError); // no return yet
    await expect(BS.returnScriptBatch(b._id.toString(), 1, T2)).rejects.toThrow(ExamError); // not theirs
    await BS.returnScriptBatch(b._id.toString(), 1, T1);
    await expect(BS.returnScriptBatch(b._id.toString(), 1, T1)).rejects.toThrow(ExamError); // twice
  });

  describe("who receives the returned scripts (owner, 17 Dec 2026)", () => {
    const AKMOL = "0000000000000000000000a2";
    const setRole = (id: string, role: string, active = true) => {
      const u = mockUsers.find((x) => x._id.toString() === id)!;
      u.role = role;
      u.active = active;
    };
    const toOf = async (): Promise<string> => {
      const b = await submitted();
      await BS.returnScriptBatch(b._id.toString(), 2, T1);
      return String(mockEvents[mockEvents.length - 1].toUserId);
    };

    test("the exam's named receiver wins over the single Office login and the issuer", async () => {
      mockUsers.push({ _id: { toString: () => AKMOL }, name: "Akmol", role: "OFFICE", active: true });
      mockExams[0].scriptReceiverUserId = { toString: () => T3 };
      setRole(T3, "OFFICE");
      expect(await toOf()).toBe(T3);
    });

    test("no named receiver, exactly one active OFFICE login: scripts go to him, not to the issuer", async () => {
      setRole(OFFICE, "PRINCIPAL");
      mockUsers.push({ _id: { toString: () => AKMOL }, name: "Akmol", role: "OFFICE", active: true });
      expect(await toOf()).toBe(AKMOL);
    });

    test("two OFFICE logins (or none): falls back to the issuer", async () => {
      mockUsers.push({ _id: { toString: () => AKMOL }, name: "Akmol", role: "OFFICE", active: true });
      setRole(T3, "OFFICE");
      expect(await toOf()).toBe(OFFICE);
    });

    test("an inactive named receiver is skipped", async () => {
      setRole(T3, "OFFICE", false);
      mockExams[0].scriptReceiverUserId = { toString: () => T3 };
      mockUsers.push({ _id: { toString: () => AKMOL }, name: "Akmol", role: "OFFICE", active: true });
      expect(await toOf()).toBe(AKMOL);
    });

    test("never the returning teacher, even if they are the named receiver or the only Office login", async () => {
      setRole(T1, "OFFICE");
      mockExams[0].scriptReceiverUserId = { toString: () => T1 };
      expect(await toOf()).toBe(OFFICE); // falls through to the issuer
    });
  });

  test("signing the return on the custody screen closes the batch too", async () => {
    const b = await submitted();
    await BS.returnScriptBatch(b._id.toString(), 2, T1);
    const ev = mockEvents[mockEvents.length - 1];
    ev.status = "ACKNOWLEDGED";
    await BS.syncBatchAfterAcknowledge(ev._id.toString(), OFFICE);
    expect(b.status).toBe("RETURNED");
    // an unrelated event is a quiet no-op
    await expect(BS.syncBatchAfterAcknowledge("cu-unknown", OFFICE)).resolves.toBeUndefined();
  });
});

describe("receive: no self-sign", () => {
  test("the teacher who handed the scripts back cannot receive them", async () => {
    const b = await accepted([1]);
    saveMark(1);
    await BS.submitScriptBatch(b._id.toString(), T1);
    await BS.returnScriptBatch(b._id.toString(), 1, T1);
    await expect(BS.receiveScriptBatch(b._id.toString(), 1, null, T1)).rejects.toThrow(ExamError);
    expect(b.status).toBe("SUBMITTED");
    await expect(BS.receiveScriptBatch(b._id.toString(), 1, null, OFFICE)).resolves.toBeTruthy();
  });
});

describe("custody screen and the batch", () => {
  test("the teacher acknowledging the issue handover on the custody screen accepts the batch", async () => {
    const b = await mk(1, T1, [1, 2, 3]);
    const ev = mockEvents[0];
    await acknowledgeHandover(ev._id.toString(), 2, "one missing", T1);
    expect(b.status).toBe("ISSUED");
    await BS.syncBatchAfterAcknowledge(ev._id.toString(), T1);
    expect(b.status).toBe("ACCEPTED");
    expect(b.acceptedCount).toBe(2);
    expect(b.acceptedAt).toBeInstanceOf(Date);
    expect(mockAudits.some((a) => a.eventKind === "EXAM_SCRIPT_BATCH_ACCEPTED" && (a.meta as { viaCustody?: boolean }).viaCustody)).toBe(true);
    // a second sync (or an unrelated event) changes nothing
    await BS.syncBatchAfterAcknowledge(ev._id.toString(), T1);
    expect(b.status).toBe("ACCEPTED");
  });

  test("accept still works (idempotently) when the handover was already signed there, but only for that teacher", async () => {
    const b = await mk(1, T1, [1, 2]);
    await acknowledgeHandover(mockEvents[0]._id.toString(), 2, null, T1);
    await expect(BS.acceptScriptBatch(b._id.toString(), 2, null, T2)).rejects.toThrow(ExamError);
    await BS.acceptScriptBatch(b._id.toString(), 2, null, T1);
    expect(b.status).toBe("ACCEPTED");
    expect(b.acceptedCount).toBe(2);
  });

  test("an issue handover cancelled on the custody screen cancels the batch; accepting it is refused", async () => {
    const b = await mk(1, T1, [1, 2]);
    const ev = mockEvents[0];
    await cancelHandover(ev._id.toString(), OFFICE);
    await BS.syncBatchAfterCancel(ev._id.toString(), OFFICE);
    expect(b.status).toBe("CANCELLED");
    expect(b.cancelReason).toBeTruthy();
    await expect(BS.acceptScriptBatch(b._id.toString(), 2, null, T1)).rejects.toThrow(ExamError);
    await expect(mk(1, T2, [1, 2])).resolves.toBeTruthy(); // the students are free again
  });

  test("a cancelled RETURN handover is forgotten so the teacher can record it again", async () => {
    const b = await accepted([1]);
    saveMark(1);
    await BS.submitScriptBatch(b._id.toString(), T1);
    await BS.returnScriptBatch(b._id.toString(), 1, T1);
    const ev = mockEvents[mockEvents.length - 1];
    ev.status = "CANCELLED";
    await BS.syncBatchAfterCancel(ev._id.toString(), OFFICE);
    expect(b.returnCustodyEventId).toBeUndefined();
    await expect(BS.returnScriptBatch(b._id.toString(), 1, T1)).resolves.toBeTruthy();
  });
});

describe("taking back an accepted batch", () => {
  test("records a pending CHECK_RETURN from the teacher to the canceller, and the teacher still sees it until Office counts it in", async () => {
    const b = await accepted([1, 2]);
    await BS.cancelScriptBatch(b._id.toString(), "reassign", OFFICE);
    expect(b.status).toBe("CANCELLED");
    const ret = mockEvents[mockEvents.length - 1];
    expect(ret).toMatchObject({ stage: "CHECK_RETURN", itemKind: "ANSWER_SCRIPT", declaredCount: 2, status: "PENDING_ACK" });
    expect(String(ret.fromUserId)).toBe(T1);
    expect(String(ret.toUserId)).toBe(OFFICE);
    expect(b.returnCustodyEventId).toBe(ret._id);
    expect((await BS.myScriptBatches(T1)).map((x) => x._id.toString())).toContain(b._id.toString());
    await acknowledgeHandover(ret._id.toString(), 2, null, OFFICE);
    expect((await BS.myScriptBatches(T1)).map((x) => x._id.toString())).not.toContain(b._id.toString());
  });

  test("a batch nobody accepted records no return (nothing was handed over)", async () => {
    const b = await mk(1, T1, [1]);
    const before = mockEvents.length;
    await BS.cancelScriptBatch(b._id.toString(), "x", OFFICE);
    expect(mockEvents).toHaveLength(before);
    expect(b.returnCustodyEventId).toBeUndefined();
  });
});
