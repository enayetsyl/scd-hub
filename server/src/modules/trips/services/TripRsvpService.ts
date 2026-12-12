/**
 * Trip RSVP (picnic planner P1): a trip is linked to the per-child pop-up that asked families
 * "is your child coming?". The planner shows each child's latest answer and adds every child who
 * answered a chosen option to the trip in one go. Guardian answers are school data: trip:manage only.
 */
import { Types } from "mongoose";
import { callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { writeAudit } from "../../platform/services/AuditService";
import { PopupNotice } from "../../popup-notices/models/PopupNotice";
import { popupNoticeReport } from "../../popup-notices/services/PopupNoticeService";
import { Trip, TripPerson } from "../models";
import { addTripStudents, tripRowOut } from "./TripPlannerService";
import type { TripPersonOut, TripRow } from "./TripService";

export const TRIP_RSVP_ERRORS_BN = {
  forbidden: "এই কাজের অনুমতি আপনার নেই",
  notFound: "ভ্রমণটি পাওয়া যায়নি",
  popupNotFound: "পপ-আপ নোটিশটি পাওয়া যায়নি",
  notPerChild: "এই পপ-আপে প্রতিটি সন্তানের আলাদা উত্তর নেওয়া হয়নি — অন্য একটি বাছাই করুন",
  noPopup: "এই ভ্রমণের সাথে কোনো পপ-আপ যুক্ত নেই",
} as const;

/** trip:manage AND popup_notice:view — guardians' answers are pop-up report data (both can be granted separately). */
function requireManage(ctx: AppContext): Types.ObjectId {
  if (!ctx.auth || !callerHasPermission(ctx.auth, "trip:manage") || !callerHasPermission(ctx.auth, "popup_notice:view")) {
    throw new ForbiddenError(TRIP_RSVP_ERRORS_BN.forbidden);
  }
  return new Types.ObjectId(ctx.auth.userId);
}

async function tripOrThrow(tripId: string) {
  const trip = Types.ObjectId.isValid(tripId) ? await Trip.findById(tripId).lean() : null;
  if (!trip) throw new Error(TRIP_RSVP_ERRORS_BN.notFound);
  return trip;
}

export interface TripPopupOption {
  id: string;
  titleBn: string;
  status: string;
  createdDateKey: string;
}

/** Per-child pop-ups to link, newest first. */
export async function tripPopupOptions(ctx: AppContext): Promise<TripPopupOption[]> {
  requireManage(ctx);
  const rows = await PopupNotice.find({ perChild: true, status: { $ne: "DRAFT" } }, { titleBn: 1, status: 1, createdAt: 1 })
    .sort({ createdAt: -1 })
    .limit(30)
    .lean();
  return rows.map((n) => ({ id: n._id.toString(), titleBn: n.titleBn, status: n.status, createdDateKey: n.createdAt.toISOString().slice(0, 10) }));
}

export async function linkTripPopup(ctx: AppContext, tripId: string, popupNoticeId: string | null | undefined): Promise<TripRow> {
  const actorId = requireManage(ctx);
  const trip = await tripOrThrow(tripId);
  const id = (popupNoticeId ?? "").trim();
  if (id) {
    const n = Types.ObjectId.isValid(id) ? await PopupNotice.findById(id, { perChild: 1 }).lean() : null;
    if (!n) throw new Error(TRIP_RSVP_ERRORS_BN.popupNotFound);
    if (!n.perChild) throw new Error(TRIP_RSVP_ERRORS_BN.notPerChild);
  }
  const updated = await Trip.findByIdAndUpdate(trip._id, id ? { $set: { popupNoticeId: new Types.ObjectId(id) } } : { $unset: { popupNoticeId: "" } }, { new: true }).lean();
  await writeAudit({
    eventKind: "TRIP_PLAN_CHANGED",
    actorId,
    targetId: trip._id,
    targetKind: "Trip",
    meta: { tripId: trip._id.toString(), action: id ? "linkPopup" : "unlinkPopup", ids: id ? [id] : [] },
  });
  return tripRowOut(updated!);
}

export interface TripRsvpChild {
  studentId: string;
  nameBn: string;
  classLabelBn: string;
  choiceId: string | null;
  choiceLabelBn: string;
  /** false = the family has no app login, so no answer can come */
  reachable: boolean;
  onTrip: boolean;
}

export interface TripRsvp {
  popupNoticeId: string;
  titleBn: string;
  choices: { choiceId: string; labelBn: string; count: number }[];
  childTotal: number;
  childAnswered: number;
  children: TripRsvpChild[];
}

export async function tripRsvp(ctx: AppContext, tripId: string): Promise<TripRsvp | null> {
  requireManage(ctx);
  const trip = await tripOrThrow(tripId);
  if (!trip.popupNoticeId) return null;
  const notice = await PopupNotice.findById(trip.popupNoticeId, { titleBn: 1 }).lean();
  if (!notice) return null;
  const [report, onTrip] = await Promise.all([
    popupNoticeReport(trip.popupNoticeId.toString()),
    TripPerson.find({ tripId: trip._id, kind: "STUDENT" }, { studentId: 1 }).lean(),
  ]);
  const onTripIds = new Set(onTrip.map((p) => p.studentId?.toString()));
  return {
    popupNoticeId: trip.popupNoticeId.toString(),
    titleBn: notice.titleBn,
    choices: report.choices.map((c) => ({ choiceId: c.id, labelBn: c.label, count: c.count })),
    childTotal: report.childTotal,
    childAnswered: report.childAnswered,
    children: report.children.map((c) => ({
      studentId: c.studentId,
      nameBn: c.name,
      classLabelBn: c.classLabel,
      choiceId: c.choiceId,
      choiceLabelBn: c.choiceLabel,
      reachable: c.reachable,
      onTrip: onTripIds.has(c.studentId),
    })),
  };
}

/** Adds every child whose latest answer is one of `choiceIds` (children already on the trip are skipped). */
export async function addTripStudentsFromRsvp(ctx: AppContext, tripId: string, choiceIds: string[]): Promise<TripPersonOut[]> {
  requireManage(ctx);
  const rsvp = await tripRsvp(ctx, tripId);
  if (!rsvp) throw new Error(TRIP_RSVP_ERRORS_BN.noPopup);
  const wanted = new Set(choiceIds);
  const ids = rsvp.children.filter((c) => c.choiceId && wanted.has(c.choiceId) && !c.onTrip).map((c) => c.studentId);
  return addTripStudents(ctx, tripId, ids);
}
