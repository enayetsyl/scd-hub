/**
 * Exam paper tracker (18 Dec 2026): the single phase of each paper, the per-batch holder rows and the
 * by-teacher grouping — all pure functions over already-fetched rows; plus the "remind" id guard.
 */
import { computeBoardRow, groupByTeacher, type BoardRowInput } from "../modules/exams/services/ExamBoardService";
import { remindScriptBatch } from "../modules/exams/services/ExamScriptBatchService";

const D = (n: number) => new Date(Date.UTC(2026, 10, n));
const NOW = D(10);
const STUDENTS = ["s1", "s2", "s3", "s4"];
const paper = (extra: Record<string, unknown> = {}) =>
  ({ _id: "p1", classId: "c1", subject: "BANGLA", components: [{ component: "FINAL", maxMarks: 100 }], ...extra }) as unknown as BoardRowInput["paper"];
let seq = 0;
const batch = (round: number, status: string, studentIds: string[], extra: Record<string, unknown> = {}) =>
  ({
    _id: `b${++seq}`, round, status, studentIds, teacherUserId: `t${round}`, issuedAt: D(1),
    submittedAt: status === "SUBMITTED" || status === "RETURNED" ? D(5) : undefined,
    returnedAt: status === "RETURNED" ? D(6) : undefined, ...extra,
  }) as never;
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
  teacherNames: new Map([["t1", "Karim"], ["t2", "Rahim"], ["t3", "Salma"]]),
  now: NOW,
  ...over,
});
const ok = { round: 2, byUserId: "t2", at: D(7), items: [{ key: "__total", ok: true }] };

describe("board phase", () => {
  it("nothing given out", () => {
    expect(computeBoardRow(input({})).phase).toBe("NOT_GIVEN");
  });
  it("first check running, with the holder's progress and days held", () => {
    const row = computeBoardRow(
      input({ batches: [batch(1, "ACCEPTED", ["s1", "s2"])], marks: [mark("s1")] }),
    );
    expect(row.phase).toBe("R1_CHECKING");
    expect(row.phaseSince).toEqual(D(1));
    expect(row.batches).toHaveLength(1);
    expect(row.batches[0]).toMatchObject({
      teacherUserId: "t1", teacherName: "Karim", students: 2, saved: 1, stage: "SAVING", left: "ENTER_MARKS", daysHeld: 9,
    });
  });
  it("a batch not yet accepted waits on ACCEPT; all saved waits on HAND_IN", () => {
    const given = computeBoardRow(input({ batches: [batch(1, "ISSUED", ["s1"])] }));
    expect(given.batches[0]).toMatchObject({ stage: "GIVEN", left: "ACCEPT", saved: 0 });
    const full = computeBoardRow(input({ batches: [batch(1, "ACCEPTED", ["s1"])], marks: [mark("s1")] }));
    expect(full.batches[0]).toMatchObject({ left: "HAND_IN" });
  });
  it("second check running", () => {
    const row = computeBoardRow(
      input({
        batches: [batch(1, "RETURNED", STUDENTS), batch(2, "ACCEPTED", ["s1"], { issuedAt: D(6) })],
        marks: STUDENTS.map((s) => mark(s)),
      }),
    );
    expect(row.phase).toBe("R2_CHECKING");
    expect(row.phaseSince).toEqual(D(6));
    expect(row.batches.find((b) => b.round === 2)).toMatchObject({ left: "CHECK", teacherName: "Rahim" });
  });
  it("third check running wins over earlier rounds", () => {
    const row = computeBoardRow(
      input({ batches: [batch(1, "RETURNED", STUDENTS), batch(2, "RETURNED", STUDENTS, { issuedAt: D(6) }), batch(3, "ISSUED", ["s1"], { issuedAt: D(8) })] }),
    );
    expect(row.phase).toBe("R3_CHECKING");
  });
  it("differences open once the checks are back", () => {
    const cross = { round: 2, byUserId: "t2", at: D(7), items: [{ key: "__total", ok: false, mark: 44 }] };
    const row = computeBoardRow(
      input({
        batches: [batch(1, "RETURNED", STUDENTS), batch(2, "RETURNED", STUDENTS, { issuedAt: D(6), submittedAt: D(8), returnedAt: D(9) })],
        marks: [mark("s1", { checks: [cross] }), ...["s2", "s3", "s4"].map((s) => mark(s, { checks: [ok] }))],
      }),
    );
    expect(row.phase).toBe("DIFFERENCES_OPEN");
    expect(row.phaseSince).toEqual(D(9));
  });
  it("handed in but scripts not back at Office", () => {
    const row = computeBoardRow(input({ batches: [batch(1, "SUBMITTED", STUDENTS)], marks: STUDENTS.map((s) => mark(s)) }));
    expect(row.phase).toBe("SCRIPTS_BACK_DUE");
    expect(row.phaseSince).toEqual(D(5));
    expect(row.batches[0]).toMatchObject({ stage: "HANDED_IN", left: "RETURN_SCRIPTS" });
  });
  it("first check back, second not given yet", () => {
    const row = computeBoardRow(input({ batches: [batch(1, "RETURNED", STUDENTS)], marks: STUDENTS.map((s) => mark(s)) }));
    expect(row.phase).toBe("AWAITING_NEXT");
    expect(row.batches[0]).toMatchObject({ stage: "BACK", left: null, daysHeld: 5 });
  });
  it("ready, then tabulated", () => {
    const base = {
      batches: [batch(1, "RETURNED", STUDENTS), batch(2, "RETURNED", STUDENTS, { issuedAt: D(6) })],
      marks: STUDENTS.map((s) => mark(s, { checks: [ok] })),
    };
    expect(computeBoardRow(input(base)).phase).toBe("READY");
    expect(computeBoardRow(input({ ...base, paper: paper({ tabulatedAt: D(10) }) })).phase).toBe("TABULATED");
  });
});

describe("phase: the fall-through branches", () => {
  it("round 1 partly given, the rest not: REST_NOT_GIVEN (not 'next check')", () => {
    const row = computeBoardRow(input({ batches: [batch(1, "RETURNED", ["s1", "s2"])], marks: [mark("s1"), mark("s2")] }));
    expect(row.nextRound).toBe(1);
    expect(row.phase).toBe("REST_NOT_GIVEN");
  });
  it("everything back, nothing to give, not ready (script count off): BLOCKED with the blocker text, never SCRIPTS_BACK_DUE", () => {
    const ev = (stage: string, n: number) => ({ stage, status: "ACKNOWLEDGED", declaredCount: n, countedCount: n }) as never;
    const row = computeBoardRow(
      input({
        batches: [batch(1, "RETURNED", STUDENTS), batch(2, "RETURNED", STUDENTS, { issuedAt: D(6) })],
        marks: STUDENTS.map((s) => mark(s, { checks: [ok] })),
        custodyEvents: [ev("CHECK_ISSUE", 4), ev("CHECK_RETURN", 3)],
      }),
    );
    expect(row.custodyIssues).toBe(1);
    expect(row.phase).toBe("BLOCKED");
    expect(row.blockedReason).toBeTruthy();
  });
  it("BLOCKED also covers missing marks with nothing held", () => {
    const row = computeBoardRow(
      input({ batches: [batch(1, "RETURNED", STUDENTS), batch(2, "RETURNED", STUDENTS, { issuedAt: D(6) })], marks: [] }),
    );
    expect(row.phase).toBe("BLOCKED");
    expect(row.blockedReason).toContain("নম্বর");
  });
  it("a non-blocked phase carries no blockedReason", () => {
    expect(computeBoardRow(input({})).blockedReason).toBeNull();
  });
});

describe("RECEIVE: the teacher returned the scripts, Office has yet to count them in", () => {
  const returned = () => batch(1, "SUBMITTED", STUDENTS, { returnCustodyEventId: "ev1" });
  it("is left=RECEIVE with returnRecorded, and the paper phase is still SCRIPTS_BACK_DUE", () => {
    const row = computeBoardRow(input({ batches: [returned()], marks: STUDENTS.map((s) => mark(s)) }));
    expect(row.batches[0]).toMatchObject({ left: "RECEIVE", returnRecorded: true, stage: "HANDED_IN" });
    expect(row.phase).toBe("SCRIPTS_BACK_DUE");
  });
  it("is not held against the teacher: no leftCounts, listed under atOffice", () => {
    const row = computeBoardRow(input({ batches: [returned()], marks: STUDENTS.map((s) => mark(s)) }));
    const [t] = groupByTeacher([row]);
    expect(t.open).toHaveLength(0);
    expect(t.atOffice).toHaveLength(1);
    expect(Object.values(t.leftCounts).every((n) => n === 0)).toBe(true);
  });
});

describe("groupByTeacher", () => {
  it("groups live batches per teacher, open first-oldest, done apart, busiest teacher first", () => {
    const a = computeBoardRow(
      input({
        batches: [
          batch(1, "ACCEPTED", ["s1", "s2"], { teacherUserId: "t1", issuedAt: D(4) }),
          batch(1, "RETURNED", ["s3"], { teacherUserId: "t2", issuedAt: D(2) }),
        ],
        marks: [mark("s1")],
      }),
    );
    const b = computeBoardRow(
      input({
        paper: paper({ _id: "p2", subject: "ENGLISH" }),
        batches: [batch(1, "ISSUED", ["s1"], { teacherUserId: "t1", issuedAt: D(2) }), batch(1, "SUBMITTED", ["s2"], { teacherUserId: "t3", issuedAt: D(3) })],
      }),
    );
    const out = groupByTeacher([a, b]);
    expect(out.map((t) => t.teacherUserId)).toEqual(["t1", "t3", "t2"]);
    const k = out[0];
    expect(k.teacherName).toBe("Karim");
    expect(k.open.map((x) => x.subject)).toEqual(["ENGLISH", "BANGLA"]); // oldest first (day 2, then day 4)
    expect(k.leftCounts).toMatchObject({ ACCEPT: 1, ENTER_MARKS: 1, CHECK: 0, HAND_IN: 0, RETURN_SCRIPTS: 0 });
    expect(out[1].leftCounts.RETURN_SCRIPTS).toBe(1);
    expect(out[2].open).toHaveLength(0);
    expect(out[2].done).toHaveLength(1);
  });
  it("an empty board gives no teachers", () => {
    expect(groupByTeacher([])).toEqual([]);
  });
});

describe("remindScriptBatch", () => {
  it("refuses a missing or malformed id before touching the database", async () => {
    await expect(remindScriptBatch("")).rejects.toThrow();
    await expect(remindScriptBatch("not-an-id")).rejects.toThrow();
  });
});
