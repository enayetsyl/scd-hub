/**
 * Trip day-change resolvers (owner, 12 Dec 2026): move children between groups / vehicles, hand a
 * group to another teacher, put groups in one vehicle, mark a child as left part-way, and the log.
 * authScope trip:view here; the service checks supervisor / group-leader rights per change.
 */
import type { Permission } from "@scd/shared";
import { builder } from "../../../schema";
import {
  handOverTripGroup,
  moveTripGroupsToVehicle,
  moveTripPeople,
  setTripPersonLeft,
  tripDayChanges,
  type TripDayChange,
} from "../services/TripDayService";
import { TripPersonRef } from "./trips";

const VIEW = { hasAnyPermission: ["trip:view"] as Permission[] };

const TripDayChangeRef = builder.objectRef<TripDayChange>("TripDayChange");
TripDayChangeRef.implement({
  fields: (t) => ({
    at: t.exposeString("at"),
    byName: t.exposeString("byName"),
    summaryBn: t.exposeString("summaryBn"),
  }),
});

builder.queryField("tripDayChanges", (t) =>
  t.field({
    type: [TripDayChangeRef],
    authScopes: VIEW,
    args: { tripId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => tripDayChanges(ctx, a.tripId),
  }),
);

builder.mutationField("moveTripPeople", (t) =>
  t.field({
    type: [TripPersonRef],
    authScopes: VIEW,
    args: {
      tripId: t.arg.string({ required: true }),
      personIds: t.arg.stringList({ required: true }),
      toCareGroupId: t.arg.string({ required: false }),
      toVehicleGroupId: t.arg.string({ required: false }),
    },
    resolve: (_r, a, ctx) => moveTripPeople(ctx, a.tripId, a.personIds, a.toCareGroupId, a.toVehicleGroupId),
  }),
);

builder.mutationField("handOverTripGroup", (t) =>
  t.field({
    type: "Boolean",
    authScopes: VIEW,
    args: { tripId: t.arg.string({ required: true }), groupId: t.arg.string({ required: true }), newLeaderStaffId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => handOverTripGroup(ctx, a.tripId, a.groupId, a.newLeaderStaffId),
  }),
);

builder.mutationField("moveTripGroupsToVehicle", (t) =>
  t.field({
    type: "Int",
    authScopes: VIEW,
    args: { tripId: t.arg.string({ required: true }), careGroupIds: t.arg.stringList({ required: true }), vehicleGroupId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => moveTripGroupsToVehicle(ctx, a.tripId, a.careGroupIds, a.vehicleGroupId),
  }),
);

builder.mutationField("setTripPersonLeft", (t) =>
  t.field({
    type: TripPersonRef,
    authScopes: VIEW,
    args: {
      tripId: t.arg.string({ required: true }),
      personId: t.arg.string({ required: true }),
      left: t.arg.boolean({ required: true }),
      leftWithBn: t.arg.string({ required: false }),
    },
    resolve: (_r, a, ctx) => setTripPersonLeft(ctx, a.tripId, a.personId, a.left, a.leftWithBn),
  }),
);
