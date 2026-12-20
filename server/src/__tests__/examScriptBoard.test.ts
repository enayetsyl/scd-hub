/**
 * MK-5 — the Office board: per-round counts, not-given-out, open differences, custody and the
 * ready-to-tabulate flag come from ONE pure function over already-fetched rows; plus the gate.
 */
import { computeBoardRow, type BoardRowInput } from "../modules/exams/services/ExamBoardService";
import { assertBoardReader } from "../modules/exams/resolvers/examScriptBoard";
import type { AppContext } from "../context";

const D = (n: number) => new Date(Date.UTC(2026, 10, n));
const STUDENTS = ["s1", "s2", "s3", "s4"];
const paper = (extra: Record<string, unknown> = {}) =>
  ({ _id: "p1", classId: "c1", subject: "BANGLA", components: [{ component: "FINAL", maxMarks: 100 }], ...extra }) as unknown as BoardRowInput["paper"];
const batch = (round: number, status: string, studentIds: string[], extra: Record<string, unknown> = {}) =>
  ({ round, status, studentIds, teacherUserId: `t${round}`, issuedAt: D(1), submittedAt: status === "SUBMITTED" || status === "RETURNED" ? D(5) : undefined, ...extra }) as never;
const mark = (studentId: string, extra: Record<string, unknown> = {}) =>
  ({ studentId, component: "FINAL", status: "PRESENT", rawMark: 50, enteredAt: D(3), ...extra }) as never;
const input = (over: Partial<BoardRowInput>): BoardRowInput => ({
  paper: paper(),
  classStudents: STUDENTS.map((_id) => ({ _id })),
  batches: [],
  marks: [],
  custodyEvents: [],
  questionKeys: null,
  className: "তৃতীয় শ্রেণি",
  classLevel: 3,
  ...over,
});

describe("computeBoardRow — ORAL-only paper (Quran)", () => {
  const oralPaper = (extra: Record<string, unknown> = {}) => paper({ components: [{ component: "ORAL", maxMarks: 50 }], ...extra });
  const oral = (studentId: string) => mark(studentId, { component: "ORAL", rawMark: 40 });

  test("stays on the board with no rounds and no custody; 'oral not pulled' until every child has a mark", () => {
    const row = computeBoardRow(input({ paper: oralPaper(), marks: [oral("s1")] }));
    expect(row.phase).toBe("ORAL_NOT_PULLED");
    expect(row.nextRound).toBeNull();
    expect(row.rounds.every((r) => r.notGivenOut === 0 && r.assigned === 0)).toBe(true);
    expect(row.custodyOk).toBe(true);
    expect(row.workLeft).toBe(true);
    expect(row.blockedReason).toMatch(/মৌখিক নম্বর এখনও আসেনি/);
  });

  test("'oral pulled' when every child has an ORAL mark, then TABULATED", () => {
    const marks = STUDENTS.map(oral);
    expect(computeBoardRow(input({ paper: oralPaper(), marks })).phase).toBe("ORAL_PULLED");
    expect(computeBoardRow(input({ paper: oralPaper({ tabulatedAt: D(10) }), marks })).phase).toBe("TABULATED");
  });
});

describe("computeBoardRow", () => {
  it("counts students per round and per step, and the ones not yet given out", () => {
    const row = computeBoardRow(
      input({
        batches: [
          batch(1, "RETURNED", ["s1"]),
          batch(1, "SUBMITTED", ["s2"]),
          batch(1, "ACCEPTED", ["s3"]),
        ],
        marks: [mark("s1"), mark("s2"), mark("s3")],
      }),
    );
    const r1 = row.rounds[0];
    expect(r1).toEqual({ round: 1, assigned: 3, accepted: 3, saved: 3, handedIn: 2, scriptsBack: 1, notGivenOut: 1 });
    expect(row.rounds[1].notGivenOut).toBe(4);
    expect(row.students).toBe(4);
    expect(row.nextRound).toBe(1);
    expect(row.workLeft).toBe(true);
  });

  it("an ISSUED batch is assigned but not accepted or saved; an older mark is not 'saved'", () => {
    const row = computeBoardRow(
      input({
        batches: [batch(1, "ISSUED", ["s1", "s2"]), batch(1, "ACCEPTED", ["s3"], { issuedAt: D(4) })],
        marks: [mark("s1"), mark("s3")], // s3's mark (day 3) predates its batch (day 4)
      }),
    );
    expect(row.rounds[0]).toMatchObject({ assigned: 3, accepted: 1, saved: 0 });
  });

  it("round 2 counts a saved check by the batch's own teacher; next round is 2 when everyone has a first check", () => {
    const r1 = batch(1, "RETURNED", STUDENTS);
    const r2 = batch(2, "ACCEPTED", ["s1"], { teacherUserId: "t2", issuedAt: D(6) });
    const row = computeBoardRow(
      input({
        batches: [r1, r2],
        marks: [
          mark("s1", { checks: [{ round: 2, byUserId: "t2", at: D(7), items: [{ key: "__total", ok: true }] }] }),
          mark("s2"), mark("s3"), mark("s4"),
        ],
      }),
    );
    expect(row.rounds[1]).toMatchObject({ assigned: 1, accepted: 1, saved: 1, notGivenOut: 3 });
    expect(row.nextRound).toBe(2);
  });

  it("counts open differences from handed-in checks and blocks readiness until decided", () => {
    const r1 = batch(1, "RETURNED", STUDENTS);
    const r2 = batch(2, "RETURNED", STUDENTS, { issuedAt: D(6), submittedAt: D(8) });
    const ok = { round: 2, byUserId: "t2", at: D(7), items: [{ key: "__total", ok: true }] };
    const cross = { round: 2, byUserId: "t2", at: D(7), items: [{ key: "__total", ok: false, mark: 44 }] };
    const row = computeBoardRow(
      input({
        batches: [r1, r2],
        marks: [mark("s1", { checks: [cross] }), mark("s2", { checks: [ok] }), mark("s3", { checks: [ok] }), mark("s4", { checks: [ok] })],
      }),
    );
    expect(row.openDifferences).toBe(1);
    expect(row.readyToTabulate).toBe(false);
    expect(row.workLeft).toBe(true);

    const decided = computeBoardRow(
      input({
        batches: [r1, r2],
        marks: [
          mark("s1", { checks: [cross], decisions: [{ key: "__total", mark: 44, byUserId: "o", at: D(9) }] }),
          mark("s2", { checks: [ok] }), mark("s3", { checks: [ok] }), mark("s4", { checks: [ok] }),
        ],
      }),
    );
    expect(decided.openDifferences).toBe(0);
    expect(decided.readyToTabulate).toBe(true);
    expect(decided.workLeft).toBe(false);
    expect(decided.nextRound).toBeNull();
  });

  it("custody: a CHECK_ISSUE with no matching CHECK_RETURN makes the count not OK", () => {
    const ev = (stage: string, n: number) => ({ stage, status: "ACKNOWLEDGED", declaredCount: n, countedCount: n }) as never;
    const bad = computeBoardRow(input({ custodyEvents: [ev("CHECK_ISSUE", 4), ev("CHECK_RETURN", 3)] }));
    expect(bad.custodyOk).toBe(false);
    expect(bad.custodyIssues).toBe(1);
    const good = computeBoardRow(input({ custodyEvents: [ev("CHECK_ISSUE", 4), ev("CHECK_RETURN", 4)] }));
    expect(good.custodyOk).toBe(true);
  });

  describe("custody on the board while a check round is still out", () => {
    const ev = (stage: string, n: number, status = "ACKNOWLEDGED") => ({ stage, status, declaredCount: n, countedCount: n }) as never;
    const r1Back = batch(1, "RETURNED", STUDENTS);
    const r1Events = [ev("CHECK_ISSUE", 4), ev("CHECK_RETURN", 4)];

    it("round 1 back + round 2 still out (12 out, 0 back) is not a custody problem", () => {
      const r2 = batch(2, "ACCEPTED", STUDENTS, { issuedAt: D(6) });
      const row = computeBoardRow(input({ batches: [r1Back, r2], custodyEvents: [...r1Events, ev("RECHECK_ISSUE", 4)] }));
      expect(row.custodyOk).toBe(true);
      expect(row.custodyIssues).toBe(0);
    });

    it("a disputed handover is still a custody problem", () => {
      const r2 = batch(2, "ACCEPTED", STUDENTS, { issuedAt: D(6) });
      const row = computeBoardRow(input({ batches: [r1Back, r2], custodyEvents: [...r1Events, ev("RECHECK_ISSUE", 4, "DISPUTED")] }));
      expect(row.custodyOk).toBe(false);
      expect(row.custodyIssues).toBeGreaterThan(0);
    });

    it("a leg fully RETURNED with 3 back of 4 out is a custody problem", () => {
      const r2 = batch(2, "RETURNED", STUDENTS, { issuedAt: D(6), submittedAt: D(8) });
      const row = computeBoardRow(input({ batches: [r1Back, r2], custodyEvents: [...r1Events, ev("RECHECK_ISSUE", 4), ev("RECHECK_RETURN", 3)] }));
      expect(row.custodyOk).toBe(false);
      expect(row.custodyIssues).toBe(1);
    });
  });

  it("a tabulated paper is never 'ready' and has no work left", () => {
    const row = computeBoardRow(input({ paper: paper({ tabulatedAt: D(10) }) }));
    expect(row).toMatchObject({ tabulated: true, readyToTabulate: false, workLeft: false, nextRound: null });
  });

  it("a section paper counts only its own section's students", () => {
    const row = computeBoardRow(
      input({
        paper: paper({ sectionId: "secA" }),
        classStudents: [
          { _id: "s1", sectionId: "secA" },
          { _id: "s2", sectionId: "secB" },
        ],
      }),
    );
    expect(row.students).toBe(1);
    expect(row.rounds[0].notGivenOut).toBe(1);
  });
});

describe("board permission gate", () => {
  const ctx = (role: string) => ({ auth: { userId: "u", role } }) as unknown as AppContext;
  it("lets Office and Principal in", () => {
    expect(() => assertBoardReader(ctx("OFFICE"))).not.toThrow();
    expect(() => assertBoardReader(ctx("PRINCIPAL"))).not.toThrow();
  });
  it("lets a supervisor (a teacher holding exam_results:supervise) read the board", () => {
    const sup = { auth: { userId: "u", role: "TEACHER", grantedPermissions: ["exam_results:supervise"] } } as unknown as AppContext;
    expect(() => assertBoardReader(sup)).not.toThrow();
  });
  it("refuses a teacher and an anonymous caller", () => {
    expect(() => assertBoardReader(ctx("TEACHER"))).toThrow();
    expect(() => assertBoardReader({ auth: null } as unknown as AppContext)).toThrow();
  });
});
