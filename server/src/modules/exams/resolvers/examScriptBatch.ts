/**
 * Script-batch resolvers — MK-2 (.claude/plans/exam-script-checking.md).
 *
 * Permissions:
 *   · create / cancel / list a paper's batches → `exam_results:assign` (Office, Principal);
 *   · accept / "my scripts"                    → `exam_custody:acknowledge` (the teacher), and the
 *     service insists the caller IS the batch's teacher. `myExamScriptBatches` forces the caller's id.
 */
import { builder } from "../../../schema";
import { ForbiddenError } from "../../../middleware/authz";
import { callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import {
  createScriptBatch,
  acceptScriptBatch,
  cancelScriptBatch,
  scriptBatchesForPaper,
  myScriptBatches,
  issueCustodyOf,
  submitScriptBatch,
  forceSubmitScriptBatch,
  returnScriptBatch,
  receiveScriptBatch,
  markIsSaved,
} from "../services/ExamScriptBatchService";
import { checkSavedStudentIds } from "../services/ExamCheckService";
import { ExamError } from "../services/ExamService";
import type { IExamScriptBatch } from "../models/ExamScriptBatch";
import { ExamPaper } from "../models/ExamPaper";
import { ExamMark } from "../models/ExamMark";
import { questionListsFor, type QuestionKeys } from "../services/ExamPaperQuestionService";
import { Student } from "../../foundation/models/Student";
import { User } from "../../foundation/models/User";
import { Class } from "../../foundation/models/Class";
import { personName } from "../../../lib/personName";
import {
  examSubjectRoster,
  scriptBatchGroupsForExam,
  createScriptBatchGroup,
  acceptScriptBatchGroup,
  submitScriptBatchGroup,
  returnScriptBatchGroup,
  receiveScriptBatchGroup,
  type SubjectRosterRow,
} from "../services/ExamScriptGroupService";

function assertManager(ctx: AppContext): void {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  if (!callerHasPermission(ctx.auth, "exam_results:assign")) {
    throw new ForbiddenError("খাতা বণ্টন অফিস বা প্রধান শিক্ষকের কাজ");
  }
}

function assertTeacher(ctx: AppContext): void {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  if (!callerHasPermission(ctx.auth, "exam_custody:acknowledge")) {
    throw new ForbiddenError("খাতা গ্রহণ করার অনুমতি নেই");
  }
}

function rethrow(err: unknown): never {
  if (err instanceof ExamError) throw new ForbiddenError(err.message);
  throw err;
}

interface BatchStudent { id: string; schoolId: string; name: string; saved: boolean }
interface BatchView {
  doc: IExamScriptBatch;
  teacherName: string | null;
  students: BatchStudent[];
  classId: string | null;
  className: string | null;
  classLevel: number | null;
  subject: string | null;
  custodyStatus: string | null;
  custodyCounted: number | null;
  custodyNote: string | null;
  /** First-check students whose marks are saved (MK-3), or round-2/3 students whose check is saved (MK-4). */
  savedCount: number;
  returnCustodyStatus: string | null;
  scriptsBackDeclared: number | null;
  scriptsBackCounted: number | null;
}

const BatchStudentRef = builder.objectRef<BatchStudent>("ExamScriptBatchStudent");
BatchStudentRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    schoolId: t.exposeString("schoolId"),
    name: t.exposeString("name"),
    saved: t.exposeBoolean("saved", {
      description: "MK-3/MK-4: this student's first-check mark (round 1) or check (round 2/3) is saved for the batch.",
    }),
  }),
});

const BatchRef = builder.objectRef<BatchView>("ExamScriptBatch");
BatchRef.implement({
  description:
    "MK-2: a bundle of one paper's scripts given to one teacher to check. `round` 1 = first check, 2/3 = " +
    "later checks by a different teacher. `custodyStatus` is the issue handover's state (PENDING_ACK, " +
    "ACKNOWLEDGED, DISPUTED when the teacher's count differed).",
  fields: (t) => ({
    id: t.string({ resolve: (v) => v.doc._id.toString() }),
    examId: t.string({ resolve: (v) => v.doc.examId.toString() }),
    paperId: t.string({ resolve: (v) => v.doc.paperId.toString() }),
    classId: t.string({ nullable: true, resolve: (v) => v.classId }),
    className: t.string({ nullable: true, resolve: (v) => v.className }),
    classLevel: t.int({ nullable: true, resolve: (v) => v.classLevel }),
    subject: t.string({ nullable: true, resolve: (v) => v.subject }),
    round: t.int({ resolve: (v) => v.doc.round }),
    teacherUserId: t.string({ resolve: (v) => v.doc.teacherUserId.toString() }),
    teacherName: t.string({ nullable: true, resolve: (v) => v.teacherName }),
    status: t.string({ resolve: (v) => v.doc.status }),
    count: t.int({ resolve: (v) => v.doc.studentIds.length }),
    students: t.field({ type: [BatchStudentRef], resolve: (v) => v.students }),
    issuedAt: t.string({ resolve: (v) => v.doc.issuedAt.toISOString() }),
    acceptedAt: t.string({ nullable: true, resolve: (v) => v.doc.acceptedAt?.toISOString() ?? null }),
    acceptedCount: t.int({ nullable: true, resolve: (v) => v.doc.acceptedCount ?? null }),
    submittedAt: t.string({ nullable: true, resolve: (v) => v.doc.submittedAt?.toISOString() ?? null }),
    returnedAt: t.string({ nullable: true, resolve: (v) => v.doc.returnedAt?.toISOString() ?? null }),
    cancelReason: t.string({ nullable: true, resolve: (v) => v.doc.cancelReason ?? null }),
    custodyStatus: t.string({ nullable: true, resolve: (v) => v.custodyStatus }),
    custodyCounted: t.int({ nullable: true, resolve: (v) => v.custodyCounted }),
    custodyNote: t.string({ nullable: true, resolve: (v) => v.custodyNote }),
    savedCount: t.int({
      description: "MK-3: how many of the batch's students have a saved first-check mark (or are marked absent), or — in round 2/3 — a saved check.",
      resolve: (v) => v.savedCount,
    }),
    returnCustodyStatus: t.string({ nullable: true, resolve: (v) => v.returnCustodyStatus }),
    scriptsBackDeclared: t.int({ nullable: true, resolve: (v) => v.scriptsBackDeclared }),
    scriptsBackCounted: t.int({ nullable: true, resolve: (v) => v.scriptsBackCounted }),
    groupId: t.string({
      nullable: true,
      description: "Set when this batch is one class of a multi-class handover (e.g. all Book 1 Arabic scripts).",
      resolve: (v) => v.doc.groupId?.toString() ?? null,
    }),
  }),
});

/** Names, paper facts and custody state in one pass per list. */
async function decorate(rows: IExamScriptBatch[]): Promise<BatchView[]> {
  if (!rows.length) return [];
  const teacherIds = [...new Set(rows.map((r) => r.teacherUserId.toString()))];
  const studentIds = [...new Set(rows.flatMap((r) => r.studentIds.map((s) => s.toString())))];
  const paperIds = [...new Set(rows.map((r) => r.paperId.toString()))];
  const [teachers, students, papers, custody, marks] = await Promise.all([
    User.find({ _id: { $in: teacherIds } }),
    Student.find({ _id: { $in: studentIds } }),
    ExamPaper.find({ _id: { $in: paperIds } }),
    issueCustodyOf(rows),
    ExamMark.find({ paperId: { $in: paperIds }, studentId: { $in: studentIds }, component: "FINAL" }),
  ]);
  const tName = new Map(teachers.map((u) => [u._id.toString(), personName(u as { name?: string; nameBn?: string })]));
  const sById = new Map(
    students.map((s) => [
      s._id.toString(),
      { id: s._id.toString(), schoolId: s.schoolId as string, name: personName(s as { name?: string; nameBn?: string }), saved: false },
    ]),
  );
  const pById = new Map(papers.map((p) => [p._id.toString(), p]));
  // Each paper's question keys — the SAME "saved" rule the submit uses (every question exactly once).
  // MK-6: an ARABIC paper has a list per student, so the lookup is built from the batches' students.
  const keysByPaper = new Map<string, QuestionKeys>();
  for (const p of papers) {
    const ids = [...new Set(rows.filter((r) => r.paperId.toString() === p._id.toString()).flatMap((r) => r.studentIds.map((s) => s.toString())))];
    keysByPaper.set(p._id.toString(), (await questionListsFor(p, ids)).keys());
  }
  // Rounds 2/3: who has a saved check (the same rule the submit uses).
  const checkSaved = new Map<string, string[]>();
  for (const r of rows) {
    if (r.round > 1 && r.status !== "ISSUED") checkSaved.set(r._id.toString(), [...(await checkSavedStudentIds(r))]);
  }
  const classes = await Class.find({ _id: { $in: [...new Set(papers.map((p) => p.classId.toString()))] } });
  const cById = new Map(classes.map((c) => [c._id.toString(), c]));
  return rows.map((doc) => {
    const ev = doc.issueCustodyEventId ? custody.get(doc.issueCustodyEventId.toString()) : undefined;
    const paper = pById.get(doc.paperId.toString());
    const ret = doc.returnCustodyEventId ? custody.get(doc.returnCustodyEventId.toString()) : undefined;
    const inBatch = new Set(doc.studentIds.map((s) => s.toString()));
    const keys = keysByPaper.get(doc.paperId.toString()) ?? null;
    const savedIds = new Set(
      doc.status === "ISSUED"
        ? []
        : doc.round > 1
          ? checkSaved.get(doc._id.toString()) ?? []
          : marks
            .filter(
              (m) =>
                m.paperId.toString() === doc.paperId.toString() &&
                inBatch.has(m.studentId.toString()) &&
                markIsSaved(m, doc.issuedAt, keys),
            )
            .map((m) => m.studentId.toString()),
    );
    const savedCount = savedIds.size;
    return {
      doc,
      teacherName: tName.get(doc.teacherUserId.toString()) ?? null,
      students: doc.studentIds
        .map((s) => sById.get(s.toString()))
        .filter((s): s is BatchStudent => !!s)
        .map((s) => ({ ...s, saved: savedIds.has(s.id) }))
        .sort((a, b) => Number(a.schoolId) - Number(b.schoolId) || a.schoolId.localeCompare(b.schoolId)),
      classId: paper?.classId.toString() ?? null,
      className: paper ? cById.get(paper.classId.toString())?.nameBn ?? null : null,
      classLevel: paper ? cById.get(paper.classId.toString())?.level ?? null : null,
      subject: paper?.subject ?? null,
      custodyStatus: ev?.status ?? null,
      custodyCounted: ev?.countedCount ?? null,
      custodyNote: ev?.discrepancyNote ?? null,
      savedCount,
      returnCustodyStatus: ret?.status ?? null,
      scriptsBackDeclared: ret?.declaredCount ?? null,
      scriptsBackCounted: ret?.countedCount ?? null,
    };
  });
}

builder.queryField("examScriptBatches", (t) =>
  t.field({
    type: [BatchRef],
    description: "Every script batch of one paper, newest first (Office / Principal).",
    authScopes: { hasPermission: "exam_results:assign" },
    args: { paperId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertManager(ctx);
      return decorate(await scriptBatchesForPaper(args.paperId));
    },
  }),
);

builder.queryField("myExamScriptBatches", (t) =>
  t.field({
    type: [BatchRef],
    description:
      "The caller's OWN open script batches (given, accepted or submitted). The user id is forced " +
      "server-side to the caller — it is not an argument.",
    authScopes: { hasPermission: "exam_custody:acknowledge" },
    resolve: async (_root, _args, ctx) => {
      assertTeacher(ctx);
      return decorate(await myScriptBatches(ctx.auth!.userId));
    },
  }),
);

builder.mutationField("createExamScriptBatch", (t) =>
  t.field({
    type: BatchRef,
    description:
      "Give a teacher a batch of one paper's scripts (round 1 = first check; 2/3 = later checks by a different " +
      "teacher). Puts the teacher on the paper (CHECKER / RECHECKER) and records the custody handover with the " +
      "count, which notifies them. Office/Principal (exam_results:assign). Audited.",
    authScopes: { hasPermission: "exam_results:assign" },
    args: {
      paperId: t.arg.string({ required: true }),
      round: t.arg.int({ required: true }),
      teacherUserId: t.arg.string({ required: true }),
      studentIds: t.arg.stringList({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      assertManager(ctx);
      try {
        const batch = await createScriptBatch(
          { paperId: args.paperId, round: args.round, teacherUserId: args.teacherUserId, studentIds: args.studentIds },
          ctx.auth!.userId,
        );
        return (await decorate([batch]))[0];
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("acceptExamScriptBatch", (t) =>
  t.field({
    type: BatchRef,
    description:
      "The batch's own teacher accepts it with THEIR count of the scripts. A different count is kept beside " +
      "the issued one (custody DISPUTED, a note is required) and Office is told. Audited.",
    authScopes: { hasPermission: "exam_custody:acknowledge" },
    args: {
      batchId: t.arg.string({ required: true }),
      countedCount: t.arg.int({ required: true }),
      note: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      assertTeacher(ctx);
      try {
        const batch = await acceptScriptBatch(args.batchId, args.countedCount, args.note ?? null, ctx.auth!.userId);
        return (await decorate([batch]))[0];
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("cancelExamScriptBatch", (t) =>
  t.field({
    type: BatchRef,
    description:
      "Take a batch back, with a reason — refused once marks are saved for it. A still-unanswered handover is " +
      "voided; an answered one stays on the custody record. Office/Principal (exam_results:assign). Audited.",
    authScopes: { hasPermission: "exam_results:assign" },
    args: { batchId: t.arg.string({ required: true }), reason: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertManager(ctx);
      try {
        const batch = await cancelScriptBatch(args.batchId, args.reason, ctx.auth!.userId);
        return (await decorate([batch]))[0];
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("submitExamScriptBatch", (t) =>
  t.field({
    type: BatchRef,
    description:
      "MK-3/MK-4: the batch's own teacher submits their marks (round 1) or checks (round 2/3) once every student is saved. " +
      "Locks the marks and tells whoever issued the batch. Audited.",
    authScopes: { hasPermission: "exam_custody:acknowledge" },
    args: { batchId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertTeacher(ctx);
      try {
        const batch = await submitScriptBatch(args.batchId, ctx.auth!.userId);
        return (await decorate([batch]))[0];
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("forceSubmitExamScriptBatch", (t) =>
  t.field({
    type: BatchRef,
    description:
      "MK-4: Office/Principal hand in an ACCEPTED batch (any round) for a teacher who cannot — a reason is required. " +
      "A student with no saved mark/check blocks it unless `leaveUnsaved`: they are then taken out of the batch " +
      "(free to be given to someone else) and named in the audit row. Audited.",
    authScopes: { hasPermission: "exam_results:assign" },
    args: {
      batchId: t.arg.string({ required: true }),
      reason: t.arg.string({ required: true }),
      leaveUnsaved: t.arg.boolean({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      assertManager(ctx);
      try {
        const batch = await forceSubmitScriptBatch(args.batchId, args.reason, args.leaveUnsaved ?? false, ctx.auth!.userId);
        return (await decorate([batch]))[0];
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("returnExamScriptBatch", (t) =>
  t.field({
    type: BatchRef,
    description:
      "MK-3: after submitting, the teacher records handing the scripts back to Office with their count " +
      "(custody CHECK_RETURN / RECHECK_RETURN to the issuer, who is told). Audited.",
    authScopes: { hasPermission: "exam_custody:acknowledge" },
    args: { batchId: t.arg.string({ required: true }), count: t.arg.int({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertTeacher(ctx);
      try {
        const batch = await returnScriptBatch(args.batchId, args.count, ctx.auth!.userId);
        return (await decorate([batch]))[0];
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("receiveExamScriptBatch", (t) =>
  t.field({
    type: BatchRef,
    description:
      "MK-3: Office/Principal count the returned scripts in with THEIR count (a different count is kept " +
      "beside the teacher's, custody DISPUTED, a note is required). The batch becomes RETURNED. Audited.",
    authScopes: { hasPermission: "exam_results:assign" },
    args: {
      batchId: t.arg.string({ required: true }),
      countedCount: t.arg.int({ required: true }),
      note: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      assertManager(ctx);
      try {
        const batch = await receiveScriptBatch(args.batchId, args.countedCount, args.note ?? null, ctx.auth!.userId);
        return (await decorate([batch]))[0];
      } catch (err) { rethrow(err); }
    },
  }),
);

// ---------------------------------------------------------------------------
// Multi-class handover (owner 2 Dec 2026): e.g. all Book 1 Arabic scripts of Classes 1–3 to one
// teacher in ONE handover. Stored as one batch per class sharing a groupId (ExamScriptGroupService).
// ---------------------------------------------------------------------------

const SubjectRosterRef = builder.objectRef<SubjectRosterRow>("ExamSubjectRosterStudent");
SubjectRosterRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    schoolId: t.exposeString("schoolId"),
    name: t.exposeString("name"),
    paperId: t.exposeString("paperId"),
    classId: t.exposeString("classId"),
    className: t.exposeString("className"),
    classLevel: t.exposeInt("classLevel"),
    bookCode: t.string({ nullable: true, resolve: (r) => r.bookCode }),
    bookLabel: t.string({ nullable: true, resolve: (r) => r.bookLabel }),
    takenRounds: t.intList({ resolve: (r) => r.takenRounds }),
    doneRounds: t.intList({ resolve: (r) => r.doneRounds }),
    checkerIds: t.stringList({ resolve: (r) => r.checkerIds }),
  }),
});

builder.queryField("examSubjectRoster", (t) =>
  t.field({
    type: [SubjectRosterRef],
    description: "Every student sitting one subject in this exam, across classes, with their Arabic book and batch rounds (Office / Principal).",
    authScopes: { hasPermission: "exam_results:assign" },
    args: { examId: t.arg.string({ required: true }), subject: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertManager(ctx);
      return examSubjectRoster(args.examId, args.subject);
    },
  }),
);

builder.queryField("examScriptBatchGroups", (t) =>
  t.field({
    type: [BatchRef],
    description: "The class batches of every multi-class handover in this exam (Office / Principal); group them by groupId.",
    authScopes: { hasPermission: "exam_results:assign" },
    args: { examId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertManager(ctx);
      return decorate(await scriptBatchGroupsForExam(args.examId));
    },
  }),
);

builder.mutationField("createExamScriptBatchGroup", (t) =>
  t.field({
    type: [BatchRef],
    description: "Give a teacher ONE handover of scripts from several classes (one batch per class, shared groupId, one notice). All-or-nothing. Audited per class.",
    authScopes: { hasPermission: "exam_results:assign" },
    args: {
      examId: t.arg.string({ required: true }),
      subject: t.arg.string({ required: true }),
      round: t.arg.int({ required: true }),
      teacherUserId: t.arg.string({ required: true }),
      studentIds: t.arg.stringList({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      assertManager(ctx);
      try {
        return decorate(await createScriptBatchGroup(
          { examId: args.examId, subject: args.subject, round: args.round, teacherUserId: args.teacherUserId, studentIds: args.studentIds },
          ctx.auth!.userId,
        ));
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("acceptExamScriptBatchGroup", (t) =>
  t.field({
    type: [BatchRef],
    description: "The teacher accepts a multi-class handover with ONE count (must equal the total; else accept class by class).",
    authScopes: { hasPermission: "exam_custody:acknowledge" },
    args: { groupId: t.arg.string({ required: true }), countedCount: t.arg.int({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertTeacher(ctx);
      try { return decorate(await acceptScriptBatchGroup(args.groupId, args.countedCount, ctx.auth!.userId)); } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("submitExamScriptBatchGroup", (t) =>
  t.field({
    type: [BatchRef],
    description: "The teacher submits every class of a multi-class handover at once (every student saved first).",
    authScopes: { hasPermission: "exam_custody:acknowledge" },
    args: { groupId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertTeacher(ctx);
      try { return decorate(await submitScriptBatchGroup(args.groupId, ctx.auth!.userId)); } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("returnExamScriptBatchGroup", (t) =>
  t.field({
    type: [BatchRef],
    description: "The teacher gives every class of a multi-class handover back with ONE count.",
    authScopes: { hasPermission: "exam_custody:acknowledge" },
    args: { groupId: t.arg.string({ required: true }), count: t.arg.int({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertTeacher(ctx);
      try { return decorate(await returnScriptBatchGroup(args.groupId, args.count, ctx.auth!.userId)); } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("receiveExamScriptBatchGroup", (t) =>
  t.field({
    type: [BatchRef],
    description: "Office counts a multi-class handover back in with ONE count (must equal what the teacher returned; else class by class).",
    authScopes: { hasPermission: "exam_results:assign" },
    args: { groupId: t.arg.string({ required: true }), countedCount: t.arg.int({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertManager(ctx);
      try { return decorate(await receiveScriptBatchGroup(args.groupId, args.countedCount, ctx.auth!.userId)); } catch (err) { rethrow(err); }
    },
  }),
);
