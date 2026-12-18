/**
 * Read-side defaults for the ONE exam row (EX-1 on top of SY-1, docs/prd-exams.md).
 *
 * An exam written before EX-1 has no status, no grade scale and no CT rule. Hydrated
 * documents get the schema defaults (models/Exam.ts); a `.lean()` reader — or anything
 * that never went through mongoose — gets the SAME defaults from these helpers. Pure on
 * purpose (no mongoose import), so a test that mocks the model still exercises them.
 */
import { CT_AGGREGATION_DEFAULT_BEST_N, DEFAULT_GRADE_SCALE } from "@scd/shared";
import type { CtAggregationMode, ExamRecheckMode, ExamStatus, GradeLetter } from "@scd/shared";

export interface GradeBand {
  letter: GradeLetter;
  point: number;
  minPercent: number;
  maxPercent: number;
}

export interface CtAggregation {
  mode: CtAggregationMode;
  bestN?: number;
}

/** A fresh copy of the printed 2026 scale — never hand out the frozen shared constant. */
export const defaultGradeScale = (): GradeBand[] => DEFAULT_GRADE_SCALE.map((b) => ({ ...b }));

/** MEAN of every class test, best-N kept at the shared default for when a paper switches. */
export const defaultCtAggregation = (): CtAggregation => ({ mode: "MEAN", bestN: CT_AGGREGATION_DEFAULT_BEST_N });

/** The EX fields an exam-shaped object MAY carry. The helpers take any object — a hydrated
 *  doc, a lean row, a fixture — and read only these. */
interface ExamFields {
  status?: ExamStatus | string | null;
  gradeScale?: GradeBand[] | null;
  ctAggregation?: CtAggregation | null;
}

/** The exam's status; a row with none is PLANNED. */
export const examStatus = (e: object): ExamStatus => ((e as ExamFields).status as ExamStatus | null | undefined) ?? "PLANNED";

/** The exam's grade scale; a row with none grades on the printed 2026 scale. */
export const examGradeScale = (e: object): GradeBand[] => {
  const scale = (e as ExamFields).gradeScale;
  return scale && scale.length ? scale : defaultGradeScale();
};

/** The exam's CT rule; a row with none averages every test (MEAN). */
export const examCtAggregation = (e: object): CtAggregation => (e as ExamFields).ctAggregation ?? defaultCtAggregation();

/** EF-2: a row with no recheckMode is VERIFY. */
export const examRecheckMode = (e: object | null | undefined): ExamRecheckMode =>
  ((e as { recheckMode?: ExamRecheckMode | null } | null | undefined)?.recheckMode) ?? "VERIFY";

/** A paper whose ONLY component is ORAL (Quran): no written script exists, so it has no script rounds,
 *  no custody and no "not given out" — its marks come from the locked viva paper. */
export const isOralOnly = (paper: { components?: readonly { component: string }[] | null }): boolean => {
  const comps = paper.components ?? [];
  return comps.length > 0 && comps.every((c) => c.component === "ORAL");
};

export interface DefaultPaperShape {
  components: { component: "CT" | "ADAB" | "FINAL" | "ORAL"; maxMarks: number }[];
  paperFullMarks: number;
}

/**
 * EF-2: the component split a paper starts with when it is created from the routine, from the
 * 2026 half-yearly cards (ExamPaper.ts): Nursery FINAL/100; KG and Class-3 Maths ADAB/10 + FINAL/90;
 * everything else CT/10 + ADAB/10 + FINAL/80. `paperFullMarks` starts at the FINAL maximum (what the
 * script is marked out of); the Office re-shapes a paper afterwards where the script differs.
 * `level` is the roster level (-1 Nursery, 0 KG, 1..5).
 */
export function defaultPaperShape(level: number, subject: string): DefaultPaperShape {
  if (level < 0) return { components: [{ component: "FINAL", maxMarks: 100 }], paperFullMarks: 100 };
  if (level === 0 || (level === 3 && subject === "MATH")) {
    return {
      components: [{ component: "ADAB", maxMarks: 10 }, { component: "FINAL", maxMarks: 90 }],
      paperFullMarks: 90,
    };
  }
  return {
    components: [{ component: "CT", maxMarks: 10 }, { component: "ADAB", maxMarks: 10 }, { component: "FINAL", maxMarks: 80 }],
    paperFullMarks: 80,
  };
}

export interface OralSyllabusRow {
  label: string;
  itemType?: string | null;
  count?: number | null;
  marksEach?: number | null;
  total: number;
}

/** The oral rows of a syllabus mark table (D-#1080): itemType "oral", or a row labelled
 *  মৌখিক / Oral whose type was left blank (Nursery English's row 9 on prod). */
export function oralRows<T extends OralSyllabusRow>(rows: T[]): T[] {
  return rows.filter((r) => r.itemType === "oral" || (!r.itemType && /মৌখিক|\boral\b/i.test(r.label)));
}

