/** The pure part of the fee lines on Daily Entry. Synthetic data only. */
import {
  feeAmountChanged,
  feeLinesTouched,
  feePaidBefore,
  fillFeeLines,
  handFeeLine,
  readFeeForm,
  type PastFeePosting,
} from "../../../app/src/lib/financeInput";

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

  it("keeps the old rules for a hand line", () => {
    expect(readFeeForm([hand(null, "50")], plain).problem).toBe("NO_HEAD");
    expect(readFeeForm([hand("MEAL", "")], plain).problem).toBe("NO_AMOUNT");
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

describe("feePaidBefore", () => {
  const posting = (id: string, date: string, extra: Partial<PastFeePosting> = {}): PastFeePosting => ({
    id,
    date: `${date}T00:00:00.000Z`,
    reversesPostingId: null,
    feeLines: [{ head: "TUITION", amount: 500 }],
    ...extra,
  });
  const entry = { date: "2027-03-20", heads: ["TUITION"], payer: null };

  it("finds the same head in the same month only", () => {
    const history = [posting("a", "2027-03-02"), posting("b", "2027-02-28"), posting("c", "2027-03-05", { feeLines: [{ head: "MEAL", amount: 1 }] })];
    expect(feePaidBefore(history, entry)).toEqual([{ head: "TUITION", amount: 500, date: "2027-03-02" }]);
    expect(feePaidBefore(history, { ...entry, heads: [] })).toEqual([]);
  });

  it("ignores an undone entry and its reversal", () => {
    const history = [posting("r", "2027-03-02", { reversesPostingId: "a" }), posting("a", "2027-03-02")];
    expect(feePaidBefore(history, entry)).toEqual([]);
  });

  it("keeps the guardian's and the fund's payments apart", () => {
    const history = [posting("a", "2027-03-02", { payer: "FUND" })];
    expect(feePaidBefore(history, { ...entry, payer: "GUARDIAN" })).toEqual([]);
    expect(feePaidBefore(history, { ...entry, payer: "FUND" })).toHaveLength(1);
  });
});
