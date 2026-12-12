/**
 * Trip RSVP resolvers (picnic planner P1) — link a per-child pop-up and use its answers.
 * All trip:manage.
 */
import type { Permission } from "@scd/shared";
import { builder } from "../../../schema";
import {
  addTripStudentsFromRsvp,
  linkTripPopup,
  tripPopupOptions,
  tripRsvp,
  type TripPopupOption,
  type TripRsvp,
  type TripRsvpChild,
} from "../services/TripRsvpService";
import { TripPersonRef, TripRowRef } from "./trips";

// The service also requires trip:manage (scopes in one object are OR-ed, so it is checked there).
const MANAGE = { hasPermission: "popup_notice:view" as Permission };

const TripPopupOptionRef = builder.objectRef<TripPopupOption>("TripPopupOption");
TripPopupOptionRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    titleBn: t.exposeString("titleBn"),
    status: t.exposeString("status"),
    createdDateKey: t.exposeString("createdDateKey"),
  }),
});

const TripRsvpChoiceRef = builder.objectRef<TripRsvp["choices"][number]>("TripRsvpChoice");
TripRsvpChoiceRef.implement({
  fields: (t) => ({
    choiceId: t.exposeString("choiceId"),
    labelBn: t.exposeString("labelBn"),
    count: t.exposeInt("count"),
  }),
});

const TripRsvpChildRef = builder.objectRef<TripRsvpChild>("TripRsvpChild");
TripRsvpChildRef.implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    nameBn: t.exposeString("nameBn"),
    classLabelBn: t.exposeString("classLabelBn"),
    choiceId: t.string({ nullable: true, resolve: (r) => r.choiceId }),
    choiceLabelBn: t.exposeString("choiceLabelBn"),
    reachable: t.exposeBoolean("reachable"),
    onTrip: t.exposeBoolean("onTrip"),
  }),
});

const TripRsvpRef = builder.objectRef<TripRsvp>("TripRsvp");
TripRsvpRef.implement({
  fields: (t) => ({
    popupNoticeId: t.exposeString("popupNoticeId"),
    titleBn: t.exposeString("titleBn"),
    choices: t.field({ type: [TripRsvpChoiceRef], resolve: (r) => r.choices }),
    childTotal: t.exposeInt("childTotal"),
    childAnswered: t.exposeInt("childAnswered"),
    children: t.field({ type: [TripRsvpChildRef], resolve: (r) => r.children }),
  }),
});

builder.queryField("tripPopupOptions", (t) =>
  t.field({ type: [TripPopupOptionRef], authScopes: MANAGE, resolve: (_r, _a, ctx) => tripPopupOptions(ctx) }),
);

builder.queryField("tripRsvp", (t) =>
  t.field({
    type: TripRsvpRef,
    nullable: true,
    authScopes: MANAGE,
    args: { tripId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => tripRsvp(ctx, a.tripId),
  }),
);

builder.mutationField("linkTripPopup", (t) =>
  t.field({
    type: TripRowRef,
    authScopes: MANAGE,
    args: { tripId: t.arg.string({ required: true }), popupNoticeId: t.arg.string({ required: false }) },
    resolve: (_r, a, ctx) => linkTripPopup(ctx, a.tripId, a.popupNoticeId),
  }),
);

builder.mutationField("addTripStudentsFromRsvp", (t) =>
  t.field({
    type: [TripPersonRef],
    authScopes: MANAGE,
    args: { tripId: t.arg.string({ required: true }), choiceIds: t.arg.stringList({ required: true }) },
    resolve: (_r, a, ctx) => addTripStudentsFromRsvp(ctx, a.tripId, a.choiceIds),
  }),
);
