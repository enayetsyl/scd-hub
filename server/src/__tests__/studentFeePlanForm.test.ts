/** The pure part of the "Set student fees" screen. Synthetic data only. */
import { feePlanRows, latestFeePlan, readFeePlan, type FeePlanVersion } from "../../../app/src/lib/financeInput";

const HEADS = ["TUITION", "TRANSPORT", "MEAL"];
const version: FeePlanVersion = {
  effectiveDate: "2027-01-01",
  heads: [
    { head: "TUITION", active: true, amount: 1500 },
    { head: "TRANSPORT", active: false, amount: 800 },
  ],
};

describe("latestFeePlan", () => {
  it("takes the latest effective date, and the first row on a tie", () => {
    const rows = [
      { id: "a", effectiveDate: "2027-01-01", heads: [] },
      { id: "b", effectiveDate: "2027-03-01", heads: [] },
      { id: "c", effectiveDate: "2027-03-01", heads: [] },
    ];
    expect(latestFeePlan(rows)?.id).toBe("b");
    expect(latestFeePlan([])).toBeNull();
  });
});

describe("feePlanRows", () => {
  it("starts every head off and empty without a version", () => {
    expect(feePlanRows(HEADS, null)).toEqual(HEADS.map((head) => ({ head, on: false, amount: "" })));
  });

  it("fills from the version, keeping the amount of an off head", () => {
    expect(feePlanRows(HEADS, version)).toEqual([
      { head: "TUITION", on: true, amount: "1500" },
      { head: "TRANSPORT", on: false, amount: "800" },
      { head: "MEAL", on: false, amount: "" },
    ]);
  });
});

describe("readFeePlan", () => {
  const one = (amount: string) => readFeePlan([{ head: "MEAL", on: true, amount }], null);

  it("sends the heads that are on, and the off ones the version listed", () => {
    const rows = [
      { head: "TUITION", on: false, amount: "99" },
      { head: "TRANSPORT", on: false, amount: "800" },
      { head: "MEAL", on: true, amount: "১,২০০" },
    ];
    expect(readFeePlan(rows, version)).toEqual({
      problem: null,
      heads: [
        { head: "TUITION", active: false, amount: 1500 },
        { head: "TRANSPORT", active: false, amount: 800 },
        { head: "MEAL", active: true, amount: 1200 },
      ],
    });
  });

  it("leaves out an off head the version never listed", () => {
    const rows = [
      { head: "TUITION", on: true, amount: "500" },
      { head: "MEAL", on: false, amount: "300" },
    ];
    expect(readFeePlan(rows, null).heads).toEqual([{ head: "TUITION", active: true, amount: 500 }]);
  });

  it("names the problem", () => {
    expect(readFeePlan(feePlanRows(HEADS, null), null).problem).toBe("NEED_ONE");
    expect(one("").problem).toBe("NEED_AMOUNT");
    expect(one("0").problem).toBe("NEED_AMOUNT");
    expect(one("10.5").problem).toBe("WHOLE");
    expect(one("-5").problem).toBe("BAD_AMOUNT");
    expect(one("abc").problem).toBe("BAD_AMOUNT");
  });
});
