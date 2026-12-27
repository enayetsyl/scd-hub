/** The pure part of the fee lines on Daily Entry. Synthetic data only. */
export {}; // a module of its own, so its names do not clash with other test files
// The app file is loaded at run time: it lies outside the server's rootDir (same way as attachRows.test.ts).
type Line = { head: string | null; amount: string; set: number | null; other: number };
type Head = { head: string; amount: number; fundPart: number; guardianPart: number };
type Paid = { head: string; amount: number; date: string; payer: string | null };
type Day = { effectiveDate: string };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const {
  feeAmountChanged,
  feeLinesTouched,
  changeFee,
  defaultPlanDate,
  feePaidFor,
  feeSaveBlocked,
  fundPaidHeads,
  isAnswerFor,
  laterPlanDate,
  fillFeeLines,
  handFeeLine,
  readFeeForm,
} = require("../../../app/src/lib/financeInput") as {
  feeAmountChanged: (line: Line) => boolean;
  feeLinesTouched: (lines: Line[] | null) => boolean;
  changeFee: (lines: Line[] | null, change: object, ask: () => Promise<boolean>) => Promise<object | null>;
  defaultPlanDate: (today: string, start: Day | null) => string;
  feePaidFor: (paid: Paid[], entry: { heads: string[]; payer: string | null }) => Paid[];
  feeSaveBlocked: (s: { loading: boolean; failed: boolean; byHand: boolean }) => boolean;
  fundPaidHeads: (heads: Head[], payer: string | null) => { head: string; amount: number }[];
  isAnswerFor: (asked: { studentId: string; date: string }, answered: { studentId?: string; date?: string | null } | undefined) => boolean;
  laterPlanDate: (versions: Day[], date: string) => string | null;
  fillFeeLines: (heads: Head[], payer: string | null, supported: boolean) => Line[];
  handFeeLine: () => Line;
  readFeeForm: (
    form: Line[],
    opts: { supported: boolean; payer: string | null; coverage: { head: string }[] },
  ) => { lines: { head: string; amount: number }[]; total: number; problem: string | null };
};

const HEADS = [
  { head: "TUITION", amount: 1500, fundPart: 1000, guardianPart: 500 },
  { head: "TRANSPORT", amount: 800, fundPart: 0, guardianPart: 800 },
  { head: "REVISION", amount: 600, fundPart: 600, guardianPart: 0 },
];
const plain = { supported: false, payer: null, coverage: [] };
const fund = { supported: true, payer: "FUND", coverage: [{ head: "TUITION" }, { head: "REVISION" }] };

describe("fillFeeLines", () => {
  it("fills every head in order without support", () => {
    expect(fillFeeLines(HEADS, null, false).map((l) => [l.head, l.amount, l.set, l.other])).toEqual([
      ["TUITION", "1500", 1500, 0],
      ["TRANSPORT", "800", 800, 0],
      ["REVISION", "600", 600, 0],
    ]);
  });

  it("fills nothing before the payer of a supported student is chosen", () => {
    expect(fillFeeLines(HEADS, null, true)).toEqual([]);
  });

  it("fills the guardian's part and leaves out a zero part", () => {
    expect(fillFeeLines(HEADS, "GUARDIAN", true).map((l) => [l.head, l.set, l.other])).toEqual([
      ["TUITION", 500, 1000],
      ["TRANSPORT", 800, 0],
    ]);
  });

  it("fills the fund's part", () => {
    expect(fillFeeLines(HEADS, "FUND", true).map((l) => [l.head, l.set, l.other])).toEqual([
      ["TUITION", 1000, 500],
      ["REVISION", 600, 0],
    ]);
  });
});

describe("changed mark", () => {
  const [line] = fillFeeLines([{ head: "TUITION", amount: 1000, fundPart: 0, guardianPart: 1000 }], null, false);

  it("compares numbers, Bangla digits and commas included", () => {
    for (const amount of ["1000", "1,000", "১০০০", "১,০০০"]) expect(feeAmountChanged({ ...line, amount })).toBe(false);
    expect(feeAmountChanged({ ...line, amount: "৯০০" })).toBe(true);
    expect(feeAmountChanged({ ...line, amount: "" })).toBe(false);
    expect(feeAmountChanged({ ...handFeeLine(), amount: "900" })).toBe(false);
  });

  it("knows when filling again would lose typing", () => {
    expect(feeLinesTouched(null)).toBe(false);
    expect(feeLinesTouched([{ ...line, amount: "১০০০" }])).toBe(false);
    expect(feeLinesTouched([{ ...line, amount: "" }])).toBe(true);
    expect(feeLinesTouched([{ ...line, amount: "900" }])).toBe(true);
    expect(feeLinesTouched([line, handFeeLine()])).toBe(true);
  });
});

describe("readFeeForm", () => {
  const filled = fillFeeLines(HEADS, null, false);
  const hand = (head: string | null, amount: string) => ({ ...handFeeLine(), head, amount });

  it("drops a plan line left empty or 0, and totals the rest", () => {
    const rows = [filled[0], { ...filled[1], amount: "" }, { ...filled[2], amount: "০" }];
    expect(readFeeForm(rows, plain)).toEqual({ lines: [{ head: "TUITION", amount: 1500 }], total: 1500, problem: null });
  });

  it("refuses when no head has an amount", () => {
    expect(readFeeForm([], plain).problem).toBe("NOTHING");
    expect(readFeeForm([{ ...filled[0], amount: "" }, handFeeLine()], plain).problem).toBe("NOTHING");
  });

  it("drops a hand line with 0 or nothing, and refuses an amount without a head", () => {
    expect(readFeeForm([filled[0], hand("MEAL", ""), hand("OTHER", "০"), hand(null, "")], plain)).toEqual({
      lines: [{ head: "TUITION", amount: 1500 }],
      total: 1500,
      problem: null,
    });
    expect(readFeeForm([hand("MEAL", "0")], plain).problem).toBe("NOTHING");
    expect(readFeeForm([hand(null, "50")], plain).problem).toBe("NO_HEAD");
    expect(readFeeForm([{ ...filled[0], amount: "x" }], plain).problem).toBe("BAD_AMOUNT");
  });

  it("refuses the same head twice", () => {
    expect(readFeeForm([filled[0], hand("TUITION", "100")], plain).problem).toBe("DUPLICATE");
  });

  it("needs a payer for a supported student", () => {
    expect(readFeeForm([], { ...fund, payer: null }).problem).toBe("WHO_PAYS");
  });

  it("refuses a head the fund does not cover, for the fund only", () => {
    const rows = [hand("TRANSPORT", "800")];
    expect(readFeeForm(rows, fund).problem).toBe("NOT_COVERED");
    expect(readFeeForm(rows, { ...fund, payer: "GUARDIAN" }).problem).toBeNull();
    expect(readFeeForm(fillFeeLines(HEADS, "FUND", true), fund).problem).toBeNull();
  });
});

describe("second payment warning", () => {
  const paid = (payer: string | null) => [{ head: "TUITION", amount: 500, date: "2027-03-02", payer }];

  it("shows only heads on the form, and keeps the guardian's and the fund's payments apart", () => {
    expect(feePaidFor(paid(null), { heads: ["TUITION"], payer: null })).toHaveLength(1);
    expect(feePaidFor(paid(null), { heads: ["MEAL"], payer: null })).toEqual([]);
    expect(feePaidFor(paid("FUND"), { heads: ["TUITION"], payer: "GUARDIAN" })).toEqual([]);
    expect(feePaidFor(paid("FUND"), { heads: ["TUITION"], payer: "FUND" })).toHaveLength(1);
  });
});

describe("what the screen wires together", () => {
  const typed = fillFeeLines(HEADS, null, false).map((l, i) => (i ? l : { ...l, amount: "1" }));

  it("ignores an answer for another student or date", () => {
    const asked = { studentId: "s1", date: "2027-01-05" };
    expect(isAnswerFor(asked, { ...asked })).toBe(true);
    expect(isAnswerFor(asked, { ...asked, studentId: "s2" })).toBe(false);
    expect(isAnswerFor(asked, { ...asked, date: "2027-01-06" })).toBe(false);
    expect(isAnswerFor(asked, undefined)).toBe(false);
  });

  it("asks before refilling only when typing would be lost, and No keeps the old choice", async () => {
    let asked = 0;
    const no = async () => (asked++, false);
    expect(await changeFee(null, { date: "2027-01-06" }, no)).toEqual({ byHand: false, feeLines: null });
    expect(asked).toBe(0);
    expect(await changeFee(typed, { studentId: "s2" }, no)).toBeNull();
    expect(asked).toBe(1);
    expect(await changeFee(typed, { payer: "FUND" }, async () => true)).toEqual({ payer: "FUND", feeLines: null });
  });

  it("forgets the payer with a new student", async () => {
    expect(await changeFee(null, { studentId: "s2" }, async () => true)).toEqual({ studentId: "s2", payer: null, byHand: false, feeLines: null });
  });

  it("blocks saving while the plan loads or failed, until retried or typed by hand", () => {
    expect(feeSaveBlocked({ loading: true, failed: false, byHand: true })).toBe(true);
    expect(feeSaveBlocked({ loading: false, failed: true, byHand: false })).toBe(true);
    expect(feeSaveBlocked({ loading: false, failed: true, byHand: true })).toBe(false);
    expect(feeSaveBlocked({ loading: false, failed: false, byHand: false })).toBe(false);
  });

  it("shows the guardian the heads the fund pays in full, outside the lines", () => {
    expect(fundPaidHeads(HEADS, "GUARDIAN")).toEqual([{ head: "REVISION", amount: 600 }]);
    expect(fundPaidHeads(HEADS, "FUND")).toEqual([]);
    expect(fundPaidHeads(HEADS, null)).toEqual([]);
  });
});

describe("the date a fee version counts from", () => {
  const versions = [{ effectiveDate: "2027-03-01" }, { effectiveDate: "2027-01-01" }];

  it("is today or the starting version's day, whichever is later", () => {
    expect(defaultPlanDate("2026-12-27", { effectiveDate: "2027-01-01" })).toBe("2027-01-01");
    expect(defaultPlanDate("2027-02-01", { effectiveDate: "2027-01-01" })).toBe("2027-02-01");
    expect(defaultPlanDate("2027-02-01", null)).toBe("2027-02-01");
  });

  it("knows when a later version already exists", () => {
    expect(laterPlanDate(versions, "2026-12-27")).toBe("2027-01-01");
    expect(laterPlanDate(versions, "2027-01-01")).toBe("2027-03-01");
    expect(laterPlanDate(versions, "2027-03-01")).toBeNull();
  });
});
