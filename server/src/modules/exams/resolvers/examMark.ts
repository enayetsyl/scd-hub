/**
 * Mark-entry resolvers — EX-3 (docs/prd-exams.md §6, D-#377/#378).
 *
 * Two gates stack here and BOTH must pass:
 *   1. `exam_results:enter_marks` + an ExamAssignment CHECKER row for THIS paper (EX-2). The flat
 *      permission grants nothing on its own.
 *   2. For ADAB only — the caller must be the routine's subject teacher (§9.6).
 * Holders of `exam_results:edit_all` (Office/Principal by default) bypass both; someone has to be able to fix a record.
 */
import { builder } from "../../../schema";
import { Types } from "mongoose";
import { ForbiddenError } from "../../../middleware/authz";
import { callerHasPermission, EXAM_COMPONENTS, MARK_ENTRY_STATUSES } from "@scd/shared";
import type { AppContext } from "../../../context";
import {
  enterMarks,
  proposeCtMarks,
  applyCtPull,
  applyVivaPull,
  type VivaPullResult,
  marksForPaper,
  componentValueOf,
  entryScaleFor,
  assertCanEnterComponent,
  isNoopFinalEntry,
  type MarkEntryInput,
} from "../services/ExamMarkService";
import { ExamError } from "../services/ExamService";
import { paperStudents } from "../services/examClass";
import { assertAssignedTo } from "../services/ExamAssignmentService";
import { assertCheckerMayEnter } from "../services/ExamScriptBatchService";
import { questionListsFor } from "../services/ExamPaperQuestionService";
import type { MarkPartInput } from "../examPaperQuestions";
import { ExamPaper } from "../models/ExamPaper";
import type { IExamMark } from "../models/ExamMark";

const isManager = (ctx: AppContext): boolean =>
  ctx.auth !== null && callerHasPermission(ctx.auth, "exam_results:edit_all");

function assertExamReader(ctx: AppContext): void {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  if (!callerHasPermission(ctx.auth, "exam_results:view")) {
    throw new ForbiddenError("পরীক্ষার তথ্য দেখার অনুমতি নেই");
  }
}

/** `exam_results:enter_marks` + assignment, unless the caller holds `exam_results:edit_all`. */
async function assertMarker(ctx: AppContext, paperId: string): Promise<void> {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  if (isManager(ctx)) return;
  if (!callerHasPermission(ctx.auth, "exam_results:enter_marks")) {
    throw new ForbiddenError("খাতা মূল্যায়নের অনুমতি নেই");
  }
  try {
    await assertAssignedTo(paperId, ctx.auth.userId, ["CHECKER"]);
  } catch (err) {
    if (err instanceof ExamError) throw new ForbiddenError(err.message);
    throw err;
  }
}

function rethrow(err: unknown): never {
  if (err instanceof ExamError) throw new ForbiddenError(err.message);
  throw err;
}

interface MarkView {
  doc: IExamMark;
  /** The component-scale value — DERIVED here, never stored (D-#85). */
  componentValue: number;
  entryScale: number | null;
}

const MarkPartRef = builder.objectRef<MarkPartInput>("ExamMarkPart");
MarkPartRef.implement({
  description: "One question's mark inside a FINAL mark (MK-1); `key` is the question paper's item key.",
  fields: (t) => ({
    key: t.exposeString("key"),
    mark: t.exposeFloat("mark"),
  }),
});

const PaperQuestionRef = builder.objectRef<{ key: string; label: string; maxMarks: number }>("ExamPaperQuestion");
PaperQuestionRef.implement({
  description: "One question of a paper's FINAL question paper, with its maximum (MK-1).",
  fields: (t) => ({
    key: t.exposeString("key"),
    label: t.exposeString("label"),
    // Float: a KG Arabic question can be worth 0.5.
    maxMarks: t.exposeFloat("maxMarks"),
  }),
});

type PaperQuestionListView = {
  questions: Array<{ key: string; label: string; maxMarks: number }>;
  reason: string | null;
  draftId: string | null;
  bookLabel?: string | null;
  listTotal?: number | null;
};
const PaperQuestionListRef = builder.objectRef<PaperQuestionListView>("ExamPaperQuestionList");
PaperQuestionListRef.implement({
  description:
    "The questions a paper is marked by. EMPTY with a `reason` when there is no usable question " +
    "paper (none, not final, or marks that do not add up) — the screen then shows one total box.",
  fields: (t) => ({
    questions: t.field({ type: [PaperQuestionRef], resolve: (v) => v.questions }),
    reason: t.string({ nullable: true, resolve: (v) => v.reason }),
    draftId: t.string({ nullable: true, resolve: (v) => v.draftId }),
    bookLabel: t.string({ nullable: true, description: "MK-6: the Arabic book / level of a per-student list.", resolve: (v) => v.bookLabel ?? null }),
  }),
});

const StudentQuestionListRef = builder.objectRef<{ studentId: string; list: PaperQuestionListView }>("ExamStudentQuestionList");
StudentQuestionListRef.implement({
  description: "MK-6: one student's question list (an ARABIC paper's list depends on the student's Arabic group).",
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    questions: t.field({ type: [PaperQuestionRef], resolve: (v) => v.list.questions }),
    reason: t.string({ nullable: true, resolve: (v) => v.list.reason }),
    bookLabel: t.string({ nullable: true, resolve: (v) => v.list.bookLabel ?? null }),
    listTotal: t.float({ nullable: true, description: "MK-6: the scheme’s own total (to explain a SUM_MISMATCH).", resolve: (v) => v.list.listTotal ?? null }),
  }),
});

const ExamMarkRef = builder.objectRef<MarkView>("ExamMark");
ExamMarkRef.implement({
  description:
    "One student's mark for ONE component. `rawMark` is on the ENTRY scale (FINAL = the " +
    "script's own full marks); `componentValue` is the derived, nearest-0.5 value that " +
    "reaches the report card. ABSENT contributes 0 but prints \"Ab\".",
  fields: (t) => ({
    id: t.string({ resolve: (v) => v.doc._id.toString() }),
    paperId: t.string({ resolve: (v) => v.doc.paperId.toString() }),
    studentId: t.string({ resolve: (v) => v.doc.studentId.toString() }),
    component: t.string({ resolve: (v) => v.doc.component }),
    status: t.string({ resolve: (v) => v.doc.status }),
    rawMark: t.float({ nullable: true, resolve: (v) => v.doc.rawMark ?? null }),
    parts: t.field({
      type: [MarkPartRef],
      description: "Per-question marks (MK-1); empty when the mark was typed as one total.",
      resolve: (v) => (v.doc.parts ?? []).map((p) => ({ key: p.key, mark: p.mark })),
    }),
    entryScale: t.float({ nullable: true, resolve: (v) => v.entryScale }),
    componentValue: t.float({ resolve: (v) => v.componentValue }),
    source: t.string({ resolve: (v) => v.doc.source }),
    overrideReason: t.string({ nullable: true, resolve: (v) => v.doc.overrideReason ?? null }),
    recheckRawMark: t.float({ nullable: true, resolve: (v) => v.doc.recheckRawMark ?? null }),
    resolvedRawMark: t.float({ nullable: true, resolve: (v) => v.doc.resolvedRawMark ?? null }),
  }),
});

const CtProposalRef = builder.objectRef<{
  studentId: string; value: number | null; testsCounted: number; mode: string; bestN: number;
}>("ExamCtProposal");
CtProposalRef.implement({
  description:
    "A proposed CT mark pulled from the class-test tracker. `value` is NULL when the " +
    "student has no class-test history — blank, never 0 (D-#378).",
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    value: t.float({ nullable: true, resolve: (p) => p.value }),
    testsCounted: t.exposeInt("testsCounted"),
    mode: t.exposeString("mode"),
    bestN: t.exposeInt("bestN"),
  }),
});

const RosterStudentRef = builder.objectRef<{
  id: string; schoolId: string; name: string; rollNumber: string | null;
}>("ExamRosterStudent");
RosterStudentRef.implement({
  description:
    "The roster a paper is marked against, in printed (schoolId) order — the same order " +
    "as the paper mark sheet, so transcription is line-for-line.",
  fields: (t) => ({
    id: t.exposeString("id"),
    schoolId: t.exposeString("schoolId"),
    name: t.exposeString("name"),
    rollNumber: t.string({ nullable: true, resolve: (s) => s.rollNumber }),
  }),
});

builder.queryField("examPaperRoster", (t) =>
  t.field({
    type: [RosterStudentRef],
    description:
      "Active students for a paper's class (narrowed to its section when it has one). When the paper is corrected " +
      "after publishing or after the year change: the students who sat the exam, whatever class they are in now. " +
      "Exposed as its own read so no screen has to re-derive how a paper maps to a roster.",
    authScopes: { hasPermission: "exam_results:view" },
    args: { paperId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertExamReader(ctx);
      const paper = await ExamPaper.findById(args.paperId);
      if (!paper) throw new ForbiddenError("বিষয়পত্র পাওয়া যায়নি");
      const rows = await paperStudents(paper, "all", { bySection: true });
      return rows
        .map((s) => ({
          id: s._id.toString(),
          schoolId: s.schoolId,
          name: s.name,
          rollNumber: s.rollNumber ?? null,
        }))
        .sort((a, b) => Number(a.schoolId) - Number(b.schoolId) || a.schoolId.localeCompare(b.schoolId));
    },
  }),
);

builder.queryField("examPaperQuestions", (t) =>
  t.field({
    type: PaperQuestionListRef,
    description:
      "MK-1: the paper's questions (live written items of its FINAL question paper) with their " +
      "maximum marks. Empty + reason when none — fall back to one total box.",
    authScopes: { hasPermission: "exam_results:view" },
    args: { paperId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertExamReader(ctx);
      const paper = await ExamPaper.findById(args.paperId);
      if (!paper) throw new ForbiddenError("বিষয়পত্র পাওয়া যায়নি");
      // MK-6: an ARABIC paper has no paper-level list (reason PER_STUDENT) — ask examQuestionsByStudent.
      return (await questionListsFor(paper)).paper;
    },
  }),
);

builder.queryField("examQuestionsByStudent", (t) =>
  t.field({
    type: [StudentQuestionListRef],
    description:
      "MK-6: the question list of each given student. An ARABIC paper's list is the scheme of the student's Arabic " +
      "group (Nursery/KG: of their class); any other paper gives every student the paper-level list. Empty list + " +
      "reason = one total box.",
    authScopes: { hasPermission: "exam_results:view" },
    args: { paperId: t.arg.string({ required: true }), studentIds: t.arg.stringList({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertExamReader(ctx);
      const paper = await ExamPaper.findById(args.paperId);
      if (!paper) throw new ForbiddenError("বিষয়পত্র পাওয়া যায়নি");
      const ids = [...new Set(args.studentIds)];
      if (ids.some((id) => !Types.ObjectId.isValid(id))) throw new ForbiddenError("শিক্ষার্থীর পরিচয় সঠিক নয়");
      const lists = await questionListsFor(paper, ids);
      return ids.map((studentId) => ({ studentId, list: lists.forStudent(studentId) }));
    },
  }),
);

builder.queryField("examMarks", (t) =>
  t.field({
    type: [ExamMarkRef],
    description: "Every stored mark on a paper, with the derived component value.",
    authScopes: { hasPermission: "exam_results:view" },
    args: { paperId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertExamReader(ctx);
      const paper = await ExamPaper.findById(args.paperId);
      if (!paper) throw new ForbiddenError("বিষয়পত্র পাওয়া যায়নি");
      const rows = await marksForPaper(args.paperId);
      return rows.map((doc) => ({
        doc,
        componentValue: componentValueOf(doc, paper),
        entryScale: entryScaleFor(paper, doc.component),
      }));
    },
  }),
);

builder.queryField("examCtProposals", (t) =>
  t.field({
    type: [CtProposalRef],
    description:
      "What a CT pull WOULD write, without writing it — shown beside the manual field so " +
      "the checker can see which rule produced the number (D-#378).",
    authScopes: { hasPermission: "exam_results:view" },
    args: { paperId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertExamReader(ctx);
      try {
        return await proposeCtMarks(args.paperId);
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("enterExamMarks", (t) =>
  t.field({
    type: [ExamMarkRef],
    description:
      "Enter/replace the checker's marks for a paper, one entry per student × component. " +
      "Requires an ExamAssignment CHECKER row for this paper (or exam_results:edit_all). ADAB " +
      "additionally requires the caller to be the routine's subject teacher. Audited.",
    authScopes: { hasAnyPermission: ["exam_results:enter_marks", "exam_results:edit_all"] },
    args: {
      paperId: t.arg.string({ required: true }),
      studentIds: t.arg.stringList({ required: true }),
      components: t.arg.stringList({ required: true }),
      statuses: t.arg.stringList({ required: true }),
      rawMarks: t.arg.floatList({ required: false }),
      partsJson: t.arg.stringList({
        required: false,
        description:
          "MK-1: one entry per student; a JSON array `[{\"key\":\"s5-r1\",\"mark\":3}]` or \"\" for a plain total. " +
          "With parts the server sets rawMark to their sum.",
      }),
      overrideReason: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      await assertMarker(ctx, args.paperId);

      const n = args.studentIds.length;
      if (args.components.length !== n || args.statuses.length !== n) {
        throw new ForbiddenError("শিক্ষার্থী, অংশ ও উপস্থিতির সংখ্যা মিলছে না");
      }
      if (args.rawMarks && args.rawMarks.length !== n) {
        throw new ForbiddenError("নম্বরের সংখ্যা মিলছে না");
      }
      if (args.partsJson && args.partsJson.length !== n) {
        throw new ForbiddenError("প্রশ্নভিত্তিক নম্বরের সংখ্যা মিলছে না");
      }
      const partsByEntry: Array<MarkPartInput[] | null> = (args.partsJson ?? []).map((raw) => {
        if (!raw) return null;
        try {
          const arr = JSON.parse(raw) as unknown;
          if (!Array.isArray(arr)) throw new Error("not array");
          return arr.map((p) => {
            const o = p as { key?: unknown; mark?: unknown };
            if (typeof o.key !== "string" || typeof o.mark !== "number") throw new Error("bad part");
            return { key: o.key, mark: o.mark };
          });
        } catch {
          throw new ForbiddenError("প্রশ্নভিত্তিক নম্বরের ফরম্যাট সঠিক নয়");
        }
      });
      for (const c of args.components) {
        if (!EXAM_COMPONENTS.includes(c as never)) throw new ForbiddenError(`অজানা অংশ: ${c}`);
      }
      for (const s of args.statuses) {
        if (!MARK_ENTRY_STATUSES.includes(s as never)) throw new ForbiddenError(`অজানা উপস্থিতি: ${s}`);
      }

      const paper = await ExamPaper.findById(args.paperId);
      if (!paper) throw new ForbiddenError("বিষয়পত্র পাওয়া যায়নি");


      const entries: MarkEntryInput[] = args.studentIds.map((studentId, i) => ({
        studentId,
        component: args.components[i] as never,
        status: args.statuses[i] as never,
        rawMark: args.rawMarks?.[i] ?? null,
        parts: partsByEntry[i] ?? null,
        overrideReason: args.overrideReason ?? null,
      }));

      // MK-2: once a paper has script batches, a checker marks FINAL only for the students in their
      // own accepted batch. Managers skip it; a paper with no batches keeps the old rule.
      if (!isManager(ctx)) {
        // MK-3: a total-only FINAL entry equal to what is stored is a no-op (the old grid re-sends every
        // box) — it neither rewrites the row nor needs the batch gate.
        const stored = new Map(
          (await marksForPaper(args.paperId)).filter((m) => m.component === "FINAL").map((m) => [m.studentId.toString(), m]),
        );
        const finalIds = entries
          .filter((e) => e.component === "FINAL" && !isNoopFinalEntry(stored.get(e.studentId), e))
          .map((e) => e.studentId);
        if (finalIds.length) {
          try { await assertCheckerMayEnter(args.paperId, ctx.auth!.userId, finalIds); } catch (err) { rethrow(err); }
        }
      }

      // The ADAB gate, once per distinct component in the batch.
      for (const component of new Set(args.components)) {
        try {
          await assertCanEnterComponent(paper, component as never, ctx.auth!.userId, isManager(ctx));
        } catch (err) { rethrow(err); }
      }

      try {
        const rows = await enterMarks(args.paperId, entries, ctx.auth!.userId);
        return rows.map((doc) => ({
          doc,
          componentValue: componentValueOf(doc, paper),
          entryScale: entryScaleFor(paper, doc.component),
        }));
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("applyExamCtPull", (t) =>
  t.int({
    description:
      "Write the CT proposals as marks. Students with no class-test history are SKIPPED, " +
      "never zeroed; an existing MANUAL value is never clobbered. Returns rows written.",
    authScopes: { hasAnyPermission: ["exam_results:enter_marks", "exam_results:edit_all"] },
    args: { paperId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      await assertMarker(ctx, args.paperId);
      try {
        return await applyCtPull(args.paperId, ctx.auth!.userId);
      } catch (err) { rethrow(err); }
    },
  }),
);

const VivaPullRef = builder.objectRef<VivaPullResult>("ExamVivaPullResult");
VivaPullRef.implement({
  description: "What an oral pull did: rows written / absent, and the children left blank or incomplete (not written).",
  fields: (t) => ({
    written: t.exposeInt("written"),
    absent: t.exposeInt("absent"),
    blank: t.exposeInt("blank"),
    incomplete: t.exposeInt("incomplete"),
  }),
});

builder.mutationField("applyExamVivaPull", (t) =>
  t.field({
    type: VivaPullRef,
    description:
      "Carry a LOCKED viva (oral) paper's marks into this exam paper's ORAL component, for every child. " +
      "Overwrites earlier pulled values (idempotent); a child with no — or only partial — oral marks stays blank (not written).",
    authScopes: { hasAnyPermission: ["exam_results:enter_marks", "exam_results:edit_all"] },
    args: { paperId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      await assertMarker(ctx, args.paperId);
      try {
        return await applyVivaPull(args.paperId, ctx.auth!.userId);
      } catch (err) { rethrow(err); }
    },
  }),
);
