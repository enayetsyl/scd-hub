/**
 * examResultsOverview — the Results tab of "খাতা দেখা ও নম্বর" (exam UX job E).
 *
 * Principal and Office only (owner ruling 10.3: before publishing, results are not shown to class teachers
 * or supervisors). The gate is STRICTER than `examReportCard` (any `exam_results:view`): it needs
 * `exam_results:assign` (the exam office) or `exam_results:publish` (the Principal). Read-only.
 */
import { builder } from "../../../schema";
import { ForbiddenError } from "../../../middleware/authz";
import { callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { ExamError } from "../services/ExamService";
import {
  buildResultsOverview,
  type OverviewCell,
  type OverviewClass,
  type OverviewPaper,
  type OverviewQuran,
  type OverviewStudent,
  type OverviewSubjectRow,
  type ResultsOverview,
} from "../services/ExamResultsOverviewService";
import type { CardTotals } from "../reportCardMath";

export function assertResultsOverviewReader(ctx: AppContext): void {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  if (!callerHasPermission(ctx.auth, "exam_results:assign") && !callerHasPermission(ctx.auth, "exam_results:publish")) {
    throw new ForbiddenError("প্রকাশের আগে ফলাফল শুধু প্রধান শিক্ষক ও অফিস দেখতে পারবেন");
  }
}

const CellRef = builder.objectRef<OverviewCell>("ExamOverviewCell");
CellRef.implement({
  fields: (t) => ({
    component: t.exposeString("component"),
    value: t.float({ nullable: true, resolve: (c) => c.value }),
    absent: t.exposeBoolean("absent"),
  }),
});

const RowRef = builder.objectRef<OverviewSubjectRow>("ExamOverviewRow");
RowRef.implement({
  fields: (t) => ({
    paperId: t.exposeString("paperId"),
    subject: t.exposeString("subject"),
    cells: t.field({ type: [CellRef], resolve: (r) => r.cells }),
    obtained: t.exposeFloat("obtained"),
    fullMarks: t.exposeFloat("fullMarks"),
    percent: t.exposeFloat("percent"),
    point: t.exposeFloat("point"),
    letter: t.exposeString("letter"),
    highest: t.float({ nullable: true, resolve: (r) => r.highest }),
  }),
});

const TotalsRef = builder.objectRef<CardTotals>("ExamOverviewTotals");
TotalsRef.implement({
  fields: (t) => ({
    totalObtained: t.exposeFloat("totalObtained"),
    totalFullMarks: t.exposeFloat("totalFullMarks"),
    gpa: t.exposeFloat("gpa"),
    letter: t.exposeString("letter"),
    failedBySubject: t.exposeBoolean("failedBySubject"),
    failedSubjects: t.exposeStringList("failedSubjects"),
  }),
});

const QuranRef = builder.objectRef<OverviewQuran>("ExamOverviewQuran");
QuranRef.implement({
  description: "The Quran exam result of a Class 1–5 student (read-only; not part of the GPA).",
  fields: (t) => ({
    fullMarks: t.exposeFloat("fullMarks"),
    mark: t.float({ nullable: true, resolve: (q) => q.mark }),
    absent: t.exposeBoolean("absent"),
    letter: t.string({ nullable: true, resolve: (q) => q.letter }),
    waiting: t.exposeBoolean("waiting"),
  }),
});

const StudentRef = builder.objectRef<OverviewStudent>("ExamOverviewStudent");
StudentRef.implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    schoolId: t.exposeString("schoolId"),
    name: t.exposeString("name"),
    nameBn: t.string({ nullable: true, resolve: (s) => s.nameBn }),
    classId: t.exposeString("classId"),
    sectionName: t.string({ nullable: true, resolve: (s) => s.sectionName }),
    rows: t.field({ type: [RowRef], resolve: (s) => s.rows }),
    totals: t.field({ type: TotalsRef, resolve: (s) => s.totals }),
    quran: t.field({ type: QuranRef, nullable: true, resolve: (s) => s.quran }),
  }),
});

const PaperRef = builder.objectRef<OverviewPaper>("ExamOverviewPaper");
PaperRef.implement({
  fields: (t) => ({
    paperId: t.exposeString("paperId"),
    classId: t.exposeString("classId"),
    subject: t.exposeString("subject"),
    tabulated: t.exposeBoolean("tabulated"),
    hasVerbal: t.exposeBoolean("hasVerbal"),
    verbalExpected: t.exposeInt("verbalExpected"),
    verbalIn: t.exposeInt("verbalIn"),
  }),
});

const ClassRef = builder.objectRef<OverviewClass>("ExamOverviewClass");
ClassRef.implement({
  fields: (t) => ({
    classId: t.exposeString("classId"),
    nameBn: t.exposeString("nameBn"),
    level: t.exposeInt("level"),
    students: t.exposeInt("students"),
    verbalExpected: t.exposeInt("verbalExpected"),
    verbalIn: t.exposeInt("verbalIn"),
  }),
});

const OverviewRef = builder.objectRef<ResultsOverview>("ExamResultsOverview");
OverviewRef.implement({
  fields: (t) => ({
    examId: t.exposeString("examId"),
    publishedAt: t.string({ nullable: true, resolve: (o) => o.publishedAt }),
    classes: t.field({ type: [ClassRef], resolve: (o) => o.classes }),
    papers: t.field({ type: [PaperRef], resolve: (o) => o.papers }),
    students: t.field({ type: [StudentRef], resolve: (o) => o.students }),
  }),
});

builder.queryField("examResultsOverview", (t) =>
  t.field({
    type: OverviewRef,
    description:
      "Every student's results for one exam in one read, with Bangla name, section, verbal (oral) parts, " +
      "the Quran exam result for Class 1–5 and the verbal marks in / waiting per class. " +
      "Principal / Office only (assign or publish), before and after publishing.",
    authScopes: { hasAnyPermission: ["exam_results:assign", "exam_results:publish"] },
    args: { examId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      assertResultsOverviewReader(ctx);
      try {
        return await buildResultsOverview(args.examId);
      } catch (err) {
        if (err instanceof ExamError) throw new ForbiddenError(err.message);
        throw err;
      }
    },
  }),
);
