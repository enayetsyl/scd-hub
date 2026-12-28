/**
 * RoutineVersionService — draft, publish and compare numbered routine versions.
 * `routineVersionState`, `previousVersion` and `diffSnapshots` are pure.
 */
import { Types, isValidObjectId } from "mongoose";
import { DAYS_OF_WEEK } from "@scd/shared";
import {
  RoutineVersion,
  type IRoutineVersion,
  type RoutineVersionSlot,
  type RoutineVersionSnapshot,
} from "../models/RoutineVersion";
import { RoutineSlot, type IRoutineSlot } from "../models/RoutineSlot";
import { PeriodGrid } from "../models/PeriodGrid";
import { Room } from "../models/Room";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { Class } from "../../foundation/models/Class";
import { writeAudit } from "../../platform/services/AuditService";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { liveWindow } from "../liveWindow";
import { periodsOn } from "../periods";
import { dayStartMinutesOn } from "../dayStart";
import { computePeriodTimes, hhmmToMinutes } from "../schedule";
import { enrichRoutineSlots } from "../slotView";

const NOT_FOUND = "Routine version not found";
const PUBLISHED_IS_FINAL = "A published routine version cannot be changed";
const DRAFT_EXISTS = "A draft already exists for this start date";

const isDuplicateKey = (e: unknown): boolean => (e as { code?: number })?.code === 11000;

/** The Dhaka calendar day of `d`, stored the way slot dates are (`new Date("YYYY-MM-DD")`). */
function dayOf(d: Date): Date {
  if (isNaN(d.getTime())) throw new Error("Invalid effectiveFrom");
  return new Date(dhakaDayKey(d));
}

function requireTitle(title: string): string {
  const t = title.trim();
  if (!t) throw new Error("Title is required");
  return t;
}

export async function findRoutineVersion(id: string): Promise<IRoutineVersion> {
  const v = isValidObjectId(id) ? await RoutineVersion.findById(id).lean() : null;
  if (!v) throw new Error(NOT_FOUND);
  return v as unknown as IRoutineVersion;
}

export async function createRoutineVersionDraft(input: {
  academicYearId: string;
  title: string;
  note?: string | null;
  effectiveFrom: Date;
  actorId: string;
}): Promise<IRoutineVersion> {
  const title = requireTitle(input.title);
  const effectiveFrom = dayOf(input.effectiveFrom);
  if (!isValidObjectId(input.academicYearId) || !(await AcademicYear.exists({ _id: input.academicYearId })))
    throw new Error("Academic year not found");
  if (await RoutineVersion.exists({ academicYearId: input.academicYearId, effectiveFrom, status: "DRAFT" }))
    throw new Error(DRAFT_EXISTS);

  let created: IRoutineVersion;
  try {
    created = await RoutineVersion.create({
      academicYearId: new Types.ObjectId(input.academicYearId),
      title,
      note: input.note ?? "",
      effectiveFrom,
      createdBy: new Types.ObjectId(input.actorId),
    });
  } catch (e) {
    if (isDuplicateKey(e)) throw new Error(DRAFT_EXISTS);
    throw e;
  }
  await writeAudit({
    eventKind: "ROUTINE_VERSION_CREATED",
    actorId: input.actorId,
    targetId: created._id,
    targetKind: "RoutineVersion",
    meta: { effectiveFrom: dhakaDayKey(effectiveFrom), title },
  });
  return created.toObject();
}

export async function updateRoutineVersionDraft(input: {
  id: string;
  title?: string | null;
  note?: string | null;
  effectiveFrom?: Date | null;
}): Promise<IRoutineVersion> {
  const version = await findRoutineVersion(input.id);
  if (version.status !== "DRAFT") throw new Error(PUBLISHED_IS_FINAL);

  const set: Record<string, unknown> = {};
  if (input.title != null) set.title = requireTitle(input.title);
  if (input.note != null) set.note = input.note.trim();
  if (input.effectiveFrom != null) set.effectiveFrom = dayOf(input.effectiveFrom);

  let updated;
  try {
    updated = await RoutineVersion.findOneAndUpdate({ _id: version._id, status: "DRAFT" }, { $set: set }, { new: true }).lean();
  } catch (e) {
    if (isDuplicateKey(e)) throw new Error(DRAFT_EXISTS);
    throw e;
  }
  if (!updated) throw new Error(PUBLISHED_IS_FINAL);
  return updated as unknown as IRoutineVersion;
}

/** The frozen values of the routine in force on `day`, for one academic year. */
async function buildSnapshot(day: Date, academicYearId: Types.ObjectId): Promise<RoutineVersionSnapshot> {
  const classes = await Class.find({ academicYearId }).select("_id").lean();
  const classIds = new Set(classes.map((c) => c._id.toString()));
  const live = (await RoutineSlot.find({ active: true, ...liveWindow(day) }).lean()) as unknown as IRoutineSlot[];
  // A section slot belongs to its class's year; a Quran/Arabic group has no year.
  const slots = live.filter((s) => s.groupType === "subjectgroup" || (!!s.classId && classIds.has(s.classId.toString())));

  const enriched = await enrichRoutineSlots(slots, day);
  const rooms = await Room.find({ _id: { $in: slots.flatMap((s) => (s.roomId ? [s.roomId] : [])) } })
    .select("nameBn")
    .lean();
  const roomName = new Map(rooms.map((r) => [r._id.toString(), r.nameBn]));

  const frozen: RoutineVersionSlot[] = enriched.map((s) => {
    const isSection = s.groupType === "section";
    const groupId = s.groupId.toString();
    const roomId = s.roomId ? s.roomId.toString() : null;
    return {
      dayOfWeek: s.dayOfWeek,
      periodNumber: s.periodNumber,
      startMinutes: s.startTime ? hhmmToMinutes(s.startTime) : null,
      endMinutes: s.endTime ? hhmmToMinutes(s.endTime) : null,
      sectionId: isSection ? groupId : null,
      sectionName: isSection ? s.groupName : null,
      subjectGroupId: isSection ? null : groupId,
      subjectGroupName: isSection ? null : s.groupName,
      subject: s.subject,
      track: s.track,
      isBreak: s.isBreak,
      teacherId: s.teacherId ? s.teacherId.toString() : null,
      teacherName: s.teacherName,
      roomId,
      roomName: roomId ? roomName.get(roomId) ?? null : null,
    };
  });

  const grids = await PeriodGrid.find({ season: "regular", active: true }).sort({ audienceKey: 1 }).lean();
  const dayStart = await dayStartMinutesOn(day);
  const periodLists = grids.map((g) => ({
    audienceKey: g.audienceKey,
    periods: computePeriodTimes(dayStart, periodsOn(g, day)).map((p) => ({
      periodNumber: p.number,
      startMinutes: p.startMinutes,
      endMinutes: p.endMinutes,
      durationMin: p.durationMin,
      isBreak: p.isBreak,
      track: p.track,
      nameBn: p.nameBn,
    })),
  }));

  return { slots: sortSlots(frozen), periodLists };
}

/**
 * Publish a draft. The write is conditional on the row still being the draft the snapshot was built
 * from, so a second press changes nothing. Two different drafts racing for one number are settled by
 * the unique (year, number) index: the loser reads the new highest number and tries again.
 */
export async function publishRoutineVersion(id: string, actorId: string): Promise<IRoutineVersion> {
  const draft = await findRoutineVersion(id);
  if (draft.status !== "DRAFT") throw new Error("Routine version is already published");
  const snapshot = await buildSnapshot(draft.effectiveFrom, draft.academicYearId);

  for (let attempt = 0; attempt < 5; attempt++) {
    const last = await RoutineVersion.findOne({ academicYearId: draft.academicYearId, number: { $exists: true } })
      .sort({ number: -1 })
      .select("number")
      .lean();
    const number = (last?.number ?? 0) + 1;
    let published;
    try {
      published = await RoutineVersion.findOneAndUpdate(
        { _id: draft._id, status: "DRAFT", updatedAt: draft.updatedAt },
        { $set: { status: "PUBLISHED", number, snapshot, publishedBy: new Types.ObjectId(actorId), publishedAt: new Date() } },
        { new: true },
      ).lean();
    } catch (e) {
      if (isDuplicateKey(e)) continue;
      throw e;
    }
    if (!published) {
      const now = await findRoutineVersion(id);
      throw new Error(now.status === "PUBLISHED" ? "Routine version is already published" : "The draft changed while publishing; try again");
    }
    await writeAudit({
      eventKind: "ROUTINE_VERSION_PUBLISHED",
      actorId,
      targetId: draft._id,
      targetKind: "RoutineVersion",
      meta: { number, effectiveFrom: dhakaDayKey(draft.effectiveFrom), title: draft.title },
    });
    return published as unknown as IRoutineVersion;
  }
  throw new Error("Could not give the version a number; try again");
}

// ---------------------------------------------------------------------------
// Pure: state, order and differences
// ---------------------------------------------------------------------------

export type RoutineVersionState = "UPCOMING" | "LIVE" | "SUPERSEDED";

type VersionKey = Pick<IRoutineVersion, "_id" | "academicYearId" | "effectiveFrom" | "status" | "number">;

/** Order in time: start day, then number. */
function compareInTime(a: VersionKey, b: VersionKey): number {
  return dhakaDayKey(a.effectiveFrom).localeCompare(dhakaDayKey(b.effectiveFrom)) || (a.number ?? 0) - (b.number ?? 0);
}

function publishedOfSameYear<T extends VersionKey>(version: VersionKey, all: T[]): T[] {
  return all.filter((v) => v.status === "PUBLISHED" && String(v.academicYearId) === String(version.academicYearId));
}

/** Null for a draft. LIVE = the latest start not after today (same day: higher number). */
export function routineVersionState(version: VersionKey, all: VersionKey[], today: Date = new Date()): RoutineVersionState | null {
  if (version.status !== "PUBLISHED") return null;
  const todayKey = dhakaDayKey(today);
  if (dhakaDayKey(version.effectiveFrom) > todayKey) return "UPCOMING";
  const [live] = publishedOfSameYear(version, all)
    .filter((v) => dhakaDayKey(v.effectiveFrom) <= todayKey)
    .sort((a, b) => compareInTime(b, a));
  return !live || String(live._id) === String(version._id) ? "LIVE" : "SUPERSEDED";
}

/** The published version just before this one in time, or null for the first. */
export function previousVersion<T extends VersionKey>(version: VersionKey, all: T[]): T | null {
  const earlier = publishedOfSameYear(version, all)
    .filter((v) => compareInTime(v, version) < 0)
    .sort((a, b) => compareInTime(b, a));
  return earlier[0] ?? null;
}

export type RoutineSlotChangeField = "subject" | "teacher" | "room" | "time";

export interface RoutineSlotChange {
  before: RoutineVersionSlot;
  after: RoutineVersionSlot;
  fields: RoutineSlotChangeField[];
}

export interface RoutineVersionDiff {
  added: RoutineVersionSlot[];
  removed: RoutineVersionSlot[];
  changed: RoutineSlotChange[];
}

function sortSlots(slots: RoutineVersionSlot[]): RoutineVersionSlot[] {
  const day = (s: RoutineVersionSlot) => (DAYS_OF_WEEK as readonly string[]).indexOf(s.dayOfWeek);
  const group = (s: RoutineVersionSlot) => s.sectionName ?? s.subjectGroupName ?? "";
  return [...slots].sort((a, b) => day(a) - day(b) || a.periodNumber - b.periodNumber || group(a).localeCompare(group(b)));
}

/** Where a slot sits: day, period and the class section or subject group. */
const placeOf = (s: RoutineVersionSlot): string =>
  `${s.dayOfWeek}|${s.periodNumber}|${s.sectionId ? `s:${s.sectionId}` : `g:${s.subjectGroupId}`}`;

/** Names are not compared: a renamed teacher or room is not a routine change. */
function changedFields(a: RoutineVersionSlot, b: RoutineVersionSlot): RoutineSlotChangeField[] {
  const fields: RoutineSlotChangeField[] = [];
  if (a.subject !== b.subject || a.track !== b.track || a.isBreak !== b.isBreak) fields.push("subject");
  if (a.teacherId !== b.teacherId) fields.push("teacher");
  if (a.roomId !== b.roomId) fields.push("room");
  if (a.startMinutes !== b.startMinutes || a.endMinutes !== b.endMinutes) fields.push("time");
  return fields;
}

export function diffSnapshots(older: RoutineVersionSnapshot | null, newer: RoutineVersionSnapshot | null): RoutineVersionDiff {
  const places = new Map<string, { before: RoutineVersionSlot[]; after: RoutineVersionSlot[] }>();
  const at = (s: RoutineVersionSlot) => {
    const key = placeOf(s);
    return places.get(key) ?? places.set(key, { before: [], after: [] }).get(key)!;
  };
  for (const s of older?.slots ?? []) at(s).before.push(s);
  for (const s of newer?.slots ?? []) at(s).after.push(s);

  const diff: RoutineVersionDiff = { added: [], removed: [], changed: [] };
  for (const { before, after } of places.values()) {
    // A place may hold more than one slot: drop the unchanged ones, then pair what is left,
    // preferring the same subject, then the same teacher.
    const left = [...after];
    const unmatched = before.filter((b) => {
      const i = left.findIndex((a) => changedFields(b, a).length === 0);
      if (i >= 0) left.splice(i, 1);
      return i < 0;
    });
    for (const b of unmatched) {
      if (left.length === 0) {
        diff.removed.push(b);
        continue;
      }
      let i = left.findIndex((a) => a.subject === b.subject);
      if (i < 0) i = left.findIndex((a) => a.teacherId === b.teacherId);
      const [a] = left.splice(Math.max(i, 0), 1);
      diff.changed.push({ before: b, after: a, fields: changedFields(b, a) });
    }
    diff.added.push(...left);
  }

  diff.added = sortSlots(diff.added);
  diff.removed = sortSlots(diff.removed);
  const order = new Map(sortSlots(diff.changed.map((c) => c.after)).map((s, i) => [s, i]));
  diff.changed.sort((a, b) => order.get(a.after)! - order.get(b.after)!);
  return diff;
}
