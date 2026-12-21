/**
 * Script-check resolvers — MK-4 (.claude/plans/exam-script-checking.md): the 2nd / 3rd check
 * (tick or cross per question) and Office's decisions on the differences.
 *
 * Permissions:
 *   · check sheet + save a check → `exam_custody:acknowledge` (the batch's own teacher; the service
 *     insists the caller IS the batch's teacher) — a manager (`exam_results:assign`) may read a sheet;
 *   · differences + decide        → `exam_results:assign` (Office, Principal).
 * Nothing here changes a mark except `decideExamCheckDifference`, and that is a named person's decision.
 */
import { Types } from "mongoose";
import { builder } from "../../../schema";
import { ForbiddenError } from "../../../middleware/authz";
import { callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { ExamError } from "../services/ExamService";
import { ExamPaper } from "../models/ExamPaper";
import { ExamScriptBatch, SCRIPT_BATCH_OPEN } from "../models/ExamScriptBatch";
import { Student } from "../../foundation/models/Student";
import { personName } from "../../../lib/personName";
import { User } from "../../foundation/models/User";
import { Class } from "../../foundation/models/Class";
import type { IExamPaper } from "../models/ExamPaper";
import type { Difference } from "../examChecks";
import { questionListsFor } from "../services/ExamPaperQuestionService";
import {
  saveScriptCheck,
  checkSheet,
  differencesForPaper,
  differencesForExam,
  decideDifference,
  type CheckSheet,
} from "../services/ExamCheckService";
import { checkTargets, ABSENT_KEY, type CheckItemInput } from "../examChecks";

function rethrow(err: unknown): never {
  if (err instanceof ExamError) throw new ForbiddenError(err.message);
  throw err;
}

function assertManager(ctx: AppContext): void {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  if (!callerHasPermission(ctx.auth, "exam_results:assign")) {
    throw new ForbiddenError("পার্থক্যের সিদ্ধান্ত অফিস বা প্রধান শিক্ষকের কাজ");
  }
}

function assertTeacher(ctx: AppContext): void {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  if (!callerHasPermission(ctx.auth, "exam_custody:acknowledge")) {
    throw new ForbiddenError("খাতা চেক করার অনুমতি নেই");
  }
}

// --- the check sheet ---------------------------------------------------------

interface CheckItemView { key: string; ok: boolean; mark: number | null }
interface CheckView { round: number; absentOk: boolean | null; items: CheckItemView[] }
interface SheetStudentView {
  studentId: string;
  schoolId: string;
  name: string;
  status: string | null;
  rawMark: number | null;
  figures: Array<{ key: string; mark: number }>;
  targets: Array<{ key: string; label: string; maxMarks: number }> | null;
  bookLabel: string | null;
  listReason: string | null;
  listTotal: number | null;
  earlier: CheckView[];
  mine: CheckView | null;
}
interface SheetView {
  batchId: string;
  round: number;
  paperId: string;
  totalBox: boolean;
  reason: string | null;
  fullMarks: number;
  targets: Array<{ key: string; label: string; maxMarks: number }>;
  students: SheetStudentView[];
}

const CheckItemRef = builder.objectRef<CheckItemView>("ExamCheckItem");
CheckItemRef.implement({
  description: "One question of a check: ok = ✓ (entry correct); not ok = ✗ with the checker's number in `mark`.",
  fields: (t) => ({
    key: t.exposeString("key"),
    ok: t.exposeBoolean("ok"),
    mark: t.float({ nullable: true, resolve: (v) => v.mark }),
  }),
});

const CheckRef = builder.objectRef<CheckView>("ExamCheck");
CheckRef.implement({
  description: "A saved 2nd / 3rd check of one student. `absentOk` is only set for a student the first check marked absent.",
  fields: (t) => ({
    round: t.exposeInt("round"),
    absentOk: t.boolean({ nullable: true, resolve: (v) => v.absentOk }),
    items: t.field({ type: [CheckItemRef], resolve: (v) => v.items }),
  }),
});

const FigureRef = builder.objectRef<{ key: string; mark: number }>("ExamCheckFigure");
FigureRef.implement({
  fields: (t) => ({ key: t.exposeString("key"), mark: t.exposeFloat("mark") }),
});

const TargetRef = builder.objectRef<{ key: string; label: string; maxMarks: number }>("ExamCheckTarget");
TargetRef.implement({
  description: "What a check ticks: a question, or the single total box (key `__total`).",
  fields: (t) => ({
    key: t.exposeString("key"),
    label: t.exposeString("label"),
    // Float: a KG Arabic question can be worth 0.5.
    maxMarks: t.exposeFloat("maxMarks"),
  }),
});

const SheetStudentRef = builder.objectRef<SheetStudentView>("ExamCheckStudent");
SheetStudentRef.implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    schoolId: t.exposeString("schoolId"),
    name: t.exposeString("name"),
    status: t.string({ nullable: true, resolve: (v) => v.status }),
    rawMark: t.float({ nullable: true, resolve: (v) => v.rawMark }),
    figures: t.field({ type: [FigureRef], resolve: (v) => v.figures }),
    targets: t.field({
      type: [TargetRef],
      nullable: true,
      description: "MK-6: this student's own questions (an ARABIC paper — their Arabic group's scheme). Null = use the sheet's targets.",
      resolve: (v) => v.targets,
    }),
    bookLabel: t.string({ nullable: true, description: "MK-6: the Arabic book / level of this student's list.", resolve: (v) => v.bookLabel }),
    listReason: t.string({ nullable: true, description: "MK-6: why this student has one total box (per-student lists only).", resolve: (v) => v.listReason }),
    listTotal: t.float({ nullable: true, description: "MK-6: the scheme’s own total (to explain a SUM_MISMATCH).", resolve: (v) => v.listTotal }),
    earlier: t.field({ type: [CheckRef], resolve: (v) => v.earlier }),
    mine: t.field({ type: CheckRef, nullable: true, resolve: (v) => v.mine }),
  }),
});

const SheetRef = builder.objectRef<SheetView>("ExamCheckSheet");
SheetRef.implement({
  description:
    "MK-4: what a 2nd / 3rd-check teacher works from — per student the figures that stand, the earlier " +
    "check(s) and their own saved check. A cross never changes a mark; it makes a difference for Office.",
  fields: (t) => ({
    batchId: t.exposeString("batchId"),
    round: t.exposeInt("round"),
    paperId: t.exposeString("paperId"),
    totalBox: t.exposeBoolean("totalBox", { description: "No question list — one ✓/✗ for the total." }),
    reason: t.string({ nullable: true, resolve: (v) => v.reason }),
    fullMarks: t.exposeInt("fullMarks"),
    targets: t.field({ type: [TargetRef], resolve: (v) => v.targets }),
    students: t.field({ type: [SheetStudentRef], resolve: (v) => v.students }),
  }),
});

async function sheetView(sheet: CheckSheet): Promise<SheetView> {
  const students = await Student.find({ _id: { $in: sheet.students.map((s) => s.studentId) } });
  const byId = new Map(students.map((s) => [s._id.toString(), s]));
  return {
    batchId: sheet.batch._id.toString(),
    round: sheet.batch.round,
    paperId: sheet.paper._id.toString(),
    totalBox: sheet.totalBox,
    reason: sheet.reason,
    fullMarks: sheet.paper.paperFullMarks,
    targets: sheet.targets,
    students: sheet.students
      .map((s) => {
        const st = byId.get(s.studentId);
        return {
          ...s,
          schoolId: (st?.schoolId as string | undefined) ?? "",
          name: st ? personName(st as { name?: string; nameBn?: string }) : "",
        };
      })
      .sort((a, b) => Number(a.schoolId) - Number(b.schoolId) || a.schoolId.localeCompare(b.schoolId)),
  };
}

builder.queryField("examScriptCheckSheet", (t) =>
  t.field({
    type: SheetRef,
    description:
      "The check sheet of a round-2/3 script batch: the figures that stand, the earlier check(s), and the " +
      "caller's own saved check, per student. The batch's own teacher (once it is accepted) or Office/Principal.",
    authScopes: { hasAnyPermission: ["exam_custody:acknowledge", "exam_results:assign"] },
    args: { batchId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      const manager = callerHasPermission(ctx.auth, "exam_results:assign");
      if (!manager) assertTeacher(ctx);
      try {
        return await sheetView(await checkSheet(args.batchId, ctx.auth.userId, manager));
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("saveExamScriptCheck", (t) =>
  t.boolean({
    description:
      "Save (or edit, while the batch is accepted) the caller's 2nd / 3rd check of ONE student. `itemsJson` is " +
      "[{key, ok, mark?}] — every question exactly once; a cross needs the checker's mark (whole or half). For a " +
      "student the first check marked absent, `absentOk` says whether that is right (a cross then carries every " +
      "question's marks). NEVER changes the mark. Audited.",
    authScopes: { hasPermission: "exam_custody:acknowledge" },
    args: {
      batchId: t.arg.string({ required: true }),
      studentId: t.arg.string({ required: true }),
      absentOk: t.arg.boolean({ required: false }),
      itemsJson: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      assertTeacher(ctx);
      let items: CheckItemInput[];
      try {
        const raw = JSON.parse(args.itemsJson) as unknown;
        if (!Array.isArray(raw)) throw new Error("not an array");
        items = raw.map((r) => {
          const o = r as { key?: unknown; ok?: unknown; mark?: unknown };
          if (typeof o.key !== "string" || typeof o.ok !== "boolean") throw new Error("bad item");
          return { key: o.key, ok: o.ok, mark: typeof o.mark === "number" ? o.mark : null };
        });
      } catch {
        throw new ForbiddenError("চেকের তথ্য সঠিক নয়");
      }
      try {
        await saveScriptCheck(args.batchId, args.studentId, { absentOk: args.absentOk ?? null, items }, ctx.auth!.userId);
        return true;
      } catch (err) { rethrow(err); }
    },
  }),
);

// --- differences ---------------------------------------------------------------

interface DiffView {
  studentId: string;
  schoolId: string;
  name: string;
  key: string;
  label: string;
  maxMarks: number | null;
  firstMark: number | null;
  standingMark: number | null;
  agreeRounds: number[];
  dismissed: boolean;
  checks: Array<{ round: number; mark: number | null; byName: string | null }>;
  firstByName: string | null;
  decidedMark: number | null;
  decidedAt: string | null;
  decidedByName: string | null;
  keptAbsent: boolean;
  open: boolean;
}

const DiffCheckRef = builder.objectRef<{ round: number; mark: number | null; byName: string | null }>("ExamDifferenceCheck");
DiffCheckRef.implement({
  fields: (t) => ({
    round: t.exposeInt("round"),
    mark: t.float({ nullable: true, resolve: (v) => v.mark }),
    byName: t.string({ nullable: true, description: "Who made this check.", resolve: (v) => v.byName }),
  }),
});

const DiffRef = builder.objectRef<DiffView>("ExamCheckDifference");
DiffRef.implement({
  description:
    "MK-4: one ✗ of a later check, with every number. `open` until Office/Principal decide it. Key `__absent` = " +
    "the first check said absent and a checker says the student sat the exam.",
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    schoolId: t.exposeString("schoolId"),
    name: t.exposeString("name"),
    key: t.exposeString("key"),
    label: t.exposeString("label"),
    maxMarks: t.float({ nullable: true, resolve: (v) => v.maxMarks }),
    firstMark: t.float({ nullable: true, resolve: (v) => v.firstMark }),
    standingMark: t.float({ nullable: true, description: "The figure that stands now (latest decision, else the first check).", resolve: (v) => v.standingMark }),
    agreeRounds: t.field({ type: ["Int"], description: "Rounds whose check agreed (✓) on this question.", resolve: (v) => v.agreeRounds }),
    dismissed: t.exposeBoolean("dismissed"),
    checks: t.field({ type: [DiffCheckRef], resolve: (v) => v.checks }),
    firstByName: t.string({ nullable: true, description: "Who did the 1st check of this student.", resolve: (v) => v.firstByName }),
    decidedMark: t.float({ nullable: true, resolve: (v) => v.decidedMark }),
    decidedAt: t.string({ nullable: true, resolve: (v) => v.decidedAt }),
    decidedByName: t.string({ nullable: true, description: "Who decided it.", resolve: (v) => v.decidedByName }),
    keptAbsent: t.exposeBoolean("keptAbsent"),
    open: t.exposeBoolean("open"),
  }),
});


/** studentId → user id of the round-1 batch teacher (the 1st check). */
async function firstCheckers(paper: IExamPaper): Promise<Map<string, string>> {
  
  const batches = await ExamScriptBatch.find({ paperId: paper._id, round: 1, status: { $in: [...SCRIPT_BATCH_OPEN] } });
  const m = new Map<string, string>();
  for (const b of batches) for (const st of b.studentIds) m.set(String(st), String(b.teacherUserId));
  return m;
}

async function namesOf(userIds: Iterable<string>): Promise<Map<string, string>> {
  const ids = [...new Set([...userIds].filter((x) => Types.ObjectId.isValid(x)))];
  if (!ids.length) return new Map();
  const users = await User.find({ _id: { $in: ids } }, { name: 1, nameBn: 1 }).lean();
  return new Map(users.map((u) => [String(u._id), personName(u as { name?: string; nameBn?: string }, "—")]));
}

/** One paper's differences as rows: labels, full marks, student names, and the name of every checker / decider. */
async function diffViews(paper: IExamPaper, diffs: Difference[], firstBy: Map<string, string>): Promise<DiffView[]> {
  if (!diffs.length) return [];
  // MK-6: an ARABIC paper's questions are per student, so labels/maxes are looked up per student.
  const diffStudentIds = [...new Set(diffs.map((d) => d.studentId))];
  const lists = await questionListsFor(paper, diffStudentIds);
  const tByStudent = new Map<string, Map<string, { key: string; label: string; maxMarks: number }>>();
  const tFor = (studentId: string) => {
    let m = tByStudent.get(studentId);
    if (!m) {
      m = new Map(checkTargets(lists.forStudent(studentId).questions, paper.paperFullMarks).map((x) => [x.key, x]));
      tByStudent.set(studentId, m);
    }
    return m;
  };
  const students = await Student.find({ _id: { $in: diffStudentIds } });
  const sBy = new Map(students.map((s) => [s._id.toString(), s]));
  const userIds: string[] = [];
  for (const d of diffs) {
    for (const c of d.checks) userIds.push(c.byUserId);
    if (d.decidedByUserId) userIds.push(d.decidedByUserId);
    const f = firstBy.get(d.studentId);
    if (f) userIds.push(f);
  }
  const names = await namesOf(userIds);
  const nm = (id: string | null | undefined): string | null => (id ? names.get(id) ?? null : null);
  const rows: DiffView[] = diffs.map((d) => {
    const st = sBy.get(d.studentId);
    const tg = tFor(d.studentId).get(d.key);
    return {
      studentId: d.studentId,
      schoolId: (st?.schoolId as string | undefined) ?? "",
      name: st ? personName(st as { name?: string; nameBn?: string }) : "",
      key: d.key,
      label: d.key === ABSENT_KEY ? "উপস্থিতি" : tg?.label ?? d.key,
      maxMarks: tg?.maxMarks ?? null,
      firstMark: d.firstMark,
      standingMark: d.standingMark,
      agreeRounds: d.agreeRounds,
      dismissed: d.dismissed,
      checks: d.checks.map((c) => ({ round: c.round, mark: c.mark, byName: nm(c.byUserId) })),
      firstByName: nm(firstBy.get(d.studentId)),
      decidedMark: d.decidedMark,
      decidedAt: d.decidedAt ? d.decidedAt.toISOString() : null,
      decidedByName: nm(d.decidedByUserId),
      keptAbsent: d.decidedKeptAbsent,
      open: d.open,
    };
  });
  return rows.sort(
    (a, b) => Number(b.open) - Number(a.open) || Number(a.schoolId) - Number(b.schoolId) || a.key.localeCompare(b.key),
  );
}

builder.queryField("examCheckDifferences", (t) =>
  t.field({
    type: [DiffRef],
    description: "Every difference of a paper's later checks, open ones first (Office / Principal).",
    authScopes: { hasPermission: "exam_results:assign" },
    args: { paperId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertManager(ctx);
      try {
        const paper = await ExamPaper.findById(args.paperId);
        if (!paper) throw new ExamError("বিষয়পত্র পাওয়া যায়নি");
        const diffs = await differencesForPaper(args.paperId);
        const firstBy = await firstCheckers(paper);
        return await diffViews(paper, diffs, firstBy);
      } catch (err) { rethrow(err); }
    },
  }),
);

interface ExamDiffRow extends DiffView {
  paperId: string;
  classId: string;
  className: string | null;
  classLevel: number | null;
  subject: string;
}

const ExamDiffRef = builder.objectRef<ExamDiffRow>("ExamCheckDifferenceOfExam");
ExamDiffRef.implement({
  description: "One difference of the exam-wide list: the paper's class and subject, then the difference itself.",
  fields: (t) => ({
    paperId: t.exposeString("paperId"),
    classId: t.exposeString("classId"),
    className: t.string({ nullable: true, resolve: (v) => v.className }),
    classLevel: t.int({ nullable: true, resolve: (v) => v.classLevel }),
    subject: t.exposeString("subject"),
    difference: t.field({ type: DiffRef, resolve: (v) => v }),
  }),
});

builder.queryField("examCheckDifferencesForExam", (t) =>
  t.field({
    type: [ExamDiffRef],
    description:
      "Every difference of every paper of an exam in one list (the Checks tab), open ones first, then by class and subject. " +
      "Read-only: Office / Principal (assign) and a supervisor (supervise). Deciding still needs `exam_results:assign`.",
    authScopes: { hasAnyPermission: ["exam_results:assign", "exam_results:supervise"] },
    args: { examId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      if (
        !callerHasPermission(ctx.auth, "exam_results:assign") &&
        !callerHasPermission(ctx.auth, "exam_results:supervise")
      ) {
        throw new ForbiddenError("চেকের পার্থক্য দেখার অনুমতি নেই");
      }
      if (!Types.ObjectId.isValid(args.examId)) return [];
      try {
        const groups = await differencesForExam(args.examId);
        const classes = await Class.find({ _id: { $in: [...new Set(groups.map((g) => g.paper.classId.toString()))] } });
        const cBy = new Map(classes.map((c) => [c._id.toString(), c]));
        const out: ExamDiffRow[] = [];
        for (const g of groups) {
          const cls = cBy.get(g.paper.classId.toString());
          const views = await diffViews(g.paper, g.diffs, g.firstByUserId);
          for (const v of views) {
            out.push({
              ...v,
              paperId: g.paper._id.toString(),
              classId: g.paper.classId.toString(),
              className: cls?.nameBn ?? null,
              classLevel: cls?.level ?? null,
              subject: g.paper.subject,
            });
          }
        }
        return out.sort(
          (a, b) =>
            Number(b.open) - Number(a.open) ||
            (a.classLevel ?? 999) - (b.classLevel ?? 999) ||
            a.subject.localeCompare(b.subject) ||
            Number(a.schoolId) - Number(b.schoolId) ||
            a.key.localeCompare(b.key),
        );
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("decideExamCheckDifference", (t) =>
  t.boolean({
    description:
      "Office/Principal decide ONE difference: type the final mark (whole or half) for that question (the 1st-check " +
      "number, a check's number, or another). It replaces that part and re-sums the total; the old figures stay on " +
      "the audit row. For `__absent`, `present` says whether the student sat the exam (then the checker's marks " +
      "become the marks). `dismiss` (with a note) closes a difference no mark can settle. Refused while a later " +
      "check of the student is still out. Audited.",
    authScopes: { hasPermission: "exam_results:assign" },
    args: {
      paperId: t.arg.string({ required: true }),
      studentId: t.arg.string({ required: true }),
      key: t.arg.string({ required: true }),
      mark: t.arg.float({ required: false }),
      present: t.arg.boolean({ required: false }),
      note: t.arg.string({ required: false }),
      dismiss: t.arg.boolean({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      assertManager(ctx);
      try {
        await decideDifference(
          {
            paperId: args.paperId,
            studentId: args.studentId,
            key: args.key,
            mark: args.mark ?? null,
            present: args.present ?? null,
            note: args.note ?? null,
            dismiss: args.dismiss ?? null,
          },
          ctx.auth!.userId,
        );
        return true;
      } catch (err) { rethrow(err); }
    },
  }),
);
