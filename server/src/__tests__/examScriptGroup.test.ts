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
  if (cond && typeof cond === "object" && !(cond instanceof Date) && "$ne" in (cond as object)) return idOf(rv) !== idOf((cond as { $ne: unknown }).$ne);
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


import * as GS from "../modules/exams/services/ExamScriptGroupService";
import { ExamError } from "../modules/exams/services/ExamService";

const OFFICE = "0000000000000000000000a1";
const T1 = "0000000000000000000000b1";
const EXAM = "0000000000000000000000d1";
const P1 = "0000000000000000000000c1";
const P2 = "0000000000000000000000c2";
const C1 = "0000000000000000000000e1";
const C2 = "0000000000000000000000e2";
const S1 = (n: number) => `00000000000000000000f1${String(n).padStart(2, "0")}`;
const S2 = (n: number) => `00000000000000000000f2${String(n).padStart(2, "0")}`;
const oid = (v: string) => ({ toString: () => v });

beforeEach(() => {
  [mockBatches, mockPapers, mockExams, mockMarks, mockEvents, mockUsers, mockStudents, mockYears, mockClasses, mockDrafts]
    .forEach((s) => (s.length = 0));
  mockAudits.length = 0;
  mockNotes.length = 0;
  mockDuties.length = 0;
  mockSeq = 0;
  mockDutyClash = false;
  mockExams.push({ _id: oid(EXAM), academicYearId: "ay-x", term: "ANNUAL" });
  mockClasses.push({ _id: oid(C1), nameBn: "শ্রেণি ১", level: 1 }, { _id: oid(C2), nameBn: "শ্রেণি ২", level: 2 });
  for (const [p, c] of [[P1, C1], [P2, C2]] as const) {
    mockPapers.push({ _id: oid(p), examId: oid(EXAM), classId: oid(c), subject: "BAN", paperFullMarks: 100 });
  }
  for (const id of [OFFICE, T1]) mockUsers.push({ _id: oid(id), name: id });
  for (let i = 1; i <= 6; i++) {
    mockStudents.push({ _id: oid(S1(i)), classId: oid(C1), active: true, schoolId: String(i), name: `A${i}` });
    mockStudents.push({ _id: oid(S2(i)), classId: oid(C2), active: true, schoolId: String(20 + i), name: `B${i}` });
  }
});

const give = (ids: string[]) =>
  GS.createScriptBatchGroup({ examId: EXAM, subject: "BAN", round: 1, teacherUserId: T1, studentIds: ids }, OFFICE);

describe("multi-class handover", () => {
  test("create across 2 classes: 2 batches, one groupId, one notice", async () => {
    const made = await give([S1(1), S1(2), S1(3), S2(1), S2(2)]);
    expect(made).toHaveLength(2);
    expect(String(made[0].groupId)).toBe(String(made[1].groupId));
    expect(made.map((b) => b.studentIds.length).sort()).toEqual([2, 3]);
    expect(mockNotes.filter((n) => n.kind === "EXAM_CUSTODY_HANDOVER")).toHaveLength(1);
  });

  test("one invalid student: nothing is created", async () => {
    await expect(give([S1(1), S2(1), "00000000000000000000ffff"])).rejects.toThrow(ExamError);
    expect(mockBatches).toHaveLength(0);
    expect(mockNotes).toHaveLength(0);
  });

  test("accept: the right total accepts every class; a wrong total is refused and nothing changes", async () => {
    const made = await give([S1(1), S1(2), S1(3), S2(1), S2(2)]);
    const gid = String(made[0].groupId);
    await expect(GS.acceptScriptBatchGroup(gid, 4, T1)).rejects.toThrow(ExamError);
    expect(mockBatches.every((b) => b.status === "ISSUED")).toBe(true);
    await GS.acceptScriptBatchGroup(gid, 5, T1);
    expect(mockBatches.every((b) => b.status === "ACCEPTED")).toBe(true);
  });

  test("return and receive: a wrong total is refused; the right total returns / receives every class", async () => {
    const made = await give([S1(1), S1(2), S2(1)]);
    const gid = String(made[0].groupId);
    await GS.acceptScriptBatchGroup(gid, 3, T1);
    // The marking itself is MK-3; here the classes are simply submitted.
    for (const b of mockBatches) b.status = "SUBMITTED";
    await expect(GS.returnScriptBatchGroup(gid, 2, T1)).rejects.toThrow(ExamError);
    await GS.returnScriptBatchGroup(gid, 3, T1);
    expect(mockBatches.every((b) => b.returnCustodyEventId)).toBe(true);
    await expect(GS.receiveScriptBatchGroup(gid, 2, OFFICE)).rejects.toThrow(ExamError);
    await GS.receiveScriptBatchGroup(gid, 3, OFFICE);
  });

  test("group return: the office login is the receiver AND gets the 'returned' notice, not the issuer (owner, 17 Dec 2026)", async () => {
    const AKMOL = "0000000000000000000000a9";
    mockUsers.push({ _id: oid(AKMOL), name: "Akmol", role: "OFFICE", active: true });
    const made = await give([S1(1), S2(1)]);
    const gid = String(made[0].groupId);
    await GS.acceptScriptBatchGroup(gid, 2, T1);
    for (const b of mockBatches) b.status = "SUBMITTED";
    mockNotes.length = 0;
    await GS.returnScriptBatchGroup(gid, 2, T1);
    const ret = mockEvents.filter((e) => e.stage === "CHECK_RETURN");
    expect(ret.length).toBe(2);
    expect(ret.every((e) => String(e.toUserId) === AKMOL)).toBe(true);
    const notice = mockNotes.find((n) => String(n.dedupeKey).startsWith("exam-script-group-returned:"));
    expect(notice && String(notice.recipientUserId)).toBe(AKMOL);
  });
});
