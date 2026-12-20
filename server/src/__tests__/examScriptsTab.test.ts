/** Exam UX job C: the Scripts tab helpers (filters, sort, groups, top line, row buttons). Fake data only. */
export {};
type Batch = {
  batchId: string; round: number; teacherUserId: string; teacherName: string | null; students: number; saved: number;
  status: string; stage: string; left: string | null; returnRecorded: boolean; issuedAt: string; daysHeld: number;
};
type Row = {
  paperId: string; classId: string; className: string | null; classLevel: number | null; subject: string;
  tabulated: boolean; nextRound: number | null;
  rounds: Array<{ round: number; assigned: number; accepted: number; saved: number; handedIn: number; scriptsBack: number; notGivenOut: number }>;
  batches: Batch[];
};
const lib = require("../../../app/src/lib/examScriptsTab") as {
  NO_FILTERS: { classId: null; round: "all"; state: "all" };
  flattenBundles: (r: Row[]) => any[];
  applyFilters: (r: any[], f: any) => any[];
  groupByTeacher: (r: any[]) => any[];
  groupByPaper: (r: any[]) => any[];
  notGivenRows: (r: Row[], f: any) => any[];
  summarize: (r: any[]) => any;
  rowActions: (r: any, act: boolean) => any;
  isLate: (b: any) => boolean;
  classOptions: (r: any[], b: Row[]) => any[];
};

const rd = (round: number, notGivenOut = 0, handedIn = 0, assigned = 0) => ({ round, assigned, accepted: 0, saved: 0, handedIn, scriptsBack: 0, notGivenOut });
const b = (id: string, over: Partial<Batch> = {}): Batch => ({
  batchId: id, round: 1, teacherUserId: "t1", teacherName: "Teacher One", students: 10, saved: 4, status: "ACCEPTED",
  stage: "SAVING", left: "ENTER_MARKS", returnRecorded: false, issuedAt: "2026-12-10T00:00:00Z", daysHeld: 2, ...over,
});
const paper = (id: string, classId: string, level: number, subject: string, batches: Batch[], over: Partial<Row> = {}): Row => ({
  paperId: id, classId, className: `Class ${level}`, classLevel: level, subject, tabulated: false, nextRound: null,
  rounds: [rd(1), rd(2)], batches, ...over,
});

const board: Row[] = [
  paper("p1", "c3", 3, "ENGLISH", [
    b("b1", { daysHeld: 5, teacherUserId: "t1", teacherName: "Teacher One" }),
    b("b2", { round: 2, daysHeld: 1, teacherUserId: "t2", teacherName: "Teacher Two", stage: "GIVEN", status: "ISSUED", left: "ACCEPT", saved: 0 }),
  ]),
  paper("p2", "c4", 4, "MATH", [
    b("b3", { daysHeld: 3, teacherUserId: "t2", teacherName: "Teacher Two", stage: "HANDED_IN", status: "SUBMITTED", left: "RECEIVE", returnRecorded: true, saved: 10 }),
    b("b4", { daysHeld: 9, teacherUserId: "t3", teacherName: "Teacher Three", stage: "BACK", status: "RETURNED", left: null, saved: 10 }),
    b("b5", { daysHeld: 4, teacherUserId: "t3", teacherName: "Teacher Three", stage: "HANDED_IN", status: "SUBMITTED", left: "RETURN_SCRIPTS", saved: 10 }),
  ]),
  paper("p3", "c3", 3, "BANGLA", [], { nextRound: 1, rounds: [rd(1, 12), rd(2)] }),
  paper("p4", "c5", 5, "SCIENCE", [], { nextRound: 2, rounds: [rd(1, 0, 8, 8), rd(2, 8, 0, 3)] }),
];

describe("examScriptsTab", () => {
  const all = lib.flattenBundles(board);

  test("late = held more than 2 days, never at Office or back", () => {
    expect(all.find((r) => r.batchId === "b1").late).toBe(true);
    expect(all.find((r) => r.batchId === "b2").late).toBe(false); // 1 day
    expect(all.find((r) => r.batchId === "b3").late).toBe(false); // at Office
    expect(all.find((r) => r.batchId === "b4").late).toBe(false); // back, closed
    expect(all.find((r) => r.batchId === "b5").late).toBe(true);
    expect(lib.isLate({ left: "ENTER_MARKS", daysHeld: 2 })).toBe(false);
    expect(lib.isLate({ left: "ENTER_MARKS", daysHeld: 3 })).toBe(true);
  });

  test("filters: class, round, state", () => {
    const ids = (f: any) => lib.applyFilters(all, { ...lib.NO_FILTERS, ...f }).map((r) => r.batchId).sort();
    expect(ids({})).toEqual(["b1", "b2", "b3", "b4", "b5"]);
    expect(ids({ classId: "c4" })).toEqual(["b3", "b4", "b5"]);
    expect(ids({ round: 2 })).toEqual(["b2"]);
    expect(ids({ state: "teacher" })).toEqual(["b1", "b2"]);
    expect(ids({ state: "handedIn" })).toEqual(["b5"]);
    expect(ids({ state: "office" })).toEqual(["b3"]);
    expect(ids({ state: "late" })).toEqual(["b1", "b5"]);
  });

  test("by teacher: most days held first, finished bundles apart, teachers with nothing open are left out", () => {
    const g = lib.groupByTeacher(all);
    expect(g.map((x) => x.teacherUserId)).toEqual(["t1", "t3", "t2"]); // max open days 5, 4, 3
    const t3 = g.find((x) => x.teacherUserId === "t3");
    expect(t3.open.map((r: any) => r.batchId)).toEqual(["b5"]);
    expect(t3.done.map((r: any) => r.batchId)).toEqual(["b4"]);
    const onlyDone = lib.groupByTeacher(all.filter((r) => r.batchId === "b4"));
    expect(onlyDone).toEqual([]);
    const t2 = g.find((x) => x.teacherUserId === "t2");
    expect(t2.open.map((r: any) => r.daysHeld)).toEqual([3, 1]);
    expect(t2.scripts).toBe(20);
  });

  test("by paper: the paper with the longest-held bundle first", () => {
    expect(lib.groupByPaper(all).map((g) => g.paperId)).toEqual(["p1", "p2"]);
  });

  test("not given out: papers with scripts waiting, class order, filters apply", () => {
    const rows = lib.notGivenRows(board, lib.NO_FILTERS);
    expect(rows.map((r) => [r.paperId, r.round, r.waiting])).toEqual([["p3", 1, 12], ["p4", 2, 5]]);
    expect(lib.notGivenRows(board, { ...lib.NO_FILTERS, round: 2 }).map((r) => r.paperId)).toEqual(["p4"]);
    expect(lib.notGivenRows(board, { ...lib.NO_FILTERS, classId: "c3" }).map((r) => r.paperId)).toEqual(["p3"]);
  });

  test("top line counts", () => {
    expect(lib.summarize(all)).toEqual({ scripts: 20, teachers: 2, late: 2, notAccepted: 1, forOffice: 1 });
  });

  test("class options include classes with waiting scripts, in class order", () => {
    expect(lib.classOptions(all, board).map((c) => c.classId)).toEqual(["c3", "c4", "c5"]);
  });

  test("row buttons: none for a supervisor; otherwise by stage", () => {
    const none = { remind: false, takeBack: false, receive: false, handIn: false };
    expect(lib.rowActions({ left: "ENTER_MARKS", stage: "SAVING" }, false)).toEqual(none);
    expect(lib.rowActions({ left: "ACCEPT", stage: "GIVEN" }, true)).toEqual({ remind: true, takeBack: true, receive: false, handIn: false });
    expect(lib.rowActions({ left: "ENTER_MARKS", stage: "SAVING" }, true)).toEqual({ remind: true, takeBack: true, receive: false, handIn: true });
    expect(lib.rowActions({ left: "RETURN_SCRIPTS", stage: "HANDED_IN" }, true)).toEqual({ remind: true, takeBack: false, receive: false, handIn: false });
    expect(lib.rowActions({ left: "RECEIVE", stage: "HANDED_IN" }, true)).toEqual({ remind: false, takeBack: false, receive: true, handIn: false });
    expect(lib.rowActions({ left: null, stage: "BACK" }, true)).toEqual(none);
  });
});
