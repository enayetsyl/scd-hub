/** Exam UX job A: who sees "খাতা দেখা ও নম্বর", the Give out chips (class → subject) and the grade-scale pass mark. */
export {};
type Round = { round: number; assigned: number; accepted: number; saved: number; handedIn: number; scriptsBack: number; notGivenOut: number };
type Row = {
  paperId: string; classId: string; className: string | null; classLevel: number | null; subject: string;
  tabulated: boolean; nextRound: number | null; rounds: Round[];
};
const lib = require("../../../app/src/lib/examChecking") as {
  checkingAccess: (can: (p: string) => boolean) => { area: boolean; act: boolean; tabs: string[] };
  resolveTab: (r: string | null | undefined, a: { area: boolean; act: boolean; tabs: string[] }) => string;
  OLD_ROUTE_TAB: Record<string, string>;
  waitingScripts: (r: Row) => number;
  classChipsOf: (rows: Row[], keep?: string | null) => Array<{ classId: string; label: string; count: number }>;
  subjectRowsOf: (rows: Row[], classId: string | null, keep?: string | null) => Row[];
  paperTitle: (c: string | null | undefined, s: string) => string;
  marksWithoutScripts: (d: Array<{ paperId: string | null; role: string }>, b: ReadonlySet<string>, p: Array<{ id: string; tabulatedAt?: string | null }>) => Array<{ paperId: string; role: string }>;
  passMarkOf: (b: Array<{ point: number; minPercent: number }>) => number | null;
};

const holds = (...perms: string[]) => (p: string) => perms.includes(p);
const r = (round: number, o: Partial<Round> = {}): Round => ({ round, assigned: 0, accepted: 0, saved: 0, handedIn: 0, scriptsBack: 0, notGivenOut: 0, ...o });
const row = (paperId: string, classId: string, level: number, subject: string, nextRound: number | null, rounds: Round[], tabulated = false): Row => ({
  paperId, classId, className: `Class ${level}`, classLevel: level, subject, tabulated, nextRound, rounds,
});

describe("who sees the area (owner rulings 20 Dec)", () => {
  test("a teacher does not", () => {
    expect(lib.checkingAccess(holds("exam_results:view", "exam_custody:acknowledge"))).toEqual({ area: false, act: false, tabs: [] });
  });
  test("Office (assign): all five tabs, may act", () => {
    const a = lib.checkingAccess(holds("exam_results:assign"));
    expect(a).toEqual({ area: true, act: true, tabs: ["overview", "scripts", "checks", "results", "setup"] });
  });
  test("Principal (assign + publish): all five tabs", () => {
    expect(lib.checkingAccess(holds("exam_results:assign", "exam_results:publish")).tabs).toHaveLength(5);
  });
  test("a supervisor sees four tabs, no Results, and may not act", () => {
    const a = lib.checkingAccess(holds("exam_results:supervise"));
    expect(a).toEqual({ area: true, act: false, tabs: ["overview", "scripts", "checks", "setup"] });
  });
  test("a stale or forbidden tab falls back to the first", () => {
    const sup = lib.checkingAccess(holds("exam_results:supervise"));
    expect(lib.resolveTab("results", sup)).toBe("overview");
    expect(lib.resolveTab("checks", sup)).toBe("checks");
    expect(lib.resolveTab(undefined, sup)).toBe("overview");
  });
  test("old routes map to a tab", () => {
    expect(lib.OLD_ROUTE_TAB).toMatchObject({ ExamHome: "overview", ExamScriptBoard: "scripts", ExamScriptBatches: "scripts", ExamPaperDuties: "setup" });
  });
});

describe("Give out scripts chips", () => {
  const rows = [
    row("p1", "c3", 3, "ENG", 1, [r(1, { notGivenOut: 17 }), r(2), r(3)]),
    row("p2", "c3", 3, "BAN", 2, [r(1, { handedIn: 17, notGivenOut: 0 }), r(2, { assigned: 5 }), r(3)]),
    row("p3", "c3", 3, "MATH", null, [r(1), r(2), r(3)]),
    row("p4", "c5", 5, "ENG", 1, [r(1, { notGivenOut: 8 }), r(2), r(3)]),
    row("p5", "c1", 1, "ENG", null, [r(1), r(2), r(3)]),
    row("p6", "c4", 4, "ENG", 1, [r(1, { notGivenOut: 12 }), r(2), r(3)], true),
  ];
  test("waiting scripts: first check, second check, nothing, locked", () => {
    expect(lib.waitingScripts(rows[0])).toBe(17);
    expect(lib.waitingScripts(rows[1])).toBe(12);
    expect(lib.waitingScripts(rows[2])).toBe(0);
    expect(lib.waitingScripts(rows[5])).toBe(0);
  });
  test("only classes with scripts waiting, in class order, each with its count", () => {
    expect(lib.classChipsOf(rows)).toEqual([
      { classId: "c3", label: "Class 3", count: 29 },
      { classId: "c5", label: "Class 5", count: 8 },
    ]);
  });
  test("a paper opened from elsewhere keeps its class (even with nothing waiting)", () => {
    expect(lib.classChipsOf(rows, "c1").map((c) => c.classId)).toEqual(["c1", "c3", "c5"]);
  });
  test("subject chips: that class's waiting papers (+ the opened paper)", () => {
    expect(lib.subjectRowsOf(rows, "c3").map((x) => x.paperId)).toEqual(["p2", "p1"]);
    expect(lib.subjectRowsOf(rows, "c3", "p3").map((x) => x.paperId).sort()).toEqual(["p1", "p2", "p3"]);
    expect(lib.subjectRowsOf(rows, null)).toEqual([]);
  });
  test("the class is printed on a paper name", () => {
    expect(lib.paperTitle("Class 3", "English")).toBe("Class 3 · English");
    expect(lib.paperTitle(null, "English")).toBe("English");
  });
});

describe("grade scale", () => {
  test("pass mark is the lowest percent that still earns a point", () => {
    expect(lib.passMarkOf([{ point: 5, minPercent: 80 }, { point: 1, minPercent: 33 }, { point: 0, minPercent: 0 }])).toBe(33);
    expect(lib.passMarkOf([{ point: 0, minPercent: 0 }])).toBeNull();
  });
});

describe("খাতা ছাড়া নম্বর (marks without a bundle)", () => {
  const papers = [{ id: "a" }, { id: "b" }, { id: "c", tabulatedAt: "2026-12-19" }, { id: "d" }];
  test("checker/rechecker duties on open papers with no bundle of mine", () => {
    const duties = [
      { paperId: "a", role: "CHECKER" }, { paperId: "a", role: "CHECKER" },
      { paperId: "b", role: "RECHECKER" }, { paperId: "c", role: "CHECKER" },
      { paperId: "d", role: "TABULATOR" }, { paperId: null, role: "CHECKER" },
    ];
    expect(lib.marksWithoutScripts(duties, new Set(), papers)).toEqual([{ paperId: "a", role: "CHECKER" }, { paperId: "b", role: "RECHECKER" }]);
  });
  test("a paper I hold a bundle for is left out; none = empty (section hidden)", () => {
    const duties = [{ paperId: "a", role: "CHECKER" }];
    expect(lib.marksWithoutScripts(duties, new Set(["a"]), papers)).toEqual([]);
  });
});
