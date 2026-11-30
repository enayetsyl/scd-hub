/**
 * Office board resolver — MK-5 (.claude/plans/exam-script-checking.md): "খাতা দেখার অবস্থা".
 * One query returns every paper of an exam with its per-round script counts, open differences,
 * custody state and tabulation readiness (computed in `ExamBoardService`, no per-paper queries).
 *
 * Gate: `exam_results:assign` (Office, Principal) — the same as the screens a row opens (খাতা বণ্টন, পার্থক্য).
 * Count fields are named for what they count (`handedIn`, `scriptsBack`) — never "return…" count names
 * (the support async-rewrite test keeps those words out of the schema).
 */
import { builder } from "../../../schema";
import { ForbiddenError } from "../../../middleware/authz";
import { callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { examScriptBoard, type BoardRow, type BoardRound } from "../services/ExamBoardService";
import { ExamError } from "../services/ExamService";

/** Exported for the permission test. */
export function assertBoardReader(ctx: Pick<AppContext, "auth">): void {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  if (!callerHasPermission(ctx.auth, "exam_results:assign")) {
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
  }),
});

builder.queryField("examScriptBoard", (t) =>
  t.field({
    type: [RowRef],
    description:
      "MK-5: the Office board of one exam — per class-subject paper, the scripts at each step of every check round, " +
      "open differences, custody state and whether the paper can be tabulated. Office/Principal/exam manager.",
    authScopes: { hasAnyPermission: ["exam_results:assign"] },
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
