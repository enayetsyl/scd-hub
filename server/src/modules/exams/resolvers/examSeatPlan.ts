/**
 * Exam seat plan resolvers (EF-1, D-#1690).
 *
 *   examSeatPlans / examSeatPlan / examSeatSearch — exam_routine:view|manage (viewers: published days only, no comments).
 *   seatStaffCandidates — exam_routine:manage.
 *   importExamSeatPlans / swapExamSeats / setExamRoomInvigilator / setExamSeatSupport /
 *   publishExamSeatPlan                                 — exam_routine:manage.
 *   myExamSeatDuties      — exam_routine:view: the caller's rooms + support days (published only).
 *   guardianExamSeats     — guardian:read_child + assertGuardianOfStudent (published only).
 */
import { builder } from "../../../schema";
import {
  addExamSeatPlanComment,
  renameExamRoom,
  resolveExamSeatPlanComment,
  type CommentShape,
  examSeatPlan,
  examSeatPlans,
  examSeatSearch,
  guardianExamSeats,
  importExamSeatPlans,
  myExamSeatDuties,
  publishExamSeatPlan,
  seatStaffCandidates,
  setRoomInvigilator,
  setSupport,
  swapSeats,
  type EnvelopeCountShape,
  type EnvelopeRoomShape,
  type EnvelopesShape,
  type FlagEndShape,
  type FlagShape,
  type GuardianSeatShape,
  type ImportReportShape,
  type ImportUnmatchedSeat,
  type MySeatDutyShape,
  type RoomShape,
  type SeatPlanShape,
  type SeatPlanSummaryShape,
  type SeatSearchDayShape,
  type SeatSearchHitShape,
  type SeatShape,
  type TableShape,
} from "../services/ExamSeatPlanService";

const SeatRef = builder.objectRef<SeatShape>("ExamSeat");
SeatRef.implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    name: t.exposeString("name"),
    schoolId: t.exposeString("schoolId"),
    classLabelBn: t.exposeString("classLabelBn"),
    gender: t.exposeString("gender"),
    label: t.exposeString("label"),
  }),
});

const TableRef = builder.objectRef<TableShape>("ExamSeatTable");
TableRef.implement({
  fields: (t) => ({
    t: t.exposeInt("t"),
    row: t.exposeInt("row"),
    side: t.exposeString("side"),
    seats: t.field({ type: [SeatRef], resolve: (x) => x.seats }),
  }),
});

const RoomRef = builder.objectRef<RoomShape>("ExamSeatRoom");
RoomRef.implement({
  fields: (t) => ({
    no: t.exposeInt("no"),
    title: t.exposeString("title"),
    layout: t.exposeString("layout"),
    invigilatorUserId: t.exposeString("invigilatorUserId"),
    invigilatorName: t.exposeString("invigilatorName"),
    studentCount: t.exposeInt("studentCount"),
    tables: t.field({ type: [TableRef], resolve: (x) => x.tables }),
  }),
});

const FlagEndRef = builder.objectRef<FlagEndShape>("ExamSeatFlagEnd");
FlagEndRef.implement({
  fields: (t) => ({ t: t.exposeInt("t"), i: t.exposeInt("i"), name: t.exposeString("name") }),
});

const FlagRef = builder.objectRef<FlagShape>("ExamSeatFlag");
FlagRef.implement({
  fields: (t) => ({
    kind: t.exposeString("kind"),
    roomNo: t.exposeInt("roomNo"),
    label: t.exposeString("label"),
    a: t.field({ type: FlagEndRef, resolve: (x) => x.a }),
    b: t.field({ type: FlagEndRef, resolve: (x) => x.b }),
  }),
});

const CountRef = builder.objectRef<EnvelopeCountShape>("ExamEnvelopeCount");
CountRef.implement({ fields: (t) => ({ label: t.exposeString("label"), count: t.exposeInt("count") }) });

const EnvRoomRef = builder.objectRef<EnvelopeRoomShape>("ExamEnvelopeRoom");
EnvRoomRef.implement({
  fields: (t) => ({
    roomNo: t.exposeInt("roomNo"),
    title: t.exposeString("title"),
    total: t.exposeInt("total"),
    counts: t.field({ type: [CountRef], resolve: (x) => x.counts }),
  }),
});

const EnvelopesRef = builder.objectRef<EnvelopesShape>("ExamEnvelopes");
EnvelopesRef.implement({
  fields: (t) => ({
    rooms: t.field({ type: [EnvRoomRef], resolve: (x) => x.rooms }),
    labels: t.field({ type: [CountRef], resolve: (x) => x.labels }),
    envelopeCount: t.exposeInt("envelopeCount"),
  }),
});

const CommentRef = builder.objectRef<CommentShape>("ExamSeatComment");
CommentRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    byUserId: t.exposeString("byUserId"),
    byName: t.exposeString("byName"),
    text: t.exposeString("text"),
    roomNo: t.exposeInt("roomNo"),
    at: t.exposeString("at"),
    resolved: t.exposeBoolean("resolved"),
    resolvedAt: t.string({ nullable: true, resolve: (x) => x.resolvedAt }),
    resolvedByName: t.exposeString("resolvedByName"),
  }),
});

const PlanRef = builder.objectRef<SeatPlanShape>("ExamSeatPlan");
PlanRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    examId: t.exposeString("examId"),
    dateKey: t.exposeString("dateKey"),
    published: t.exposeBoolean("published"),
    publishedAt: t.string({ nullable: true, resolve: (x) => x.publishedAt }),
    rooms: t.field({ type: [RoomRef], resolve: (x) => x.rooms }),
    supportBoysUserId: t.exposeString("supportBoysUserId"),
    supportBoysName: t.exposeString("supportBoysName"),
    supportGirlsUserId: t.exposeString("supportGirlsUserId"),
    supportGirlsName: t.exposeString("supportGirlsName"),
    envelopes: t.field({ type: EnvelopesRef, resolve: (x) => x.envelopes }),
    flags: t.field({ type: [FlagRef], resolve: (x) => x.flags }),
    comments: t.field({ type: [CommentRef], resolve: (x) => x.comments }),
  }),
});

const SummaryRef = builder.objectRef<SeatPlanSummaryShape>("ExamSeatPlanSummary");
SummaryRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    dateKey: t.exposeString("dateKey"),
    published: t.exposeBoolean("published"),
    roomCount: t.exposeInt("roomCount"),
    studentCount: t.exposeInt("studentCount"),
    missingInvigilators: t.exposeInt("missingInvigilators"),
    openCommentCount: t.exposeInt("openCommentCount"),
  }),
});

const MineRef = builder.objectRef<MySeatDutyShape>("MyExamSeatDuty");
MineRef.implement({
  fields: (t) => ({
    planId: t.exposeString("planId"),
    examId: t.exposeString("examId"),
    examName: t.exposeString("examName"),
    dateKey: t.exposeString("dateKey"),
    // ROOM | SUPPORT_BOYS | SUPPORT_GIRLS
    kind: t.exposeString("kind"),
    roomNo: t.exposeInt("roomNo"),
    roomTitle: t.exposeString("roomTitle"),
    studentCount: t.exposeInt("studentCount"),
  }),
});

const GuardianSeatRef = builder.objectRef<GuardianSeatShape>("GuardianExamSeat");
GuardianSeatRef.implement({
  fields: (t) => ({
    examId: t.exposeString("examId"),
    examName: t.exposeString("examName"),
    dateKey: t.exposeString("dateKey"),
    roomNo: t.exposeInt("roomNo"),
    roomTitle: t.exposeString("roomTitle"),
    tableNo: t.exposeInt("tableNo"),
    tableSide: t.exposeString("tableSide"),
    seatNo: t.exposeInt("seatNo"),
  }),
});

const SearchDayRef = builder.objectRef<SeatSearchDayShape>("ExamSeatSearchDay");
SearchDayRef.implement({
  fields: (t) => ({
    planId: t.exposeString("planId"),
    dateKey: t.exposeString("dateKey"),
    roomNo: t.exposeInt("roomNo"),
    roomTitle: t.exposeString("roomTitle"),
    tableNo: t.exposeInt("tableNo"),
    tableSide: t.exposeString("tableSide"),
    seatNo: t.exposeInt("seatNo"),
    published: t.exposeBoolean("published"),
  }),
});

const SearchHitRef = builder.objectRef<SeatSearchHitShape>("ExamSeatSearchHit");
SearchHitRef.implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    name: t.exposeString("name"),
    schoolId: t.exposeString("schoolId"),
    classLabelBn: t.exposeString("classLabelBn"),
    sectionLabelBn: t.exposeString("sectionLabelBn"),
    days: t.field({ type: [SearchDayRef], resolve: (x) => x.days }),
  }),
});

const UnmatchedSeatRef = builder.objectRef<ImportUnmatchedSeat>("ExamSeatImportUnmatched");
UnmatchedSeatRef.implement({
  fields: (t) => ({
    dateKey: t.exposeString("dateKey"),
    roomNo: t.exposeInt("roomNo"),
    name: t.exposeString("name"),
    cls: t.exposeString("cls"),
    reason: t.exposeString("reason"),
  }),
});

const ReportRef = builder.objectRef<ImportReportShape>("ExamSeatImportReport");
ReportRef.implement({
  fields: (t) => ({
    created: t.exposeInt("created"),
    updated: t.exposeInt("updated"),
    skippedPublished: t.exposeStringList("skippedPublished"),
    unmatchedSeats: t.field({ type: [UnmatchedSeatRef], resolve: (x) => x.unmatchedSeats }),
    unmatchedStaff: t.exposeStringList("unmatchedStaff"),
  }),
});

const CandidateRef = builder.objectRef<{ userId: string; name: string }>("ExamSeatStaffCandidate");
CandidateRef.implement({ fields: (t) => ({ userId: t.exposeString("userId"), name: t.exposeString("name") }) });

const SeatPosInput = builder.inputType("ExamSeatPosInput", {
  fields: (t) => ({
    roomNo: t.int({ required: true }),
    t: t.int({ required: true }),
    i: t.int({ required: true }),
  }),
});

builder.queryField("examSeatPlans", (t) =>
  t.field({
    type: [SummaryRef],
    description: "The seat plan days of one exam (EF-1).",
    authScopes: { hasAnyPermission: ["exam_routine:view", "exam_routine:manage"] },
    args: { examId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => examSeatPlans(ctx, a.examId),
  }),
);

builder.queryField("examSeatPlan", (t) =>
  t.field({
    type: PlanRef,
    description: "One day's seat plan with its envelope counts and same-paper neighbour flags (EF-1).",
    authScopes: { hasAnyPermission: ["exam_routine:view", "exam_routine:manage"] },
    args: { id: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => examSeatPlan(ctx, a.id),
  }),
);

builder.queryField("examSeatSearch", (t) =>
  t.field({
    type: [SearchHitRef],
    description: "Find a seated child by name part or ID: room, table and seat per exam day (published days only for teachers).",
    authScopes: { hasAnyPermission: ["exam_routine:view", "exam_routine:manage"] },
    args: { examId: t.arg.string({ required: true }), q: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => examSeatSearch(ctx, a.examId, a.q),
  }),
);

builder.queryField("examSeatStaffCandidates", (t) =>
  t.field({
    type: [CandidateRef],
    authScopes: { hasPermission: "exam_routine:manage" },
    resolve: (_r, _a, ctx) => seatStaffCandidates(ctx),
  }),
);

builder.queryField("myExamSeatDuties", (t) =>
  t.field({
    type: [MineRef],
    description: "The caller's invigilation rooms and support days from published seat plans (EF-1).",
    authScopes: { hasAnyPermission: ["exam_routine:view", "exam_routine:manage"] },
    args: { examId: t.arg.string({ required: false }) },
    resolve: (_r, a, ctx) => myExamSeatDuties(ctx, a.examId),
  }),
);

builder.queryField("guardianExamSeats", (t) =>
  t.field({
    type: [GuardianSeatRef],
    description: "Room, table and seat of the linked child per published exam day (EF-1).",
    authScopes: { hasPermission: "guardian:read_child" },
    args: { studentId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => guardianExamSeats(ctx, a.studentId),
  }),
);

builder.mutationField("importExamSeatPlans", (t) =>
  t.field({
    type: ReportRef,
    description: "Load the seat-plan JSON (an array of days) as unpublished plans; a published day is kept unless force.",
    authScopes: { hasPermission: "exam_routine:manage" },
    args: {
      examId: t.arg.string({ required: true }),
      json: t.arg.string({ required: true }),
      force: t.arg.boolean({ required: false }),
    },
    resolve: (_r, a, ctx) => importExamSeatPlans(ctx, a.examId, a.json, a.force === true),
  }),
);

builder.mutationField("swapExamSeats", (t) =>
  t.field({
    type: PlanRef,
    description: "Swap two seats (either may be empty) of one day's plan.",
    authScopes: { hasPermission: "exam_routine:manage" },
    args: {
      planId: t.arg.string({ required: true }),
      a: t.arg({ type: SeatPosInput, required: true }),
      b: t.arg({ type: SeatPosInput, required: true }),
    },
    resolve: (_r, a, ctx) => swapSeats(ctx, a.planId, a.a, a.b),
  }),
);

builder.mutationField("setExamRoomInvigilator", (t) =>
  t.field({
    type: PlanRef,
    authScopes: { hasPermission: "exam_routine:manage" },
    args: {
      planId: t.arg.string({ required: true }),
      roomNo: t.arg.int({ required: true }),
      userId: t.arg.string({ required: false }),
    },
    resolve: (_r, a, ctx) => setRoomInvigilator(ctx, a.planId, a.roomNo, a.userId ?? null),
  }),
);

builder.mutationField("setExamSeatSupport", (t) =>
  t.field({
    type: PlanRef,
    authScopes: { hasPermission: "exam_routine:manage" },
    args: {
      planId: t.arg.string({ required: true }),
      boysUserId: t.arg.string({ required: false }),
      girlsUserId: t.arg.string({ required: false }),
    },
    resolve: (_r, a, ctx) => setSupport(ctx, a.planId, a.boysUserId ?? null, a.girlsUserId ?? null),
  }),
);

builder.mutationField("publishExamSeatPlan", (t) =>
  t.field({
    type: PlanRef,
    description: "Publish (or take back) one day's seat plan; the first publish tells the teachers and families.",
    authScopes: { hasPermission: "exam_routine:manage" },
    args: { planId: t.arg.string({ required: true }), publish: t.arg.boolean({ required: true }) },
    resolve: (_r, a, ctx) => publishExamSeatPlan(ctx, a.planId, a.publish),
  }),
);

builder.mutationField("renameExamRoom", (t) =>
  t.field({
    type: PlanRef,
    description: "Correct a room's number and title (a placeholder gets its real number); allDays = every day of the exam with that room. Works on published plans.",
    authScopes: { hasPermission: "exam_routine:manage" },
    args: {
      planId: t.arg.string({ required: true }),
      roomNo: t.arg.int({ required: true }),
      newNo: t.arg.int({ required: true }),
      title: t.arg.string({ required: true }),
      allDays: t.arg.boolean({ required: true }),
    },
    resolve: (_r, a, ctx) => renameExamRoom(ctx, a.planId, a.roomNo, a.newNo, a.title, a.allDays),
  }),
);

builder.mutationField("addExamSeatPlanComment", (t) =>
  t.field({
    type: PlanRef,
    description: "A check comment on one day's seat plan (optionally about one room); the Principal(s) are told.",
    authScopes: { hasPermission: "exam_routine:manage" },
    args: {
      planId: t.arg.string({ required: true }),
      text: t.arg.string({ required: true }),
      roomNo: t.arg.int({ required: false }),
    },
    resolve: (_r, a, ctx) => addExamSeatPlanComment(ctx, a.planId, a.text, a.roomNo ?? null),
  }),
);

builder.mutationField("resolveExamSeatPlanComment", (t) =>
  t.field({
    type: PlanRef,
    authScopes: { hasPermission: "exam_routine:manage" },
    args: {
      planId: t.arg.string({ required: true }),
      commentId: t.arg.string({ required: true }),
      resolved: t.arg.boolean({ required: true }),
    },
    resolve: (_r, a, ctx) => resolveExamSeatPlanComment(ctx, a.planId, a.commentId, a.resolved),
  }),
);
