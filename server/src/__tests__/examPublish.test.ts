/**
 * Exams EX-9 tests — submit → approve → publish + the report-card sheet
 * (docs/prd-exams.md §6).
 *
 * The chain this proves end-to-end: custody must balance (EX-7) → papers tabulate (EX-4)
 * → only then can the card set be submitted → only an approval publishes it → and
 * `publishedAt != null` is the single thing a guardian's access depends on.
 */
interface Row { _id: { toString(): string }; [k: string]: unknown }
const mockExams: Row[] = [];
const mockPapers: Row[] = [];
const mockUsers: Row[] = [];
let mockSeq = 0;
const mockAudits: Array<Record<string, unknown>> = [];
const mockNotifications: Array<Record<string, unknown>> = [];
const mockStudents: Row[] = [];
const mockLinks: Row[] = [];
const mockGuardians: Row[] = [];
const mockMarks: Row[] = [];
let mockEmitFail = false;

const idOf = (rv: unknown) =>
  rv && typeof rv === "object" && !Array.isArray(rv) && !(rv instanceof Date)
    ? (rv as { toString(): string }).toString()
    : rv;
function matchVal(rv: unknown, cond: unknown): boolean {
  if (cond && typeof cond === "object" && !(cond instanceof Date) && "$in" in (cond as object)) {
    return (cond as { $in: unknown[] }).$in.map(idOf).includes(idOf(rv));
  }
  if (cond && typeof cond === "object" && !(cond instanceof Date) && "$ne" in (cond as object)) {
    return idOf(rv) !== idOf((cond as { $ne: unknown }).$ne);
  }
  return idOf(rv) === idOf(cond);
}
const matches = (r: Row, q: Record<string, unknown>): boolean =>
  Object.entries(q).every(([k, v]) => (k === "$or" ? (v as Record<string, unknown>[]).some((x) => matches(r, x)) : matchVal(r[k], v)));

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
    findOneAndUpdate: (q: Record<string, unknown>, u: Record<string, Record<string, unknown>>) => {
      // As in MongoDB, a null in the filter also matches a missing field.
      const row = store.find((r) => Object.entries(q).every(([k, v]) => (v === null ? r[k] == null : matchVal(r[k], v))));
      if (!row) return Promise.resolve(null);
      Object.assign(row, u.$set);
      for (const k of Object.keys(u.$unset ?? {})) delete row[k];
      for (const [k, n] of Object.entries(u.$inc ?? {})) row[k] = ((row[k] as number) ?? 0) + (n as number);
      return Promise.resolve(row);
    },
    distinct: (field: string, q: Record<string, unknown> = {}) =>
      Promise.resolve([...new Set(store.filter((r) => matches(r, q)).map((r) => r[field]))]),
  };
}

jest.mock("../modules/exams/models/Exam", () => ({ Exam: makeModel(mockExams, "ex") }));
jest.mock("../modules/exams/models/ExamPaper", () => ({ ExamPaper: makeModel(mockPapers, "pp") }));
jest.mock("../modules/exams/models/ExamMark", () => ({ ExamMark: makeModel(mockMarks, "mk") }));
jest.mock("../modules/foundation/models/Student", () => ({
  Student: (() => {
    const m = makeModel(mockStudents, "st");
    return { ...m, find: (q: Record<string, unknown> = {}) => Object.assign(m.find(q), { select: () => m.find(q) }) };
  })(),
}));
jest.mock("../modules/foundation/models/Guardian", () => ({
  Guardian: (() => {
    const m = makeModel(mockGuardians, "gd");
    return { ...m, find: (q: Record<string, unknown> = {}) => Object.assign(m.find(q), { select: () => m.find(q) }) };
  })(),
}));
jest.mock("../modules/foundation/models/GuardianLink", () => ({
  GuardianLink: (() => {
    const m = makeModel(mockLinks, "gl");
    return { ...m, find: (q: Record<string, unknown> = {}) => Object.assign(m.find(q), { select: () => m.find(q) }) };
  })(),
}));
jest.mock("../modules/foundation/models/User", () => ({ User: makeModel(mockUsers, "us") }));
// Recipients come from holdersOf (the permission catalogue, D-#796) since the 2026-11-11
// port — a role list no longer decides who is told. Same users, real permission check.
jest.mock("../modules/access-control/services/holders", () => ({
  holdersOf: async (perm: string) => {
    const { callerHasPermission } = jest.requireActual("@scd/shared");
    return mockUsers.filter(
      (u) =>
        u.active !== false &&
        typeof u.role === "string" &&
        u.role !== "GUARDIAN" &&
        callerHasPermission(
          { role: u.role, additionalTemplates: [], grantedPermissions: [], revokedPermissions: [] },
          perm,
        ),
    );
  },
}));
jest.mock("../modules/platform/services/AuditService", () => ({
  writeAudit: (p: Record<string, unknown>) => { mockAudits.push(p); return Promise.resolve(); },
}));
jest.mock("../modules/notifications/services/NotificationService", () => ({
  emit: (p: Record<string, unknown>) => {
    if (mockEmitFail) return Promise.reject(new Error("push down"));
    // Real emit is idempotent on dedupeKey: a duplicate is a silent no-op (created: false).
    if (mockNotifications.some((n) => n.dedupeKey === p.dedupeKey)) return Promise.resolve({ created: false, dedupeKey: p.dedupeKey });
    mockNotifications.push(p);
    return Promise.resolve({ created: true, dedupeKey: p.dedupeKey });
  },
}));

import * as PS from "../modules/exams/services/ExamPublishService";
import { ExamError } from "../modules/exams/services/ExamService";
import { buildTranscriptModel, renderTranscriptPdf } from "../modules/exams/reportCardTranscriptPdf";
import type { ReportCard } from "../modules/exams/services/ReportCardService";
import { DEFAULT_GRADE_SCALE } from "@scd/shared";

const ACTOR = "0000000000000000000000a1";
const EXAM = "0000000000000000000000d1";

const seedExam = (over: Record<string, unknown> = {}) => {
  const row: Row = {
    _id: { toString: () => EXAM },
    name: "Half Yearly-Sylhet",
    status: "MARKING",
    publishedVersion: 0,
    ...over,
  };
  row.save = () => Promise.resolve(row);
  mockExams.push(row);
  return row;
};
const seedPaper = (tabulated: boolean) =>
  mockPapers.push({
    _id: { toString: () => `pp-${mockPapers.length + 1}` },
    examId: { toString: () => EXAM },
    ...(tabulated ? { tabulatedAt: new Date() } : {}),
  });

beforeEach(() => {
  [mockExams, mockPapers, mockUsers, mockStudents, mockLinks, mockGuardians, mockMarks].forEach((s) => (s.length = 0));
  mockEmitFail = false;
  mockAudits.length = 0;
  mockNotifications.length = 0;
  mockSeq = 0;
  mockUsers.push({ _id: { toString: () => "mgr-1" }, name: "Head", role: "PRINCIPAL", active: true });
});

// ===========================================================================
// A. Submit
// ===========================================================================

describe("A. submitExamResults", () => {
  test("REFUSES while any paper is un-tabulated — the custody chain reaches this far", async () => {
    seedExam();
    seedPaper(true);
    seedPaper(false);
    await expect(PS.submitExamResults(EXAM, ACTOR)).rejects.toThrow(/সংকলিত হয়নি/);
  });

  test("refuses an exam with no papers at all", async () => {
    seedExam();
    await expect(PS.submitExamResults(EXAM, ACTOR)).rejects.toThrow(/কোনো বিষয়পত্র নেই/);
  });

  test("submits once every paper is tabulated, and notifies the managers", async () => {
    seedExam();
    seedPaper(true);
    const exam = await PS.submitExamResults(EXAM, ACTOR);
    expect(exam.submittedAt).toBeDefined();
    expect(exam.status).toBe("TABULATED");
    expect(mockAudits.map((a) => a.eventKind)).toContain("EXAM_RESULTS_SUBMITTED");
    expect(mockNotifications.filter((n) => n.kind === "EXAM_RESULT_SUBMITTED")).toHaveLength(1);
  });

  test("submitting clears a previous send-back reason", async () => {
    seedExam({ sendBackReason: "wrong scale", sendBackAt: new Date() });
    seedPaper(true);
    const exam = await PS.submitExamResults(EXAM, ACTOR);
    expect(exam.sendBackReason).toBeUndefined();
  });

  test("refuses to re-submit an already published exam", async () => {
    seedExam({ publishedAt: new Date() });
    seedPaper(true);
    await expect(PS.submitExamResults(EXAM, ACTOR)).rejects.toThrow(/আগেই প্রকাশিত/);
  });
});

// ===========================================================================
// B. Approve / publish — the guardian-visible flip
// ===========================================================================

describe("B. approveExamResults", () => {
  test("approval sets publishedAt and bumps the version", async () => {
    seedExam({ submittedAt: new Date() });
    const exam = await PS.approveExamResults(EXAM, ACTOR);
    expect(exam.publishedAt).toBeDefined();
    expect(exam.publishedVersion).toBe(1);
    expect(exam.status).toBe("PUBLISHED");
    expect(mockAudits.map((a) => a.eventKind)).toContain("EXAM_RESULTS_PUBLISHED");
  });

  test("REFUSES to publish something never submitted", async () => {
    seedExam();
    await expect(PS.approveExamResults(EXAM, ACTOR)).rejects.toThrow(/জমা পড়েনি/);
  });

  test("a re-publish bumps the version again so a corrected card re-notifies", async () => {
    seedExam({ submittedAt: new Date() });
    await PS.approveExamResults(EXAM, ACTOR);
    await PS.unpublishExamResults(EXAM, ACTOR);
    const again = await PS.approveExamResults(EXAM, ACTOR);
    expect(again.publishedVersion).toBe(2);
  });
});

describe("B2. guardians are told when results are published (owner 23 Dec 2026)", () => {
  const id = (v: string) => ({ toString: () => v });
  const seedClass = () => {
    mockPapers.push({ _id: id("pp-a"), examId: id(EXAM), classId: id("cls-1"), tabulatedAt: new Date() });
    mockStudents.push(
      { _id: id("st-1"), name: "Kid One", nameBn: "কিড ওয়ান", classId: id("cls-1"), active: true },
      { _id: id("st-2"), name: "Kid Two", classId: id("cls-1"), active: true },
      { _id: id("st-9"), name: "Other Class", classId: id("cls-9"), active: true },
    );
    for (const g of ["g-1", "g-2", "g-3", "g-4"]) mockGuardians.push({ _id: id(g), active: true });
    mockLinks.push(
      { _id: id("l1"), studentId: id("st-1"), guardianId: id("g-1"), active: true },
      { _id: id("l2"), studentId: id("st-1"), guardianId: id("g-2"), active: true },
      { _id: id("l3"), studentId: id("st-2"), guardianId: id("g-1"), active: true },
      { _id: id("l4"), studentId: id("st-2"), guardianId: id("g-3"), active: false }, // an ended link
      { _id: id("l5"), studentId: id("st-9"), guardianId: id("g-4"), active: true },
    );
  };
  const results = () => mockNotifications.filter((n) => n.kind === "EXAM_RESULT_PUBLISHED");

  test("one notice per active guardian per child, naming the exam and the child, opening that child's result", async () => {
    seedExam({ submittedAt: new Date() });
    seedClass();
    await PS.approveExamResults(EXAM, ACTOR);
    const sent = results();
    expect(sent).toHaveLength(3); // g-1 x st-1, g-2 x st-1, g-1 x st-2; not the ended link, not another class
    const first = sent.find((n) => n.recipientGuardianId === "g-2")!;
    expect(first.titleBn).toBe("ফলাফল প্রকাশিত হয়েছে");
    expect(first.bodyBn).toBe("Half Yearly-Sylhet — কিড ওয়ান-এর ফলাফল দেখুন।");
    expect(first.refs).toEqual({ examId: EXAM, studentId: "st-1" });
    expect(sent.map((n) => n.recipientGuardianId)).not.toContain("g-3");
    expect(sent.map((n) => n.recipientGuardianId)).not.toContain("g-4");
  });

  test("an inactive guardian account is not told; the child's Bangla name is used, the English one when there is none", async () => {
    seedExam({ submittedAt: new Date() });
    seedClass();
    mockGuardians.find((g) => g._id.toString() === "g-2")!.active = false;
    await PS.approveExamResults(EXAM, ACTOR);
    const to = results().map((n) => n.recipientGuardianId);
    expect(to).not.toContain("g-2");
    expect(to).toContain("g-1");
    const two = results().find((n) => (n.refs as { studentId: string }).studentId === "st-2")!;
    expect(two.bodyBn).toBe("Half Yearly-Sylhet — Kid Two-এর ফলাফল দেখুন।"); // no nameBn: falls back to name
  });

  test("a re-publish never sends the first notice again; a child with no mark gets no corrected one", async () => {
    seedExam({ submittedAt: new Date() });
    seedClass();
    await PS.approveExamResults(EXAM, ACTOR);
    await PS.unpublishExamResults(EXAM, ACTOR);
    await PS.approveExamResults(EXAM, ACTOR);
    expect(results()).toHaveLength(3);
  });

  test("published after the year change: a child already in next year's class still counts, by their marks", async () => {
    seedExam({ submittedAt: new Date() });
    seedClass();
    mockStudents.find((s) => s._id.toString() === "st-1")!.classId = id("cls-next");
    mockMarks.push({ _id: id("mk-1"), studentId: id("st-1"), paperId: id("pp-a") });
    await PS.approveExamResults(EXAM, ACTOR);
    expect(results()).toHaveLength(3);
  });

  test("a failed send never fails the publish", async () => {
    seedExam({ submittedAt: new Date() });
    seedClass();
    mockEmitFail = true;
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const exam = await PS.approveExamResults(EXAM, ACTOR);
    spy.mockRestore();
    expect(exam.status).toBe("PUBLISHED");
    expect(results()).toHaveLength(0);
  });
});

describe("C. sendBack / unpublish", () => {
  test("send-back requires a reason and returns the exam to MARKING", async () => {
    seedExam({ submittedAt: new Date() });
    const exam = await PS.sendBackExamResults(EXAM, "totals wrong", ACTOR);
    expect(exam.status).toBe("MARKING");
    expect(exam.sendBackReason).toBe("totals wrong");
    expect(exam.submittedAt).toBeUndefined();
  });

  test("an empty send-back reason is refused", async () => {
    seedExam({ submittedAt: new Date() });
    await expect(PS.sendBackExamResults(EXAM, "   ", ACTOR)).rejects.toThrow(/কারণ/);
  });

  test("unpublish clears publishedAt — guardians lose sight of it immediately", async () => {
    seedExam({ submittedAt: new Date() });
    await PS.approveExamResults(EXAM, ACTOR);
    const exam = await PS.unpublishExamResults(EXAM, ACTOR);
    expect(exam.publishedAt).toBeUndefined();
    expect(PS.isGuardianVisible(exam)).toBe(false);
  });

  test("unpublishing something unpublished is refused", async () => {
    seedExam();
    await expect(PS.unpublishExamResults(EXAM, ACTOR)).rejects.toThrow(/প্রকাশিতই নয়/);
  });
});

describe("D. isGuardianVisible — the single predicate", () => {
  test("null/undefined publishedAt is NOT visible; a date is", () => {
    expect(PS.isGuardianVisible({ publishedAt: undefined })).toBe(false);
    expect(PS.isGuardianVisible({ publishedAt: new Date() })).toBe(true);
  });
});

// ===========================================================================
// E. The printed sheet
// ===========================================================================

describe("E. the printed transcript", () => {
  const card = (over: Partial<ReportCard> = {}): ReportCard => ({
    examId: EXAM,
    examName: "Half Yearly-Sylhet",
    term: "HALF_YEARLY",
    session: "2026",
    student: { id: "s1", schoolId: "0044", name: "Musa Bin Sadik", classLevel: 0 },
    profile: { schoolName: "School for Community Development", branch: "Sylhet Branch", shift: "Day" },
    gradeScale: [...DEFAULT_GRADE_SCALE] as never,
    rows: [
      {
        paperId: "p1", subject: "BAN", obtained: 89, fullMarks: 100, percent: 89,
        point: 5, letter: "A_PLUS", highest: 96,
        cells: [
          { component: "ADAB", value: 9, absent: false },
          { component: "FINAL", value: 80, absent: false },
        ],
      },
    ],
    totals: { totalObtained: 89, totalFullMarks: 100, gpa: 5, letter: "A_PLUS", failedBySubject: false, failedSubjects: [] },
    comment: "Excellent performance across all subjects.",
    publishedAt: null,
    ...over,
  });

  test("a KG card has no CT column; ADAB prints as \"Performance\"", () => {
    const m = buildTranscriptModel(card());
    expect(m.components.map((c) => c.label)).toEqual(["Performance", "Semester Final"]);
    expect(m.rows[0]).toMatchObject({ name: "Bangla", fullMarks: "100", obtained: "89", highest: "96", point: "5", letter: "A+" });
  });

  test("an absent component prints \"Abs\"", () => {
    const m = buildTranscriptModel(
      card({
        rows: [
          {
            paperId: "p1", subject: "ARABIC", obtained: 6, fullMarks: 100, percent: 6,
            point: 0, letter: "F", highest: 96,
            cells: [
              { component: "ADAB", value: 6, absent: false },
              { component: "FINAL", value: 0, absent: true },
            ],
          },
        ],
      }),
    );
    expect(m.rows[0]!.cells).toEqual(["6", "Abs"]);
  });

  test("a 0.00 GPA on the card EXPLAINS itself", () => {
    const m = buildTranscriptModel(
      card({
        totals: {
          totalObtained: 552, totalFullMarks: 800, gpa: 0, letter: "F",
          failedBySubject: true, failedSubjects: ["MATH"],
        },
      }),
    );
    expect(m.failNote).toMatch(/GPA is 0\.00/);
    expect(m.failNote).toContain("Mathematics");
    expect(m.total.gpa).toBe("0.00");
  });

  test("the totals row and the PDF (identity, grade table, signature) render", async () => {
    const m = buildTranscriptModel(card());
    expect(m.total).toEqual({ fullMarks: "100", obtained: "89", gpa: "5.00", letter: "A+" });
    const pdf = await renderTranscriptPdf([card({ comment: "Excellent performance across all subjects." })], "t");
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
  });
});
