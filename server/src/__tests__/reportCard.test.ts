/**
 * Exams EX-5 tests — report-card arithmetic (docs/prd-exams.md §5.1/§5.4/§5.5, D-#377).
 *
 * The marks below are Obtained marks as printed on the real 2026 "Half Yearly-Sylhet" cards
 * (KG: Bangla, English, Math, Quran, Arabic; Five: 8 subjects). The GPA rule changed by owner
 * ruling 23 Dec 2026: Quran and Arabic are NOT in the GPA, an F in either never zeroes it, and
 * their marks stay in the Total. Totals (452, 408, ...) are unchanged; the GPAs are re-derived.
 */
import {
  computeSubjectRow,
  computeTotals,
  bandFor,
  letterForGpa,
  highestBySubject,
  round2,
  SEPARATE_SUBJECTS,
  type GradeBandLike,
} from "../modules/exams/reportCardMath";
import { DEFAULT_GRADE_SCALE } from "@scd/shared";

const scale = [...DEFAULT_GRADE_SCALE] as unknown as GradeBandLike[];

/** Build the five/eight subject rows of a card from its printed Obtained marks. */
const card = (subjects: string[], obtained: number[]) =>
  subjects.map((subject, i) => computeSubjectRow({ subject, obtained: obtained[i], fullMarks: 100 }, scale));

const KG = ["Bangla", "English", "Math", "Quran", "Arabic"];
const FIVE = ["Islam", "Bangla", "English", "Mathematics", "BGS", "Science", "Quran", "Arabic"];

// ===========================================================================
// A. Banding
// ===========================================================================

describe("A. the printed grade scale", () => {
  test.each([
    [100, "A_PLUS", 5], [80, "A_PLUS", 5],
    [79, "A", 4], [70, "A", 4],
    [69, "A_MINUS", 3.5], [60, "A_MINUS", 3.5],
    [59, "B", 3], [50, "B", 3],
    [49, "C", 2], [40, "C", 2],
    [39.99, "D", 1], [35, "D", 1], [33, "D", 1],
    [32.99, "F", 0], [32, "F", 0], [0, "F", 0],
  ])("%i%% → %s (%s points)", (pct, letter, point) => {
    const b = bandFor(scale, pct as number);
    expect(b.letter).toBe(letter);
    expect(b.point).toBe(point);
  });
});

// ===========================================================================
// B. Whole cards
// ===========================================================================

describe("B. real 2026 marks, GPA over the general subjects only", () => {
  test("Musa Bin Sadik (KG) — total 452, GPA 5.00 / A+ (Quran 4 and Arabic 5 are not averaged)", () => {
    const rows = card(KG, [89, 97, 94, 76, 96]);
    expect(rows.map((r) => r.letter)).toEqual(["A_PLUS", "A_PLUS", "A_PLUS", "A", "A_PLUS"]);
    expect(rows.map((r) => r.point)).toEqual([5, 5, 5, 4, 5]);
    const t = computeTotals(rows, scale);
    expect(t.totalObtained).toBe(452);
    expect(t.totalFullMarks).toBe(500);
    expect(t.gpa).toBe(5); // the Quran A (4 points) would have made it 4.80 under the old rule
    expect(t.letter).toBe("A_PLUS");
  });

  test("Asila Adwa (KG) — 408 / (5+5+4)/3 = 4.67 / A", () => {
    const t = computeTotals(card(KG, [82, 82, 76, 74, 94]), scale);
    expect(t.totalObtained).toBe(408);
    expect(t.gpa).toBe(4.67);
    expect(t.letter).toBe("A");
  });

  test("Barakah Binte Habib (KG) — 399 / (4+5+5)/3 = 4.67 / A", () => {
    const rows = card(KG, [77, 80, 88, 64, 90]);
    expect(rows.map((r) => r.point)).toEqual([4, 5, 5, 3.5, 5]);
    const t = computeTotals(rows, scale);
    expect(t.totalObtained).toBe(399);
    expect(t.gpa).toBe(4.67);
    expect(t.letter).toBe("A");
  });

  test("Afra Ibnat Mariam (KG) — 360 / (4+4+5)/3 = 4.33 / A", () => {
    const rows = card(KG, [76, 78, 84, 58, 64]);
    expect(rows.map((r) => r.point)).toEqual([4, 4, 5, 3, 3.5]);
    const t = computeTotals(rows, scale);
    expect(t.totalObtained).toBe(360);
    expect(t.gpa).toBe(4.33);
    expect(t.letter).toBe("A");
  });

  test("Abdullah Mutammim (KG) — 291 / (2+3.5+2)/3 = 2.50 / C", () => {
    const rows = card(KG, [40, 67, 49, 71, 64]);
    expect(rows.map((r) => r.point)).toEqual([2, 3.5, 2, 4, 3.5]);
    const t = computeTotals(rows, scale);
    expect(t.totalObtained).toBe(291);
    expect(t.gpa).toBe(2.5);
    expect(t.letter).toBe("C");
  });
});

// ===========================================================================
// C. The any-F rule — the one no total-based rule reproduces
// ===========================================================================

describe("C. a single F fails the whole card (D-#377d)", () => {
  test("Wafiq Bin Hasan (KG) — 235, Bangla F → 0.00 / F", () => {
    const rows = card(KG, [27, 62, 49, 57, 40]);
    expect(rows[0].letter).toBe("F");
    const t = computeTotals(rows, scale);
    expect(t.totalObtained).toBe(235);
    expect(t.gpa).toBe(0);
    expect(t.letter).toBe("F");
    expect(t.failedBySubject).toBe(true);
    expect(t.failedSubjects).toEqual(["Bangla"]);
  });

  test("Rehana Bint Mustafa (Five) — 552/800 with ONE Maths F → 0.00 / F", () => {
    const rows = card(FIVE, [78, 87, 73, 28, 55, 46, 95, 90]);
    const t = computeTotals(rows, scale);
    expect(t.totalObtained).toBe(552);
    expect(t.totalFullMarks).toBe(800);
    // 552/800 = 69% — a strong card by any total-based rule. The single F overrides it.
    expect(t.gpa).toBe(0);
    expect(t.letter).toBe("F");
    expect(t.failedSubjects).toEqual(["Mathematics"]);
  });

  test("the mean of the same card WITHOUT the fail rule would have been a pass — proving the rule bites", () => {
    const rows = card(FIVE, [78, 87, 73, 28, 55, 46, 95, 90]);
    const meanPoint = round2(rows.reduce((s, r) => s + r.point, 0) / rows.length);
    expect(meanPoint).toBeGreaterThan(3); // would have banded B or better
    expect(computeTotals(rows, scale).gpa).toBe(0);
  });

  test("an F in Quran never makes the GPA 0 (owner 23 Dec 2026)", () => {
    const rows = card(KG, [89, 97, 94, 20, 96]); // Quran 20 → F
    expect(rows[3].letter).toBe("F");
    const t = computeTotals(rows, scale);
    expect(t.failedBySubject).toBe(false);
    expect(t.failedSubjects).toEqual([]);
    expect(t.gpa).toBe(5);
    expect(t.totalObtained).toBe(89 + 97 + 94 + 20 + 96); // the failed Quran marks stay in the total
  });

  test("an F in Arabic never makes the GPA 0", () => {
    const t = computeTotals(card(KG, [89, 97, 94, 76, 10]), scale);
    expect(t.failedBySubject).toBe(false);
    expect(t.gpa).toBe(5);
  });

  test("an F in a general subject still zeroes it, even when Quran and Arabic are F too", () => {
    const t = computeTotals(card(KG, [27, 97, 94, 10, 10]), scale);
    expect(t.gpa).toBe(0);
    expect(t.letter).toBe("F");
    expect(t.failedSubjects).toEqual(["Bangla"]); // general subjects only
  });

  test("Quran and Arabic are not averaged; the SEPARATE list is exactly those two", () => {
    expect([...SEPARATE_SUBJECTS]).toEqual(["QURAN", "ARABIC"]);
    const withSeparate = computeTotals(card(["BAN", "QURAN", "ARABIC"], [60, 100, 100]), scale);
    expect(withSeparate.gpa).toBe(3.5); // Bangla alone
    expect(withSeparate.totalObtained).toBe(260);
    expect(withSeparate.totalFullMarks).toBe(300);
  });

  test("an absent Quran-exam row (null point/letter) is fine: in the total at 0, never in the GPA", () => {
    const rows = [
      ...card(["BAN", "ENG"], [80, 90]),
      { subject: "QURAN", obtained: 0, fullMarks: 30, point: null, letter: null },
    ];
    const t = computeTotals(rows, scale);
    expect(t.gpa).toBe(5);
    expect(t.totalObtained).toBe(170);
    expect(t.totalFullMarks).toBe(230);
    expect(t.failedBySubject).toBe(false);
  });

  test("no F ⇒ the fail rule stays silent", () => {
    const t = computeTotals(card(KG, [89, 97, 94, 76, 96]), scale);
    expect(t.failedBySubject).toBe(false);
    expect(t.failedSubjects).toEqual([]);
  });
});

// ===========================================================================
// D. GPA → letter banding
// ===========================================================================

describe("D. letterForGpa bands by POINT", () => {
  test.each([
    [5, "A_PLUS"], [4.8, "A"], [4.6, "A"], [4, "A"],
    [3.9, "A_MINUS"], [3.5, "A_MINUS"],
    [3.17, "B"], [3, "B"],
    [2, "C"], [1.5, "D"], [1, "D"], [0.5, "F"], [0, "F"],
  ])("GPA %s → %s", (gpa, letter) => {
    expect(letterForGpa(scale, gpa as number)).toBe(letter);
  });
});

describe("D2. D is a pass (pass mark 33, owner ruling 20 Dec 2026)", () => {
  const row = (subject: string, pct: number) => {
    const b = bandFor(scale, pct);
    return { subject, obtained: pct, fullMarks: 100, letter: b.letter, point: b.point } as never;
  };
  test("35% → D, point 1, not failed; 32% → F, failed", () => {
    expect(bandFor(scale, 35)).toMatchObject({ letter: "D", point: 1 });
    expect(bandFor(scale, 32)).toMatchObject({ letter: "F", point: 0 });
    const ok = computeTotals([row("Bangla", 35), row("English", 80)], scale);
    expect(ok.failedBySubject).toBe(false);
    expect(ok.failedSubjects).toEqual([]);
    const bad = computeTotals([row("Bangla", 32), row("English", 80)], scale);
    expect(bad.failedBySubject).toBe(true);
    expect(bad.failedSubjects).toEqual(["Bangla"]);
    expect(bad.letter).toBe("F");
  });
  test("GPA with one D is averaged, not zeroed", () => {
    const t = computeTotals([row("Bangla", 35), row("English", 80), row("Math", 80), row("Sci", 80)], scale);
    expect(t.failedBySubject).toBe(false);
    expect(t.gpa).toBe(4); // (1+5+5+5)/4
    expect(t.letter).toBe("A");
  });
});

// ===========================================================================
// E. Highest marks — derived, not stored
// ===========================================================================

describe("E. highestBySubject (§5.5)", () => {
  test("takes the cohort maximum per subject", () => {
    const highest = highestBySubject([
      { subject: "Bangla", obtained: 89 },
      { subject: "Bangla", obtained: 96 },
      { subject: "Bangla", obtained: 27 },
      { subject: "Math", obtained: 100 },
    ]);
    expect(highest.get("Bangla")).toBe(96); // Mubashshira's printed 96
    expect(highest.get("Math")).toBe(100);
  });

  test("moves the instant a mark is corrected — which is exactly why it is not stored", () => {
    const before = highestBySubject([{ subject: "Bangla", obtained: 89 }, { subject: "Bangla", obtained: 96 }]);
    expect(before.get("Bangla")).toBe(96);
    const after = highestBySubject([{ subject: "Bangla", obtained: 89 }, { subject: "Bangla", obtained: 91 }]);
    expect(after.get("Bangla")).toBe(91);
  });

  test("an empty cohort yields no entry rather than 0", () => {
    expect(highestBySubject([]).get("Bangla")).toBeUndefined();
  });
});

// ===========================================================================
// F. Edge cases
// ===========================================================================

describe("F. edges", () => {
  test("a card with no subjects does not divide by zero", () => {
    const t = computeTotals([], scale);
    expect(t.gpa).toBe(0);
    expect(t.totalObtained).toBe(0);
  });

  test("an absent component contributes 0 and can drag the subject to F", () => {
    // Azraf Bin Iman, Arabic: Perf 6 · Final Ab · Obtained 6 · F
    const row = computeSubjectRow({ subject: "Arabic", obtained: 6, fullMarks: 100 }, scale);
    expect(row.letter).toBe("F");
    expect(row.point).toBe(0);
  });

  // An exam stores its own scale (D-#377), so the order of its bands must not matter.
  test("a scale saved lowest band first grades the same", () => {
    const upward = [...scale].reverse();
    expect(bandFor(upward, 85).letter).toBe("A_PLUS");
    expect(letterForGpa(upward, 4.2)).toBe("A");
  });

  test("a subject with no full marks is 0% and F, never an A+", () => {
    expect(computeSubjectRow({ subject: "BAN", obtained: 5, fullMarks: 0 }, scale)).toMatchObject({ percent: 0, letter: "F" });
  });

  test("a card with only Quran and Arabic has GPA 0, not a broken number; the marks stay", () => {
    const t = computeTotals(card(["QURAN", "ARABIC"], [80, 90]), scale);
    expect(t).toMatchObject({ totalObtained: 170, gpa: 0, letter: "F", failedBySubject: false });
  });

  test("round2 matches the printed 2-dp GPA column", () => {
    expect(round2(4.7999999)).toBe(4.8);
    expect(round2(14 / 3)).toBe(4.67); // Abida Chowdhury's printed 4.67
  });
});

// ===========================================================================
// G. Oral (viva) subjects — Nursery & KG (owner 18 Dec 2026)
// ===========================================================================

import { buildTranscriptModel, renderTranscriptPdf } from "../modules/exams/reportCardTranscriptPdf";
import { quranOf } from "../modules/exams/services/ExamResultsOverviewService";
import type { ReportCard } from "../modules/exams/services/ReportCardService";

describe("G. 50-mark and ORAL-only subjects", () => {
  test("a 50-mark subject (Arabic 40 written + 10 oral) is graded on ITS OWN total", () => {
    // 45/50 = 90% -> A+, not 45% -> C: the percent must use the paper's own full marks.
    const r = computeSubjectRow({ subject: "ARABIC", obtained: 45, fullMarks: 50 }, scale);
    expect(r.percent).toBe(90);
    expect(r.letter).toBe("A_PLUS");
    expect(computeSubjectRow({ subject: "ARABIC", obtained: 15, fullMarks: 50 }, scale).letter).toBe("F"); // 30%
  });

  test("an ORAL-only Quran row is in the totals but not in the GPA", () => {
    const rows = [
      computeSubjectRow({ subject: "BAN", obtained: 85, fullMarks: 100 }, scale),
      computeSubjectRow({ subject: "QURAN", obtained: 40, fullMarks: 50 }, scale), // 80% -> A+
    ];
    expect(rows[1]!.letter).toBe("A_PLUS");
    const t = computeTotals(rows, scale);
    expect(t.totalObtained).toBe(125);
    expect(t.totalFullMarks).toBe(150);
    expect(t.gpa).toBe(5);
  });
});

// ===========================================================================
// H. The transcript page content (R5: N/A, never blank) and the PDF itself
// ===========================================================================

describe("G2. whole-number marks (D-#1734)", () => {
  const row = (obtained: number, fullMarks = 100) => computeSubjectRow({ subject: "BAN", obtained, fullMarks }, scale, 92.5);
  test("the grade comes from the rounded mark, .5 up", () => {
    expect(row(79.5)).toMatchObject({ obtained: 80, percent: 80, letter: "A_PLUS", point: 5, highest: 93 });
    expect(row(79.49).letter).toBe("A");
    expect(row(32.5).letter).toBe("D"); // 33 passes
    expect(row(39.5, 50).letter).toBe("A_PLUS"); // 40 of 50
  });
  test("the GPA follows the rounded marks", () => {
    expect(computeTotals([row(79.5), row(75)], scale)).toMatchObject({ totalObtained: 155, gpa: 4.5 });
  });
});

describe("G3. the Quran pass mark is 50% (owner 24 Dec 2026)", () => {
  const letter = (subject: string, obtained: number, fullMarks: number) => computeSubjectRow({ subject, obtained, fullMarks }, scale).letter;
  test.each<[number, number, string]>([[49, 100, "F"], [49.5, 100, "B"], [50, 100, "B"], [14, 30, "F"], [15, 30, "B"], [24, 50, "F"], [25, 50, "B"], [80, 100, "A_PLUS"]])(
    "Quran %p of %p → %s", (o, f, l) => expect(letter("QURAN", o, f)).toBe(l));
  test("its point is 0, and other subjects still pass at 33%", () => {
    expect(computeSubjectRow({ subject: "QURAN", obtained: 43, fullMarks: 100 }, scale)).toMatchObject({ point: 0, percent: 43 });
    expect(letter("ARABIC", 43, 100)).toBe("C");
    expect(letter("BAN", 33, 100)).toBe("D");
  });
  test("the results overview grades the Quran exam the same way", () => {
    const q = (mark: number, fullMarks: number) => quranOf({ mark, fullMarks, absent: false, sittings: 1 }, scale)!.letter;
    expect([q(43, 100), q(14, 30), q(15, 30), q(50, 100)]).toEqual(["F", "F", "B", "B"]);
  });
});

describe("H. transcript model", () => {
  const base = (subject: string, obtained: number, fullMarks: number) => computeSubjectRow({ subject, obtained, fullMarks }, scale);
  const mkCard = (): ReportCard => ({
    examName: "Annual 2026", session: "2026", term: "ANNUAL", examId: "e", publishedAt: null, comment: null,
    profile: { schoolName: "S", branch: "B", shift: "Day" },
    student: { id: "s", schoolId: "0002", name: "Kid", classLevel: 4 },
    gradeScale: scale,
    rows: [
      { ...base("QURAN", 19, 30), paperId: "", level: "Hifz 3", cells: [{ component: "ORAL", value: 19, absent: false }] },
      { ...base("MATH", 75, 100), paperId: "p2", cells: [{ component: "FINAL", value: 75, absent: false }] },
      { ...base("ARABIC", 45, 50), paperId: "p1", cells: [{ component: "FINAL", value: 36, absent: false }, { component: "ORAL", value: 9, absent: false }] },
      { subject: "QURAN", obtained: 0, fullMarks: 100, percent: 0, point: null, letter: null, highest: 90, paperId: "", level: "Nazira", cells: [{ component: "ORAL", value: null, absent: true }] },
    ],
    totals: computeTotals([base("MATH", 75, 100), base("ARABIC", 45, 50), base("QURAN", 19, 30)], scale),
  } as unknown as ReportCard);

  test("columns follow the card; a component a subject lacks prints N/A, an absent one Abs", () => {
    const m = buildTranscriptModel(mkCard());
    expect(m.components.map((c) => c.label)).toEqual(["Oral", "Semester Final"]);
    const byName = (n: string, i = 0) => m.rows.filter((r) => r.name === n)[i]!;
    expect(byName("Mathematics").cells).toEqual(["N/A", "75"]); // Maths has no Oral
    expect(byName("Arabic").cells).toEqual(["9", "36"]);
    expect(byName("Quran").cells).toEqual(["19", "N/A"]);
    expect(byName("Quran", 1).cells).toEqual(["Abs", "N/A"]);
    expect(byName("Quran", 1).point).toBe(""); // absent: no point or letter
    expect(m.rows.every((r) => r.cells.every((c) => c !== ""))).toBe(true);
  });

  test("Quran shows its level, rows print in the school's subject order, class is English", () => {
    const m = buildTranscriptModel(mkCard());
    expect(m.rows[0]!.name).toBe("Mathematics");
    expect(m.rows.find((r) => r.name === "Quran")!.level).toBe("Hifz 3");
    expect(m.classLabel).toBe("Four");
  });

  test("printed marks are whole numbers that add up; the grade comes from the whole mark", () => {
    const c = mkCard();
    c.rows = [
      { ...base("MATH", 78, 100), highest: 97.5, paperId: "p1", cells: [{ component: "CT", value: 17.5, absent: false }, { component: "FINAL", value: 60.5, absent: false }] },
      { ...base("ENG", 79.5, 100), highest: 90, paperId: "p2", cells: [{ component: "CT", value: 18, absent: false }, { component: "FINAL", value: 61.5, absent: false }] },
      { ...base("SCI", 60.5, 100), highest: 90, paperId: "p3", cells: [{ component: "FINAL", value: 60.5, absent: false }] },
    ] as unknown as ReportCard["rows"];
    const m = buildTranscriptModel(c);
    expect(m.rows.map((r) => [...r.cells, r.obtained])).toEqual([["18", "62", "80"], ["18", "60", "78"], ["N/A", "61", "61"]]);
    expect(m.rows[1]!.highest).toBe("98");
    expect(m.rows[0]!.letter).toBe("A+"); // 79.5 → 80 → A+ (owner 23 Dec 2026)
    expect(computeTotals(c.rows, scale).totalObtained).toBe(219); // 80 + 78 + 61
  });

  test("a 0.00 GPA names the failed general subjects", () => {
    const c = mkCard();
    c.totals = { totalObtained: 1, totalFullMarks: 2, gpa: 0, letter: "F", failedBySubject: true, failedSubjects: ["MATH"] };
    expect(buildTranscriptModel(c).failNote).toMatch(/0\.00 because of grade F in: Mathematics/);
    expect(buildTranscriptModel(mkCard()).failNote).toBeNull();
  });

  test("the exam name prints without its year; a Quran F between 33% and 50% is explained", () => {
    expect(buildTranscriptModel(mkCard()).examLabel).toBe("Annual");
    expect(buildTranscriptModel(mkCard()).passNote).toBeNull();
    const c = mkCard();
    c.rows[0] = { ...c.rows[0]!, ...base("QURAN", 14, 30) };
    expect(buildTranscriptModel(c).passNote).toBe("The pass mark for Quran is 50%.");
    c.rows[0] = { ...c.rows[0]!, ...base("QURAN", 5, 30) }; // an F on the common scale needs no note
    expect(buildTranscriptModel(c).passNote).toBeNull();
  });

  test("renders a PDF with one page per card", async () => {
    const pdf = await renderTranscriptPdf([mkCard(), mkCard()], "t");
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expect((pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length).toBe(2);
    expect(pdf.toString("latin1")).toMatch(/\/MediaBox \[0 0 841\.89 595\.28\]/); // A4 landscape
  });
});
