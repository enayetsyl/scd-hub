/**
 * Who belongs to a class for ONE exam. Classes are per academic year, so after the year change a student's `classId`
 * is the new class: the class they sat an exam in is read from their marks, never from `student.classId` alone.
 */
import mongoose, { Types } from "mongoose";
import { Exam } from "../models/Exam";
import { ExamPaper } from "../models/ExamPaper";
import { ExamMark } from "../models/ExamMark";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { Student, type IStudent } from "../../foundation/models/Student";
import { placementSpans, spanOn } from "../../foundation/services/EnrolmentService";
import { dhakaDayKey } from "../../../lib/dhakaDay";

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

// ---------------------------------------------------------------------------
// The students of a paper, also when the paper is corrected later
// ---------------------------------------------------------------------------

/** What a roster is asked for: an exam paper, or an oral (viva) paper with its own day in `examDateKey`. */
export interface RosterPaper {
  _id: unknown;
  examId: unknown;
  classId: unknown;
  sectionId?: unknown;
  examDateKey?: string | null;
}

/** A child on a paper, with the section they were in for that exam (null = not known). */
export interface PaperChild {
  student: IStudent;
  sectionId: string | null;
}

export interface PaperRoster {
  /** The exam belongs to a year before the current one. */
  past: boolean;
  /** Who must have every mark before the paper locks. Active children only: a child who left never blocks. */
  required: PaperChild[];
  /** Whose exam it was: `required` plus the children who have marks in it and are no longer active. */
  sat: PaperChild[];
  /** Who may be given a mark: `sat`, plus today's children of the class while its year still runs. */
  all: PaperChild[];
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (k?: string | null): k is string => !!k && DAY_KEY.test(k) && !Number.isNaN(Date.parse(k));

/**
 * The students of papers whose class can no longer be read from `Student.classId`: an exam of a past year
 * (everybody is in a new class, or left), and an exam that was published once and is being corrected.
 * A paper NOT in the result is an ordinary running one: its students are the active children of the class.
 *
 * Published once: every child of the exam has marks on the class's papers, so the marks say who sat it; a child
 * who joined later has none and is not asked for any. Past and never published: marks, or the enrolment on the
 * exam day. A caller without a database (a unit test with mocked models) always gets the ordinary answer.
 */
export async function correctionRosters(papers: readonly RosterPaper[]): Promise<Map<string, PaperRoster>> {
  const out = new Map<string, PaperRoster>();
  if (!papers.length || mongoose.connection.readyState !== 1) return out;
  const [exams, years] = await Promise.all([
    Exam.find({ _id: { $in: [...new Set(papers.map((p) => String(p.examId)))] } }).select("academicYearId publishedVersion startDateKey endDateKey").lean(),
    AcademicYear.find({}).select("current startDate endDate").lean(),
  ]);
  const current = years.find((y) => y.current);
  const infoOf = new Map(
    exams.map((e) => {
      const year = years.find((y) => String(y._id) === String(e.academicYearId));
      const past = !!current && !!year && year.startDate < current.startDate;
      const day = [e.endDateKey, e.startDateKey].find(validDay) ?? (year ? dhakaDayKey(year.endDate) : null);
      return [String(e._id), { past, published: (e.publishedVersion ?? 0) > 0, day }];
    }),
  );
  const mine = papers.filter((p) => {
    const i = infoOf.get(String(p.examId));
    return !!i && (i.past || i.published);
  });
  if (!mine.length) return out;

  const classIds = [...new Set(mine.map((p) => String(p.classId)))].map((id) => new Types.ObjectId(id));
  const examIds = [...new Set(mine.map((p) => String(p.examId)))].map((id) => new Types.ObjectId(id));
  const classPapers = await ExamPaper.find({ examId: { $in: examIds }, classId: { $in: classIds } }).select("_id examId classId").lean();
  const marks = await ExamMark.find({ paperId: { $in: classPapers.map((p) => p._id) } }).select("paperId studentId").lean();
  const unitOf = new Map(classPapers.map((p) => [String(p._id), `${p.examId}|${p.classId}`]));
  const markedInClass = new Map<string, Set<string>>();
  const markedOnPaper = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, k: string, id: string): void => void (m.get(k) ?? m.set(k, new Set()).get(k)!).add(id);
  for (const m of marks) {
    add(markedInClass, unitOf.get(String(m.paperId))!, String(m.studentId));
    add(markedOnPaper, String(m.paperId), String(m.studentId));
  }

  const dayOf = (p: RosterPaper): string | null => (validDay(p.examDateKey) ? p.examDateKey : infoOf.get(String(p.examId))!.day);
  const days = mine.filter((p) => infoOf.get(String(p.examId))!.past).map(dayOf).filter(validDay).sort();
  const spans = days.length ? await placementSpans({ classIds }, { from: days[0], to: days[days.length - 1] }) : [];

  const ids = new Set([...spans.map((s) => s.studentId), ...marks.map((m) => String(m.studentId))]);
  const students = await Student.find({
    $or: [{ _id: { $in: [...ids].map((id) => new Types.ObjectId(id)) } }, { classId: { $in: classIds }, active: true }],
  });

  for (const p of mine) {
    const classId = String(p.classId);
    const inExam = markedInClass.get(`${p.examId}|${classId}`) ?? new Set<string>();
    const info = infoOf.get(String(p.examId))!;
    const past = info.past;
    // A class added to the exam after it was published has no marks yet: nobody can be read from them.
    const published = info.published && inExam.size > 0;
    if (!past && !published) continue;
    const onPaper = markedOnPaper.get(String(p._id)) ?? new Set<string>();
    const day = dayOf(p);
    const placed = new Map(
      past && day ? spans.filter((s) => s.classId === classId && spanOn([s], day)).map((s) => [s.studentId, s.sectionId]) : [],
    );
    const child = (student: IStudent): PaperChild => {
      const here = String(student.classId) === classId ? String(student.sectionId) : null;
      return { student, sectionId: placed.get(String(student._id)) ?? here };
    };
    // A child with a mark on THIS paper is on it, whatever section they are in now.
    const inSection = (c: PaperChild): boolean =>
      !p.sectionId || onPaper.has(String(c.student._id)) || c.sectionId === String(p.sectionId);
    const pick = (test: (s: IStudent) => boolean): PaperChild[] => students.filter(test).map(child).filter(inSection);
    const belongs = (s: IStudent): boolean => inExam.has(String(s._id)) || (!published && s.active && placed.has(String(s._id)));
    const isToday = (s: IStudent): boolean => !past && s.active && String(s.classId) === classId;
    out.set(String(p._id), {
      past,
      required: pick((s) => s.active && belongs(s)),
      sat: pick(belongs),
      all: pick((s) => belongs(s) || isToday(s)),
    });
  }
  return out;
}

/** One paper's students (see `PaperRoster`). An ordinary running paper: the active children of its class,
 *  narrowed to its section when `bySection` is set and the paper has one. */
export async function paperStudents(
  paper: RosterPaper,
  who: "required" | "sat" | "all",
  opts: { bySection?: boolean } = {},
): Promise<IStudent[]> {
  const roster = (await correctionRosters([paper])).get(String(paper._id));
  if (roster) return roster[who].map((c) => c.student);
  const filter: Record<string, unknown> = { classId: paper.classId, active: true };
  if (opts.bySection && paper.sectionId) filter.sectionId = paper.sectionId;
  return Student.find(filter);
}

/** The day a paper of a PAST year was sat, for "who taught it then"; null while the exam's year still runs. */
export async function pastExamDay(examId: unknown): Promise<string | null> {
  if (mongoose.connection.readyState !== 1) return null;
  const exam = await Exam.findById(examId).select("academicYearId startDateKey endDateKey").lean();
  const [year, current] = await Promise.all([
    exam ? AcademicYear.findById(exam.academicYearId).select("startDate endDate").lean() : null,
    AcademicYear.findOne({ current: true }).select("startDate").lean(),
  ]);
  if (!exam || !year || !current || year.startDate >= current.startDate) return null;
  return [exam.endDateKey, exam.startDateKey].find(validDay) ?? dhakaDayKey(year.endDate);
}
