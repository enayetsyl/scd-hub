/**
 * Plan-review resolvers — assign / submit / cancel + the teacher's queue (PR-1).
 *
 * Mutations:
 *   assignPlanReview  — plan_review:assign (Principal/Office). Assign a plan to one
 *                       reviewer; supersedes any open round for that address (D-#40).
 *   submitPlanReview  — plan_review:review (the *assigned* reviewer only, R4.2). APPROVE
 *                       drives the artifact draft→reviewed (D-#38).
 *   cancelPlanReview  — plan_review:assign (Principal/Office).
 *
 * Query:
 *   myReviewAssignments — plan_review:review. The caller's open review queue.
 *
 * The Principal sign-off (reviewed→gold) + inbox/thread queries land in PR-2.
 */
import { builder } from "../../../schema";
import { ForbiddenError } from "../../../middleware/authz";
import { expectedGraphQLError } from "../../../observability/sentry";
import { callerHasPermission } from "@scd/shared";
import {
  assignPlanReview as assignSvc,
  assignPlanReviewBulk as assignBulkSvc,
  submitPlanReview as submitSvc,
  cancelPlanReview as cancelSvc,
  approvePlan as approveSvc,
  approvePlanBulk as approveBulkSvc,
  listMyReviewAssignments,
  listMyPlanReviewsBucket,
  myPlanReviewBucketCounts,
  REVIEW_BUCKETS,
  type ReviewBucket,
  type MyPlanReviewFilter,
  planReviewInbox as planReviewInboxSvc,
  planReviewThread as planReviewThreadSvc,
  reviewerAssignmentLoad as reviewerLoadSvc,
  listAssignablePlans as assignablePlansSvc,
  assignablePlansPage as assignablePlansPageSvc,
  PLAN_BOARD_PAGE_SIZE,
  movePlanReviews as movePlanReviewsSvc,
  cancelPlanReviews as cancelPlanReviewsSvc,
  ReviewError,
  type ReviewAssignmentDTO,
  type ApprovePlanResult,
  type ApprovePlanBulkResult,
  type BulkAssignResult,
  type ReviewerLoadDTO,
  type AssignablePlanDTO,
  type PlanReviewMoveResult,
  type PlanReviewCancelResult,
  type AssignablePlansPage,
} from "../services/ReviewService";
import {
  addReviewVoiceNote as addVoiceSvc,
  deleteReviewVoiceNote as deleteVoiceSvc,
  listReviewVoiceNotes as listVoiceSvc,
  reviewPermissionFor,
  managerPermissionFor,
  type ReviewVoiceNoteDTO,
} from "../services/ReviewVoiceNoteService";
import { planEarlierReviewFor, type PlanEarlierReview } from "../services/PlanRereviewService";

// ---------------------------------------------------------------------------
// Object shape
// ---------------------------------------------------------------------------

const ReviewAssignmentRef = builder.objectRef<ReviewAssignmentDTO>("ReviewAssignment");
ReviewAssignmentRef.implement({
  description: "One plan-review round (D-#38/#39/#40). Identity-plane; behind the ADR-005 firewall.",
  fields: (t) => ({
    id: t.exposeString("id"),
    docType: t.exposeString("docType"),
    subject: t.exposeString("subject"),
    classLevel: t.exposeInt("classLevel"),
    anchorWord: t.exposeString("anchorWord"),
    addressNumber: t.exposeString("addressNumber"),
    sessionIndex: t.int({ nullable: true, resolve: (r) => r.sessionIndex }),
    artifactId: t.exposeString("artifactId"),
    reviewerId: t.exposeString("reviewerId"),
    assignedBy: t.exposeString("assignedBy"),
    assignedAt: t.exposeString("assignedAt"),
    roundNumber: t.exposeInt("roundNumber"),
    status: t.exposeString("status"),
    verdict: t.string({ nullable: true, resolve: (r) => r.verdict }),
    feedback: t.string({ nullable: true, resolve: (r) => r.feedback }),
    submittedAt: t.string({ nullable: true, resolve: (r) => r.submittedAt }),
    // Filled by planReviewInbox only; null elsewhere.
    title: t.string({ nullable: true, resolve: (r) => r.title ?? null }),
    reviewerName: t.string({ nullable: true, resolve: (r) => r.reviewerName ?? null }),
    artifactReviewStatus: t.string({ nullable: true, resolve: (r) => r.artifactReviewStatus ?? null }),
  }),
});

export const ReviewVoiceNoteRef = builder.objectRef<ReviewVoiceNoteDTO>("ReviewVoiceNote");
ReviewVoiceNoteRef.implement({
  description:
    "One recorded voice clip on a review round (VN-1, D-#1658). Audio only. `fileId` plays through " +
    "GET /files/:id (read-gated: the reviewer, the plan author, the review managers).",
  fields: (t) => ({
    id: t.exposeString("id"),
    assignmentId: t.exposeString("assignmentId"),
    fileId: t.exposeString("fileId"),
    mime: t.exposeString("mime"),
    seconds: t.exposeFloat("seconds"),
    spot: t.string({ nullable: true, resolve: (r) => r.spot }),
    submitted: t.exposeBoolean("submitted"),
    transcript: t.string({
      nullable: true,
      description: "Automatic transcript (VN-T1); set only when transcriptStatus is DONE. Same read scope as the clip.",
      resolve: (r) => r.transcript,
    }),
    transcriptStatus: t.string({ nullable: true, resolve: (r) => r.transcriptStatus }),
    createdAt: t.exposeString("createdAt"),
  }),
});

// The clips of a round, for the caller: the reviewer sees all of theirs (drafts included); the plan
// author and the review managers see the submitted ones. Resolved per round so the thread screen and
// the review-submit screen share one field.
builder.objectField(ReviewAssignmentRef, "voiceNotes", (t) =>
  t.field({
    type: [ReviewVoiceNoteRef],
    description: "Voice clips on this round the caller may see (VN-1).",
    resolve: async (r, _args, ctx) => {
      if (!ctx.auth) return [];
      return listVoiceSvc(r.id, {
        userId: ctx.auth.userId,
        managerFor: (docType) => callerHasPermission(ctx.auth!, managerPermissionFor(docType)),
      });
    },
  }),
);

/**
 * Map a ReviewError to a client-facing GraphQL error. Row-scope denials → ForbiddenError;
 * other rule violations → a GraphQLError so the message survives Yoga's error masking
 * (a plain thrown Error is masked to "Unexpected error"). The "round not open" case gets a
 * friendly explanation — it fires when a reviewer tries to edit a signed-off/superseded round.
 */
export function mapReviewError(err: unknown): never {
  if (err instanceof ReviewError) {
    if (err.message.startsWith("FORBIDDEN")) {
      throw new ForbiddenError(err.message);
    }
    const closed = /not open for submission/i.test(err.message);
    throw expectedGraphQLError(
      closed
        ? "This review round is closed — the plan was signed off or a newer version was imported."
        : err.message,
    );
  }
  throw err;
}

// ---------------------------------------------------------------------------
// Mutation: assignPlanReview (R1.1, R1.2)
// ---------------------------------------------------------------------------

builder.mutationField("assignPlanReview", (t) =>
  t.field({
    type: ReviewAssignmentRef,
    description:
      "Assign a plan (chapter_plan/session_plan) to one teacher reviewer. Supersedes any open " +
      "round for the same plan address. Requires plan_review:assign (Principal/Office).",
    authScopes: { hasPermission: "plan_review:assign" },
    args: {
      artifactId: t.arg.string({ required: true }),
      reviewerId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      try {
        return await assignSvc({
          artifactId: args.artifactId,
          reviewerId: args.reviewerId,
          assignedBy: ctx.auth.userId,
          actorRole: ctx.auth.role,
        });
      } catch (err) {
        return mapReviewError(err);
      }
    },
  }),
);

// ---------------------------------------------------------------------------
// Mutation: submitPlanReview (R1.4, R1.5)
// ---------------------------------------------------------------------------

builder.mutationField("submitPlanReview", (t) =>
  t.field({
    type: ReviewAssignmentRef,
    description:
      "Submit (or resubmit) a verdict (APPROVE | CHANGES_REQUESTED) + feedback on an assigned plan. " +
      "Only the assigned reviewer may submit; they may edit their own decision until the round closes " +
      "(version superseded / signed off). APPROVE drives draft→reviewed; a resubmitted CHANGES_REQUESTED " +
      "reverts reviewed→draft. Requires plan_review:review.",
    authScopes: { hasPermission: "plan_review:review" },
    args: {
      assignmentId: t.arg.string({ required: true }),
      verdict: t.arg.string({ required: true }),
      feedback: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      try {
        return await submitSvc({
          assignmentId: args.assignmentId,
          reviewerId: ctx.auth.userId,
          verdict: args.verdict,
          feedback: args.feedback ?? undefined,
          actorRole: ctx.auth.role,
        });
      } catch (err) {
        return mapReviewError(err);
      }
    },
  }),
);

// ---------------------------------------------------------------------------
// Voice notes (VN-1, D-#1658): add / delete a draft clip, list the caller's view of a round's clips
// ---------------------------------------------------------------------------

builder.mutationField("addReviewVoiceNote", (t) =>
  t.field({
    type: ReviewVoiceNoteRef,
    description:
      "Save one recorded clip (base64 WAV/AAC, up to 90 s) as a DRAFT on the caller's own open review " +
      "round, with an optional spot tag. At most 10 per round. Submitting the verdict sends the drafts. " +
      "Requires plan_review:review (plan rounds) or question_review:review (question rounds).",
    authScopes: { hasAnyPermission: ["plan_review:review", "question_review:review"] },
    args: {
      assignmentId: t.arg.string({ required: true }),
      audioBase64: t.arg.string({ required: true }),
      mimeType: t.arg.string({ required: true }),
      seconds: t.arg.float({ required: true }),
      spot: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      try {
        return await addVoiceSvc({
          assignmentId: args.assignmentId,
          reviewerId: ctx.auth.userId,
          audioBase64: args.audioBase64,
          mimeType: args.mimeType,
          seconds: args.seconds,
          spot: args.spot ?? null,
          mayReview: (docType) => callerHasPermission(ctx.auth!, reviewPermissionFor(docType)),
        });
      } catch (err) {
        return mapReviewError(err);
      }
    },
  }),
);

builder.mutationField("deleteReviewVoiceNote", (t) =>
  t.boolean({
    description: "Delete one of the caller's own voice clips while the round is still open. Requires plan_review:review or question_review:review (by the round's type).",
    authScopes: { hasAnyPermission: ["plan_review:review", "question_review:review"] },
    args: { noteId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      try {
        return await deleteVoiceSvc({
          noteId: args.noteId,
          reviewerId: ctx.auth.userId,
          mayReview: (docType) => callerHasPermission(ctx.auth!, reviewPermissionFor(docType)),
        });
      } catch (err) {
        return mapReviewError(err);
      }
    },
  }),
);

builder.queryField("reviewVoiceNotes", (t) =>
  t.field({
    type: [ReviewVoiceNoteRef],
    description:
      "The voice clips of one review round that the caller may see: the reviewer all of theirs (drafts " +
      "included), the plan author / review managers the submitted ones.",
    authScopes: { authenticated: true },
    args: { assignmentId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      return listVoiceSvc(args.assignmentId, {
        userId: ctx.auth.userId,
        // Decided from the ROUND'S own doc-type (same rule as the voiceNotes field and the /files gate).
        managerFor: (docType) => callerHasPermission(ctx.auth!, managerPermissionFor(docType)),
      });
    },
  }),
);

// ---------------------------------------------------------------------------
// Mutation: cancelPlanReview (R1.6)
// ---------------------------------------------------------------------------

builder.mutationField("cancelPlanReview", (t) =>
  t.field({
    type: ReviewAssignmentRef,
    description: "Cancel an open review round. Requires plan_review:assign (Principal/Office).",
    authScopes: { hasPermission: "plan_review:assign" },
    args: {
      assignmentId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      try {
        return await cancelSvc({
          assignmentId: args.assignmentId,
          actorId: ctx.auth.userId,
          actorRole: ctx.auth.role,
        });
      } catch (err) {
        return mapReviewError(err);
      }
    },
  }),
);

// ---------------------------------------------------------------------------
// Query: myReviewAssignments (R2.5)
// ---------------------------------------------------------------------------

builder.queryField("myReviewAssignments", (t) =>
  t.field({
    type: [ReviewAssignmentRef],
    description:
      "The caller's review queue: assigned (awaiting verdict) + submitted (decided, still " +
      "editable). Closed rounds drop off. Requires plan_review:review.",
    authScopes: { hasPermission: "plan_review:review" },
    resolve: async (_root, _args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      return listMyReviewAssignments(ctx.auth.userId);
    },
  }),
);

// RF-1 (owner 25 Nov 2026): the same queue as four folds, each paged on its own.
export const ReviewBucketCountsRef = builder.objectRef<Record<ReviewBucket, number>>("ReviewBucketCounts");
ReviewBucketCountsRef.implement({
  description:
    "RF-1: how many of the caller's review rounds sit in each fold - undecided / approved (waiting for the " +
    "Principal) / changes (asked for) / final (the Principal finalised it). Same shape for plans and questions.",
  fields: (t) => ({
    undecided: t.exposeInt("undecided"),
    approved: t.exposeInt("approved"),
    changes: t.exposeInt("changes"),
    final: t.exposeInt("final"),
  }),
});

function planFilterOf(args: {
  subject?: string | null;
  classLevel?: number | null;
  chapter?: string | null;
  docType?: string | null;
  search?: string | null;
}): MyPlanReviewFilter {
  return {
    subject: args.subject,
    classLevel: args.classLevel,
    chapter: args.chapter,
    docType: args.docType,
    search: args.search,
  };
}

builder.queryField("myReviewAssignmentsBucket", (t) =>
  t.field({
    type: [ReviewAssignmentRef],
    description:
      "RF-1: one fold of the caller's PLAN reviews (undecided / approved / changes / final), paged " +
      "(limit default 50, max 200), narrowed by subject / class / chapter / plan type / search. " +
      "Requires plan_review:review.",
    authScopes: { hasPermission: "plan_review:review" },
    args: {
      bucket: t.arg.string({ required: true }),
      subject: t.arg.string({ required: false }),
      classLevel: t.arg.int({ required: false }),
      chapter: t.arg.string({ required: false }),
      docType: t.arg.string({ required: false }),
      search: t.arg.string({ required: false }),
      limit: t.arg.int({ required: false }),
      offset: t.arg.int({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      if (!(REVIEW_BUCKETS as readonly string[]).includes(args.bucket)) {
        throw expectedGraphQLError("Unknown fold");
      }
      return listMyPlanReviewsBucket(ctx.auth.userId, args.bucket as ReviewBucket, planFilterOf(args), {
        limit: args.limit,
        offset: args.offset,
      });
    },
  }),
);

builder.queryField("myPlanReviewBuckets", (t) =>
  t.field({
    type: ReviewBucketCountsRef,
    description: "RF-1: the four fold counts of the caller's plan reviews under the same filter. Requires plan_review:review.",
    authScopes: { hasPermission: "plan_review:review" },
    args: {
      subject: t.arg.string({ required: false }),
      classLevel: t.arg.int({ required: false }),
      chapter: t.arg.string({ required: false }),
      docType: t.arg.string({ required: false }),
      search: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      return myPlanReviewBucketCounts(ctx.auth.userId, planFilterOf(args));
    },
  }),
);

// ---------------------------------------------------------------------------
// Mutation: approvePlan — Principal sign-off, reviewed → gold (R2.1)
// ---------------------------------------------------------------------------

const ApprovePlanResultRef = builder.objectRef<ApprovePlanResult>("ApprovePlanResult");
ApprovePlanResultRef.implement({
  fields: (t) => ({
    artifactId: t.exposeString("artifactId"),
    reviewStatus: t.exposeString("reviewStatus"),
    override: t.exposeBoolean("override"),
  }),
});

builder.mutationField("approvePlan", (t) =>
  t.field({
    type: ApprovePlanResultRef,
    description:
      "Principal sign-off: advance a plan to gold and close its review thread. A 'reviewed' " +
      "plan signs off directly; a non-'reviewed' plan (e.g. one a reviewer flagged " +
      "CHANGES_REQUESTED) may be approved by override — `overrideReason` is then REQUIRED " +
      "and recorded. Requires plan_review:approve (Principal-locked).",
    authScopes: { hasPermission: "plan_review:approve" },
    args: {
      artifactId: t.arg.string({ required: true }),
      overrideReason: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      try {
        return await approveSvc({
          artifactId: args.artifactId,
          actorId: ctx.auth.userId,
          actorRole: ctx.auth.role,
          overrideReason: args.overrideReason ?? undefined,
        });
      } catch (err) {
        return mapReviewError(err);
      }
    },
  }),
);

const ApprovePlanBulkResultRef = builder.objectRef<ApprovePlanBulkResult>("ApprovePlanBulkResult");
ApprovePlanBulkResultRef.implement({
  fields: (t) => ({
    okCount: t.exposeInt("okCount"),
    failedCount: t.exposeInt("failedCount"),
    failures: t.field({
      type: ["String"],
      resolve: (r) => r.failures.map((f) => `${f.artifactId}: ${f.error}`),
    }),
  }),
});

builder.mutationField("approvePlanBulk", (t) =>
  t.field({
    type: ApprovePlanBulkResultRef,
    description:
      "Principal sign-off of MANY reviewer-approved plans in one call (each → gold, its thread " +
      "closed, audited — exactly as approvePlan). No override path: a plan that is not 'reviewed' " +
      "fails with a reason and stays for a one-at-a-time decision. Requires plan_review:approve.",
    authScopes: { hasPermission: "plan_review:approve" },
    args: {
      artifactIds: t.arg.stringList({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      return approveBulkSvc({
        artifactIds: args.artifactIds,
        actorId: ctx.auth.userId,
        actorRole: ctx.auth.role,
      });
    },
  }),
);

// ---------------------------------------------------------------------------
// Query: planReviewInbox — submitted rounds awaiting action (R2.3)
// ---------------------------------------------------------------------------

builder.queryField("planReviewInbox", (t) =>
  t.field({
    type: [ReviewAssignmentRef],
    description:
      "Submitted review rounds awaiting admin action (newest first); `feedback` is the text to " +
      "carry to Claude Desktop. Requires plan_review:assign (Principal/Office).",
    authScopes: { hasPermission: "plan_review:assign" },
    resolve: async (_root, _args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      return planReviewInboxSvc();
    },
  }),
);

// ---------------------------------------------------------------------------
// Query: planReviewThread — full round history for a plan's address (R2.4)
// ---------------------------------------------------------------------------

builder.queryField("planReviewThread", (t) =>
  t.field({
    type: [ReviewAssignmentRef],
    description:
      "The full review-round history for a plan (by any of its artifact versions), oldest→newest. " +
      "plan_review:assign holders see any thread; anyone else only threads they reviewed.",
    authScopes: { authenticated: true },
    args: {
      artifactId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      let thread: ReviewAssignmentDTO[];
      try {
        thread = await planReviewThreadSvc(args.artifactId);
      } catch (err) {
        return mapReviewError(err);
      }
      // Row-scope (R4): plan_review:assign sees all (PM, D-#790; was isAdminStaff); anyone
      // else only threads they participated in (SELF).
      if (!callerHasPermission(ctx.auth, "plan_review:assign")) {
        const isParticipant = thread.some((r) => r.reviewerId === ctx.auth!.userId);
        if (!isParticipant) throw new ForbiddenError();
      }
      return thread;
    },
  }),
);

// ---------------------------------------------------------------------------
// Bulk assign + Principal overviews (owner request — assign many plans to one
// reviewer in one click; see who has how many assigned).
// ---------------------------------------------------------------------------

const BulkAssignResultRef = builder.objectRef<BulkAssignResult>("BulkAssignResult");
BulkAssignResultRef.implement({
  fields: (t) => ({
    assignedCount: t.exposeInt("assignedCount"),
    failedCount: t.exposeInt("failedCount"),
    failures: t.field({
      type: ["String"],
      resolve: (r) => r.failures.map((f) => `${f.artifactId}: ${f.error}`),
    }),
  }),
});

builder.mutationField("assignPlanReviewBulk", (t) =>
  t.field({
    type: BulkAssignResultRef,
    description:
      "Assign MANY plans to ONE reviewer in a single call. Each plan supersedes its own open round; " +
      "per-plan failures are collected, not fatal. Requires plan_review:assign (Principal/Office).",
    authScopes: { hasPermission: "plan_review:assign" },
    args: {
      artifactIds: t.arg.stringList({ required: true }),
      reviewerId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      return assignBulkSvc({
        artifactIds: args.artifactIds,
        reviewerId: args.reviewerId,
        assignedBy: ctx.auth.userId,
        actorRole: ctx.auth.role,
      });
    },
  }),
);

const ReviewerLoadRef = builder.objectRef<ReviewerLoadDTO>("ReviewerLoad");
ReviewerLoadRef.implement({
  fields: (t) => ({
    reviewerId: t.exposeString("reviewerId"),
    reviewerName: t.exposeString("reviewerName"),
    assignedCount: t.exposeInt("assignedCount"),
    submittedCount: t.exposeInt("submittedCount"),
    openCount: t.exposeInt("openCount"),
  }),
});

builder.queryField("reviewerAssignmentLoad", (t) =>
  t.field({
    type: [ReviewerLoadRef],
    description:
      "Per-reviewer open review-round counts (assigned + submitted), busiest first. " +
      "Requires plan_review:assign (Principal/Office).",
    authScopes: { hasPermission: "plan_review:assign" },
    resolve: async (_root, _args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      return reviewerLoadSvc();
    },
  }),
);

const AssignablePlanRef = builder.objectRef<AssignablePlanDTO>("AssignablePlan");
AssignablePlanRef.implement({
  fields: (t) => ({
    artifactId: t.exposeString("artifactId"),
    docType: t.exposeString("docType"),
    subject: t.exposeString("subject"),
    classLevel: t.exposeInt("classLevel"),
    anchorWord: t.exposeString("anchorWord"),
    addressNumber: t.exposeString("addressNumber"),
    title: t.string({ nullable: true, resolve: (r) => r.title }),
    reviewStatus: t.exposeString("reviewStatus"),
    currentReviewerId: t.string({ nullable: true, resolve: (r) => r.currentReviewerId }),
    currentReviewerName: t.string({ nullable: true, resolve: (r) => r.currentReviewerName }),
    currentAssignmentId: t.string({ nullable: true, resolve: (r) => r.currentAssignmentId }),
    roundStatus: t.string({ nullable: true, resolve: (r) => r.roundStatus }),
    sessionIndex: t.int({ nullable: true, resolve: (r) => r.sessionIndex }),
    roundNumber: t.int({ nullable: true, resolve: (r) => r.roundNumber }),
    verdict: t.string({ nullable: true, resolve: (r) => r.verdict }),
    assignedAt: t.string({ nullable: true, resolve: (r) => r.assignedAt }),
    submittedAt: t.string({ nullable: true, resolve: (r) => r.submittedAt }),
  }),
});

builder.queryField("assignablePlans", (t) =>
  t.field({
    type: [AssignablePlanRef],
    description:
      "Current plans (chapter_plan/session_plan) with their open-round assignment state, for the " +
      "bulk-assign picker. Requires plan_review:assign (Principal/Office).",
    authScopes: { hasPermission: "plan_review:assign" },
    resolve: async (_root, _args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      return assignablePlansSvc();
    },
  }),
);

const AssignablePlansPageRef = builder.objectRef<AssignablePlansPage>("AssignablePlansPage");
AssignablePlansPageRef.implement({
  fields: (t) => ({
    rows: t.field({ type: [AssignablePlanRef], resolve: (p) => p.rows }),
    total: t.exposeInt("total"),
    page: t.exposeInt("page"),
    pageSize: t.exposeInt("pageSize"),
  }),
});

builder.queryField("assignablePlansPage", (t) =>
  t.field({
    type: AssignablePlansPageRef,
    description:
      "One page of the plan-review board — current plans filtered server-side (subject, class, type, " +
      "board state unassigned|awaiting|reviewed|signed, reviewer). Requires plan_review:assign.",
    authScopes: { hasPermission: "plan_review:assign" },
    args: {
      subject: t.arg.string({ required: false }),
      classLevel: t.arg.int({ required: false }),
      docType: t.arg.string({ required: false }),
      state: t.arg.string({ required: false }),
      reviewerId: t.arg.string({ required: false }),
      // D-#761: the assign screen's filters. Omitted = no filter (today's behaviour).
      reviewStatus: t.arg.string({ required: false }),
      unassignedOnly: t.arg.boolean({ required: false }),
      page: t.arg.int({ required: false }),
      pageSize: t.arg.int({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      return assignablePlansPageSvc(
        {
          subject: args.subject,
          classLevel: args.classLevel,
          docType: args.docType,
          state: args.state,
          reviewerId: args.reviewerId,
          reviewStatus: args.reviewStatus,
          unassignedOnly: args.unassignedOnly,
        },
        args.page ?? 1,
        args.pageSize ?? PLAN_BOARD_PAGE_SIZE,
      );
    },
  }),
);

// ---------------------------------------------------------------------------
// Plan-review board: change reviewer + bulk unassign (D-#704)
// ---------------------------------------------------------------------------

const PlanReviewMoveResultRef = builder.objectRef<PlanReviewMoveResult>("PlanReviewMoveResult");
PlanReviewMoveResultRef.implement({
  fields: (t) => ({
    moved: t.exposeInt("moved"),
    skippedCount: t.int({ resolve: (r) => r.skipped.length }),
    skipped: t.field({
      type: ["String"],
      resolve: (r) => r.skipped.map((s) => `${s.assignmentId}: ${s.reason}`),
    }),
  }),
});

builder.mutationField("movePlanReviews", (t) =>
  t.field({
    type: PlanReviewMoveResultRef,
    description:
      "Hand open plan-review rounds to another reviewer, in place. Only rounds with no verdict yet move; " +
      "a reviewed round is skipped (send it for a new round instead). Requires plan_review:assign.",
    authScopes: { hasPermission: "plan_review:assign" },
    args: {
      assignmentIds: t.arg.stringList({ required: true }),
      toReviewerId: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      try {
        return await movePlanReviewsSvc({
          assignmentIds: args.assignmentIds,
          toReviewerId: args.toReviewerId,
          actorId: ctx.auth.userId,
          actorRole: ctx.auth.role,
        });
      } catch (err) {
        return mapReviewError(err);
      }
    },
  }),
);

const PlanReviewCancelResultRef = builder.objectRef<PlanReviewCancelResult>("PlanReviewCancelResult");
PlanReviewCancelResultRef.implement({
  fields: (t) => ({
    cancelled: t.exposeInt("cancelled"),
    failedCount: t.int({ resolve: (r) => r.failures.length }),
    failures: t.field({
      type: ["String"],
      resolve: (r) => r.failures.map((f) => `${f.assignmentId}: ${f.error}`),
    }),
  }),
});

builder.mutationField("cancelPlanReviews", (t) =>
  t.field({
    type: PlanReviewCancelResultRef,
    description: "Unassign several open plan-review rounds at once. Requires plan_review:assign.",
    authScopes: { hasPermission: "plan_review:assign" },
    args: { assignmentIds: t.arg.stringList({ required: true }) },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      return cancelPlanReviewsSvc({
        assignmentIds: args.assignmentIds,
        actorId: ctx.auth.userId,
        actorRole: ctx.auth.role,
      });
    },
  }),
);

// ---------------------------------------------------------------------------
// Re-review notice: "you already reviewed an earlier version of this plan"
// ---------------------------------------------------------------------------

const PlanEarlierReviewRef = builder.objectRef<PlanEarlierReview>("PlanEarlierReview");
PlanEarlierReviewRef.implement({
  description:
    "The caller's own latest earlier round WITH a verdict on the same plan (another version), plus " +
    "the plan sections that changed since. Identity-plane; only ever the caller's own round.",
  fields: (t) => ({
    verdict: t.exposeString("verdict"),
    submittedAt: t.string({ nullable: true, resolve: (r) => r.submittedAt }),
    feedback: t.string({ nullable: true, description: "Short excerpt (<=200 chars).", resolve: (r) => r.feedback }),
    comparable: t.exposeBoolean("comparable", { description: "False when either version has no readable plan body." }),
    identical: t.exposeBoolean("identical", { description: "Comparable and no section differs." }),
    sections: t.exposeStringList("sections", { description: "Changed section names (Bangla), at most 6." }),
    moreCount: t.exposeInt("moreCount", { description: "Changed sections beyond `sections`." }),
  }),
});

builder.queryField("planEarlierReview", (t) =>
  t.field({
    type: PlanEarlierReviewRef,
    nullable: true,
    description:
      "For one of the caller's plan review rounds: the caller's latest earlier round with a verdict on the " +
      "same plan (different version) and what changed, or null. Requires plan_review:review.",
    authScopes: { hasPermission: "plan_review:review" },
    args: { assignmentId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      return planEarlierReviewFor(args.assignmentId, ctx.auth.userId);
    },
  }),
);
