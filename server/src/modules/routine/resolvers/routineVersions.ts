/**
 * Routine versioning module — R-2 resolvers for routine versions.
 *
 * Reads gated `routine:view`, writes `routine:edit`. Permissions follow the brief:
 * - list and one version need `routine:view`
 * - all slots and change list need `routine:view_all`
 * - mutations need `routine:edit`
 * - guardians are always refused
 */
import { builder } from "../../../schema";
import { ForbiddenError } from "../../../middleware/authz";
import {
  createRoutineVersionDraft,
  updateRoutineVersionDraft,
  publishRoutineVersion,
  routineVersionState,
  diffSnapshots,
  type CreateRoutineVersionDraftInput,
  type UpdateRoutineVersionDraftInput,
  type RoutineVersionState,
  type RoutineVersionDiff,
  type IRoutineVersionSnapshot,
} from "../services/RoutineVersionService";
import { RoutineVersion, type IRoutineVersion } from "../models/RoutineVersion";
import { currentAcademicYearId } from "../../foundation/services/currentYear";
import { dhakaDayKey } from "../../../lib/dhakaDay";

export const RoutineVersionRef = builder.objectRef<IRoutineVersion>("RoutineVersion").implement({
  fields: (t) => ({
    id: t.string({ resolve: (v) => v._id.toString() }),
    academicYearId: t.string({ resolve: (v) => v.academicYearId.toString() }),
    number: t.int({ nullable: true, resolve: (v) => v.number ?? null }),
    title: t.exposeString("title"),
    note: t.exposeString("note"),
    effectiveFrom: t.string({ resolve: (v) => v.effectiveFrom.toISOString() }),
    status: t.exposeString("status"),
    createdBy: t.string({ resolve: (v) => v.createdBy.toString() }),
    publishedBy: t.string({ nullable: true, resolve: (v) => v.publishedBy?.toString() ?? null }),
    publishedAt: t.string({ nullable: true, resolve: (v) => v.publishedAt?.toISOString() ?? null }),
    createdAt: t.string({ resolve: (v) => v.createdAt.toISOString() }),
    updatedAt: t.string({ resolve: (v) => v.updatedAt.toISOString() }),
    // Populated by the resolver
    state: t.field({
      type: "RoutineVersionState",
      resolve: async (v, _args, ctx) => {
        const allVersions = await RoutineVersion.find({
          academicYearId: v.academicYearId,
        }).lean();
        return routineVersionState(v, allVersions);
      },
    }),
    // Only populated for published versions
    snapshot: t.field({
      type: "RoutineVersionSnapshot",
      nullable: true,
      resolve: (v) => v.snapshot ?? null,
    }),
  }),
});

const RoutineVersionSnapshotRef = builder.objectRef<IRoutineVersionSnapshot>("RoutineVersionSnapshot").implement({
  fields: (t) => ({
    slots: t.field({
      type: ["RoutineVersionSnapshotSlot"],
      resolve: (s) => s.slots,
    }),
    periodLists: t.field({
      type: "JSON",
      resolve: (s) => Object.fromEntries(s.periodLists),
    }),
  }),
});

const RoutineVersionSnapshotSlotRef = builder.objectRef<any>("RoutineVersionSnapshotSlot").implement({
  fields: (t) => ({
    dayOfWeek: t.exposeString("dayOfWeek"),
    periodNumber: t.exposeInt("periodNumber"),
    subject: t.exposeString("subject"),
    track: t.exposeString("track"),
    isBreak: t.exposeBoolean("isBreak"),
    sectionId: t.string({ nullable: true, resolve: (s) => s.sectionId ?? null }),
    sectionName: t.string({ nullable: true, resolve: (s) => s.sectionName ?? null }),
    subjectGroupId: t.string({ nullable: true, resolve: (s) => s.subjectGroupId ?? null }),
    subjectGroupName: t.string({ nullable: true, resolve: (s) => s.subjectGroupName ?? null }),
    teacherId: t.string({ nullable: true, resolve: (s) => s.teacherId ?? null }),
    teacherName: t.string({ nullable: true, resolve: (s) => s.teacherName ?? null }),
    roomId: t.string({ nullable: true, resolve: (s) => s.roomId ?? null }),
    roomName: t.string({ nullable: true, resolve: (s) => s.roomName ?? null }),
    effectiveFrom: t.string({ resolve: (s) => new Date(s.effectiveFrom).toISOString() }),
    effectiveTo: t.string({ nullable: true, resolve: (s) => s.effectiveTo ? new Date(s.effectiveTo).toISOString() : null }),
  }),
});

const RoutineVersionStateRef = builder.objectRef<RoutineVersionState>("RoutineVersionState").implement({
  fields: (t) => ({
    status: t.exposeString("status"),
    reason: t.exposeString("reason"),
  }),
});

const RoutineVersionDiffRef = builder.objectRef<RoutineVersionDiff>("RoutineVersionDiff").implement({
  fields: (t) => ({
    added: t.field({ type: ["RoutineVersionDiffSlot"], resolve: (d) => d.added }),
    removed: t.field({ type: ["RoutineVersionDiffSlot"], resolve: (d) => d.removed }),
    changed: t.field({ type: ["RoutineVersionDiffChanged"], resolve: (d) => d.changed }),
  }),
});

const RoutineVersionDiffSlotRef = builder.objectRef<any>("RoutineVersionDiffSlot").implement({
  fields: (t) => ({
    dayOfWeek: t.exposeString("dayOfWeek"),
    periodNumber: t.exposeInt("periodNumber"),
    subject: t.exposeString("subject"),
    teacherId: t.string({ nullable: true, resolve: (s) => s.teacherId ?? null }),
    roomId: t.string({ nullable: true, resolve: (s) => s.roomId ?? null }),
  }),
});

const RoutineVersionDiffChangedRef = builder.objectRef<any>("RoutineVersionDiffChanged").implement({
  fields: (t) => ({
    dayOfWeek: t.exposeString("dayOfWeek"),
    periodNumber: t.exposeInt("periodNumber"),
    subject: t.exposeString("subject"),
    teacherId: t.field({
      type: "RoutineVersionDiffTeacherIdChange",
      nullable: true,
      resolve: (c) => c.teacherId ?? null,
    }),
    roomId: t.field({
      type: "RoutineVersionDiffRoomIdChange",
      nullable: true,
      resolve: (c) => c.roomId ?? null,
    }),
  }),
});

const RoutineVersionDiffTeacherIdChangeRef = builder.objectRef<any>("RoutineVersionDiffTeacherIdChange").implement({
  fields: (t) => ({
    old: t.string({ nullable: true, resolve: (c) => c.old ?? null }),
    new: t.string({ nullable: true, resolve: (c) => c.new ?? null }),
  }),
});

const RoutineVersionDiffRoomIdChangeRef = builder.objectRef<any>("RoutineVersionDiffRoomIdChange").implement({
  fields: (t) => ({
    old: t.string({ nullable: true, resolve: (c) => c.old ?? null }),
    new: t.string({ nullable: true, resolve: (c) => c.new ?? null }),
  }),
});

// ---------------------------------------------------------------------------
// Queries (routine:view)
// ---------------------------------------------------------------------------

builder.queryField("routineVersions", (t) =>
  t.field({
    type: [RoutineVersionRef],
    authScopes: { hasPermission: "routine:view" },
    args: {
      academicYearId: t.arg.string({ required: false }),
    },
    resolve: async (_r, args, ctx) => {
      if (ctx.auth?.role === "GUARDIAN") {
        throw new ForbiddenError("Guardians cannot view routine versions");
      }

      const academicYearId = args.academicYearId || (await currentAcademicYearId());
      if (!academicYearId) {
        throw new Error("No academic year specified or found");
      }

      // Guardians are filtered out above, so we can show all published versions
      return RoutineVersion.find({
        academicYearId,
        status: "PUBLISHED",
      })
        .sort({ effectiveFrom: -1 })
        .lean();
    },
  }),
);

builder.queryField("routineVersion", (t) =>
  t.field({
    type: RoutineVersionRef,
    authScopes: { hasPermission: "routine:view" },
    args: {
      id: t.arg.string({ required: true }),
    },
    resolve: async (_r, args, ctx) => {
      if (ctx.auth?.role === "GUARDIAN") {
        throw new ForbiddenError("Guardians cannot view routine versions");
      }

      const version = await RoutineVersion.findById(args.id).lean();
      if (!version) {
        throw new Error("Routine version not found");
      }

      // For non-guardians, only published versions are visible
      if (version.status !== "PUBLISHED") {
        throw new Error("Only published versions are visible");
      }

      return version;
    },
  }),
);

builder.queryField("routineVersionChanges", (t) =>
  t.field({
    type: RoutineVersionDiffRef,
    authScopes: { hasPermission: "routine:view_all" },
    args: {
      id: t.arg.string({ required: true }),
    },
    resolve: async (_r, args) => {
      const version = await RoutineVersion.findById(args.id).lean();
      if (!version) {
        throw new Error("Routine version not found");
      }

      if (version.number === 1) {
        // First version has no previous version
        return { added: [], removed: [], changed: [] };
      }

      const previousVersion = await RoutineVersion.findOne({
        academicYearId: version.academicYearId,
        number: version.number! - 1,
      }).lean();

      return diffSnapshots(
        previousVersion?.snapshot || null,
        version.snapshot || null
      );
    },
  }),
);

builder.queryField("myRoutineInVersion", (t) =>
  t.field({
    type: [RoutineVersionSnapshotSlotRef],
    authScopes: { hasPermission: "routine:view" },
    args: {
      id: t.arg.string({ required: true }),
    },
    resolve: async (_r, args, ctx) => {
      if (ctx.auth?.role === "GUARDIAN") {
        throw new ForbiddenError("Guardians cannot view routine versions");
      }

      const version = await RoutineVersion.findById(args.id).lean();
      if (!version) {
        throw new Error("Routine version not found");
      }

      if (version.status !== "PUBLISHED") {
        throw new Error("Only published versions are visible");
      }

      if (!version.snapshot) {
        return [];
      }

      // Filter to show only the caller's own slots
      return version.snapshot.slots.filter(slot => 
        slot.teacherId === ctx.auth!.userId
      );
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
      note: t.arg.string({ required: true }),
      effectiveFrom: t.arg.string({ required: true }),
    },
    resolve: async (_r, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");

      const effectiveFrom = new Date(args.effectiveFrom);
      if (isNaN(effectiveFrom.getTime())) {
        throw new Error("Invalid effectiveFrom date");
      }

      return createRoutineVersionDraft({
        academicYearId: args.academicYearId,
        title: args.title,
        note: args.note,
        effectiveFrom,
        actorId: ctx.auth.userId,
      });
    },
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
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");

      const effectiveFrom = args.effectiveFrom ? new Date(args.effectiveFrom) : undefined;
      if (args.effectiveFrom && isNaN(effectiveFrom!.getTime())) {
        throw new Error("Invalid effectiveFrom date");
      }

      return updateRoutineVersionDraft({
        id: args.id,
        title: args.title,
        note: args.note,
        effectiveFrom,
        actorId: ctx.auth.userId,
      });
    },
  }),
);

builder.mutationField("publishRoutineVersion", (t) =>
  t.field({
    type: RoutineVersionRef,
    authScopes: { hasPermission: "routine:edit" },
    args: {
      id: t.arg.string({ required: true }),
    },
    resolve: async (_r, args, ctx) => {
      if (!ctx.auth) throw new ForbiddenError("Unauthenticated");

      return publishRoutineVersion(args.id, ctx.auth.userId);
    },
  }),
);