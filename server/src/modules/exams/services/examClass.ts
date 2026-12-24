/**
 * Who belongs to a class for ONE exam. Classes are per academic year, so after the year change a student's `classId`
 * is the new class: the class they sat an exam in is read from their marks, never from `student.classId` alone.
 */
import { Types } from "mongoose";
import { ExamPaper } from "../models/ExamPaper";
import { ExamMark } from "../models/ExamMark";
import { Student } from "../../foundation/models/Student";

/** studentId → the class they sat an exam in: the class of the papers they have marks on (the one with most
 *  marks). Pure, for a caller that has already read the exam's papers and marks. */
export function examClassByStudent(
  papers: ReadonlyArray<{ _id: unknown; classId: unknown }>,
  marks: ReadonlyArray<{ studentId: unknown; paperId: unknown }>,
): Map<string, string> {
  const classOf = new Map(papers.map((p) => [String(p._id), String(p.classId)]));
  const counts = new Map<string, Map<string, number>>();
  for (const m of marks) {
    const classId = classOf.get(String(m.paperId));
    if (!classId) continue;
    const mine = counts.get(String(m.studentId)) ?? new Map<string, number>();
    mine.set(classId, (mine.get(classId) ?? 0) + 1);
    counts.set(String(m.studentId), mine);
  }
  return new Map([...counts].map(([sid, c]) => [sid, [...c].sort((a, b) => b[1] - a[1])[0][0]]));
}

/** The class the child sat this exam in, or null when they have no marks for it. After a promotion this
 *  is the OLD class, not `student.classId`. `buildReportCard` takes it as `examClassId`. */
export async function examClassOf(examId: Types.ObjectId | string, studentId: string): Promise<Types.ObjectId | null> {
  const papers = await ExamPaper.find({ examId }).select("_id classId");
  if (!papers.length) return null;
  const marks = await ExamMark.find({ studentId, paperId: { $in: papers.map((p) => p._id) } }).select("studentId paperId");
  const classId = examClassByStudent(papers, marks).get(studentId);
  return papers.find((p) => String(p.classId) === classId)?.classId ?? null;
}

/** Everybody who belongs to a class for ONE exam: whoever has marks on its papers, plus its current
 *  students. Classes are per year, so after the year change nobody's `classId` is the exam's class any more. */
export async function examClassStudentIds(examId: string, classId: Types.ObjectId): Promise<Types.ObjectId[]> {
  const papers = await ExamPaper.find({ examId, classId }).select("_id");
  const marked = (await ExamMark.distinct("studentId", { paperId: { $in: papers.map((p) => p._id) } })) as Types.ObjectId[];
  const current = await Student.find({ classId }).select("_id");
  const byId = new Map([...marked, ...current.map((s) => s._id as Types.ObjectId)].map((id) => [id.toString(), id]));
  return [...byId.values()];
}
