import type { IExamPaper } from "../models/ExamPaper";
import { Exam } from "../models/Exam";
import { Class } from "../../foundation/models/Class";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { ExamPaperDraft } from "../../exam-papers/models/ExamPaperDraft";
import { matchDraft, buildQuestionList, writtenTotal, pickDraftForScale, type QuestionList } from "../examPaperQuestions";

const NONE: QuestionList = { questions: [], reason: "NO_DRAFT", draftId: null };

/** Resolve a paper's question list live from its FINAL question paper (MK-1). Never throws
 *  for a missing link — the caller falls back to the single total box. */
export async function questionsForPaper(paper: Pick<IExamPaper, "examId" | "classId" | "subject" | "paperFullMarks">): Promise<QuestionList> {
  const exam = await Exam.findById(paper.examId);
  if (!exam) return NONE;
  const [year, cls] = await Promise.all([
    AcademicYear.findById(exam.academicYearId),
    Class.findById(paper.classId),
  ]);
  if (!year || !cls) return NONE;
  const m = year.label.match(/\d{4}/);
  const y = m ? Number(m[0]) : year.startDate.getUTCFullYear();
  const drafts = await ExamPaperDraft.find({
    year: y,
    term: exam.term,
    classLevel: cls.level,
    subject: paper.subject,
  });
  const { draft, reason } = matchDraft(drafts, { year: y, term: exam.term, classLevel: cls.level, subject: paper.subject });
  if (!draft) return { questions: [], reason, draftId: null };
  return buildQuestionList(draft, paper.paperFullMarks);
}

/** MK-2: the scale a paper's scripts are marked out of, read from its question paper (any
 *  status). Null when there is no question paper, or it has no written total. */
export async function scaleFromQuestionPaper(
  paper: Pick<IExamPaper, "examId" | "classId" | "subject">,
): Promise<number | null> {
  const exam = await Exam.findById(paper.examId);
  if (!exam) return null;
  const [year, cls] = await Promise.all([
    AcademicYear.findById(exam.academicYearId),
    Class.findById(paper.classId),
  ]);
  if (!year || !cls) return null;
  const m = year.label.match(/\d{4}/);
  const y = m ? Number(m[0]) : year.startDate.getUTCFullYear();
  const drafts = await ExamPaperDraft.find({ year: y, term: exam.term, classLevel: cls.level, subject: paper.subject });
  const draft = pickDraftForScale(drafts);
  return draft ? writtenTotal(draft) : null;
}
