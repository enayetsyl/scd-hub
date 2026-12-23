/**
 * GuardianResultsService — the guardian plane of the report card (owner 23 Dec 2026).
 *
 * A guardian sees each PUBLISHED exam's card for a linked child — the same card the staff and
 * the PDF use (`buildReportCard`), so the screen, the PDF and the notification never disagree.
 * No fee hold: every linked guardian sees it. Unpublished exams never appear.
 */
import { Types } from "mongoose";
import type { AppContext } from "../../../context";
import { assertGuardianOfStudent } from "../../../middleware/authz";
import { Exam } from "../models/Exam";
import { ExamPaper } from "../models/ExamPaper";
import { ExamMark } from "../models/ExamMark";
import { Student } from "../../foundation/models/Student";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { ExamError } from "./ExamService";
import { isGuardianVisible } from "./ExamPublishService";
import { buildReportCard, type ReportCard } from "./ReportCardService";

/** Current and previous academic year ids (newest first). Classes are per year, so a child
 *  promoted in January is in a new class while last year's result is still theirs to read. */
async function recentYearIds(): Promise<Types.ObjectId[]> {
  const years = await AcademicYear.find({}).select("_id current startDate").sort({ startDate: -1 });
  const i = Math.max(0, years.findIndex((y) => y.current));
  return years.slice(i, i + 2).map((y) => y._id);
}

/** The class the child sat this exam in: the class of the papers they have marks on (the
 *  one with most marks), or null when they have no marks for it. After a promotion this is the
 *  OLD class, not `student.classId`. `buildReportCard` takes it as `examClassId`. */
async function examClassOf(examId: Types.ObjectId, studentId: string): Promise<Types.ObjectId | null> {
  const papers = await ExamPaper.find({ examId }).select("_id classId");
  if (!papers.length) return null;
  const classOf = new Map(papers.map((p) => [p._id.toString(), p.classId as Types.ObjectId]));
  const marks = await ExamMark.find({ studentId: new Types.ObjectId(studentId), paperId: { $in: papers.map((p) => p._id) } }).select("paperId");
  const count = new Map<string, { classId: Types.ObjectId; n: number }>();
  for (const m of marks) {
    const classId = classOf.get(m.paperId.toString());
    if (!classId) continue;
    const e = count.get(classId.toString()) ?? { classId, n: 0 };
    e.n++;
    count.set(classId.toString(), e);
  }
  return [...count.values()].sort((a, b) => b.n - a.n)[0]?.classId ?? null;
}

/** Published exams of the current and previous academic year in which this child has marks,
 *  newest published first, each as the card of the class the child had in that exam. An exam
 *  they have no marks in is left out. Bounded by those two years and a handful of exams a year,
 *  so not paged. */
export async function guardianChildResults(ctx: AppContext, studentId: string): Promise<ReportCard[]> {
  if (!studentId || !Types.ObjectId.isValid(studentId)) throw new ExamError("ভুল আইডি");
  await assertGuardianOfStudent(ctx, studentId);
  const years = await recentYearIds();
  const exams = await Exam.find({ publishedAt: { $ne: null }, academicYearId: { $in: years } }).sort({ publishedAt: -1 });
  const cards: ReportCard[] = [];
  for (const exam of exams) {
    if (!isGuardianVisible(exam)) continue;
    const classId = await examClassOf(exam._id, studentId);
    if (!classId) continue;
    try {
      cards.push(await buildReportCard(exam._id.toString(), studentId, undefined, classId));
    } catch (err) {
      if (err instanceof ExamError) continue;
      throw err;
    }
  }
  return cards;
}

/** Cheap yes/no for the home card: does this child have marks in a published exam of the
 *  current or previous year? */
export async function guardianResultsAvailable(ctx: AppContext, studentId: string): Promise<boolean> {
  if (!studentId || !Types.ObjectId.isValid(studentId)) throw new ExamError("ভুল আইডি");
  await assertGuardianOfStudent(ctx, studentId);
  const years = await recentYearIds();
  const published = await Exam.find({ publishedAt: { $ne: null }, academicYearId: { $in: years } }).select("_id");
  for (const e of published) {
    if (await examClassOf(e._id, studentId)) return true;
  }
  return false;
}
