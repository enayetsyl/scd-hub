/**
 * TripPlannerService (trip planner, picnic planner phase B) — the Office / Principal set up the
 * NEXT picnic entirely in the app: create or copy a trip, add people, make care / game / vehicle
 * groups, place every person, see warnings; the existing day mode then works unchanged.
 *
 * Permissions: every query / mutation here needs `trip:manage` (Office, Principal). Supervisors
 * named on a trip do NOT get planner rights. Every write leaves one TRIP_PLAN_CHANGED audit row.
 */
import { Types } from "mongoose";
import { callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { User } from "../../foundation/models/User";
import { Student } from "../../foundation/models/Student";
import { Class } from "../../foundation/models/Class";
import { currentAcademicYearId } from "../../foundation/services/currentYear";
import { writeAudit } from "../../platform/services/AuditService";
import {
  Trip,
  TripGroup,
  TripPerson,
  TripHeadCount,
  TripRound,
  TRIP_GROUP_KINDS,
  TRIP_STATUSES,
  GENDERS,
  type TripGroupKind,
  type TripStatus,
  type Gender,
  type ITripGroup,
  type ITripPerson,
} from "../models";
import type { TripCheckpointOut, TripGroupOut, TripPersonOut, TripRow } from "./TripService";
import { copyTripProgram, deleteTripProgram } from "./TripProgramService";

export const TRIP_PLANNER_ERRORS_BN = {
  forbidden: "এই কাজের অনুমতি আপনার নেই",
  notFound: "ভ্রমণটি পাওয়া যায়নি",
  groupNotFound: "দলটি পাওয়া যায়নি",
  personNotFound: "এই মানুষটিকে ভ্রমণে পাওয়া যায়নি",
  duplicateNameDate: "এই নাম ও তারিখে একটি ভ্রমণ আগেই আছে",
  badKind: "দলের ধরন ঠিক নেই",
  kindMismatch: "ভুল ধরনের দল বাছাই হয়েছে",
  cannotChangeKind: "দলের ধরন বদলানো যায় না — নতুন দল বানান",
  invalidGender: "ছেলে না মেয়ে, ঠিক করে বাছাই করুন",
  invalidStatus: "ভ্রমণের অবস্থা ঠিক নেই",
  badDate: "তারিখ এভাবে লিখুন: 2027-01-15",
  badTime: "সময় এভাবে লিখুন: 08:30",
  emptyName: "নাম লিখুন",
  emptyPlace: "কোথায় যাবেন লিখুন",
  emptyLabel: "গণনার সময়ের নাম খালি রাখা যাবে না",
  labelKeyMismatch: "গণনার সময়ের তালিকা ঠিক নেই",
  duplicateKey: "একই গণনার সময় দুবার এসেছে",
  checkpointHasCounts: "এই গণনার সময়ে গণনা হয়ে গেছে — সরানো যাবে না",
  headCountExists: "এই ভ্রমণে গণনা হয়ে গেছে — মোছা যাবে না",
  careGroupHasCounts: "এই দেখভাল দলের গণনা হয়ে গেছে — মোছা যাবে না",
  personInHeadCount: "এই মানুষটি একটি গণনায় আছেন — সরানো যাবে না",
  selfWithPerson: "কাউকে তার নিজের সঙ্গী করা যায় না",
  withPersonNotOnTrip: "সঙ্গী এই ভ্রমণে নেই",
  guestKind: "এখানে শুধু অতিথি বা শিশু যোগ করা যায়",
  staffNotFound: "শিক্ষক/কর্মী পাওয়া যায়নি",
  badCapacity: "আসনের সংখ্যা ১ বা তার বেশি লিখুন",
} as const;

const KIND_BN: Record<TripGroupKind, string> = { CARE: "দেখভাল দল", GAME: "খেলার দল", VEHICLE: "লেগুনা / গাড়ি" };
const LAP_SEAT = "কোলে";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const canManage = (ctx: AppContext): boolean => !!ctx.auth && callerHasPermission(ctx.auth, "trip:manage");

function requireManage(ctx: AppContext): Types.ObjectId {
  if (!canManage(ctx)) throw new ForbiddenError(TRIP_PLANNER_ERRORS_BN.forbidden);
  return new Types.ObjectId(ctx.auth!.userId);
}

const oid = (id: string): Types.ObjectId | null => (Types.ObjectId.isValid(id) ? new Types.ObjectId(id) : null);
const blank = (s: string | null | undefined): string | undefined => {
  const v = (s ?? "").trim();
  return v === "" ? undefined : v;
};
const optTime = (s: string | null | undefined): string | undefined => {
  const v = blank(s);
  if (v !== undefined && !TIME_RE.test(v)) throw new Error(TRIP_PLANNER_ERRORS_BN.badTime);
  return v;
};
const studentGender = (g: string | undefined | null): Gender => (g === "female" ? "F" : "M");
const listBn = (names: string[]): string => names.join(", ");

// ---------------------------------------------------------------------------
// Output mappers (same shapes as TripService's day-mode outputs)
// ---------------------------------------------------------------------------

type TripLean = { _id: Types.ObjectId; nameBn: string; dateKey: string; placeBn: string; departAt?: string; returnAt?: string; status: string };
type GroupLean = Pick<ITripGroup, "kind" | "code" | "nameBn" | "leaderName" | "leaderStaffId" | "helperNames" | "helperStaffIds" | "capacity" | "order"> & { _id: Types.ObjectId };
type PersonLean = Pick<ITripPerson, "kind" | "nameBn" | "classLabelBn" | "gender" | "careGroupId" | "gameGroupId" | "vehicleGroupId" | "seatLabelBn" | "withPersonId" | "noteBn" | "absent" | "staffId" | "leftAt" | "leftWithBn"> & { _id: Types.ObjectId };

export function tripRowOut(t: TripLean): TripRow {
  return {
    id: t._id.toString(),
    nameBn: t.nameBn,
    dateKey: t.dateKey,
    placeBn: t.placeBn,
    departAt: t.departAt ?? null,
    returnAt: t.returnAt ?? null,
    status: t.status,
  };
}

function groupOut(g: GroupLean, memberIds: string[]): TripGroupOut {
  return {
    id: g._id.toString(),
    kind: g.kind,
    code: g.code,
    nameBn: g.nameBn,
    leaderName: g.leaderName ?? null,
    leaderStaffId: g.leaderStaffId?.toString() ?? null,
    helperNames: g.helperNames ?? [],
    helperStaffIds: (g.helperStaffIds ?? []).map((id) => id.toString()),
    capacity: g.capacity ?? null,
    order: g.order,
    memberIds,
  };
}

function personOut(p: PersonLean): TripPersonOut {
  return {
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
  };
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

async function getTripOrThrow(tripId: string) {
  const id = oid(tripId);
  const trip = id ? await Trip.findById(id).lean() : null;
  if (!trip) throw new Error(TRIP_PLANNER_ERRORS_BN.notFound);
  return trip;
}

/** A group of THIS trip (optionally of one kind), or an error. */
async function getTripGroup(tripId: Types.ObjectId, groupId: string, kind?: TripGroupKind) {
  const id = oid(groupId);
  const group = id ? await TripGroup.findOne({ _id: id, tripId }).lean() : null;
  if (!group) throw new Error(TRIP_PLANNER_ERRORS_BN.groupNotFound);
  if (kind && group.kind !== kind) throw new Error(TRIP_PLANNER_ERRORS_BN.kindMismatch);
  return group;
}

async function getTripPerson(tripId: Types.ObjectId, personId: string) {
  const id = oid(personId);
  const person = id ? await TripPerson.findOne({ _id: id, tripId }).lean() : null;
  if (!person) throw new Error(TRIP_PLANNER_ERRORS_BN.personNotFound);
  return person;
}

async function nextPersonOrder(tripId: Types.ObjectId): Promise<number> {
  const last = await TripPerson.findOne({ tripId }, { order: 1 }).sort({ order: -1 }).lean();
  return (last?.order ?? 0) + 1;
}

async function audit(actorId: Types.ObjectId, tripId: Types.ObjectId, action: string, ids: string[], extra: Record<string, unknown> = {}) {
  await writeAudit({
    eventKind: "TRIP_PLAN_CHANGED",
    actorId,
    targetId: tripId,
    targetKind: "Trip",
    meta: { tripId: tripId.toString(), action, ids, ...extra },
  });
}

// ---------------------------------------------------------------------------
// Candidate queries
// ---------------------------------------------------------------------------

export interface TripCandidateStudent {
  studentId: string;
  nameBn: string;
  classLabelBn: string;
  gender: string; // "M" | "F"
  onTrip: boolean;
}

export interface TripCandidateStaff {
  userId: string;
  name: string;
  role: string;
  onTrip: boolean;
}

export async function tripCandidateStudents(ctx: AppContext, tripId: string): Promise<TripCandidateStudent[]> {
  requireManage(ctx);
  const trip = await getTripOrThrow(tripId);

  const yearId = await currentAcademicYearId();
  const classFilter: Record<string, unknown> = { active: true };
  if (yearId) classFilter.academicYearId = yearId;
  const classes = await Class.find(classFilter, { _id: 1, level: 1, nameBn: 1 }).lean();
  const classById = new Map(classes.map((c) => [c._id.toString(), c]));

  const [students, onTrip] = await Promise.all([
    Student.find({ classId: { $in: classes.map((c) => c._id) }, active: true }, { _id: 1, name: 1, nameBn: 1, gender: 1, classId: 1 }).lean(),
    TripPerson.find({ tripId: trip._id, kind: "STUDENT" }, { studentId: 1 }).lean(),
  ]);
  const onTripIds = new Set(onTrip.map((p) => p.studentId?.toString()).filter(Boolean));
  const levelOf = (classId: Types.ObjectId) => Number(classById.get(classId.toString())?.level ?? 99);

  return students
    .map((s) => ({ s, level: levelOf(s.classId), name: s.nameBn || s.name }))
    .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name, "bn"))
    .map(({ s, name }) => ({
      studentId: s._id.toString(),
      nameBn: name,
      classLabelBn: classById.get(s.classId.toString())?.nameBn ?? "",
      gender: studentGender(s.gender),
      onTrip: onTripIds.has(s._id.toString()),
    }));
}

export async function tripCandidateStaff(ctx: AppContext, tripId: string): Promise<TripCandidateStaff[]> {
  requireManage(ctx);
  const trip = await getTripOrThrow(tripId);
  const [users, onTrip] = await Promise.all([
    User.find({ role: { $in: ["TEACHER", "OFFICE", "PRINCIPAL"] }, active: true }, { _id: 1, name: 1, role: 1 }).sort({ name: 1 }).lean(),
    TripPerson.find({ tripId: trip._id, kind: "STAFF" }, { staffId: 1 }).lean(),
  ]);
  const onTripIds = new Set(onTrip.map((p) => p.staffId?.toString()).filter(Boolean));
  return users.map((u) => ({ userId: u._id.toString(), name: u.name, role: u.role, onTrip: onTripIds.has(u._id.toString()) }));
}

// ---------------------------------------------------------------------------
// Plan checks
// ---------------------------------------------------------------------------

export interface TripPlanWarning {
  kind: string;
  messageBn: string;
  groupId?: string;
  personIds: string[];
}

export async function tripPlanCheck(ctx: AppContext, tripId: string): Promise<TripPlanWarning[]> {
  requireManage(ctx);
  const trip = await getTripOrThrow(tripId);
  const [groups, people] = await Promise.all([
    TripGroup.find({ tripId: trip._id }).sort({ order: 1 }).lean(),
    TripPerson.find({ tripId: trip._id }).sort({ order: 1 }).lean(),
  ]);
  const personById = new Map(people.map((p) => [p._id.toString(), p]));
  const groupById = new Map(groups.map((g) => [g._id.toString(), g]));
  const staffPerson = (staffId: Types.ObjectId | undefined) =>
    staffId ? people.find((p) => p.kind === "STAFF" && p.staffId?.toString() === staffId.toString()) : undefined;
  const ids = (list: { _id: Types.ObjectId }[]) => list.map((p) => p._id.toString());
  const names = (list: { nameBn: string }[]) => listBn(list.map((p) => p.nameBn));
  const warnings: TripPlanWarning[] = [];

  // NO_CARE — a student, or a child with no adult, has no care group
  const noCare = people.filter((p) => !p.careGroupId && (p.kind === "STUDENT" || (p.kind === "CHILD" && !p.withPersonId)));
  if (noCare.length) warnings.push({ kind: "NO_CARE", messageBn: `দেখভাল দল নেই: ${names(noCare)}`, personIds: ids(noCare) });

  // NO_VEHICLE — anyone without a vehicle
  const noVehicle = people.filter((p) => !p.vehicleGroupId);
  if (noVehicle.length) warnings.push({ kind: "NO_VEHICLE", messageBn: `লেগুনা / গাড়ি ঠিক হয়নি: ${names(noVehicle)}`, personIds: ids(noVehicle) });

  for (const g of groups) {
    const gid = g._id.toString();
    if (g.kind === "VEHICLE" && g.capacity) {
      // OVER_CAPACITY — people on a seat (a child on a lap does not take a seat)
      const seated = people.filter((p) => p.vehicleGroupId?.toString() === gid && p.seatLabelBn !== LAP_SEAT);
      if (seated.length > g.capacity) {
        warnings.push({
          kind: "OVER_CAPACITY",
          messageBn: `${g.nameBn}: আসন ${g.capacity}টি, কিন্তু বসছেন ${seated.length} জন`,
          groupId: gid,
          personIds: ids(seated),
        });
      }
    }
    if (g.kind !== "CARE") continue;
    const members = people.filter((p) => p.careGroupId?.toString() === gid && p.kind !== "STAFF");
    const leader = staffPerson(g.leaderStaffId);

    // NO_LEADER
    if (!g.leaderStaffId) {
      warnings.push({ kind: "NO_LEADER", messageBn: `${g.nameBn}: দায়িত্বে কোনো শিক্ষক নেই`, groupId: gid, personIds: ids(members) });
    }
    // GENDER_MIX — boys with a male teacher, girls with a female teacher (warning only)
    if (leader) {
      const other = members.filter((p) => p.gender !== leader.gender);
      if (other.length) {
        warnings.push({
          kind: "GENDER_MIX",
          messageBn: `${g.nameBn}: দায়িত্বে ${leader.gender === "F" ? "নারী" : "পুরুষ"} শিক্ষক, কিন্তু দলে ${leader.gender === "F" ? "ছেলে" : "মেয়ে"} আছে: ${names(other)}`,
          groupId: gid,
          personIds: ids(other),
        });
      }
    }
    // CARE_SPLIT — one care group, one vehicle (the leader's)
    const vehicleIds = [...new Set(members.map((p) => p.vehicleGroupId?.toString()).filter((v): v is string => !!v))];
    if (vehicleIds.length > 1) {
      warnings.push({
        kind: "CARE_SPLIT",
        messageBn: `${g.nameBn}: দলের শিশুরা আলাদা গাড়িতে — ${listBn(vehicleIds.map((v) => groupById.get(v)?.nameBn ?? "?"))}`,
        groupId: gid,
        personIds: ids(members),
      });
    } else if (vehicleIds.length === 1 && leader?.vehicleGroupId && leader.vehicleGroupId.toString() !== vehicleIds[0]) {
      warnings.push({
        kind: "CARE_SPLIT",
        messageBn: `${g.nameBn}: দলের শিশুরা দায়িত্বপ্রাপ্ত শিক্ষকের গাড়িতে নেই`,
        groupId: gid,
        personIds: [...ids(members), leader._id.toString()],
      });
    }
  }

  // WITH_SPLIT — a child / guest rides with their adult
  for (const p of people) {
    if (!p.withPersonId) continue;
    const adult = personById.get(p.withPersonId.toString());
    if (adult && p.vehicleGroupId?.toString() !== adult.vehicleGroupId?.toString()) {
      warnings.push({ kind: "WITH_SPLIT", messageBn: `${p.nameBn} আর ${adult.nameBn} একই গাড়িতে নেই`, personIds: [p._id.toString(), adult._id.toString()] });
    }
  }

  // EMPTY_GROUP
  const field = { CARE: "careGroupId", GAME: "gameGroupId", VEHICLE: "vehicleGroupId" } as const;
  for (const g of groups) {
    const f = field[g.kind];
    if (!people.some((p) => p[f]?.toString() === g._id.toString())) {
      warnings.push({ kind: "EMPTY_GROUP", messageBn: `খালি দল: ${g.nameBn} (${KIND_BN[g.kind]})`, groupId: g._id.toString(), personIds: [] });
    }
  }

  // GENDER_UNKNOWN — the student record has no gender (or "other"); the planner guessed "M"
  const studentPeople = people.filter((p) => p.kind === "STUDENT" && p.studentId);
  if (studentPeople.length) {
    const unknown = await Student.find(
      { _id: { $in: studentPeople.map((p) => p.studentId!) }, $or: [{ gender: { $exists: false } }, { gender: null }, { gender: "other" }] },
      { _id: 1 },
    ).lean();
    const unknownIds = new Set(unknown.map((s) => s._id.toString()));
    const list = studentPeople.filter((p) => unknownIds.has(p.studentId!.toString()));
    if (list.length) {
      warnings.push({ kind: "GENDER_UNKNOWN", messageBn: `ছেলে না মেয়ে, খাতায় লেখা নেই — দেখে ঠিক করুন: ${names(list)}`, personIds: ids(list) });
    }
  }

  return warnings;
}

// ---------------------------------------------------------------------------
// Trip
// ---------------------------------------------------------------------------

export const DEFAULT_TRIP_CHECKPOINTS: TripCheckpointOut[] = [
  { key: "depart", labelBn: "রওনার আগে", order: 1 },
  { key: "arrive", labelBn: "পৌঁছে", order: 2 },
  { key: "lunch", labelBn: "দুপুরের খাবারের আগে", order: 3 },
  { key: "board_return", labelBn: "ফেরার গাড়িতে ওঠা", order: 4 },
  { key: "back_school", labelBn: "স্কুলে ফিরে", order: 5 },
];

interface TripFields {
  nameBn: string;
  dateKey: string;
  placeBn: string;
  departAt?: string | null;
  returnAt?: string | null;
}

function cleanTripFields(input: TripFields) {
  const nameBn = blank(input.nameBn);
  const placeBn = blank(input.placeBn);
  const dateKey = (input.dateKey ?? "").trim();
  if (!nameBn) throw new Error(TRIP_PLANNER_ERRORS_BN.emptyName);
  if (!placeBn) throw new Error(TRIP_PLANNER_ERRORS_BN.emptyPlace);
  if (!DATE_RE.test(dateKey) || Number.isNaN(Date.parse(`${dateKey}T00:00:00Z`))) throw new Error(TRIP_PLANNER_ERRORS_BN.badDate);
  return { nameBn, placeBn, dateKey, departAt: optTime(input.departAt), returnAt: optTime(input.returnAt) };
}

export async function createTrip(ctx: AppContext, input: TripFields & { copyFromTripId?: string | null }): Promise<TripRow> {
  const actorId = requireManage(ctx);
  const f = cleanTripFields(input);
  if (await Trip.exists({ nameBn: f.nameBn, dateKey: f.dateKey })) throw new Error(TRIP_PLANNER_ERRORS_BN.duplicateNameDate);

  const source = input.copyFromTripId ? await getTripOrThrow(input.copyFromTripId) : null;
  const trip = await Trip.create({
    ...f,
    status: "ACTIVE",
    checkpoints: source ? source.checkpoints.map((c) => ({ key: c.key, labelBn: c.labelBn, order: c.order })) : DEFAULT_TRIP_CHECKPOINTS,
    supervisorStaffIds: source?.supervisorStaffIds ?? [],
  });

  if (source) {
      // Copy groups, people and the program; head counts, absent marks and packed ticks are never copied.
    const [groups, people] = await Promise.all([
      TripGroup.find({ tripId: source._id }).sort({ order: 1 }).lean(),
      TripPerson.find({ tripId: source._id }).sort({ order: 1 }).lean(),
    ]);
    const groupMap = new Map<string, Types.ObjectId>();
    const personMap = new Map<string, Types.ObjectId>();
    for (const g of groups) groupMap.set(g._id.toString(), new Types.ObjectId());
    for (const p of people) personMap.set(p._id.toString(), new Types.ObjectId());
    const mapRef = (m: Map<string, Types.ObjectId>, id?: Types.ObjectId) => (id ? m.get(id.toString()) : undefined);

    if (groups.length) {
      await TripGroup.insertMany(
        groups.map(({ _id, createdAt: _c, updatedAt: _u, ...g }) => ({ ...g, _id: groupMap.get(_id.toString()), tripId: trip._id })),
      );
    }
    if (people.length) {
      await TripPerson.insertMany(
        people.map(({ _id, createdAt: _c, updatedAt: _u, ...p }) => ({
          ...p,
          _id: personMap.get(_id.toString()),
          tripId: trip._id,
          careGroupId: mapRef(groupMap, p.careGroupId),
          gameGroupId: mapRef(groupMap, p.gameGroupId),
          vehicleGroupId: mapRef(groupMap, p.vehicleGroupId),
          withPersonId: mapRef(personMap, p.withPersonId),
          absent: false,
          leftAt: undefined,
          leftWithBn: undefined,
        })),
      );
    }
    await copyTripProgram(source._id, trip._id, groupMap);
  }

  await audit(actorId, trip._id, "createTrip", [], { copyFromTripId: source?._id.toString() ?? null });
  return tripRowOut(trip);
}

export async function updateTrip(ctx: AppContext, tripId: string, input: TripFields & { status: string }): Promise<TripRow> {
  const actorId = requireManage(ctx);
  const trip = await getTripOrThrow(tripId);
  const f = cleanTripFields(input);
  if (!(TRIP_STATUSES as readonly string[]).includes(input.status)) throw new Error(TRIP_PLANNER_ERRORS_BN.invalidStatus);
  if (await Trip.exists({ nameBn: f.nameBn, dateKey: f.dateKey, _id: { $ne: trip._id } })) {
    throw new Error(TRIP_PLANNER_ERRORS_BN.duplicateNameDate);
  }
  const $set: Record<string, unknown> = { nameBn: f.nameBn, dateKey: f.dateKey, placeBn: f.placeBn, status: input.status as TripStatus };
  const $unset: Record<string, ""> = {};
  if (f.departAt) $set.departAt = f.departAt;
  else $unset.departAt = "";
  if (f.returnAt) $set.returnAt = f.returnAt;
  else $unset.returnAt = "";
  const updated = await Trip.findByIdAndUpdate(trip._id, { $set, $unset }, { new: true, runValidators: true }).lean();
  await audit(actorId, trip._id, "updateTrip", []);
  return tripRowOut(updated!);
}

export async function setTripCheckpoints(ctx: AppContext, tripId: string, labels: string[], keys: string[]): Promise<TripCheckpointOut[]> {
  const actorId = requireManage(ctx);
  const trip = await getTripOrThrow(tripId);
  if (labels.length !== keys.length) throw new Error(TRIP_PLANNER_ERRORS_BN.labelKeyMismatch);

  const oldKeys = new Set(trip.checkpoints.map((c) => c.key));
  const used = new Set(keys.map((k) => k.trim()).filter(Boolean));
  let n = 1;
  const next: TripCheckpointOut[] = labels.map((raw, i) => {
    const labelBn = blank(raw);
    if (!labelBn) throw new Error(TRIP_PLANNER_ERRORS_BN.emptyLabel);
    let key = keys[i].trim();
    if (!key) {
      while (used.has(`cp${n}`) || oldKeys.has(`cp${n}`)) n++;
      key = `cp${n}`;
      used.add(key);
    }
    return { key, labelBn, order: i + 1 };
  });
  if (new Set(next.map((c) => c.key)).size !== next.length) throw new Error(TRIP_PLANNER_ERRORS_BN.duplicateKey);

  const removed = [...oldKeys].filter((k) => !next.some((c) => c.key === k));
  if (removed.length && (await TripHeadCount.exists({ tripId: trip._id, checkpointKey: { $in: removed } }))) {
    throw new Error(TRIP_PLANNER_ERRORS_BN.checkpointHasCounts);
  }
  await Trip.updateOne({ _id: trip._id }, { $set: { checkpoints: next } });
  await audit(actorId, trip._id, "setTripCheckpoints", next.map((c) => c.key));
  return next;
}

export async function deleteTrip(ctx: AppContext, tripId: string): Promise<boolean> {
  const actorId = requireManage(ctx);
  const trip = await getTripOrThrow(tripId);
  if (await TripHeadCount.exists({ tripId: trip._id })) throw new Error(TRIP_PLANNER_ERRORS_BN.headCountExists);
  await Promise.all([
    TripGroup.deleteMany({ tripId: trip._id }),
    TripPerson.deleteMany({ tripId: trip._id }),
    deleteTripProgram(trip._id),
  ]);
  await Trip.deleteOne({ _id: trip._id });
  await audit(actorId, trip._id, "deleteTrip", [], { nameBn: trip.nameBn, dateKey: trip.dateKey });
  return true;
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

export interface UpsertTripGroupInput {
  tripId: string;
  groupId?: string | null;
  kind: string;
  nameBn: string;
  leaderStaffId?: string | null;
  helperStaffIds: string[];
  capacity?: number | null;
}

async function staffNames(ids: Types.ObjectId[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const users = await User.find({ _id: { $in: ids } }, { name: 1 }).lean();
  return new Map(users.map((u) => [u._id.toString(), u.name]));
}

export async function upsertTripGroup(ctx: AppContext, input: UpsertTripGroupInput): Promise<TripGroupOut> {
  const actorId = requireManage(ctx);
  const trip = await getTripOrThrow(input.tripId);
  if (!(TRIP_GROUP_KINDS as readonly string[]).includes(input.kind)) throw new Error(TRIP_PLANNER_ERRORS_BN.badKind);
  const kind = input.kind as TripGroupKind;
  const nameBn = blank(input.nameBn);
  if (!nameBn) throw new Error(TRIP_PLANNER_ERRORS_BN.emptyName);
  if (input.capacity != null && (!Number.isInteger(input.capacity) || input.capacity < 1)) throw new Error(TRIP_PLANNER_ERRORS_BN.badCapacity);

  const leaderId = blank(input.leaderStaffId) ? oid(input.leaderStaffId!) : null;
  if (blank(input.leaderStaffId) && !leaderId) throw new Error(TRIP_PLANNER_ERRORS_BN.staffNotFound);
  const helperIds = [...new Set(input.helperStaffIds.map((s) => s.trim()).filter(Boolean))].map((s) => {
    const id = oid(s);
    if (!id) throw new Error(TRIP_PLANNER_ERRORS_BN.staffNotFound);
    return id;
  });
  const nameMap = await staffNames([...(leaderId ? [leaderId] : []), ...helperIds]);
  if (leaderId && !nameMap.has(leaderId.toString())) throw new Error(TRIP_PLANNER_ERRORS_BN.staffNotFound);
  if (helperIds.some((id) => !nameMap.has(id.toString()))) throw new Error(TRIP_PLANNER_ERRORS_BN.staffNotFound);

  const fields = {
    nameBn,
    helperStaffIds: helperIds,
    helperNames: helperIds.map((id) => nameMap.get(id.toString())!),
  };
  const $unset: Record<string, ""> = {};
  const $set: Record<string, unknown> = { ...fields };
  if (leaderId) {
    $set.leaderStaffId = leaderId;
    $set.leaderName = nameMap.get(leaderId.toString());
  } else {
    $unset.leaderStaffId = "";
    $unset.leaderName = "";
  }
  if (kind === "VEHICLE" && input.capacity != null) $set.capacity = input.capacity;
  else $unset.capacity = "";

  let group: GroupLean;
  let action: string;
  if (blank(input.groupId)) {
    const existing = await getTripGroup(trip._id, input.groupId!);
    if (existing.kind !== kind) throw new Error(TRIP_PLANNER_ERRORS_BN.cannotChangeKind);
    group = (await TripGroup.findByIdAndUpdate(existing._id, { $set, $unset }, { new: true }).lean())!;
    action = "updateGroup";
  } else {
    const siblings = await TripGroup.find({ tripId: trip._id }, { kind: 1, code: 1, order: 1 }).lean();
    const prefix = kind === "CARE" ? "C" : kind === "GAME" ? "G" : "L";
    const usedCodes = new Set(siblings.map((g) => g.code));
    let n = siblings.filter((g) => g.kind === kind).length + 1;
    while (usedCodes.has(`${prefix}${n}`)) n++;
    const created = await TripGroup.create({
      tripId: trip._id,
      kind,
      code: `${prefix}${n}`,
      ...fields,
      ...(leaderId ? { leaderStaffId: leaderId, leaderName: nameMap.get(leaderId.toString()) } : {}),
      ...(kind === "VEHICLE" && input.capacity != null ? { capacity: input.capacity } : {}),
      order: Math.max(0, ...siblings.map((g) => g.order)) + 1,
    });
    group = created.toObject();
    action = "createGroup";
  }

  const members = kind === "CARE" ? await TripPerson.find({ tripId: trip._id, careGroupId: group._id }, { _id: 1 }).lean() : [];
  await audit(actorId, trip._id, action, [group._id.toString()]);
  return groupOut(group, members.map((m) => m._id.toString()));
}

export async function deleteTripGroup(ctx: AppContext, tripId: string, groupId: string): Promise<boolean> {
  const actorId = requireManage(ctx);
  const trip = await getTripOrThrow(tripId);
  const group = await getTripGroup(trip._id, groupId);
  if (group.kind === "CARE" && (await TripHeadCount.exists({ tripId: trip._id, groupId: group._id }))) {
    throw new Error(TRIP_PLANNER_ERRORS_BN.careGroupHasCounts);
  }
  const field = group.kind === "CARE" ? "careGroupId" : group.kind === "GAME" ? "gameGroupId" : "vehicleGroupId";
  await TripPerson.updateMany({ tripId: trip._id, [field]: group._id }, { $unset: { [field]: "" } });
  // A game team also leaves the rotation (so equipment counts stay right).
  if (group.kind === "GAME") await TripRound.updateMany({ tripId: trip._id }, { $pull: { cells: { gameGroupId: group._id } } });
  await TripGroup.deleteOne({ _id: group._id });
  await audit(actorId, trip._id, "deleteGroup", [group._id.toString()], { code: group.code });
  return true;
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

export async function addTripStudents(ctx: AppContext, tripId: string, studentIds: string[]): Promise<TripPersonOut[]> {
  const actorId = requireManage(ctx);
  const trip = await getTripOrThrow(tripId);
  const wanted = [...new Set(studentIds)].map(oid).filter((id): id is Types.ObjectId => !!id);
  if (!wanted.length) return [];

  const already = await TripPerson.find({ tripId: trip._id, studentId: { $in: wanted } }, { studentId: 1 }).lean();
  const alreadyIds = new Set(already.map((p) => p.studentId!.toString()));
  const students = await Student.find({ _id: { $in: wanted.filter((id) => !alreadyIds.has(id.toString())) } }, { name: 1, nameBn: 1, gender: 1, classId: 1 }).lean();
  if (!students.length) return [];
  const classes = await Class.find({ _id: { $in: [...new Set(students.map((s) => s.classId.toString()))] } }, { level: 1, nameBn: 1 }).lean();
  const classById = new Map(classes.map((c) => [c._id.toString(), c]));
  // Keep the order the manager picked them in (the app sends them class by class).
  const pos = new Map(wanted.map((id, i) => [id.toString(), i]));
  students.sort((a, b) => pos.get(a._id.toString())! - pos.get(b._id.toString())!);

  let order = await nextPersonOrder(trip._id);
  const created = await TripPerson.insertMany(
    students.map((s) => ({
      tripId: trip._id,
      kind: "STUDENT",
      studentId: s._id,
      nameBn: s.nameBn || s.name,
      classLabelBn: classById.get(s.classId.toString())?.nameBn,
      gender: studentGender(s.gender),
      absent: false,
      order: order++,
    })),
  );
  await audit(actorId, trip._id, "addStudents", created.map((p) => p._id.toString()));
  return created.map((p) => personOut(p.toObject()));
}

export async function addTripStaff(ctx: AppContext, tripId: string, userIds: string[]): Promise<TripPersonOut[]> {
  const actorId = requireManage(ctx);
  const trip = await getTripOrThrow(tripId);
  const wanted = [...new Set(userIds)].map(oid).filter((id): id is Types.ObjectId => !!id);
  if (!wanted.length) return [];

  const already = await TripPerson.find({ tripId: trip._id, staffId: { $in: wanted } }, { staffId: 1 }).lean();
  const alreadyIds = new Set(already.map((p) => p.staffId!.toString()));
  const users = await User.find({ _id: { $in: wanted.filter((id) => !alreadyIds.has(id.toString())) } }, { name: 1 }).lean();
  if (!users.length) return [];
  const pos = new Map(wanted.map((id, i) => [id.toString(), i]));
  users.sort((a, b) => pos.get(a._id.toString())! - pos.get(b._id.toString())!);

  let order = await nextPersonOrder(trip._id);
  const created = await TripPerson.insertMany(
    // Gender is not on the login; "M" until the manager changes it in the person editor.
    users.map((u) => ({ tripId: trip._id, kind: "STAFF", staffId: u._id, nameBn: u.name, gender: "M", absent: false, order: order++ })),
  );
  await audit(actorId, trip._id, "addStaff", created.map((p) => p._id.toString()));
  return created.map((p) => personOut(p.toObject()));
}

export interface AddTripGuestInput {
  tripId: string;
  kind: string;
  nameBn: string;
  gender: string;
  classLabelBn?: string | null;
  withPersonId?: string | null;
}

export async function addTripGuest(ctx: AppContext, input: AddTripGuestInput): Promise<TripPersonOut> {
  const actorId = requireManage(ctx);
  const trip = await getTripOrThrow(input.tripId);
  if (input.kind !== "GUEST" && input.kind !== "CHILD") throw new Error(TRIP_PLANNER_ERRORS_BN.guestKind);
  if (!(GENDERS as readonly string[]).includes(input.gender)) throw new Error(TRIP_PLANNER_ERRORS_BN.invalidGender);
  const nameBn = blank(input.nameBn);
  if (!nameBn) throw new Error(TRIP_PLANNER_ERRORS_BN.emptyName);
  let withPersonId: Types.ObjectId | undefined;
  if (blank(input.withPersonId)) {
    const adult = await TripPerson.findOne({ _id: oid(input.withPersonId!), tripId: trip._id }, { _id: 1 }).lean();
    if (!adult) throw new Error(TRIP_PLANNER_ERRORS_BN.withPersonNotOnTrip);
    withPersonId = adult._id;
  }
  const created = await TripPerson.create({
    tripId: trip._id,
    kind: input.kind,
    nameBn,
    classLabelBn: blank(input.classLabelBn),
    gender: input.gender,
    withPersonId,
    absent: false,
    order: await nextPersonOrder(trip._id),
  });
  await audit(actorId, trip._id, "addGuest", [created._id.toString()]);
  return personOut(created.toObject());
}

export interface UpdateTripPersonInput {
  tripId: string;
  personId: string;
  gender: string;
  careGroupId?: string | null;
  gameGroupId?: string | null;
  vehicleGroupId?: string | null;
  seatLabelBn?: string | null;
  withPersonId?: string | null;
  noteBn?: string | null;
}

/** FULL replace of the planner fields: a missing / null / "" value clears that field. */
export async function updateTripPerson(ctx: AppContext, input: UpdateTripPersonInput): Promise<TripPersonOut> {
  const actorId = requireManage(ctx);
  const trip = await getTripOrThrow(input.tripId);
  const person = await getTripPerson(trip._id, input.personId);
  if (!(GENDERS as readonly string[]).includes(input.gender)) throw new Error(TRIP_PLANNER_ERRORS_BN.invalidGender);

  const $set: Record<string, unknown> = { gender: input.gender };
  const $unset: Record<string, ""> = {};
  const refs: [keyof UpdateTripPersonInput & string, TripGroupKind][] = [
    ["careGroupId", "CARE"],
    ["gameGroupId", "GAME"],
    ["vehicleGroupId", "VEHICLE"],
  ];
  for (const [field, kind] of refs) {
    const v = blank(input[field] as string | null | undefined);
    if (v) $set[field] = (await getTripGroup(trip._id, v, kind))._id;
    else $unset[field] = "";
  }
  const withId = blank(input.withPersonId);
  if (withId) {
    if (withId === person._id.toString()) throw new Error(TRIP_PLANNER_ERRORS_BN.selfWithPerson);
    const adult = await TripPerson.findOne({ _id: oid(withId), tripId: trip._id }, { _id: 1 }).lean();
    if (!adult) throw new Error(TRIP_PLANNER_ERRORS_BN.withPersonNotOnTrip);
    $set.withPersonId = adult._id;
  } else $unset.withPersonId = "";
  for (const field of ["seatLabelBn", "noteBn"] as const) {
    const v = blank(input[field]);
    if (v) $set[field] = v;
    else $unset[field] = "";
  }

  const updated = await TripPerson.findByIdAndUpdate(person._id, { $set, $unset }, { new: true }).lean();
  await audit(actorId, trip._id, "updatePerson", [person._id.toString()]);
  return personOut(updated!);
}

export async function assignTripPeople(ctx: AppContext, tripId: string, personIds: string[], kind: string, groupId?: string | null): Promise<TripPersonOut[]> {
  const actorId = requireManage(ctx);
  const trip = await getTripOrThrow(tripId);
  if (!(TRIP_GROUP_KINDS as readonly string[]).includes(kind)) throw new Error(TRIP_PLANNER_ERRORS_BN.badKind);
  const k = kind as TripGroupKind;
  const ids = [...new Set(personIds)].map(oid).filter((id): id is Types.ObjectId => !!id);
  if (!ids.length) return [];
  if ((await TripPerson.countDocuments({ _id: { $in: ids }, tripId: trip._id })) !== ids.length) {
    throw new Error(TRIP_PLANNER_ERRORS_BN.personNotFound);
  }
  const field = k === "CARE" ? "careGroupId" : k === "GAME" ? "gameGroupId" : "vehicleGroupId";
  const target = blank(groupId) ? await getTripGroup(trip._id, groupId!, k) : null;
  await TripPerson.updateMany(
    { _id: { $in: ids }, tripId: trip._id },
    target ? { $set: { [field]: target._id } } : { $unset: { [field]: "" } },
  );
  const updated = await TripPerson.find({ _id: { $in: ids } }).sort({ order: 1 }).lean();
  await audit(actorId, trip._id, "assignPeople", ids.map((id) => id.toString()), { kind: k, groupId: target?._id.toString() ?? null });
  return updated.map(personOut);
}

export async function removeTripPerson(ctx: AppContext, tripId: string, personId: string): Promise<boolean> {
  const actorId = requireManage(ctx);
  const trip = await getTripOrThrow(tripId);
  const person = await getTripPerson(trip._id, personId);
  if (await TripHeadCount.exists({ tripId: trip._id, missingPersonIds: person._id })) {
    throw new Error(TRIP_PLANNER_ERRORS_BN.personInHeadCount);
  }
  await TripPerson.updateMany({ tripId: trip._id, withPersonId: person._id }, { $unset: { withPersonId: "" } });
  await TripPerson.deleteOne({ _id: person._id });
  await audit(actorId, trip._id, "removePerson", [person._id.toString()], { nameBn: person.nameBn });
  return true;
}
