/**
 * ExamBoardService — MK-5 (.claude/plans/exam-script-checking.md): the Office board "খাতা দেখার অবস্থা".
 *
 * ONE call computes the whole board of an exam. The reads are batched per exam (papers, open batches,
 * FINAL + other marks, custody events, the class rosters, the question-paper drafts) and the per-paper
 * rows are built by a PURE function over those rows — no query per paper, so the app never does N+1 either.
 * The rules reuse the same pure helpers the single-paper screens use (`markIsSaved`, `savedCheck`,
 * `differencesOf`, `scriptCheckBlockersOf`, `reconcileCustody`, `readinessOf`) so the board never disagrees
 * with the tabulation gate.
 */
import { Types } from "mongoose";
import { Exam } from "../models/Exam";
import { ExamPaper, type IExamPaper } from "../models/ExamPaper";
import { ExamMark, type IExamMark } from "../models/ExamMark";
import { ExamScriptBatch, SCRIPT_BATCH_OPEN, type IExamScriptBatch } from "../models/ExamScriptBatch";
import { ExamCustodyEvent, type IExamCustodyEvent } from "../models/ExamCustodyEvent";
import { Student } from "../../foundation/models/Student";
import { Class } from "../../foundation/models/Class";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { ExamPaperDraft } from "../../exam-papers/models/ExamPaperDraft";
import { ExamError } from "./ExamService";
import { markIsSaved } from "./ExamScriptBatchService";
import { savedCheck, scriptCheckBlockersOf, countableFrom } from "./ExamCheckService";
import { reconcileCustody } from "./ExamCustodyService";
import { readinessOf } from "./ExamRecheckService";
import { differencesOf } from "../examChecks";
import { matchDraft, buildQuestionList } from "../examPaperQuestions";
import { arabicSchemeSetFor, arabicListFor } from "../arabicSchemes";
import { arabicGroupLevels, type QuestionKeys } from "./ExamPaperQuestionService";

const idStr = (v: unknown): string => String(v);
const OPEN = [...SCRIPT_BATCH_OPEN];
const ACCEPTED_UP = ["ACCEPTED", "SUBMITTED", "RETURNED"];
const DONE = ["SUBMITTED", "RETURNED"];

export interface BoardRound {
  round: number;
  /** Students in a live (not taken back) batch of this round. */
  assigned: number;
  /** …whose batch the teacher has accepted (or gone further). */
  accepted: number;
  /** …whose marks (round 1) / check (round 2/3) are saved. */
  saved: number;
  /** …whose batch has been handed in. */
  handedIn: number;
  /** …whose scripts are back with Office (batch RETURNED). */
  scriptsBack: number;
  /** Active roster students not in any live batch of this round. */
  notGivenOut: number;
}

export interface BoardRow {
  paperId: string;
  classId: string;
  className: string | null;
  classLevel: number | null;
  subject: string;
  students: number;
  rounds: BoardRound[];
  openDifferences: number;
  custodyOk: boolean;
  custodyIssues: number;
  tabulated: boolean;
  readyToTabulate: boolean;
  /** Not tabulated and not yet ready: someone still has something to do. */
  workLeft: boolean;
  /** The round "খাতা দিন" should open on, or null when nothing is left to give out. */
  nextRound: number | null;
}

export interface BoardRowInput {
  paper: Pick<IExamPaper, "classId" | "sectionId" | "components"> & { _id: unknown; subject: string; tabulatedAt?: Date | null };
  /** Active students of the paper's CLASS (the section filter is applied here, as createScriptBatch does). */
  classStudents: ReadonlyArray<{ _id: unknown; sectionId?: unknown }>;
  /** The paper's live (non-cancelled) batches. */
  batches: readonly IExamScriptBatch[];
  /** Every component mark of the paper. */
  marks: readonly IExamMark[];
  custodyEvents: readonly IExamCustodyEvent[];
  /** Question keys of the paper's final question paper, or null when it has no per-question list. */
  questionKeys: QuestionKeys;
  className: string | null;
  classLevel: number | null;
}

/** Pure: one paper's board row from its already-fetched rows. */
export function computeBoardRow(input: BoardRowInput): BoardRow {
  const { paper, batches, marks, custodyEvents } = input;
  const classRoster = input.classStudents.map((s) => idStr(s._id));
  const sectionRoster = new Set(
    input.classStudents
      .filter((s) => !paper.sectionId || idStr(s.sectionId) === idStr(paper.sectionId))
      .map((s) => idStr(s._id)),
  );
  const finalMarks = marks.filter((m) => m.component === "FINAL");

  const rounds: BoardRound[] = [1, 2, 3].map((round) => {
    const inRound = batches.filter((b) => b.round === round);
    const ids = (pick: (b: IExamScriptBatch) => boolean): Set<string> =>
      new Set(inRound.filter(pick).flatMap((b) => b.studentIds.map(idStr)));
    const assigned = ids(() => true);
    const saved = new Set<string>();
    for (const b of inRound) {
      if (b.status === "ISSUED") continue;
      const inBatch = new Set(b.studentIds.map(idStr));
      for (const m of finalMarks) {
        if (!inBatch.has(idStr(m.studentId))) continue;
        const ok = round > 1 ? !!savedCheck(m, b) : markIsSaved(m, b.issuedAt, input.questionKeys);
        if (ok) saved.add(idStr(m.studentId));
      }
    }
    return {
      round,
      assigned: assigned.size,
      accepted: ids((b) => ACCEPTED_UP.includes(b.status)).size,
      saved: saved.size,
      handedIn: ids((b) => DONE.includes(b.status)).size,
      scriptsBack: ids((b) => b.status === "RETURNED").size,
      notGivenOut: [...sectionRoster].filter((s) => !assigned.has(s)).length,
    };
  });

  const countable = countableFrom(batches);
  const openDifferences = finalMarks
    .flatMap((m) => differencesOf(idStr(m.studentId), m, countable))
    .filter((d) => d.open).length;

  const studentsPresent = finalMarks.filter((m) => (m.resolvedStatus ?? m.status) === "PRESENT").length;
  const custody = reconcileCustody(custodyEvents, studentsPresent);

  const tabulated = !!paper.tabulatedAt;
  const readiness = readinessOf({
    componentCount: paper.components.length,
    rosterSize: classRoster.length,
    marks,
    custodyBlockers: custody.blockers,
    scriptCheckBlockers: scriptCheckBlockersOf(batches, finalMarks, sectionRoster),
    batched: batches.length > 0,
  });
  const ready = !tabulated && readiness.ready;

  // What "খাতা দিন" opens on: the first check while students are still unassigned, else the second check
  // for students whose first check is handed in and who are not yet in a round-2 batch.
  const r1Done = new Set(
    batches.filter((b) => b.round === 1 && DONE.includes(b.status)).flatMap((b) => b.studentIds.map(idStr)),
  );
  const r2Taken = new Set(batches.filter((b) => b.round === 2).flatMap((b) => b.studentIds.map(idStr)));
  const r2Free = [...r1Done].filter((s) => sectionRoster.has(s) && !r2Taken.has(s)).length;
  const nextRound = tabulated ? null : rounds[0].notGivenOut > 0 ? 1 : r2Free > 0 ? 2 : null;

  return {
    paperId: idStr(paper._id),
    classId: idStr(paper.classId),
    className: input.className,
    classLevel: input.classLevel,
    subject: paper.subject,
    students: sectionRoster.size,
    rounds,
    openDifferences,
    custodyOk: custody.balanced,
    custodyIssues: custody.blockers.length,
    tabulated,
    readyToTabulate: ready,
    workLeft: !tabulated && !ready,
    nextRound,
  };
}

/** The whole board of one exam: every paper, ordered by class level then subject. */
export async function examScriptBoard(examId: string): Promise<BoardRow[]> {
  const exam = await Exam.findById(examId);
  if (!exam) throw new ExamError("পরীক্ষা পাওয়া যায়নি");
  const eid = new Types.ObjectId(examId);

  const papers = await ExamPaper.find({ examId: eid });
  if (!papers.length) return [];
  const classIds = [...new Set(papers.map((p) => idStr(p.classId)))];

  const [batches, marks, events, students, classes, year] = await Promise.all([
    ExamScriptBatch.find({ examId: eid, status: { $in: OPEN } }),
    ExamMark.find({ examId: eid }),
    ExamCustodyEvent.find({ examId: eid }),
    Student.find({ classId: { $in: classIds }, active: true }),
    Class.find({ _id: { $in: classIds } }),
    AcademicYear.findById(exam.academicYearId),
  ]);
  const classById = new Map(classes.map((c) => [idStr(c._id), c]));

  // The question-paper drafts of this exam's year + term, once (instead of one lookup per paper).
  const m = year?.label.match(/\d{4}/);
  const y = year ? (m ? Number(m[0]) : year.startDate.getUTCFullYear()) : null;
  const drafts =
    y === null
      ? []
      : await ExamPaperDraft.find({ year: y, term: exam.term, classLevel: { $in: classes.map((c) => c.level) } });

  const group = <T>(rows: readonly T[], key: (r: T) => string): Map<string, T[]> => {
    const out = new Map<string, T[]>();
    for (const r of rows) {
      const k = key(r);
      const list = out.get(k);
      if (list) list.push(r); else out.set(k, [r]);
    }
    return out;
  };
  const batchesBy = group(batches, (b) => idStr(b.paperId));
  const marksBy = group(marks, (mk) => idStr(mk.paperId));
  const eventsBy = group(events.filter((e) => e.paperId), (e) => idStr(e.paperId));
  const studentsBy = group(students, (s) => idStr(s.classId));

  // MK-6: ARABIC papers have a list per student (their Arabic group's scheme) — one bulk read of the groups.
  const arabicSet = y === null ? null : arabicSchemeSetFor(y, exam.term);
  const arabicClassIds = new Set(
    papers.filter((p) => p.subject === "ARABIC" && (classById.get(idStr(p.classId))?.level ?? 0) >= 1).map((p) => idStr(p.classId)),
  );
  // The ids: the active class roster PLUS every student of an ARABIC paper's live batches — a student who has
  // since left is still in a batch, and submit / the batch list resolve their list, so the board must too.
  const arabicPaperIds = new Set(papers.filter((p) => p.subject === "ARABIC").map((p) => idStr(p._id)));
  const arabicIds = new Set<string>(
    students.filter((s) => arabicClassIds.has(idStr(s.classId))).map((s) => idStr(s._id)),
  );
  for (const b of batches) if (arabicPaperIds.has(idStr(b.paperId))) for (const sid of b.studentIds) arabicIds.add(idStr(sid));
  const groupLevels = arabicSet && arabicClassIds.size ? await arabicGroupLevels([...arabicIds]) : new Map<string, string>();

  const rows = papers.map((paper) => {
    const cls = classById.get(idStr(paper.classId));
    let questionKeys: QuestionKeys = null;
    if (arabicSet && cls && paper.subject === "ARABIC") {
      const cache = new Map<string, string[]>();
      questionKeys = (studentId: string) => {
        let k = cache.get(studentId);
        if (!k) {
          k = arabicListFor(arabicSet, cls.level, groupLevels.get(studentId), paper.paperFullMarks).questions.map((q) => q.key);
          cache.set(studentId, k);
        }
        return k;
      };
    } else if (y !== null && cls) {
      const { draft } = matchDraft(drafts, { year: y, term: exam.term, classLevel: cls.level, subject: paper.subject });
      if (draft) questionKeys = buildQuestionList(draft, paper.paperFullMarks).questions.map((q) => q.key);
    }
    return computeBoardRow({
      paper,
      classStudents: studentsBy.get(idStr(paper.classId)) ?? [],
      batches: batchesBy.get(idStr(paper._id)) ?? [],
      marks: marksBy.get(idStr(paper._id)) ?? [],
      custodyEvents: eventsBy.get(idStr(paper._id)) ?? [],
      questionKeys,
      className: cls?.nameBn ?? null,
      classLevel: cls?.level ?? null,
    });
  });
  return rows.sort(
    (a, b) => (a.classLevel ?? 99) - (b.classLevel ?? 99) || (a.className ?? "").localeCompare(b.className ?? "") || a.subject.localeCompare(b.subject),
  );
}
