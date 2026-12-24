/**
 * ExamResultsOverviewService — the whole school's results for one exam in ONE read (exam UX job E,
 * research 5.8). It is what the Results tab of "খাতা দেখা ও নম্বর" shows: every active student with
 * the Bangla name and section, every subject's cells (written / verbal parts kept apart), the totals
 * the report card would print, the Quran result for the classes where Quran is its own exam, and
 * the verbal marks in / waiting per class.
 *
 * It reuses `reportCardMath` and `componentValueOf` — a second GPA implementation is how a screen and
 * the printed card start to disagree (D-#85). Nothing here is stored. The resolver gate is stricter
 * than the per-card query (Principal / Office only, owner ruling 10.3).
 */
import { Types, isValidObjectId } from "mongoose";
import { Exam } from "../models/Exam";
import { ExamPaper } from "../models/ExamPaper";
import { ExamMark } from "../models/ExamMark";
import { examGradeScale } from "../examDefaults";
import { Student } from "../../foundation/models/Student";
import { Section } from "../../foundation/models/Section";
import { Class } from "../../foundation/models/Class";
import { componentValueOf } from "./ExamMarkService";
import { ExamError } from "./ExamService";
import { examClassByStudent } from "./examClass";
import { quranExamResults } from "../../quran-exam/services/QuranExamService";
import {
  subjectBandFor,
  computeSubjectRow,
  computeTotals,
  highestBySubject,
  roundMark,
  type CardTotals,
  type GradeBandLike,
  type SubjectRow,
} from "../reportCardMath";

export interface OverviewCell {
  component: string;
  /** Null = no mark row yet (waiting). */
  value: number | null;
  absent: boolean;
}

export interface OverviewSubjectRow extends SubjectRow {
  paperId: string;
  cells: OverviewCell[];
}

export interface OverviewQuran {
  fullMarks: number;
  /** Null until every sitting of the student is done (or the student was absent). */
  mark: number | null;
  absent: boolean;
  letter: string | null;
  /** The student has sittings but the mark is not complete yet. */
  waiting: boolean;
}

export interface OverviewStudent {
  studentId: string;
  schoolId: string;
  name: string;
  nameBn: string | null;
  classId: string;
  sectionName: string | null;
  rows: OverviewSubjectRow[];
  totals: CardTotals;
  quran: OverviewQuran | null;
}

export interface OverviewPaper {
  paperId: string;
  classId: string;
  subject: string;
  tabulated: boolean;
  /** The paper has a verbal (ORAL) part. */
  hasVerbal: boolean;
  /** Verbal marks expected (students) and in. */
  verbalExpected: number;
  verbalIn: number;
}

export interface OverviewClass {
  classId: string;
  nameBn: string;
  level: number;
  students: number;
  verbalExpected: number;
  verbalIn: number;
}

export interface ResultsOverview {
  examId: string;
  publishedAt: string | null;
  classes: OverviewClass[];
  papers: OverviewPaper[];
  students: OverviewStudent[];
}

/** Pass/fail letter of the Quran exam mark on the exam's own scale, with the Quran pass mark (read-only; not in the GPA). */
export function quranOf(
  result: { mark: number | null; fullMarks: number; absent: boolean; sittings: number } | undefined,
  scale: readonly GradeBandLike[],
): OverviewQuran | null {
  if (!result || result.sittings === 0) return null;
  const letter =
    result.mark !== null && result.fullMarks > 0 ? subjectBandFor(scale, "QURAN", (roundMark(result.mark) / result.fullMarks) * 100).letter : null;
  return {
    fullMarks: result.fullMarks,
    mark: result.mark === null ? null : roundMark(result.mark),
    absent: result.absent,
    letter,
    waiting: result.mark === null && !result.absent,
  };
}

/** Verbal marks expected / in for one ORAL-bearing paper: a mark row with a real value or an absence counts as in. */
export function verbalCounts(
  rosterIds: readonly string[],
  oralMarks: ReadonlyArray<{ studentId: string; status: string; rawMark?: number | null; resolvedStatus?: string | null; resolvedRawMark?: number | null }>,
): { expected: number; in: number } {
  const roster = new Set(rosterIds);
  const seen = new Set<string>();
  for (const m of oralMarks) {
    if (!roster.has(m.studentId)) continue;
    const status = m.resolvedStatus ?? m.status;
    const raw = m.resolvedRawMark ?? m.rawMark;
    if (status === "ABSENT" || (raw !== undefined && raw !== null)) seen.add(m.studentId);
  }
  return { expected: roster.size, in: seen.size };
}

export async function buildResultsOverview(examId: string): Promise<ResultsOverview> {
  if (!examId || !isValidObjectId(examId)) throw new ExamError("পরীক্ষা পাওয়া যায়নি");
  const exam = await Exam.findById(examId);
  if (!exam) throw new ExamError("পরীক্ষা পাওয়া যায়নি");
  const scale = examGradeScale(exam) as unknown as GradeBandLike[];

  const papers = await ExamPaper.find({ examId: exam._id });
  const marks = await ExamMark.find({ paperId: { $in: papers.map((p) => p._id) } });
  // Classes are per year: after the year change a student is listed in the class they sat this exam in.
  const satIn = examClassByStudent(papers, marks);
  const paperClassIds = [...new Set(papers.map((p) => String(p.classId)))];
  const students = await Student.find({
    active: true,
    $or: [
      { classId: { $in: paperClassIds.map((id) => new Types.ObjectId(id)) } },
      { _id: { $in: [...satIn.keys()].map((id) => new Types.ObjectId(id)) } },
    ],
  });
  const classIdOf = (s: { _id: unknown; classId?: unknown }): string => satIn.get(String(s._id)) ?? String(s.classId);
  const classes = await Class.find({ _id: { $in: papers.map((p) => p.classId) } });
  const sections = await Section.find({ _id: { $in: students.map((s) => s.sectionId) } });
  const classById = new Map(classes.map((c) => [String(c._id), c]));
  const sectionName = new Map(sections.map((s) => [String(s._id), s.nameBn]));

  const paperById = new Map(papers.map((p) => [String(p._id), p]));
  const marksByPaperStudent = new Map<string, typeof marks>();
  for (const m of marks) {
    const k = `${m.paperId}|${m.studentId}`;
    marksByPaperStudent.set(k, [...(marksByPaperStudent.get(k) ?? []), m]);
  }

  // Cohort maximum per (class, subject): the same derivation as a report card.
  const cohort: { subject: string; obtained: number; classId: string }[] = [];
  const obtainedBy = new Map<string, number>();
  for (const m of marks) {
    const paper = paperById.get(String(m.paperId));
    if (!paper) continue;
    const k = `${m.studentId}|${m.paperId}`;
    obtainedBy.set(k, (obtainedBy.get(k) ?? 0) + componentValueOf(m, paper));
  }
  for (const [k, obtained] of obtainedBy) {
    const paper = paperById.get(k.split("|")[1]);
    if (paper) cohort.push({ subject: paper.subject, obtained, classId: String(paper.classId) });
  }

  // Quran as its own exam (Class 1–5): read once; a school without a Quran plan simply has none.
  const quranByStudent = new Map<string, Awaited<ReturnType<typeof quranExamResults>>[number]>();
  try {
    for (const r of await quranExamResults(examId)) quranByStudent.set(r.studentId, r);
  } catch {
    /* no Quran plan for this exam */
  }

  const rosterByClass = new Map<string, string[]>();
  for (const s of students) rosterByClass.set(classIdOf(s), [...(rosterByClass.get(classIdOf(s)) ?? []), String(s._id)]);

  const outStudents: OverviewStudent[] = [];
  for (const s of students) {
    const classId = classIdOf(s);
    const classPapers = papers.filter((p) => String(p.classId) === classId);
    const classCohort = cohort.filter((c) => c.classId === classId);
    const highest = highestBySubject(classCohort);
    const rows: OverviewSubjectRow[] = classPapers.map((paper) => {
      const mine = marksByPaperStudent.get(`${paper._id}|${s._id}`) ?? [];
      const cells: OverviewCell[] = paper.components.map((c) => {
        const mark = mine.find((m) => m.component === c.component);
        if (!mark) return { component: c.component, value: null, absent: false };
        const status = mark.resolvedStatus ?? mark.status;
        return { component: c.component, value: componentValueOf(mark, paper), absent: status === "ABSENT" };
      });
      const obtained = cells.reduce((sum, c) => sum + (c.value ?? 0), 0);
      const fullMarks = paper.components.reduce((sum, c) => sum + c.maxMarks, 0);
      const base = computeSubjectRow({ subject: paper.subject, obtained, fullMarks }, scale, highest.get(paper.subject) ?? null);
      return { ...base, paperId: String(paper._id), cells };
    });
    const hasQuranPaper = classPapers.some((p) => p.subject === "QURAN");
    outStudents.push({
      studentId: String(s._id),
      schoolId: s.schoolId,
      name: s.name,
      nameBn: s.nameBn ?? null,
      classId,
      // A section belongs to the current class: next year's section is never shown beside the old class.
      sectionName: String(s.classId) === classId ? sectionName.get(String(s.sectionId)) ?? null : null,
      rows,
      totals: computeTotals(rows, scale, exam.failRule),
      quran: hasQuranPaper ? null : quranOf(quranByStudent.get(String(s._id)), scale),
    });
  }
  outStudents.sort((a, b) => a.schoolId.localeCompare(b.schoolId));

  const outPapers: OverviewPaper[] = papers.map((p) => {
    const hasVerbal = p.components.some((c) => c.component === "ORAL");
    const oral = hasVerbal
      ? verbalCounts(
          rosterByClass.get(String(p.classId)) ?? [],
          marks
            .filter((m) => String(m.paperId) === String(p._id) && m.component === "ORAL")
            .map((m) => ({
              studentId: String(m.studentId),
              status: m.status,
              rawMark: m.rawMark,
              resolvedStatus: m.resolvedStatus ?? null,
              resolvedRawMark: m.resolvedRawMark ?? null,
            })),
        )
      : { expected: 0, in: 0 };
    return {
      paperId: String(p._id),
      classId: String(p.classId),
      subject: p.subject,
      tabulated: !!p.tabulatedAt,
      hasVerbal,
      verbalExpected: oral.expected,
      verbalIn: oral.in,
    };
  });

  const outClasses: OverviewClass[] = [...new Set(papers.map((p) => String(p.classId)))]
    .map((classId) => {
      const c = classById.get(classId);
      const mine = outPapers.filter((p) => p.classId === classId);
      return {
        classId,
        nameBn: c?.nameBn ?? "",
        level: c?.level ?? 999,
        students: rosterByClass.get(classId)?.length ?? 0,
        verbalExpected: mine.reduce((n, p) => n + p.verbalExpected, 0),
        verbalIn: mine.reduce((n, p) => n + p.verbalIn, 0),
      };
    })
    .sort((a, b) => a.level - b.level);

  return {
    examId: String(exam._id),
    publishedAt: exam.publishedAt?.toISOString() ?? null,
    classes: outClasses,
    papers: outPapers,
    students: outStudents,
  };
}
