/**
 * Exam script scan resolvers (EF-3, D-#1692).
 *
 *   examScriptQueue / examScriptSheet — exam_results:view OR class_test_script:scan.
 *   attachExamScriptPages / removeExamScriptPage / setExamScriptMissing — class_test_script:scan
 *   (the same scan desk as the class-test scripts: Office / Principal). Upload is POST /files/examscript.
 */
import { builder } from "../../../schema";
import { ForbiddenError } from "../../../middleware/authz";
import { callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import {
  attachExamScriptPages,
  examScriptSheet,
  removeExamScriptPage,
  scanQueue,
  setExamScriptMissing,
  ExamScriptError,
  type ExamScriptPage,
  type ExamScriptPaperRow,
  type ExamScriptSheet,
  type ExamScriptStudent,
} from "../services/ExamScriptService";

function assertReader(ctx: AppContext): void {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  if (!callerHasPermission(ctx.auth, "exam_results:view") && !callerHasPermission(ctx.auth, "class_test_script:scan")) {
    throw new ForbiddenError("পরীক্ষার তথ্য দেখার অনুমতি নেই");
  }
}

function assertScanner(ctx: AppContext): string {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  if (!callerHasPermission(ctx.auth, "class_test_script:scan")) {
    throw new ForbiddenError("খাতা স্ক্যান করা অফিস বা প্রধান শিক্ষকের কাজ");
  }
  return ctx.auth.userId as string;
}

async function guarded<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof ExamScriptError) throw new ForbiddenError(e.message);
    throw e;
  }
}

const PageRef = builder.objectRef<ExamScriptPage>("ExamScriptPage");
PageRef.implement({
  fields: (t) => ({
    fileId: t.exposeString("fileId"),
    mime: t.exposeString("mime"),
    originalName: t.exposeString("originalName"),
  }),
});

const HoldRef = builder.objectRef<NonNullable<ExamScriptStudent["hold"]>>("ExamScriptHold");
HoldRef.implement({
  fields: (t) => ({ note: t.exposeString("note"), at: t.exposeString("at") }),
});

const StudentRef = builder.objectRef<ExamScriptStudent>("ExamScriptStudent");
StudentRef.implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    name: t.exposeString("name"),
    nameBn: t.exposeString("nameBn", { nullable: true }),
    schoolId: t.exposeString("schoolId"),
    pages: t.field({ type: [PageRef], resolve: (x) => x.pages }),
    missing: t.exposeBoolean("missing"),
    missingNote: t.exposeString("missingNote", { nullable: true }),
    released: t.exposeBoolean("released"),
    hold: t.field({ type: HoldRef, nullable: true, resolve: (x) => x.hold }),
  }),
});

const PaperRowRef = builder.objectRef<ExamScriptPaperRow>("ExamScriptPaperRow");
PaperRowRef.implement({
  fields: (t) => ({
    paperId: t.exposeString("paperId"),
    examId: t.exposeString("examId"),
    classId: t.exposeString("classId"),
    classLabelBn: t.exposeString("classLabelBn"),
    classLevel: t.exposeInt("classLevel"),
    subject: t.exposeString("subject"),
    subjectLabelBn: t.exposeString("subjectLabelBn"),
    examDateKey: t.exposeString("examDateKey", { nullable: true }),
    archived: t.exposeBoolean("archived"),
    rosterCount: t.exposeInt("rosterCount"),
    scannedCount: t.exposeInt("scannedCount"),
    missingCount: t.exposeInt("missingCount"),
    pendingCount: t.exposeInt("pendingCount"),
    pageCount: t.exposeInt("pageCount"),
    complete: t.exposeBoolean("complete"),
    releasedCount: t.exposeInt("releasedCount"),
    waitingCount: t.exposeInt("waitingCount"),
    heldCount: t.exposeInt("heldCount"),
  }),
});

export const SheetRef = builder.objectRef<ExamScriptSheet>("ExamScriptSheet");
SheetRef.implement({
  fields: (t) => ({
    paper: t.field({ type: PaperRowRef, resolve: (x) => x.paper }),
    students: t.field({ type: [StudentRef], resolve: (x) => x.students }),
  }),
});

builder.queryField("examScriptQueue", (t) =>
  t.field({
    type: [PaperRowRef],
    description: "Per paper of an exam: how many scripts are scanned, marked missing, still pending (EF-3).",
    authScopes: { hasAnyPermission: ["exam_results:view", "class_test_script:scan"] },
    args: { examId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertReader(ctx);
      return guarded(scanQueue(args.examId));
    },
  }),
);

builder.queryField("examScriptSheet", (t) =>
  t.field({
    type: SheetRef,
    description: "One paper's roster with its scanned pages and missing flags (EF-3).",
    authScopes: { hasAnyPermission: ["exam_results:view", "class_test_script:scan"] },
    args: { paperId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertReader(ctx);
      return guarded(examScriptSheet(args.paperId));
    },
  }),
);

builder.mutationField("attachExamScriptPages", (t) =>
  t.field({
    type: SheetRef,
    description: "Scan desk: tag uploaded exam_script pages to one rostered student, in order (EF-3).",
    authScopes: { hasPermission: "class_test_script:scan" },
    args: {
      paperId: t.arg.string({ required: true }),
      studentId: t.arg.string({ required: true }),
      fileIds: t.arg.stringList({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      const actor = assertScanner(ctx);
      return guarded(attachExamScriptPages(args.paperId, args.studentId, args.fileIds, actor));
    },
  }),
);

builder.mutationField("removeExamScriptPage", (t) =>
  t.field({
    type: SheetRef,
    description: "Scan desk: remove one page from a student's exam script (EF-3).",
    authScopes: { hasPermission: "class_test_script:scan" },
    args: {
      paperId: t.arg.string({ required: true }),
      studentId: t.arg.string({ required: true }),
      fileId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      const actor = assertScanner(ctx);
      return guarded(removeExamScriptPage(args.paperId, args.studentId, args.fileId, actor));
    },
  }),
);

builder.mutationField("setExamScriptMissing", (t) =>
  t.field({
    type: SheetRef,
    description: "Scan desk: mark a student's script as not there (khata nei) or put it back (EF-3).",
    authScopes: { hasPermission: "class_test_script:scan" },
    args: {
      paperId: t.arg.string({ required: true }),
      studentId: t.arg.string({ required: true }),
      missing: t.arg.boolean({ required: true }),
      note: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      const actor = assertScanner(ctx);
      return guarded(setExamScriptMissing(args.paperId, args.studentId, args.missing, args.note, actor));
    },
  }),
);
