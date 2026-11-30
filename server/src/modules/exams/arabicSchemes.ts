/**
 * Exam script checking MK-6 — Arabic marking lists. Arabic in Class 1–5 is taught by GROUP
 * (SubjectGroup track "arabic": Book 1 / Book 2 (boys|girls) / Book 3 / Quranic Arabic), not by class,
 * and Nursery / KG have their own paper. So an ARABIC paper's question list is per STUDENT: the
 * scheme of the student's Arabic group (class 1–5) or of their class (Nursery -> NUR, KG -> KG).
 *
 * The schemes are transcribed from the approved FINAL question-paper PDFs and committed as data
 * (`data/arabicSchemes2026.json`, keyed by exam year + term below) — nothing is stored in the
 * database, so there is nothing to load on prod. A scheme whose total differs from the paper's
 * `paperFullMarks` is refused with SUM_MISMATCH (the screen then shows one total box) — the same rule
 * MK-1 applies to a question paper.
 *
 * Everything here is PURE (no DB); `ExamPaperQuestionService` does the reads.
 */
import type { ExamTerm } from "@scd/shared";
import type { PaperQuestion, QuestionList } from "./examPaperQuestions";
import schemes2026 from "./data/arabicSchemes2026.json";

export type ArabicSchemeCode = "NUR" | "KG" | "BOOK1" | "BOOK2" | "BOOK3" | "QURANIC";

export interface ArabicScheme {
  /** Bangla name of the book / level, shown in the marking screen header. */
  bookLabel: string;
  title: string;
  fullMarks: number;
  questions: ReadonlyArray<{ key: string; label: string; max: number }>;
}

export type ArabicSchemeSet = Readonly<Record<ArabicSchemeCode, ArabicScheme>>;

/** Exam (year + term) -> its scheme set. Add a year/term here when its papers are transcribed. */
const SCHEME_SETS: ReadonlyArray<{ year: number; term: ExamTerm; set: ArabicSchemeSet }> = [
  { year: 2026, term: "ANNUAL", set: schemes2026 as ArabicSchemeSet },
];

/** The scheme set for an exam's year + term; null when none was transcribed (the paper keeps one total box). */
export function arabicSchemeSetFor(year: number, term: ExamTerm): ArabicSchemeSet | null {
  return SCHEME_SETS.find((s) => s.year === year && s.term === term)?.set ?? null;
}

/** SubjectGroup.level ("Book 1", "Book 2", "Book 3", "Quranic Arabic" / "Level 4") -> scheme code.
 *  Both Book-2 groups (boys, girls) share one level string, so both map to BOOK2. */
export function schemeCodeForGroupLevel(level: string | null | undefined): ArabicSchemeCode | null {
  const l = (level ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!l) return null;
  if (l === "book 1") return "BOOK1";
  if (l === "book 2") return "BOOK2";
  if (l === "book 3") return "BOOK3";
  if (l.includes("quranic") || l === "level 4") return "QURANIC";
  return null;
}

/** Nursery (-1) and KG (0) have their own scheme; classes 1–5 go by the student's group. */
export function schemeCodeForClassLevel(classLevel: number): "NUR" | "KG" | null {
  if (classLevel === -1) return "NUR";
  if (classLevel === 0) return "KG";
  return null;
}

/** One scheme as a question list for a paper of `paperFullMarks` (SUM_MISMATCH when it does not add up). */
export function schemeQuestionList(scheme: ArabicScheme, paperFullMarks: number): QuestionList & { bookLabel: string } {
  const questions: PaperQuestion[] = scheme.questions.map((q) => ({ key: q.key, label: q.label, maxMarks: q.max }));
  const sum = questions.reduce((s, q) => s + q.maxMarks, 0);
  if (!questions.length || sum !== paperFullMarks) {
    return { questions: [], reason: "SUM_MISMATCH", draftId: null, bookLabel: scheme.bookLabel, listTotal: sum };
  }
  return { questions, reason: null, draftId: null, bookLabel: scheme.bookLabel, listTotal: sum };
}

/** The list for ONE student: class scheme (Nursery/KG), else their group's scheme, else a total box
 *  with reason NO_ARABIC_GROUP. */
export function arabicListFor(
  set: ArabicSchemeSet,
  classLevel: number,
  groupLevel: string | null | undefined,
  paperFullMarks: number,
): QuestionList & { bookLabel: string | null } {
  const code = schemeCodeForClassLevel(classLevel) ?? schemeCodeForGroupLevel(groupLevel);
  const scheme = code ? set[code] : undefined;
  if (!scheme) return { questions: [], reason: "NO_ARABIC_GROUP", draftId: null, bookLabel: null };
  return schemeQuestionList(scheme, paperFullMarks);
}
