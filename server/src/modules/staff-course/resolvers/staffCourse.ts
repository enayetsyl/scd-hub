import { builder } from "../../../schema";
import {
  listChapters,
  getChapter,
  saveNote,
  markRead,
  submitQuiz,
  overview,
  type ChapterListItem,
  type ChapterFull,
  type QuizResult,
  type OverviewUserProgress,
} from "../services/StaffCourseService";

const ChapterListItemRef = builder.objectRef<ChapterListItem>("StaffCourseChapterListItem").implement({
  fields: (t) => ({
    key: t.exposeString("key"),
    order: t.exposeInt("order"),
    titleEn: t.exposeString("titleEn"),
    titleBn: t.exposeString("titleBn"),
    brief: t.exposeStringList("brief"),
    briefBn: t.exposeStringList("briefBn"),
    readAt: t.string({ nullable: true, resolve: (r) => (r.readAt ? new Date(r.readAt).toISOString() : null) }),
    quizScore: t.exposeInt("quizScore", { nullable: true }),
    quizTotal: t.exposeInt("quizTotal", { nullable: true }),
  }),
});

const WatchItemRef = builder.objectRef<{
  label: string;
  code: string;
  youtubeUrl?: string;
  driveUrl: string;
  from: string;
  to: string;
  notice?: string;
}>("StaffCourseWatchItem").implement({
  fields: (t) => ({
    label: t.exposeString("label"),
    code: t.exposeString("code"),
    youtubeUrl: t.string({ resolve: (w) => w.youtubeUrl ?? "" }),
    driveUrl: t.exposeString("driveUrl"),
    from: t.exposeString("from"),
    to: t.exposeString("to"),
    notice: t.exposeString("notice", { nullable: true }),
  }),
});

const TableRowRef = builder.objectRef<string[]>("StaffCourseTableRow").implement({
  fields: (t) => ({ cells: t.stringList({ resolve: (r) => r }) }),
});

const BlockRef = builder.objectRef<{
  p?: string;
  list?: string[];
  check?: string[];
  tableHead?: string[];
  tableRows?: string[][];
}>("StaffCourseBlock").implement({
  fields: (t) => ({
    p: t.exposeString("p", { nullable: true }),
    list: t.exposeStringList("list", { nullable: true }),
    check: t.exposeStringList("check", { nullable: true }),
    tableHead: t.exposeStringList("tableHead", { nullable: true }),
    tableRows: t.field({ type: [TableRowRef], nullable: true, resolve: (b) => b.tableRows }),
  }),
});

const SectionRef = builder.objectRef<{
  heading: string;
  blocks: Array<{
    p?: string;
    list?: string[];
    check?: string[];
    tableHead?: string[];
    tableRows?: string[][];
  }>;
}>("StaffCourseSection").implement({
  fields: (t) => ({
    heading: t.exposeString("heading"),
    blocks: t.field({ type: [BlockRef], resolve: (s) => s.blocks }),
  }),
});

const QuizQuestionRef = builder.objectRef<{
  q: string;
  options: string[];
}>("StaffCourseQuizQuestion").implement({
  fields: (t) => ({
    q: t.exposeString("q"),
    options: t.exposeStringList("options"),
  }),
});

const ChapterFullRef = builder.objectRef<ChapterFull>("StaffCourseChapter").implement({
  fields: (t) => ({
    key: t.exposeString("key"),
    order: t.exposeInt("order"),
    titleEn: t.exposeString("titleEn"),
    titleBn: t.exposeString("titleBn"),
    brief: t.exposeStringList("brief"),
    briefBn: t.exposeStringList("briefBn"),
    sections: t.field({ type: [SectionRef], resolve: (c) => c.sections }),
    watch: t.field({ type: [WatchItemRef], resolve: (c) => c.watch }),
    quiz: t.field({ type: [QuizQuestionRef], resolve: (c) => c.quiz }),
    openQuestions: t.exposeStringList("openQuestions"),
    readAt: t.string({ nullable: true, resolve: (r) => (r.readAt ? new Date(r.readAt).toISOString() : null) }),
    quizScore: t.exposeInt("quizScore", { nullable: true }),
    quizTotal: t.exposeInt("quizTotal", { nullable: true }),
  }),
});

const QuizResultRef = builder.objectRef<QuizResult>("StaffCourseQuizResult").implement({
  fields: (t) => ({
    score: t.exposeInt("score"),
    total: t.exposeInt("total"),
    results: t.field({
      type: [
        builder.objectRef<{ correct: boolean; answer: number; why: string }>("StaffCourseQuizResultItem").implement({
          fields: (t) => ({
            correct: t.exposeBoolean("correct"),
            answer: t.exposeInt("answer"),
            why: t.exposeString("why"),
          }),
        }),
      ],
      resolve: (r) => r.results,
    }),
  }),
});

const OverviewChapterProgressRef = builder.objectRef<{
  chapterKey: string;
  readAt?: Date;
  quizScore?: number;
  quizTotal?: number;
  note?: string;
}>("StaffCourseOverviewChapterProgress").implement({
  fields: (t) => ({
    chapterKey: t.exposeString("chapterKey"),
    readAt: t.string({ nullable: true, resolve: (r) => (r.readAt ? new Date(r.readAt).toISOString() : null) }),
    quizScore: t.exposeInt("quizScore", { nullable: true }),
    quizTotal: t.exposeInt("quizTotal", { nullable: true }),
    note: t.exposeString("note", { nullable: true }),
  }),
});

const OverviewUserProgressRef = builder.objectRef<OverviewUserProgress>("StaffCourseOverviewUserProgress").implement({
  fields: (t) => ({
    userId: t.exposeString("userId"),
    name: t.exposeString("name"),
    chapters: t.field({ type: [OverviewChapterProgressRef], resolve: (u) => u.chapters }),
  }),
});

builder.queryField("staffCourseChapters", (t) =>
  t.field({
    type: [ChapterListItemRef],
    description: "List all Phonics course chapters with the caller's progress.",
    authScopes: { hasPermission: "phonics_course:view" },
    resolve: (_root, _args, ctx) => listChapters(ctx.auth!),
  }),
);

builder.queryField("staffCourseChapter", (t) =>
  t.field({
    type: ChapterFullRef,
    nullable: true,
    description: "Get a full Phonics course chapter (quiz without answers).",
    authScopes: { hasPermission: "phonics_course:view" },
    args: { key: t.arg.string({ required: true }) },
    resolve: (_root, args, ctx) => getChapter(ctx.auth!, args.key),
  }),
);

builder.queryField("staffCourseOverview", (t) =>
  t.field({
    type: [OverviewUserProgressRef],
    description: "Principal-only overview of every user's progress and notes.",
    authScopes: { hasPermission: "phonics_course:view" },
    resolve: (_root, _args, ctx) => overview(ctx.auth!),
  }),
);

builder.mutationField("saveStaffCourseNote", (t) =>
  t.boolean({
    description: "Save or update the caller's note for a chapter.",
    authScopes: { hasPermission: "phonics_course:view" },
    args: {
      key: t.arg.string({ required: true }),
      text: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => { await saveNote(ctx.auth!, args.key, args.text); return true; },
  }),
);

builder.mutationField("markStaffCourseChapterRead", (t) =>
  t.boolean({
    description: "Mark a chapter as read by the caller.",
    authScopes: { hasPermission: "phonics_course:view" },
    args: { key: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => { await markRead(ctx.auth!, args.key); return true; },
  }),
);

builder.mutationField("submitStaffCourseQuiz", (t) =>
  t.field({
    type: QuizResultRef,
    description: "Submit quiz answers for a chapter; returns score and per-question results.",
    authScopes: { hasPermission: "phonics_course:view" },
    args: {
      key: t.arg.string({ required: true }),
      answers: t.arg.intList({ required: true }),
    },
    resolve: (_root, args, ctx) => submitQuiz(ctx.auth!, args.key, args.answers),
  }),
);