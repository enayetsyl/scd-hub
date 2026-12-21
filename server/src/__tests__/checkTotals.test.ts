/** MK-4: second-check total + difference helper (app/src/lib/checkTotals.ts). Pure, no DB. */
const { computeCheckTotals, signedDiff } = require("../../../app/src/lib/checkTotals") as {
  computeCheckTotals: (inp: {
    status: string | null;
    rawMark: number | null;
    figures: Array<{ key: string; mark: number }>;
    targetKeys: string[];
    items: Array<{ key: string; ok: boolean; mark: number | string | null | undefined }>;
    absentOk: boolean | null;
  }) => { kind: "present" | "absent"; first: number | null; mine: number | null; diff: number | null } | null;
  signedDiff: (d: number, fmt: (n: number) => string) => string;
};

const figures = [{ key: "q1", mark: 5 }, { key: "q2", mark: 3 }, { key: "q3", mark: 4.5 }];
const base = { status: "PRESENT", rawMark: 12.5, figures, targetKeys: ["q1", "q2", "q3"], absentOk: null };

describe("computeCheckTotals", () => {
  it("no crosses: same total, diff 0", () => {
    const items = ["q1", "q2", "q3"].map((key) => ({ key, ok: true, mark: null }));
    expect(computeCheckTotals({ ...base, items })).toEqual({ kind: "present", first: 12.5, mine: 12.5, diff: 0 });
  });
  it("a cross replaces the first figure; half marks work", () => {
    const items = [{ key: "q1", ok: false, mark: "7" }, { key: "q2", ok: true, mark: "" }, { key: "q3", ok: false, mark: "4" }];
    expect(computeCheckTotals({ ...base, items })).toEqual({ kind: "present", first: 12.5, mine: 14, diff: 1.5 });
  });
  it("an unfinished cross makes mine unknown but keeps first", () => {
    const items = [{ key: "q1", ok: false, mark: "" }];
    expect(computeCheckTotals({ ...base, items })).toEqual({ kind: "present", first: 12.5, mine: null, diff: null });
  });
  it("a cross with no first figure is unknown, never wrong", () => {
    const items = [{ key: "q9", ok: false, mark: 2 }];
    expect(computeCheckTotals({ ...base, targetKeys: ["q9"], items })?.mine).toBeNull();
  });
  it("total-only paper", () => {
    const r = computeCheckTotals({ status: "PRESENT", rawMark: 68, figures: [{ key: "__total", mark: 68 }], targetKeys: ["__total"], items: [{ key: "__total", ok: false, mark: 70 }], absentOk: null });
    expect(r).toEqual({ kind: "present", first: 68, mine: 70, diff: 2 });
  });
  it("absent: right → no total; wrong + marks → own total, no diff", () => {
    const abs = { status: "ABSENT", rawMark: null, figures: [], targetKeys: ["q1", "q2"] };
    expect(computeCheckTotals({ ...abs, items: [], absentOk: true })).toEqual({ kind: "absent", first: null, mine: null, diff: null });
    expect(computeCheckTotals({ ...abs, items: [{ key: "q1", ok: false, mark: 4 }, { key: "q2", ok: false, mark: "2.5" }], absentOk: false }))
      .toEqual({ kind: "absent", first: null, mine: 6.5, diff: null });
    expect(computeCheckTotals({ ...abs, items: [{ key: "q1", ok: false, mark: 4 }], absentOk: false })?.mine).toBeNull();
  });
  it("no first-check mark → nothing", () => {
    expect(computeCheckTotals({ ...base, status: null, items: [] })).toBeNull();
    expect(computeCheckTotals({ ...base, rawMark: null, items: [] })).toBeNull();
  });
  it("signedDiff", () => {
    expect(signedDiff(2, String)).toBe("+2");
    expect(signedDiff(-1.5, String)).toBe("-1.5");
    expect(signedDiff(0, String)).toBe("0");
  });
});
