/**
 * reportCardMath — the pure arithmetic of a report card (EX-5, D-#377).
 *
 * Nothing in this file touches the database, so the acceptance test is a direct comparison
 * with the paper the school actually issued.
 *
 * Owner ruling 23 Dec 2026 (replaces the old "every subject counts" rule the 2026 cards were
 * first read with): Quran and Arabic are NOT counted in the GPA at all, for every class.
 * GPA = mean of the points of the GENERAL subjects only. An F in a general subject forces the
 * whole card to 0.00 / F; an F in Quran or Arabic never does. Quran and Arabic rows still
 * show their marks, point and letter, and their marks stay in the Total row.
 *
 * Owner ruling 23 Dec 2026 (D-#1734): a subject's total is a WHOLE number, .5 up, and the grade
 * comes from that whole number (79.5 → 80 → A+). Total, highest and GPA follow from it. The
 * component marks behind it stay as entered.
 *
 * Owner ruling 24 Dec 2026: the pass mark for Quran is 50% (15 of 30, 25 of 50, 50 of 100). Below
 * it the Quran grade is F; from 50% up the exam's own scale applies. Every other subject keeps the scale.
 */
import type { GradeLetter } from "@scd/shared";

export interface GradeBandLike {
  letter: GradeLetter;
  point: number;
  minPercent: number;
  maxPercent: number;
}

export interface SubjectRowInput {
  subject: string;
  /** Σ of the component values already converted onto their component scales. */
  obtained: number;
  /** Σ of the paper's component maxima — 100 for a well-formed paper. */
  fullMarks: number;
}

/** Subjects kept out of the GPA (owner 23 Dec 2026). Their marks still count in the total. */
export const SEPARATE_SUBJECTS: readonly string[] = ["QURAN", "ARABIC"];

export const isSeparateSubject = (subject: string): boolean => SEPARATE_SUBJECTS.includes(subject.toUpperCase());

/** Subjects with a pass mark of their own, in percent of the subject's full marks. */
const SUBJECT_PASS_PERCENT: Readonly<Record<string, number>> = { QURAN: 50 };

export const subjectPassPercent = (subject: string): number | null => SUBJECT_PASS_PERCENT[subject.toUpperCase()] ?? null;

/** What `computeTotals` needs of a row. `point`/`letter` are null for an absent Quran-exam row. */
export interface TotalsRowInput {
  subject: string;
  obtained: number;
  fullMarks: number;
  point: number | null;
  letter: string | null;
}

export interface SubjectRow extends SubjectRowInput {
  percent: number;
  point: number;
  letter: GradeLetter;
  /** Cohort maximum for this subject — derived, never stored (D-#377e). */
  highest: number | null;
}

export interface CardTotals {
  totalObtained: number;
  totalFullMarks: number;
  /** Mean of the SUBJECT points, 2 dp — NOT a percentage of the total. */
  gpa: number;
  letter: GradeLetter;
  /** True when the any-F rule fired; lets the card explain the 0.00 rather than just show it. */
  failedBySubject: boolean;
  failedSubjects: string[];
}

/** Band a percentage onto a scale. The scale is validated elsewhere to cover 0..100. */
export function bandFor(scale: readonly GradeBandLike[], percent: number): GradeBandLike {
  const sorted = [...scale].sort((a, b) => b.minPercent - a.minPercent);
  return sorted.find((b) => percent >= b.minPercent) ?? sorted[sorted.length - 1];
}

/** `bandFor`, with the subject's own pass mark: below it, the scale's lowest band (F). */
export function subjectBandFor(scale: readonly GradeBandLike[], subject: string, percent: number): GradeBandLike {
  const pass = subjectPassPercent(subject);
  return bandFor(scale, pass !== null && percent < pass ? 0 : percent);
}

/** Round to 2 dp the way the printed GPA column does (4.80, 4.67, 3.81). */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** A mark as a whole number, .5 up. The epsilon absorbs float sums (17.7 + 61.8 = 79.49999…). */
export function roundMark(n: number): number {
  return Math.floor(n + 0.5 + 1e-9);
}

/** One subject row. `obtained` and `highest` become whole numbers here. `percent` is obtained/fullMarks — for a well-formed paper fullMarks is
 *  100, so the percentage and the obtained mark coincide, exactly as on the card. */
export function computeSubjectRow(
  input: SubjectRowInput,
  scale: readonly GradeBandLike[],
  highest: number | null = null,
): SubjectRow {
  const obtained = roundMark(input.obtained);
  const percent = input.fullMarks > 0 ? (obtained / input.fullMarks) * 100 : 0;
  const band = subjectBandFor(scale, input.subject, percent);
  return {
    ...input,
    obtained,
    percent: round2(percent),
    point: band.point,
    letter: band.letter,
    highest: highest === null ? null : roundMark(highest),
  };
}

/**
 * Totals + GPA.
 *
 * GPA = arithmetic mean of the GENERAL subjects' points (everything except Quran and Arabic),
 * 2 dp. An F in a general subject ⇒ gpa 0.00 and letter F, whatever the total. The total
 * includes every row, Quran and Arabic too.
 */
export function computeTotals(
  rows: readonly TotalsRowInput[],
  scale: readonly GradeBandLike[],
  failRule: "ANY_SUBJECT_F" = "ANY_SUBJECT_F",
): CardTotals {
  const totalObtained = rows.reduce((s, r) => s + r.obtained, 0);
  const totalFullMarks = rows.reduce((s, r) => s + r.fullMarks, 0);

  const general = rows.filter((r) => !isSeparateSubject(r.subject));
  const failedSubjects = general.filter((r) => r.letter === "F").map((r) => r.subject);
  const failedBySubject = failRule === "ANY_SUBJECT_F" && failedSubjects.length > 0;

  if (!rows.length) {
    return { totalObtained: 0, totalFullMarks: 0, gpa: 0, letter: "F", failedBySubject: false, failedSubjects: [] };
  }

  if (failedBySubject) {
    return { totalObtained, totalFullMarks, gpa: 0, letter: "F", failedBySubject: true, failedSubjects };
  }

  const counted = general.filter((r) => r.point !== null);
  // No general subject to average (only Quran/Arabic on the card): nothing to grade.
  if (!counted.length) {
    return { totalObtained, totalFullMarks, gpa: 0, letter: "F", failedBySubject: false, failedSubjects: [] };
  }
  const gpa = round2(counted.reduce((s, r) => s + (r.point ?? 0), 0) / counted.length);
  // The overall letter bands the ROUNDED GPA on the same table (4.80→A, 3.90→A-, 3.17→B).
  const letter = letterForGpa(scale, gpa);
  return { totalObtained, totalFullMarks, gpa, letter, failedBySubject: false, failedSubjects: [] };
}

/** Map a GPA onto a letter by POINT, not percent — the printed cards band 4.80→A, 3.90→A-. */
export function letterForGpa(scale: readonly GradeBandLike[], gpa: number): GradeLetter {
  const sorted = [...scale].sort((a, b) => b.point - a.point);
  return (sorted.find((b) => gpa >= b.point) ?? sorted[sorted.length - 1]).letter;
}

/** Cohort maximum per subject — derived at render, never stored, because it moves the
 *  moment any single mark is corrected (D-#377e). */
export function highestBySubject(all: readonly { subject: string; obtained: number }[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of all) {
    const cur = out.get(r.subject);
    if (cur === undefined || r.obtained > cur) out.set(r.subject, r.obtained);
  }
  return out;
}
