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
import { ExamError } from "./ExamService";
import { isGuardianVisible } from "./ExamPublishService";
import { examClassOf } from "./examClass";
import { recentYearIds } from "./recentYears";
import { buildReportCard, type ReportCard } from "./ReportCardService";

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
