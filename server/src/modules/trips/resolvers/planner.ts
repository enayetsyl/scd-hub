/**
 * Trip planner resolvers (picnic planner phase P2).
 *
 * Queries (all trip:manage):
 *   tripCandidateStudents(tripId)  — every ACTIVE student of current academic year
 *   tripCandidateStaff(tripId)     — active TEACHER/OFFICE/PRINCIPAL users
 *   tripPlanCheck(tripId)          — plan warnings
 *
 * Mutations (all trip:manage; each returns what is listed):
 *   createTrip(nameBn, dateKey, placeBn, departAt, returnAt, copyFromTripId) — Trip
 *   updateTrip(tripId, nameBn, dateKey, placeBn, departAt, returnAt, status) — Trip
 *   setTripCheckpoints(tripId, labels, keys) — [TripCheckpoint]
 *   deleteTrip(tripId) — Boolean
 *   upsertTripGroup(tripId, groupId, kind, nameBn, leaderStaffId, helperStaffIds, capacity) — TripGroup
 *   deleteTripGroup(tripId, groupId) — Boolean
 *   addTripStudents(tripId, studentIds) — [TripPerson]
 *   addTripStaff(tripId, userIds) — [TripPerson]
 *   addTripGuest(tripId, kind, nameBn, gender, classLabelBn, withPersonId) — TripPerson
 *   updateTripPerson(tripId, personId, gender, careGroupId, gameGroupId, vehicleGroupId, seatLabelBn, withPersonId, noteBn) — TripPerson
 *   assignTripPeople(tripId, personIds, kind, groupId) — [TripPerson]
 *   removeTripPerson(tripId, personId) — Boolean
 */
import type { Permission } from "@scd/shared";
import { builder } from "../../../schema";
import {
  addTripGuest,
  addTripStaff,
  addTripStudents,
  assignTripPeople,
  createTrip,
  deleteTrip,
  deleteTripGroup,
  tripCandidateStaff,
  tripCandidateStudents,
  tripPlanCheck,
  updateTrip,
  updateTripPerson,
  upsertTripGroup,
  removeTripPerson,
  setTripCheckpoints,
  type TripCandidateStudent,
  type TripCandidateStaff,
  type TripPlanWarning,
} from "../services/TripPlannerService";
import { TripCheckpointRef, TripGroupRef, TripPersonRef, TripRowRef } from "./trips";

const MANAGE = { hasAnyPermission: ["trip:manage"] as Permission[] };

const TripCandidateStudentRef = builder.objectRef<TripCandidateStudent>("TripCandidateStudent");
TripCandidateStudentRef.implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    nameBn: t.exposeString("nameBn"),
    classLabelBn: t.exposeString("classLabelBn"),
    gender: t.exposeString("gender"),
    onTrip: t.exposeBoolean("onTrip"),
  }),
});

const TripCandidateStaffRef = builder.objectRef<TripCandidateStaff>("TripCandidateStaff");
TripCandidateStaffRef.implement({
  fields: (t) => ({
    userId: t.exposeString("userId"),
    name: t.exposeString("name"),
    role: t.exposeString("role"),
    onTrip: t.exposeBoolean("onTrip"),
  }),
});

const TripPlanWarningRef = builder.objectRef<TripPlanWarning>("TripPlanWarning");
TripPlanWarningRef.implement({
  fields: (t) => ({
    kind: t.exposeString("kind"),
    messageBn: t.exposeString("messageBn"),
    groupId: t.string({ nullable: true, resolve: (r) => r.groupId }),
    personIds: t.exposeStringList("personIds"),
  }),
});

// Queries
builder.queryField("tripCandidateStudents", (t) =>
  t.field({
    type: [TripCandidateStudentRef],
    authScopes: MANAGE,
    args: { tripId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => tripCandidateStudents(ctx, a.tripId),
  }),
);

builder.queryField("tripCandidateStaff", (t) =>
  t.field({
    type: [TripCandidateStaffRef],
    authScopes: MANAGE,
    args: { tripId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => tripCandidateStaff(ctx, a.tripId),
  }),
);

builder.queryField("tripPlanCheck", (t) =>
  t.field({
    type: [TripPlanWarningRef],
    authScopes: MANAGE,
    args: { tripId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => tripPlanCheck(ctx, a.tripId),
  }),
);

// Mutations
builder.mutationField("createTrip", (t) =>
  t.field({
    type: TripRowRef,
    authScopes: MANAGE,
    args: {
      nameBn: t.arg.string({ required: true }),
      dateKey: t.arg.string({ required: true }),
      placeBn: t.arg.string({ required: true }),
      departAt: t.arg.string({ required: false }),
      returnAt: t.arg.string({ required: false }),
      copyFromTripId: t.arg.string({ required: false }),
    },
    resolve: (_r, a, ctx) =>
      createTrip(ctx, {
        nameBn: a.nameBn,
        dateKey: a.dateKey,
        placeBn: a.placeBn,
        departAt: a.departAt,
        returnAt: a.returnAt,
        copyFromTripId: a.copyFromTripId,
      }),
  }),
);

builder.mutationField("updateTrip", (t) =>
  t.field({
    type: TripRowRef,
    authScopes: MANAGE,
    args: {
      tripId: t.arg.string({ required: true }),
      nameBn: t.arg.string({ required: true }),
      dateKey: t.arg.string({ required: true }),
      placeBn: t.arg.string({ required: true }),
      departAt: t.arg.string({ required: false }),
      returnAt: t.arg.string({ required: false }),
      status: t.arg.string({ required: true }),
    },
    resolve: (_r, a, ctx) =>
      updateTrip(ctx, a.tripId, {
        nameBn: a.nameBn,
        dateKey: a.dateKey,
        placeBn: a.placeBn,
        departAt: a.departAt,
        returnAt: a.returnAt,
        status: a.status,
      }),
  }),
);

builder.mutationField("setTripCheckpoints", (t) =>
  t.field({
    type: [TripCheckpointRef],
    authScopes: MANAGE,
    args: {
      tripId: t.arg.string({ required: true }),
      labels: t.arg.stringList({ required: true }),
      keys: t.arg.stringList({ required: true }),
    },
    resolve: (_r, a, ctx) => setTripCheckpoints(ctx, a.tripId, a.labels, a.keys),
  }),
);

builder.mutationField("deleteTrip", (t) =>
  t.field({
    type: "Boolean",
    authScopes: MANAGE,
    args: { tripId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => deleteTrip(ctx, a.tripId),
  }),
);

builder.mutationField("upsertTripGroup", (t) =>
  t.field({
    type: TripGroupRef,
    authScopes: MANAGE,
    args: {
      tripId: t.arg.string({ required: true }),
      groupId: t.arg.string({ required: false }),
      kind: t.arg.string({ required: true }),
      nameBn: t.arg.string({ required: true }),
      leaderStaffId: t.arg.string({ required: false }),
      helperStaffIds: t.arg.stringList({ required: true }),
      capacity: t.arg.int({ required: false }),
    },
    resolve: (_r, a, ctx) =>
      upsertTripGroup(ctx, {
        tripId: a.tripId,
        groupId: a.groupId,
        kind: a.kind,
        nameBn: a.nameBn,
        leaderStaffId: a.leaderStaffId,
        helperStaffIds: a.helperStaffIds,
        capacity: a.capacity,
      }),
  }),
);

builder.mutationField("deleteTripGroup", (t) =>
  t.field({
    type: "Boolean",
    authScopes: MANAGE,
    args: { tripId: t.arg.string({ required: true }), groupId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => deleteTripGroup(ctx, a.tripId, a.groupId),
  }),
);

builder.mutationField("addTripStudents", (t) =>
  t.field({
    type: [TripPersonRef],
    authScopes: MANAGE,
    args: { tripId: t.arg.string({ required: true }), studentIds: t.arg.stringList({ required: true }) },
    resolve: (_r, a, ctx) => addTripStudents(ctx, a.tripId, a.studentIds),
  }),
);

builder.mutationField("addTripStaff", (t) =>
  t.field({
    type: [TripPersonRef],
    authScopes: MANAGE,
    args: { tripId: t.arg.string({ required: true }), userIds: t.arg.stringList({ required: true }) },
    resolve: (_r, a, ctx) => addTripStaff(ctx, a.tripId, a.userIds),
  }),
);

builder.mutationField("addTripGuest", (t) =>
  t.field({
    type: TripPersonRef,
    authScopes: MANAGE,
    args: {
      tripId: t.arg.string({ required: true }),
      kind: t.arg.string({ required: true }),
      nameBn: t.arg.string({ required: true }),
      gender: t.arg.string({ required: true }),
      classLabelBn: t.arg.string({ required: false }),
      withPersonId: t.arg.string({ required: false }),
    },
    resolve: (_r, a, ctx) =>
      addTripGuest(ctx, {
        tripId: a.tripId,
        kind: a.kind,
        nameBn: a.nameBn,
        gender: a.gender,
        classLabelBn: a.classLabelBn,
        withPersonId: a.withPersonId,
      }),
  }),
);

builder.mutationField("updateTripPerson", (t) =>
  t.field({
    type: TripPersonRef,
    authScopes: MANAGE,
    args: {
      tripId: t.arg.string({ required: true }),
      personId: t.arg.string({ required: true }),
      gender: t.arg.string({ required: true }),
      careGroupId: t.arg.string({ required: false }),
      gameGroupId: t.arg.string({ required: false }),
      vehicleGroupId: t.arg.string({ required: false }),
      seatLabelBn: t.arg.string({ required: false }),
      withPersonId: t.arg.string({ required: false }),
      noteBn: t.arg.string({ required: false }),
    },
    resolve: (_r, a, ctx) =>
      updateTripPerson(ctx, {
        tripId: a.tripId,
        personId: a.personId,
        gender: a.gender,
        careGroupId: a.careGroupId,
        gameGroupId: a.gameGroupId,
        vehicleGroupId: a.vehicleGroupId,
        seatLabelBn: a.seatLabelBn,
        withPersonId: a.withPersonId,
        noteBn: a.noteBn,
      }),
  }),
);

builder.mutationField("assignTripPeople", (t) =>
  t.field({
    type: [TripPersonRef],
    authScopes: MANAGE,
    args: {
      tripId: t.arg.string({ required: true }),
      personIds: t.arg.stringList({ required: true }),
      kind: t.arg.string({ required: true }),
      groupId: t.arg.string({ required: false }),
    },
    resolve: (_r, a, ctx) =>
      assignTripPeople(ctx, a.tripId, a.personIds, a.kind, a.groupId),
  }),
);

builder.mutationField("removeTripPerson", (t) =>
  t.field({
    type: "Boolean",
    authScopes: MANAGE,
    args: { tripId: t.arg.string({ required: true }), personId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => removeTripPerson(ctx, a.tripId, a.personId),
  }),
);