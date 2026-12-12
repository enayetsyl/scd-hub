/**
 * TripProgram resolvers (picnic planner phase P2).
 *
 * Queries:
 *   tripProgram(tripId: String!): TripProgram! — trip:view
 *   tripGames(activeOnly: Boolean): [TripGame!]! — trip:view
 *
 * Mutations (trip:manage):
 *   upsertTripGame(...)
 *   setTripSchedule(...)
 *   setTripDuties(...)
 *   setTripRounds(...)
 *   autoTripRotation(...)
 *   setTripEquipment(...)
 *   buildTripEquipmentFromGames(...)
 *   setTripEquipmentPacked(...)
 */
import type { Permission } from "@scd/shared";
import { builder } from "../../../schema";
import {
  getTripProgram,
  listTripGames,
  upsertTripGame,
  setTripSchedule,
  setTripDuties,
  setTripRounds,
  autoTripRotation,
  setTripEquipment,
  buildTripEquipmentFromGames,
  setTripEquipmentPacked,
  type TripGameOut,
  type TripScheduleItemOut,
  type TripDutyOut,
  type TripRoundOut,
  type TripRoundCellOut,
  type TripEquipmentItemOut,
  type TripFlowStepOut,
  type TripEquipmentFlowOut,
  type TripProgramOut,
} from "../services/TripProgramService";

const VIEW = { hasAnyPermission: ["trip:view", "trip:manage"] as Permission[] };
const MANAGE = { hasAnyPermission: ["trip:manage"] as Permission[] };

// TripGame
const TripGameItemRef = builder.objectRef<{ itemBn: string; qty: number }>("TripGameItem");
TripGameItemRef.implement({
  fields: (t) => ({
    itemBn: t.exposeString("itemBn"),
    qty: t.exposeInt("qty"),
  }),
});

const TripGameRef = builder.objectRef<TripGameOut>("TripGame");
TripGameRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    nameBn: t.exposeString("nameBn"),
    rulesBn: t.exposeString("rulesBn"),
    equipment: t.field({ type: [TripGameItemRef], resolve: (r) => r.equipment }),
    minPlayers: t.int({ nullable: true, resolve: (r) => r.minPlayers }),
    forClassesBn: t.string({ nullable: true, resolve: (r) => r.forClassesBn }),
    active: t.exposeBoolean("active"),
  }),
});

// TripScheduleItem
const TripScheduleItemRef = builder.objectRef<TripScheduleItemOut>("TripScheduleItem");
TripScheduleItemRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    startAt: t.exposeString("startAt"),
    endAt: t.string({ nullable: true, resolve: (r) => r.endAt }),
    titleBn: t.exposeString("titleBn"),
    whoBn: t.string({ nullable: true, resolve: (r) => r.whoBn }),
    order: t.exposeInt("order"),
  }),
});

// TripDuty
const TripDutyRef = builder.objectRef<TripDutyOut>("TripDuty");
TripDutyRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    titleBn: t.exposeString("titleBn"),
    staffIds: t.exposeStringList("staffIds"),
    staffNames: t.exposeStringList("staffNames"),
    noteBn: t.string({ nullable: true, resolve: (r) => r.noteBn }),
    order: t.exposeInt("order"),
  }),
});

// TripRoundCell
const TripRoundCellRef = builder.objectRef<TripRoundCellOut>("TripRoundCell");
TripRoundCellRef.implement({
  fields: (t) => ({
    gameGroupId: t.exposeString("gameGroupId"),
    gameGroupNameBn: t.exposeString("gameGroupNameBn"),
    gameId: t.string({ nullable: true, resolve: (r) => r.gameId }),
    gameNameBn: t.string({ nullable: true, resolve: (r) => r.gameNameBn }),
  }),
});

// TripRound
const TripRoundRef = builder.objectRef<TripRoundOut>("TripRound");
TripRoundRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    order: t.exposeInt("order"),
    startAt: t.exposeString("startAt"),
    endAt: t.string({ nullable: true, resolve: (r) => r.endAt }),
    cells: t.field({ type: [TripRoundCellRef], resolve: (r) => r.cells }),
  }),
});

// TripEquipmentItem
const TripEquipmentItemRef = builder.objectRef<TripEquipmentItemOut>("TripEquipmentItem");
TripEquipmentItemRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    itemBn: t.exposeString("itemBn"),
    qty: t.exposeInt("qty"),
    kind: t.exposeString("kind"),
    whoBn: t.string({ nullable: true, resolve: (r) => r.whoBn }),
    noteBn: t.string({ nullable: true, resolve: (r) => r.noteBn }),
    packed: t.exposeBoolean("packed"),
    order: t.exposeInt("order"),
  }),
});

// TripFlowStep
const TripFlowStepRef = builder.objectRef<TripFlowStepOut>("TripFlowStep");
TripFlowStepRef.implement({
  fields: (t) => ({
    round: t.exposeInt("round"),
    fromGroupNameBn: t.string({ nullable: true, resolve: (r) => r.fromGroupNameBn }),
    toGroupNameBn: t.exposeString("toGroupNameBn"),
  }),
});

// TripEquipmentFlow
const TripEquipmentFlowRef = builder.objectRef<TripEquipmentFlowOut>("TripEquipmentFlow");
TripEquipmentFlowRef.implement({
  fields: (t) => ({
    gameId: t.exposeString("gameId"),
    gameNameBn: t.exposeString("gameNameBn"),
    steps: t.field({ type: [TripFlowStepRef], resolve: (r) => r.steps }),
  }),
});

// TripProgram
const TripProgramRef = builder.objectRef<TripProgramOut>("TripProgram");
TripProgramRef.implement({
  fields: (t) => ({
    schedule: t.field({ type: [TripScheduleItemRef], resolve: (r) => r.schedule }),
    duties: t.field({ type: [TripDutyRef], resolve: (r) => r.duties }),
    rounds: t.field({ type: [TripRoundRef], resolve: (r) => r.rounds }),
    equipment: t.field({ type: [TripEquipmentItemRef], resolve: (r) => r.equipment }),
    flow: t.field({ type: [TripEquipmentFlowRef], resolve: (r) => r.flow }),
    myDutyIds: t.exposeStringList("myDutyIds"),
    canManage: t.exposeBoolean("canManage"),
  }),
});

// Queries
builder.queryField("tripProgram", (t) =>
  t.field({
    type: TripProgramRef,
    authScopes: VIEW,
    args: { tripId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => getTripProgram(ctx, a.tripId),
  }),
);

builder.queryField("tripGames", (t) =>
  t.field({
    type: [TripGameRef],
    authScopes: VIEW,
    args: { activeOnly: t.arg.boolean({ required: false, defaultValue: true }) },
    resolve: (_r, a, ctx) => listTripGames(ctx, a.activeOnly !== false),
  }),
);

// Mutations
builder.mutationField("upsertTripGame", (t) =>
  t.field({
    type: TripGameRef,
    authScopes: MANAGE,
    args: {
      gameId: t.arg.string({ required: false }),
      nameBn: t.arg.string({ required: true }),
      rulesBn: t.arg.string({ required: true }),
      itemBns: t.arg.stringList({ required: true }),
      qtys: t.arg.intList({ required: true }),
      minPlayers: t.arg.int({ required: false }),
      forClassesBn: t.arg.string({ required: false }),
      active: t.arg.boolean({ required: true, defaultValue: true }),
    },
    resolve: (_r, a, ctx) =>
      upsertTripGame(ctx, {
        gameId: a.gameId,
        nameBn: a.nameBn,
        rulesBn: a.rulesBn,
        itemBns: a.itemBns,
        qtys: a.qtys,
        minPlayers: a.minPlayers,
        forClassesBn: a.forClassesBn,
        active: a.active,
      }),
  }),
);

builder.mutationField("setTripSchedule", (t) =>
  t.field({
    type: [TripScheduleItemRef],
    authScopes: MANAGE,
    args: {
      tripId: t.arg.string({ required: true }),
      startAts: t.arg.stringList({ required: true }),
      endAts: t.arg.stringList({ required: true }),
      titleBns: t.arg.stringList({ required: true }),
      whoBns: t.arg.stringList({ required: true }),
    },
    resolve: (_r, a, ctx) => setTripSchedule(ctx, a.tripId, a.startAts, a.endAts, a.titleBns, a.whoBns),
  }),
);

builder.mutationField("setTripDuties", (t) =>
  t.field({
    type: [TripDutyRef],
    authScopes: MANAGE,
    args: {
      tripId: t.arg.string({ required: true }),
      titleBns: t.arg.stringList({ required: true }),
      staffIdsCsv: t.arg.stringList({ required: true }),
      noteBns: t.arg.stringList({ required: true }),
    },
    resolve: (_r, a, ctx) => setTripDuties(ctx, a.tripId, a.titleBns, a.staffIdsCsv, a.noteBns),
  }),
);

builder.mutationField("setTripRounds", (t) =>
  t.field({
    type: [TripRoundRef],
    authScopes: MANAGE,
    args: {
      tripId: t.arg.string({ required: true }),
      startAts: t.arg.stringList({ required: true }),
      endAts: t.arg.stringList({ required: true }),
      gameGroupIds: t.arg.stringList({ required: true }),
      gameIdsByRound: t.arg.stringList({ required: true }),
    },
    resolve: (_r, a, ctx) => setTripRounds(ctx, a.tripId, a.startAts, a.endAts, a.gameGroupIds, a.gameIdsByRound),
  }),
);

builder.mutationField("autoTripRotation", (t) =>
  t.field({
    type: [TripRoundRef],
    authScopes: MANAGE,
    args: {
      tripId: t.arg.string({ required: true }),
      gameIds: t.arg.stringList({ required: true }),
      startAt: t.arg.string({ required: true }),
      minutesPerRound: t.arg.int({ required: true }),
    },
    resolve: (_r, a, ctx) => autoTripRotation(ctx, a.tripId, a.gameIds, a.startAt, a.minutesPerRound),
  }),
);

builder.mutationField("setTripEquipment", (t) =>
  t.field({
    type: [TripEquipmentItemRef],
    authScopes: MANAGE,
    args: {
      tripId: t.arg.string({ required: true }),
      itemBns: t.arg.stringList({ required: true }),
      qtys: t.arg.intList({ required: true }),
      kinds: t.arg.stringList({ required: true }),
      whoBns: t.arg.stringList({ required: true }),
      noteBns: t.arg.stringList({ required: true }),
      packeds: t.arg.booleanList({ required: true }),
    },
    resolve: (_r, a, ctx) =>
      setTripEquipment(ctx, a.tripId, a.itemBns, a.qtys, a.kinds, a.whoBns, a.noteBns, a.packeds),
  }),
);

builder.mutationField("buildTripEquipmentFromGames", (t) =>
  t.field({
    type: [TripEquipmentItemRef],
    authScopes: MANAGE,
    args: { tripId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => buildTripEquipmentFromGames(ctx, a.tripId),
  }),
);

builder.mutationField("setTripEquipmentPacked", (t) =>
  t.field({
    type: TripEquipmentItemRef,
    authScopes: MANAGE,
    args: {
      tripId: t.arg.string({ required: true }),
      itemId: t.arg.string({ required: true }),
      packed: t.arg.boolean({ required: true }),
    },
    resolve: (_r, a, ctx) => setTripEquipmentPacked(ctx, a.tripId, a.itemId, a.packed),
  }),
);