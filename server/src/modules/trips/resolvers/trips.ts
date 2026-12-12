/**
 * Trip resolvers (Trip day mode, phase "day").
 *
 * Queries:
 *   trips                       — trip:view; newest dateKey first
 *   trip(id: String!)           — trip:view
 *   tripCountStatus(tripId, checkpointKey) — trip:view; every CARE group in order
 *
 * Mutations:
 *   submitTripHeadCount(tripId, groupId, checkpointKey, missingPersonIds) — trip:count (or trip:manage)
 *   setTripPersonAbsent(tripId, personId, absent) — trip:manage, or that CARE group's leader/helper (trip:count)
 */
import type { Permission } from "@scd/shared";
import { builder } from "../../../schema";
import {
  getTripCountStatus,
  getTripDetail,
  listTrips,
  setTripPersonAbsent,
  submitTripHeadCount,
  type TripDetail,
  type TripGroupCountOut,
  type TripPersonOut,
  type TripRow,
} from "../services/TripService";

export const TripRowRef = builder.objectRef<TripRow>("Trip");
TripRowRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    nameBn: t.exposeString("nameBn"),
    dateKey: t.exposeString("dateKey"),
    placeBn: t.exposeString("placeBn"),
    departAt: t.string({ nullable: true, resolve: (r) => r.departAt }),
    returnAt: t.string({ nullable: true, resolve: (r) => r.returnAt }),
    status: t.exposeString("status"),
  }),
});

export const TripCheckpointRef = builder.objectRef<TripDetail["checkpoints"][number]>("TripCheckpoint");
TripCheckpointRef.implement({
  fields: (t) => ({
    key: t.exposeString("key"),
    labelBn: t.exposeString("labelBn"),
    order: t.exposeInt("order"),
  }),
});

export const TripGroupRef = builder.objectRef<TripDetail["groups"][number]>("TripGroup");
TripGroupRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    kind: t.exposeString("kind"),
    code: t.exposeString("code"),
    nameBn: t.exposeString("nameBn"),
    leaderName: t.string({ nullable: true, resolve: (r) => r.leaderName }),
    leaderStaffId: t.string({ nullable: true, resolve: (r) => r.leaderStaffId }),
    helperNames: t.exposeStringList("helperNames"),
    helperStaffIds: t.exposeStringList("helperStaffIds"),
    capacity: t.int({ nullable: true, resolve: (r) => r.capacity }),
    order: t.exposeInt("order"),
    memberIds: t.exposeStringList("memberIds"),
  }),
});

export const TripPersonRef = builder.objectRef<TripPersonOut>("TripPerson");
TripPersonRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    kind: t.exposeString("kind"),
    nameBn: t.exposeString("nameBn"),
    classLabelBn: t.string({ nullable: true, resolve: (r) => r.classLabelBn }),
    gender: t.exposeString("gender"),
    careGroupId: t.string({ nullable: true, resolve: (r) => r.careGroupId }),
    gameGroupId: t.string({ nullable: true, resolve: (r) => r.gameGroupId }),
    vehicleGroupId: t.string({ nullable: true, resolve: (r) => r.vehicleGroupId }),
    seatLabelBn: t.string({ nullable: true, resolve: (r) => r.seatLabelBn }),
    withPersonId: t.string({ nullable: true, resolve: (r) => r.withPersonId }),
    noteBn: t.string({ nullable: true, resolve: (r) => r.noteBn }),
    absent: t.exposeBoolean("absent"),
    staffId: t.string({ nullable: true, resolve: (r) => r.staffId }),
    leftAt: t.string({ nullable: true, resolve: (r) => r.leftAt }),
    leftWithBn: t.string({ nullable: true, resolve: (r) => r.leftWithBn }),
  }),
});

const TripDetailRef = builder.objectRef<TripDetail>("TripDetail");
TripDetailRef.implement({
  fields: (t) => ({
    trip: t.field({ type: TripRowRef, resolve: (r) => r.trip }),
    checkpoints: t.field({ type: [TripCheckpointRef], resolve: (r) => r.checkpoints }),
    groups: t.field({ type: [TripGroupRef], resolve: (r) => r.groups }),
    people: t.field({ type: [TripPersonRef], resolve: (r) => r.people }),
    myGroupIds: t.exposeStringList("myGroupIds"),
    countGroupIds: t.exposeStringList("countGroupIds"),
    canManage: t.exposeBoolean("canManage"),
    myPersonId: t.string({ nullable: true, resolve: (r) => r.myPersonId }),
  }),
});

const TripGroupCountRef = builder.objectRef<TripGroupCountOut>("TripGroupCount");
TripGroupCountRef.implement({
  fields: (t) => ({
    groupId: t.exposeString("groupId"),
    groupNameBn: t.exposeString("groupNameBn"),
    leaderName: t.string({ nullable: true, resolve: (r) => r.leaderName }),
    expected: t.exposeInt("expected"),
    present: t.int({ nullable: true, resolve: (r) => r.present }),
    missingNames: t.exposeStringList("missingNames"),
    countedByName: t.string({ nullable: true, resolve: (r) => r.countedByName }),
    at: t.string({ nullable: true, resolve: (r) => r.at }),
    reported: t.exposeBoolean("reported"),
  }),
});

const VIEW = { hasAnyPermission: ["trip:view", "trip:manage"] as Permission[] };
const COUNT = { hasAnyPermission: ["trip:count", "trip:manage"] as Permission[] };


builder.queryField("trips", (t) =>
  t.field({ type: [TripRowRef], authScopes: VIEW, resolve: (_r, _a, ctx) => listTrips(ctx) }),
);

builder.queryField("trip", (t) =>
  t.field({
    type: TripDetailRef,
    authScopes: VIEW,
    args: { id: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => getTripDetail(ctx, a.id),
  }),
);

builder.queryField("tripCountStatus", (t) =>
  t.field({
    type: [TripGroupCountRef],
    authScopes: VIEW,
    args: { tripId: t.arg.string({ required: true }), checkpointKey: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => getTripCountStatus(ctx, a.tripId, a.checkpointKey),
  }),
);

builder.mutationField("submitTripHeadCount", (t) =>
  t.field({
    type: TripGroupCountRef,
    authScopes: COUNT,
    args: {
      tripId: t.arg.string({ required: true }),
      groupId: t.arg.string({ required: true }),
      checkpointKey: t.arg.string({ required: true }),
      missingPersonIds: t.arg.stringList({ required: true }),
    },
    resolve: (_r, a, ctx) =>
      submitTripHeadCount(ctx, {
        tripId: a.tripId,
        groupId: a.groupId,
        checkpointKey: a.checkpointKey,
        missingPersonIds: a.missingPersonIds,
      }),
  }),
);

builder.mutationField("setTripPersonAbsent", (t) =>
  t.field({
    type: TripPersonRef,
    authScopes: COUNT,
    args: { tripId: t.arg.string({ required: true }), personId: t.arg.string({ required: true }), absent: t.arg.boolean({ required: true }) },
    resolve: (_r, a, ctx) => setTripPersonAbsent(ctx, a.tripId, a.personId, a.absent),
  }),
);