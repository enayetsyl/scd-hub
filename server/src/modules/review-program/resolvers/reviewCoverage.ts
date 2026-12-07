/**
 * `reviewCoverage` - "বই অনুযায়ী পর্যালোচনা" (owner, 2 Dec 2026, .claude/plans/review-rotation.md).
 * Per book and chapter: how many plans and questions are reviewed, in review, or not started.
 * Requires review_program:supervise OR plan_review:review OR question_review:review (an aggregate of the
 * school's own content plus staff names; operational plane, no student data, ADR-005).
 */
import { builder } from "../../../schema";
import {
  reviewCoverage,
  type CoverageBook,
  type CoverageChapter,
  type CoverageChapterStates,
  type CoverageCounts,
  type ReviewCoverage,
} from "../services/ReviewCoverageService";

const CountsRef = builder.objectRef<CoverageCounts>("ReviewCoverageCounts");
CountsRef.implement({
  fields: (t) => ({
    total: t.exposeInt("total"),
    reviewed: t.exposeInt("reviewed"),
    inReview: t.exposeInt("inReview"),
    notStarted: t.exposeInt("notStarted"),
  }),
});

const StatesRef = builder.objectRef<CoverageChapterStates>("ReviewCoverageChapterStates");
StatesRef.implement({
  fields: (t) => ({
    done: t.exposeInt("done"),
    inReview: t.exposeInt("inReview"),
    partly: t.exposeInt("partly"),
    notStarted: t.exposeInt("notStarted"),
  }),
});

const ChapterRef = builder.objectRef<CoverageChapter>("ReviewCoverageChapter");
ChapterRef.implement({
  fields: (t) => ({
    number: t.exposeString("number"),
    position: t.exposeInt("position"),
    round: t.int({ nullable: true, resolve: (c) => c.round }),
    plans: t.field({ type: CountsRef, resolve: (c) => c.plans }),
    chapterPlans: t.field({ type: CountsRef, description: "Chapter plans only (D-#1710).", resolve: (c) => c.chapterPlans }),
    sessionPlans: t.field({ type: CountsRef, description: "Session plans only (D-#1710).", resolve: (c) => c.sessionPlans }),
    questions: t.field({ type: CountsRef, resolve: (c) => c.questions }),
    state: t.exposeString("state", { description: "DONE | IN_REVIEW | PARTLY | NOT_STARTED" }),
    reviewerNames: t.field({ type: ["String"], resolve: (c) => c.reviewerNames }),
  }),
});

const BookRef = builder.objectRef<CoverageBook>("ReviewCoverageBook");
BookRef.implement({
  fields: (t) => ({
    key: t.exposeString("key"),
    subject: t.exposeString("subject"),
    classLevel: t.exposeInt("classLevel"),
    anchorWord: t.exposeString("anchorWord"),
    labelBn: t.exposeString("labelBn"),
    plans: t.field({ type: CountsRef, resolve: (b) => b.plans }),
    chapterPlans: t.field({ type: CountsRef, description: "Chapter plans only (D-#1710).", resolve: (b) => b.chapterPlans }),
    sessionPlans: t.field({ type: CountsRef, description: "Session plans only (D-#1710).", resolve: (b) => b.sessionPlans }),
    questions: t.field({ type: CountsRef, resolve: (b) => b.questions }),
    chapterStates: t.field({ type: StatesRef, resolve: (b) => b.chapterStates }),
    chapters: t.field({ type: [ChapterRef], resolve: (b) => b.chapters }),
  }),
});

const CoverageRef = builder.objectRef<ReviewCoverage>("ReviewCoverage");
CoverageRef.implement({
  fields: (t) => ({
    rotationChapters: t.exposeInt("rotationChapters"),
    currentRound: t.int({ nullable: true, resolve: (c) => c.currentRound }),
    books: t.field({ type: [BookRef], resolve: (c) => c.books }),
    chapterStates: t.field({ type: StatesRef, resolve: (c) => c.chapterStates }),
    plans: t.field({ type: CountsRef, resolve: (c) => c.plans }),
    chapterPlans: t.field({ type: CountsRef, description: "Chapter plans only (D-#1710).", resolve: (c) => c.chapterPlans }),
    sessionPlans: t.field({ type: CountsRef, description: "Session plans only (D-#1710).", resolve: (c) => c.sessionPlans }),
    questions: t.field({ type: CountsRef, resolve: (c) => c.questions }),
  }),
});

builder.queryField("reviewCoverage", (t) =>
  t.field({
    type: CoverageRef,
    description:
      "Review coverage per book and chapter (plans and questions: reviewed / in review / not started) plus the rotation setting. " +
      "Requires review_program:supervise, plan_review:review or question_review:review.",
    authScopes: { hasAnyPermission: ["review_program:supervise", "plan_review:review", "question_review:review"] },
    resolve: async () => reviewCoverage(),
  }),
);
