/** Exam UX job B: Overview "needs attention" counts, the progress strip, the all-papers order, verbal marks per class, paper-page helpers. Fake data only. */
export {};
type Round = { round: number; assigned: number; accepted: number; saved: number; handedIn: number; scriptsBack: number; notGivenOut: number };
type Batch = { batchId: string; round: number; teacherUserId: string; teacherName: string | null; students: number; saved: number; status: string; stage: string; left: string | null; returnRecorded: boolean; issuedAt: string; daysHeld: number };
type Row = {
  paperId: string; classId: string; className: string | null; classLevel: number | null; subject: string; students: number;
  rounds: Round[]; openDifferences: number; tabulated: boolean; readyToTabulate: boolean; workLeft: boolean; nextRound: number | null;
  phase: string; phaseSince: string | null; blockedReason: string | null; batches: Batch[]; custodyOk: boolean; custodyIssues: number;
};
const ov = require("../../../app/src/lib/examOverview") as {
  attentionRows: (r: Row[], o: { results: boolean }) => Array<{ kind: string; count: number; scripts: number; tab: string }>;
  progressOf: (r: Row[], oralOnly?: ReadonlySet<string>) => Record<string, number>;
  sortPapers: (r: Row[], now: Date) => Row[];
  daysSince: (iso: string | null, now: Date) => number | null;
  holderNames: (r: Row) => string[];
  oralPaperSets: (p: Array<{ id: string; components: Array<{ component: string }> }>) => { any: Set<string>; only: Set<string> };
  verbalPerClass: (r: Row[], any: ReadonlySet<string>, m: ReadonlyMap<string, boolean>) => Array<{ classId: string; className: string; papers: number; inCount: number }>;
};
const pg = require("../../../app/src/lib/examPaperPage") as {
  timelineOf: (b: any[]) => Array<{ round: number; teachers: string[]; students: number; saved: number; givenAt: string | null; handedInAt: string | null; backAt: string | null }>;
  studentCheckState: (id: string, b: any[], d: any[]) => { state: string; open: number };
};

const rd = (round: number, o: Partial<Round> = {}): Round => ({ round, assigned: 0, accepted: 0, saved: 0, handedIn: 0, scriptsBack: 0, notGivenOut: 0, ...o });
const batch = (o: Partial<Batch> = {}): Batch => ({
  batchId: "b", round: 1, teacherUserId: "t", teacherName: "Karim", students: 10, saved: 4, status: "ACCEPTED", stage: "SAVING",
  left: "ENTER_MARKS", returnRecorded: false, issuedAt: "2026-12-14T00:00:00Z", daysHeld: 1, ...o,
});
const row = (id: string, level: number, subject: string, o: Partial<Row> = {}): Row => ({
  paperId: id, classId: `c${level}`, className: `Class ${level}`, classLevel: level, subject, students: 10,
  rounds: [rd(1), rd(2), rd(3)], openDifferences: 0, tabulated: false, readyToTabulate: false, workLeft: true, nextRound: null,
  phase: "R1_CHECKING", phaseSince: null, blockedReason: null, batches: [], custodyOk: true, custodyIssues: 0, ...o,
});
const NOW = new Date("2026-12-20T12:00:00Z");

describe("needs attention", () => {
  const rows: Row[] = [
    row("p1", 4, "Islam", { batches: [batch({ daysHeld: 6 }), batch({ batchId: "b2", daysHeld: 2 })] }),
    row("p2", 4, "Maths", { batches: [batch({ batchId: "b3", status: "ISSUED", left: "ACCEPT", daysHeld: 1 })] }),
    row("p3", 5, "Islam", { batches: [batch({ batchId: "b4", status: "SUBMITTED", left: "RECEIVE", daysHeld: 9 })] }),
    row("p4", 3, "BGS", { nextRound: 2, phase: "AWAITING_NEXT", rounds: [rd(1, { assigned: 17, handedIn: 17 }), rd(2), rd(3)] }),
    row("p5", 3, "Arabic", { nextRound: 1, phase: "NOT_GIVEN", rounds: [rd(1, { notGivenOut: 12 }), rd(2), rd(3)] }),
    row("p6", 3, "Bangla", { openDifferences: 3, phase: "DIFFERENCES_OPEN" }),
    row("p7", 2, "Maths", { readyToTabulate: true, phase: "READY" }),
    row("p8", 1, "Quran", { phase: "ORAL_NOT_PULLED" }),
    row("p9", 1, "Maths", { tabulated: true, phase: "TABULATED", openDifferences: 5, batches: [batch({ daysHeld: 20 })] }),
  ];
  const by = (results = true) => Object.fromEntries(ov.attentionRows(rows, { results }).map((a) => [a.kind, a]));

  test("late = held more than 2 days; the Office-to-receive and a locked paper do not count", () => {
    expect(by().LATE).toMatchObject({ count: 1, tab: "scripts" });
  });
  test("each row has its count and its tab", () => {
    const a = by();
    expect(a.NOT_ACCEPTED).toMatchObject({ count: 1, tab: "scripts" });
    expect(a.OFFICE_RECEIVE).toMatchObject({ count: 1, tab: "scripts" });
    expect(a.NOT_GIVEN).toMatchObject({ count: 1, scripts: 12, tab: "scripts" });
    expect(a.SECOND_WAITING).toMatchObject({ count: 1, scripts: 17, tab: "checks" });
    expect(a.MISMATCH).toMatchObject({ count: 3, tab: "checks" }); // the locked paper's 5 are ignored
    expect(a.READY_TO_LOCK).toMatchObject({ count: 1, tab: "results" });
    expect(a.VERBAL_WAITING).toMatchObject({ count: 1, tab: "results" });
  });
  test("without a Results tab the lock / verbal rows stay on the overview", () => {
    expect(by(false).READY_TO_LOCK.tab).toBe("overview");
  });
  test("a zero row is not listed; nothing waiting = empty list", () => {
    expect(ov.attentionRows([row("x", 1, "Maths", { tabulated: true })], { results: true })).toEqual([]);
  });
});

describe("progress strip", () => {
  test("sums scripts, given out, back, 2nd checks and papers; oral-only papers are not scripts", () => {
    const rows = [
      row("a", 3, "Bangla", { students: 17, rounds: [rd(1, { assigned: 17, scriptsBack: 17 }), rd(2, { handedIn: 9 }), rd(3)] }),
      row("b", 3, "Maths", { students: 17, tabulated: true, rounds: [rd(1, { assigned: 17, scriptsBack: 17 }), rd(2, { handedIn: 17 }), rd(3)] }),
      row("q", 1, "Quran", { students: 8, phase: "ORAL_PULLED", readyToTabulate: true }),
    ];
    expect(ov.progressOf(rows, new Set(["q"]))).toEqual({ scripts: 34, givenOut: 34, back: 34, secondDone: 26, papers: 3, locked: 1, ready: 1 });
  });
});

describe("all papers order", () => {
  test("late first, then by what needs action, then the longest in its phase", () => {
    const rows = [
      row("done", 1, "Maths", { tabulated: true, phase: "TABULATED" }),
      row("run", 2, "Maths", { phase: "R2_CHECKING" }),
      row("ready", 3, "Maths", { phase: "READY", readyToTabulate: true, phaseSince: "2026-12-19T00:00:00Z" }),
      row("ready-old", 3, "Arabic", { phase: "READY", readyToTabulate: true, phaseSince: "2026-12-10T00:00:00Z" }),
      row("diff", 4, "Maths", { phase: "DIFFERENCES_OPEN", openDifferences: 2 }),
      row("late", 5, "Maths", { batches: [batch({ daysHeld: 3 })] }),
    ];
    expect(ov.sortPapers(rows, NOW).map((r) => r.paperId)).toEqual(["late", "diff", "ready-old", "ready", "run", "done"]);
  });
  test("days since a time; unknown or future is handled", () => {
    expect(ov.daysSince("2026-12-17T12:00:00Z", NOW)).toBe(3);
    expect(ov.daysSince(null, NOW)).toBeNull();
    expect(ov.daysSince("2026-12-25T00:00:00Z", NOW)).toBe(0);
  });
  test("who holds a paper: distinct teachers of bundles still out", () => {
    const r = row("p", 1, "Maths", { batches: [batch({ teacherName: "Salma" }), batch({ batchId: "x", teacherName: "Salma" }), batch({ batchId: "y", teacherName: "Rahim", left: null })] });
    expect(ov.holderNames(r)).toEqual(["Salma"]);
  });
});

describe("verbal (মৌখিক) marks per class", () => {
  const papers = [
    { id: "q", components: [{ component: "ORAL" }] },
    { id: "nb", components: [{ component: "FINAL" }, { component: "ORAL" }] },
    { id: "k", components: [{ component: "FINAL" }] },
  ];
  test("sets: any oral component, and oral-only", () => {
    const s = ov.oralPaperSets(papers);
    expect([...s.any].sort()).toEqual(["nb", "q"]);
    expect([...s.only]).toEqual(["q"]);
  });
  test("per class: oral-only from the board phase, mixed from the marks", () => {
    const rows = [
      row("q", 1, "Quran", { phase: "ORAL_PULLED" }),
      row("nb", 1, "Bangla", { phase: "R1_CHECKING" }),
      row("k", 1, "Maths"),
      row("q2", 2, "Quran", { phase: "ORAL_NOT_PULLED" }),
    ];
    const s = ov.oralPaperSets([...papers, { id: "q2", components: [{ component: "ORAL" }] }]);
    expect(ov.verbalPerClass(rows, s.any, new Map([["nb", false]]))).toEqual([
      { classId: "c1", className: "Class 1", level: 1, papers: 2, inCount: 1 },
      { classId: "c2", className: "Class 2", level: 2, papers: 1, inCount: 0 },
    ]);
    expect(ov.verbalPerClass(rows, s.any, new Map([["nb", true]]))[0].inCount).toBe(2);
  });
  test("a locked paper counts as in", () => {
    const rows = [row("nb", 1, "Bangla", { tabulated: true, phase: "TABULATED" })];
    expect(ov.verbalPerClass(rows, new Set(["nb"]), new Map())[0]).toMatchObject({ papers: 1, inCount: 1 });
  });
});

describe("paper page", () => {
  const sb = (id: string, saved = true) => ({ id, schoolId: id, name: id, saved });
  const bundle = (o: Record<string, unknown>) => ({
    id: "x", round: 1, teacherName: "Salma", status: "RETURNED", students: [sb("s1"), sb("s2")], issuedAt: "2026-12-05T00:00:00Z",
    submittedAt: "2026-12-09T00:00:00Z", returnedAt: "2026-12-10T00:00:00Z", ...o,
  });
  test("timeline: one entry per round; hand-in / back only once every bundle is in; cancelled bundles ignored", () => {
    const t = pg.timelineOf([
      bundle({}),
      bundle({ id: "y", round: 2, teacherName: "Karim", status: "ACCEPTED", issuedAt: "2026-12-11T00:00:00Z", submittedAt: null, returnedAt: null, students: [sb("s1"), sb("s2", false)] }),
      bundle({ id: "z", round: 2, status: "CANCELLED", issuedAt: "2026-12-01T00:00:00Z" }),
    ]);
    expect(t).toEqual([
      { round: 1, teachers: ["Salma"], students: 2, saved: 2, givenAt: "2026-12-05T00:00:00Z", handedInAt: "2026-12-09T00:00:00Z", backAt: "2026-12-10T00:00:00Z" },
      { round: 2, teachers: ["Karim"], students: 2, saved: 1, givenAt: "2026-12-11T00:00:00Z", handedInAt: null, backAt: null },
    ]);
  });
  test("2nd-check state: mismatch > settled > agreed / checking > not checked", () => {
    const bs = [bundle({}), bundle({ id: "y", round: 2, students: [sb("s1"), sb("s3")], submittedAt: "2026-12-15T00:00:00Z" }), bundle({ id: "w", round: 2, students: [sb("s4")], submittedAt: null, status: "ACCEPTED" })];
    const diffs = [{ studentId: "s1", open: true }, { studentId: "s1", open: false }, { studentId: "s2", open: false }];
    expect(pg.studentCheckState("s1", bs, diffs)).toEqual({ state: "MISMATCH", open: 1 });
    expect(pg.studentCheckState("s2", bs, diffs)).toEqual({ state: "SETTLED", open: 0 });
    expect(pg.studentCheckState("s3", bs, diffs).state).toBe("AGREED");
    expect(pg.studentCheckState("s4", bs, diffs).state).toBe("CHECKING");
    expect(pg.studentCheckState("s9", bs, diffs).state).toBe("NOT_CHECKED");
  });
});
