/**
 * ReportCardService — EX-5: assemble a card from stored marks (docs/prd-exams.md §6).
 *
 * NOTHING here is stored. Obtained, percent, point, letter, highest, total and GPA are all
 * derived on read (D-#85). `highest` in particular MUST be derived: it is the cohort
 * maximum, so it moves the instant any single mark is corrected — storing it would
 * guarantee a card that disagrees with the marks behind it.
 */
import { Types } from "mongoose";
import { Exam, type IExam } from "../models/Exam";
import { examGradeScale } from "../examDefaults";
import { ExamPaper, type IExamPaper } from "../models/ExamPaper";
import { ExamMark } from "../models/ExamMark";
import { ExamReportComment } from "../models/ExamReportComment";
import { Student } from "../../foundation/models/Student";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { Class } from "../../foundation/models/Class";
import { QuranExamPlan } from "../../quran-exam/models/QuranExamPlan";
import { componentValueOf } from "./ExamMarkService";
import { ExamError } from "./ExamService";
import { examClassOf, examClassStudentIds } from "./examClass";
import { writeAudit } from "../../platform/services/AuditService";
import { quranExamResults, type QuranExamStudentResultShape } from "../../quran-exam/services/QuranExamService";
import type { GradeLetter } from "@scd/shared";
import {
  computeSubjectRow,
  computeTotals,
  highestBySubject,
  type GradeBandLike,
  type SubjectRow,
  type CardTotals,
} from "../reportCardMath";

/** Branch/Shift are school-profile CONSTANTS for now (D-#379/§9.5). They are passed to the
 *  renderer in ONE object rather than inlined, so promoting `shift` to a Student field
 *  later touches this resolver and nothing else. */
export interface SchoolProfile {
  branch: string;
  shift: string;
  schoolName: string;
}
export const SCHOOL_PROFILE: SchoolProfile = {
  schoolName: "School for Community Development",
  branch: "Sylhet Branch",
  shift: "Day",
};

export interface ComponentCell {
  component: string;
  /** Null when this paper has no such component — NOT 0 (C3 Maths has no CT). */
  value: number | null;
  absent: boolean;
}

/** `point`/`letter` are null only for a Quran-exam row whose student was absent (no grade). */
export interface ReportSubjectRow extends Omit<SubjectRow, "point" | "letter"> {
  point: number | null;
  letter: GradeLetter | null;
  paperId: string;
  cells: ComponentCell[];
  /** Quran level of a Quran-exam row ("Hifz 1", "Nazira", "Qaida"); null for every other row. */
  level?: string | null;
}

export interface ReportCard {
  examId: string;
  examName: string;
  term: string;
  session: string;
  student: { id: string; schoolId: string; name: string; classLevel: number | null };
  profile: SchoolProfile;
  gradeScale: GradeBandLike[];
  rows: ReportSubjectRow[];
  totals: CardTotals;
  comment: string | null;
  publishedAt: string | null;
}

/** The Quran oral exam stores "Najera"; the cards print "Nazira" (owner 23 Dec 2026). */
export const quranLevelLabel = (level: string): string => (level === "Najera" ? "Nazira" : level);

/** Quran-exam results of one class, with each level's class maximum — ONE read per call. */
export interface ClassQuranResults {
  byStudent: Map<string, QuranExamStudentResultShape>;
  highestByLevel: Map<string, number>;
}

export async function loadClassQuranResults(examId: string, classId: Types.ObjectId): Promise<ClassQuranResults> {
  const empty: ClassQuranResults = { byStudent: new Map(), highestByLevel: new Map() };
  // Same gate as the guardian routine: the plan must be PUBLISHED, and the marks LOCKED, before
  // a Quran-exam mark may appear on a card. A draft plan or open marks never leak onto a card.
  const plan = await QuranExamPlan.findOne({ examId, status: "PUBLISHED", marksLockedAt: { $ne: null } }).select("_id");
  if (!plan) return empty;
  let all: QuranExamStudentResultShape[];
  try {
    all = await quranExamResults(examId);
  } catch {
    return empty; // no Quran plan for this exam
  }
  if (!all.length) return empty;
  const ids = new Set((await examClassStudentIds(examId, classId)).map((id) => id.toString()));
  for (const r of all) {
    if (!ids.has(r.studentId)) continue;
    empty.byStudent.set(r.studentId, r);
    if (r.mark !== null && !r.absent) {
      const cur = empty.highestByLevel.get(r.level);
      if (cur === undefined || r.mark > cur) empty.highestByLevel.set(r.level, r.mark);
    }
  }
  return empty;
}

/** The QURAN row of a student with no QURAN paper (Class 1–5), from the Quran oral exam.
 *  Absent (`absent === true`) prints "Abs"; a sitting not yet marked (null mark, not absent) gives NO row. */
function quranExamRow(r: QuranExamStudentResultShape, scale: GradeBandLike[], quran: ClassQuranResults): ReportSubjectRow | null {
  const highest = quran.highestByLevel.get(r.level) ?? null;
  const level = quranLevelLabel(r.level);
  if (r.absent) {
    return {
      subject: "QURAN", obtained: 0, fullMarks: r.fullMarks, percent: 0, point: null, letter: null, highest,
      paperId: "", level, cells: [{ component: "ORAL", value: null, absent: true }],
    };
  }
  if (r.mark === null) return null;
  const base = computeSubjectRow({ subject: "QURAN", obtained: r.mark, fullMarks: r.fullMarks }, scale, highest);
  return { ...base, paperId: "", level, cells: [{ component: "ORAL", value: r.mark, absent: false }] };
}

/** Build one student's card. Pure assembly on top of `reportCardMath`. `quran` may be preloaded by a class bundle. */
export async function buildReportCard(
  examId: string,
  studentId: string,
  quran?: ClassQuranResults,
  /** The class the child sat this exam in, when the caller already knows it; else it is read from their marks. */
  examClassId?: Types.ObjectId,
): Promise<ReportCard> {
  const exam = await Exam.findById(examId);
  if (!exam) throw new ExamError("পরীক্ষা পাওয়া যায়নি");
  const student = await Student.findById(studentId);
  if (!student) throw new ExamError("শিক্ষার্থী পাওয়া যায়নি");

  const classId = examClassId ?? (await examClassOf(exam._id, studentId)) ?? student.classId;
  const papers = await ExamPaper.find({ examId: exam._id, classId });
  if (!papers.length) throw new ExamError("এই শ্রেণির কোনো বিষয়পত্র নেই");

  // Read-side default: an exam row from before EX-1 grades on the printed 2026 scale.
  const scale = examGradeScale(exam) as unknown as GradeBandLike[];

  // Cohort marks for the same papers — needed for the derived `highest` column.
  const allMarks = await ExamMark.find({ paperId: { $in: papers.map((p) => p._id) } });
  const paperById = new Map(papers.map((p) => [p._id.toString(), p]));

  /** obtained per (student, paper) across the whole cohort. */
  const obtainedByStudentPaper = new Map<string, number>();
  for (const m of allMarks) {
    const paper = paperById.get(m.paperId.toString());
    if (!paper) continue;
    const key = `${m.studentId.toString()}|${m.paperId.toString()}`;
    obtainedByStudentPaper.set(key, (obtainedByStudentPaper.get(key) ?? 0) + componentValueOf(m, paper));
  }

  const cohort: { subject: string; obtained: number }[] = [];
  for (const [key, obtained] of obtainedByStudentPaper) {
    const paperId = key.split("|")[1];
    const paper = paperById.get(paperId);
    if (paper) cohort.push({ subject: paper.subject, obtained });
  }
  const highest = highestBySubject(cohort);

  const mine = allMarks.filter((m) => m.studentId.toString() === student._id.toString());
  const rows: ReportSubjectRow[] = papers.map((paper) => {
    const paperMarks = mine.filter((m) => m.paperId.toString() === paper._id.toString());
    const cells: ComponentCell[] = paper.components.map((c) => {
      const mark = paperMarks.find((m) => m.component === c.component);
      if (!mark) return { component: c.component, value: null, absent: false };
      const status = mark.resolvedStatus ?? mark.status;
      return {
        component: c.component,
        value: componentValueOf(mark, paper),
        absent: status === "ABSENT",
      };
    });
    const obtained = cells.reduce((s, c) => s + (c.value ?? 0), 0);
    const fullMarks = paper.components.reduce((s, c) => s + c.maxMarks, 0);
    const base = computeSubjectRow(
      { subject: paper.subject, obtained, fullMarks },
      scale,
      highest.get(paper.subject) ?? null,
    );
    return { ...base, paperId: paper._id.toString(), cells };
  });

  // R4: a student with no QURAN paper (Class 1–5) gets a row from the Quran oral exam, if sat.
  if (!rows.some((r) => r.subject === "QURAN")) {
    const q = quran ?? (await loadClassQuranResults(examId, classId));
    const mine = q.byStudent.get(student._id.toString());
    const qrow = mine ? quranExamRow(mine, scale, q) : null;
    if (qrow) rows.push(qrow);
  }

  const totals = computeTotals(rows, scale, exam.failRule);
  const commentRow = await ExamReportComment.findOne({ examId: exam._id, studentId: student._id });
  const year = await AcademicYear.findById(exam.academicYearId);
  const cls = await Class.findById(classId).select("level");

  return {
    examId: exam._id.toString(),
    examName: exam.name,
    term: exam.term,
    session: year?.label ?? "",
    student: {
      id: student._id.toString(),
      schoolId: student.schoolId,
      name: student.name,
      classLevel: cls?.level ?? null,
    },
    profile: SCHOOL_PROFILE,
    gradeScale: scale,
    rows,
    totals,
    comment: commentRow?.comment ?? null,
    publishedAt: exam.publishedAt?.toISOString() ?? null,
  };
}

/** Every card for a class — the class bundle EX-9 renders as one PDF. */
export async function buildClassReportCards(examId: string, classId: string): Promise<ReportCard[]> {
  const cls = new Types.ObjectId(classId);
  const roster = await Student.find({ _id: { $in: await examClassStudentIds(examId, cls) }, active: true });
  const cards: ReportCard[] = [];
  const quran = await loadClassQuranResults(examId, cls);
  for (const s of roster) {
    // A child moved between classes during the year is listed once, in the class they sat the exam in.
    const own = (await examClassOf(examId, s._id.toString())) ?? s.classId;
    if (own.toString() !== classId) continue;
    cards.push(await buildReportCard(examId, s._id.toString(), quran, cls));
  }
  // Printed order is by the school id shown in the ID column.
  return cards.sort((a, b) => a.student.schoolId.localeCompare(b.student.schoolId));
}

export async function setReportComment(
  examId: string,
  studentId: string,
  comment: string,
  actorId: string,
): Promise<string> {
  const trimmed = comment.trim();
  if (!trimmed) throw new ExamError("মন্তব্য খালি হতে পারে না");
  const key = { examId: new Types.ObjectId(examId), studentId: new Types.ObjectId(studentId) };
  const existing = await ExamReportComment.findOne(key);
  if (existing) {
    await ExamReportComment.findByIdAndUpdate(
      existing._id,
      { $set: { comment: trimmed, updatedBy: new Types.ObjectId(actorId) } },
      { new: true },
    );
  } else {
    await ExamReportComment.create({ ...key, comment: trimmed, updatedBy: new Types.ObjectId(actorId) });
  }
  await writeAudit({
    eventKind: "EXAM_REPORT_COMMENT_SET",
    actorId,
    targetId: new Types.ObjectId(studentId),
    targetKind: "Student",
    meta: { examId },
  });
  return trimmed;
}

export type { IExam, IExamPaper };
