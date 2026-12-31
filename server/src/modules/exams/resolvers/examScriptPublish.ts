/**
 * Showing scanned exam papers to guardians (D-#1750).
 *
 *   guardianExamScripts                        — the child's own guardian (guardian:read_child + link).
 *   examScriptPublishState                     — staff who read the scan desk.
 *   publishExamScripts / unpublishExamScripts  — exam_results:publish.
 *   setExamScriptHold                          — class_test_script:scan OR exam_results:publish.
 */
import { builder } from "../../../schema";
import { ForbiddenError } from "../../../middleware/authz";
import { callerHasPermission, type Permission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { ExamError } from "../services/ExamService";
import {
  examScriptPublishState,
  guardianExamScripts,
  publishExamScripts,
  setExamScriptHold,
  unpublishExamScripts,
  type ExamScriptPublishState,
  type GuardianExamScript,
} from "../services/ExamScriptPublishService";
import { examScriptSheet } from "../services/ExamScriptService";
import { SheetRef } from "./examScript";

function assertAny(ctx: AppContext, keys: Permission[], message: string): string {
  const auth = ctx.auth;
  if (!auth) throw new ForbiddenError("Unauthenticated");
  if (!keys.some((k) => callerHasPermission(auth, k))) throw new ForbiddenError(message);
  return auth.userId;
}

const assertPublisher = (ctx: AppContext): string =>
  assertAny(ctx, ["exam_results:publish"], "অভিভাবকদের খাতা দেখানো প্রধান শিক্ষকের কাজ");

async function guarded<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof ExamError) throw new ForbiddenError(e.message);
    throw e;
  }
}

const PageRef = builder.objectRef<GuardianExamScript["pages"][number]>("GuardianExamScriptPage");
PageRef.implement({
  fields: (t) => ({ fileId: t.exposeString("fileId"), mime: t.exposeString("mime") }),
});

const GuardianScriptRef = builder.objectRef<GuardianExamScript>("GuardianExamScript");
GuardianScriptRef.implement({
  fields: (t) => ({
    subject: t.exposeString("subject"),
    subjectLabelBn: t.exposeString("subjectLabelBn"),
    pages: t.field({ type: [PageRef], resolve: (x) => x.pages }),
  }),
});

const StateRef = builder.objectRef<ExamScriptPublishState>("ExamScriptPublishState");
StateRef.implement({
  fields: (t) => ({
    examId: t.exposeString("examId"),
    resultsPublished: t.exposeBoolean("resultsPublished"),
    published: t.exposeBoolean("published"),
    publishedAt: t.exposeString("publishedAt", { nullable: true }),
    showingCount: t.exposeInt("showingCount"),
    readyCount: t.exposeInt("readyCount"),
    newCount: t.exposeInt("newCount"),
    heldCount: t.exposeInt("heldCount"),
    showingChildren: t.exposeInt("showingChildren"),
    publishChildren: t.exposeInt("publishChildren"),
    messageChildren: t.exposeInt("messageChildren"),
  }),
});

builder.queryField("guardianExamScripts", (t) =>
  t.field({
    type: [GuardianScriptRef],
    description:
      "A linked child's scanned papers of one exam, only those the school has shown (guardian plane). " +
      "A held or unreleased paper is absent.",
    authScopes: { hasPermission: "guardian:read_child" },
    args: { studentId: t.arg.string({ required: true }), examId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => guarded(guardianExamScripts(ctx, args.studentId, args.examId)),
  }),
);

builder.queryField("examScriptPublishState", (t) =>
  t.field({
    type: StateRef,
    description: "Whether an exam's scanned papers are shown to guardians, with counts.",
    authScopes: { hasAnyPermission: ["exam_results:view", "class_test_script:scan", "exam_results:publish"] },
    args: { examId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertAny(ctx, ["exam_results:view", "class_test_script:scan", "exam_results:publish"], "পরীক্ষার তথ্য দেখার অনুমতি নেই");
      return guarded(examScriptPublishState(args.examId));
    },
  }),
);

builder.mutationField("publishExamScripts", (t) =>
  t.field({
    type: StateRef,
    description:
      "Show the scanned, not-held papers of a PUBLISHED exam to guardians and send one message per child. " +
      "Pressing again adds only new papers. Audited.",
    authScopes: { hasPermission: "exam_results:publish" },
    args: { examId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => guarded(publishExamScripts(args.examId, assertPublisher(ctx))),
  }),
);

builder.mutationField("unpublishExamScripts", (t) =>
  t.field({
    type: StateRef,
    description: "Hide an exam's papers from guardians. No message is sent. Audited.",
    authScopes: { hasPermission: "exam_results:publish" },
    args: { examId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => guarded(unpublishExamScripts(args.examId, assertPublisher(ctx))),
  }),
);

builder.mutationField("setExamScriptHold", (t) =>
  t.field({
    type: SheetRef,
    description: "Hold one child's paper back from guardians (note required), or lift the hold. Audited.",
    authScopes: { hasAnyPermission: ["class_test_script:scan", "exam_results:publish"] },
    args: {
      paperId: t.arg.string({ required: true }),
      studentId: t.arg.string({ required: true }),
      hold: t.arg.boolean({ required: true }),
      note: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      const actor = assertAny(ctx, ["class_test_script:scan", "exam_results:publish"], "খাতা আটকে রাখার অনুমতি নেই");
      await guarded(setExamScriptHold(args.paperId, args.studentId, args.hold, args.note, actor));
      return examScriptSheet(args.paperId);
    },
  }),
);
