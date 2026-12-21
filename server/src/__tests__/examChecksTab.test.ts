/** Exam UX job D: the Checks tab's pure helpers — 2nd-check queue, counts, planned names, mismatch list. */
export {};
type Round = { round: number; assigned: number; accepted: number; saved: number; handedIn: number; scriptsBack: number; notGivenOut: number };
type Batch = { round: number; teacherName: string | null; daysHeld: number; left: string | null };
type Row = {
  paperId: string; classId: string; className: string | null; classLevel: number | null; subject: string; students: number;
  tabulated: boolean; rounds: Round[]; batches: Batch[];
};
type Diff = {
  studentId: string; schoolId: string; name: string; key: string; label: string; maxMarks: number | null; firstMark: number | null;
  standingMark: number | null; agreeRounds: number[]; dismissed: boolean; checks: Array<{ round: number; mark: number | null; byName: string | null }>;
  firstByName: string | null; decidedMark: number | null; decidedAt: string | null; decidedByName: string | null; keptAbsent: boolean; open: boolean;
};
type MRow = { paperId: string; classId: string; className: string | null; classLevel: number | null; subject: string; difference: Diff };
const lib = require("../../../app/src/lib/examChecksTab") as {
  secondKind: (r: Row) => string;
  notGivenScripts: (r: Row) => number;
  secondQueue: (r: Row[], f: string) => Array<{ row: Row; kind: string; left: number; held: number }>;
  secondCounts: (r: Row[]) => Record<string, number>;
  plannedNames: (d: Array<{ paperId: string | null; userId: string; userName: string | null; role: string }>, p: string, role: string) => string[];
  sameCheckerClash: (d: Array<{ paperId: string | null; userId: string; userName: string | null; role: string }>, p: string) => string[];
  firstCheckers: (r: Row) => string[];
  mismatchCounts: (r: MRow[]) => { open: number; decided: number };
  filterMismatches: (r: MRow[], s: string, c: string | null) => MRow[];
  mismatchClassChips: (r: MRow[], s: string) => Array<{ classId: string; label: string; count: number }>;
  groupByPaper: (r: MRow[]) => Array<{ paperId: string; rows: MRow[] }>;
  markGap: (d: Diff) => number | null;
};

const rd = (round: number, o: Partial<Round> = {}): Round => ({ round, assigned: 0, accepted: 0, saved: 0, handedIn: 0, scriptsBack: 0, notGivenOut: 0, ...o });
const row = (id: string, level: number, subject: string, students: number, r1: Partial<Round>, r2: Partial<Round>, batches: Batch[] = [], tabulated = false): Row => ({
  paperId: id, classId: `c${level}`, className: `Class ${level}`, classLevel: level, subject, students, tabulated,
  rounds: [rd(1, r1), rd(2, r2), rd(3)], batches,
});

describe("secondKind", () => {
  test("waiting for the 1st check / not given / part given / with teacher / done / locked", () => {
    expect(lib.secondKind(row("a", 3, "BAN", 10, { handedIn: 0 }, {}))).toBe("wait1");
    expect(lib.secondKind(row("a", 3, "BAN", 10, { handedIn: 10 }, {}))).toBe("ng");
    expect(lib.secondKind(row("a", 3, "BAN", 10, { handedIn: 10 }, { assigned: 4 }))).toBe("part");
    expect(lib.secondKind(row("a", 3, "BAN", 10, { handedIn: 10 }, { assigned: 10, handedIn: 6 }))).toBe("with");
    expect(lib.secondKind(row("a", 3, "BAN", 10, { handedIn: 10 }, { assigned: 10, handedIn: 10 }))).toBe("done");
    expect(lib.secondKind(row("a", 3, "BAN", 10, { handedIn: 10 }, {}, [], true))).toBe("done");
  });
  test("scripts not given for the 2nd check", () => {
    expect(lib.notGivenScripts(row("a", 3, "BAN", 10, { handedIn: 10 }, { assigned: 4 }))).toBe(6);
    expect(lib.notGivenScripts(row("a", 3, "BAN", 10, { handedIn: 10 }, {}, [], true))).toBe(0);
  });
});

describe("secondQueue", () => {
  const rows = [
    row("done", 1, "ENG", 5, { handedIn: 5 }, { assigned: 5, handedIn: 5 }),
    row("w1", 2, "ENG", 5, {}, {}),
    row("with-new", 3, "BAN", 5, { handedIn: 5 }, { assigned: 5 }, [{ round: 2, teacherName: "T", daysHeld: 1, left: "ENTER" }]),
    row("with-old", 4, "BAN", 5, { handedIn: 5 }, { assigned: 5 }, [{ round: 2, teacherName: "T", daysHeld: 5, left: "ENTER" }]),
    row("ng-5", 5, "MAT", 5, { handedIn: 5 }, {}),
    row("ng-3", 3, "MAT", 5, { handedIn: 5 }, {}),
    row("part", 3, "ARB", 5, { handedIn: 5 }, { assigned: 2 }),
  ];
  test("open: not given first (class order), part, then with teacher longest held first; done and waiting are out", () => {
    expect(lib.secondQueue(rows, "open").map((x) => x.row.paperId)).toEqual(["ng-3", "ng-5", "part", "with-old", "with-new"]);
  });
  test("filters", () => {
    expect(lib.secondQueue(rows, "ng").map((x) => x.row.paperId)).toEqual(["ng-3", "ng-5", "part"]);
    expect(lib.secondQueue(rows, "with").map((x) => x.row.paperId)).toEqual(["with-old", "with-new"]);
    expect(lib.secondQueue(rows, "wait1").map((x) => x.row.paperId)).toEqual(["w1"]);
    expect(lib.secondQueue(rows, "done").map((x) => x.row.paperId)).toEqual(["done"]);
    expect(lib.secondQueue(rows, "all")).toHaveLength(7);
  });
  test("counts", () => {
    const c = lib.secondCounts(rows);
    expect(c.ngPapers).toBe(3); // ng-5, ng-3, part
    expect(c.running).toBe(2);
    expect(c.scripts).toBe(35);
    expect(c.done).toBe(5);
    expect(c.withTeachers).toBe(12); // 5 + 5 + the 2 given of the part-given paper
    expect(c.notGiven).toBe(5 + 5 + 3);
    expect(c.still1st).toBe(5);
  });
  test("an empty board gives zeros", () => {
    expect(lib.secondQueue([], "open")).toEqual([]);
    expect(lib.secondCounts([]).scripts).toBe(0);
  });
});

describe("planned names and the different-teacher rule", () => {
  const duties = [
    { paperId: "p1", userId: "u1", userName: "Rahim", role: "CHECKER" },
    { paperId: "p1", userId: "u2", userName: "Karim", role: "RECHECKER" },
    { paperId: "p2", userId: "u1", userName: "Rahim", role: "CHECKER" },
    { paperId: "p2", userId: "u1", userName: "Rahim", role: "RECHECKER" },
    { paperId: null, userId: "u9", userName: "Invig", role: "INVIGILATOR" },
  ];
  test("names of one role on one paper", () => {
    expect(lib.plannedNames(duties, "p1", "RECHECKER")).toEqual(["Karim"]);
    expect(lib.plannedNames(duties, "p3", "RECHECKER")).toEqual([]);
  });
  test("a clash is the same person on both checks", () => {
    expect(lib.sameCheckerClash(duties, "p1")).toEqual([]);
    expect(lib.sameCheckerClash(duties, "p2")).toEqual(["Rahim"]);
  });
  test("1st checkers come from the round-1 bundles, no repeats", () => {
    const r = row("a", 3, "BAN", 5, {}, {}, [
      { round: 1, teacherName: "Rahim", daysHeld: 0, left: null },
      { round: 1, teacherName: "Rahim", daysHeld: 0, left: null },
      { round: 2, teacherName: "Karim", daysHeld: 0, left: null },
    ]);
    expect(lib.firstCheckers(r)).toEqual(["Rahim"]);
  });
});

describe("mismatch list", () => {
  const d = (key: string, o: Partial<Diff> = {}): Diff => ({
    studentId: "s1", schoolId: "1", name: "S", key, label: key, maxMarks: 10, firstMark: 4, standingMark: 4, agreeRounds: [], dismissed: false,
    checks: [{ round: 2, mark: 6, byName: "Karim" }], firstByName: "Rahim", decidedMark: null, decidedAt: null, decidedByName: null, keptAbsent: false, open: true, ...o,
  });
  const m = (paperId: string, level: number, subject: string, diff: Diff): MRow => ({ paperId, classId: `c${level}`, className: `Class ${level}`, classLevel: level, subject, difference: diff });
  const rows = [m("p3", 3, "BAN", d("q1")), m("p3", 3, "BAN", d("q2", { open: false })), m("p5", 5, "MAT", d("q1")), m("p5", 5, "MAT", d("__absent", { firstMark: null, standingMark: null, checks: [{ round: 2, mark: null, byName: "K" }] }))];
  test("counts and filter by state and class", () => {
    expect(lib.mismatchCounts(rows)).toEqual({ open: 3, decided: 1 });
    expect(lib.filterMismatches(rows, "open", null)).toHaveLength(3);
    expect(lib.filterMismatches(rows, "decided", null)).toHaveLength(1);
    expect(lib.filterMismatches(rows, "open", "c5")).toHaveLength(2);
    expect(lib.filterMismatches(rows, "decided", "c5")).toHaveLength(0);
  });
  test("class chips count the state's rows, in class order", () => {
    expect(lib.mismatchClassChips(rows, "open")).toEqual([
      { classId: "c3", label: "Class 3", count: 1 },
      { classId: "c5", label: "Class 5", count: 2 },
    ]);
  });
  test("grouped by paper in order", () => {
    const g = lib.groupByPaper(rows);
    expect(g.map((x) => [x.paperId, x.rows.length])).toEqual([["p3", 2], ["p5", 2]]);
    expect(lib.groupByPaper([])).toEqual([]);
  });
  test("the gap is the newest check minus the 1st; none for absent or missing numbers", () => {
    expect(lib.markGap(d("q1"))).toBe(2);
    expect(lib.markGap(d("q1", { checks: [{ round: 2, mark: 6, byName: null }, { round: 3, mark: 3.5, byName: null }] }))).toBe(-0.5);
    expect(lib.markGap(d("__absent", { firstMark: null }))).toBeNull();
    expect(lib.markGap(d("q1", { firstMark: null }))).toBeNull();
  });
});
