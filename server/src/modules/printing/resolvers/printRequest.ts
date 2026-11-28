/**
 * Print-request resolvers (PQ-1, D-#281).
 *
 * RBAC — PM catalogue actions (D-#790..#801; were tracker:write / roster:manage):
 *   printing:create   (TEACHER) — file a request; cancel/tag/reprint your OWN; own history.
 *   printing:view_all (Office/Principal) — read every bucket, the counts, anyone's history.
 *   printing:process  (Office/Principal) — mark printed, mark delivered, cancel/tag/reprint
 *                     ANY job.
 * A teacher reads only their own requests. All identity-plane; no corpus path.
 */
import { builder } from "../../../schema";
import { ForbiddenError } from "../../../middleware/authz";
import { callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { User } from "../../foundation/models/User";
import { StoredFile } from "../../platform/models/StoredFile";
import { Class } from "../../foundation/models/Class";
import { Section } from "../../foundation/models/Section";
import { classPresenceForDate, sectionPresenceForDate } from "../../attendance/services/AttendanceReportService";
import { dateKeyOf } from "../../attendance/dates";
import {
  countingSectionIdOf,
  presentCountFrom,
  createPrintRequest,
  markPrinted,
  adjustPrintCopies,
  setPrintEnvelope,
  markDelivered,
  cancelPrintRequest,
  printQueue,
  myPrintRequests,
  myPrintRequestsPage,
  printRequestById,
  printQueueCounts,
  printHistory,
  printHistoryPage,
  printHistoryFacets,
  reprintPrintRequest,
  tagPrintRequests,
  suggestTagFor,
  type PrintHistoryRow,
  type PrintHistoryFacets,
  type PrintTagSuggestion,
} from "../services/PrintRequestService";
import { pageRef } from "../../../pageRef";
import type { IPrintRequest } from "../models/PrintRequest";
import { currentYearFilter } from "../../foundation/services/currentYear";

// ---------------------------------------------------------------------------
// Gates
// ---------------------------------------------------------------------------

/** The print operator may act on ANY job (printing:process; was roster:manage). */
const canProcess = (ctx: AppContext): boolean =>
  ctx.auth !== null && callerHasPermission(ctx.auth, "printing:process");
/** The print operator may READ every job (printing:view_all; was roster:manage). */
const canViewAll = (ctx: AppContext): boolean =>
  ctx.auth !== null && callerHasPermission(ctx.auth, "printing:view_all");

/** Cancel/tag/reprint: any job with printing:process; otherwise the caller's own, for
 *  someone who can request at all (printing:create). Returns "acts on any job". */
function assertProcessOrCreate(ctx: AppContext, message: string): boolean {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  const office = canProcess(ctx);
  if (!office && !callerHasPermission(ctx.auth, "printing:create")) throw new ForbiddenError(message);
  return office;
}

// ---------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------

/** An attached file, NAMED — the Office must be able to open EVERY file on a job, not
 *  just the first (live-testing find: a teacher attached a PDF + an image and only the
 *  image was reachable). */
interface PrintFileView {
  id: string;
  name: string;
  mime: string;
}

interface PrintRequestView {
  doc: IPrintRequest;
  requesterName: string | null;
  files: PrintFileView[];
  /** D-#294 (CLASS_PRESENT jobs): the resolved copy count for the USE day, or null
   *  while that day's attendance is pending; the class level for display. */
  effectiveCopies: number | null;
  copiesPending: boolean;
  copiesClassLevel: number | null;
  /** The section the count is for when it is narrower than the class (`countingSectionIdOf`). */
  copiesSectionNameBn: string | null;
  /** D-#362: the level of the job's OWN class (`classId`) — the history sorts by it. */
  classLevel: number | null;
  /** D-#459: the job's section label, for display next to classLevel. */
  sectionNameBn: string | null;
}

const PrintFileRef = builder.objectRef<PrintFileView>("PrintFile");
PrintFileRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    name: t.exposeString("name"),
    mime: t.exposeString("mime"),
  }),
});

interface CopiesChangeView {
  from: number;
  to: number;
  reason: string;
  at: string;
}
const CopiesChangeRef = builder.objectRef<CopiesChangeView>("PrintCopiesChange");
CopiesChangeRef.implement({
  description: "One change the Office made to a job's copy count (EF-5) — the reason is mandatory.",
  fields: (t) => ({
    from: t.exposeInt("from"),
    to: t.exposeInt("to"),
    reason: t.exposeString("reason"),
    at: t.exposeString("at"),
  }),
});

const PrintRequestRef = builder.objectRef<PrintRequestView>("PrintRequest");
PrintRequestRef.implement({
  description:
    "One job in the Office print queue (D-#281). `sourceType` selects exactly one of " +
    "setId / contentArtifactId / fileIds / linkUrl. Statuses: REQUESTED → PRINTED → DELIVERED (+ CANCELLED).",
  fields: (t) => ({
    id: t.string({ resolve: (v) => v.doc._id.toString() }),
    title: t.string({ resolve: (v) => v.doc.title }),
    purpose: t.string({ resolve: (v) => v.doc.purpose }),
    sourceType: t.string({ resolve: (v) => v.doc.sourceType }),
    setId: t.string({ nullable: true, resolve: (v) => v.doc.setId?.toString() ?? null }),
    contentArtifactId: t.string({
      nullable: true,
      resolve: (v) => v.doc.contentArtifactId?.toString() ?? null,
    }),
    fileIds: t.stringList({ resolve: (v) => (v.doc.fileIds ?? []).map((f) => f.toString()) }),
    /** Every attached file, named — the Office opens each one individually. */
    files: t.field({ type: [PrintFileRef], resolve: (v) => v.files }),
    linkUrl: t.string({ nullable: true, resolve: (v) => v.doc.linkUrl ?? null }),
    /** AL-4: the class homework / assignment paper for a MASTERY_PAPER job (open /pdf/mastery-homework/:id). */
    masteryPaperId: t.string({ nullable: true, resolve: (v) => v.doc.masteryPaperId?.toString() ?? null }),
    /** EF-5: the FINAL exam paper for an EXAM_PAPER job (open /pdf/exam-paper/:id). */
    examPaperDraftId: t.string({ nullable: true, resolve: (v) => v.doc.examPaperDraftId?.toString() ?? null }),
    /** EF-5: the exam paper was reopened after this job printed — the printed copies are stale. */
    examPaperStale: t.boolean({ resolve: (v) => v.doc.examPaperStale === true }),
    /** EF-5: every change the Office made to the copy count, oldest first. */
    copiesChanges: t.field({
      type: [CopiesChangeRef],
      resolve: (v) => (v.doc.copiesChanges ?? []).map((c) => ({ from: c.from, to: c.to, reason: c.reason, at: new Date(c.at).toISOString() })),
    }),
    envelopeName: t.string({ nullable: true, resolve: (v) => v.doc.envelopeName ?? null }),
    storageLocation: t.string({ nullable: true, resolve: (v) => v.doc.storageLocation ?? null }),
    colour: t.string({ resolve: (v) => v.doc.colour }),
    sides: t.string({ resolve: (v) => v.doc.sides }),
    copies: t.int({ resolve: (v) => v.doc.copies }),
    copiesMode: t.string({ resolve: (v) => v.doc.copiesMode ?? "FIXED" }),
    copiesClassId: t.string({ nullable: true, resolve: (v) => v.doc.copiesClassId?.toString() ?? null }),
    copiesClassLevel: t.int({ nullable: true, resolve: (v) => v.copiesClassLevel }),
    /** CLASS_PRESENT jobs counting ONE section of the class: that section's label. */
    copiesSectionNameBn: t.string({ nullable: true, resolve: (v) => v.copiesSectionNameBn }),
    /** Resolved count for CLASS_PRESENT jobs (use-day attendance); equals `copies` otherwise. */
    effectiveCopies: t.int({ nullable: true, resolve: (v) => v.effectiveCopies }),
    /** True while the use day's attendance is pending — the Office may print with a manual count. */
    copiesPending: t.boolean({ resolve: (v) => v.copiesPending }),
    neededByKey: t.string({ nullable: true, resolve: (v) => v.doc.neededByKey ?? null }),
    // D-#362: the job's own class/section, so the history can group and label by class.
    classId: t.string({ nullable: true, resolve: (v) => v.doc.classId?.toString() ?? null }),
    classLevel: t.int({ nullable: true, resolve: (v) => v.classLevel }),
    sectionId: t.string({ nullable: true, resolve: (v) => v.doc.sectionId?.toString() ?? null }),
    sectionNameBn: t.string({ nullable: true, resolve: (v) => v.sectionNameBn }),
    subject: t.string({ nullable: true, resolve: (v) => v.doc.subject ?? null }),
    /** PQ-5: the class test this job prints the paper for, when it has one. The queue
     *  warns before cancelling such a job — cancelling it RETIRES the exam too, which
     *  takes mark entry away from the teacher (D-#628). */
    classTestId: t.string({ nullable: true, resolve: (v) => v.doc.classTestId?.toString() ?? null }),
    notes: t.string({ nullable: true, resolve: (v) => v.doc.notes ?? null }),
    status: t.string({ resolve: (v) => v.doc.status }),
    requestedBy: t.string({ resolve: (v) => v.doc.requestedBy.toString() }),
    requesterName: t.string({ nullable: true, resolve: (v) => v.requesterName }),
    requestedAt: t.string({ resolve: (v) => new Date(v.doc.requestedAt).toISOString() }),
    printedAt: t.string({ nullable: true, resolve: (v) => (v.doc.printedAt ? new Date(v.doc.printedAt).toISOString() : null) }),
    deliveredAt: t.string({
      nullable: true,
      resolve: (v) => (v.doc.deliveredAt ? new Date(v.doc.deliveredAt).toISOString() : null),
    }),
    cancelReason: t.string({ nullable: true, resolve: (v) => v.doc.cancelReason ?? null }),
  }),
});

/** Attach requester + file names in ONE batched load each — the queue is a list view.
 *  D-#294: CLASS_PRESENT rows additionally resolve their copy count from the USE day's
 *  attendance — one `classPresenceForDate` call per DISTINCT use day in the list. */
async function decorate(docs: IPrintRequest[]): Promise<PrintRequestView[]> {
  if (docs.length === 0) return [];
  const ids = [...new Set(docs.map((d) => d.requestedBy.toString()))];
  const users = await User.find({ _id: { $in: ids } }).select("name").lean();
  const nameById = new Map(users.map((u) => [u._id.toString(), u.name]));

  const fileIds = [...new Set(docs.flatMap((d) => (d.fileIds ?? []).map((f) => f.toString())))];
  const files = fileIds.length
    ? await StoredFile.find({ _id: { $in: fileIds } }).select("originalName mime").lean()
    : [];
  const fileById = new Map(files.map((f) => [f._id.toString(), f]));

  // D-#294: per-class-present copy resolution, batched per distinct use day.
  // The class lookup covers BOTH `copiesClassId` (the count's class) and `classId` (the
  // job's own class, which the D-#362 history labels and sorts by) in one query.
  const cpDocs = docs.filter((d) => d.copiesMode === "CLASS_PRESENT");
  const classIds = [
    ...new Set(
      [
        ...cpDocs.map((d) => d.copiesClassId?.toString()),
        ...docs.map((d) => d.classId?.toString()),
      ].filter(Boolean),
    ),
  ] as string[];
  const classes = classIds.length
    ? await Class.find({ _id: { $in: classIds } }).select("level").lean()
    : [];
  const levelOf = new Map(classes.map((c) => [c._id.toString(), c.level]));

  // D-#459: section labels, batched — only the jobs that carry one (mostly ASSIGNMENT).
  const sectionIds = [...new Set(docs.map((d) => d.sectionId?.toString()).filter(Boolean))] as string[];
  const sections = sectionIds.length
    ? await Section.find({ _id: { $in: sectionIds } }).select("nameBn").lean()
    : [];
  const sectionNameById = new Map(sections.map((s) => [s._id.toString(), s.nameBn]));

  const todayKey = dateKeyOf(new Date());
  const useKeys = [
    ...new Set(
      cpDocs
        .filter((d) => d.status === "REQUESTED" && d.neededByKey && d.neededByKey <= todayKey)
        .map((d) => d.neededByKey!),
    ),
  ];
  const presenceByDay = new Map(
    await Promise.all(
      useKeys.map(async (key) => [key, await classPresenceForDate(key)] as const),
    ),
  );
  // Section roll-ups only for the use days that have a job counting one section.
  const sectionKeys = useKeys.filter((key) =>
    cpDocs.some((d) => d.neededByKey === key && countingSectionIdOf(d)),
  );
  const sectionPresenceByDay = new Map(
    await Promise.all(
      sectionKeys.map(async (key) => [key, await sectionPresenceForDate(key)] as const),
    ),
  );

  return docs.map((doc) => {
    let effectiveCopies: number | null = doc.copies;
    let copiesPending = false;
    if (doc.copiesMode === "CLASS_PRESENT" && doc.status === "REQUESTED") {
      const key = doc.neededByKey;
      const resolved = key && presenceByDay.has(key)
        ? presentCountFrom(doc, presenceByDay.get(key)!, sectionPresenceByDay.get(key) ?? [])
        : { copies: null, pending: true }; // future use day, or no use day
      effectiveCopies = resolved.copies;
      copiesPending = resolved.pending; // pending also while attendance isn't fully marked
    }
    const countingSectionId = doc.copiesMode === "CLASS_PRESENT" ? countingSectionIdOf(doc) : null;
    return {
      doc,
      requesterName: nameById.get(doc.requestedBy.toString()) ?? null,
      files: (doc.fileIds ?? []).map((f) => {
        const id = f.toString();
        const found = fileById.get(id);
        // A vanished file still lists, so the Office sees the job is incomplete.
        return { id, name: found?.originalName ?? "file", mime: found?.mime ?? "" };
      }),
      effectiveCopies,
      copiesPending,
      copiesClassLevel: doc.copiesClassId ? (levelOf.get(doc.copiesClassId.toString()) ?? null) : null,
      copiesSectionNameBn: countingSectionId ? (sectionNameById.get(countingSectionId) ?? null) : null,
      classLevel: doc.classId ? (levelOf.get(doc.classId.toString()) ?? null) : null,
      sectionNameBn: doc.sectionId ? (sectionNameById.get(doc.sectionId.toString()) ?? null) : null,
    };
  });
}

const decorateOne = async (doc: IPrintRequest): Promise<PrintRequestView> => (await decorate([doc]))[0];

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

builder.mutationField("createPrintRequest", (t) =>
  t.field({
    type: PrintRequestRef,
    description:
      "File a print request (PQ-1). Exactly one source: setId | contentArtifactId | fileIds | linkUrl | masteryPaperId. " +
      "Born REQUESTED, audited. Requires printing:create.",
    authScopes: { hasPermission: "printing:create" },
    args: {
      title: t.arg.string({ required: true }),
      purpose: t.arg.string({ required: true }),
      sourceType: t.arg.string({ required: true }),
      setId: t.arg.string({ required: false }),
      contentArtifactId: t.arg.string({ required: false }),
      fileIds: t.arg.stringList({ required: false }),
      linkUrl: t.arg.string({ required: false }),
      masteryPaperId: t.arg.string({ required: false, description: "AL-4: a class homework / assignment paper (sourceType MASTERY_PAPER); locks its items." }),
      // MANDATORY on a teacher's request (live-testing requirement) — the Office cannot
      // start a job without knowing how to print it, how many, and by when.
      colour: t.arg.string({ required: true }),
      sides: t.arg.string({ required: true }),
      copies: t.arg.int({ required: true }),
      // D-#294: FIXED (default) | CLASS_PRESENT (+ the class whose present count prints).
      copiesMode: t.arg.string({ required: false }),
      copiesClassId: t.arg.string({ required: false }),
      neededByKey: t.arg.string({ required: true }),
      classId: t.arg.string({ required: false }),
      sectionId: t.arg.string({ required: false }),
      subject: t.arg.string({ required: false }),
      notes: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      // AL-4: the paper's row rule (the subject teacher, today's substitute, or mastery:edit_all) — then the same queue.
      if (args.sourceType === "MASTERY_PAPER" && args.masteryPaperId) {
        const { assertMayWorkPaperId } = await import("../../mastery/services/MasteryWorkService");
        await assertMayWorkPaperId(args.masteryPaperId, ctx.auth as never);
      }
      const doc = await createPrintRequest({ ...args, requestedBy: ctx.auth!.userId });
      return decorateOne(doc);
    },
  }),
);

builder.mutationField("markPrintRequestPrinted", (t) =>
  t.field({
    type: PrintRequestRef,
    description:
      "REQUESTED → PRINTED. Office/Principal (printing:process). Audited. For a CLASS_PRESENT " +
      "job the count finalizes from the use day's attendance — or from `copies` (manual) " +
      "while that attendance is pending (D-#294).",
    authScopes: { hasPermission: "printing:process" },
    args: {
      id: t.arg.string({ required: true }),
      /** Manual count for a CLASS_PRESENT job whose use-day attendance is pending. */
      copies: t.arg.int({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      return decorateOne(await markPrinted(args.id, ctx.auth!.userId, args.copies));
    },
  }),
);

builder.mutationField("adjustPrintCopies", (t) =>
  t.field({
    type: PrintRequestRef,
    description:
      "EF-5: change a REQUESTED job's copy count (an exam job starts at the class's enrolled count). " +
      "A reason is required and the change is kept on the job. Office/Principal (printing:process). Audited.",
    authScopes: { hasPermission: "printing:process" },
    args: {
      id: t.arg.string({ required: true }),
      copies: t.arg.int({ required: true }),
      reason: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => decorateOne(await adjustPrintCopies(args.id, ctx.auth!.userId, args.copies, args.reason)),
  }),
);

builder.mutationField("setPrintEnvelope", (t) =>
  t.field({
    type: PrintRequestRef,
    description:
      "EF-5: record the envelope name and where it is kept for a job (blank clears). Office/Principal (printing:process). Audited.",
    authScopes: { hasPermission: "printing:process" },
    args: {
      id: t.arg.string({ required: true }),
      envelopeName: t.arg.string({ required: false }),
      storageLocation: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) =>
      decorateOne(await setPrintEnvelope(args.id, ctx.auth!.userId, args.envelopeName, args.storageLocation)),
  }),
);

builder.mutationField("markPrintRequestDelivered", (t) =>
  t.field({
    type: PrintRequestRef,
    description:
      "PRINTED → DELIVERED — the Office handed the job back to the requesting teacher. " +
      "Office/Principal (printing:process). Audited; the requester is notified (PQ-5).",
    authScopes: { hasPermission: "printing:process" },
    args: { id: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      return decorateOne(await markDelivered(args.id, ctx.auth!.userId));
    },
  }),
);

builder.mutationField("cancelPrintRequest", (t) =>
  t.field({
    type: PrintRequestRef,
    description:
      "Withdraw a REQUESTED job — the requester may cancel their own, the Office may cancel any. " +
      "A PRINTED job cannot be cancelled (the paper exists). Audited.",
    authScopes: { hasAnyPermission: ["printing:process", "printing:create"] },
    args: {
      id: t.arg.string({ required: true }),
      reason: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      const office = assertProcessOrCreate(ctx, "Not allowed to cancel a print request");
      const doc = await cancelPrintRequest(args.id, ctx.auth!.userId, { isOffice: office, reason: args.reason });
      return decorateOne(doc);
    },
  }),
);

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

interface PrintQueuePageView {
  items: PrintRequestView[];
  total: number;
  hasMore: boolean;
}

const PrintQueuePageRef = builder.objectRef<PrintQueuePageView>("PrintQueuePage");
PrintQueuePageRef.implement({
  description:
    "One page of a print-queue bucket (D-#461). `total` counts the whole bucket, not the page, " +
    "so the pager can show a range; `hasMore` is true while later pages remain.",
  fields: (t) => ({
    items: t.field({ type: [PrintRequestRef], resolve: (r) => r.items }),
    total: t.exposeInt("total"),
    hasMore: t.exposeBoolean("hasMore"),
  }),
});

builder.queryField("printQueue", (t) =>
  t.field({
    type: PrintQueuePageRef,
    description:
      "One paginated bucket of the Office print queue: REQUESTED (yet to print), PRINTED " +
      "(printing done), DELIVERED, CANCELLED. The two ACTIVE buckets stay oldest-first (the " +
      "order the Office works them); the two TERMINAL buckets are newest-first history " +
      "(D-#461). `sort: CLASS` orders REQUESTED/PRINTED Nursery → KG → Class 1…5, section " +
      "by section, oldest-first inside each (D-#1010); ARRIVAL (default) is the order above. " +
      "Requires printing:view_all.",
    authScopes: { hasPermission: "printing:view_all" },
    args: {
      status: t.arg.string({ required: true }),
      limit: t.arg.int({ required: false }),
      offset: t.arg.int({ required: false }),
      sort: t.arg.string({ required: false }),
    },
    resolve: async (_root, args) => {
      const page = await printQueue(
        args.status,
        args.limit ?? undefined,
        args.offset ?? undefined,
        args.sort ?? undefined,
      );
      return { items: await decorate(page.items), total: page.total, hasMore: page.hasMore };
    },
  }),
);

const PrintQueueCountsRef = builder
  .objectRef<{ requested: number; printed: number }>("PrintQueueCounts")
  .implement({
    description: "Sidebar badge counts (D-#294): jobs awaiting printing / awaiting delivery.",
    fields: (t) => ({
      requested: t.exposeInt("requested"),
      printed: t.exposeInt("printed"),
    }),
  });

builder.queryField("printQueueCounts", (t) =>
  t.field({
    type: PrintQueueCountsRef,
    description: "How many jobs await printing (REQUESTED) and delivery (PRINTED). printing:view_all.",
    authScopes: { hasPermission: "printing:view_all" },
    resolve: async () => {
      return printQueueCounts();
    },
  }),
);

builder.queryField("myPrintRequests", (t) =>
  t.field({
    type: [PrintRequestRef],
    description: "The caller's own print requests, newest first. Requires printing:create.",
    authScopes: { hasPermission: "printing:create" },
    args: { limit: t.arg.int({ required: false }) },
    resolve: async (_root, args, ctx) => decorate(await myPrintRequests(ctx.auth!.userId, args.limit ?? 50)),
  }),
);

// D-#761: the caller's own requests, PAGED — `myPrintRequests` stops at the newest 50.
const MyPrintRequestPageRef = pageRef("PrintRequestPage", PrintRequestRef);

builder.queryField("myPrintRequestsPage", (t) =>
  t.field({
    type: MyPrintRequestPageRef,
    description:
      "The caller's own print requests, newest first, one page at a time (D-#761). `active`: true = " +
      "REQUESTED/PRINTED, false = everything else (delivered, cancelled), omitted = all. Requires printing:create.",
    authScopes: { hasPermission: "printing:create" },
    args: {
      active: t.arg.boolean({ required: false }),
      page: t.arg.int({ required: false }),
      pageSize: t.arg.int({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      const page = await myPrintRequestsPage(ctx.auth!.userId, args.active, args);
      return { ...page, rows: await decorate(page.rows) };
    },
  }),
);

// ---------------------------------------------------------------------------
// D-#362 — reprint history
// ---------------------------------------------------------------------------

interface PrintHistoryRowView {
  row: PrintHistoryRow;
  latest: PrintRequestView;
  requesterNames: string[];
  /** PQ-9: what the job's own file/title names suggest, for an untagged row only. */
  suggestion: (PrintTagSuggestion & { classId: string | null }) | null;
}

interface PrintHistoryPageView {
  rows: PrintHistoryRowView[];
  scannedCapped: boolean;
  truncated: boolean;
  totalRows: number;
}

const PrintHistoryRowRef = builder.objectRef<PrintHistoryRowView>("PrintHistoryRow");
PrintHistoryRowRef.implement({
  description:
    "One already-printed DOCUMENT in the reprint history (D-#362) — repeats of the same source for the " +
    "same class/subject/purpose collapse into a single row. `latest` is the job a reprint clones.",
  fields: (t) => ({
    key: t.string({ resolve: (v) => v.row.key }),
    /** The most recent print of this document — the reprint source. */
    latest: t.field({ type: PrintRequestRef, resolve: (v) => v.latest }),
    /** How many times it has already been printed. */
    printCount: t.int({ resolve: (v) => v.row.printCount }),
    lastPrintedAt: t.string({ resolve: (v) => v.row.lastPrintedAt.toISOString() }),
    firstPrintedAt: t.string({ resolve: (v) => v.row.firstPrintedAt.toISOString() }),
    /** Everyone who has printed it (Office view); a teacher only ever sees themselves. */
    requesterNames: t.stringList({ resolve: (v) => v.requesterNames }),
    /** PQ-7: the same requesters as ids, index-aligned with `requesterNames`, so the
     *  Office can filter the history by teacher (two staff may share a name). */
    requesterIds: t.stringList({ resolve: (v) => v.row.requesterIds }),
    /** PQ-8: the class this row is FOR — the job's own `classId`, else the class its copy
     *  count follows (`copiesClassId`). Distinct from `latest.classId`, which stays the
     *  job's own field; browse the history by THIS one. Null = names no class either way. */
    classId: t.string({ nullable: true, resolve: (v) => v.row.classId }),
    classLevel: t.int({ nullable: true, resolve: (v) => v.row.classLevel }),
    /** PQ-9: every job behind this row — what `tagPrintRequests` is called with, so the
     *  whole document is tagged rather than just the print that represents it. */
    jobIds: t.stringList({ resolve: (v) => v.row.jobIds }),
    /** PQ-9: the class/subject the job's own file name or title suggests, present ONLY on
     *  a row that names no class. A pre-fill for the tag control, never applied by itself. */
    suggestedClassId: t.string({ nullable: true, resolve: (v) => v.suggestion?.classId ?? null }),
    suggestedClassLevel: t.int({ nullable: true, resolve: (v) => v.suggestion?.classLevel ?? null }),
    suggestedSubject: t.string({ nullable: true, resolve: (v) => v.suggestion?.subject ?? null }),
    /** The text the suggestion was read out of, so the person confirming can judge it. */
    suggestionEvidence: t.string({ nullable: true, resolve: (v) => v.suggestion?.evidence ?? null }),
  }),
});

const PrintHistoryPageRef = builder
  .objectRef<PrintHistoryPageView>("PrintHistoryPage")
  .implement({
    description: "A page of the reprint history (D-#362).",
    fields: (t) => ({
      rows: t.field({ type: [PrintHistoryRowRef], resolve: (v) => v.rows }),
      /** True when the scan cap was reached, so prints older than the window may be missing. */
      scannedCapped: t.boolean({ resolve: (v) => v.scannedCapped }),
      /** PQ-7: true when more documents matched than were returned — never truncate silently. */
      truncated: t.boolean({ resolve: (v) => v.truncated }),
      /** How many documents matched the filters before the page limit. */
      totalRows: t.int({ resolve: (v) => v.totalRows }),
    }),
  });

builder.queryField("printHistory", (t) =>
  t.field({
    type: PrintHistoryPageRef,
    description:
      "Already-printed jobs (PRINTED + DELIVERED), collapsed to ONE ROW PER DOCUMENT and ordered by " +
      "class → subject → purpose → newest print (D-#362). Filter by class / subject / purpose, by " +
      "requester and by printed-on window (PQ-7). " +
      "The Office/Principal (printing:view_all) see every requester's prints; a teacher (printing:create) " +
      "sees only their own — enforced server-side, not by an argument.",
    authScopes: { hasAnyPermission: ["printing:create", "printing:view_all"] },
    args: {
      /** PQ-8: the EFFECTIVE class — matches a job's own `classId`, or `copiesClassId` on
       *  a job that names no class of its own. */
      classId: t.arg.string({ required: false }),
      /** PQ-8: only jobs that name no class either way. */
      noClass: t.arg.boolean({ required: false }),
      subject: t.arg.string({ required: false }),
      purpose: t.arg.string({ required: false }),
      /** PQ-7: narrow to one requester. Office only — for a teacher the scope is already
       *  their own, so the argument is ignored rather than allowed to widen it. */
      requestedBy: t.arg.string({ required: false }),
      /** PQ-7: inclusive printed-on window, `YYYY-MM-DD`. */
      fromKey: t.arg.string({ required: false }),
      toKey: t.arg.string({ required: false }),
      limit: t.arg.int({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      const office = canViewAll(ctx);
      if (!office && !callerHasPermission(ctx.auth, "printing:create")) {
        throw new ForbiddenError("Not allowed to read the print history");
      }
      const page = await printHistory({
        classId: args.classId,
        noClass: args.noClass,
        subject: args.subject,
        purpose: args.purpose,
        // Own-row scope for a teacher: the caller cannot widen it. The Office may narrow.
        requestedBy: office ? args.requestedBy ?? null : ctx.auth.userId,
        fromKey: args.fromKey,
        toKey: args.toKey,
        limit: args.limit,
      });
      return {
        rows: await historyRowViews(page.rows),
        scannedCapped: page.scannedCapped,
        truncated: page.truncated,
        totalRows: page.totalRows,
      };
    },
  }),
);

/** Decorate grouped history rows for the wire: the representative job, requester
 *  names, and (PQ-9) the tag suggestion of an untagged row. */
async function historyRowViews(rows: PrintHistoryRow[]): Promise<PrintHistoryRowView[]> {
  const decorated = await decorate(rows.map((r) => r.latest));
  const names = await requesterNamesFor(rows);
  // PQ-9: a level→class map for the suggestions, fetched once and only when some row
  // actually needs one (a fully tagged page pays nothing).
  const needsSuggestion = rows.some((r) => r.classId === null);
  const classByLevel = needsSuggestion ? await activeClassByLevel() : new Map<number, string>();
  return rows.map((row, i) => ({
    row,
    latest: decorated[i],
    requesterNames: row.requesterIds.map((id) => names.get(id) ?? "—"),
    // Only an untagged row gets a suggestion — on a tagged one it would invite
    // re-tagging a class somebody already established.
    suggestion: row.classId === null ? suggestionFor(decorated[i], classByLevel) : null,
  }));
}

/** Who may read the history and as whom: the Office sees everyone, a teacher only
 *  their own jobs (enforced here, never by an argument). */
function historyScope(ctx: AppContext): { office: boolean; userId: string } {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  const office = canViewAll(ctx);
  if (!office && !callerHasPermission(ctx.auth, "printing:create")) {
    throw new ForbiddenError("Not allowed to read the print history");
  }
  return { office, userId: ctx.auth.userId };
}

// D-#761: the history, PAGED — every document reachable, `total` the real count.
const PrintHistoryDocPageRef = pageRef("PrintHistoryDocPage", PrintHistoryRowRef);

builder.queryField("printHistoryPage", (t) =>
  t.field({
    type: PrintHistoryDocPageRef,
    description:
      "One page of the reprint history (D-#761): the rows, order and filters of `printHistory`, with " +
      "no scan cap, so every matching document is reachable and `total` counts all of them. " +
      "`printedBy` (Office only) keeps the documents that person printed at least once. A teacher " +
      "sees only their own prints — enforced server-side.",
    authScopes: { hasAnyPermission: ["printing:create", "printing:view_all"] },
    args: {
      classId: t.arg.string({ required: false }),
      noClass: t.arg.boolean({ required: false }),
      subject: t.arg.string({ required: false }),
      purpose: t.arg.string({ required: false }),
      printedBy: t.arg.string({ required: false }),
      fromKey: t.arg.string({ required: false }),
      toKey: t.arg.string({ required: false }),
      page: t.arg.int({ required: false }),
      pageSize: t.arg.int({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      const { office, userId } = historyScope(ctx);
      const page = await printHistoryPage(
        {
          classId: args.classId,
          noClass: args.noClass,
          subject: args.subject,
          purpose: args.purpose,
          // Own-row scope for a teacher; the Office narrows by the teacher chip instead.
          requestedBy: office ? null : userId,
          printedBy: office ? args.printedBy ?? null : null,
          fromKey: args.fromKey,
          toKey: args.toKey,
        },
        args,
      );
      return { ...page, rows: await historyRowViews(page.rows) };
    },
  }),
);

interface PrintHistoryFacetsView extends Omit<PrintHistoryFacets, "requesterIds"> {
  requesters: Array<{ id: string; name: string }>;
}

const PrintHistoryClassFacetRef = builder
  .objectRef<{ classId: string; classLevel: number | null }>("PrintHistoryClassFacet")
  .implement({
    fields: (t) => ({
      classId: t.exposeString("classId"),
      classLevel: t.int({ nullable: true, resolve: (c) => c.classLevel }),
    }),
  });

const PrintHistoryRequesterRef = builder
  .objectRef<{ id: string; name: string }>("PrintHistoryRequester")
  .implement({
    fields: (t) => ({ id: t.exposeString("id"), name: t.exposeString("name") }),
  });

const PrintHistoryFacetsRef = builder.objectRef<PrintHistoryFacetsView>("PrintHistoryFacets").implement({
  description:
    "The filter-chip options of the paged history (D-#761), over the whole history in the caller's " +
    "scope and printed-on window — not just one page's rows.",
  fields: (t) => ({
    classes: t.field({ type: [PrintHistoryClassFacetRef], resolve: (f) => f.classes }),
    hasNoClass: t.exposeBoolean("hasNoClass"),
    subjects: t.exposeStringList("subjects"),
    purposes: t.exposeStringList("purposes"),
    requesters: t.field({ type: [PrintHistoryRequesterRef], resolve: (f) => f.requesters }),
  }),
});

builder.queryField("printHistoryFacets", (t) =>
  t.field({
    type: PrintHistoryFacetsRef,
    description: "Chip options for `printHistoryPage` (D-#761). Same scope rule as the history.",
    authScopes: { hasAnyPermission: ["printing:create", "printing:view_all"] },
    args: {
      fromKey: t.arg.string({ required: false }),
      toKey: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      const { office, userId } = historyScope(ctx);
      const f = await printHistoryFacets({ requestedBy: office ? null : userId, fromKey: args.fromKey, toKey: args.toKey });
      const users = f.requesterIds.length
        ? await User.find({ _id: { $in: f.requesterIds } }).select("name").lean()
        : [];
      const names = new Map(users.map((u) => [u._id.toString(), u.name]));
      const { requesterIds, ...rest } = f;
      return { ...rest, requesters: requesterIds.map((id) => ({ id, name: names.get(id) ?? "—" })) };
    },
  }),
);

/** Roster class per LEVEL, for turning a suggested level into a real class id (PQ-9).
 *  Only ACTIVE classes: a suggestion must not point at a retired year's class. */
async function activeClassByLevel(): Promise<Map<number, string>> {
  const classes = await Class.find({ active: true, ...(await currentYearFilter()) }).select("level").lean();
  const out = new Map<number, string>();
  // First one wins per level; the roster has exactly one class per level today, and a
  // duplicate must not make the suggestion depend on document order silently.
  for (const c of classes) if (!out.has(c.level)) out.set(c.level, c._id.toString());
  return out;
}

/** The suggestion for one row: read the job's own file names + title, then resolve the
 *  level to a class. A level with no matching class yields a suggestion with no id — the
 *  evidence is still worth showing. */
function suggestionFor(
  view: PrintRequestView,
  classByLevel: Map<number, string>,
): PrintTagSuggestion & { classId: string | null } {
  const s = suggestTagFor({ title: view.doc.title, fileNames: view.files.map((f) => f.name) });
  return { ...s, classId: s.classLevel === null ? null : classByLevel.get(s.classLevel) ?? null };
}

/** Names for every requester across the page's groups, in one query. */
async function requesterNamesFor(rows: PrintHistoryRow[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.flatMap((r) => r.requesterIds))];
  if (ids.length === 0) return new Map();
  const users = await User.find({ _id: { $in: ids } }).select("name").lean();
  return new Map(users.map((u) => [u._id.toString(), u.name]));
}

builder.mutationField("tagPrintRequests", (t) =>
  t.field({
    type: [PrintRequestRef],
    description:
      "Name the class/subject a historical print job was FOR (PQ-9, D-#392). Pass EVERY job behind a " +
      "history row (`PrintHistoryRow.jobIds`) — the row stands for the document, so tagging one print " +
      "would split it. Omit an argument to leave that field alone; pass null to clear it. The Office " +
      "(printing:process) may tag any job, a teacher only their own; a class-test job is refused outright " +
      "because its class belongs to the exam record. Audited with both the old and the new value.",
    authScopes: { hasAnyPermission: ["printing:process", "printing:create"] },
    args: {
      ids: t.arg.stringList({ required: true }),
      /** Omitted = leave; null = clear; an id = set. Validated against the roster. */
      classId: t.arg.string({ required: false }),
      /** D-#459: omitted = leave; null = clear; an id = set. Requires `classId` set in the
       *  SAME call, and must belong to it. */
      sectionId: t.arg.string({ required: false }),
      /** Omitted = leave; null = clear; a `ROUTINE_SUBJECTS` code = set. */
      subject: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      const office = assertProcessOrCreate(ctx, "Not allowed to tag a print request");
      const docs = await tagPrintRequests({
        ids: args.ids,
        // An omitted GraphQL argument is absent from `args`, an explicit null is null —
        // that distinction IS the leave/clear signal, so it is passed through untouched.
        classId: args.classId === undefined ? undefined : args.classId,
        sectionId: args.sectionId === undefined ? undefined : args.sectionId,
        subject: args.subject === undefined ? undefined : args.subject,
        actorId: ctx.auth!.userId,
        isOffice: office,
      });
      return decorate(docs);
    },
  }),
);

builder.mutationField("reprintPrintRequest", (t) =>
  t.field({
    type: PrintRequestRef,
    description:
      "Re-queue an already-printed job WITHOUT re-uploading its file (D-#362): clones the original's " +
      "source, print settings and class/subject/purpose into a new REQUESTED job for `neededByKey`. " +
      "The original's requester (own-row) or the Office/Principal may reprint. A linked class test is " +
      "deliberately NOT re-linked — the exam record keeps its own lifecycle. Audited; the queue is notified.",
    authScopes: { hasAnyPermission: ["printing:process", "printing:create"] },
    args: {
      id: t.arg.string({ required: true }),
      /** The date the reprint will be USED — a reprint is always for a new day. */
      neededByKey: t.arg.string({ required: true }),
      copies: t.arg.int({ required: false }),
      /** D-#294: keeps the original's mode when omitted. Pass FIXED to reprint a
       *  per-class-present job as a plain typed count — then `copies` is honoured. */
      copiesMode: t.arg.string({ required: false }),
      notes: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      const office = assertProcessOrCreate(ctx, "Not allowed to file a print request");
      const doc = await reprintPrintRequest({
        sourceRequestId: args.id,
        neededByKey: args.neededByKey,
        copies: args.copies,
        copiesMode: args.copiesMode,
        notes: args.notes,
        actorId: ctx.auth!.userId,
        isOffice: office,
      });
      return decorateOne(doc);
    },
  }),
);

builder.queryField("printRequest", (t) =>
  t.field({
    type: PrintRequestRef,
    nullable: true,
    description: "One print request — its requester, or the Office.",
    authScopes: { hasAnyPermission: ["printing:view_all", "printing:create"] },
    args: { id: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
      const doc = await printRequestById(args.id);
      if (!doc) return null;
      if (!canViewAll(ctx) && doc.requestedBy.toString() !== ctx.auth.userId) {
        throw new ForbiddenError("Not your print request");
      }
      return decorateOne(doc);
    },
  }),
);
