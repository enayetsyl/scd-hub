/** Finance adoption S6 — the pure matching + day-figure maths (synthetic values only). */
import { matchItems, eximusDays, dayFigure, type EximusItem, type AppItem } from "../modules/finance/eximusCheckMath";

const ex = (rowNo: number, dateKey: string, delta: number, key: string | null, studentSchoolId: string | null = null, srcKey: string | null = null): EximusItem => ({
  rowNo, dateKey, delta, key, studentSchoolId, voucherNo: `V${rowNo}`, particulars: "p", srcKey,
});
const ap = (id: string, dateKey: string, delta: number, key: string, studentSchoolId: string | null = null, srcKey: string | null = null): AppItem => ({
  id, refId: id, refKind: "POSTING", dateKey, delta, key, studentSchoolId, srcKey, label: id,
});

test("same day, then next day; imported rows by identity", () => {
  const r = matchItems(
    [ex(1, "2026-12-08", 100, "FEE:TUITION"), ex(2, "2026-12-09", -50, "EXP:RENT"), ex(3, "2026-12-09", 70, "INC:SADAKA", null, "k3")],
    [ap("a", "2026-12-08", 100, "FEE:TUITION"), ap("b", "2026-12-10", -50, "EXP:RENT"), ap("c", "2026-12-20", 1, "INC:OTHER", null, "k3")],
  );
  expect(r.matched.map((m) => m.how).sort()).toEqual(["IMPORTED", "NEXT_DAY", "SAME_DAY"]);
  expect(r.eximusOnly).toEqual([]);
  expect(r.appOnly).toEqual([]);
});

test("a different head or a different student never matches", () => {
  const r = matchItems([ex(1, "2026-12-08", 100, "FEE:TUITION", "S1")], [ap("a", "2026-12-08", 100, "FEE:SESSION", "S1"), ap("b", "2026-12-08", 100, "FEE:TUITION", "S2")]);
  expect(r.matched).toEqual([]);
  expect(r.eximusOnly).toHaveLength(1);
  expect(r.appOnly).toHaveLength(2);
});

test("identical rows are interchangeable: min(n, m) pair up, the rest stay unmatched", () => {
  const r = matchItems([ex(1, "2026-12-08", 500, "FEE:TUITION"), ex(2, "2026-12-08", 500, "FEE:TUITION")], [ap("a", "2026-12-08", 500, "FEE:TUITION")]);
  expect(r.matched).toHaveLength(1);
  expect(r.eximusOnly.map((e) => e.rowNo)).toEqual([2]);
  expect(r.ambiguous).toEqual([]);
});

test("not-interchangeable candidates are listed as ambiguous, never guessed", () => {
  // one Eximus row with no head rule could be either app posting (tuition or sadaka)
  const r = matchItems([ex(1, "2026-12-08", 500, null)], [ap("a1", "2026-12-08", 500, "FEE:TUITION"), ap("a2", "2026-12-08", 500, "INC:SADAKA")]);
  expect(r.matched).toEqual([]);
  expect(r.ambiguous).toHaveLength(1);
  expect(r.ambiguous[0].eximus).toHaveLength(1);
  expect(r.ambiguous[0].app).toHaveLength(2);
  expect(r.eximusOnly).toEqual([]);
  expect(r.appOnly).toEqual([]);
});

test("1 Eximus row (no student id) vs 2 app postings with different student ids is ambiguous", () => {
  const r = matchItems([ex(1, "2026-12-08", 500, "FEE:TUITION")], [ap("a1", "2026-12-08", 500, "FEE:TUITION", "S1"), ap("a2", "2026-12-08", 500, "FEE:TUITION", "S2")]);
  expect(r.matched).toEqual([]);
  expect(r.ambiguous).toHaveLength(1);
  expect(r.appOnly).toEqual([]);
  expect(r.eximusOnly).toEqual([]);
});

test("the bigger side interchangeable (same date, amount, head, student) pairs off; the rest is left over", () => {
  const r = matchItems([ex(1, "2026-12-08", 500, "FEE:TUITION", "S1")], [ap("a1", "2026-12-08", 500, "FEE:TUITION", "S1"), ap("a2", "2026-12-08", 500, "FEE:TUITION", "S1")]);
  expect(r.matched).toHaveLength(1);
  expect(r.appOnly).toHaveLength(1);
  expect(r.ambiguous).toEqual([]);
});

test("a group with no complete pairing is ambiguous as a whole", () => {
  // E1(D) and E2(D) both link only to A1(D+1)… A2(D+2) links E3 only; E1/E2 compete for A1 → nothing is guessed
  const r = matchItems(
    [ex(1, "2026-12-08", 100, "FEE:TUITION", "S1"), ex(2, "2026-12-08", 100, "FEE:TUITION", "S2"), ex(3, "2026-12-10", 100, "FEE:TUITION", "S3")],
    [ap("A1", "2026-12-09", 100, "FEE:TUITION"), ap("A2", "2026-12-09", 100, "FEE:TUITION", "S3"), ap("A3", "2026-12-11", 100, "FEE:TUITION", "S9")],
  );
  expect(r.ambiguous.length).toBeGreaterThan(0);
  expect(r.matched).toEqual([]);
});

test("same day + head + student with another amount is a possible typo (listed, still unmatched)", () => {
  const r = matchItems([ex(1, "2026-12-08", -1200, "EXP:UTILITIES")], [ap("a", "2026-12-08", -1020, "EXP:UTILITIES")]);
  expect(r.eximusOnly).toHaveLength(1);
  expect(r.appOnly).toHaveLength(1);
  expect(r.possibleTypos).toHaveLength(1);
});

test("day figures: known differences are separate; closing carries over quiet days", () => {
  const days = eximusDays(
    [
      { dateKey: "2026-12-08", branchNet: 100, excluded: false, other: false, balance: 1100 },
      { dateKey: "2026-12-08", branchNet: -30, excluded: true, other: false, balance: 1070 },
      { dateKey: "2026-12-10", branchNet: 40, excluded: false, other: true, balance: 1110 },
    ],
    1000, "2026-12-08", "2026-12-10",
  );
  expect(days.map((d) => d.closing)).toEqual([1070, 1070, 1110]);
  const f = dayFigure(days[0], 100, 1100, 1);
  expect(f).toMatchObject({ eximusNet: 100, excludedNet: -30, knownDifference: -30, netDifference: 0, closingDifference: 0, differs: false });
  const quiet = dayFigure(days[1], 0, 1100, 0);
  expect(quiet.active).toBe(false);
  const other = dayFigure(days[2], 0, 1100, 0);
  expect(other).toMatchObject({ otherBranchesNet: 40, knownDifference: 10, closingDifference: 0 });
});

test("pairing rule: same day first, ±1 day only among the rows left over (Eximus Sun+Mon vs app Mon+Tue, no student ids)", () => {
  const r = matchItems(
    [ex(1, "2026-12-06", 500, "FEE:TUITION"), ex(2, "2026-12-07", 500, "FEE:TUITION")],
    [ap("a", "2026-12-07", 500, "FEE:TUITION"), ap("b", "2026-12-08", 500, "FEE:TUITION")],
  );
  expect(r.ambiguous).toEqual([]);
  expect(r.matched.map((m) => [m.eximus.rowNo, m.app.id, m.how])).toEqual([[2, "a", "SAME_DAY"]]);
  expect(r.eximusOnly.map((e) => e.rowNo)).toEqual([1]);
  expect(r.appOnly.map((a) => a.id)).toEqual(["b"]);
});

test("a year of daily same-amount rows plus one extra app row: 900 same-day pairs, 1 appOnly, no giant group", () => {
  const day = (i: number): string => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
  const es = Array.from({ length: 900 }, (_, i) => ex(i + 1, day(i), 500, "FEE:TUITION"));
  const as = Array.from({ length: 901 }, (_, i) => ap(`a${i}`, day(i < 450 ? i : i - 1), 500, "FEE:TUITION"));
  const r = matchItems(es, as);
  expect(r.matched).toHaveLength(900);
  expect(r.matched.every((m) => m.how === "SAME_DAY")).toBe(true);
  expect(r.appOnly).toHaveLength(1);
  expect(r.eximusOnly).toEqual([]);
  expect(r.ambiguous).toEqual([]);
});

test("a listed ambiguous group is capped at 20 rows a side with a '+N more' count", () => {
  const es = Array.from({ length: 30 }, (_, i) => ex(i + 1, "2026-12-08", 500, null));
  const as = Array.from({ length: 31 }, (_, i) => ap(`a${i}`, "2026-12-08", 500, i % 2 ? "FEE:TUITION" : "INC:SADAKA"));
  const r = matchItems(es, as);
  expect(r.ambiguous).toHaveLength(1);
  expect(r.ambiguous[0].eximus).toHaveLength(20);
  expect(r.ambiguous[0].app).toHaveLength(20);
  expect(r.ambiguous[0]).toMatchObject({ moreEximus: 10, moreApp: 11 });
});

test("a big ambiguous group that mostly lies outside the window still shows its in-window rows (checked before the cap)", () => {
  // 22 rows the day before the window + 3 inside it; the app side mixes heads so nothing can be paired
  const es = [...Array.from({ length: 22 }, (_, i) => ex(i + 1, "2026-12-07", 500, null)), ...Array.from({ length: 3 }, (_, i) => ex(23 + i, "2026-12-08", 500, null))];
  const as = Array.from({ length: 26 }, (_, i) => ap(`a${i}`, "2026-12-07", 500, i % 2 ? "FEE:TUITION" : "INC:SADAKA"));
  const inWin = (k: string): boolean => k >= "2026-12-08" && k <= "2026-12-09";
  const r = matchItems(es, as, inWin);
  expect(r.ambiguous).toHaveLength(1);
  expect(r.ambiguous[0].eximus.slice(0, 3).map((e) => e.rowNo)).toEqual([23, 24, 25]);
  expect(r.ambiguous[0].eximus).toHaveLength(20);
  expect(r.ambiguous[0].moreEximus).toBe(5);
  // a group wholly outside the window is not reported at all
  expect(matchItems(es.slice(0, 22), as, inWin).ambiguous).toEqual([]);
});
