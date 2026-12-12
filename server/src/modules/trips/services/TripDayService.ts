/**
 * Trip day changes (owner, 12 Dec 2026) — what happens on the picnic day, from a phone:
 *  - move children from one teacher's care group to another (one, several or a whole group);
 *  - a teacher leaves early: another teacher takes over the group (handOverTripGroup);
 *  - several care groups ride together in one vehicle (moveTripGroupsToVehicle);
 *  - a child leaves part-way with a guardian / someone else (setTripPersonLeft): absent from then
 *    on, so later head counts drop them; counts already saved keep their numbers;
 *  - "did not come" is the day-mode absent mark (setTripPersonAbsent).
 * Who: trip:manage or a supervisor of the trip for everything; a care group's leader / helper for
 * their own children (move them, mark them left, hand over their own group).
 * Every change leaves a TRIP_DAY_CHANGED audit row with a Bangla summary; tripDayChanges lists them.
 */
import { Types } from "mongoose";
import { callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { User } from "../../foundation/models/User";
import { Audit } from "../../platform/models/Audit";
import { writeAudit } from "../../platform/services/AuditService";
import { Trip, TripGroup, TripPerson } from "../models";
import { getTripDetail, managesTrip, type TripPersonOut } from "./TripService";

export const TRIP_DAY_ERRORS_BN = {
  forbidden: "এই পরিবর্তনের অনুমতি আপনার নেই",
  notFound: "ভ্রমণটি পাওয়া যায়নি",
  groupNotFound: "দলটি পাওয়া যায়নি",
  personNotFound: "এই মানুষটিকে ভ্রমণে পাওয়া যায়নি",
  nothingToChange: "দল বা গাড়ি — অন্তত একটি বাছাই করুন",
  needWho: "কার সাথে গেল লিখুন (যেমন: মা, বাবা, চাচা)",
  staffNotOnTrip: "এই শিক্ষক এই ভ্রমণে নেই",
  noPeople: "কাউকে বাছাই করা হয়নি",
  notHere: "এই শিশু আজ আসেনি — আগে \"এসেছে\" করুন",
  notLeft: "এই শিশু চলে যায়নি",
} as const;

async function tripOrThrow(tripId: string) {
  const trip = Types.ObjectId.isValid(tripId) ? await Trip.findById(tripId).lean() : null;
  if (!trip) throw new Error(TRIP_DAY_ERRORS_BN.notFound);
  return trip;
}

async function groupOf(tripId: Types.ObjectId, groupId: string, kind: "CARE" | "VEHICLE") {
  const g = Types.ObjectId.isValid(groupId) ? await TripGroup.findOne({ _id: groupId, tripId, kind }).lean() : null;
  if (!g) throw new Error(TRIP_DAY_ERRORS_BN.groupNotFound);
  return g;
}

const leads = (g: { leaderStaffId?: Types.ObjectId; helperStaffIds?: Types.ObjectId[] } | null | undefined, userId: string) =>
  !!g && (g.leaderStaffId?.toString() === userId || (g.helperStaffIds ?? []).some((id) => id.toString() === userId));

/** Supervisor / manager, or the leader-or-helper of EVERY care group in `groupIds`. */
async function requireDayRights(ctx: AppContext, trip: { _id: Types.ObjectId; supervisorStaffIds?: Types.ObjectId[] }, groupIds: (Types.ObjectId | undefined)[]) {
  if (!ctx.auth || !callerHasPermission(ctx.auth, "trip:view")) throw new ForbiddenError(TRIP_DAY_ERRORS_BN.forbidden);
  if (managesTrip(ctx, trip)) return;
  const ids = [...new Set(groupIds.map((g) => g?.toString()))];
  if (!ids.length || ids.some((g) => !g)) throw new ForbiddenError(TRIP_DAY_ERRORS_BN.forbidden);
  const groups = await TripGroup.find({ _id: { $in: ids }, tripId: trip._id }).lean();
  if (groups.length !== ids.length || groups.some((g) => !leads(g, ctx.auth!.userId))) throw new ForbiddenError(TRIP_DAY_ERRORS_BN.forbidden);
}

async function log(ctx: AppContext, tripId: Types.ObjectId, action: string, summaryBn: string, ids: string[]) {
  await writeAudit({
    eventKind: "TRIP_DAY_CHANGED",
    actorId: new Types.ObjectId(ctx.auth!.userId),
    targetId: tripId,
    targetKind: "Trip",
    meta: { tripId: tripId.toString(), action, summaryBn, ids },
  });
}

async function peopleOut(ctx: AppContext, tripId: Types.ObjectId, ids: string[]): Promise<TripPersonOut[]> {
  const detail = await getTripDetail(ctx, tripId.toString());
  const want = new Set(ids);
  return detail.people.filter((p) => want.has(p.id));
}

const namesBn = (list: { nameBn: string }[]) => (list.length <= 4 ? list.map((p) => p.nameBn).join(", ") : `${list.slice(0, 3).map((p) => p.nameBn).join(", ")} ও আরও ${list.length - 3} জন`);

/** The vehicle most members of a care group ride in (clear winner only), ignoring the people being moved. */
export function mostCommonVehicleId(vehicleIds: (string | null | undefined)[]): string | null {
  const counts = new Map<string, number>();
  for (const v of vehicleIds) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (!ranked.length || (ranked[1] && ranked[1][1] === ranked[0][1])) return null;
  return ranked[0][0];
}

async function pickVehicleOfGroup(tripId: Types.ObjectId, careGroupId: Types.ObjectId, movingIds: string[]) {
  const members = await TripPerson.find({ tripId, careGroupId, _id: { $nin: movingIds } }, { vehicleGroupId: 1 }).lean();
  const best = mostCommonVehicleId(members.map((m) => m.vehicleGroupId?.toString()));
  return best ? TripGroup.findOne({ _id: best, tripId, kind: "VEHICLE" }).lean() : null;
}

/** Move people to another care group and/or vehicle (null = leave that one as it is). */
export async function moveTripPeople(
  ctx: AppContext,
  tripId: string,
  personIds: string[],
  toCareGroupId?: string | null,
  toVehicleGroupId?: string | null,
): Promise<TripPersonOut[]> {
  const trip = await tripOrThrow(tripId);
  const ids = [...new Set(personIds)].filter((id) => Types.ObjectId.isValid(id));
  if (!ids.length) throw new Error(TRIP_DAY_ERRORS_BN.noPeople);
  if (!toCareGroupId && !toVehicleGroupId) throw new Error(TRIP_DAY_ERRORS_BN.nothingToChange);
  const people = await TripPerson.find({ _id: { $in: ids }, tripId: trip._id }).lean();
  if (people.length !== ids.length) throw new Error(TRIP_DAY_ERRORS_BN.personNotFound);
  // A teacher may move their own children (to another group, or into a vehicle).
  await requireDayRights(ctx, trip, people.map((p) => p.careGroupId));

  const care = toCareGroupId ? await groupOf(trip._id, toCareGroupId, "CARE") : null;
  const vehicle = toVehicleGroupId ? await groupOf(trip._id, toVehicleGroupId, "VEHICLE") : null;
  const $set: Record<string, Types.ObjectId> = {};
  if (care) $set.careGroupId = care._id;
  if (vehicle) $set.vehicleGroupId = vehicle._id;
  // Moved to another care group with no vehicle named: ride where most of that group rides (tie / none → unchanged).
  let followed: { nameBn: string } | null = null;
  if (care && !vehicle) {
    const target = await pickVehicleOfGroup(trip._id, care._id, ids);
    if (target) {
      $set.vehicleGroupId = target._id;
      if (people.some((p) => p.vehicleGroupId?.toString() !== target._id.toString())) followed = target;
    }
  }
  await TripPerson.updateMany({ _id: { $in: ids }, tripId: trip._id }, { $set });

  const where = [care && `${care.nameBn} দলে`, (vehicle ?? followed) && `${(vehicle ?? followed)!.nameBn}-এ`].filter(Boolean).join(" ও ");
  await log(ctx, trip._id, "movePeople", `${namesBn(people)} → ${where}`, ids);
  return peopleOut(ctx, trip._id, ids);
}

/** A teacher leaves early (or swaps): another teacher on the trip becomes the care group's leader. */
export async function handOverTripGroup(ctx: AppContext, tripId: string, groupId: string, newLeaderStaffId: string): Promise<boolean> {
  const trip = await tripOrThrow(tripId);
  const group = await groupOf(trip._id, groupId, "CARE");
  await requireDayRights(ctx, trip, [group._id]);
  const staff = Types.ObjectId.isValid(newLeaderStaffId)
    ? await TripPerson.findOne({ tripId: trip._id, kind: "STAFF", staffId: newLeaderStaffId }, { staffId: 1 }).lean()
    : null;
  if (!staff) throw new Error(TRIP_DAY_ERRORS_BN.staffNotOnTrip);
  const user = await User.findById(newLeaderStaffId, { name: 1 }).lean();
  if (!user) throw new Error(TRIP_DAY_ERRORS_BN.staffNotOnTrip);

  const leaderId = new Types.ObjectId(newLeaderStaffId);
  const helpers = (group.helperStaffIds ?? []).map((id, i) => ({ id, name: group.helperNames?.[i] ?? "" })).filter((h) => !h.id.equals(leaderId));
  await TripGroup.updateOne(
    { _id: group._id },
    { $set: { leaderStaffId: leaderId, leaderName: user.name, helperStaffIds: helpers.map((h) => h.id), helperNames: helpers.map((h) => h.name) } },
  );
  await log(ctx, trip._id, "handOverGroup", `${group.nameBn}: দায়িত্ব ${group.leaderName ?? "—"} → ${user.name}`, [group._id.toString()]);
  return true;
}

/** Several care groups ride together: every member of these groups goes into one vehicle. */
export async function moveTripGroupsToVehicle(ctx: AppContext, tripId: string, careGroupIds: string[], vehicleGroupId: string): Promise<number> {
  const trip = await tripOrThrow(tripId);
  if (!managesTrip(ctx, trip)) throw new ForbiddenError(TRIP_DAY_ERRORS_BN.forbidden);
  const vehicle = await groupOf(trip._id, vehicleGroupId, "VEHICLE");
  const groups = await Promise.all([...new Set(careGroupIds)].map((g) => groupOf(trip._id, g, "CARE")));
  if (!groups.length) throw new Error(TRIP_DAY_ERRORS_BN.groupNotFound);
  const groupIds = groups.map((g) => g._id);
  // The children, plus each group's leader and helpers when they are on the trip.
  const staffIds = groups.flatMap((g) => [g.leaderStaffId, ...(g.helperStaffIds ?? [])]).filter((x): x is Types.ObjectId => !!x);
  const res = await TripPerson.updateMany(
    { tripId: trip._id, $or: [{ careGroupId: { $in: groupIds } }, { kind: "STAFF", staffId: { $in: staffIds } }] },
    { $set: { vehicleGroupId: vehicle._id } },
  );
  await log(ctx, trip._id, "groupsToVehicle", `${groups.map((g) => g.nameBn).join(", ")} → ${vehicle.nameBn}`, groupIds.map(String));
  return res.modifiedCount;
}

/** Left part-way with a guardian / someone else (left=false undoes it). */
export async function setTripPersonLeft(
  ctx: AppContext,
  tripId: string,
  personId: string,
  left: boolean,
  leftWithBn?: string | null,
): Promise<TripPersonOut> {
  const trip = await tripOrThrow(tripId);
  const person = Types.ObjectId.isValid(personId) ? await TripPerson.findOne({ _id: personId, tripId: trip._id }).lean() : null;
  if (!person) throw new Error(TRIP_DAY_ERRORS_BN.personNotFound);
  await requireDayRights(ctx, trip, [person.careGroupId]);
  const who = (leftWithBn ?? "").trim();
  if (left && !who) throw new Error(TRIP_DAY_ERRORS_BN.needWho);
  // "Left" is for a child who came; undo only clears a left mark (a "did not come" mark stays as it is).
  if (left && person.absent && !person.leftAt) throw new Error(TRIP_DAY_ERRORS_BN.notHere);
  if (!left && !person.leftAt) throw new Error(TRIP_DAY_ERRORS_BN.notLeft);

  await TripPerson.updateOne(
    { _id: person._id },
    left ? { $set: { absent: true, leftAt: new Date(), leftWithBn: who } } : { $set: { absent: false }, $unset: { leftAt: "", leftWithBn: "" } },
  );
  await log(ctx, trip._id, left ? "personLeft" : "personLeftUndo", left ? `${person.nameBn} চলে গেছে — ${who}-এর সাথে` : `${person.nameBn} আবার দলে`, [person._id.toString()]);
  return (await peopleOut(ctx, trip._id, [person._id.toString()]))[0];
}

export interface TripDayChange {
  at: string;
  byName: string;
  summaryBn: string;
}

/** Today's changes, newest first (anyone who can see the trip). */
export async function tripDayChanges(ctx: AppContext, tripId: string): Promise<TripDayChange[]> {
  if (!ctx.auth || !callerHasPermission(ctx.auth, "trip:view")) throw new ForbiddenError(TRIP_DAY_ERRORS_BN.forbidden);
  const trip = await tripOrThrow(tripId);
  const rows = await Audit.find({ eventKind: "TRIP_DAY_CHANGED", "meta.tripId": trip._id.toString() }).sort({ eventAt: -1 }).limit(200).lean();
  const users = await User.find({ _id: { $in: [...new Set(rows.map((r) => String(r.actorId)))] } }, { name: 1 }).lean();
  const nameOf = new Map(users.map((u) => [u._id.toString(), u.name]));
  return rows.map((r) => ({
    at: new Date(r.eventAt).toISOString(),
    byName: nameOf.get(String(r.actorId)) ?? "",
    summaryBn: String((r.meta as Record<string, unknown> | undefined)?.summaryBn ?? ""),
  }));
}
