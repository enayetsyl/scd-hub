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
import { Student } from "../../foundation/models/Student";
import { ExamError } from "./ExamService";
import { isGuardianVisible } from "./ExamPublishService";
import { buildReportCard, type ReportCard } from "./ReportCardService";

/** Published exams' cards for one linked child, newest published first. An exam with no paper
 *  for the child's class (an old year, another class) is skipped, not an error. A child has a
 *  handful of exams a year, so this list is bounded by the school calendar, not paged. */
export async function guardianChildResults(ctx: AppContext, studentId: string): Promise<ReportCard[]> {
  if (!studentId || !Types.ObjectId.isValid(studentId)) throw new ExamError("ভুল আইডি");
  await assertGuardianOfStudent(ctx, studentId);
  const exams = await Exam.find({ publishedAt: { $ne: null } }).sort({ publishedAt: -1 });
  const cards: ReportCard[] = [];
  for (const exam of exams) {
    if (!isGuardianVisible(exam)) continue;
    try {
      cards.push(await buildReportCard(exam._id.toString(), studentId));
    } catch (err) {
      if (err instanceof ExamError) continue; // no papers for this child's class
      throw err;
    }
  }
  return cards;
}

/** Cheap yes/no for the home card: is any published exam set up for this child's class? */
export async function guardianResultsAvailable(ctx: AppContext, studentId: string): Promise<boolean> {
  if (!studentId || !Types.ObjectId.isValid(studentId)) throw new ExamError("ভুল আইডি");
  await assertGuardianOfStudent(ctx, studentId);
  const student = await Student.findById(studentId).select("classId");
  if (!student) return false;
  const published = await Exam.find({ publishedAt: { $ne: null } }).select("_id");
  if (!published.length) return false;
  const paper = await ExamPaper.findOne({ examId: { $in: published.map((e) => e._id) }, classId: student.classId }).select("_id");
  return !!paper;
}
