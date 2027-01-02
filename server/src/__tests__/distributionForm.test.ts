/**
 * F1 pure app helpers — distribution form logic.
 * No database, no network.
 */
const dist = require("../../../app/src/lib/distributionForm") as {
  parseCount: (text: string, max: number) => number | null;
  parsePrice: (text: string) => number | null | undefined;
  cellFor: (child: any, itemKey: string) => any;
  openChildren: (children: any[], itemKey: string) => any[];
  usedInSection: (children: any[], itemKey: string) => boolean;
  isIdleLine: (line: Record<string, number>) => boolean;
  isFirstRound: (children: any[], itemKey: string) => boolean;
  startPicks: (children: any[], itemKey: string) => Record<string, number>;
  togglePick: (picks: Record<string, number>, child: any, itemKey: string) => Record<string, number>;
  changePick: (picks: Record<string, number>, child: any, itemKey: string, delta: number) => Record<string, number>;
  buildRows: (children: any[], itemKey: string, picks: Record<string, number>) => any[];
  pickSummary: (children: any[], itemKey: string, picks: Record<string, number>) => { count: number; qty: number; leftOut: string[] };
  partPicks: (children: any[], itemKey: string, picks: Record<string, number>) => { name: string; qty: number; missing: number }[];
  pendingKey: (userId: string, sectionId: string, itemKey: string) => string;
  encodePending: (p: any) => string;
  decodePending: (raw: string | null) => any | null;
};

const BAG = "bag";
const BOOK = "book";

const child1 = { studentId: "s1", name: "Rahim", cells: [{ itemKey: BAG, planned: 1, given: 0, missing: 1 }, { itemKey: BOOK, planned: 2, given: 1, missing: 1 }] };
const child2 = { studentId: "s2", name: "Karim", cells: [{ itemKey: BAG, planned: 1, given: 1, missing: 0 }, { itemKey: BOOK, planned: 2, given: 0, missing: 2 }] };
const child3 = { studentId: "s3", name: "Salam", cells: [{ itemKey: BAG, planned: 1, given: 0, missing: 1 }] };
const children = [child1, child2, child3];

describe("parseCount", () => {
  it("parses ASCII digits", () => {
    expect(dist.parseCount("12", 99)).toBe(12);
    expect(dist.parseCount("0", 10)).toBe(0);
    expect(dist.parseCount("  7  ", 10)).toBe(7);
  });
  it("parses Bangla digits", () => {
    expect(dist.parseCount("\u09e7\u09e8", 99)).toBe(12); // ১২
    expect(dist.parseCount("\u09e6", 10)).toBe(0); // ০
    expect(dist.parseCount("  \u09ed  ", 10)).toBe(7); // ৭
  });
  it("rejects non-digits, empty, over max", () => {
    expect(dist.parseCount("", 10)).toBeNull();
    expect(dist.parseCount("  ", 10)).toBeNull();
    expect(dist.parseCount("12a", 99)).toBeNull();
    expect(dist.parseCount("12\u09e7", 99)).toBeNull();
    expect(dist.parseCount("13", 12)).toBeNull();
    expect(dist.parseCount("-1", 10)).toBeNull();
  });
});

describe("parsePrice", () => {
  it("empty means the price is left for later, never 0", () => {
    expect(dist.parsePrice("")).toBeNull();
    expect(dist.parsePrice("   ")).toBeNull();
    expect(dist.parsePrice("0")).toBe(0);
  });
  it("takes whole Taka in Latin or Bangla digits up to 100000", () => {
    expect(dist.parsePrice("830")).toBe(830);
    expect(dist.parsePrice("\u09ee\u09e9\u09e6")).toBe(830); // ৮৩০
    expect(dist.parsePrice("100000")).toBe(100000);
  });
  it("refuses fractions, signs, text and too much", () => {
    for (const text of ["10.5", "-1", "10a", "\u09f3 10", "1,000", "100001"]) {
      expect(dist.parsePrice(text)).toBeUndefined();
    }
  });
});

describe("cellFor", () => {
  it("returns cell when present", () => {
    const cell = dist.cellFor(child1, BAG);
    expect(cell).toEqual({ itemKey: BAG, planned: 1, given: 0, missing: 1 });
  });
  it("returns zeros when absent", () => {
    const cell = dist.cellFor(child1, "pen");
    expect(cell).toEqual({ itemKey: "pen", planned: 0, given: 0, missing: 0 });
  });
  it("does not mutate input", () => {
    const before = JSON.stringify(child1);
    dist.cellFor(child1, BAG);
    expect(JSON.stringify(child1)).toBe(before);
  });
});

describe("openChildren", () => {
  it("filters children with missing > 0", () => {
    const open = dist.openChildren(children, BAG);
    expect(open.map((c) => c.studentId)).toEqual(["s1", "s3"]);
  });
  it("empty when none missing", () => {
    const open = dist.openChildren(children, BOOK);
    expect(open.map((c) => c.studentId)).toEqual(["s1", "s2"]); // child1 missing 1, child2 missing 2
  });
  it("does not mutate input", () => {
    const before = JSON.stringify(children);
    dist.openChildren(children, BAG);
    expect(JSON.stringify(children)).toBe(before);
  });
});

describe("isFirstRound", () => {
  it("true when nobody has given > 0", () => {
    const fresh = [
      { studentId: "s1", name: "A", cells: [{ itemKey: BAG, planned: 1, given: 0, missing: 1 }] },
      { studentId: "s2", name: "B", cells: [{ itemKey: BAG, planned: 1, given: 0, missing: 1 }] },
    ];
    expect(dist.isFirstRound(fresh, BAG)).toBe(true);
  });
  it("false when any child has given > 0", () => {
    expect(dist.isFirstRound(children, BAG)).toBe(false); // child2 given=1
  });
  it("does not mutate input", () => {
    const before = JSON.stringify(children);
    dist.isFirstRound(children, BAG);
    expect(JSON.stringify(children)).toBe(before);
  });
});

describe("startPicks", () => {
  it("first round: full missing for each child", () => {
    const fresh = [
      { studentId: "s1", name: "A", cells: [{ itemKey: BAG, planned: 1, given: 0, missing: 1 }] },
      { studentId: "s2", name: "B", cells: [{ itemKey: BAG, planned: 1, given: 0, missing: 1 }] },
    ];
    const picks = dist.startPicks(fresh, BAG);
    expect(picks).toEqual({ s1: 1, s2: 1 });
  });
  it("later round: 0 for each child", () => {
    const picks = dist.startPicks(children, BAG);
    expect(picks).toEqual({ s1: 0, s2: 0, s3: 0 });
  });
  it("does not mutate input", () => {
    const before = JSON.stringify(children);
    dist.startPicks(children, BAG);
    expect(JSON.stringify(children)).toBe(before);
  });
});

describe("togglePick", () => {
  it("0 -> full missing", () => {
    const picks = { s1: 0, s2: 0 };
    const next = dist.togglePick(picks, child1, BAG);
    expect(next).toEqual({ s1: 1, s2: 0 });
  });
  it(">0 -> 0", () => {
    const picks = { s1: 1, s2: 0 };
    const next = dist.togglePick(picks, child1, BAG);
    expect(next).toEqual({ s1: 0, s2: 0 });
  });
  it("does not mutate input picks", () => {
    const picks = { s1: 0 };
    const before = JSON.stringify(picks);
    dist.togglePick(picks, child1, BAG);
    expect(JSON.stringify(picks)).toBe(before);
  });
});

describe("changePick", () => {
  it("clamps to 0..missing", () => {
    const picks = { s1: 0 };
    expect(dist.changePick(picks, child1, BAG, 2)).toEqual({ s1: 1 }); // missing=1
    expect(dist.changePick(picks, child1, BAG, -1)).toEqual({ s1: 0 });
  });
  it("works from existing pick", () => {
    const picks = { s1: 1 };
    expect(dist.changePick(picks, child1, BAG, -1)).toEqual({ s1: 0 });
    expect(dist.changePick(picks, child1, BAG, 1)).toEqual({ s1: 1 });
  });
  it("does not mutate input picks", () => {
    const picks = { s1: 0 };
    const before = JSON.stringify(picks);
    dist.changePick(picks, child1, BAG, 1);
    expect(JSON.stringify(picks)).toBe(before);
  });
});

describe("buildRows", () => {
  it("only qty > 0, givenBefore = cell.given", () => {
    const picks = { s1: 1, s2: 0, s3: 1 };
    const rows = dist.buildRows(children, BAG, picks);
    expect(rows).toEqual([
      { studentId: "s1", qty: 1, givenBefore: 0 },
      { studentId: "s3", qty: 1, givenBefore: 0 },
    ]);
  });
  it("empty when no picks > 0", () => {
    const rows = dist.buildRows(children, BAG, { s1: 0, s2: 0, s3: 0 });
    expect(rows).toEqual([]);
  });
  it("does not mutate inputs", () => {
    const picks = { s1: 1 };
    const beforeP = JSON.stringify(picks);
    const beforeC = JSON.stringify(children);
    dist.buildRows(children, BAG, picks);
    expect(JSON.stringify(picks)).toBe(beforeP);
    expect(JSON.stringify(children)).toBe(beforeC);
  });
});

describe("pickSummary", () => {
  it("counts picked children, sums qty, lists leftOut names", () => {
    const picks = { s1: 1, s2: 0, s3: 0 };
    const summary = dist.pickSummary(children, BAG, picks);
    expect(summary).toEqual({ count: 1, qty: 1, leftOut: ["Salam"] });
  });
  it("child with missing=0 not in leftOut", () => {
    const picks = { s1: 0, s2: 0, s3: 0 };
    const summary = dist.pickSummary(children, BAG, picks);
    expect(summary.leftOut).toEqual(["Rahim", "Salam"]); // child2 missing=0
  });
  it("does not mutate inputs", () => {
    const picks = { s1: 1 };
    const beforeP = JSON.stringify(picks);
    const beforeC = JSON.stringify(children);
    dist.pickSummary(children, BAG, picks);
    expect(JSON.stringify(picks)).toBe(beforeP);
    expect(JSON.stringify(children)).toBe(beforeC);
  });
});

describe("partPicks", () => {
  const kid = (studentId: string, given: number) => ({
    studentId, name: `Syn ${studentId}`, cells: [{ itemKey: "book", planned: 3, given, missing: 3 - given }],
  });
  const kids = [kid("none", 0), kid("part", 0), kid("rest", 1), kid("full", 0), kid("half", 1)];
  it("names only those who get some but not all of what they miss", () => {
    expect(dist.partPicks(kids, "book", { none: 0, part: 1, rest: 2, full: 3, half: 1 })).toEqual([
      { name: "Syn part", qty: 1, missing: 3 },
      { name: "Syn half", qty: 1, missing: 2 },
    ]);
  });
  it("empty when everyone gets all or nothing", () => {
    expect(dist.partPicks(kids, "book", { full: 3, rest: 2 })).toEqual([]);
  });
});

describe("pendingKey", () => {
  it("format matches spec", () => {
    expect(dist.pendingKey("u1", "secA", "bag")).toBe("dst_pending_u1_secA_bag");
  });
});

describe("encodePending / decodePending", () => {
  const validPending = {
    v: 1,
    sectionId: "secA",
    itemKey: "bag",
    rows: [{ studentId: "s1", qty: 1, givenBefore: 0 }],
    clientKey: "ck1",
  };
  it("round-trips valid payload", () => {
    const encoded = dist.encodePending(validPending);
    const decoded = dist.decodePending(encoded);
    expect(decoded).toEqual(validPending);
  });
  it("50 children stay within the 2048 bytes expo-secure-store advises, 35 well within", () => {
    const pending = (n: number) => ({
      v: 1,
      sectionId: "a".repeat(24),
      itemKey: "x".repeat(9),
      clientKey: "k".repeat(30),
      rows: Array.from({ length: n }, (_, i) => ({ studentId: String(i).padStart(24, "0"), qty: 10, givenBefore: 10 })),
    });
    expect(Buffer.byteLength(dist.encodePending(pending(35)))).toBeLessThan(1500);
    expect(Buffer.byteLength(dist.encodePending(pending(50)))).toBeLessThanOrEqual(2048);
    expect(dist.decodePending(dist.encodePending(pending(50)))).toEqual(pending(50));
  });
  it("null input -> null", () => {
    expect(dist.decodePending(null)).toBeNull();
  });
  it("bad JSON -> null", () => {
    expect(dist.decodePending("{")).toBeNull();
    expect(dist.decodePending("not json")).toBeNull();
  });
  it("wrong v -> null", () => {
    expect(dist.decodePending(JSON.stringify({ ...validPending, v: 2 }))).toBeNull();
  });
  it("missing/empty sectionId -> null", () => {
    expect(dist.decodePending(JSON.stringify({ ...validPending, sectionId: "" }))).toBeNull();
    expect(dist.decodePending(JSON.stringify({ ...validPending, sectionId: 123 }))).toBeNull();
  });
  it("missing/empty itemKey -> null", () => {
    expect(dist.decodePending(JSON.stringify({ ...validPending, itemKey: "" }))).toBeNull();
  });
  it("missing/empty clientKey -> null", () => {
    expect(dist.decodePending(JSON.stringify({ ...validPending, clientKey: "" }))).toBeNull();
  });
  it("rows not array or empty -> null", () => {
    expect(dist.decodePending(JSON.stringify({ ...validPending, rows: [] }))).toBeNull();
    expect(dist.decodePending(JSON.stringify({ ...validPending, rows: "x" }))).toBeNull();
  });
  it("row missing studentId or empty -> null", () => {
    expect(dist.decodePending(JSON.stringify({ ...validPending, rows: [{ qty: 1, givenBefore: 0 }] }))).toBeNull();
    expect(dist.decodePending(JSON.stringify({ ...validPending, rows: [{ studentId: "", qty: 1, givenBefore: 0 }] }))).toBeNull();
  });
  it("row qty not integer >=1 -> null", () => {
    expect(dist.decodePending(JSON.stringify({ ...validPending, rows: [{ studentId: "s1", qty: 0, givenBefore: 0 }] }))).toBeNull();
    expect(dist.decodePending(JSON.stringify({ ...validPending, rows: [{ studentId: "s1", qty: 1.5, givenBefore: 0 }] }))).toBeNull();
    expect(dist.decodePending(JSON.stringify({ ...validPending, rows: [{ studentId: "s1", qty: -1, givenBefore: 0 }] }))).toBeNull();
  });
  it("row givenBefore not integer >=0 -> null", () => {
    expect(dist.decodePending(JSON.stringify({ ...validPending, rows: [{ studentId: "s1", qty: 1, givenBefore: -1 }] }))).toBeNull();
    expect(dist.decodePending(JSON.stringify({ ...validPending, rows: [{ studentId: "s1", qty: 1, givenBefore: 1.5 }] }))).toBeNull();
  });
  it("does not mutate input", () => {
    const raw = JSON.stringify(validPending);
    dist.decodePending(raw);
    expect(raw).toBe(JSON.stringify(validPending));
  });
});

describe("usedInSection", () => {
  const kid = (planned: number, given: number) => ({ studentId: "s", name: "n", cells: [{ itemKey: BOOK, planned, given, missing: 0 }] });

  test("hidden only when nobody is to get it and nobody has it", () => {
    expect(dist.usedInSection([kid(0, 0), kid(0, 0)], BOOK)).toBe(false);
    expect(dist.usedInSection([kid(0, 0), kid(1, 0)], BOOK)).toBe(true);
    expect(dist.usedInSection([kid(0, 0), kid(0, 1)], BOOK)).toBe(true);
    expect(dist.usedInSection([], BOOK)).toBe(true);
  });
});

test("isIdleLine: idle only when every number of the account line is 0", () => {
  const zero = { needed: 0, taken: 0, waiting: 0, given: 0, returned: 0, returnWaiting: 0, left: 0 };
  expect(dist.isIdleLine(zero)).toBe(true);
  for (const key of Object.keys(zero)) expect(dist.isIdleLine({ ...zero, [key]: 1 })).toBe(false);
});
