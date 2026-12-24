/**
 * Homework Tracker resolvers — Layer-A declaration, issue, lifecycle (HW-T1).
 *
 * Mutations (all enforce write-scope via assertCanWrite on the section):
 *   declareHomeworkItem    — subject teacher declares one common sheet (handoff §2.1/§4.1)
 *   issueHomeworkItem      — spawn per-student Layer-B records (HW-T2 will gate behind reconcile)
 *   transitionHomeworkRecord — apply one legal lifecycle transition, timestamped (§3)
 *
 * Queries (read-scope via assertCanRead):
 *   homeworkItems          — the day's declarations for a class (handoff §8.1)
 *   homeworkStudentRecords — Layer-B records for an item (chase/checking queues, §8.2)
 *
 * RBAC (PM, D-#790..#801): each field names its `homework:*` catalogue action (was
 * tracker:read / tracker:write, D-#33); row scope still rides assertCanRead /
 * assertCanWrite with the homework reach actions. Confirm/trim stay designation-gated.
 */
import { LIFECYCLE_STATES } from "@scd/shared";
import type { LifecycleState } from "@scd/shared";
import { builder } from "../../../schema";
import {
  declareHomeworkItem as declareSvc,
  updateHomeworkItem as updateSvc,
  deleteHomeworkItem as deleteSvc,
  issueHomeworkItem as issueSvc,
  transitionRecord as transitionSvc,
  markRecordsDue as markRecordsDueSvc,
  listDailyItems,
  listStudentRecords,
  listOpenRecords,
  listWorkspaceRecords,
  homeworkDoneItemsPage,
  homeworkDoneItemSubjects,
  type HwDoneItem,
  listHomeworkTopics,
  declareNoHomework as declareNilSvc,
  removeNoHomework as removeNilSvc,
  listNilDeclarations,
  type OpenRecordDTO,
  type NilDeclarationDTO,
} from "../services/HomeworkService";
import {
  tallyDay as tallyDaySvc,
  getTrimCandidates as trimCandidatesSvc,
  applyTrim as applyTrimSvc,
  confirmHomeworkDay as confirmDaySvc,
} from "../services/HomeworkReconciliationService";
import { buildIssueRoster } from "../services/HomeworkAutoIssueService";
import {
  checkRecord as checkRecordSvc,
  getStudentDayLoad as studentDayLoadSvc,
} from "../services/HomeworkResubmissionService";
import { recordHomeworkOutcome as recordHomeworkOutcomeSvc } from "../services/HomeworkOutcomeService";
import {
  submitPass as submitPassSvc,
  returnPass as returnPassSvc,
} from "../services/HomeworkRosterPassService";
import { revertHomeworkRecord as revertHomeworkRecordSvc } from "../services/HomeworkRevertService";
import {
  voidHomeworkItem as voidHomeworkItemSvc,
  listUnissuedHomework as listUnissuedHomeworkSvc,
  type UnissuedHomeworkDTO,
} from "../services/HomeworkVoidService";
import {
  homeworkSummary as homeworkSummarySvc,
  homeworkClassOverview as classOverviewSvc,
  homeworkSectionOverview as sectionOverviewSvc,
  resubmissionWatchList as watchListSvc,
  trimPatternFlags as trimPatternSvc,
  questionUsageFeed as usageFeedSvc,
  homeworkItemTallies,
  type ClassOverviewResult,
  type HomeworkItemTally,
} from "../services/HomeworkSummaryService";
import {
  assertCanWrite,
  assertCanWriteAny,
  assertCanRead,
  assertCanConfirmHomework,
  allowedSubjectCodesForSection,
  ForbiddenError,
  type Reach,
} from "../../../middleware/authz";
import { callerHasPermission, type Permission } from "@scd/shared";
import { Subject } from "../../foundation/models/Subject";
import { HomeworkItem } from "../models/HomeworkItem";
import { freeLineGrid, freeLineScope, saveFreeLineTicks } from "../services/HomeworkFreeLineService";
import { HomeworkStudentRecord } from "../models/HomeworkStudentRecord";
import { pageRef } from "../../../pageRef";
import { dhakaDayStart } from "../../../lib/dhakaDay";
import { CorrectionReasonInput, parseCorrectionReason } from "../../staff-mistakes/resolvers/correctionReasonInput";
import { runWithCorrectionReason } from "../../staff-mistakes/services/correctionReasonContext";
import { paperCodesOf } from "../paperCodes";

/** PM reach (D-#793): the homework actions that replace the role bypasses in the scope
 *  helpers — `homework:view_all` for isAdminStaff on reads, `homework:edit_all` for the
 *  PRINCIPAL-pass / OFFICE-refuse on writes. */
const HW_READ: Reach = { viewAll: "homework:view_all" };
const HW_WRITE: Reach = { editAll: "homework:edit_all" };
const HW_SUBJECTS = { viewAll: "homework:view_all" } as const;

/** transitionHomeworkRecord does four actions depending on the target state (PM §5.1). */
function hwTransitionAction(toState: string): Permission | null {
  switch (toState) {
    case "GIVEN":
    case "ABSENT_REDELIVER":
      return "homework:issue";
    case "SUBMITTED":
    case "CHASE":
    case "DUE":
      return "homework:mark_submitted";
    case "CHECKED":
    case "RESUBMIT":
      return "homework:check";
    case "RETURNED":
      return "homework:return";
    default:
      return null; // not a lifecycle state — the service rejects it
  }
}

/** The confirm-the-day designation gate (class teacher / confirmer / supervisor /
 *  delegation, in authz). PM: `homework:edit_all` is the waiver that lets a holder past
 *  the designation — it replaces authz's PRINCIPAL leg (the Principal always holds it). */
async function assertConfirmHomeworkDay(
  ctx: Parameters<typeof assertCanConfirmHomework>[0],
  sectionId: string,
): Promise<void> {
  if (ctx.auth && ctx.auth.role !== "GUARDIAN" && callerHasPermission(ctx.auth, "homework:edit_all")) return;
  await assertCanConfirmHomework(ctx, sectionId);
}

async function resolveSubjectId(subject: string): Promise<string> {
  const doc = await Subject.findOne({ code: subject }).select("_id").lean();
  if (!doc) throw new Error(`Subject not found: ${subject}`);
  return doc._id.toString();
}

// ---------------------------------------------------------------------------
// Object shapes for Pothos
// ---------------------------------------------------------------------------

interface HomeworkItemShape {
  id: string;
  hwId: string;
  classLevel: number;
  subject: string;
  dateGiven: string;
  topTags: string[];
  timeDecl: number;
  qCount: number | null;
  revItem: boolean;
  status: string;
  /** StoredFile id of the attached question file (GP-A) — null when none. */
  questionFileId?: string | null;
  /** Declare-form multi-attachments (≤5, hw_question kind) — empty when none. */
  attachmentIds?: string[];
  /** AL-4: the HW paper carrying the per-question marks (null: none) and the free lines (R22). */
  paperId?: string | null;
  paperCode?: string | null;
  freeLines?: { kind: string; textBn: string; estMinutes: number }[];
}

const HomeworkFreeLineRef = builder.objectRef<{ kind: string; textBn: string; estMinutes: number }>("HomeworkFreeLine");
HomeworkFreeLineRef.implement({
  description: "AL-4 (R22): a homework line with no marks — tracked done / not done per child.",
  fields: (t) => ({ kind: t.exposeString("kind"), textBn: t.exposeString("textBn"), estMinutes: t.exposeInt("estMinutes") }),
});
const HomeworkFreeLineInput = builder.inputType("HomeworkFreeLineInput", {
  fields: (t) => ({
    kind: t.string({ required: true }),
    textBn: t.string({ required: true }),
    estMinutes: t.int({ required: true }),
  }),
});
const HomeworkTeacherItemInput = builder.inputType("HomeworkTeacherItemInput", {
  fields: (t) => ({ textBn: t.string({ required: true }), marks: t.float({ required: true }) }),
});

const HomeworkItemRef = builder.objectRef<HomeworkItemShape>("HomeworkItem");
HomeworkItemRef.implement({
  description: "Layer-A homework item — one common sheet per class+subject+day (handoff §2.1).",
  fields: (t) => ({
    id: t.exposeString("id"),
    hwId: t.exposeString("hwId"),
    classLevel: t.exposeInt("classLevel"),
    subject: t.exposeString("subject"),
    dateGiven: t.exposeString("dateGiven"),
    topTags: t.field({ type: ["String"], resolve: (r) => r.topTags }),
    timeDecl: t.exposeInt("timeDecl"),
    qCount: t.exposeInt("qCount", { nullable: true }),
    revItem: t.exposeBoolean("revItem"),
    status: t.exposeString("status"),
    questionFileId: t.string({ nullable: true, resolve: (r) => r.questionFileId ?? null }),
    attachmentIds: t.field({ type: ["String"], resolve: (r) => r.attachmentIds ?? [] }),
    paperId: t.string({ nullable: true, description: "AL-4: the HW paper (MasteryPaper Mongo id) carrying the per-question marks.", resolve: (r) => r.paperId ?? null }),
    paperCode: t.string({ nullable: true, description: "AL-5: that paper's code (MP-…) — what masteryPaper / saveMasteryResults / confirmMasteryPaper take.", resolve: (r) => r.paperCode ?? null }),
    freeLines: t.field({ type: [HomeworkFreeLineRef], resolve: (r) => r.freeLines ?? [] }),
  }),
});

interface HomeworkTopicChapterShape {
  num: number;
  titleBn: string;
}
interface HomeworkTopicShape {
  id: string;
  code: string;
  labelBn: string;
  classLevel: number;
  subject: string;
  chapters: HomeworkTopicChapterShape[];
  order: number;
}

const HomeworkTopicChapterRef = builder.objectRef<HomeworkTopicChapterShape>("HomeworkTopicChapter");
HomeworkTopicChapterRef.implement({
  fields: (t) => ({
    num: t.exposeInt("num"),
    titleBn: t.exposeString("titleBn"),
  }),
});

const HomeworkTopicRef = builder.objectRef<HomeworkTopicShape>("HomeworkTopic");
HomeworkTopicRef.implement({
  description: "A pickable homework topic for one (subject, class) — groups curriculum chapters under one tag.",
  fields: (t) => ({
    id: t.exposeString("id"),
    code: t.exposeString("code"),
    labelBn: t.exposeString("labelBn"),
    classLevel: t.exposeInt("classLevel"),
    subject: t.exposeString("subject"),
    chapters: t.field({ type: [HomeworkTopicChapterRef], resolve: (r) => r.chapters }),
    order: t.exposeInt("order"),
  }),
});

interface StateStampShape {
  state: string;
  at: string;
}

const StateStampRef = builder.objectRef<StateStampShape>("HomeworkStateStamp");
StateStampRef.implement({
  fields: (t) => ({
    state: t.exposeString("state"),
    at: t.exposeString("at"),
  }),
});

interface HomeworkStudentRecordShape {
  id: string;
  hwId: string;
  studentId: string;
  state: string;
  stateDates: StateStampShape[];
  dueDate: string | null;
  chaseCount: number;
  result: string | null;
  /** StoredFile id of the attached checked-answer file (GP-A) — null when none. */
  answerFileId?: string | null;
}

const HomeworkStudentRecordRef = builder.objectRef<HomeworkStudentRecordShape>(
  "HomeworkStudentRecord",
);
HomeworkStudentRecordRef.implement({
  description: "Layer-B per-student lifecycle record (handoff §2.2). Identity-bearing, operational plane.",
  fields: (t) => ({
    id: t.exposeString("id"),
    hwId: t.exposeString("hwId"),
    studentId: t.exposeString("studentId"),
    state: t.exposeString("state"),
    stateDates: t.field({ type: [StateStampRef], resolve: (r) => r.stateDates }),
    dueDate: t.string({ nullable: true, resolve: (r) => r.dueDate }),
    chaseCount: t.exposeInt("chaseCount"),
    result: t.string({ nullable: true, resolve: (r) => r.result }),
    answerFileId: t.string({ nullable: true, resolve: (r) => r.answerFileId ?? null }),
  }),
});

interface IssueResultShape {
  itemId: string;
  hwId: string;
  issuedCount: number;
  status: string;
}

const IssueResultRef = builder.objectRef<IssueResultShape>("IssueHomeworkResult");
IssueResultRef.implement({
  fields: (t) => ({
    itemId: t.exposeString("itemId"),
    hwId: t.exposeString("hwId"),
    issuedCount: t.exposeInt("issuedCount"),
    status: t.exposeString("status"),
  }),
});

interface TransitionResultShape {
  recordId: string;
  hwId: string;
  state: string;
  chaseCount: number;
  result: string | null;
  dueDate: string | null;
}

const TransitionResultRef = builder.objectRef<TransitionResultShape>("HomeworkTransitionResult");
TransitionResultRef.implement({
  fields: (t) => ({
    recordId: t.exposeString("recordId"),
    hwId: t.exposeString("hwId"),
    state: t.exposeString("state"),
    chaseCount: t.exposeInt("chaseCount"),
    result: t.string({ nullable: true, resolve: (r) => r.result }),
    dueDate: t.string({ nullable: true, resolve: (r) => r.dueDate }),
  }),
});

const RosterEntryInput = builder.inputType("IssueRosterEntryInput", {
  fields: (t) => ({
    studentId: t.string({ required: true }),
    present: t.boolean({ required: true }),
  }),
});

// ---------------------------------------------------------------------------
// Mutation: declareHomeworkItem (handoff §2.1, §4.1)
// ---------------------------------------------------------------------------

builder.mutationField("declareHomeworkItem", (t) =>
  t.field({
    type: HomeworkItemRef,
    description: "Declare one common homework sheet for a class+subject+day. Write-scope enforced.",
    authScopes: { hasPermission: "homework:declare" },
    args: {
      academicYearId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
      classLevel: t.arg.int({ required: true }),
      sectionId: t.arg.string({ required: true }),
      subject: t.arg.string({ required: true }),
      dateGiven: t.arg.string({ required: true }),
      topTags: t.arg({ type: ["String"], required: true }),
      timeDecl: t.arg.int({ required: false }),
      qCount: t.arg.int({ required: true }),
      poolRef: t.arg.string({ required: false }),
      selectedQids: t.arg({ type: ["String"], required: false }),
      revItem: t.arg.boolean({ required: false }),
      sessionRef: t.arg.string({ required: false }),
      // D-#317: the mandatory brief "what is the homework" (card-visible).
      description: t.arg.string({ required: true }),
      attachmentIds: t.arg.stringList({ required: false }),
      // AL-4 (switch on): free lines (R22) and teacher-written marked items beside the picked bank questions.
      freeLines: t.arg({ type: [HomeworkFreeLineInput], required: false }),
      teacherItems: t.arg({ type: [HomeworkTeacherItemInput], required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanWrite(ctx, args.sectionId, await resolveSubjectId(args.subject), "declare_homework", HW_WRITE);
      const res = await declareSvc({
        academicYearId: args.academicYearId,
        classId: args.classId,
        classLevel: args.classLevel,
        sectionId: args.sectionId,
        subject: args.subject,
        dateGiven: args.dateGiven,
        topTags: [...args.topTags],
        timeDecl: args.timeDecl ?? undefined,
        qCount: args.qCount,
        poolRef: args.poolRef ?? undefined,
        selectedQids: args.selectedQids ? [...args.selectedQids] : undefined,
        revItem: args.revItem ?? undefined,
        sessionRef: args.sessionRef ?? undefined,
        description: args.description,
        attachmentIds: args.attachmentIds ? [...args.attachmentIds] : undefined,
        freeLines: args.freeLines ? args.freeLines.map((l) => ({ kind: l.kind, textBn: l.textBn, estMinutes: l.estMinutes })) : undefined,
        teacherItems: args.teacherItems ? args.teacherItems.map((i) => ({ textBn: i.textBn, marks: i.marks })) : undefined,
        actorId: ctx.auth.userId as string,
      });
      return { ...res, id: res.itemId };
    },
  }),
);

// ---------------------------------------------------------------------------
// Mutations: updateHomeworkItem / deleteHomeworkItem (D-#336)
// ---------------------------------------------------------------------------

builder.mutationField("updateHomeworkItem", (t) =>
  t.field({
    type: HomeworkItemRef,
    description:
      "Edit a homework item (D-#336). Declared (+ day unreconciled): every declare field " +
      "except the identity trio subject/classLevel/dateGiven. Issued: description, topics " +
      "and attachments only. Write-scope enforced.",
    authScopes: { hasPermission: "homework:declare" },
    args: {
      itemId: t.arg.string({ required: true }),
      description: t.arg.string({ required: false }),
      topTags: t.arg({ type: ["String"], required: false }),
      timeDecl: t.arg.int({ required: false }),
      qCount: t.arg.int({ required: false }),
      poolRef: t.arg.string({ required: false }),
      clearPoolRef: t.arg.boolean({ required: false }),
      selectedQids: t.arg({ type: ["String"], required: false }),
      revItem: t.arg.boolean({ required: false }),
      attachmentIds: t.arg.stringList({ required: false }),
      freeLines: t.arg({ type: [HomeworkFreeLineInput], required: false }),
      teacherItems: t.arg({ type: [HomeworkTeacherItemInput], required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      const target = await HomeworkItem.findById(args.itemId).select("sectionId subject").lean();
      if (!target) throw new Error("HomeworkItem not found");
      // Fixing what was declared is the declaring duty, not a new one (ACS-4, D-#592).
      await assertCanWrite(
        ctx,
        target.sectionId.toString(),
        await resolveSubjectId(target.subject),
        "declare_homework",
        HW_WRITE,
      );
      const res = await updateSvc({
        itemId: args.itemId,
        description: args.description ?? undefined,
        topTags: args.topTags ? [...args.topTags] : undefined,
        timeDecl: args.timeDecl ?? undefined,
        qCount: args.qCount ?? undefined,
        poolRef: args.clearPoolRef ? null : (args.poolRef ?? undefined),
        selectedQids: args.selectedQids ? [...args.selectedQids] : undefined,
        revItem: args.revItem ?? undefined,
        attachmentIds: args.attachmentIds ? [...args.attachmentIds] : undefined,
        freeLines: args.freeLines ? args.freeLines.map((l) => ({ kind: l.kind, textBn: l.textBn, estMinutes: l.estMinutes })) : undefined,
        teacherItems: args.teacherItems ? args.teacherItems.map((i) => ({ textBn: i.textBn, marks: i.marks })) : undefined,
        actorId: ctx.auth.userId as string,
      });
      return { ...res, id: res.itemId };
    },
  }),
);

const DeleteHomeworkItemResultRef = builder.objectRef<{ itemId: string; hwId: string }>(
  "DeleteHomeworkItemResult",
);
DeleteHomeworkItemResultRef.implement({
  fields: (t) => ({
    itemId: t.exposeString("itemId"),
    hwId: t.exposeString("hwId"),
  }),
});

builder.mutationField("deleteHomeworkItem", (t) =>
  t.field({
    type: DeleteHomeworkItemResultRef,
    description:
      "Delete a mis-declared item (D-#336) — the fix for a wrong subject/class/date " +
      "(baked into hwId). Declared-only + day unreconciled. Write-scope enforced.",
    authScopes: { hasPermission: "homework:declare" },
    args: {
      itemId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      const target = await HomeworkItem.findById(args.itemId).select("sectionId subject").lean();
      if (!target) throw new Error("HomeworkItem not found");
      // Deleting a mis-declared item is the declaring duty (ACS-4, D-#592).
      await assertCanWrite(
        ctx,
        target.sectionId.toString(),
        await resolveSubjectId(target.subject),
        "declare_homework",
        HW_WRITE,
      );
      return deleteSvc(args.itemId);
    },
  }),
);

// ---------------------------------------------------------------------------
// HW-VOID (D-#741): Principal/Office remove a never-issued declaration
// ---------------------------------------------------------------------------
// Its OWN action (homework:delete, was homework:void), not a teaching one — the Office holds no teaching homework action
// (D-#554) and gets exactly this clean-up. Both holders are admin staff, so the
// item is reachable school-wide; the service refuses anything with student records.

builder.mutationField("voidHomeworkItem", (t) =>
  t.field({
    type: DeleteHomeworkItemResultRef,
    description:
      "Remove a homework declaration that was never issued (D-#741) — e.g. a 0-question " +
      "item confirm skips — even once the day is reconciled. Refused when any student record exists.",
    authScopes: { hasPermission: "homework:delete" },
    args: {
      itemId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      return voidHomeworkItemSvc(args.itemId, ctx.auth.userId as string);
    },
  }),
);

const UnissuedHomeworkRef = builder.objectRef<UnissuedHomeworkDTO>("UnissuedHomework");
UnissuedHomeworkRef.implement({
  fields: (t) => ({
    itemId: t.exposeString("itemId"),
    hwId: t.exposeString("hwId"),
    classId: t.exposeString("classId"),
    className: t.exposeString("className"),
    sectionId: t.exposeString("sectionId"),
    sectionName: t.exposeString("sectionName"),
    subject: t.exposeString("subject"),
    dateKey: t.exposeString("dateKey"),
    timeDecl: t.exposeInt("timeDecl"),
    qCount: t.exposeInt("qCount"),
    description: t.exposeString("description", { nullable: true }),
    declaredByName: t.exposeString("declaredByName"),
  }),
});

builder.queryField("unissuedHomework", (t) =>
  t.field({
    type: [UnissuedHomeworkRef],
    description:
      "0-question homework declarations from the last 30 days — confirm never issues them (D-#741). School-wide.",
    authScopes: { hasPermission: "homework:delete" },
    resolve: () => listUnissuedHomeworkSvc(),
  }),
);

// ---------------------------------------------------------------------------
// "No homework today" nil declarations (D-#299)
// ---------------------------------------------------------------------------

const NilDeclarationRef = builder.objectRef<NilDeclarationDTO>("HomeworkNilDeclaration");
NilDeclarationRef.implement({
  description:
    "An explicit 'no homework today' marker for one (class, subject, day) with a reason — " +
    "moves the cell out of the not-declared red list (D-#299).",
  fields: (t) => ({
    id: t.exposeString("id"),
    classId: t.exposeString("classId"),
    sectionId: t.exposeString("sectionId"),
    subject: t.exposeString("subject"),
    dateKey: t.exposeString("dateKey"),
    reason: t.exposeString("reason"),
  }),
});

builder.mutationField("declareNoHomework", (t) =>
  t.field({
    type: NilDeclarationRef,
    description:
      "Declare 'no homework today' for a class+subject+day with a reason chip. Upsert (re-tap " +
      "updates the reason); rejected while a real item exists. Write-scope enforced.",
    authScopes: { hasPermission: "homework:declare" },
    args: {
      classId: t.arg.string({ required: true }),
      sectionId: t.arg.string({ required: true }),
      subject: t.arg.string({ required: true }),
      date: t.arg.string({ required: true }),
      reason: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanWrite(ctx, args.sectionId, await resolveSubjectId(args.subject), "declare_homework", HW_WRITE);
      return declareNilSvc({
        classId: args.classId,
        sectionId: args.sectionId,
        subject: args.subject,
        date: args.date,
        reason: args.reason,
        actorId: ctx.auth.userId as string,
      });
    },
  }),
);

builder.mutationField("removeNoHomework", (t) =>
  t.field({
    type: "Boolean",
    description: "Remove a mistaken 'no homework today' marker. Write-scope enforced.",
    authScopes: { hasPermission: "homework:declare" },
    args: {
      classId: t.arg.string({ required: true }),
      sectionId: t.arg.string({ required: true }),
      subject: t.arg.string({ required: true }),
      date: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      // Same duty as the declareNoHomework marker it removes (ACS-4, D-#592).
      await assertCanWrite(
        ctx,
        args.sectionId,
        await resolveSubjectId(args.subject),
        "declare_homework",
        HW_WRITE,
      );
      return removeNilSvc({ classId: args.classId, sectionId: args.sectionId, subject: args.subject, date: args.date });
    },
  }),
);

builder.queryField("homeworkNilDeclarations", (t) =>
  t.field({
    type: [NilDeclarationRef],
    description: "The day's 'no homework' markers for a class. Read-scope enforced.",
    authScopes: { hasPermission: "homework:view" },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
      date: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanRead(ctx, args.sectionId, args.classId, undefined, HW_READ);
      const allowed = await allowedSubjectCodesForSection(ctx, args.sectionId, args.classId, HW_SUBJECTS);
      const rows = await listNilDeclarations(args.classId, args.date, args.sectionId);
      return allowed ? rows.filter((r) => allowed.has(r.subject)) : rows;
    },
  }),
);

// ---------------------------------------------------------------------------
// Mutation: issueHomeworkItem (spawn Layer-B records)
// ---------------------------------------------------------------------------

builder.mutationField("issueHomeworkItem", (t) =>
  t.field({
    type: IssueResultRef,
    description:
      "Issue an item: spawn per-student records (present→GIVEN, absent→ABSENT_REDELIVER). " +
      "Write-scope enforced. HW-T2 will gate this behind the daily 120-min reconciliation.",
    authScopes: { hasPermission: "homework:issue" },
    args: {
      sectionId: t.arg.string({ required: true }),
      itemId: t.arg.string({ required: true }),
      roster: t.arg({ type: [RosterEntryInput], required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      const item = await HomeworkItem.findById(args.itemId).select("subject").lean();
      // Issuing is the second half of giving the work out — the declaring duty
      // (ACS-4, D-#592); its assignment twin, deliverAssignment, is already tagged.
      await assertCanWrite(
        ctx,
        args.sectionId,
        item?.subject ? await resolveSubjectId(item.subject) : undefined,
        "declare_homework",
        HW_WRITE,
      );
      return issueSvc(
        args.itemId,
        args.roster.map((r) => ({ studentId: r.studentId, present: r.present })),
        ctx.auth.userId as string,
      );
    },
  }),
);

// ---------------------------------------------------------------------------
// Mutation: transitionHomeworkRecord (one legal lifecycle move)
// ---------------------------------------------------------------------------

builder.mutationField("transitionHomeworkRecord", (t) =>
  t.field({
    type: TransitionResultRef,
    description: "Apply one legal lifecycle transition to a per-student record (timestamped, §3). Write-scope enforced.",
    authScopes: {
      hasAnyPermission: ["homework:mark_submitted", "homework:issue", "homework:check", "homework:return"],
    },
    args: {
      sectionId: t.arg.string({ required: true }),
      recordId: t.arg.string({ required: true }),
      toState: t.arg.string({ required: true }),
      result: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      // PM §5.1: the field admits any of the four actions; the target state names the one
      // this call performs (GIVEN → issue, SUBMITTED/CHASE/DUE → mark_submitted,
      // CHECKED/RESUBMIT → check, RETURNED → return).
      const action = hwTransitionAction(args.toState);
      if (action && !callerHasPermission(ctx.auth, action)) throw new ForbiddenError();
      const record = await HomeworkStudentRecord.findById(args.recordId).select("hwItemId sectionId").lean();
      const item = record ? await HomeworkItem.findById(record.hwItemId).select("subject").lean() : null;
      // Only the →SUBMITTED transition is the delegated "take submission" duty (D-#486);
      // every other state change on this generic mutation stays teaching/proxy-scoped.
      await assertCanWrite(
        ctx,
        args.sectionId,
        item?.subject ? await resolveSubjectId(item.subject) : undefined,
        args.toState === "SUBMITTED" ? "submit_homework" : undefined,
        HW_WRITE,
      );
      assertHwRecordInSection(record, args.sectionId);
      return transitionSvc({
        recordId: args.recordId,
        toState: args.toState,
        result: args.result ?? undefined,
        actorId: ctx.auth.userId as string,
      });
    },
  }),
);

// ---------------------------------------------------------------------------
// Mutation: markHomeworkRecordsDue (D-#313 — bulk early GIVEN → DUE)
// ---------------------------------------------------------------------------

builder.mutationField("markHomeworkRecordsDue", (t) =>
  t.field({
    type: "Int",
    description:
      "Flip a picked set of the section's GIVEN records to DUE in one call (D-#313) — the manual " +
      "early counterpart of the overnight auto-due sweep. Ids outside the section or not GIVEN " +
      "don't match. Returns how many flipped. Write-scope enforced.",
    authScopes: { hasPermission: "homework:mark_submitted" },
    args: {
      sectionId: t.arg.string({ required: true }),
      recordIds: t.arg.stringList({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      // The manual counterpart of the overnight auto-due sweep: it opens the
      // collection window, so it rides the collection duty (ACS-4, D-#592). No
      // subject is resolvable here, so a subject_dept delegation still fails closed.
      await assertCanWrite(ctx, args.sectionId, undefined, "submit_homework", HW_WRITE);
      return markRecordsDueSvc(args.sectionId, [...args.recordIds], ctx.auth.userId as string);
    },
  }),
);

// ---------------------------------------------------------------------------
// Query: homeworkItems (daily declaration view — handoff §8.1)
// ---------------------------------------------------------------------------

builder.queryField("homeworkItems", (t) =>
  t.field({
    type: [HomeworkItemRef],
    description: "The day's homework declarations for a class. Read-scope enforced.",
    authScopes: { hasPermission: "homework:view" },
    args: {
      classId: t.arg.string({ required: true }),
      sectionId: t.arg.string({ required: true }),
      dateGiven: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanRead(ctx, args.sectionId, args.classId, undefined, HW_READ);
      const allowed = await allowedSubjectCodesForSection(ctx, args.sectionId, args.classId, HW_SUBJECTS);
      const all = await listDailyItems(
        args.classId,
        args.dateGiven ? new Date(args.dateGiven) : undefined,
        args.sectionId, // a split class's halves keep separate homework days
      );
      const docs = allowed ? all.filter((d) => allowed.has(d.subject)) : all;
      const codes = await paperCodesOf(docs.map((d) => d.paperId));
      return docs.map((d) => ({
        id: d._id.toString(),
        hwId: d.hwId,
        classLevel: d.classLevel,
        subject: d.subject,
        dateGiven: (d.dateGiven as unknown as Date).toISOString(),
        topTags: d.topTags,
        timeDecl: d.timeDecl,
        qCount: d.qCount ?? null,
        revItem: d.revItem,
        status: d.status,
        questionFileId: d.questionFileId ? d.questionFileId.toString() : null,
        attachmentIds: (d.attachmentIds ?? []).map((id) => id.toString()),
        paperId: d.paperId ? d.paperId.toString() : null,
        paperCode: d.paperId ? codes.get(d.paperId.toString()) ?? null : null,
        freeLines: (d.freeLines ?? []).map((l) => ({ kind: l.kind, textBn: l.textBn, estMinutes: l.estMinutes })),
      }));
    },
  }),
);

// ---------------------------------------------------------------------------
// Query: homeworkTopics (the per-subject+class topic picker for declaration)
// ---------------------------------------------------------------------------

builder.queryField("homeworkTopics", (t) =>
  t.field({
    type: [HomeworkTopicRef],
    description: "Pickable topics for a (subject, class) — the catalog a teacher chooses topTags from.",
    authScopes: { hasPermission: "homework:view" },
    args: {
      subject: t.arg.string({ required: true }),
      classLevel: t.arg.int({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      return listHomeworkTopics(args.subject, args.classLevel);
    },
  }),
);

/** D-#772: the record's REAL section must be the one write-scope was asserted on
 *  (the assignment twins' assertRecordInSection) — a client-supplied sectionId must
 *  not lend one section's grant to another section's record. */
function assertHwRecordInSection(
  record: { sectionId?: { toString(): string } | null } | null,
  sectionId: string,
): void {
  if (!record) throw new Error("HomeworkStudentRecord not found");
  if (!record.sectionId || record.sectionId.toString() !== sectionId) {
    throw new ForbiddenError("Record is not in the given section");
  }
}

// ---------------------------------------------------------------------------
// Query: homeworkStudentRecords (Layer-B for an item — handoff §8.2)
// ---------------------------------------------------------------------------

builder.queryField("homeworkStudentRecords", (t) =>
  t.field({
    type: [HomeworkStudentRecordRef],
    description:
      "Per-student lifecycle records for an item, ON the given section only (D-#772 — a pre-split " +
      "item holds both halves' records). Read-scope enforced.",
    authScopes: { hasPermission: "homework:view" },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
      itemId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanRead(ctx, args.sectionId, args.classId, undefined, HW_READ);
      const allowed = await allowedSubjectCodesForSection(ctx, args.sectionId, args.classId, HW_SUBJECTS);
      if (allowed) {
        const item = await HomeworkItem.findById(args.itemId).select("subject").lean();
        if (!item || !allowed.has(item.subject)) throw new ForbiddenError();
      }
      // D-#772: the records of the section the caller was authorised for — never the
      // whole item (a pre-split সম্মিলিত item holds BOTH halves' records; the D-#726
      // listAssignmentRecords rule).
      const docs = await listStudentRecords(args.itemId, args.sectionId);
      return docs.map((d) => ({
        id: d._id.toString(),
        hwId: d.hwId,
        studentId: (d.studentId as unknown as { toString(): string }).toString(),
        state: d.state,
        stateDates: (d.stateDates ?? []).map((s) => ({
          state: s.state,
          at: (s.at as unknown as Date).toISOString(),
        })),
        dueDate: d.dueDate ? (d.dueDate as unknown as Date).toISOString() : null,
        chaseCount: d.chaseCount,
        result: d.result ?? null,
        answerFileId: d.answerFileId ? d.answerFileId.toString() : null,
      }));
    },
  }),
);

// ---------------------------------------------------------------------------
// Query: homeworkOpenRecords (auto-listed pending work, grouped by date client-side)
// ---------------------------------------------------------------------------

const OpenRecordRef = builder.objectRef<OpenRecordDTO>("HomeworkOpenRecord");
OpenRecordRef.implement({
  description:
    "A section's open lifecycle record across all dates, enriched with the item's subject + given-date " +
    "and the student's name — the row the date-grouped Checking queue / Records screens render.",
  fields: (t) => ({
    id: t.exposeString("id"),
    hwId: t.exposeString("hwId"),
    hwItemId: t.exposeString("hwItemId"),
    subject: t.exposeString("subject"),
    topicLabelBn: t.exposeString("topicLabelBn"),
    dateGiven: t.exposeString("dateGiven"),
    studentId: t.exposeString("studentId"),
    studentName: t.exposeString("studentName"),
    state: t.exposeString("state"),
    chaseCount: t.exposeInt("chaseCount"),
    hasAnswerFile: t.exposeBoolean("hasAnswerFile"),
    hasGuardianClaim: t.boolean({ resolve: (x) => x.hasGuardianClaim ?? false }),
    // The file itself, so the checking queue can open the submitted answer instead of
    // only badging that one exists. GET /files/:id re-gates it (assertCanRead on this
    // record's section), so the id is not a capability.
    answerFileId: t.string({ nullable: true, resolve: (r) => r.answerFileId }),
    dueDate: t.string({ nullable: true, resolve: (r) => r.dueDate }),
    result: t.string({ nullable: true, resolve: (r) => r.result }),
    earnedMarks: t.float({ nullable: true, description: "AL-5: a linked homework's total (½ marks).", resolve: (r) => r.earnedMarks ?? null }),
    availableMarks: t.float({ nullable: true, resolve: (r) => r.availableMarks ?? null }),
    // D-#317: the teacher's brief "what is the homework" (null pre-D-#317).
    description: t.string({ nullable: true, resolve: (r) => r.description }),
    // D-#338: undo affordance — offered only when stampCount > 1 (entry never pops).
    stampCount: t.exposeInt("stampCount"),
    lastStateAt: t.exposeString("lastStateAt"),
    // Resubmission marker (owner 2026-07-26) — badges the redo record in the workspace.
    resubOf: t.string({ nullable: true, resolve: (r) => r.resubOf }),
  }),
});

builder.queryField("homeworkOpenRecords", (t) =>
  t.field({
    type: [OpenRecordRef],
    description:
      "All of a section's lifecycle records in the given states, across all dates (newest given-date first), " +
      "for the auto-listed date-grouped Checking queue (states [SUBMITTED]) / Records screens. Read-scope enforced. " +
      "skipFinishedItems (D-#761, optional): leave out FINISHED items — every record returned, none of it " +
      "today — which page through homeworkDoneItemsPage instead. Omitted = every matching record, as before.",
    authScopes: { hasPermission: "homework:view" },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
      states: t.arg.stringList({ required: true }),
      skipFinishedItems: t.arg.boolean({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanRead(ctx, args.sectionId, args.classId, undefined, HW_READ);
      // D-#388 (owner, 2026-07-29) supersedes the 2026-07-19 narrowing for READS: the
      // class teacher sees the whole section again, because the workspace now FOLDS
      // other subjects away (SubjectFold) instead of hiding them — own subjects open,
      // the rest one tap away, read-only. Hiding them outright left the coordinator
      // unable to answer "where does the section stand?" at all.
      // WRITES are untouched and remain the real gate: assertCanWrite → canWrite
      // honours only teaching/proxy grants matching section AND subject, with no
      // class-teacher or supervisory escape, so oversight can never become authorship.
      const allowed = await allowedSubjectCodesForSection(ctx, args.sectionId, args.classId, HW_SUBJECTS);
      const states = args.states.filter((s): s is LifecycleState =>
        (LIFECYCLE_STATES as readonly string[]).includes(s),
      );
      const rows = args.skipFinishedItems
        ? await listWorkspaceRecords(args.sectionId, states, dhakaDayStart(new Date()))
        : await listOpenRecords(args.sectionId, states);
      return allowed ? rows.filter((r) => allowed.has(r.subject)) : rows;
    },
  }),
);

// ---------------------------------------------------------------------------
// Query: homeworkDoneItemsPage / homeworkDoneItemSubjects (D-#761) — the workspace's
// completed fold, paged. It used to ride on homeworkOpenRecords: every RETURNED record
// the section ever had, on every visit.
// ---------------------------------------------------------------------------

const HwDoneItemRef = builder.objectRef<HwDoneItem>("HomeworkDoneItem");
HwDoneItemRef.implement({
  description: "A finished homework item (every record returned, none today) with its section's records.",
  fields: (t) => ({
    hwItemId: t.exposeString("hwItemId"),
    records: t.field({ type: [OpenRecordRef], resolve: (d) => d.records }),
  }),
});
const HwDoneItemPageRef = pageRef("HomeworkDoneItemPage", HwDoneItemRef);

builder.queryField("homeworkDoneItemsPage", (t) =>
  t.field({
    type: HwDoneItemPageRef,
    description:
      "One page of a section's FINISHED homework items, newest given-date first (D-#761) — the workspace's " +
      "completed fold. Read-scope + subject scope exactly like homeworkOpenRecords; `subject` = the chip filter.",
    authScopes: { hasPermission: "homework:view" },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
      subject: t.arg.string({ required: false }),
      page: t.arg.int({ required: false }),
      pageSize: t.arg.int({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanRead(ctx, args.sectionId, args.classId, undefined, HW_READ);
      const allowed = await allowedSubjectCodesForSection(ctx, args.sectionId, args.classId, HW_SUBJECTS);
      return homeworkDoneItemsPage(
        args.sectionId,
        dhakaDayStart(new Date()),
        { subjects: allowed, subject: args.subject },
        args,
      );
    },
  }),
);

const HwSubjectCountRef = builder.objectRef<{ subject: string; count: number }>("HomeworkSubjectCount");
HwSubjectCountRef.implement({
  fields: (t) => ({ subject: t.exposeString("subject"), count: t.exposeInt("count") }),
});

builder.queryField("homeworkDoneItemSubjects", (t) =>
  t.field({
    type: [HwSubjectCountRef],
    description:
      "Finished-item counts per subject for a section (D-#761) — the workspace's subject chips and the " +
      "completed fold's count. Same scope as homeworkDoneItemsPage.",
    authScopes: { hasPermission: "homework:view" },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanRead(ctx, args.sectionId, args.classId, undefined, HW_READ);
      const allowed = await allowedSubjectCodesForSection(ctx, args.sectionId, args.classId, HW_SUBJECTS);
      return homeworkDoneItemSubjects(args.sectionId, dhakaDayStart(new Date()), allowed);
    },
  }),
);

// ---------------------------------------------------------------------------
// Query: homeworkItemTallies (D-#383 — per-item pipeline counts for the cards)
// ---------------------------------------------------------------------------

const ItemTallyRef = builder.objectRef<HomeworkItemTally>("HomeworkItemTally");
ItemTallyRef.implement({
  description:
    "Per-item lifecycle tally for a section — how far each homework item actually got. " +
    "submitted/checked/returned are CUMULATIVE (a returned student still counts as submitted); " +
    "pendingSubmission/absent are current-state. The workspace needs this because it fetches " +
    "only OPEN rows and drops RETURNED ones older than today, so a finished card would otherwise " +
    "show nothing but its absentees.",
  fields: (t) => ({
    hwItemId: t.exposeString("hwItemId"),
    total: t.exposeInt("total"),
    submitted: t.exposeInt("submitted"),
    checked: t.exposeInt("checked"),
    returned: t.exposeInt("returned"),
    pendingSubmission: t.exposeInt("pendingSubmission"),
    absent: t.exposeInt("absent"),
    paperId: t.string({ nullable: true, description: "AL-5: the item's HW paper (MasteryPaper Mongo id), null when it has none.", resolve: (r) => r.paperId ?? null }),
    paperCode: t.string({ nullable: true, description: "AL-5: that paper's code (MP-…) for the mastery reads and writes.", resolve: (r) => r.paperCode ?? null }),
    freeLineCount: t.int({ description: "AL-5: the item's free lines (R22) — a free-lines-only homework has ticks but no paper.", resolve: (r) => r.freeLineCount ?? 0 }),
  }),
});

builder.queryField("homeworkItemTallies", (t) =>
  t.field({
    type: [ItemTallyRef],
    description:
      "Pipeline counts per homework item for a section, for the workspace card headers. Read-scope " +
      "enforced; subject-scoped exactly like homeworkOpenRecords so a teacher never sees counts for " +
      "a subject they cannot read.",
    authScopes: { hasPermission: "homework:view" },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanRead(ctx, args.sectionId, args.classId, undefined, HW_READ);
      // Same posture as the record list above (D-#388) — the counts must cover exactly
      // the cards the caller can see, including the folded ones.
      const allowed = await allowedSubjectCodesForSection(ctx, args.sectionId, args.classId, HW_SUBJECTS);
      return homeworkItemTallies(args.sectionId, allowed);
    },
  }),
);

// ===========================================================================
// HW-T2 — daily budget reconciliation (handoff §4)
// ===========================================================================

interface DayItemShape {
  itemId: string;
  hwId: string;
  subject: string;
  timeDecl: number;
  qCount: number | null;
  revItem: boolean;
  status: string;
  bandWarning: boolean;
  topicLabelBn: string;
  description: string | null;
  topTags: string[];
  poolRef: string | null;
  attachmentIds: string[];
  declaredBy: string;
  paperId?: string | null;
  paperCode?: string | null;
  freeLines?: { kind: string; textBn: string; estMinutes: number }[];
}

const DayItemRef = builder.objectRef<DayItemShape>("HomeworkDayItem");
DayItemRef.implement({
  fields: (t) => ({
    itemId: t.exposeString("itemId"),
    hwId: t.exposeString("hwId"),
    subject: t.exposeString("subject"),
    timeDecl: t.exposeInt("timeDecl"),
    qCount: t.exposeInt("qCount", { nullable: true }),
    revItem: t.exposeBoolean("revItem"),
    status: t.exposeString("status"),
    bandWarning: t.exposeBoolean("bandWarning"),
    topicLabelBn: t.exposeString("topicLabelBn"),
    // D-#317: the teacher's brief "what is the homework" (null pre-D-#317).
    description: t.string({ nullable: true, resolve: (r) => r.description }),
    // D-#336: raw codes + refs so the edit form can prefill (view/edit affordance).
    topTags: t.stringList({ resolve: (r) => r.topTags }),
    poolRef: t.string({ nullable: true, resolve: (r) => r.poolRef }),
    attachmentIds: t.stringList({ resolve: (r) => r.attachmentIds }),
    // Who declared it — the app gates Edit/Delete on this (owner report 2026-08-04).
    declaredBy: t.exposeString("declaredBy"),
    // AL-5: the item's HW paper + free lines (read-only) — the edit form's picker and the print / grid buttons.
    paperId: t.string({ nullable: true, resolve: (r) => r.paperId ?? null }),
    paperCode: t.string({ nullable: true, resolve: (r) => r.paperCode ?? null }),
    freeLines: t.field({ type: [HomeworkFreeLineRef], resolve: (r) => r.freeLines ?? [] }),
  }),
});

interface DayTallyShape {
  classId: string;
  dayTotal: number;
  ceiling: number;
  overBy: number;
  withinCeiling: boolean;
  state: string;
  items: DayItemShape[];
  bandWarnings: string[];
}

const DayTallyRef = builder.objectRef<DayTallyShape>("HomeworkDayTally");
DayTallyRef.implement({
  description: "Live daily budget: DAY_TOTAL vs the 120 ceiling + band warnings (handoff §4.2).",
  fields: (t) => ({
    classId: t.exposeString("classId"),
    dayTotal: t.exposeInt("dayTotal"),
    ceiling: t.exposeInt("ceiling"),
    overBy: t.exposeInt("overBy"),
    withinCeiling: t.exposeBoolean("withinCeiling"),
    state: t.exposeString("state"),
    items: t.field({ type: [DayItemRef], resolve: (r) => r.items }),
    bandWarnings: t.field({ type: ["String"], resolve: (r) => r.bandWarnings }),
  }),
});

interface TrimCandidatesShape {
  rankA: DayItemShape[];
  rankB: DayItemShape[];
  rankC: DayItemShape[];
}

const TrimCandidatesRef = builder.objectRef<TrimCandidatesShape>("HomeworkTrimCandidates");
TrimCandidatesRef.implement({
  description: "Trim candidates pre-ranked ক→খ→গ (handoff §4.4).",
  fields: (t) => ({
    rankA: t.field({ type: [DayItemRef], resolve: (r) => r.rankA }),
    rankB: t.field({ type: [DayItemRef], resolve: (r) => r.rankB }),
    rankC: t.field({ type: [DayItemRef], resolve: (r) => r.rankC }),
  }),
});

interface TrimResultShape {
  hwId: string;
  rank: string;
  trimFrom: number;
  trimTo: number;
  trimMin: number;
  tally: DayTallyShape;
}

const TrimResultRef = builder.objectRef<TrimResultShape>("HomeworkTrimResult");
TrimResultRef.implement({
  fields: (t) => ({
    hwId: t.exposeString("hwId"),
    rank: t.exposeString("rank"),
    trimFrom: t.exposeInt("trimFrom"),
    trimTo: t.exposeInt("trimTo"),
    trimMin: t.exposeInt("trimMin"),
    tally: t.field({ type: DayTallyRef, resolve: (r) => r.tally }),
  }),
});

interface ConfirmResultShape {
  classId: string;
  reconDate: string;
  dayTotal: number;
  ceiling: number;
  reconState: string;
  issuedItems: number;
  issuedRecords: number;
}

const ConfirmResultRef = builder.objectRef<ConfirmResultShape>("HomeworkConfirmResult");
ConfirmResultRef.implement({
  fields: (t) => ({
    classId: t.exposeString("classId"),
    reconDate: t.exposeString("reconDate"),
    dayTotal: t.exposeInt("dayTotal"),
    ceiling: t.exposeInt("ceiling"),
    reconState: t.exposeString("reconState"),
    issuedItems: t.exposeInt("issuedItems"),
    issuedRecords: t.exposeInt("issuedRecords"),
  }),
});

// Query: homeworkDayTally (live DAY_TOTAL + trim candidates) ------------------
// Read access for the reconcile screen: anyone authorized to CONFIRM the day (class
// teacher, per-section delegate, school-wide supervisor, Principal) may also view it —
// they don't necessarily hold ordinary teaching read-scope for that section. Falls back
// to normal read-scope for everyone else (subject teachers viewing their own class).
export async function assertCanViewHomeworkDay(
  ctx: Parameters<typeof assertCanConfirmHomework>[0],
  sectionId: string,
  classId: string,
): Promise<void> {
  // The confirmer leg counts only while the caller holds `homework:confirm_day` (PM §5.2:
  // the action means "may do this when designated").
  if (ctx.auth && callerHasPermission(ctx.auth, "homework:confirm_day")) {
    try {
      await assertConfirmHomeworkDay(ctx, sectionId);
      return;
    } catch {
      /* not a confirmer — fall back to ordinary read scope below */
    }
  }
  await assertCanRead(ctx, sectionId, classId, undefined, HW_READ);
}

builder.queryField("homeworkDayTally", (t) =>
  t.field({
    type: DayTallyRef,
    description: "Live daily budget for a class+day (DAY_TOTAL vs 120). Read- or confirm-scope enforced.",
    authScopes: { hasAnyPermission: ["homework:view", "homework:confirm_day"] },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
      date: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanViewHomeworkDay(ctx, args.sectionId, args.classId);
      return tallyDaySvc(args.classId, new Date(args.date), args.sectionId);
    },
  }),
);

// ---------------------------------------------------------------------------
// Query: homeworkIssueRoster (D-#320 — attendance-backed present/absent prefill)
// ---------------------------------------------------------------------------

interface IssueRosterEntryShape {
  studentId: string;
  present: boolean;
}
interface IssueRosterShape {
  /** True when EVERY active student's attendance unit is marked for the day —
   *  only then are the entries a trustworthy prefill. */
  complete: boolean;
  entries: IssueRosterEntryShape[];
}

const IssueRosterEntryRef = builder.objectRef<IssueRosterEntryShape>("HomeworkIssueRosterEntry");
IssueRosterEntryRef.implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    present: t.exposeBoolean("present"),
  }),
});

const IssueRosterRef = builder.objectRef<IssueRosterShape>("HomeworkIssueRoster");
IssueRosterRef.implement({
  description:
    "The day's attendance-backed present/absent roster for a section (D-#320) — the reconcile " +
    "screen's prefill (the same builder the D-#314 auto-issue sweep uses). complete=false when " +
    "any student's attendance unit is unmarked; the teacher then marks absentees manually.",
  fields: (t) => ({
    complete: t.exposeBoolean("complete"),
    entries: t.field({ type: [IssueRosterEntryRef], resolve: (r) => r.entries }),
  }),
});

builder.queryField("homeworkIssueRoster", (t) =>
  t.field({
    type: IssueRosterRef,
    description: "Attendance-backed present/absent prefill for the reconcile screen (D-#320). Read-scope enforced.",
    authScopes: {
      hasAnyPermission: ["homework:view", "homework:confirm_day", "assignment:declare"],
    },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
      date: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanViewHomeworkDay(ctx, args.sectionId, args.classId);
      const entries = await buildIssueRoster(args.sectionId, args.date);
      return entries ? { complete: true, entries } : { complete: false, entries: [] };
    },
  }),
);

builder.queryField("homeworkTrimCandidates", (t) =>
  t.field({
    type: TrimCandidatesRef,
    description: "Trim candidates for an over-ceiling day, pre-ranked ক→খ→গ. Read- or confirm-scope enforced.",
    authScopes: { hasAnyPermission: ["homework:view", "homework:confirm_day"] },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
      date: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanViewHomeworkDay(ctx, args.sectionId, args.classId);
      return trimCandidatesSvc(args.classId, new Date(args.date), args.sectionId);
    },
  }),
);

// Mutation: trimHomeworkItem (one logged cut, by count not time) -------------
builder.mutationField("trimHomeworkItem", (t) =>
  t.field({
    type: TrimResultRef,
    description: "Trim a homework item's Q_COUNT (time follows proportionally), or its minutes when it has no count. Logs a trim row. Write-scope enforced.",
    authScopes: { hasPermission: "homework:confirm_day" },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
      date: t.arg.string({ required: true }),
      itemId: t.arg.string({ required: true }),
      newQCount: t.arg.int({ required: false }),
      newMinutes: t.arg.int({ required: false, description: "For an item with no question count: trim by time." }),
      rank: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertConfirmHomeworkDay(ctx, args.sectionId); // class teacher, delegate, supervisor, or edit_all
      return applyTrimSvc({
        classId: args.classId,
        sectionId: args.sectionId,
        date: new Date(args.date),
        itemId: args.itemId,
        newQCount: args.newQCount,
        newMinutes: args.newMinutes,
        rank: args.rank,
        actorId: ctx.auth.userId as string,
      });
    },
  }),
);

// Mutation: confirmHomeworkDay (the ceiling gate + issue) --------------------
builder.mutationField("confirmHomeworkDay", (t) =>
  t.field({
    type: ConfirmResultRef,
    description:
      "Reconcile + issue the day: blocked if DAY_TOTAL > 120 (trim first), else spawns per-student " +
      "records for every declared item. CLASS-TEACHER only (handoff §9 / D-#42).",
    authScopes: { hasPermission: "homework:confirm_day" },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
      date: t.arg.string({ required: true }),
      roster: t.arg({ type: [RosterEntryInput], required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertConfirmHomeworkDay(ctx, args.sectionId); // class teacher, delegate, supervisor, or edit_all
      return confirmDaySvc({
        classId: args.classId,
        sectionId: args.sectionId,
        date: new Date(args.date),
        roster: args.roster.map((r) => ({ studentId: r.studentId, present: r.present })),
        actorId: ctx.auth.userId as string,
      });
    },
  }),
);

// ===========================================================================
// HW-T3 — checking, resubmission spawn + Pool top-up (handoff §5)
// ===========================================================================

interface ResubSpawnShape {
  recordId: string;
  hwId: string;
  state: string;
  topupFlag: boolean;
  topupQids: string[];
  topupTime: number | null;
  dueDate: string | null;
}

const ResubSpawnRef = builder.objectRef<ResubSpawnShape>("HomeworkResubmission");
ResubSpawnRef.implement({
  description: "A spawned resubmission record — same HW_ID, its own 1→6 pass (handoff §5.4).",
  fields: (t) => ({
    recordId: t.exposeString("recordId"),
    hwId: t.exposeString("hwId"),
    state: t.exposeString("state"),
    topupFlag: t.exposeBoolean("topupFlag"),
    topupQids: t.field({ type: ["String"], resolve: (r) => r.topupQids }),
    topupTime: t.int({ nullable: true, resolve: (r) => r.topupTime }),
    dueDate: t.string({ nullable: true, resolve: (r) => r.dueDate }),
  }),
});

interface CheckResultShape {
  recordId: string;
  hwId: string;
  state: string;
  result: string;
  resubmission: ResubSpawnShape | null;
}

const CheckResultRef = builder.objectRef<CheckResultShape>("HomeworkCheckResult");
CheckResultRef.implement({
  fields: (t) => ({
    recordId: t.exposeString("recordId"),
    hwId: t.exposeString("hwId"),
    state: t.exposeString("state"),
    result: t.exposeString("result"),
    resubmission: t.field({ type: ResubSpawnRef, nullable: true, resolve: (r) => r.resubmission }),
  }),
});

interface StudentDayLoadShape {
  studentId: string;
  classId: string;
  baseMinutes: number;
  topupMinutes: number;
  totalMinutes: number;
  ceiling: number;
  overCeiling: boolean;
}

const StudentDayLoadRef = builder.objectRef<StudentDayLoadShape>("StudentDayLoad");
StudentDayLoadRef.implement({
  description: "A child's personal day-load incl. TOPUP_TIME (handoff §5.3) — a top-up may push them over.",
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    classId: t.exposeString("classId"),
    baseMinutes: t.exposeInt("baseMinutes"),
    topupMinutes: t.exposeInt("topupMinutes"),
    totalMinutes: t.exposeInt("totalMinutes"),
    ceiling: t.exposeInt("ceiling"),
    overCeiling: t.exposeBoolean("overCeiling"),
  }),
});

// Mutation: checkHomeworkRecord (record RESULT; WRONG auto-spawns a resubmission) --
builder.mutationField("checkHomeworkRecord", (t) =>
  t.field({
    type: CheckResultRef,
    description:
      "Check a submitted record: record RESULT (CORRECT/PARTIAL/WRONG). WRONG auto-spawns a same-HW_ID " +
      "resubmission; PARTIAL spawns only if resubmit=true. Optional Pool top-up (reactive only). " +
      "Subject-teacher write-scope (handoff §9).",
    authScopes: { hasPermission: "homework:check" },
    args: {
      sectionId: t.arg.string({ required: true }),
      recordId: t.arg.string({ required: true }),
      result: t.arg.string({ required: true }),
      resubmit: t.arg.boolean({ required: false }),
      topupQids: t.arg({ type: ["String"], required: false }),
      topupTime: t.arg.int({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      const record = await HomeworkStudentRecord.findById(args.recordId).select("hwItemId sectionId").lean();
      const item = record ? await HomeworkItem.findById(record.hwItemId).select("subject").lean() : null;
      await assertCanWrite(
        ctx,
        args.sectionId,
        item?.subject ? await resolveSubjectId(item.subject) : undefined,
        "check_homework",
        HW_WRITE,
      );
      assertHwRecordInSection(record, args.sectionId);
      const topup =
        args.topupQids && args.topupQids.length > 0
          ? { qids: [...args.topupQids], time: args.topupTime ?? 0 }
          : undefined;
      return checkRecordSvc({
        recordId: args.recordId,
        result: args.result,
        resubmit: args.resubmit ?? undefined,
        topup,
        actorId: ctx.auth.userId as string,
      });
    },
  }),
);

// AL-4 (R22): the free-line grid and the "হয়নি" ticks ------------------------------
interface FreeLineGridShape {
  hwItemId: string;
  hwId: string;
  sectionId: string;
  subject: string;
  freeLines: { kind: string; textBn: string; estMinutes: number }[];
  rows: { recordId: string; studentId: string; name: string; schoolId: string | null; state: string; notDone: number[] }[];
}
const FreeLineGridRowRef = builder.objectRef<FreeLineGridShape["rows"][number]>("HomeworkFreeLineGridRow");
FreeLineGridRowRef.implement({
  fields: (t) => ({
    recordId: t.exposeString("recordId"),
    studentId: t.exposeString("studentId"),
    name: t.exposeString("name"),
    schoolId: t.string({ nullable: true, resolve: (r) => r.schoolId }),
    state: t.exposeString("state"),
    notDone: t.intList({ resolve: (r) => r.notDone }),
  }),
});
const FreeLineGridRef = builder.objectRef<FreeLineGridShape>("HomeworkFreeLineGrid");
FreeLineGridRef.implement({
  description: "AL-4 (R22): a homework's free lines and, per child in student-ID order, the lines not done.",
  fields: (t) => ({
    hwItemId: t.exposeString("hwItemId"),
    hwId: t.exposeString("hwId"),
    freeLines: t.field({ type: [HomeworkFreeLineRef], resolve: (g) => g.freeLines }),
    rows: t.field({ type: [FreeLineGridRowRef], resolve: (g) => g.rows }),
  }),
});
const FreeLineTickInput = builder.inputType("HomeworkFreeLineTickInput", {
  fields: (t) => ({ studentId: t.string({ required: true }), notDone: t.intList({ required: true }) }),
});

builder.queryField("homeworkFreeLineGrid", (t) =>
  t.field({
    type: FreeLineGridRef,
    description: "AL-4 (R22): the free-line done / not-done grid for one homework. Read-scope enforced.",
    authScopes: { hasPermission: "homework:view" },
    args: { hwItemId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      const scope = await freeLineScope(args.hwItemId);
      await assertCanRead(ctx, scope.sectionId, scope.classId, undefined, HW_READ);
      return freeLineGrid(args.hwItemId);
    },
  }),
);

builder.mutationField("saveHomeworkFreeLineTicks", (t) =>
  t.field({
    type: "Int",
    description:
      "AL-4 (R22): save which free lines each child did NOT do (exceptions; each row replaces that child's list). " +
      "Subject-teacher write-scope (the checking duty).",
    authScopes: { hasPermission: "homework:check" },
    args: {
      hwItemId: t.arg.string({ required: true }),
      rows: t.arg({ type: [FreeLineTickInput], required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      const scope = await freeLineScope(args.hwItemId);
      await assertCanWrite(ctx, scope.sectionId, await resolveSubjectId(scope.subject), "check_homework", HW_WRITE);
      return saveFreeLineTicks(args.hwItemId, args.rows.map((r) => ({ studentId: r.studentId, notDone: [...r.notDone] })));
    },
  }),
);

// Mutation: revertHomeworkRecord (D-#338 — undo the last lifecycle action) ---------

interface HwRevertResultShape {
  recordId: string;
  hwId: string;
  state: string;
  poppedStates: string[];
  chaseCount: number;
  result: string | null;
  deletedResubmissionId: string | null;
}

const HwRevertResultRef = builder.objectRef<HwRevertResultShape>("HwRevertResult");
HwRevertResultRef.implement({
  fields: (t) => ({
    recordId: t.exposeString("recordId"),
    hwId: t.exposeString("hwId"),
    state: t.exposeString("state"),
    poppedStates: t.stringList({ resolve: (r) => r.poppedStates }),
    chaseCount: t.exposeInt("chaseCount"),
    result: t.string({ nullable: true, resolve: (r) => r.result }),
    deletedResubmissionId: t.string({ nullable: true, resolve: (r) => r.deletedResubmissionId }),
  }),
});

builder.mutationField("revertHomeworkRecord", (t) =>
  t.field({
    type: HwRevertResultRef,
    description:
      "Undo the last lifecycle ACTION on a record (D-#338): pops the trailing same-timestamp stamp " +
      "group, restores the previous state, cleans side effects (untouched spawned resubmission " +
      "deleted; result cleared; chaseCount decremented). Acting teacher: own action, same Dhaka day; " +
      "homework:undo_any holders (Principal/Office by default): anytime.",
    authScopes: { hasAnyPermission: ["homework:undo", "homework:undo_any"] },
    args: {
      sectionId: t.arg.string({ required: true }),
      recordId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      if (ctx.auth.role === "GUARDIAN") throw new ForbiddenError();
      // PM: `homework:undo_any` replaces the isAdminStaff flag (Office + Principal by
      // default, F-7 reproduced) — any actor, any day, no scope. `homework:undo` alone
      // keeps the scope gate + the service's own-stamp / same-Dhaka-day rule.
      const admin = callerHasPermission(ctx.auth, "homework:undo_any");
      const record = await HomeworkStudentRecord.findById(args.recordId)
        .select("hwItemId sectionId")
        .lean();
      if (!record) throw new Error("HomeworkStudentRecord not found");
      if (record.sectionId.toString() !== args.sectionId) {
        throw new Error("Record does not belong to this section");
      }
      if (!admin) {
        const item = await HomeworkItem.findById(record.hwItemId).select("subject").lean();
        // Any homework duty on the section — the service already limits a non-admin
        // to their OWN action, same Dhaka day (ACS-4, D-#592).
        await assertCanWriteAny(
          ctx,
          args.sectionId,
          item?.subject ? await resolveSubjectId(item.subject) : undefined,
          ["declare_homework", "submit_homework", "check_homework"],
          HW_WRITE,
        );
      }
      return revertHomeworkRecordSvc({
        recordId: args.recordId,
        actorId: ctx.auth.userId as string,
        admin,
      });
    },
  }),
);

// Mutation: recordHomeworkOutcome (one-tap grid: fast-forward + check/chase, HWG-1) --

interface OutcomeResultShape {
  recordId: string;
  hwId: string;
  state: string;
  result: string | null;
  chaseCount: number;
  dueDate: string | null;
  resubmission: ResubSpawnShape | null;
}

const HwOutcomeResultRef = builder.objectRef<OutcomeResultShape>("HwOutcomeResult");
HwOutcomeResultRef.implement({
  description:
    "Result of recordHomeworkOutcome — flattened like HomeworkCheckResult. `chaseCount`/`dueDate` are " +
    "only meaningful for a NOT_SUBMITTED (chase) outcome; `result`/`resubmission` for a checked outcome.",
  fields: (t) => ({
    recordId: t.exposeString("recordId"),
    hwId: t.exposeString("hwId"),
    state: t.exposeString("state"),
    result: t.string({ nullable: true, resolve: (r) => r.result }),
    chaseCount: t.exposeInt("chaseCount"),
    dueDate: t.string({ nullable: true, resolve: (r) => r.dueDate }),
    resubmission: t.field({ type: ResubSpawnRef, nullable: true, resolve: (r) => r.resubmission }),
  }),
});

builder.mutationField("recordHomeworkOutcome", (t) =>
  t.field({
    type: HwOutcomeResultRef,
    description:
      "One-tap outcome recording (HWG-1, D-#267): fast-forwards the lifecycle from its current state " +
      "then applies the existing check logic (CORRECT/PARTIAL/WRONG) or chase logic (NOT_SUBMITTED) — " +
      "reuses transitionHomeworkRecord/checkHomeworkRecord's underlying services verbatim, no new edge " +
      "logic. Subject-teacher write-scope (ENH-002); illegal starting states / bad outcome rejected.",
    authScopes: { hasPermission: "homework:check" },
    args: {
      sectionId: t.arg.string({ required: true }),
      recordId: t.arg.string({ required: true }),
      outcome: t.arg.string({ required: true }),
      resubmit: t.arg.boolean({ required: false }),
      topupQids: t.arg({ type: ["String"], required: false }),
      topupTime: t.arg.int({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      const record = await HomeworkStudentRecord.findById(args.recordId).select("hwItemId sectionId").lean();
      const item = record ? await HomeworkItem.findById(record.hwItemId).select("subject").lean() : null;
      await assertCanWrite(
        ctx,
        args.sectionId,
        item?.subject ? await resolveSubjectId(item.subject) : undefined,
        "check_homework",
        HW_WRITE,
      );
      assertHwRecordInSection(record, args.sectionId);
      const topup =
        args.topupQids && args.topupQids.length > 0
          ? { qids: [...args.topupQids], time: args.topupTime ?? 0 }
          : undefined;
      const outcome = await recordHomeworkOutcomeSvc({
        recordId: args.recordId,
        outcome: args.outcome,
        resubmit: args.resubmit ?? undefined,
        topup,
        actorId: ctx.auth.userId as string,
      });
      return outcome.kind === "checked"
        ? {
            recordId: outcome.result.recordId,
            hwId: outcome.result.hwId,
            state: outcome.result.state,
            result: outcome.result.result,
            chaseCount: 0,
            dueDate: null,
            resubmission: outcome.result.resubmission,
          }
        : {
            recordId: outcome.result.recordId,
            hwId: outcome.result.hwId,
            state: outcome.result.state,
            result: outcome.result.result,
            chaseCount: outcome.result.chaseCount,
            dueDate: outcome.result.dueDate,
            resubmission: null,
          };
    },
  }),
);

// Mutations: homeworkSubmitPass / homeworkReturnPass (RP-1, D-#355) --------------
// The two roster-shaped stages driven attendance-style: the app sends one entry
// per open record; the service fast-forwards, chases first-cross-only, or returns.

const HwSubmitPassEntryInput = builder.inputType("HwSubmitPassEntryInput", {
  fields: (t) => ({
    recordId: t.string({ required: true }),
    submitted: t.boolean({ required: true }),
  }),
});
const HwReturnPassEntryInput = builder.inputType("HwReturnPassEntryInput", {
  fields: (t) => ({
    recordId: t.string({ required: true }),
    returned: t.boolean({ required: true }),
  }),
});

interface SubmitPassResultShape {
  submittedCount: number;
  chasedCount: number;
  unchangedCount: number;
  autoChasedCount: number;
  correctedCount: number;
}
const HwSubmitPassResultRef = builder.objectRef<SubmitPassResultShape>("HwSubmitPassResult");
HwSubmitPassResultRef.implement({
  fields: (t) => ({
    submittedCount: t.exposeInt("submittedCount"),
    chasedCount: t.exposeInt("chasedCount"),
    unchangedCount: t.exposeInt("unchangedCount"),
    autoChasedCount: t.exposeInt("autoChasedCount"),
    // D-#892: children flipped from a same-day person-made chase (recorded mistakes).
    correctedCount: t.exposeInt("correctedCount"),
  }),
});

interface ReturnPassResultShape {
  returnedCount: number;
  unchangedCount: number;
}
const HwReturnPassResultRef = builder.objectRef<ReturnPassResultShape>("HwReturnPassResult");
HwReturnPassResultRef.implement({
  fields: (t) => ({
    returnedCount: t.exposeInt("returnedCount"),
    unchangedCount: t.exposeInt("unchangedCount"),
  }),
});

/** Resolve the item's subject → write-scope (mirrors recordHomeworkOutcome). */
async function assertItemWriteScope(
  ctx: Parameters<typeof assertCanWrite>[0],
  sectionId: string,
  itemId: string,
  action?: Parameters<typeof assertCanWrite>[3],
): Promise<void> {
  const item = await HomeworkItem.findById(itemId).select("subject").lean();
  await assertCanWrite(
    ctx,
    sectionId,
    item?.subject ? await resolveSubjectId(item.subject) : undefined,
    action,
    HW_WRITE,
  );
}

builder.mutationField("homeworkSubmitPass", (t) =>
  t.field({
    type: HwSubmitPassResultRef,
    description:
      "The submission roster pass (RP-1, D-#355): each entry's open record (GIVEN/DUE/CHASE) is either " +
      "fast-forwarded to SUBMITTED (submitted:true) or chased FIRST-CROSS-ONLY (submitted:false — an " +
      "already-CHASE record is a no-op). Subject-teacher write-scope; illegal states rejected.",
    authScopes: { hasPermission: "homework:mark_submitted" },
    args: {
      sectionId: t.arg.string({ required: true }),
      itemId: t.arg.string({ required: true }),
      entries: t.arg({ type: [HwSubmitPassEntryInput], required: true }),
      // D-#937: the reason picked when the pass corrects a same-day chase.
      correctionReason: t.arg({ type: CorrectionReasonInput, required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertItemWriteScope(ctx, args.sectionId, args.itemId, "submit_homework");
      const reason = parseCorrectionReason(args.correctionReason);
      const actorId = ctx.auth.userId as string;
      return runWithCorrectionReason(reason, () =>
        submitPassSvc(
          args.itemId,
          args.entries.map((e) => ({ recordId: e.recordId, submitted: e.submitted })),
          actorId,
          new Date(),
          { sectionId: args.sectionId },
        ),
      );
    },
  }),
);

builder.mutationField("homeworkReturnPass", (t) =>
  t.field({
    type: HwReturnPassResultRef,
    description:
      "The return roster pass (RP-1, D-#355): each uncrossed CHECKED/RESUBMIT record is handed back " +
      "(→ RETURNED). Subject-teacher write-scope; a non-checked record is rejected.",
    authScopes: { hasPermission: "homework:return" },
    args: {
      sectionId: t.arg.string({ required: true }),
      itemId: t.arg.string({ required: true }),
      entries: t.arg({ type: [HwReturnPassEntryInput], required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      // Handing the checked work back is the tail of checking it (ACS-4, D-#592).
      await assertItemWriteScope(ctx, args.sectionId, args.itemId, "check_homework");
      return returnPassSvc(
        args.itemId,
        args.entries.map((e) => ({ recordId: e.recordId, returned: e.returned })),
        ctx.auth.userId as string,
        new Date(),
        { sectionId: args.sectionId },
      );
    },
  }),
);

// Query: studentDayLoad (the child's personal load incl. top-ups, §5.3 / T3.4) ----
builder.queryField("studentDayLoad", (t) =>
  t.field({
    type: StudentDayLoadRef,
    description: "A student's personal homework day-load including top-up minutes. Read-scope enforced.",
    authScopes: { hasPermission: "homework:view" },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
      studentId: t.arg.string({ required: true }),
      date: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanRead(ctx, args.sectionId, args.classId, undefined, HW_READ);
      return studentDayLoadSvc(args.classId, args.studentId, new Date(args.date));
    },
  }),
);

// ===========================================================================
// HW-T4 — roll-ups + thresholds + question-usage feed (handoff §7/§8)
// ===========================================================================

interface ChaseEntryShape {
  recordId: string;
  hwId: string;
  studentId: string;
  chaseCount: number;
  attention: boolean;
  commsPrompt: boolean;
}
const ChaseEntryRef = builder.objectRef<ChaseEntryShape>("HomeworkChaseEntry");
ChaseEntryRef.implement({
  fields: (t) => ({
    recordId: t.exposeString("recordId"),
    hwId: t.exposeString("hwId"),
    studentId: t.exposeString("studentId"),
    chaseCount: t.exposeInt("chaseCount"),
    attention: t.exposeBoolean("attention"),
    commsPrompt: t.exposeBoolean("commsPrompt"),
  }),
});

interface TopicTouchShape {
  topTag: string;
  count: number;
}
const TopicTouchRef = builder.objectRef<TopicTouchShape>("HomeworkTopicTouch");
TopicTouchRef.implement({
  fields: (t) => ({
    topTag: t.exposeString("topTag"),
    count: t.exposeInt("count"),
  }),
});

interface HomeworkSummaryShape {
  classId: string;
  chaseList: ChaseEntryShape[];
  attentionCount: number;
  commsPromptCount: number;
  openResubmissions: number;
  pendingChecking: number;
  submittedOnTimePct: number | null;
  chaseVolume: number;
  avgReturnLatencyDays: number | null;
  topicTouches: TopicTouchShape[];
}
const HomeworkSummaryRef = builder.objectRef<HomeworkSummaryShape>("HomeworkSummary");
HomeworkSummaryRef.implement({
  description: "Roll-up for the Master/principal dashboard (handoff §8.1/§8.3).",
  fields: (t) => ({
    classId: t.exposeString("classId"),
    chaseList: t.field({ type: [ChaseEntryRef], resolve: (r) => r.chaseList }),
    attentionCount: t.exposeInt("attentionCount"),
    commsPromptCount: t.exposeInt("commsPromptCount"),
    openResubmissions: t.exposeInt("openResubmissions"),
    pendingChecking: t.exposeInt("pendingChecking"),
    submittedOnTimePct: t.int({ nullable: true, resolve: (r) => r.submittedOnTimePct }),
    chaseVolume: t.exposeInt("chaseVolume"),
    avgReturnLatencyDays: t.float({ nullable: true, resolve: (r) => r.avgReturnLatencyDays }),
    topicTouches: t.field({ type: [TopicTouchRef], resolve: (r) => r.topicTouches }),
  }),
});

interface WatchEntryShape {
  studentId: string;
  resubmissionCount: number;
}
const WatchEntryRef = builder.objectRef<WatchEntryShape>("HomeworkWatchEntry");
WatchEntryRef.implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    resubmissionCount: t.exposeInt("resubmissionCount"),
  }),
});

interface WatchListShape {
  classId: string;
  threshold: number;
  windowDays: number;
  watchList: WatchEntryShape[];
}
const WatchListRef = builder.objectRef<WatchListShape>("HomeworkWatchList");
WatchListRef.implement({
  description: "Students with ≥3 open/recent resubmissions in a rolling 2-week window (§7.3).",
  fields: (t) => ({
    classId: t.exposeString("classId"),
    threshold: t.exposeInt("threshold"),
    windowDays: t.exposeInt("windowDays"),
    watchList: t.field({ type: [WatchEntryRef], resolve: (r) => r.watchList }),
  }),
});

interface TrimFlagShape {
  subject: string;
  trimmedDays: number;
  schoolDays: number;
  ratio: number;
  flagged: boolean;
}
const TrimFlagRef = builder.objectRef<TrimFlagShape>("HomeworkTrimFlag");
TrimFlagRef.implement({
  fields: (t) => ({
    subject: t.exposeString("subject"),
    trimmedDays: t.exposeInt("trimmedDays"),
    schoolDays: t.exposeInt("schoolDays"),
    ratio: t.exposeFloat("ratio"),
    flagged: t.exposeBoolean("flagged"),
  }),
});

interface TrimPatternShape {
  classId: string;
  schoolDays: number;
  threshold: number;
  flags: TrimFlagShape[];
}
const TrimPatternRef = builder.objectRef<TrimPatternShape>("HomeworkTrimPattern");
TrimPatternRef.implement({
  description: "Per-subject trim-pattern flags for a month (>30% of school days → flagged, §7.4).",
  fields: (t) => ({
    classId: t.exposeString("classId"),
    schoolDays: t.exposeInt("schoolDays"),
    threshold: t.exposeFloat("threshold"),
    flags: t.field({ type: [TrimFlagRef], resolve: (r) => r.flags }),
  }),
});

interface UsageEntryShape {
  qid: string;
  count: number;
}
const UsageEntryRef = builder.objectRef<UsageEntryShape>("QuestionUsageEntry");
UsageEntryRef.implement({
  fields: (t) => ({
    qid: t.exposeString("qid"),
    count: t.exposeInt("count"),
  }),
});

interface QuestionUsageShape {
  classId: string;
  feed: UsageEntryShape[];
}
const QuestionUsageRef = builder.objectRef<QuestionUsageShape>("QuestionUsageFeed");
QuestionUsageRef.implement({
  description: "De-identified per-question Pool usage counts (§8.4) — no student identity (ADR-005).",
  fields: (t) => ({
    classId: t.exposeString("classId"),
    feed: t.field({ type: [UsageEntryRef], resolve: (r) => r.feed }),
  }),
});

// Query: homeworkSummary (the trackerSummary roll-up) ------------------------
builder.queryField("homeworkSummary", (t) =>
  t.field({
    type: HomeworkSummaryRef,
    description:
      "Homework roll-up for a class: chase list + thresholds, open resubmissions, completion health, " +
      "topic touches. Read-scope enforced. D-#641: a TEACHER's roll-up covers only the homework " +
      "attributed to them (D-#351); Principal/Office read the class-wide numbers.",
    authScopes: { hasPermission: "homework:view" },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanViewHomeworkDay(ctx, args.sectionId, args.classId);
      // D-#641 (BUG-019), completing D-#634: every number a teacher sees on this
      // screen is now their own. The section's homework CONFIRMER is a teacher too
      // and lands here as well — their class-wide reconcile duty is served by the
      // reconcile screen and its own alerts, not by a roll-up that silently
      // re-attributes colleagues' backlog to the person reading it.
      // D-#770: the roll-up is the SELECTED section's — after a gender split the
      // বালক and বালিকা piles are separate. The sectionId was always sent and
      // authorized above; only the classId used to reach the fold.
      return homeworkSummarySvc(args.classId, {
        teacherId: callerHasPermission(ctx.auth, "homework:view_all") ? null : (ctx.auth.userId as string),
        sectionId: args.sectionId,
      });
    },
  }),
);

// Query: homeworkClassOverview (per-class cumulative dashboard badges) -------
const HomeworkClassRefInput = builder.inputType("HomeworkClassRefInput", {
  fields: (t) => ({
    classId: t.string({ required: true }),
    sectionId: t.string({ required: true }),
  }),
});

const ClassOverviewRef = builder.objectRef<ClassOverviewResult>("HomeworkClassOverview");
ClassOverviewRef.implement({
  description: "Per-class cumulative homework counts for the dashboard badges (pending checking / chases / resubmissions / on-time% / over-ceiling days this week).",
  fields: (t) => ({
    classId: t.exposeString("classId"),
    sectionId: t.string({
      nullable: true,
      description: "D-#770: the section this row counts (bySection: true); null on the class-keyed fold.",
      resolve: (r) => r.sectionId,
    }),
    pendingChecking: t.exposeInt("pendingChecking"),
    openResubmissions: t.exposeInt("openResubmissions"),
    activeChases: t.exposeInt("activeChases"),
    onTimePct: t.int({ nullable: true, resolve: (r) => r.onTimePct }),
    overCeilingDaysThisWeek: t.exposeInt("overCeilingDaysThisWeek"),
  }),
});

builder.queryField("homeworkClassOverview", (t) =>
  t.field({
    type: [ClassOverviewRef],
    description:
      "Per-class cumulative homework counts for the dashboard. Each (classId, sectionId) ref is " +
      "authorized via read-scope; refs the caller cannot read are silently skipped. Requires homework:view. " +
      "D-#634: a TEACHER's badges count only the homework attributed to them (D-#351); Principal/Office " +
      "read the class-wide numbers. D-#770: bySection: true returns one row PER SECTION ref, counted " +
      "over that section alone (sectionId set) — send one ref per section. The default (false) keeps " +
      "the class-keyed fold for older app builds.",
    authScopes: { hasPermission: "homework:view" },
    args: {
      refs: t.arg({ type: [HomeworkClassRefInput], required: true }),
      bySection: t.arg.boolean({ required: false, defaultValue: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      const authorized: string[] = [];
      const authorizedRefs: { classId: string; sectionId: string }[] = [];
      for (const ref of args.refs) {
        try {
          await assertCanViewHomeworkDay(ctx, ref.sectionId, ref.classId);
          authorized.push(ref.classId);
          authorizedRefs.push({ classId: ref.classId, sectionId: ref.sectionId });
        } catch {
          // A stale/over-broad ref must not break the whole dashboard — skip it.
        }
      }
      if (args.bySection) {
        return sectionOverviewSvc(authorizedRefs, Date.now(), {
          teacherId: callerHasPermission(ctx.auth, "homework:view_all") ? null : (ctx.auth.userId as string),
        });
      }
      // D-#634: read-scope is broad on purpose (a subject teacher can READ every
      // section they teach in), so the unscoped count answered "how much homework
      // does this class owe, from all its teachers?" — a number no teacher can act
      // on, and a wildly discouraging one. Their own share is the actionable number.
      return classOverviewSvc(authorized, Date.now(), {
        teacherId: callerHasPermission(ctx.auth, "homework:view_all") ? null : (ctx.auth.userId as string),
      });
    },
  }),
);

// Query: homeworkWatchList (resubmission watch-list, §7.3) -------------------
builder.queryField("homeworkWatchList", (t) =>
  t.field({
    type: WatchListRef,
    description: "Students with ≥3 open/recent resubmissions in a rolling 2-week window (§7.3). Read-scope enforced.",
    authScopes: { hasPermission: "homework:view" },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanRead(ctx, args.sectionId, args.classId, undefined, HW_READ);
      return watchListSvc(args.classId, Date.now(), args.sectionId); // D-#770: the section's own
    },
  }),
);

// Query: homeworkTrimPattern (trim-pattern flags for a month, §7.4) ----------
builder.queryField("homeworkTrimPattern", (t) =>
  t.field({
    type: TrimPatternRef,
    description: "Per-subject trim-pattern flags over a date range (month). Read-scope enforced.",
    authScopes: { hasPermission: "homework:view" },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
      from: t.arg.string({ required: true }),
      to: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanRead(ctx, args.sectionId, args.classId, undefined, HW_READ);
      // Class-keyed on purpose: the reconciliation row is one per class per day (D-#731).
      return trimPatternSvc(args.classId, new Date(args.from).getTime(), new Date(args.to).getTime());
    },
  }),
);

// Query: questionUsageFeed (de-identified Pool usage, §8.4) ------------------
builder.queryField("questionUsageFeed", (t) =>
  t.field({
    type: QuestionUsageRef,
    description: "De-identified per-question Pool usage counts for a class (§8.4). Read-scope enforced.",
    authScopes: { hasPermission: "homework:view" },
    args: {
      sectionId: t.arg.string({ required: true }),
      classId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      await assertCanRead(ctx, args.sectionId, args.classId, undefined, HW_READ);
      return usageFeedSvc(args.classId, args.sectionId); // D-#770: the section's own
    },
  }),
);
