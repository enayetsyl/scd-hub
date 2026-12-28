/**
 * Routine module — numbered routine versions.
 *
 * `routine:view` lists and opens published versions and shows the caller's own slots;
 * `routine:view_all` shows every slot and the change list; `routine:edit` writes and sees drafts.
 * Guardians are always refused.
 */
import { callerHasPermission } from "@scd/shared";
import { builder } from "../../../schema";
import { ForbiddenError } from "../../../middleware/authz";
import type { AppContext, AuthPayload } from "../../../context";
import {
  RoutineVersion,
  type IRoutineVersion,
  type RoutineVersionPeriod,
  type RoutineVersionPeriodList,
  type RoutineVersionSlot,
  type RoutineVersionSnapshot,
} from "../models/RoutineVersion";
import {
  createRoutineVersionDraft,
  updateRoutineVersionDraft,
  publishRoutineVersion,
  findRoutineVersion,
  routineVersionState,
  previousVersion,
  diffSnapshots,
  type RoutineSlotChange,
  type RoutineVersionDiff,
} from "../services/RoutineVersionService";

function staff(ctx: AppContext): AuthPayload {
  if (!ctx.auth || ctx.auth.role === "GUARDIAN") throw new ForbiddenError();
  return ctx.auth;
}

/** A draft exists only for someone who may edit the routine. */
async function visibleVersion(id: string, auth: AuthPayload): Promise<IRoutineVersion> {
  const version = await findRoutineVersion(id);
  if (version.status !== "PUBLISHED" && !callerHasPermission(auth, "routine:edit"))
    throw new Error("Routine version not found");
  return version;
}

/** The list reads rows without their snapshot, so load it when a field asks. */
async function snapshotOf(v: IRoutineVersion): Promise<RoutineVersionSnapshot | null> {
  if (v.status !== "PUBLISHED") return null;
  if (v.snapshot) return v.snapshot;
  return (await RoutineVersion.findById(v._id).select("snapshot").lean())?.snapshot ?? null;
}

const ownSlots = (snapshot: RoutineVersionSnapshot | null, userId: string): RoutineVersionSlot[] =>
  (snapshot?.slots ?? []).filter((s) => s.teacherId === userId);

const publishedOfYear = async (academicYearId: unknown): Promise<IRoutineVersion[]> =>
  (await RoutineVersion.find({ academicYearId, status: "PUBLISHED" }).select("-snapshot").lean()) as unknown as IRoutineVersion[];

function parseDay(raw: string): Date {
  const d = new Date(raw);
  // `new Date` rolls 2027-02-30 over into March; refuse that instead.
  if (isNaN(d.getTime()) || (/^\d{4}-\d{2}-\d{2}$/.test(raw) && d.toISOString().slice(0, 10) !== raw))
    throw new Error("Invalid effectiveFrom");
  return d;
}

const SlotRef = builder.objectRef<RoutineVersionSlot>("RoutineVersionSlot").implement({
  fields: (t) => ({
    dayOfWeek: t.exposeString("dayOfWeek"),
    periodNumber: t.exposeInt("periodNumber"),
    startMinutes: t.int({ nullable: true, resolve: (s) => s.startMinutes }),
    endMinutes: t.int({ nullable: true, resolve: (s) => s.endMinutes }),
    sectionId: t.string({ nullable: true, resolve: (s) => s.sectionId }),
    sectionName: t.string({ nullable: true, resolve: (s) => s.sectionName }),
    subjectGroupId: t.string({ nullable: true, resolve: (s) => s.subjectGroupId }),
    subjectGroupName: t.string({ nullable: true, resolve: (s) => s.subjectGroupName }),
    subject: t.exposeString("subject"),
    track: t.exposeString("track"),
    isBreak: t.exposeBoolean("isBreak"),
    teacherId: t.string({ nullable: true, resolve: (s) => s.teacherId }),
    teacherName: t.string({ nullable: true, resolve: (s) => s.teacherName }),
    roomId: t.string({ nullable: true, resolve: (s) => s.roomId }),
    roomName: t.string({ nullable: true, resolve: (s) => s.roomName }),
  }),
});

const PeriodRef = builder.objectRef<RoutineVersionPeriod>("RoutineVersionPeriod").implement({
  fields: (t) => ({
    periodNumber: t.exposeInt("periodNumber"),
    startMinutes: t.exposeInt("startMinutes"),
    endMinutes: t.exposeInt("endMinutes"),
    durationMin: t.exposeInt("durationMin"),
    isBreak: t.exposeBoolean("isBreak"),
    track: t.exposeString("track"),
    nameBn: t.exposeString("nameBn"),
  }),
});

const PeriodListRef = builder.objectRef<RoutineVersionPeriodList>("RoutineVersionPeriodList").implement({
  fields: (t) => ({
    audienceKey: t.exposeString("audienceKey"),
    periods: t.field({ type: [PeriodRef], resolve: (l) => l.periods }),
  }),
});

const RoutineVersionRef = builder.objectRef<IRoutineVersion>("RoutineVersion").implement({
  fields: (t) => ({
    id: t.string({ resolve: (v) => v._id.toString() }),
    academicYearId: t.string({ resolve: (v) => v.academicYearId.toString() }),
    number: t.int({ nullable: true, resolve: (v) => v.number ?? null }),
    title: t.exposeString("title"),
    note: t.string({ resolve: (v) => v.note ?? "" }),
    effectiveFrom: t.string({ resolve: (v) => new Date(v.effectiveFrom).toISOString() }),
    status: t.string({ resolve: (v) => v.status }),
    // UPCOMING | LIVE | SUPERSEDED; null for a draft.
    state: t.string({
      nullable: true,
      resolve: async (v) =>
        v.status === "PUBLISHED" ? routineVersionState(v, await publishedOfYear(v.academicYearId)) : null,
    }),
    createdBy: t.string({ resolve: (v) => v.createdBy.toString() }),
    publishedBy: t.string({ nullable: true, resolve: (v) => v.publishedBy?.toString() ?? null }),
    publishedAt: t.string({ nullable: true, resolve: (v) => (v.publishedAt ? new Date(v.publishedAt).toISOString() : null) }),
    // Every slot with routine:view_all, otherwise only the caller's own.
    slots: t.field({
      type: [SlotRef],
      resolve: async (v, _args, ctx) => {
        const auth = staff(ctx);
        const snapshot = await snapshotOf(v);
        return callerHasPermission(auth, "routine:view_all") ? snapshot?.slots ?? [] : ownSlots(snapshot, auth.userId);
      },
    }),
    periodLists: t.field({ type: [PeriodListRef], resolve: async (v) => (await snapshotOf(v))?.periodLists ?? [] }),
  }),
});

const ChangeRef = builder.objectRef<RoutineSlotChange>("RoutineVersionChange").implement({
  fields: (t) => ({
    before: t.field({ type: SlotRef, resolve: (c) => c.before }),
    after: t.field({ type: SlotRef, resolve: (c) => c.after }),
    // Any of: subject, teacher, room, time.
    fields: t.stringList({ resolve: (c) => c.fields }),
  }),
});

type Changes = RoutineVersionDiff & { previous: IRoutineVersion | null };

const ChangesRef = builder.objectRef<Changes>("RoutineVersionChanges").implement({
  fields: (t) => ({
    // Null for the first version of a year (nothing to compare with; the lists are empty).
    previousVersionId: t.string({ nullable: true, resolve: (c) => c.previous?._id.toString() ?? null }),
    previousNumber: t.int({ nullable: true, resolve: (c) => c.previous?.number ?? null }),
    added: t.field({ type: [SlotRef], resolve: (c) => c.added }),
    removed: t.field({ type: [SlotRef], resolve: (c) => c.removed }),
    changed: t.field({ type: [ChangeRef], resolve: (c) => c.changed }),
  }),
});

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

builder.queryField("routineVersions", (t) =>
  t.field({
    type: [RoutineVersionRef],
    authScopes: { hasPermission: "routine:view" },
    args: { academicYearId: t.arg.string({ required: true }) },
    resolve: async (_r, args, ctx) => {
      const auth = staff(ctx);
      const filter: Record<string, unknown> = { academicYearId: args.academicYearId };
      if (!callerHasPermission(auth, "routine:edit")) filter.status = "PUBLISHED";
      return (await RoutineVersion.find(filter)
        .select("-snapshot")
        .sort({ effectiveFrom: -1, number: -1 })
        .lean()) as unknown as IRoutineVersion[];
    },
  }),
);

builder.queryField("routineVersion", (t) =>
  t.field({
    type: RoutineVersionRef,
    authScopes: { hasPermission: "routine:view" },
    args: { id: t.arg.string({ required: true }) },
    resolve: async (_r, args, ctx) => visibleVersion(args.id, staff(ctx)),
  }),
);

builder.queryField("routineVersionChanges", (t) =>
  t.field({
    type: ChangesRef,
    authScopes: { hasPermission: "routine:view_all" },
    args: { id: t.arg.string({ required: true }) },
    resolve: async (_r, args, ctx) => {
      const version = await visibleVersion(args.id, staff(ctx));
      if (version.status !== "PUBLISHED") throw new Error("A draft has no changes until it is published");
      const previous = previousVersion(version, await publishedOfYear(version.academicYearId));
      if (!previous) return { previous: null, added: [], removed: [], changed: [] };
      return { previous, ...diffSnapshots(await snapshotOf(previous), version.snapshot ?? null) };
    },
  }),
);

builder.queryField("myRoutineInVersion", (t) =>
  t.field({
    type: [SlotRef],
    authScopes: { hasPermission: "routine:view" },
    args: { id: t.arg.string({ required: true }) },
    resolve: async (_r, args, ctx) => {
      const auth = staff(ctx);
      return ownSlots(await snapshotOf(await visibleVersion(args.id, auth)), auth.userId);
    },
  }),
);

// ---------------------------------------------------------------------------
// Mutations (routine:edit)
// ---------------------------------------------------------------------------

builder.mutationField("createRoutineVersion", (t) =>
  t.field({
    type: RoutineVersionRef,
    authScopes: { hasPermission: "routine:edit" },
    args: {
      academicYearId: t.arg.string({ required: true }),
      title: t.arg.string({ required: true }),
      note: t.arg.string({ required: false }),
      effectiveFrom: t.arg.string({ required: true }),
    },
    resolve: async (_r, args, ctx) =>
      createRoutineVersionDraft({
        academicYearId: args.academicYearId,
        title: args.title,
        note: args.note,
        effectiveFrom: parseDay(args.effectiveFrom),
        actorId: staff(ctx).userId,
      }),
  }),
);

builder.mutationField("updateRoutineVersion", (t) =>
  t.field({
    type: RoutineVersionRef,
    authScopes: { hasPermission: "routine:edit" },
    args: {
      id: t.arg.string({ required: true }),
      title: t.arg.string({ required: false }),
      note: t.arg.string({ required: false }),
      effectiveFrom: t.arg.string({ required: false }),
    },
    resolve: async (_r, args, ctx) => {
      staff(ctx);
      return updateRoutineVersionDraft({
        id: args.id,
        title: args.title,
        note: args.note,
        effectiveFrom: args.effectiveFrom ? parseDay(args.effectiveFrom) : null,
      });
    },
  }),
);

builder.mutationField("publishRoutineVersion", (t) =>
  t.field({
    type: RoutineVersionRef,
    authScopes: { hasPermission: "routine:edit" },
    args: { id: t.arg.string({ required: true }) },
    resolve: async (_r, args, ctx) => publishRoutineVersion(args.id, staff(ctx).userId),
  }),
);
