/** Exam UX job A: "late" = a bundle held MORE than 2 days (owner 20 Dec 2026), and the problems list built on it. */
export {};
type Batch = { batchId: string; round: number; teacherUserId: string; teacherName: string | null; students: number; saved: number; status: string; stage: string; left: string | null; returnRecorded: boolean; issuedAt: string; daysHeld: number };
type Row = Record<string, unknown> & { batches: Batch[] };

const { LATE_DAYS, problemsOf } = require("../../../app/src/lib/examBoardView") as {
  LATE_DAYS: number;
  problemsOf: (row: Row) => string[];
};

const batch = (daysHeld: number, left: string | null = "ENTER_MARKS"): Batch => ({
  batchId: "b1", round: 1, teacherUserId: "t1", teacherName: "Karim", students: 12, saved: 5,
  status: "ACCEPTED", stage: "SAVING", left, returnRecorded: false, issuedAt: "2026-12-14T00:00:00Z", daysHeld,
});
const row = (batches: Batch[]): Row => ({
  paperId: "p1", tabulated: false, openDifferences: 0, custodyIssues: 0, phase: "R1_CHECKING", batches,
});

describe("late bundles (LATE_DAYS)", () => {
  test("the limit is 2 days", () => expect(LATE_DAYS).toBe(2));
  test("held exactly 2 days is not late; 3 days is", () => {
    expect(problemsOf(row([batch(1)]))).toEqual([]);
    expect(problemsOf(row([batch(2)]))).toEqual([]);
    expect(problemsOf(row([batch(3)]))).toEqual(["LATE"]);
  });
  test("a bundle already back at the Office is never late", () => {
    expect(problemsOf(row([batch(9, null)]))).toEqual([]);
  });
  test("a bundle waiting for the Office count is RECEIVE, not LATE", () => {
    expect(problemsOf(row([batch(9, "RECEIVE")]))).toEqual(["RECEIVE"]);
  });
  test("a locked paper has no problems", () => {
    expect(problemsOf({ ...row([batch(9)]), tabulated: true })).toEqual([]);
  });
});
