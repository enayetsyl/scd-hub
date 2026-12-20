/**
 * Office board resolver — MK-5 (.claude/plans/exam-script-checking.md): "খাতা দেখার অবস্থা".
 * One query returns every paper of an exam with its per-round script counts, open differences,
 * custody state and tabulation readiness (computed in `ExamBoardService`, no per-paper queries).
 *
 * Gate: `exam_results:assign` (Office, Principal) — the same as the screens a row opens (খাতা বণ্টন, পার্থক্য) —
 * or `exam_results:supervise` (a senior teacher who may read the board and the by-teacher list, never act).
 * Count fields are named for what they count (`handedIn`, `scriptsBack`) — never "return…" count names
 * (the support async-rewrite test keeps those words out of the schema).
 */
import { builder } from "../../../schema";
import { ForbiddenError } from "../../../middleware/authz";
import { callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import {
  examScriptBoard,
  examScriptsByTeacher,
  type BoardBatch,
  type BoardRow,
  type BoardRound,
  type TeacherBatch,
  type TeacherLoad,
} from "../services/ExamBoardService";
import { remindScriptBatch } from "../services/ExamScriptBatchService";
import { ExamError } from "../services/ExamService";

/** Exported for the permission test. */
export function assertBoardReader(ctx: Pick<AppContext, "auth">): void {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  if (!callerHasPermission(ctx.auth, "exam_results:assign") && !callerHasPermission(ctx.auth, "exam_results:supervise")) {
    throw new ForbiddenError("খাতা দেখার অবস্থা অফিস বা প্রধান শিক্ষকের কাজ");
  }
}

const RoundRef = builder.objectRef<BoardRound>("ExamScriptBoardRound");
RoundRef.implement({
  description: "One check round of one paper: how many STUDENTS' scripts are at each step (taken-back batches excluded).",
  fields: (t) => ({
    round: t.exposeInt("round"),
    assigned: t.exposeInt("assigned"),
    accepted: t.exposeInt("accepted"),
    saved: t.exposeInt("saved"),
    handedIn: t.exposeInt("handedIn", { description: "Students whose batch has been submitted." }),
    scriptsBack: t.exposeInt("scriptsBack", { description: "Students whose scripts are back with Office." }),
    notGivenOut: t.exposeInt("notGivenOut", { description: "Active roster students in no live batch of this round." }),
  }),
});

const BatchRef = builder.objectRef<BoardBatch>("ExamScriptBoardBatch");
BatchRef.implement({
  description: "One live batch of a paper: who holds it, how far they are, how long they have had it.",
  fields: (t) => ({
    batchId: t.exposeString("batchId"),
    round: t.exposeInt("round"),
    teacherUserId: t.exposeString("teacherUserId"),
    teacherName: t.exposeString("teacherName", { nullable: true }),
    students: t.exposeInt("students"),
    saved: t.exposeInt("saved"),
    status: t.exposeString("status"),
    stage: t.exposeString("stage", { description: "GIVEN | ACCEPTED | SAVING | HANDED_IN | BACK" }),
    left: t.exposeString("left", {
      nullable: true,
      description: "ACCEPT | ENTER_MARKS | CHECK | HAND_IN | RETURN_SCRIPTS | RECEIVE (Office's job); null once the scripts are back with Office.",
    }),
    returnRecorded: t.exposeBoolean("returnRecorded"),
    issuedAt: t.string({ resolve: (b) => b.issuedAt.toISOString() }),
    daysHeld: t.exposeInt("daysHeld"),
  }),
});

const RowRef = builder.objectRef<BoardRow>("ExamScriptBoardRow");
RowRef.implement({
  description: "One class-subject paper on the Office board.",
  fields: (t) => ({
    paperId: t.exposeString("paperId"),
    classId: t.exposeString("classId"),
    className: t.exposeString("className", { nullable: true }),
    classLevel: t.exposeInt("classLevel", { nullable: true }),
    subject: t.exposeString("subject"),
    students: t.exposeInt("students"),
    rounds: t.field({ type: [RoundRef], resolve: (r) => r.rounds }),
    openDifferences: t.exposeInt("openDifferences"),
    custodyOk: t.exposeBoolean("custodyOk"),
    custodyIssues: t.exposeInt("custodyIssues"),
    tabulated: t.exposeBoolean("tabulated"),
    readyToTabulate: t.exposeBoolean("readyToTabulate"),
    workLeft: t.exposeBoolean("workLeft"),
    nextRound: t.exposeInt("nextRound", { nullable: true }),
    phase: t.exposeString("phase", {
      description: "NOT_GIVEN | R1_CHECKING | R2_CHECKING | R3_CHECKING | DIFFERENCES_OPEN | SCRIPTS_BACK_DUE | AWAITING_NEXT | REST_NOT_GIVEN | BLOCKED | READY | TABULATED | ORAL_NOT_PULLED | ORAL_PULLED",
    }),
    phaseSince: t.string({ nullable: true, resolve: (r) => r.phaseSince?.toISOString() ?? null }),
    blockedReason: t.exposeString("blockedReason", { nullable: true }),
    batches: t.field({ type: [BatchRef], resolve: (r) => r.batches }),
  }),
});

const TeacherBatchRef = builder.objectRef<TeacherBatch>("ExamScriptTeacherBatch");
TeacherBatchRef.implement({
  description: "A live batch with its paper, for the by-teacher view.",
  fields: (t) => ({
    batchId: t.exposeString("batchId"),
    paperId: t.exposeString("paperId"),
    classId: t.exposeString("classId"),
    className: t.exposeString("className", { nullable: true }),
    classLevel: t.exposeInt("classLevel", { nullable: true }),
    subject: t.exposeString("subject"),
    round: t.exposeInt("round"),
    students: t.exposeInt("students"),
    saved: t.exposeInt("saved"),
    status: t.exposeString("status"),
    stage: t.exposeString("stage"),
    left: t.exposeString("left", { nullable: true }),
    returnRecorded: t.exposeBoolean("returnRecorded"),
    issuedAt: t.string({ resolve: (b) => b.issuedAt.toISOString() }),
    daysHeld: t.exposeInt("daysHeld"),
  }),
});

const LeftCountRef = builder.objectRef<{ left: string; count: number }>("ExamScriptLeftCount");
LeftCountRef.implement({
  fields: (t) => ({ left: t.exposeString("left"), count: t.exposeInt("count") }),
});

const TeacherRef = builder.objectRef<TeacherLoad>("ExamScriptTeacherLoad");
TeacherRef.implement({
  description: "What one teacher holds in an exam and what is left for them to do.",
  fields: (t) => ({
    teacherUserId: t.exposeString("teacherUserId"),
    teacherName: t.exposeString("teacherName", { nullable: true }),
    open: t.field({ type: [TeacherBatchRef], resolve: (l) => l.open }),
    atOffice: t.field({ type: [TeacherBatchRef], resolve: (l) => l.atOffice }),
    done: t.field({ type: [TeacherBatchRef], resolve: (l) => l.done }),
    leftCounts: t.field({
      type: [LeftCountRef],
      resolve: (l) => Object.entries(l.leftCounts).filter(([, n]) => n > 0).map(([left, count]) => ({ left, count })),
    }),
  }),
});

builder.queryField("examScriptBoard", (t) =>
  t.field({
    type: [RowRef],
    description:
      "MK-5: the Office board of one exam — per class-subject paper, the scripts at each step of every check round, " +
      "open differences, custody state and whether the paper can be tabulated. Office/Principal/exam manager.",
    authScopes: { hasAnyPermission: ["exam_results:assign", "exam_results:supervise"] },
    args: { examId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertBoardReader(ctx);
      try {
        return await examScriptBoard(args.examId);
      } catch (err) {
        if (err instanceof ExamError) throw new ForbiddenError(err.message);
        throw err;
      }
    },
  }),
);

builder.queryField("examScriptsByTeacher", (t) =>
  t.field({
    type: [TeacherRef],
    description:
      "The board grouped by teacher: each teacher's live batches (oldest first) and what is left for them. " +
      "Office/Principal/exam manager.",
    authScopes: { hasAnyPermission: ["exam_results:assign", "exam_results:supervise"] },
    args: { examId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertBoardReader(ctx);
      try {
        return await examScriptsByTeacher(args.examId);
      } catch (err) {
        if (err instanceof ExamError) throw new ForbiddenError(err.message);
        throw err;
      }
    },
  }),
);

builder.mutationField("remindExamScriptBatch", (t) =>
  t.boolean({
    description:
      "Nudge the holder of a live batch (a notice in their inbox). Once per batch per day: true = sent now, " +
      "false = already reminded today. Office/Principal (exam_results:assign).",
    authScopes: { hasPermission: "exam_results:assign" },
    args: { batchId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertBoardReader(ctx);
      try {
        return await remindScriptBatch(args.batchId, ctx.auth!.userId);
      } catch (err) {
        if (err instanceof ExamError) throw new ForbiddenError(err.message);
        throw err;
      }
    },
  }),
);
