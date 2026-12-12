/**
 * TripService (Trip day mode, phase "day") — a trip is loaded by a server script;
 * in the app every teacher/staff with `trip:view` sees the whole plan and "my part";
 * care-group leaders count heads at each checkpoint on the phone; the supervisor/Principal
 * sees which groups reported and who is missing.
 *
 * Permissions:
 * - trip:view   — see every trip's whole plan and my part (teacher, office)
 * - trip:count  — submit head count for a care group I lead or help (teacher, office)
 * - trip:manage — count any group, mark a person absent, see everything (office)
 */
import { Types } from "mongoose";
import { callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { User } from "../../foundation/models/User";
import { writeAudit } from "../../platform/services/AuditService";
import {
  Trip,
  TripGroup,
  TripPerson,
  TripHeadCount,
  type ITrip,
  type IHeadCountHistoryEntry,
  TRIP_GROUP_KINDS,
  TRIP_PERSON_KINDS,
} from "../models";

export const TRIP_ERRORS_BN = {
  forbidden: "এই কাজের অনুমতি নেই",
  notFound: "ভ্রমণটি পাওয়া যায়নি",
  groupNotFound: "গ্রুপটি পাওয়া যায়নি",
  personNotFound: "ব্যক্তিটি পাওয়া যায়নি",
  checkpointNotFound: "চেকপয়েন্টটি পাওয়া যায়নি",
  notCareGroup: "শুধু যত্ন গ্রুপের (CARE) গণনা করা যায়",
  notMember: "এই ব্যক্তি এই গ্রুপের সদস্য নয়",
  notLeaderOrHelper: "শুধু গ্রুপের নেতা বা সাহায্যকারী গণনা দিতে পারেন",
  alreadyReported: "এই চেকপয়েন্টের জন্য ইতিমধ্যে রিপোর্ট দেওয়া হয়েছে",
  invalidAbsent: "অনুপস্থিত করা সম্ভব নয়",
} as const;

const canView = (ctx: AppContext): boolean => !!ctx.auth && callerHasPermission(ctx.auth, "trip:view");
const canCount = (ctx: AppContext): boolean => !!ctx.auth && callerHasPermission(ctx.auth, "trip:count");
const canManage = (ctx: AppContext): boolean => !!ctx.auth && callerHasPermission(ctx.auth, "trip:manage");

function requireView(ctx: AppContext): string {
  if (!canView(ctx)) throw new ForbiddenError(TRIP_ERRORS_BN.forbidden);
  return ctx.auth!.userId;
}

/** trip:manage, or a supervisor named on this trip (who counts any group and marks anyone absent). */
export const managesTrip = (ctx: AppContext, trip: { supervisorStaffIds?: Types.ObjectId[] }): boolean =>
  canManage(ctx) || (trip.supervisorStaffIds ?? []).some((id) => id.toString() === ctx.auth?.userId);

function requireCountOrManage(ctx: AppContext): { userId: string; manage: boolean } {
  if (!ctx.auth || (!canCount(ctx) && !canManage(ctx))) throw new ForbiddenError(TRIP_ERRORS_BN.forbidden);
  return { userId: ctx.auth.userId, manage: canManage(ctx) };
}


// ---------------------------------------------------------------------------
// Import payload (pure validation — shared by the script and the tests)
// ---------------------------------------------------------------------------

export interface TripImportPayload {
  trip: {
    nameBn: string;
    dateKey: string;
    placeBn: string;
    departAt?: string;
    returnAt?: string;
    status?: "ACTIVE" | "DONE";
    checkpoints: Array<{ key: string; labelBn: string; order: number }>;
    supervisorStaffNames?: string[]; // matched by staff name
  };
  groups: Array<{
    kind: "CARE" | "GAME" | "VEHICLE";
    code: string;
    nameBn: string;
    leaderName?: string; // matched by staff name
    helperNames?: string[]; // matched by staff name
    order: number;
  }>;
  people: Array<{
    kind: "STUDENT" | "STAFF" | "GUEST" | "CHILD";
    studentId?: string; // Student._id or student name + class
    staffName?: string; // for STAFF kind, matched by staff name
    nameBn: string;
    classLabelBn?: string;
    gender: "M" | "F";
    careGroup?: string; // TripGroup code
    gameGroup?: string; // TripGroup code
    vehicleGroup?: string; // TripGroup code
    seatLabelBn?: string;
    withPersonName?: string; // for CHILD kind, matched by person name
    noteBn?: string;
    absent?: boolean;
    order: number;
  }>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

export interface TripImportReport {
  trip: { mode: "create" | "update"; nameBn: string; dateKey: string };
  checkpoints: number;
  groups: { care: number; game: number; vehicle: number };
  people: { student: number; staff: number; guest: number; child: number };
  unmatched: {
    supervisorNames: string[];
    leaderNames: string[];
    helperNames: string[];
    studentNames: string[];
    staffNames: string[];
    withPersonNames: string[];
    groupCodes: string[];
  };
}

export function validateTripImport(raw: unknown): { ok: true; payload: TripImportPayload } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { ok: false, errors: ["not an object"] };
  const tripIn = raw.trip;
  if (!isObj(tripIn)) return { ok: false, errors: ["trip missing"] };
  const nameBn = typeof tripIn.nameBn === "string" ? tripIn.nameBn.trim() : "";
  if (!nameBn) errors.push("trip.nameBn missing");
  const dateKey = typeof tripIn.dateKey === "string" ? tripIn.dateKey.trim() : "";
  if (!DATE_KEY_RE.test(dateKey)) errors.push("trip.dateKey must be YYYY-MM-DD");
  const placeBn = typeof tripIn.placeBn === "string" ? tripIn.placeBn.trim() : "";
  if (!placeBn) errors.push("trip.placeBn missing");
  if (tripIn.departAt !== undefined && (typeof tripIn.departAt !== "string" || !TIME_RE.test(tripIn.departAt))) {
    errors.push("trip.departAt must be HH:MM");
  }
  if (tripIn.returnAt !== undefined && (typeof tripIn.returnAt !== "string" || !TIME_RE.test(tripIn.returnAt))) {
    errors.push("trip.returnAt must be HH:MM");
  }
  if (tripIn.status !== undefined && !["ACTIVE", "DONE"].includes(tripIn.status as string)) {
    errors.push("trip.status must be ACTIVE or DONE");
  }
  const checkpointsIn = Array.isArray(tripIn.checkpoints) ? tripIn.checkpoints : null;
  if (!checkpointsIn || checkpointsIn.length === 0) errors.push("trip.checkpoints missing");
  const seenCpKeys = new Set<string>();
  checkpointsIn?.forEach((c, i) => {
    if (!isObj(c)) return void errors.push(`checkpoints[${i}] not an object`);
    const key = typeof c.key === "string" ? c.key.trim() : "";
    if (!key) return void errors.push(`checkpoints[${i}].key missing`);
    if (seenCpKeys.has(key)) errors.push(`checkpoint key ${key} repeated`);
    seenCpKeys.add(key);
    const labelBn = typeof c.labelBn === "string" ? c.labelBn.trim() : "";
    if (!labelBn) errors.push(`checkpoint ${key}: labelBn missing`);
    if (typeof c.order !== "number" || !Number.isInteger(c.order) || c.order < 1) {
      errors.push(`checkpoint ${key}: order must be integer >= 1`);
    }
  });
  const groupsIn = Array.isArray(raw.groups) ? raw.groups : null;
  if (!groupsIn || groupsIn.length === 0) errors.push("groups missing");
  const seenCodes = new Set<string>();
  groupsIn?.forEach((g, i) => {
    if (!isObj(g)) return void errors.push(`groups[${i}] not an object`);
    if (!TRIP_GROUP_KINDS.includes(g.kind as "CARE" | "GAME" | "VEHICLE")) {
      return void errors.push(`groups[${i}].kind invalid`);
    }
    const code = typeof g.code === "string" ? g.code.trim() : "";
    if (!code) return void errors.push(`groups[${i}].code missing`);
    if (seenCodes.has(code)) errors.push(`group code ${code} repeated`);
    seenCodes.add(code);
    const nameBn = typeof g.nameBn === "string" ? g.nameBn.trim() : "";
    if (!nameBn) errors.push(`group ${code}: nameBn missing`);
    if (typeof g.order !== "number" || !Number.isInteger(g.order) || g.order < 1) {
      errors.push(`group ${code}: order must be integer >= 1`);
    }
  });
  const peopleIn = Array.isArray(raw.people) ? raw.people : null;
  if (!peopleIn || peopleIn.length === 0) errors.push("people missing");
  peopleIn?.forEach((p, i) => {
    if (!isObj(p)) return void errors.push(`people[${i}] not an object`);
    if (!TRIP_PERSON_KINDS.includes(p.kind as "STUDENT" | "STAFF" | "GUEST" | "CHILD")) {
      return void errors.push(`people[${i}].kind invalid`);
    }
    const nameBn = typeof p.nameBn === "string" ? p.nameBn.trim() : "";
    if (!nameBn) errors.push(`people[${i}].nameBn missing`);
    if (!["M", "F"].includes(p.gender as string)) errors.push(`people[${i}].gender must be M or F`);
    if (typeof p.order !== "number" || !Number.isInteger(p.order) || p.order < 1) {
      errors.push(`people[${i}].order must be integer >= 1`);
    }
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, payload: raw as unknown as TripImportPayload };
}

/** Create or replace a trip from the import payload. `apply` false = report only (nothing written). */
export async function importTrip(
  payload: TripImportPayload,
  opts: { apply: boolean; actorId?: string },
): Promise<TripImportReport> {
  const existingTrip = await Trip.findOne({ nameBn: payload.trip.nameBn, dateKey: payload.trip.dateKey });
  const report: TripImportReport = {
    trip: { mode: existingTrip ? "update" : "create", nameBn: payload.trip.nameBn, dateKey: payload.trip.dateKey },
    checkpoints: 0,
    groups: { care: 0, game: 0, vehicle: 0 },
    people: { student: 0, staff: 0, guest: 0, child: 0 },
    unmatched: {
      supervisorNames: [],
      leaderNames: [],
      helperNames: [],
      studentNames: [],
      staffNames: [],
      withPersonNames: [],
      groupCodes: [],
    },
  };

  // Resolve supervisor staff IDs
  const supervisorNames = (payload.trip.supervisorStaffNames ?? []).map((n) => n.trim()).filter(Boolean);
  const supervisorUsers = await User.find({ name: { $in: supervisorNames } }, { _id: 1, name: 1 }).lean();
  const supervisorMap = new Map(supervisorUsers.map((u) => [u.name, u._id]));
  const matchedSupervisorIds = supervisorNames.map((n) => supervisorMap.get(n)).filter((id): id is Types.ObjectId => !!id);
  report.unmatched.supervisorNames = supervisorNames.filter((n) => !supervisorMap.has(n));

  // Build checkpoints
  const checkpoints = payload.trip.checkpoints.map((c) => ({
    key: c.key.trim(),
    labelBn: c.labelBn.trim(),
    order: c.order,
  }));
  checkpoints.sort((a, b) => a.order - b.order);
  report.checkpoints = checkpoints.length;

  // Build groups (resolve leader/helper later after we know their IDs)
  const groupsPayload = payload.groups.map((g) => ({
    kind: g.kind,
    code: g.code.trim(),
    nameBn: g.nameBn.trim(),
    leaderName: g.leaderName?.trim(),
    helperNames: (g.helperNames ?? []).map((n) => n.trim()).filter(Boolean),
    order: g.order,
  }));
  groupsPayload.sort((a, b) => a.order - b.order);

  // Resolve all staff names mentioned in groups (leaders + helpers)
  const allLeaderNames = [...new Set(groupsPayload.flatMap((g) => (g.leaderName ? [g.leaderName] : [])))];
  const allHelperNames = [...new Set(groupsPayload.flatMap((g) => g.helperNames))];
  const groupStaffNames = [...new Set([...allLeaderNames, ...allHelperNames])];
  const groupStaffUsers = await User.find({ name: { $in: groupStaffNames } }, { _id: 1, name: 1 }).lean();
  const groupStaffMap = new Map(groupStaffUsers.map((u) => [u.name, u._id]));
  report.unmatched.leaderNames = allLeaderNames.filter((n) => !groupStaffMap.has(n));
  report.unmatched.helperNames = allHelperNames.filter((n) => !groupStaffMap.has(n));

  // Group codes referenced by people must exist in the payload's groups
  const payloadCodes = new Set(groupsPayload.map((g) => g.code));
  const referenced = payload.people.flatMap((p) => [p.careGroup, p.gameGroup, p.vehicleGroup]).filter((c): c is string => !!c).map((c) => c.trim());
  report.unmatched.groupCodes = [...new Set(referenced.filter((c) => !payloadCodes.has(c)))];

  // Staff people (by staffName)
  const staffNames = [...new Set(payload.people.map((p) => p.staffName?.trim()).filter((n): n is string => !!n))];
  const staffUsers = await User.find({ name: { $in: staffNames } }, { _id: 1, name: 1 }).lean();
  const staffMap = new Map(staffUsers.map((u) => [u.name, u._id]));
  report.unmatched.staffNames = staffNames.filter((n) => !staffMap.has(n));

  // withPersonName must name another person in the payload
  const payloadNames = new Set(payload.people.map((p) => p.nameBn.trim()));
  report.unmatched.withPersonNames = [
    ...new Set(payload.people.map((p) => p.withPersonName?.trim()).filter((n): n is string => !!n && !payloadNames.has(n))),
  ];

  for (const g of groupsPayload) {
    if (g.kind === "CARE") report.groups.care++;
    else if (g.kind === "GAME") report.groups.game++;
    else report.groups.vehicle++;
  }
  for (const p of payload.people) {
    if (p.kind === "STUDENT") report.people.student++;
    else if (p.kind === "STAFF") report.people.staff++;
    else if (p.kind === "GUEST") report.people.guest++;
    else report.people.child++;
  }

  if (!opts.apply) return report;

  // Replace: the same nameBn + dateKey keeps its Trip id, but its groups, people and head counts are rebuilt.
  let tripId: Types.ObjectId;
  const tripFields = {
    nameBn: payload.trip.nameBn,
    dateKey: payload.trip.dateKey,
    placeBn: payload.trip.placeBn,
    departAt: payload.trip.departAt,
    returnAt: payload.trip.returnAt,
    status: payload.trip.status ?? "ACTIVE",
    checkpoints,
    supervisorStaffIds: matchedSupervisorIds,
  };
  if (existingTrip) {
    tripId = existingTrip._id;
    await Trip.updateOne({ _id: tripId }, { $set: tripFields });
    await Promise.all([
      TripGroup.deleteMany({ tripId }),
      TripPerson.deleteMany({ tripId }),
      TripHeadCount.deleteMany({ tripId }),
    ]);
  } else {
    tripId = (await Trip.create(tripFields))._id;
  }

  const groupIdByCode = new Map<string, Types.ObjectId>();
  for (const g of groupsPayload) {
    const created = await TripGroup.create({
      tripId,
      kind: g.kind,
      code: g.code,
      nameBn: g.nameBn,
      leaderStaffId: g.leaderName ? groupStaffMap.get(g.leaderName) : undefined,
      leaderName: g.leaderName,
      helperStaffIds: g.helperNames.map((n) => groupStaffMap.get(n)).filter((id): id is Types.ObjectId => !!id),
      helperNames: g.helperNames,
      order: g.order,
    });
    groupIdByCode.set(g.code, created._id);
  }

  const sortedPeople = [...payload.people].sort((a, b) => a.order - b.order);
  const created = await TripPerson.insertMany(
    sortedPeople.map((p) => ({
      tripId,
      kind: p.kind,
      studentId: p.studentId && Types.ObjectId.isValid(p.studentId) ? new Types.ObjectId(p.studentId) : undefined,
      staffId: p.staffName ? staffMap.get(p.staffName.trim()) : undefined,
      nameBn: p.nameBn.trim(),
      classLabelBn: p.classLabelBn?.trim(),
      gender: p.gender,
      careGroupId: p.careGroup ? groupIdByCode.get(p.careGroup.trim()) : undefined,
      gameGroupId: p.gameGroup ? groupIdByCode.get(p.gameGroup.trim()) : undefined,
      vehicleGroupId: p.vehicleGroup ? groupIdByCode.get(p.vehicleGroup.trim()) : undefined,
      seatLabelBn: p.seatLabelBn?.trim(),
      noteBn: p.noteBn?.trim(),
      absent: p.absent ?? false,
      order: p.order,
    })),
  );
  const idByName = new Map(created.map((pp) => [pp.nameBn, pp._id]));
  for (let i = 0; i < sortedPeople.length; i++) {
    const w = sortedPeople[i].withPersonName?.trim();
    const withId = w ? idByName.get(w) : undefined;
    if (withId) await TripPerson.updateOne({ _id: created[i]._id }, { $set: { withPersonId: withId } });
  }

  await writeAudit({
    eventKind: "TRIP_IMPORTED",
    actorId: opts.actorId,
    targetId: tripId,
    targetKind: "Trip",
    meta: { nameBn: payload.trip.nameBn, dateKey: payload.trip.dateKey, checkpoints: report.checkpoints, groups: report.groups, people: report.people },
  });

  return report;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface TripRow {
  id: string;
  nameBn: string;
  dateKey: string;
  placeBn: string;
  departAt: string | null;
  returnAt: string | null;
  status: string;
}

export async function listTrips(ctx: AppContext): Promise<TripRow[]> {
  requireView(ctx);
  const trips = await Trip.find({}).sort({ dateKey: -1 }).lean();
  return trips.map((t) => ({
    id: t._id.toString(),
    nameBn: t.nameBn,
    dateKey: t.dateKey,
    placeBn: t.placeBn,
    departAt: t.departAt ?? null,
    returnAt: t.returnAt ?? null,
    status: t.status,
  }));
}

export interface TripCheckpointOut {
  key: string;
  labelBn: string;
  order: number;
}

export interface TripGroupOut {
  id: string;
  kind: string;
  code: string;
  nameBn: string;
  leaderName: string | null;
  leaderStaffId: string | null;
  helperNames: string[];
  helperStaffIds: string[];
  capacity: number | null;
  order: number;
  memberIds: string[];
}

export interface TripPersonOut {
  id: string;
  kind: string;
  nameBn: string;
  classLabelBn: string | null;
  gender: string;
  careGroupId: string | null;
  gameGroupId: string | null;
  vehicleGroupId: string | null;
  seatLabelBn: string | null;
  withPersonId: string | null;
  noteBn: string | null;
  absent: boolean;
  staffId: string | null;
  leftAt: string | null;
  leftWithBn: string | null;
}

export interface TripDetail {
  trip: TripRow;
  checkpoints: TripCheckpointOut[];
  groups: TripGroupOut[];
  people: TripPersonOut[];
  myGroupIds: string[];
  countGroupIds: string[];
  canManage: boolean;
  myPersonId: string | null;
}

export async function getTripDetail(ctx: AppContext, tripId: string): Promise<TripDetail> {
  const userId = requireView(ctx);
  const trip = Types.ObjectId.isValid(tripId) ? await Trip.findById(tripId).lean() : null;
  if (!trip) throw new Error(TRIP_ERRORS_BN.notFound);

  const groups = await TripGroup.find({ tripId: trip._id }).sort({ order: 1 }).lean();
  const people = await TripPerson.find({ tripId: trip._id }).sort({ order: 1 }).lean();

  // My person row (by staffId)
  const myPerson = people.find((p) => p.staffId?.toString() === userId);
  const myPersonId = myPerson?._id.toString() ?? null;

  // My group IDs: groups where I am leader or helper, plus groups of my own TripPerson row
  const myGroupIds = new Set<string>();
  const myPersonCareGroupId = myPerson?.careGroupId?.toString();
  const myPersonGameGroupId = myPerson?.gameGroupId?.toString();
  const myPersonVehicleGroupId = myPerson?.vehicleGroupId?.toString();
  if (myPersonCareGroupId) myGroupIds.add(myPersonCareGroupId);
  if (myPersonGameGroupId) myGroupIds.add(myPersonGameGroupId);
  if (myPersonVehicleGroupId) myGroupIds.add(myPersonVehicleGroupId);
  for (const g of groups) {
    const leaderId = g.leaderStaffId?.toString();
    const helperIds = g.helperStaffIds?.map((id) => id.toString()) ?? [];
    if (leaderId === userId || helperIds.includes(userId)) {
      myGroupIds.add(g._id.toString());
    }
  }

  // Count group IDs: CARE groups I may count (all CARE groups when canManage)
  const canManageTrip = managesTrip(ctx, trip);
  const countGroupIds = groups
    .filter((g) => g.kind === "CARE" && (canManageTrip || myGroupIds.has(g._id.toString())))
    .map((g) => g._id.toString());

  // Build memberIds for each group (people in that group)
  const careGroupIds = groups.filter((g) => g.kind === "CARE").map((g) => g._id.toString());
  const peopleByCareGroup = new Map<string, Types.ObjectId[]>();
  for (const p of people) {
    if (p.careGroupId && careGroupIds.includes(p.careGroupId.toString())) {
      const gid = p.careGroupId.toString();
      if (!peopleByCareGroup.has(gid)) peopleByCareGroup.set(gid, []);
      peopleByCareGroup.get(gid)!.push(p._id);
    }
  }

  const groupsOut: TripGroupOut[] = groups.map((g) => ({
    id: g._id.toString(),
    kind: g.kind,
    code: g.code,
    nameBn: g.nameBn,
    leaderName: g.leaderName ?? null,
    leaderStaffId: g.leaderStaffId?.toString() ?? null,
    helperNames: g.helperNames ?? [],
    helperStaffIds: g.helperStaffIds?.map((id) => id.toString()) ?? [],
    capacity: g.capacity ?? null,
    order: g.order,
    memberIds: peopleByCareGroup.get(g._id.toString())?.map((id) => id.toString()) ?? [],
  }));

  const peopleOut: TripPersonOut[] = people.map((p) => ({
    id: p._id.toString(),
    kind: p.kind,
    nameBn: p.nameBn,
    classLabelBn: p.classLabelBn ?? null,
    gender: p.gender,
    careGroupId: p.careGroupId?.toString() ?? null,
    gameGroupId: p.gameGroupId?.toString() ?? null,
    vehicleGroupId: p.vehicleGroupId?.toString() ?? null,
    seatLabelBn: p.seatLabelBn ?? null,
    withPersonId: p.withPersonId?.toString() ?? null,
    noteBn: p.noteBn ?? null,
    absent: p.absent,
    staffId: p.staffId?.toString() ?? null,
    leftAt: p.leftAt?.toISOString() ?? null,
    leftWithBn: p.leftWithBn ?? null,
  }));

  return {
    trip: {
      id: trip._id.toString(),
      nameBn: trip.nameBn,
      dateKey: trip.dateKey,
      placeBn: trip.placeBn,
      departAt: trip.departAt ?? null,
      returnAt: trip.returnAt ?? null,
      status: trip.status,
    },
    checkpoints: trip.checkpoints.map((c) => ({ key: c.key, labelBn: c.labelBn, order: c.order })),
    groups: groupsOut,
    people: peopleOut,
    myGroupIds: Array.from(myGroupIds),
    countGroupIds,
    canManage: canManageTrip,
    myPersonId,
  };
}

export interface TripGroupCountOut {
  groupId: string;
  groupNameBn: string;
  leaderName: string | null;
  expected: number;
  present: number | null;
  missingNames: string[];
  countedByName: string | null;
  at: string | null;
  reported: boolean;
}

export async function getTripCountStatus(ctx: AppContext, tripId: string, checkpointKey: string): Promise<TripGroupCountOut[]> {
  requireView(ctx);
  const trip = Types.ObjectId.isValid(tripId) ? await Trip.findById(tripId).lean() : null;
  if (!trip) throw new Error(TRIP_ERRORS_BN.notFound);
  const cp = trip.checkpoints.find((c) => c.key === checkpointKey);
  if (!cp) throw new Error(TRIP_ERRORS_BN.checkpointNotFound);

  const careGroups = await TripGroup.find({ tripId: trip._id, kind: "CARE" }).sort({ order: 1 }).lean();
  const people = await TripPerson.find({ tripId: trip._id, absent: false }).lean();
  const counts = await TripHeadCount.find({ tripId: trip._id, checkpointKey }).lean();

  const countByGroup = new Map(counts.map((c) => [c.groupId.toString(), c]));
  const missingIds = counts.flatMap((c) => c.missingPersonIds);
  const missingRows = missingIds.length ? await TripPerson.find({ _id: { $in: missingIds } }, { nameBn: 1 }).lean() : [];
  const nameById = new Map(missingRows.map((p) => [p._id.toString(), p.nameBn]));

  const peopleByCareGroup = new Map<string, typeof people>();
  for (const p of people) {
    if (p.careGroupId) {
      const gid = p.careGroupId.toString();
      if (!peopleByCareGroup.has(gid)) peopleByCareGroup.set(gid, []);
      peopleByCareGroup.get(gid)!.push(p);
    }
  }

  return careGroups.map((g) => {
    const gid = g._id.toString();
    const members = peopleByCareGroup.get(gid) ?? [];
    const expected = members.length;
    const countDoc = countByGroup.get(gid);
    if (countDoc) {
      return {
        groupId: gid,
        groupNameBn: g.nameBn,
        leaderName: g.leaderName ?? null,
        // A count already sent keeps the numbers of that moment (children moved / left later do not change it).
        expected: countDoc.expected ?? expected,
        present: countDoc.present,
        missingNames: countDoc.missingPersonIds.map((id) => nameById.get(id.toString()) ?? "?"),
        countedByName: countDoc.countedByName,
        at: countDoc.at.toISOString(),
        reported: true,
      };
    }
    return {
      groupId: gid,
      groupNameBn: g.nameBn,
      leaderName: g.leaderName ?? null,
      expected,
      present: null,
      missingNames: [],
      countedByName: null,
      at: null,
      reported: false,
    };
  });
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export interface SubmitHeadCountInput {
  tripId: string;
  groupId: string;
  checkpointKey: string;
  missingPersonIds: string[];
}

export async function submitTripHeadCount(ctx: AppContext, input: SubmitHeadCountInput): Promise<TripGroupCountOut> {
  const { userId, manage } = requireCountOrManage(ctx);

  const trip = Types.ObjectId.isValid(input.tripId) ? await Trip.findById(input.tripId).lean() : null;
  if (!trip) throw new Error(TRIP_ERRORS_BN.notFound);

  const group = Types.ObjectId.isValid(input.groupId) ? await TripGroup.findById(input.groupId).lean() : null;
  if (!group) throw new Error(TRIP_ERRORS_BN.groupNotFound);
  if (group.kind !== "CARE") throw new Error(TRIP_ERRORS_BN.notCareGroup);

  // Permission check: manage OR (leader/helper of this group with trip:count)
  const isLeaderOrHelper =
    group.leaderStaffId?.toString() === userId || (group.helperStaffIds ?? []).some((id) => id.toString() === userId);
  if (!manage && !managesTrip(ctx, trip) && !isLeaderOrHelper) throw new ForbiddenError(TRIP_ERRORS_BN.notLeaderOrHelper);

  const cp = trip.checkpoints.find((c) => c.key === input.checkpointKey);
  if (!cp) throw new Error(TRIP_ERRORS_BN.checkpointNotFound);

  // Expected = non-absent people in this CARE group
  const members = await TripPerson.find({ tripId: trip._id, careGroupId: group._id, absent: false }).lean();
  const expected = members.length;

  // Validate missingPersonIds: must be members of this group and not absent
  const memberIds = new Set(members.map((m) => m._id.toString()));
  const missingUnique = [...new Set(input.missingPersonIds)];
  const invalidMissing = missingUnique.filter((id) => !memberIds.has(id));
  if (invalidMissing.length > 0) throw new Error(TRIP_ERRORS_BN.notMember);

  const missingPersonObjIds = missingUnique.map((id) => new Types.ObjectId(id));
  const present = expected - missingPersonObjIds.length;

  // Get actor name
  const actor = await User.findById(userId).lean();
  const countedByName = actor?.name ?? "Unknown";

  const now = new Date();
  const historyEntry: IHeadCountHistoryEntry = {
    at: now,
    present,
    missingPersonIds: missingPersonObjIds,
    countedByName,
  };

  // Upsert: replace existing count for this group+checkpoint, keep history
  const existing = await TripHeadCount.findOne({ tripId: trip._id, groupId: group._id, checkpointKey: input.checkpointKey });
  if (existing) {
    existing.expected = expected;
    existing.present = present;
    existing.missingPersonIds = missingPersonObjIds;
    existing.countedByStaffId = new Types.ObjectId(userId);
    existing.countedByName = countedByName;
    existing.at = now;
    existing.history.push(historyEntry);
    await existing.save();
  } else {
    await TripHeadCount.create({
      tripId: trip._id,
      groupId: group._id,
      checkpointKey: input.checkpointKey,
      countedByStaffId: new Types.ObjectId(userId),
      countedByName,
      expected,
      present,
      missingPersonIds: missingPersonObjIds,
      history: [historyEntry],
      at: now,
    });
  }

  const missingPeople = await TripPerson.find({ _id: { $in: missingPersonObjIds } }, { nameBn: 1 }).lean();

  await writeAudit({
    eventKind: "TRIP_HEAD_COUNT_SUBMITTED",
    actorId: userId,
    targetId: group._id,
    targetKind: "TripGroup",
    meta: { tripId: input.tripId, checkpointKey: input.checkpointKey, expected, present, missingCount: missingPersonObjIds.length },
  });

  return {
    groupId: group._id.toString(),
    groupNameBn: group.nameBn,
    leaderName: group.leaderName ?? null,
    expected,
    present,
    missingNames: missingPeople.map((p) => p.nameBn),
    countedByName,
    at: now.toISOString(),
    reported: true,
  };
}

export async function setTripPersonAbsent(ctx: AppContext, tripId: string, personId: string, absent: boolean): Promise<TripPersonOut> {
  const { userId, manage } = requireCountOrManage(ctx);

  const trip = Types.ObjectId.isValid(tripId) ? await Trip.findById(tripId).lean() : null;
  if (!trip) throw new Error(TRIP_ERRORS_BN.notFound);

  const person = Types.ObjectId.isValid(personId) ? await TripPerson.findById(personId).lean() : null;
  if (!person || person.tripId.toString() !== tripId) throw new Error(TRIP_ERRORS_BN.personNotFound);

  // trip:manage, or the leader/helper of that person's CARE group
  if (!manage && !managesTrip(ctx, trip)) {
    const group = person.careGroupId ? await TripGroup.findById(person.careGroupId).lean() : null;
    const leads =
      !!group && (group.leaderStaffId?.toString() === userId || (group.helperStaffIds ?? []).some((id) => id.toString() === userId));
    if (!leads) throw new ForbiddenError(TRIP_ERRORS_BN.notLeaderOrHelper);
  }

  person.absent = absent;
  // Back to present also clears a "left part-way" mark (it was a mistake, or the child came back).
  await TripPerson.updateOne({ _id: person._id }, absent ? { $set: { absent } } : { $set: { absent }, $unset: { leftAt: "", leftWithBn: "" } });
  if (!absent) {
    person.leftAt = undefined;
    person.leftWithBn = undefined;
  }

  await writeAudit({
    eventKind: "TRIP_PERSON_ABSENT_SET",
    actorId: userId,
    targetId: person._id,
    targetKind: "TripPerson",
    meta: { tripId, absent },
  });

  return {
    id: person._id.toString(),
    kind: person.kind,
    nameBn: person.nameBn,
    classLabelBn: person.classLabelBn ?? null,
    gender: person.gender,
    careGroupId: person.careGroupId?.toString() ?? null,
    gameGroupId: person.gameGroupId?.toString() ?? null,
    vehicleGroupId: person.vehicleGroupId?.toString() ?? null,
    seatLabelBn: person.seatLabelBn ?? null,
    withPersonId: person.withPersonId?.toString() ?? null,
    noteBn: person.noteBn ?? null,
    absent: person.absent,
    staffId: person.staffId?.toString() ?? null,
    leftAt: person.leftAt?.toISOString() ?? null,
    leftWithBn: person.leftWithBn ?? null,
  };
}
