/**
 * Question + stimulus query resolvers — J2.1–J2.4.
 *
 * Questions and stimuli are ContentArtifacts (docType=question|stimulus).
 * This module adds a question-specific query surface on top of the existing
 * ContentArtifact store — no separate collection, no data duplication.
 *
 * questions() — filtered list (J2.2); tag filters applied to envelopeJson.tags
 *               and envelopeJson.payload fields (stored in the artifact).
 * question()  — single question with full payload for preview (J2.3).
 * stimuli()   — filtered list of stimulus artifacts.
 *
 * Row-scope: assertCanRead enforced per-result for TEACHERs (J2.4 — supervisory
 * read passes naturally because canRead covers supervisory extent).
 */
import { builder } from "../../../schema";
import { ContentArtifact } from "../../content/models/ContentArtifact";
import { ForbiddenError } from "../../../middleware/authz";
import { buildContentScope, contentScopeAllows, contentScopeMongo } from "../../content/contentScope";
import {
  normalizeBanglaDigits,
  escapeRegex,
  orderQuestionCategories,
  orderQuestionChapters,
  applyMultiFilter,
  chapterMatchValues,
} from "../search";
import { loadPassages, passageFor, passageProblemOf } from "../../content/services/StimulusLookup";
import { reviewerMayReadArtifact } from "../../content/services/ReviewService";
import { applyQuestionOnlyGate, seesPublishedOnly } from "../publishGate";
import { QUESTION_CATEGORIES, callerHasPermission } from "@scd/shared";
import type { Types, FlattenMaps, FilterQuery } from "mongoose";
import type { IContentArtifact } from "../../content/models/ContentArtifact";
import { loCodeMongoFilterAliased, loCodesOf, questionTypeCodeOf } from "../../mastery/bank";
import { examPoolClause } from "../../mastery/examHold";

type LeanArtifact = FlattenMaps<IContentArtifact> & { _id: Types.ObjectId };

// ---------------------------------------------------------------------------
// Shared return shape: QuestionArtifact
// (Extends the base ContentArtifact shape with question-specific payload fields
//  exposed as structured fields for J2.2 filter chips + J2.3 preview.)
// ---------------------------------------------------------------------------

interface QuestionArtifactShape {
  _id: Types.ObjectId;
  id: string;
  docType: string;
  subject: string;
  classLevel: number;
  /** The full payload from envelopeJson.payload (question or stimulus payload). */
  payloadJson: string;
  /** Question-specific tag fields lifted from envelope tags + payload. */
  qid?: string | null;
  topicTag?: string | null;
  /** Mastery learning outcomes this question assesses (D-#785): lo_codes, else [topic_tag] when an LO code. */
  loCodes: string[];
  questionType?: string | null;
  /** Exercise family (D-#511) — payload lesson_ref. */
  category?: string | null;
  /** PR-G: the school question type (`lesson_ref` = QT-…) the question carries, else null. */
  qtCode?: string | null;
  paperRole?: string | null;
  bloomLevel?: string | null;
  difficulty?: string | null;
  marks?: number | null;
  curationTag: string;
  reviewStatus: string;
  /** The IMPORTANT mark (QR-9, D-#550) — visible to everyone who can see the question. */
  important: boolean;
  /** Set aside for the exam papers (PR-I, D-#1408) — visible to everyone who can see the question. */
  examPool: boolean;
  /** Soft-deleted (D-#548). Only ever true when the caller asked for `retired: true`. */
  retired: boolean;
  current: boolean;
  importedAt: Date;
  /** The passage the question is built on. A function: looked up (once per page) only when a caller asks for it. */
  passage?: () => Promise<{ title: string | null; text: string | null; problem: string | null }>;
}

const QuestionArtifactRef = builder.objectRef<QuestionArtifactShape>("QuestionArtifact");
QuestionArtifactRef.implement({
  description: "A question or stimulus artifact with full payload for preview/assembly.",
  fields: (t) => ({
    id: t.exposeString("id"),
    docType: t.exposeString("docType"),
    subject: t.exposeString("subject"),
    classLevel: t.exposeInt("classLevel"),
    /** Full payload serialised as JSON string — client deserialises for rich preview. */
    payloadJson: t.exposeString("payloadJson"),
    qid: t.string({ nullable: true, resolve: (q) => q.qid ?? null }),
    topicTag: t.string({ nullable: true, resolve: (q) => q.topicTag ?? null }),
    loCodes: t.stringList({ resolve: (q) => q.loCodes }),
    questionType: t.string({ nullable: true, resolve: (q) => q.questionType ?? null }),
    category: t.string({ nullable: true, resolve: (q) => q.category ?? null }),
    qtCode: t.string({ nullable: true, resolve: (q) => q.qtCode ?? null }),
    paperRole: t.string({ nullable: true, resolve: (q) => q.paperRole ?? null }),
    bloomLevel: t.string({ nullable: true, resolve: (q) => q.bloomLevel ?? null }),
    difficulty: t.string({ nullable: true, resolve: (q) => q.difficulty ?? null }),
    marks: t.float({ nullable: true, resolve: (q) => q.marks ?? null }),
    passageTitle: t.string({ nullable: true, resolve: async (q) => (await q.passage?.())?.title ?? null }),
    passageText: t.string({ nullable: true, resolve: async (q) => (await q.passage?.())?.text ?? null }),
    /** MISSING = the passage cannot be found or is empty; PICTURES = it has pictures the app cannot show. */
    passageProblem: t.string({ nullable: true, resolve: async (q) => (await q.passage?.())?.problem ?? null }),
    curationTag: t.exposeString("curationTag"),
    reviewStatus: t.exposeString("reviewStatus"),
    /** Marked important by a reviewer or the desk (QR-9, D-#550). Everyone sees it. */
    important: t.exposeBoolean("important"),
    /** Held for the exam papers (PR-I, D-#1408). Everyone sees the badge. */
    examPool: t.exposeBoolean("examPool"),
    /** Soft-deleted (D-#548) — the bank shows these only under the retired lens (D-#558). */
    retired: t.exposeBoolean("retired"),
    current: t.exposeBoolean("current"),
    importedAt: t.string({ resolve: (q) => q.importedAt.toISOString() }),
  }),
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function docToShape(doc: LeanArtifact): QuestionArtifactShape {
  const env = doc.envelopeJson as Record<string, unknown>;
  const tags = (env.tags ?? {}) as Record<string, unknown>;
  const payload = (env.payload ?? {}) as Record<string, unknown>;

  return {
    _id: doc._id,
    id: doc._id.toString(),
    docType: doc.docType,
    subject: doc.subject,
    classLevel: doc.classLevel,
    payloadJson: JSON.stringify(env.payload ?? {}),
    qid: (payload.qid as string | undefined) ?? null,
    topicTag: (tags.topic_tag as string | undefined) ?? null,
    loCodes: loCodesOf(tags, payload),
    questionType: (payload.question_type as string | undefined) ?? null,
    category: (payload.lesson_ref as string | undefined) ?? null,
    qtCode: questionTypeCodeOf(payload),
    paperRole: (payload.paper_role as string | undefined) ??
               (tags.paper_role as string | undefined) ?? null,
    bloomLevel: (payload.bloom_level as string | undefined) ??
                (tags.bloom_level as string | undefined) ?? null,
    difficulty: (payload.difficulty as string | undefined) ??
                (tags.difficulty as string | undefined) ?? null,
    marks: typeof payload.marks === "number" ? payload.marks : null,
    curationTag: doc.curationTag,
    reviewStatus: doc.reviewStatus,
    important: doc.importantAt != null,
    examPool: doc.examPoolAt != null,
    retired: doc.retiredAt != null,
    current: doc.current,
    importedAt: doc.importedAt,
  };
}

/** Question docs with their passages: ONE batched lookup for all of them, run on first use. */
function questionsToShapes(docs: LeanArtifact[]): QuestionArtifactShape[] {
  const payloadOf = (d: LeanArtifact) => ((d.envelopeJson as Record<string, unknown>).payload ?? {}) as Record<string, unknown>;
  let loading: ReturnType<typeof loadPassages> | null = null;
  const load = () => (loading ??= loadPassages(docs.map(payloadOf)));
  return docs.map((d) => ({
    ...docToShape(d),
    passage: async () => {
      const passages = await load();
      const { title, text } = passageFor(payloadOf(d), passages);
      return { title, text, problem: passageProblemOf(payloadOf(d), passages) };
    },
  }));
}

/** Apply TEACHER row-scope filter to a list of lean artifacts.
 *  Questions are (subject, classLevel) content — scoped via buildContentScope
 *  (teaching/proxy/supervisory grants), same as the content module (D-#257).
 *  Built once per request, then checked per artifact — no per-doc DB hit. */
async function applyScope(
  docs: LeanArtifact[],
  ctx: import("../../../context").AppContext,
): Promise<QuestionArtifactShape[]> {
  const scope = await buildContentScope(ctx, "question_bank:view_all");
  return docs
    .filter((doc) => contentScopeAllows(scope, doc.subject, doc.classLevel))
    .map(docToShape);
}

// ---------------------------------------------------------------------------
// Query: questions — J2.2 multi-tag filter
// ---------------------------------------------------------------------------

/** Everything the bank filter understands — shared by `questions`, `questionsCount` and the bulk hold. */
export interface QuestionFilterArgs {
  subject?: string | null;
  classLevel?: number | null;
  topicTag?: string | null;
  questionType?: string | null;
  topicTags?: string[] | null;
  loCodes?: string[] | null;
  questionTypes?: string[] | null;
  chapters?: number[] | null;
  category?: string | null;
  qtCode?: string | null;
  bloomLevel?: string | null;
  difficulty?: string | null;
  paperRole?: string | null;
  marksMin?: number | null;
  marksMax?: number | null;
  reviewStatus?: string | null;
  search?: string | null;
  retired?: boolean | null;
  important?: boolean | null;
  examPool?: string | null;
}

/**
 * The bank filter, built once. Returns the base filter plus the clauses to AND, or null when the
 * caller can read no content at all. The caller sets `filter.$and = ands` after adding its own
 * (the list adds a cursor).
 */
export async function buildQuestionsFilter(
  args: QuestionFilterArgs,
  ctx: import("../../../context").AppContext,
): Promise<{ filter: FilterQuery<IContentArtifact>; ands: FilterQuery<IContentArtifact>[] } | null> {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  const filter: FilterQuery<IContentArtifact> = {
    docType: "question",
    current: true,
  };
  if (args.subject) filter.subject = args.subject;
  if (args.classLevel != null) filter.classLevel = args.classLevel;
  if (args.reviewStatus) filter.reviewStatus = args.reviewStatus;

  // Retired questions (D-#548) are hidden from everyone by default — a soft delete that
  // still showed up in the bank would not be a delete. `retired: true` is the way back
  // in, so somebody with question_bank:delete can find one and restore it; for anyone else
  // the argument is ignored rather than refused, since it is not a permission boundary
  // so much as a view nobody else has a use for.
  const mayManage = callerHasPermission(ctx.auth, "question_bank:delete");
  filter.retiredAt = mayManage && args.retired === true ? { $ne: null } : null;

  // The important lens (D-#550). Not a permission boundary and not gated: a teacher
  // picking questions for a set is exactly who the mark is FOR.
  if (args.important === true) filter.importantAt = { $ne: null };
  else if (args.important === false) filter.importantAt = null;

  // Publish gate (Q3.1): a teacher sees ONLY published questions. Set last so an
  // explicit reviewStatus arg can never widen it back open.
  applyQuestionOnlyGate(filter as Record<string, unknown>, ctx.auth);

  // Tag-level filters stored in envelopeJson.tags or envelopeJson.payload.
  // Multi-select (D-#524): a non-empty list wins over the single-value arg for
  // that axis; an empty list is no constraint at all.
  applyMultiFilter(filter, "envelopeJson.tags.topic_tag", args.topicTags, args.topicTag);
  applyMultiFilter(filter, "envelopeJson.payload.question_type", args.questionTypes, args.questionType);
  // Chapter (D-#524) — the artifact's OWN address, not a tag. `address.number` is
  // Mixed on the model and older imports wrote it as a string, so both forms are
  // matched; filtering on the number alone would silently drop those rows.
  const chapters = (args.chapters ?? []).filter((c) => Number.isFinite(c));
  if (chapters.length > 0) {
    filter["address.number"] = { $in: chapterMatchValues(chapters) };
  }
  if (args.bloomLevel) filter["envelopeJson.tags.bloom_level"] = args.bloomLevel;
  if (args.difficulty) filter["envelopeJson.tags.difficulty"] = args.difficulty;
  if (args.paperRole) filter["envelopeJson.tags.paper_role"] = args.paperRole;
  // Category (D-#511) — the exercise family, carried in the payload's free-text
  // lesson_ref. Payload-side like question_type, because it is not an envelope tag.
  if (args.category) filter["envelopeJson.payload.lesson_ref"] = args.category;

  // Marks range filter on payload.marks
  if (args.marksMin != null || args.marksMax != null) {
    const marksFilter: Record<string, number> = {};
    if (args.marksMin != null) marksFilter.$gte = args.marksMin;
    if (args.marksMax != null) marksFilter.$lte = args.marksMax;
    filter["envelopeJson.payload.marks"] = marksFilter;
  }

  // Multiple $or clauses (content scope / search / cursor) must be ANDed —
  // a bare filter.$or would let a later clause clobber an earlier one.
  const ands: FilterQuery<IContentArtifact>[] = [];

  // Mastery LO filter (D-#785) — ANDed like every other $or clause.
  const loCodes = (args.loCodes ?? []).filter((c) => c.trim());
  if (loCodes.length > 0) ands.push((await loCodeMongoFilterAliased(loCodes)) as FilterQuery<IContentArtifact>);
  // PR-G: the school question type, from the payload's lesson_ref.
  if (args.qtCode) ands.push({ "envelopeJson.payload.lesson_ref": args.qtCode } as FilterQuery<IContentArtifact>);

  // Free-text search: question body as typed + digit-normalised qid.
  const rawSearch = args.search?.trim();
  if (rawSearch) {
    const textRe = new RegExp(escapeRegex(rawSearch), "i");
    const qidRe = new RegExp(escapeRegex(normalizeBanglaDigits(rawSearch)), "i");
    ands.push({
      $or: [
        { "envelopeJson.payload.question_text": textRe },
        { "envelopeJson.payload.qid": qidRe },
      ],
    });
  }

  // Held for exams (PR-I, D-#1408). Not gated: the badge and the filter are for every reader.
  const held = examPoolClause(args.examPool);
  if (held) Object.assign(filter, held);

  // Push TEACHER content-scope INTO the DB query so pagination is correct and we
  // don't load-then-filter every artifact (J2.4). question_bank:view_all → unrestricted.
  const scope = await buildContentScope(ctx, "question_bank:view_all");
  const scopeFilter = contentScopeMongo(scope);
  if (scopeFilter === null) return null; // caller has no readable content
  if (scopeFilter) ands.push({ $or: scopeFilter.$or });

  return { filter, ands };
}

builder.queryField("questions", (t) =>
  t.field({
    type: [QuestionArtifactRef],
    description: "Filter questions by any combination of tags (J2.2). TEACHER scope enforced (J2.4).",
    authScopes: { hasPermission: "question_bank:view" },
    args: {
      subject: t.arg.string({ required: false }),
      classLevel: t.arg.int({ required: false }),
      /** Single-value forms. KEPT: an installed app that has not taken the OTA
       *  still sends these, and dropping them would blank its bank (D-#524). */
      topicTag: t.arg.string({ required: false }),
      questionType: t.arg.string({ required: false }),
      /** Multi-select forms (D-#524). When a list is given it wins over the
       *  single-value arg of the same axis; an EMPTY list means "no constraint",
       *  never "match nothing" — clearing the last chip must widen, not blank. */
      topicTags: t.arg.stringList({ required: false }),
      /** Mastery learning outcomes (D-#785): matches the primary topic_tag OR any lo_codes entry. Empty = no constraint. */
      loCodes: t.arg.stringList({ required: false }),
      questionTypes: t.arg.stringList({ required: false }),
      /** Chapter numbers, from the artifact's own address (D-#524). */
      chapters: t.arg.intList({ required: false }),
      category: t.arg.string({ required: false }),
      /** PR-G: only questions carrying this school question type (QT-…). */
      qtCode: t.arg.string({ required: false }),
      bloomLevel: t.arg.string({ required: false }),
      difficulty: t.arg.string({ required: false }),
      paperRole: t.arg.string({ required: false }),
      marksMin: t.arg.float({ required: false }),
      marksMax: t.arg.float({ required: false }),
      reviewStatus: t.arg.string({ required: false }),
      /** Free-text search over question_text + qid. Bangla digits in the term
       *  are normalised to Latin for the qid match ("৪২" → matches HW-0042). */
      search: t.arg.string({ required: false }),
      /** Server-side pagination (default 40, cap 200) — the bank can be large. */
      limit: t.arg.int({ required: false }),
      offset: t.arg.int({ required: false }),
      /** Cursor: id of the last item of the previous page (sorted by
       *  importedAt desc, _id desc). When given, `offset` is ignored. An
       *  unknown/vanished id is silently ignored (falls back to page 1 —
       *  the client dedupes appended pages by id). */
      after: t.arg.string({ required: false }),
      /** Show the RETIRED questions instead of the live ones (D-#548) — the only way to
       *  find one in order to restore it. Honoured for question_bank:delete holders. */
      retired: t.arg.boolean({ required: false }),
      /**
       * Narrow to the questions somebody marked IMPORTANT (QR-9, D-#550), or to the normal
       * ones with `false`. Omitted is no constraint at all — the mark is a lens over the
       * bank, not a partition of it. Open to EVERY caller, teachers included: the mark is
       * visible to anyone who can see the question, so it must be filterable by them too.
       */
      important: t.arg.boolean({ required: false }),
      /**
       * Held-for-exams lens (PR-I, D-#1408): `only` = the held ones, `exclude` = the ones a
       * picker may give out, `any` (the default here — this is the bank list) = no constraint.
       * Open to every caller, like the badge it filters on.
       */
      examPool: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");

      const built = await buildQuestionsFilter(args, ctx);
      if (!built) return [];
      const { filter, ands } = built;

      // Cursor: strictly-before tuple matching the {importedAt:-1,_id:-1} sort.
      if (args.after) {
        const anchor = await ContentArtifact.findById(args.after)
          .select("importedAt")
          .lean();
        if (anchor) {
          ands.push({
            $or: [
              { importedAt: { $lt: anchor.importedAt } },
              { importedAt: anchor.importedAt, _id: { $lt: anchor._id } },
            ],
          });
        }
      }

      if (ands.length) filter.$and = ands;

      const limit = Math.min(Math.max(args.limit ?? 40, 1), 200);
      const offset = args.after ? 0 : Math.max(args.offset ?? 0, 0);
      const docs = (await ContentArtifact.find(filter)
        .sort({ importedAt: -1, _id: -1 })
        .skip(offset)
        .limit(limit)
        .lean()) as LeanArtifact[];
      return questionsToShapes(docs);
    },
  }),
);

// ---------------------------------------------------------------------------
// The bank filter as an input, and the count of what it matches (PR-I, D-#1408)
// ---------------------------------------------------------------------------

/** The `questions` filter axes as one input — what "the current filter" means for a bulk action. */
export const QuestionFilterInput = builder.inputType("QuestionFilterInput", {
  fields: (t) => ({
    subject: t.string({ required: false }),
    classLevel: t.int({ required: false }),
    topicTag: t.string({ required: false }),
    questionType: t.string({ required: false }),
    topicTags: t.stringList({ required: false }),
    loCodes: t.stringList({ required: false }),
    questionTypes: t.stringList({ required: false }),
    chapters: t.intList({ required: false }),
    category: t.string({ required: false }),
    qtCode: t.string({ required: false }),
    bloomLevel: t.string({ required: false }),
    difficulty: t.string({ required: false }),
    paperRole: t.string({ required: false }),
    marksMin: t.float({ required: false }),
    marksMax: t.float({ required: false }),
    reviewStatus: t.string({ required: false }),
    search: t.string({ required: false }),
    retired: t.boolean({ required: false }),
    important: t.boolean({ required: false }),
    examPool: t.string({ required: false }),
  }),
});

/** How many questions the filter matches (readable by the caller) — the number shown before a bulk action. */
export async function countQuestionsByFilter(
  args: QuestionFilterArgs,
  ctx: import("../../../context").AppContext,
): Promise<number> {
  const built = await buildQuestionsFilter(args, ctx);
  if (!built) return 0;
  const { filter, ands } = built;
  if (ands.length) filter.$and = ands;
  return ContentArtifact.countDocuments(filter);
}

builder.queryField("questionsCount", (t) =>
  t.int({
    description: "How many questions the bank filter matches (PR-I) — the count shown before a bulk action.",
    authScopes: { hasPermission: "question_bank:view" },
    args: { filter: t.arg({ type: QuestionFilterInput, required: true }) },
    resolve: async (_root, args, ctx) => countQuestionsByFilter(args.filter, ctx),
  }),
);

// ---------------------------------------------------------------------------
// Query: question — single with full payload (J2.3)
// ---------------------------------------------------------------------------

builder.queryField("question", (t) =>
  t.field({
    type: QuestionArtifactRef,
    nullable: true,
    description: "Fetch a single question artifact by id with full payload (J2.3).",
    authScopes: { hasPermission: "question_bank:view" },
    args: {
      id: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      const doc = await ContentArtifact.findById(args.id).lean() as LeanArtifact | null;
      if (!doc || doc.docType !== "question") return null;
      const scope = await buildContentScope(ctx, "question_bank:view_all");
      if (!contentScopeAllows(scope, doc.subject, doc.classLevel)) throw new ForbiddenError();
      // Publish gate (Q3.2) — with ONE exception: the assigned reviewer must be able to read
      // exactly the unpublished question they were asked to review. That override is
      // read-only and artifact-scoped; it grants no right to select it into a set (Q5.3).
      if (seesPublishedOnly(ctx.auth) && doc.reviewStatus !== "gold") {
        const isReviewer =
          callerHasPermission(ctx.auth, "question_review:review") &&
          (await reviewerMayReadArtifact(ctx.auth.userId, doc._id));
        if (!isReviewer) return null;
      }
      return questionsToShapes([doc])[0];
    },
  }),
);

// ---------------------------------------------------------------------------
// Query: questionTopicTags — distinct topic tags for the FilterSheet (F4)
// ---------------------------------------------------------------------------

builder.queryField("questionTopicTags", (t) =>
  t.field({
    type: ["String"],
    description:
      "Distinct topic_tag values across readable questions — feeds the bank's topic filter. " +
      "Optionally narrowed by subject/classLevel. TEACHER content scope enforced.",
    authScopes: { hasPermission: "question_bank:view" },
    args: {
      subject: t.arg.string({ required: false }),
      classLevel: t.arg.int({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");

      const filter: FilterQuery<IContentArtifact> = { docType: "question", current: true, retiredAt: null };
      if (args.subject) filter.subject = args.subject;
      if (args.classLevel != null) filter.classLevel = args.classLevel;
      // An unpublished question must not leak its topic into the filter chips (Q3.1).
      applyQuestionOnlyGate(filter as Record<string, unknown>, ctx.auth);

      const scope = await buildContentScope(ctx, "question_bank:view_all");
      const scopeFilter = contentScopeMongo(scope);
      if (scopeFilter === null) return [];
      if (scopeFilter) filter.$or = scopeFilter.$or;

      const tags = (await ContentArtifact.distinct(
        "envelopeJson.tags.topic_tag",
        filter,
      )) as unknown[];
      return tags
        .filter((tag): tag is string => typeof tag === "string" && tag.trim() !== "")
        .sort((a, b) => a.localeCompare(b, "bn"));
    },
  }),
);

// ---------------------------------------------------------------------------
// Query: questionCategories — distinct exercise families for the FilterSheet (D-#511)
// ---------------------------------------------------------------------------

builder.queryField("questionCategories", (t) =>
  t.field({
    type: ["String"],
    description:
      "Distinct question CATEGORY codes (payload lesson_ref) across readable questions — " +
      "feeds the bank's category filter. Optionally narrowed by subject/classLevel. " +
      "Returns [] where the chosen slice carries no categories, which is how the client " +
      "knows not to render the group at all. TEACHER content scope enforced.",
    authScopes: { hasPermission: "question_bank:view" },
    args: {
      subject: t.arg.string({ required: false }),
      classLevel: t.arg.int({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");

      const filter: FilterQuery<IContentArtifact> = { docType: "question", current: true, retiredAt: null };
      if (args.subject) filter.subject = args.subject;
      if (args.classLevel != null) filter.classLevel = args.classLevel;
      // An unpublished question must not leak its category into the filter chips (Q3.1).
      applyQuestionOnlyGate(filter as Record<string, unknown>, ctx.auth);

      const scope = await buildContentScope(ctx, "question_bank:view_all");
      const scopeFilter = contentScopeMongo(scope);
      if (scopeFilter === null) return [];
      if (scopeFilter) filter.$or = scopeFilter.$or;

      const codes = (await ContentArtifact.distinct(
        "envelopeJson.payload.lesson_ref",
        filter,
      )) as unknown[];
      return orderQuestionCategories(codes, QUESTION_CATEGORIES);
    },
  }),
);

// ---------------------------------------------------------------------------
// Query: questionChapters — distinct chapter numbers for the FilterSheet (D-#524)
// ---------------------------------------------------------------------------

builder.queryField("questionChapters", (t) =>
  t.field({
    type: ["Int"],
    description:
      "Distinct chapter numbers (the artifact's address.number) across readable questions, " +
      "ascending. Optionally narrowed by subject/classLevel. Feeds the bank's chapter filter; " +
      "an empty result is how the client knows not to render the group. TEACHER scope enforced.",
    authScopes: { hasPermission: "question_bank:view" },
    args: {
      subject: t.arg.string({ required: false }),
      classLevel: t.arg.int({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");

      const filter: FilterQuery<IContentArtifact> = { docType: "question", current: true, retiredAt: null };
      if (args.subject) filter.subject = args.subject;
      if (args.classLevel != null) filter.classLevel = args.classLevel;
      // An unpublished question must not leak its chapter into the filter chips (Q3.1).
      applyQuestionOnlyGate(filter as Record<string, unknown>, ctx.auth);

      const scope = await buildContentScope(ctx, "question_bank:view_all");
      const scopeFilter = contentScopeMongo(scope);
      if (scopeFilter === null) return [];
      if (scopeFilter) filter.$or = scopeFilter.$or;

      const raw = (await ContentArtifact.distinct("address.number", filter)) as unknown[];
      return orderQuestionChapters(raw);
    },
  }),
);

// ---------------------------------------------------------------------------
// Query: stimuli — filtered list of stimulus artifacts
// ---------------------------------------------------------------------------

builder.queryField("stimuli", (t) =>
  t.field({
    type: [QuestionArtifactRef],
    description: "Browse stimulus artifacts (shared passages/poems/audio-scripts).",
    // DELIBERATELY NOT publish-gated (D-#508 §5a). A question payload carries a
    // `stimulus_ref` that must resolve to a stored stimulus; gating stimuli on reviewStatus
    // would render a PUBLISHED question without its passage whenever the shared stimulus was
    // still `draft` — a silent failure landing on a paper in a child's hand. Stimuli are
    // supporting material, not assessable content. A test asserts this exemption; do not
    // "tidy" it into line with questions().
    authScopes: { hasPermission: "question_bank:view" },
    args: {
      subject: t.arg.string({ required: false }),
      classLevel: t.arg.int({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");

      const filter: FilterQuery<IContentArtifact> = { docType: "stimulus", current: true };
      if (args.subject) filter.subject = args.subject;
      if (args.classLevel != null) filter.classLevel = args.classLevel;

      const docs = await ContentArtifact.find(filter).lean() as LeanArtifact[];
      return applyScope(docs, ctx);
    },
  }),
);
