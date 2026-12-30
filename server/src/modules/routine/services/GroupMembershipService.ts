/**
 * Dated Quran/Arabic group membership (YC-8). The ONE place that reads "which group was
 * this child in on a date" and the one place that changes a child's group.
 *
 * Current group = `SubjectGroupMembership` (unchanged). Before it =
 * `SubjectGroupPastMembership`. For a date: the past row covering it, else the current row.
 * No date (or today / a future date) = the current row.
 *
 * Identity plane (ADR-005) — no corpus path.
 */
import mongoose, { Types } from "mongoose";
import { SubjectGroup } from "../models/SubjectGroup";
import { SubjectGroupMembership } from "../models/SubjectGroupMembership";
import { SubjectGroupPastMembership } from "../models/SubjectGroupPastMembership";
import { Student } from "../../foundation/models/Student";
import { Class } from "../../foundation/models/Class";
import { Section } from "../../foundation/models/Section";
import { StudentAttendanceDay } from "../../attendance/models/StudentAttendanceDay";
import { isNurseryKg } from "../../attendance/attendanceUnit";
import { Audit } from "../../platform/models/Audit";
import { dayBefore } from "../../foundation/services/EnrolmentService";
import { isValidDateKey, parseDateKey, dateKeyOf } from "../../attendance/dates";
import { writeAudit, writeAuditStrict } from "../../platform/services/AuditService";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { appNow } from "../../../lib/devClock";

export type GroupTrack = "quran" | "arabic";

export class GroupMembershipError extends Error {}

/** A DB-free caller (a unit test with mocked models) has no past rows to read (D-#1470). */
const connected = (): boolean => mongoose.connection.readyState === 1;

interface PastRow {
  _id: Types.ObjectId;
  studentId: Types.ObjectId;
  groupId: Types.ObjectId | null;
  track: string;
  fromKey: string;
  toKey: string;
}

async function pastRows(filter: Record<string, unknown>): Promise<PastRow[]> {
  if (!connected()) return [];
  return (await SubjectGroupPastMembership.find(filter)
    .select("studentId groupId track fromKey toKey")
    .lean()) as unknown as PastRow[];
}

const covers = (r: PastRow, dateKey: string): boolean => r.fromKey <= dateKey && dateKey <= r.toKey;

export interface MembershipOnDate {
  groupId: string;
  /** True when it comes from a closed period (its group may since have been retired). */
  past: boolean;
}

export interface MembershipTimeline {
  /** The child's group of `track` on `dateKey` (no dateKey = now); undefined = none. */
  on(studentId: string, track: string, dateKey?: string): MembershipOnDate | undefined;
  /** Every group (all tracks, ≤1 each) on the date. */
  allOn(studentId: string, dateKey?: string): Array<MembershipOnDate & { track: string }>;
  /** Every group the child was ever in (current and past). */
  everGroupIds(studentId: string): string[];
}

/** The whole history of these children, loaded once (two queries) for multi-date readers. */
export async function membershipTimeline(studentIds: string[], track?: GroupTrack): Promise<MembershipTimeline> {
  const filter = { studentId: { $in: studentIds }, ...(track ? { track } : {}) };
  const [current, past] = studentIds.length
    ? await Promise.all([
        SubjectGroupMembership.find(filter).select("studentId groupId track").lean(),
        pastRows(filter),
      ])
    : [[], [] as PastRow[]];
  const key = (studentId: string, t: string) => `${studentId}|${t}`;
  const now = new Map<string, string>();
  const tracks = new Map<string, Set<string>>();
  const ever = new Map<string, Set<string>>();
  const periods = new Map<string, PastRow[]>();
  const seen = (studentId: string, t: string, groupId: string | null) => {
    (tracks.get(studentId) ?? tracks.set(studentId, new Set()).get(studentId)!).add(t);
    if (groupId) (ever.get(studentId) ?? ever.set(studentId, new Set()).get(studentId)!).add(groupId);
  };
  for (const m of current) {
    // A row with no track (data from before the track backfill) takes the filter's, else stays
    // on its own key so it cannot hide the child's other group.
    const t = m.track ?? track ?? `group:${String(m.groupId)}`;
    now.set(key(String(m.studentId), t), String(m.groupId));
    seen(String(m.studentId), t, String(m.groupId));
  }
  for (const r of past) {
    const k = key(String(r.studentId), r.track);
    (periods.get(k) ?? periods.set(k, []).get(k)!).push(r);
    seen(String(r.studentId), r.track, r.groupId ? String(r.groupId) : null);
  }
  const on = (studentId: string, t: string, dateKey?: string): MembershipOnDate | undefined => {
    const k = key(studentId, t);
    const hit = dateKey ? periods.get(k)?.find((r) => covers(r, dateKey)) : undefined;
    if (hit) return hit.groupId ? { groupId: String(hit.groupId), past: true } : undefined;
    const groupId = now.get(k);
    return groupId ? { groupId, past: false } : undefined;
  };
  return {
    on,
    allOn: (studentId, dateKey) =>
      [...(tracks.get(studentId) ?? [])].flatMap((t) => {
        const m = on(studentId, t, dateKey);
        return m ? [{ ...m, track: t }] : [];
      }),
    everGroupIds: (studentId) => [...(ever.get(studentId) ?? [])],
  };
}

/** studentId → their group of `track` on `dateKey` (no dateKey = now). */
export async function membershipOn(
  studentIds: string[],
  track: GroupTrack,
  dateKey?: string,
): Promise<Map<string, string>> {
  const timeline = await membershipTimeline(studentIds, track);
  const out = new Map<string, string>();
  for (const id of studentIds) {
    const m = timeline.on(id, track, dateKey);
    if (m) out.set(id, m.groupId);
  }
  return out;
}

export interface GroupRosters {
  /** The group's member ids on `dateKey` (no dateKey = now). */
  on(groupId: string, dateKey?: string): string[];
  /** Everyone who was a member on at least one day of [fromKey, toKey]. */
  within(groupId: string, fromKey: string, toKey: string): string[];
  /** Everyone who was ever a member. */
  ever(groupId: string): string[];
}

/** Dated rosters of several groups in a fixed number of queries (three). */
export async function groupRosters(groupIds: string[]): Promise<GroupRosters> {
  const [current, past] = groupIds.length
    ? await Promise.all([
        SubjectGroupMembership.find({ groupId: { $in: groupIds } }).select("groupId studentId track").lean(),
        pastRows({ groupId: { $in: groupIds } }),
      ])
    : [[], [] as PastRow[]];
  // The closed periods of today's members: their current row did not apply on those days.
  const earlier = current.length
    ? await pastRows({ studentId: { $in: current.map((m) => m.studentId) } })
    : [];
  /** studentId|track → the last closed day; the current row applies after it. */
  const closedTo = new Map<string, string>();
  for (const r of earlier) {
    const k = `${String(r.studentId)}|${r.track}`;
    if (r.toKey > (closedTo.get(k) ?? "")) closedTo.set(k, r.toKey);
  }
  const members = (groupId: string, currentApplies: (closed: string) => boolean, periodApplies: (r: PastRow) => boolean) => {
    const out = new Set<string>();
    for (const m of current) {
      if (String(m.groupId) !== groupId) continue;
      if (currentApplies(closedTo.get(`${String(m.studentId)}|${m.track}`) ?? "")) out.add(String(m.studentId));
    }
    for (const r of past) {
      if (String(r.groupId) === groupId && periodApplies(r)) out.add(String(r.studentId));
    }
    return [...out];
  };
  return {
    on: (groupId, dateKey) =>
      members(groupId, (c) => !dateKey || dateKey > c, (r) => !!dateKey && covers(r, dateKey)),
    within: (groupId, fromKey, toKey) =>
      members(groupId, (c) => toKey > c, (r) => r.fromKey <= toKey && r.toKey >= fromKey),
    ever: (groupId) => members(groupId, () => true, () => true),
  };
}

export async function groupMemberIdsOn(groupId: string, dateKey?: string): Promise<string[]> {
  return (await groupRosters([groupId])).on(groupId, dateKey);
}

/** Groups that had a closed membership period overlapping [fromKey, toKey] — a group that
 *  was retired after a move still owns those days. */
export async function groupIdsWithPastMembers(fromKey: string, toKey: string): Promise<string[]> {
  const rows = await pastRows({ groupId: { $ne: null }, toKey: { $gte: fromKey }, fromKey: { $lte: toKey } });
  return [...new Set(rows.map((r) => String(r.groupId)))];
}

// ---------------------------------------------------------------------------
// Changing groups
// ---------------------------------------------------------------------------

export interface GroupMove {
  studentId: string;
  track: GroupTrack;
  /** null = leave the track's group. */
  toGroupId: string | null;
}

/** The before-state of one changed child — what `undoGroupMoves` restores. */
export interface GroupMoveUndo {
  studentId: string;
  track: GroupTrack;
  fromGroupId: string | null;
  toGroupId: string | null;
  /** The closed period this move wrote; null when the period would have been empty. */
  pastRowId: string | null;
}

export interface GroupMoveResult {
  effectiveKey: string;
  moved: number;
  undo: GroupMoveUndo[];
}

function nextDay(key: string): string {
  const d = parseDateKey(key);
  d.setDate(d.getDate() + 1);
  return dateKeyOf(d);
}

export const todayKey = (): string => dhakaDayKey(appNow());

async function setCurrent(studentId: string, track: GroupTrack, groupId: string | null): Promise<void> {
  const who = { studentId: new Types.ObjectId(studentId), track };
  if (!groupId) {
    await SubjectGroupMembership.deleteOne(who);
    return;
  }
  // One atomic write; the unique (studentId, track) index stays the backstop.
  await SubjectGroupMembership.updateOne(who, { $set: { groupId: new Types.ObjectId(groupId) } }, { upsert: true });
}

const moveKey = (m: { studentId: string; track: string }): string => `${m.studentId}|${m.track}`;

/**
 * The registers already marked from `effectiveKey` on that these moves would change for a
 * child: a day marked on the group they leave would stop counting, and one marked on the
 * group they join would call them present though nobody recorded them there. "No group" is
 * the section's register; a Nursery/KG child is always on the section's, so no move matters.
 * Returns "CODE (dates)" labels - never a child.
 */
async function markedRegisters(changes: GroupMoveUndo[], effectiveKey: string): Promise<string[]> {
  const quran = changes.filter((c) => c.track === "quran");
  if (quran.length === 0) return [];
  const students = await Student.find({ _id: { $in: quran.map((c) => c.studentId) } }).select("classId sectionId").lean();
  const classes = await Class.find({ _id: { $in: students.map((s) => s.classId) } }).select("level").lean();
  const levels = new Map(classes.map((c) => [String(c._id), c.level]));
  const sectionOf = new Map(
    students.filter((s) => !isNurseryKg(levels.get(String(s.classId)) ?? 0)).map((s) => [String(s._id), String(s.sectionId)]),
  );
  const groupIds = new Set<string>();
  const sectionIds = new Set<string>();
  for (const c of quran) {
    const sectionId = sectionOf.get(c.studentId);
    if (!sectionId) continue;
    for (const id of [c.fromGroupId, c.toGroupId]) {
      if (id) groupIds.add(id);
      else sectionIds.add(sectionId);
    }
  }
  const days = await StudentAttendanceDay.find({
    dateKey: { $gte: effectiveKey },
    $or: [{ subjectGroupId: { $in: [...groupIds] } }, { sectionId: { $in: [...sectionIds] } }],
  })
    .select("subjectGroupId sectionId dateKey")
    .sort({ dateKey: 1 })
    .lean();
  if (days.length === 0) return [];
  const [groups, sections] = await Promise.all([
    SubjectGroup.find({ _id: { $in: [...groupIds] } }).select("code").lean(),
    Section.find({ _id: { $in: [...sectionIds] } }).select("code").lean(),
  ]);
  const label = new Map([
    ...groups.map((g) => [String(g._id), g.code] as const),
    ...sections.map((s) => [String(s._id), `শাখা ${s.code}`] as const),
  ]);
  const datesOf = new Map<string, string[]>();
  for (const d of days) {
    const id = String(d.subjectGroupId ?? d.sectionId);
    (datesOf.get(id) ?? datesOf.set(id, []).get(id)!).push(d.dateKey);
  }
  return [...datesOf].map(([id, dates]) => `${label.get(id) ?? id} (${dates.join(", ")})`);
}

/**
 * The before-state of asked children whose last group event is a move that STARTED (same
 * date, same target) and never finished - a crashed run. Key: `moveKey`.
 */
async function unfinishedMoves(moves: GroupMove[], effectiveKey: string): Promise<Map<string, GroupMoveUndo>> {
  const asked = new Map(moves.map((m) => [moveKey(m), m]));
  const events = await Audit.find({
    eventKind: { $in: ["GROUP_MOVE_STARTED", "GROUP_MEMBERS_MOVED", "GROUP_MOVES_UNDONE"] },
    "meta.changes.studentId": { $in: moves.map((m) => m.studentId) },
  })
    .sort({ eventAt: -1, _id: -1 })
    .select("eventKind meta")
    .lean();
  const seen = new Set<string>();
  const out = new Map<string, GroupMoveUndo>();
  for (const e of events) {
    for (const c of (e.meta?.changes ?? []) as GroupMoveUndo[]) {
      const k = moveKey(c);
      if (seen.has(k)) continue;
      seen.add(k); // only the child's latest event counts
      const open = e.eventKind === "GROUP_MOVE_STARTED" && e.meta?.effectiveKey === effectiveKey;
      if (open && asked.get(k)?.toGroupId === c.toGroupId) out.set(k, c);
    }
  }
  return out;
}

/**
 * Move children between groups from `effectiveKey` (the first day in the new group, not in
 * the future). The old period is closed on the day before. A child already in the target is
 * left alone, so running the same moves twice changes nothing. Every check runs before the
 * first write, and the whole before-state is saved in the audit log (GROUP_MOVE_STARTED)
 * before it too. A crashed run is finished by running it again; that result's `undo` also
 * holds the children the crashed run had already moved.
 *
 * Refused when attendance is already marked on or after `effectiveKey` (see
 * `markedRegisters`), unless `allowMarkedDays` - the app's own add/remove of today.
 */
export async function moveGroupMembers(
  moves: GroupMove[],
  effectiveKey: string,
  actor: string | null,
  reason = "MOVED",
  { allowMarkedDays = false }: { allowMarkedDays?: boolean } = {},
): Promise<GroupMoveResult> {
  if (!isValidDateKey(effectiveKey)) throw new GroupMembershipError("তারিখটি সঠিক নয় (YYYY-MM-DD)।");
  if (effectiveKey > todayKey()) {
    throw new GroupMembershipError(
      `${effectiveKey} এখনও আসেনি — নতুন গ্রুপ সঙ্গে সঙ্গে কার্যকর হয়, তাই ঐ দিন বা তার পরে সরান।`,
    );
  }
  const asked = new Set<string>();
  for (const m of moves) {
    if (m.track !== "quran" && m.track !== "arabic") throw new GroupMembershipError("Invalid track");
    if (!Types.ObjectId.isValid(m.studentId)) throw new GroupMembershipError("Invalid student id");
    if (m.toGroupId !== null && !Types.ObjectId.isValid(m.toGroupId)) throw new GroupMembershipError("Invalid group id");
    const k = moveKey(m);
    if (asked.has(k)) throw new GroupMembershipError("একই শিক্ষার্থীকে একই ট্র্যাকে দুবার দেওয়া হয়েছে।");
    asked.add(k);
  }

  const studentIds = [...new Set(moves.map((m) => m.studentId))];
  const [current, past, unfinished] = await Promise.all([
    SubjectGroupMembership.find({ studentId: { $in: studentIds } }).select("studentId groupId track").lean(),
    pastRows({ studentId: { $in: studentIds } }),
    unfinishedMoves(moves, effectiveKey),
  ]);
  const currentOf = new Map(current.map((m) => [`${String(m.studentId)}|${m.track}`, String(m.groupId)]));
  const written = new Set(past.map((r) => String(r._id)));
  const changed = moves.filter((m) => (currentOf.get(moveKey(m)) ?? null) !== m.toGroupId);
  const changing = new Set(changed.map(moveKey));
  /** Fully moved by the crashed run: nothing to write, but this run's undo must know them. */
  const alreadyMoved = [...unfinished.values()].filter(
    (u) => !changing.has(moveKey(u)) && (!u.pastRowId || written.has(u.pastRowId)),
  );
  if (changed.length === 0 && alreadyMoved.length === 0) return { effectiveKey, moved: 0, undo: [] };

  const targetIds = [...new Set(changed.map((m) => m.toGroupId).filter((id): id is string => !!id))];
  const targets = new Map(
    (await SubjectGroup.find({ _id: { $in: targetIds } }).select("track active code").lean()).map((g) => [String(g._id), g]),
  );
  for (const m of changed) {
    if (!m.toGroupId) continue;
    const g = targets.get(m.toGroupId);
    if (!g) throw new GroupMembershipError("গ্রুপ পাওয়া যায়নি।");
    if (g.track !== m.track) throw new GroupMembershipError(`${g.code} is not a ${m.track} group`);
    if (g.active === false) throw new GroupMembershipError(`${g.code} গ্রুপটি বন্ধ — আগে চালু করুন।`);
  }
  const joiners = [...new Set(changed.filter((m) => m.toGroupId).map((m) => m.studentId))];
  if (joiners.length && (await Student.countDocuments({ _id: { $in: joiners } })) !== joiners.length) {
    throw new GroupMembershipError("শিক্ষার্থী পাওয়া যায়নি।");
  }

  const plan = changed.map((m) => {
    const closed = past
      .filter((r) => String(r.studentId) === m.studentId && r.track === m.track)
      .reduce((max, r) => (r.toKey > max ? r.toKey : max), "");
    const fromKey = closed ? nextDay(closed) : "";
    if (effectiveKey < fromKey) {
      throw new GroupMembershipError(
        `এই শিক্ষার্থীর গ্রুপ ${fromKey} তারিখে আগেই বদলানো হয়েছে — তার আগের তারিখ দেওয়া যাবে না।`,
      );
    }
    const fromGroupId = currentOf.get(moveKey(m)) ?? null;
    const crashed = unfinished.get(moveKey(m));
    // The crashed run closed this child's period but did not reach the current row.
    const closedAlready = !!crashed?.pastRowId && written.has(crashed.pastRowId) && crashed.fromGroupId === fromGroupId;
    const close = !closedAlready && fromKey < effectiveKey;
    const pastRowId = closedAlready ? crashed.pastRowId : close ? String(new Types.ObjectId()) : null;
    const change: GroupMoveUndo = { studentId: m.studentId, track: m.track, fromGroupId, toGroupId: m.toGroupId, pastRowId };
    return { change, fromKey, close };
  });

  if (!allowMarkedDays) {
    const marked = await markedRegisters(plan.map((p) => p.change), effectiveKey);
    if (marked.length) {
      throw new GroupMembershipError(
        `${effectiveKey} বা তার পরে উপস্থিতি নেওয়া হয়ে গেছে: ${marked.join("; ")}। ` +
          "সরালে ঐ দিনগুলোর হিসাব বদলে যাবে, তাই কাউকে সরানো হয়নি — শেষ নেওয়া দিনের পরের তারিখ দিন।",
      );
    }
  }

  const undo = [...alreadyMoved, ...plan.map((p) => p.change)];
  const audit = {
    actorId: actor ?? undefined,
    targetKind: "SubjectGroupMembership",
    meta: { effectiveKey, reason, moved: plan.length, changes: undo },
  };
  // Must be saved first: after a crash it is the only full record of who sat where.
  if (plan.length) await writeAuditStrict({ eventKind: "GROUP_MOVE_STARTED", ...audit });

  for (const { change, fromKey, close } of plan) {
    if (close) {
      await SubjectGroupPastMembership.create({
        _id: new Types.ObjectId(change.pastRowId!),
        studentId: new Types.ObjectId(change.studentId),
        groupId: change.fromGroupId ? new Types.ObjectId(change.fromGroupId) : null,
        track: change.track,
        fromKey,
        toKey: dayBefore(effectiveKey),
        reason,
      });
    }
    await setCurrent(change.studentId, change.track, change.toGroupId);
  }

  await writeAudit({ eventKind: "GROUP_MEMBERS_MOVED", ...audit });
  return { effectiveKey, moved: plan.length, undo };
}

/**
 * Put the children of one `moveGroupMembers` result back. Refused when a child's group has
 * changed again since (undo the later move first). Running it twice changes nothing.
 */
export async function undoGroupMoves(before: GroupMoveUndo[], actor: string | null): Promise<{ restored: number }> {
  const studentIds = [...new Set(before.map((b) => b.studentId))];
  if (studentIds.length === 0) return { restored: 0 };
  const [current, past] = await Promise.all([
    SubjectGroupMembership.find({ studentId: { $in: studentIds } }).select("studentId groupId track").lean(),
    pastRows({ studentId: { $in: studentIds } }),
  ]);
  const currentOf = new Map(current.map((m) => [`${String(m.studentId)}|${m.track}`, String(m.groupId)]));

  const todo = before.filter((b) => {
    const now = currentOf.get(`${b.studentId}|${b.track}`) ?? null;
    const mine = past.filter((r) => String(r.studentId) === b.studentId && r.track === b.track);
    const row = mine.find((r) => String(r._id) === b.pastRowId);
    if ((now !== b.toGroupId && now !== b.fromGroupId) || (row && mine.some((r) => r.toKey > row.toKey))) {
      throw new GroupMembershipError("এই শিক্ষার্থীর গ্রুপ পরে আবার বদলেছে — আগে পরের বদলটি ফেরত নিন।");
    }
    return now !== b.fromGroupId || !!row;
  });

  for (const b of todo) {
    await setCurrent(b.studentId, b.track, b.fromGroupId);
    if (b.pastRowId) await SubjectGroupPastMembership.deleteOne({ _id: b.pastRowId });
  }
  if (todo.length) {
    await writeAudit({
      eventKind: "GROUP_MOVES_UNDONE",
      actorId: actor ?? undefined,
      targetKind: "SubjectGroupMembership",
      meta: { restored: todo.length, changes: todo },
    });
  }
  return { restored: todo.length };
}
