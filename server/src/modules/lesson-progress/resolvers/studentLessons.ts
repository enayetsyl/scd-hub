/**
 * Lesson-plan progress LP-3 resolvers (D-#823/#826): a student's lessons with presence. The mastery
 * chapter link (D-#825) is exposed on the mastery types themselves (masteryDiagnosis / masteryAction).
 */
import { builder } from "../../../schema";
import { studentMissedClassesPage, type MissedClass, type MissedSession } from "../services/MissedLessonService";
import { studentLessonsFor, type StudentLessons, type StudentSession } from "../services/StudentLessonService";

export const StudentSessionRef = builder.objectRef<StudentSession>("StudentLessonSession").implement({
  fields: (t) => ({
    subject: t.exposeString("subject"),
    key: t.exposeString("key"),
    chapter: t.exposeString("chapter"),
    anchorWord: t.exposeString("anchorWord"),
    sessionIndex: t.exposeInt("sessionIndex"),
    sessionOf: t.exposeInt("sessionOf"),
    titleBn: t.exposeString("titleBn"),
    classLevel: t.int({ nullable: true, resolve: (s) => s.classLevel }),
    taughtOn: t.exposeStringList("taughtOn"),
    absentOn: t.exposeStringList("absentOn"),
    unknownOn: t.exposeStringList("unknownOn"),
    /** PRESENT | PARTIAL | ABSENT | UNKNOWN */
    presence: t.exposeString("presence"),
    onLeave: t.exposeBoolean("onLeave"),
  }),
});

type SubjectBlock = StudentLessons["subjects"][number];
const PresenceCountsRef = builder.objectRef<SubjectBlock["counts"]>("StudentLessonCounts").implement({
  fields: (t) => ({
    present: t.int({ resolve: (c) => c.PRESENT }),
    partial: t.int({ resolve: (c) => c.PARTIAL }),
    absent: t.int({ resolve: (c) => c.ABSENT }),
    unknown: t.int({ resolve: (c) => c.UNKNOWN }),
  }),
});

const SubjectBlockRef = builder.objectRef<SubjectBlock>("StudentLessonSubject").implement({
  fields: (t) => ({
    subject: t.exposeString("subject"),
    counts: t.field({ type: PresenceCountsRef, resolve: (b) => b.counts }),
    sessions: t.field({ type: [StudentSessionRef], resolve: (b) => b.sessions }),
  }),
});

const StudentLessonsRef = builder.objectRef<StudentLessons & { narrowed: boolean }>("StudentLessons").implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    narrowed: t.exposeBoolean("narrowed"),
    subjects: t.field({ type: [SubjectBlockRef], resolve: (x) => x.subjects }),
  }),
});

builder.queryField("studentLessons", (t) =>
  t.field({
    type: StudentLessonsRef,
    description:
      "LP-3 (D-#823): every session plan taught in the child's শাখা while they were on its roster, with presence from " +
      "the day attendance (PRESENT / PARTIAL / ABSENT / UNKNOWN). A subject teacher sees only their own subjects (`narrowed`).",
    authScopes: { hasAnyPermission: ["lesson_progress:view", "lesson_progress:view_all"] },
    args: { studentId: t.arg.string({ required: true }) },
    resolve: (_r, args, ctx) => studentLessonsFor(args.studentId, ctx.auth!),
  }),
);

const MissedClassSessionRef = builder.objectRef<MissedSession>("StudentMissedSession").implement({
  fields: (t) => ({
    key: t.string({ nullable: true, resolve: (s) => s.key }),
    chapter: t.string({ nullable: true, resolve: (s) => s.chapter }),
    chapterTitle: t.string({ nullable: true, resolve: (s) => s.chapterTitle }),
    anchorWord: t.string({ nullable: true, resolve: (s) => s.anchorWord }),
    sessionIndex: t.int({ nullable: true, resolve: (s) => s.sessionIndex }),
    sessionOf: t.int({ nullable: true, resolve: (s) => s.sessionOf }),
    titleBn: t.string({ nullable: true, resolve: (s) => s.titleBn }),
    finished: t.boolean({ nullable: true, resolve: (s) => s.finished }),
    topics: t.stringList({ nullable: true, resolve: (s) => s.topics }),
    objectives: t.stringList({ nullable: true, resolve: (s) => s.objectives }),
    presentOtherDay: t.boolean({ nullable: true, resolve: (s) => s.presentOtherDay }),
  }),
});

const MissedClassRef = builder.objectRef<MissedClass>("StudentMissedClass").implement({
  description: "One class period an absent child missed. state: LESSON | NO_LESSON (a note, no lesson chosen) | NO_NOTE.",
  fields: (t) => ({
    dateKey: t.string({ nullable: true, resolve: (m) => m.dateKey }),
    subject: t.string({ nullable: true, resolve: (m) => m.subject }),
    groupType: t.string({ nullable: true, resolve: (m) => m.groupType }),
    groupId: t.string({ nullable: true, resolve: (m) => m.groupId }),
    groupNameBn: t.string({ nullable: true, resolve: (m) => m.groupNameBn }),
    periodNumber: t.int({ nullable: true, resolve: (m) => m.periodNumber }),
    teacherName: t.string({ nullable: true, resolve: (m) => m.teacherName }),
    state: t.string({ nullable: true, resolve: (m) => m.state }),
    sessions: t.field({ type: [MissedClassSessionRef], nullable: true, resolve: (m) => m.sessions }),
    noteBn: t.string({ nullable: true, resolve: (m) => m.noteBn }),
    noneReason: t.string({ nullable: true, resolve: (m) => m.noneReason }),
    onLeave: t.boolean({ nullable: true, resolve: (m) => m.onLeave }),
  }),
});

const MissedClassPageRef = builder
  .objectRef<Awaited<ReturnType<typeof studentMissedClassesPage>>>("StudentMissedClassPage")
  .implement({
    fields: (t) => ({
      rows: t.field({ type: [MissedClassRef], nullable: true, resolve: (p) => p.rows }),
      total: t.int({ nullable: true, resolve: (p) => p.total }),
      page: t.int({ nullable: true, resolve: (p) => p.page }),
      pageSize: t.int({ nullable: true, resolve: (p) => p.pageSize }),
      narrowed: t.boolean({ nullable: true, resolve: (p) => p.narrowed }),
      subjects: t.stringList({ nullable: true, resolve: (p) => p.subjects }),
    }),
  });

builder.queryField("studentMissedClassesPage", (t) =>
  t.field({
    type: MissedClassPageRef,
    description:
      "D-#1758: every class period the child missed (whole-day absent), newest first — the lesson, বিষয়বস্তু and " +
      "objectives, or that no lesson / no class note was recorded. Default range: this academic year; `dateKey` = one day. " +
      "A teacher sees only the rows they are tied to (`narrowed`).",
    authScopes: { hasAnyPermission: ["lesson_progress:view", "lesson_progress:view_all"] },
    args: {
      studentId: t.arg.string({ required: true }),
      page: t.arg.int({ required: false }),
      pageSize: t.arg.int({ required: false }),
      dateKey: t.arg.string({ required: false }),
      fromKey: t.arg.string({ required: false }),
      toKey: t.arg.string({ required: false }),
      subject: t.arg.string({ required: false }),
    },
    resolve: (_r, args, ctx) => studentMissedClassesPage(args.studentId, args, ctx.auth!),
  }),
);
