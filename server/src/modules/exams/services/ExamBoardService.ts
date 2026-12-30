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
import { isOralOnly } from "../examDefaults";
import { Exam } from "../models/Exam";
import { ExamPaper, type IExamPaper } from "../models/ExamPaper";
import { ExamMark, type IExamMark } from "../models/ExamMark";
import { ExamScriptBatch, SCRIPT_BATCH_OPEN, type IExamScriptBatch } from "../models/ExamScriptBatch";
import { ExamCustodyEvent, type IExamCustodyEvent } from "../models/ExamCustodyEvent";
import { Student } from "../../foundation/models/Student";
import { User } from "../../foundation/models/User";
import { personName } from "../../../lib/personName";
import { Class } from "../../foundation/models/Class";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { ExamPaperDraft } from "../../exam-papers/models/ExamPaperDraft";
import { ExamError } from "./ExamService";
import { correctionRosters } from "./examClass";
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

/** Where a paper is in its life (owner ask 18 Dec 2026: "কার কাছে কোন খাতা"). Bangla labels live in the app. */
export const BOARD_PHASES = [
  "NOT_GIVEN",
  "R1_CHECKING",
  "R2_CHECKING",
  "R3_CHECKING",
  "DIFFERENCES_OPEN",
  "SCRIPTS_BACK_DUE",
  "AWAITING_NEXT",
  "REST_NOT_GIVEN",
  "BLOCKED",
  "READY",
  "TABULATED",
  // ORAL-only papers (Quran): no scripts, so no rounds — only "oral not pulled yet" / "oral marks pulled".
  "ORAL_NOT_PULLED",
  "ORAL_PULLED",
] as const;
export type BoardPhase = (typeof BOARD_PHASES)[number];

/** What the holder of one batch has done so far. */
export type BatchStage = "GIVEN" | "ACCEPTED" | "SAVING" | "HANDED_IN" | "BACK";

/** What is left for a batch (null once the scripts are back with Office). RECEIVE is OFFICE's job: the teacher
 *  has recorded the return and Office has not yet counted the scripts in; it is never held against the teacher. */
export type BatchLeft = "ACCEPT" | "ENTER_MARKS" | "CHECK" | "HAND_IN" | "RETURN_SCRIPTS" | "RECEIVE";

/** One live batch: who holds how many scripts of which paper, and where it stands. */
export interface BoardBatch {
  batchId: string;
  round: number;
  teacherUserId: string;
  teacherName: string | null;
  students: number;
  /** Students whose marks (round 1) / check (round 2/3) are saved. */
  saved: number;
  status: string;
  stage: BatchStage;
  left: BatchLeft | null;
  /** The teacher has recorded handing the scripts back (Office's receive is next). */
  returnRecorded: boolean;
  issuedAt: Date;
  /** Whole days since the batch was given (stops counting once it is back with Office). */
  daysHeld: number;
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
  phase: BoardPhase;
  /** When the paper entered its phase (oldest hold for a checking phase), or null. */
  phaseSince: Date | null;
  /** Why a not-ready paper is stuck when nobody holds anything (phase BLOCKED), else null. */
  blockedReason: string | null;
  /** Every live batch of the paper, oldest first. */
  batches: BoardBatch[];
}

export interface BoardRowInput {
  paper: Pick<IExamPaper, "classId" | "sectionId" | "components"> & { _id: unknown; subject: string; tabulatedAt?: Date | null };
  /** The students the paper needs marks for: active students of its CLASS (the section filter is applied here, as createScriptBatch does). */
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
  /** Teacher user id -> display name (one batched read in the caller). */
  teacherNames?: ReadonlyMap<string, string>;
  /** "Now", injectable so the days-held count is testable. */
  now?: Date;
}

const DAY_MS = 86_400_000;

/** Pure: the single phase of a paper, from the facts the builder already computed. */
export function phaseOf(f: {
  tabulated: boolean;
  ready: boolean;
  batches: readonly Pick<IExamScriptBatch, "round" | "status" | "issuedAt" | "submittedAt" | "returnedAt">[];
  openDifferences: number;
  nextRound: number | null;
}): { phase: BoardPhase; since: Date | null } {
  if (f.tabulated) return { phase: "TABULATED", since: null };
  if (f.ready) return { phase: "READY", since: null };
  if (!f.batches.length) return { phase: "NOT_GIVEN", since: null };
  const oldest = (dates: Array<Date | undefined>): Date | null => {
    const ds = dates.filter((d): d is Date => !!d).map((d) => d.getTime());
    return ds.length ? new Date(Math.min(...ds)) : null;
  };
  for (const round of [3, 2, 1] as const) {
    const held = f.batches.filter((b) => b.round === round && (b.status === "ISSUED" || b.status === "ACCEPTED"));
    if (held.length) return { phase: `R${round}_CHECKING` as BoardPhase, since: oldest(held.map((b) => b.issuedAt)) };
  }
  if (f.openDifferences > 0) {
    const latest = f.batches.filter((b) => b.round > 1).map((b) => (b.returnedAt ?? b.submittedAt)?.getTime() ?? 0);
    return { phase: "DIFFERENCES_OPEN", since: latest.length && Math.max(...latest) ? new Date(Math.max(...latest)) : null };
  }
  // Scripts really still out (handed in by marks, not yet counted back at Office).
  const handedIn = f.batches.filter((b) => b.status === "SUBMITTED");
  if (handedIn.length) return { phase: "SCRIPTS_BACK_DUE", since: oldest(handedIn.map((b) => b.submittedAt)) };
  if (f.nextRound === 1) return { phase: "REST_NOT_GIVEN", since: null };
  if (f.nextRound === 2) return { phase: "AWAITING_NEXT", since: null };
  // Not ready, nothing held, nothing to give out: something else (question-paper count, disputed count, missing marks…).
  return { phase: "BLOCKED", since: null };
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

  const savedOf = (b: IExamScriptBatch): Set<string> => {
    const out = new Set<string>();
    if (b.status === "ISSUED") return out;
    const inBatch = new Set(b.studentIds.map(idStr));
    for (const m of finalMarks) {
      if (!inBatch.has(idStr(m.studentId))) continue;
      const ok = b.round > 1 ? !!savedCheck(m, b) : markIsSaved(m, b.issuedAt, input.questionKeys);
      if (ok) out.add(idStr(m.studentId));
    }
    return out;
  };

  const rounds: BoardRound[] = [1, 2, 3].map((round) => {
    const inRound = batches.filter((b) => b.round === round);
    const ids = (pick: (b: IExamScriptBatch) => boolean): Set<string> =>
      new Set(inRound.filter(pick).flatMap((b) => b.studentIds.map(idStr)));
    const assigned = ids(() => true);
    const saved = new Set<string>();
    for (const b of inRound) for (const sid of savedOf(b)) saved.add(sid);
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
  // Board-only view: a check round still out with its batch open (not yet RETURNED) is work in progress, not a
  // mismatch. Readiness (tabulation gate) keeps the strict `custody` above.
  const isOut = (b: IExamScriptBatch) => b.status === "ISSUED" || b.status === "ACCEPTED" || b.status === "SUBMITTED";
  const boardCustody = reconcileCustody(custodyEvents, studentsPresent, {
    check: batches.some((b) => b.round === 1 && isOut(b)),
    recheck: batches.some((b) => b.round > 1 && isOut(b)),
  });

  const tabulated = !!paper.tabulatedAt;
  const readiness = readinessOf({
    componentCount: paper.components.length,
    rosterIds: new Set(classRoster),
    marks,
    custodyBlockers: custody.blockers,
    scriptCheckBlockers: scriptCheckBlockersOf(batches, finalMarks, sectionRoster),
    batched: batches.length > 0,
  });
  const ready = !tabulated && readiness.ready;

  if (isOralOnly(paper)) {
    // No script, no custody, no rounds: the only work is getting the locked viva marks in.
    const phase: BoardPhase = tabulated ? "TABULATED" : ready ? "ORAL_PULLED" : "ORAL_NOT_PULLED";
    return {
      paperId: idStr(paper._id),
      classId: idStr(paper.classId),
      className: input.className,
      classLevel: input.classLevel,
      subject: paper.subject,
      students: sectionRoster.size,
      rounds: [1, 2, 3].map((round) => ({ round, assigned: 0, accepted: 0, saved: 0, handedIn: 0, scriptsBack: 0, notGivenOut: 0 })),
      openDifferences: 0,
      custodyOk: true,
      custodyIssues: 0,
      tabulated,
      readyToTabulate: ready,
      workLeft: !tabulated && !ready,
      nextRound: null,
      phase,
      phaseSince: null,
      blockedReason: phase === "ORAL_NOT_PULLED" ? (readiness.missingMarks > 0 ? `${readiness.missingMarks}টি মৌখিক নম্বর এখনও আসেনি` : null) : null,
      batches: [],
    };
  }

  // What "খাতা দিন" opens on: the first check while students are still unassigned, else the second check
  // for students whose first check is handed in and who are not yet in a round-2 batch.
  const r1Done = new Set(
    batches.filter((b) => b.round === 1 && DONE.includes(b.status)).flatMap((b) => b.studentIds.map(idStr)),
  );
  const r2Taken = new Set(batches.filter((b) => b.round === 2).flatMap((b) => b.studentIds.map(idStr)));
  const r2Free = [...r1Done].filter((s) => sectionRoster.has(s) && !r2Taken.has(s)).length;
  const nextRound = tabulated ? null : rounds[0].notGivenOut > 0 ? 1 : r2Free > 0 ? 2 : null;

  const now = (input.now ?? new Date()).getTime();
  const boardBatches: BoardBatch[] = [...batches]
    .sort((a, b) => a.issuedAt.getTime() - b.issuedAt.getTime())
    .map((b) => {
      const n = b.studentIds.length;
      const saved = savedOf(b).size;
      const stage: BatchStage =
        b.status === "RETURNED" ? "BACK" : b.status === "SUBMITTED" ? "HANDED_IN" : b.status === "ISSUED" ? "GIVEN" : saved > 0 ? "SAVING" : "ACCEPTED";
      const left: BatchLeft | null =
        b.status === "RETURNED"
          ? null
          : b.status === "SUBMITTED"
            ? b.returnCustodyEventId ? "RECEIVE" : "RETURN_SCRIPTS"
            : b.status === "ISSUED"
              ? "ACCEPT"
              : saved < n
                ? b.round === 1 ? "ENTER_MARKS" : "CHECK"
                : "HAND_IN";
      const end = b.status === "RETURNED" ? (b.returnedAt ?? b.submittedAt)?.getTime() ?? now : now;
      return {
        batchId: idStr(b._id),
        round: b.round,
        teacherUserId: idStr(b.teacherUserId),
        teacherName: input.teacherNames?.get(idStr(b.teacherUserId)) ?? null,
        students: n,
        saved,
        status: b.status,
        stage,
        left,
        returnRecorded: !!b.returnCustodyEventId,
        issuedAt: b.issuedAt,
        daysHeld: Math.max(0, Math.floor((end - b.issuedAt.getTime()) / DAY_MS)),
      };
    });
  const { phase, since } = phaseOf({
    tabulated,
    ready,
    batches,
    openDifferences,
    nextRound,
  });
  const blockers = [
    ...custody.blockers,
    ...readiness.scriptCheckBlockers,
    ...(readiness.missingMarks > 0 ? [`${readiness.missingMarks}টি নম্বর এখনও দেওয়া হয়নি`] : []),
  ];
  const blockedReason = phase === "BLOCKED" ? blockers.join("; ") || null : null;

  return {
    paperId: idStr(paper._id),
    classId: idStr(paper.classId),
    className: input.className,
    classLevel: input.classLevel,
    subject: paper.subject,
    students: sectionRoster.size,
    rounds,
    openDifferences,
    custodyOk: boardCustody.balanced,
    custodyIssues: boardCustody.blockers.length,
    tabulated,
    readyToTabulate: ready,
    workLeft: !tabulated && !ready,
    nextRound,
    phase,
    phaseSince: since,
    blockedReason,
    batches: boardBatches,
  };
}

/** The whole board of one exam: every paper, ordered by class level then subject. */
export async function examScriptBoard(examId: string): Promise<BoardRow[]> {
  const exam = await Exam.findById(examId);
  if (!exam) throw new ExamError("পরীক্ষা পাওয়া যায়নি");
  const eid = new Types.ObjectId(examId);

  // ORAL-only papers stay on the board with their own phase: they block submitExamResults until tabulated.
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
  // Papers corrected after publishing or after the year change: who sat them, not today's class.
  const corrected = await correctionRosters(papers);
  const classById = new Map(classes.map((c) => [idStr(c._id), c]));
  const teacherIds = [...new Set(batches.map((b) => idStr(b.teacherUserId)))];
  const teachers = teacherIds.length ? await User.find({ _id: { $in: teacherIds } }) : [];
  const teacherNames = new Map(teachers.map((u) => [idStr(u._id), personName(u as { name?: string; nameBn?: string })]));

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
  const groupLevels = arabicSet && arabicClassIds.size ? await arabicGroupLevels([...arabicIds], exam.startDateKey) : new Map<string, string>();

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
      classStudents:
        corrected.get(idStr(paper._id))?.required.map((c) => ({ _id: c.student._id, sectionId: c.sectionId })) ??
        studentsBy.get(idStr(paper.classId)) ??
        [],
      batches: batchesBy.get(idStr(paper._id)) ?? [],
      marks: marksBy.get(idStr(paper._id)) ?? [],
      custodyEvents: eventsBy.get(idStr(paper._id)) ?? [],
      questionKeys,
      className: cls?.nameBn ?? null,
      classLevel: cls?.level ?? null,
      teacherNames,
    });
  });
  return rows.sort(
    (a, b) => (a.classLevel ?? 99) - (b.classLevel ?? 99) || (a.className ?? "").localeCompare(b.className ?? "") || a.subject.localeCompare(b.subject),
  );
}

// ---------------------------------------------------------------------------
// "শিক্ষক অনুযায়ী": the same rows, grouped by who holds the scripts.
// ---------------------------------------------------------------------------

export interface TeacherBatch extends BoardBatch {
  paperId: string;
  classId: string;
  className: string | null;
  classLevel: number | null;
  subject: string;
}

export interface TeacherLoad {
  teacherUserId: string;
  teacherName: string | null;
  /** Batches still with the teacher (not back at Office), oldest first. */
  open: TeacherBatch[];
  /** Batches the teacher handed back whose receipt Office has not recorded yet — Office's job, not the teacher's. */
  atOffice: TeacherBatch[];
  /** Batches already back at Office. */
  done: TeacherBatch[];
  /** Per `left` code: how many open batches wait on the teacher for it (RECEIVE is never counted). */
  leftCounts: Record<Exclude<BatchLeft, "RECEIVE">, number>;
}

/** Pure: group a board's live batches by teacher. Most-waiting teacher first; each list oldest first. */
export function groupByTeacher(rows: readonly BoardRow[]): TeacherLoad[] {
  const by = new Map<string, TeacherLoad>();
  for (const r of rows) {
    for (const b of r.batches) {
      let t = by.get(b.teacherUserId);
      if (!t) {
        t = {
          teacherUserId: b.teacherUserId,
          teacherName: b.teacherName,
          open: [],
          atOffice: [],
          done: [],
          leftCounts: { ACCEPT: 0, ENTER_MARKS: 0, CHECK: 0, HAND_IN: 0, RETURN_SCRIPTS: 0 },
        };
        by.set(b.teacherUserId, t);
      }
      const tb: TeacherBatch = {
        ...b,
        paperId: r.paperId,
        classId: r.classId,
        className: r.className,
        classLevel: r.classLevel,
        subject: r.subject,
      };
      if (b.left === "RECEIVE") t.atOffice.push(tb);
      else if (b.left) {
        t.open.push(tb);
        t.leftCounts[b.left] += 1;
      } else t.done.push(tb);
    }
  }
  const oldestFirst = (a: TeacherBatch, b: TeacherBatch): number => a.issuedAt.getTime() - b.issuedAt.getTime();
  const out = [...by.values()];
  for (const t of out) {
    t.open.sort(oldestFirst);
    t.atOffice.sort(oldestFirst);
    t.done.sort(oldestFirst);
  }
  return out.sort(
    (a, b) => b.open.length - a.open.length || (a.teacherName ?? "").localeCompare(b.teacherName ?? ""),
  );
}

/** The by-teacher view of one exam (one board read, then grouped). */
export async function examScriptsByTeacher(examId: string): Promise<TeacherLoad[]> {
  return groupByTeacher(await examScriptBoard(examId));
}
