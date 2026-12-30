import type { IExamPaper } from "../models/ExamPaper";
import { Exam } from "../models/Exam";
import { Class } from "../../foundation/models/Class";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { ExamPaperDraft } from "../../exam-papers/models/ExamPaperDraft";
import { SubjectGroup } from "../../routine/models/SubjectGroup";
import { membershipTimeline } from "../../routine/services/GroupMembershipService";
import { arabicSchemeSetFor, arabicListFor } from "../arabicSchemes";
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
  return buildQuestionList(draft, paper.paperFullMarks, paper.subject);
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

// ---------------------------------------------------------------------------
// MK-6 — per-student question lists (ARABIC papers)
// ---------------------------------------------------------------------------

/** What `markIsSaved` needs: one fixed key list (every paper but ARABIC), or a lookup per student. */
export type QuestionKeys = readonly string[] | null | ((studentId: string) => readonly string[] | null);

export interface PaperQuestionLists {
  /** True for an ARABIC paper of an exam whose Arabic schemes are on file: the list depends on the student. */
  perStudent: boolean;
  /** The paper-level list (MK-1). For a per-student paper: empty with reason PER_STUDENT. */
  paper: QuestionList;
  /** The list for one student. Non-ARABIC papers: always the paper-level list (same object). */
  forStudent(studentId: string): QuestionList;
  /** The keys form `markIsSaved` takes (a lookup when per-student). */
  keys(): QuestionKeys;
}

/** studentId -> the `level` of the student's Arabic SubjectGroup on `dateKey` (YC-8: the exam's
 *  first day; none = now). One bulk read; students with no group are absent. */
export async function arabicGroupLevels(studentIds: readonly string[], dateKey?: string | null): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!studentIds.length) return out;
  const timeline = await membershipTimeline([...studentIds], "arabic");
  const memberships = studentIds.flatMap((studentId) => {
    const m = timeline.on(studentId, "arabic", dateKey ?? undefined);
    return m ? [{ studentId, ...m }] : [];
  });
  if (!memberships.length) return out;
  // Defensive (mirrors ExamSeatPlanService): only ACTIVE groups of the arabic track count -
  // a group retired since the exam still counts for its own past days.
  const groups = await SubjectGroup.find({ _id: { $in: [...new Set(memberships.map((m) => m.groupId))] }, track: "arabic" });
  const byId = new Map(groups.map((g) => [g._id.toString(), g]));
  for (const m of memberships) {
    const g = byId.get(m.groupId);
    if (g?.level && (m.past || g.active !== false)) out.set(String(m.studentId), g.level);
  }
  return out;
}

/** The exam's calendar year + term (how the drafts and the Arabic schemes are keyed). */
async function yearTermOf(examId: IExamPaper["examId"], classId: IExamPaper["classId"]) {
  const exam = await Exam.findById(examId);
  if (!exam) return null;
  const [year, cls] = await Promise.all([AcademicYear.findById(exam.academicYearId), Class.findById(classId)]);
  if (!year || !cls) return null;
  const m = year.label.match(/\d{4}/);
  return { year: m ? Number(m[0]) : year.startDate.getUTCFullYear(), term: exam.term, classLevel: cls.level, startDateKey: exam.startDateKey };
}

/**
 * The question lists of a paper — per STUDENT for an ARABIC paper (their Arabic group's scheme, or the
 * Nursery / KG scheme), the one paper-level list (MK-1) for everything else. `studentIds` are the students
 * whose lists will be asked for (one bulk group read, no N+1).
 */
export async function questionListsFor(
  paper: Pick<IExamPaper, "examId" | "classId" | "subject" | "paperFullMarks">,
  studentIds: readonly string[] = [],
): Promise<PaperQuestionLists> {
  const flat = async (): Promise<PaperQuestionLists> => {
    const list = await questionsForPaper(paper);
    const k = list.questions.map((q) => q.key);
    return { perStudent: false, paper: list, forStudent: () => list, keys: () => k };
  };
  if (paper.subject !== "ARABIC") return flat();
  const ctx = await yearTermOf(paper.examId, paper.classId);
  const set = ctx ? arabicSchemeSetFor(ctx.year, ctx.term) : null;
  if (!ctx || !set) return flat();

  const levels = ctx.classLevel >= 1 ? await arabicGroupLevels(studentIds, ctx.startDateKey) : new Map<string, string>();
  const cache = new Map<string, ReturnType<typeof arabicListFor>>();
  const forStudent = (studentId: string): QuestionList => {
    let l = cache.get(studentId);
    if (!l) {
      l = arabicListFor(set, ctx.classLevel, levels.get(studentId), paper.paperFullMarks);
      cache.set(studentId, l);
    }
    return l;
  };
  return {
    perStudent: true,
    paper: { questions: [], reason: "PER_STUDENT", draftId: null },
    forStudent,
    keys: () => (studentId: string) => forStudent(studentId).questions.map((q) => q.key),
  };
}

/** One student's list (ARABIC: their group's scheme). Prefer `questionListsFor` when asking for many. */
export async function questionsForStudent(
  paper: Pick<IExamPaper, "examId" | "classId" | "subject" | "paperFullMarks">,
  studentId: string,
): Promise<QuestionList> {
  return (await questionListsFor(paper, [studentId])).forStudent(studentId);
}
