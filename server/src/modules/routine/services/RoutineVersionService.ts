import { Types } from "mongoose";
import { RoutineVersion, type IRoutineVersion } from "../models/RoutineVersion";
import { RoutineSlot, type IRoutineSlot } from "../models/RoutineSlot";
import { PeriodGrid } from "../models/PeriodGrid";
import { Section } from "../../foundation/models/Section";
import { SubjectGroup } from "../models/SubjectGroup";
import { User } from "../../foundation/models/User";
import { writeAudit } from "../../platform/services/AuditService";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { periodsOn } from "../periods";
import { dayStartMinutesOn } from "../dayStart";
import { computePeriodTimes } from "../schedule";
import { currentAcademicYearId } from "../../foundation/services/currentYear";

export interface CreateRoutineVersionDraftInput {
  academicYearId: string;
  title: string;
  note: string;
  effectiveFrom: Date;
  actorId: string;
}

export interface UpdateRoutineVersionDraftInput {
  id: string;
  title?: string;
  note?: string;
  effectiveFrom?: Date;
  actorId: string;
}

export interface RoutineVersionState {
  status: "UPCOMING" | "LIVE" | "SUPERSEDED";
  reason: string;
}

export interface RoutineVersionDiff {
  added: Array<{
    dayOfWeek: string;
    periodNumber: number;
    subject: string;
    teacherId?: string;
    roomId?: string;
  }>;
  removed: Array<{
    dayOfWeek: string;
    periodNumber: number;
    subject: string;
    teacherId?: string;
    roomId?: string;
  }>;
  changed: Array<{
    dayOfWeek: string;
    periodNumber: number;
    subject: string;
    teacherId?: { old: string | null; new: string | null };
    roomId?: { old: string | null; new: string | null };
  }>;
}

/**
 * Create a new routine version draft. Only one DRAFT per (academicYearId, effectiveFrom) is allowed.
 */
export async function createRoutineVersionDraft(
  input: CreateRoutineVersionDraftInput
): Promise<IRoutineVersion> {
  // Check if a draft already exists for this (academicYearId, effectiveFrom)
  const existingDraft = await RoutineVersion.findOne({
    academicYearId: new Types.ObjectId(input.academicYearId),
    effectiveFrom: input.effectiveFrom,
    status: "DRAFT",
  }).lean();

  if (existingDraft) {
    throw new Error(`A draft version already exists for this effective date: ${input.effectiveFrom.toISOString().slice(0, 10)}`);
  }

  return RoutineVersion.create({
    academicYearId: new Types.ObjectId(input.academicYearId),
    title: input.title,
    note: input.note,
    effectiveFrom: input.effectiveFrom,
    status: "DRAFT",
    createdBy: new Types.ObjectId(input.actorId),
  });
}

/**
 * Update a routine version draft. Refused when published.
 */
export async function updateRoutineVersionDraft(
  input: UpdateRoutineVersionDraftInput
): Promise<IRoutineVersion> {
  const version = await RoutineVersion.findById(input.id).lean();
  if (!version) {
    throw new Error("Routine version not found");
  }

  if (version.status === "PUBLISHED") {
    throw new Error("Cannot edit a published version");
  }

  const updateData: Partial<IRoutineVersion> = {};
  if (input.title !== undefined) updateData.title = input.title;
  if (input.note !== undefined) updateData.note = input.note;
  if (input.effectiveFrom !== undefined) {
    // Check if another draft exists for the new effectiveFrom date
    const existingDraft = await RoutineVersion.findOne({
      academicYearId: version.academicYearId,
      effectiveFrom: input.effectiveFrom,
      status: "DRAFT",
      _id: { $ne: version._id },
    }).lean();

    if (existingDraft) {
      throw new Error(`Another draft already exists for this effective date: ${input.effectiveFrom.toISOString().slice(0, 10)}`);
    }
    updateData.effectiveFrom = input.effectiveFrom;
  }

  return RoutineVersion.findByIdAndUpdate(
    input.id,
    updateData,
    { new: true }
  ) as unknown as Promise<IRoutineVersion>;
}

/**
 * Publish a routine version. Builds the snapshot from slots in force on effectiveFrom,
 * assigns the next number for the year, and sets status to PUBLISHED.
 */
export async function publishRoutineVersion(
  id: string,
  actorId: string
): Promise<IRoutineVersion> {
  const version = await RoutineVersion.findById(id).lean();
  if (!version) {
    throw new Error("Routine version not found");
  }

  if (version.status === "PUBLISHED") {
    throw new Error("Version is already published");
  }

  // Get the next number for this academic year
  const lastVersion = await RoutineVersion.findOne({
    academicYearId: version.academicYearId,
    number: { $exists: true },
  })
    .sort({ number: -1 })
    .lean();

  const nextNumber = lastVersion ? lastVersion.number + 1 : 1;

  // Build the snapshot from slots in force on effectiveFrom
  const snapshot = await buildSnapshot(version.effectiveFrom, version.academicYearId);

  // Update the version with number, snapshot, and published status
  const updatedVersion = await RoutineVersion.findByIdAndUpdate(
    id,
    {
      number: nextNumber,
      snapshot,
      status: "PUBLISHED",
      publishedBy: new Types.ObjectId(actorId),
      publishedAt: new Date(),
    },
    { new: true }
  ) as unknown as Promise<IRoutineVersion>;

  // Write audit log
  await writeAudit({
    eventKind: "ROUTINE_VERSION_PUBLISHED",
    actorId,
    targetId: id,
    targetKind: "RoutineVersion",
    meta: {
      number: nextNumber,
      effectiveFrom: version.effectiveFrom.toISOString().slice(0, 10),
      title: version.title,
    },
  });

  return updatedVersion;
}

/**
 * Determine the state of a version given today's date.
 */
export function routineVersionState(
  version: IRoutineVersion,
  allVersions: IRoutineVersion[],
  today: Date = new Date()
): RoutineVersionState {
  const versionDay = dhakaDayKey(version.effectiveFrom);
  const todayDay = dhakaDayKey(today);

  // Find all versions with the same effective day
  const sameDayVersions = allVersions.filter(v => 
    dhakaDayKey(v.effectiveFrom) === versionDay && v.number !== undefined
  );

  // Higher number wins on the same day
  const isLatestOnDay = sameDayVersions.length > 0 
    ? version.number === Math.max(...sameDayVersions.map(v => v.number!))
    : true;

  if (versionDay > todayDay) {
    return { status: "UPCOMING", reason: `Effective on ${versionDay} (future)` };
  } else if (versionDay === todayDay && isLatestOnDay) {
    return { status: "LIVE", reason: `Effective today and is the latest version` };
  } else {
    return { status: "SUPERSEDED", reason: `Superseded by newer version(s)` };
  }
}

/**
 * Compare two snapshots and return the differences.
 */
export function diffSnapshots(
  older: IRoutineVersionSnapshot | null,
  newer: IRoutineVersionSnapshot | null
): RoutineVersionDiff {
  const diff: RoutineVersionDiff = {
    added: [],
    removed: [],
    changed: [],
  };

  if (!older && !newer) return diff;
  if (!older) {
    // All slots are "added" if there's no older version
    return {
      added: newer!.slots.map(slot => ({
        dayOfWeek: slot.dayOfWeek,
        periodNumber: slot.periodNumber,
        subject: slot.subject,
        teacherId: slot.teacherId,
        roomId: slot.roomId,
      })),
      removed: [],
      changed: [],
    };
  }
  if (!newer) {
    // All slots are "removed" if there's no newer version
    return {
      added: [],
      removed: older.slots.map(slot => ({
        dayOfWeek: slot.dayOfWeek,
        periodNumber: slot.periodNumber,
        subject: slot.subject,
        teacherId: slot.teacherId,
        roomId: slot.roomId,
      })),
      changed: [],
    };
  }

  // Create maps for easier comparison
  const olderMap = new Map(
    older.slots.map(slot => [
      `${slot.dayOfWeek}-${slot.periodNumber}`,
      slot
    ])
  );
  const newerMap = new Map(
    newer.slots.map(slot => [
      `${slot.dayOfWeek}-${slot.periodNumber}`,
      slot
    ])
  );

  // Find added slots (in newer but not in older)
  for (const [key, newerSlot] of newerMap) {
    if (!olderMap.has(key)) {
      diff.added.push({
        dayOfWeek: newerSlot.dayOfWeek,
        periodNumber: newerSlot.periodNumber,
        subject: newerSlot.subject,
        teacherId: newerSlot.teacherId,
        roomId: newerSlot.roomId,
      });
    }
  }

  // Find removed slots (in older but not in newer)
  for (const [key, olderSlot] of olderMap) {
    if (!newerMap.has(key)) {
      diff.removed.push({
        dayOfWeek: olderSlot.dayOfWeek,
        periodNumber: olderSlot.periodNumber,
        subject: olderSlot.subject,
        teacherId: olderSlot.teacherId,
        roomId: olderSlot.roomId,
      });
    }
  }

  // Find changed slots (in both but different content)
  for (const [key, olderSlot] of olderMap) {
    const newerSlot = newerMap.get(key);
    if (newerSlot) {
      const changes: {
        dayOfWeek: string;
        periodNumber: number;
        subject: string;
        teacherId?: { old: string | null; new: string | null };
        roomId?: { old: string | null; new: string | null };
      } = {
        dayOfWeek: olderSlot.dayOfWeek,
        periodNumber: olderSlot.periodNumber,
        subject: olderSlot.subject,
      };

      let hasChanges = false;

      if (olderSlot.teacherId !== newerSlot.teacherId) {
        changes.teacherId = { old: olderSlot.teacherId, new: newerSlot.teacherId };
        hasChanges = true;
      }

      if (olderSlot.roomId !== newerSlot.roomId) {
        changes.roomId = { old: olderSlot.roomId, new: newerSlot.roomId };
        hasChanges = true;
      }

      if (hasChanges) {
        diff.changed.push(changes);
      }
    }
  }

  return diff;
}

/**
 * Build a snapshot of slots in force on a given date.
 */
async function buildSnapshot(effectiveFrom: Date, academicYearId: Types.ObjectId): Promise<IRoutineVersionSnapshot> {
  // Get all active slots on the effective date
  const slots = await RoutineSlot.find({
    active: true,
    effectiveFrom: { $lte: effectiveFrom },
    effectiveTo: { $exists: false, $gte: effectiveFrom },
  })
    .lean() as unknown as IRoutineSlot[];

  // Get period grids for the snapshot
  const grids = await PeriodGrid.find({ active: true }).lean();
  const periodLists: Record<string, Array<{
    periodNumber: number;
    durationMin: number;
    isBreak: boolean;
    track: PeriodTrack;
    nameBn: string;
  }>> = {};

  for (const grid of grids) {
    const periods = periodsOn(grid, effectiveFrom);
    periodLists[grid.audienceKey] = periods.map(p => ({
      periodNumber: p.number,
      durationMin: p.durationMin,
      isBreak: p.isBreak,
      track: p.track,
      nameBn: p.nameBn,
    }));
  }

  // Resolve slot details for the snapshot
  const slotSnapshots = await Promise.all(
    slots.map(async (slot) => {
      let sectionName: string | undefined;
      let subjectGroupName: string | undefined;
      let teacherName: string | undefined;
      let roomName: string | undefined;

      if (slot.groupType === "section") {
        const section = await Section.findById(slot.groupId).select("nameBn").lean();
        if (section) sectionName = section.nameBn;
      } else if (slot.groupType === "subjectgroup") {
        const group = await SubjectGroup.findById(slot.groupId).select("nameBn").lean();
        if (group) subjectGroupName = group.nameBn;
      }

      if (slot.teacherId) {
        const teacher = await User.findById(slot.teacherId).select("name").lean();
        if (teacher) teacherName = teacher.name;
      }

      if (slot.roomId) {
        const room = await (await import("../models/Room")).Room.findById(slot.roomId).select("name").lean();
        if (room) roomName = room.name;
      }

      return {
        dayOfWeek: slot.dayOfWeek,
        periodNumber: slot.periodNumber,
        subject: slot.subject,
        track: slot.track,
        isBreak: slot.isBreak,
        sectionId: slot.groupId.toString(),
        sectionName,
        subjectGroupId: slot.groupId.toString(),
        subjectGroupName,
        teacherId: slot.teacherId?.toString(),
        teacherName,
        roomId: slot.roomId?.toString(),
        roomName,
        effectiveFrom: slot.effectiveFrom,
        effectiveTo: slot.effectiveTo || undefined,
      };
    })
  );

  return {
    slots: slotSnapshots,
    periodLists,
  };
}