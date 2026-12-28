/**
 * WorkBoardService (WB-1/WB-2, D-#701) — the UNIFIED board: manual tasks beside
 * auto cards projected from records other modules already keep.
 *
 * Every adapter is BATCHED over a set of users (the load grid asks for all staff
 * for a week in one call) and BEST-EFFORT (one failing source never empties the
 * board — the AdminToday `safe()` posture). An auto card is never stored: its
 * status is read from the source each time, so "done" on the board means the
 * source record changed (class note published, marks submitted, job delivered).
 *
 *   PERIOD / COVER      routine slots (own, cover-overlaid) + substitutions + approved
 *                       HR cover slots; DONE when a ClassNote exists for (slot, date)
 *   HOMEWORK_CHECK      one card per homework item with SUBMITTED records (owner ruling:
 *                       per item, never per student) — per (item, record section) once a
 *                       split rehomed its copies (D-#772); gone when all are checked
 *   CLASS_TEST_MARKS    a PRINTED test past its exam date whose results are not all
 *                       submitted (classTestSettled — the CT-8 rule)
 *   VIDEO_REVIEW        a PENDING VideoReviewAssignment
 *   PLAN_REVIEW         an `assigned` ReviewAssignment
 *   PRINT_JOB           a REQUESTED PrintRequest — on every OFFICE actor's board
 *   LEAVE_APPROVAL      an `applied` StaffLeaveApplication — on every leave:manage
 *                       Principal/Office actor's board
 *   CT_SCRIPT_UPLOAD    a class test whose scripts the Office received but has not
 *                       finished scanning — on every class_test_script:scan desk board,
 *                       RANKED newest-received first (owner 2026-11-02, LIFO)
 *
 * The "now" adapters (everything but PERIOD/COVER and manual tasks) only produce
 * cards when the window contains TODAY: pending work is owed now, not on a date.
 */
import { Types } from "mongoose";
import {
  DAYS_OF_WEEK,
  DAY_SLOT_BOUNDARIES_MIN,
  ROUTINE_SUBJECT_LABELS_BN,
  WORK_CARD_KIND_LABELS_BN,
  WORK_EFFORT_MIN,
  type DaySlot,
  type PeriodTrack,
  type TaskPriority,
  type TaskStatus,
  type WorkCardKind,
} from "@scd/shared";
import { dateKeyOf, dateKeysBetween, parseDateKey } from "../../attendance/dates";
import { loadPausePredicate } from "../../academic-pause/services/AcademicPauseService";
import { buildDayTypeResolver, dayTypeAdmitsTrack } from "../../routine/calendar";
import { hhmmToMinutes } from "../../routine/schedule";
import { enrichRoutineSlotsByDate } from "../../routine/slotView";
import { isLiveOn } from "../../routine/liveWindow";
import { RoutineSlot, type IRoutineSlot } from "../../routine/models/RoutineSlot";
import { RoutineSubstitution } from "../../routine/models/RoutineSubstitution";
import { ClassNote } from "../../routine/models/ClassNote";
import { StaffCoverSlot } from "../../hr/models/StaffCoverSlot";
import { StaffLeaveApplication } from "../../hr/models/StaffLeaveApplication";
import { HomeworkItem } from "../../trackers/models/HomeworkItem";
import { HomeworkStudentRecord } from "../../trackers/models/HomeworkStudentRecord";
import { ClassTest } from "../../trackers/models/ClassTest";
import { ClassTestResult } from "../../trackers/models/ClassTestResult";
import { classTestSettled } from "../../reports/services/MonthlyPendingWorkService";
import { scriptUploadQueue, type RankedScriptRow } from "../../trackers/services/ClassTestScriptService";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { VideoReviewAssignment } from "../../classroom-observation/models/VideoReviewAssignment";
import { ClassroomObservation } from "../../classroom-observation/models/ClassroomObservation";
import { ReviewAssignment } from "../../content/models/ReviewAssignment";
import { PrintRequest } from "../../printing/models/PrintRequest";
import { User } from "../../foundation/models/User";
import { Class } from "../../foundation/models/Class";
import { Section } from "../../foundation/models/Section";
import { StaffProfile } from "../../foundation/models/StaffProfile";
import { normalizePhone } from "../../foundation/services/credentials";
import { actingAsFilter } from "../../foundation/services/RoleScope";
import type { ITask } from "../models/Task";
import { tasksOnBoards } from "./TaskService";
import { ownerOf, resolveRecordOwners, routineSectionsOf } from "../../trackers/recordOwner";
import {
  CARD_ACTION,
  PULLABLE_KINDS,
  isBackup,
  officeRecipients,
  officeUncoveredToday,
  pullsFor,
  type CoverUser,
  type PullableKind,
} from "./OfficeCoverService";

export interface WorkCardLink {
  screen: string;
  params: Record<string, string>;
}

export interface WorkCard {
  /** Stable per (kind, source, user, date) — the app's list key. */
  key: string;
  kind: WorkCardKind;
  userId: string;
  titleBn: string;
  detailBn: string | null;
  dateKey: string;
  slot: DaySlot;
  /** Minutes of the day the card starts at, when the source has a clock time. */
  startMin: number | null;
  effortMin: number;
  status: TaskStatus;
  overdue: boolean;
  priority: TaskPriority | null;
  blockedReason: string | null;
  assignedById: string | null;
  assignedByName: string | null;
  forLabel: string | null;
  taskId: string | null;
  sourceId: string | null;
  link: WorkCardLink | null;
  /** WB-5 (D-#702): an office-queue card a backup may take, or one already taken. */
  canPull?: boolean;
  pulledById?: string | null;
  pulledByName?: string | null;
  /** A ranked queue's position (1 = do first) — orders those cards among themselves. */
  rank?: number;
}

/** What one staff user looks like to the board (role + templates + grants, for gates). */
export interface BoardUser {
  _id: Types.ObjectId;
  name: string;
  role: string;
  phone?: string;
  /** The fallback staff-match key (D-#788) — set by allStaffUsers. */
  email?: string;
  additionalTemplates?: string[];
  grantedPermissions?: string[];
  revokedPermissions?: string[];
}

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
export const bn = (n: number | string): string => String(n).replace(/\d/g, (d) => BN_DIGITS[Number(d)]);
const subjectBn = (s: string): string => (ROUTINE_SUBJECT_LABELS_BN as Record<string, string>)[s] ?? s;

export function slotForMinute(min: number | null | undefined): DaySlot {
  if (min == null) return "ANY";
  if (min >= DAY_SLOT_BOUNDARIES_MIN.afternoonFrom) return "AFTERNOON";
  if (min >= DAY_SLOT_BOUNDARIES_MIN.middayFrom) return "MIDDAY";
  return "MORNING";
}

const actsAsAny = (u: BoardUser, roles: string[]): boolean =>
  roles.includes(u.role) || (u.additionalTemplates ?? []).some((t) => roles.includes(t));

async function safe<T>(label: string, build: () => Promise<T[]>): Promise<T[]> {
  try {
    return await build();
  } catch (err) {
    console.error(`[workboard] ${label} adapter failed (board shown without it):`, err);
    return [];
  }
}

/** Class/section labels, batched once per board build. */
async function labelMaps(): Promise<{ cls: Map<string, string>; sec: Map<string, string> }> {
  const [classes, sections] = await Promise.all([
    Class.find({}).select("nameBn level").lean() as Promise<Array<{ _id: Types.ObjectId; nameBn?: string; level?: number }>>,
    Section.find({}).select("nameBn code").lean() as Promise<Array<{ _id: Types.ObjectId; nameBn?: string; code?: string }>>,
  ]);
  return {
    cls: new Map(classes.map((c) => [c._id.toString(), c.nameBn ?? `L${c.level ?? "?"}`])),
    sec: new Map(sections.map((s) => [s._id.toString(), s.nameBn ?? s.code ?? "?"])),
  };
}

// ---------------------------------------------------------------------------
// Manual tasks
// ---------------------------------------------------------------------------

function manualCard(t: ITask, todayKey: string, names: Map<string, string>): WorkCard {
  const overdue = t.status !== "DONE" && t.dueKey < todayKey;
  return {
    key: `TASK:${t._id.toString()}`,
    kind: "TASK",
    userId: t.assigneeUserId.toString(),
    titleBn: t.titleBn,
    detailBn: t.notes ?? null,
    dateKey: t.dueKey,
    slot: t.slot,
    startMin: null,
    effortMin: t.effortMin,
    status: t.status,
    overdue,
    priority: t.priority,
    blockedReason: t.blockedReason ?? null,
    assignedById: t.assignedBy.toString(),
    assignedByName: names.get(t.assignedBy.toString()) ?? null,
    forLabel: t.forLabel ?? null,
    taskId: t._id.toString(),
    sourceId: null,
    link: { screen: "TaskDetail", params: { taskId: t._id.toString() } },
  };
}

// ---------------------------------------------------------------------------
// Auto adapters
// ---------------------------------------------------------------------------

async function periodCards(userIds: string[], fromKey: string, toKey: string, keys: string[]): Promise<WorkCard[]> {
  const idSet = new Set(userIds);
  const fromDate = parseDateKey(fromKey);
  const toDate = parseDateKey(toKey);
  const resolveDayType = await buildDayTypeResolver(fromDate, toDate);
  const days = keys.map((k) => ({ key: k, date: parseDateKey(k) })).map((d) => ({ ...d, dayType: resolveDayType(d.date) }));
  const schoolDays = days.filter((d) => d.dayType !== "OFF" && d.dayType !== "HOLIDAY");
  if (schoolDays.length === 0) return [];
  const weekdays = [...new Set(schoolDays.map((d) => DAYS_OF_WEEK[d.date.getDay()]))];

  // Own slots (any live window overlapping the range), overlaid by substitutions.
  const own = (await RoutineSlot.find({
    teacherId: { $in: userIds.map((u) => new Types.ObjectId(u)) },
    dayOfWeek: { $in: weekdays },
    active: true,
    isBreak: false,
  }).lean()) as unknown as IRoutineSlot[];
  const rangeStart = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate(), 0, 0, 0, 0);
  const rangeEnd = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate(), 23, 59, 59, 999);
  const [subsOnOwn, subsForMe, hrCovers] = await Promise.all([
    own.length
      ? RoutineSubstitution.find({ slotId: { $in: own.map((s) => s._id) }, active: true, date: { $gte: rangeStart, $lte: rangeEnd } }).lean()
      : Promise.resolve([]),
    RoutineSubstitution.find({
      coverTeacherId: { $in: userIds.map((u) => new Types.ObjectId(u)) },
      active: true,
      date: { $gte: rangeStart, $lte: rangeEnd },
    }).lean(),
    StaffCoverSlot.find({
      finalCoverTeacherUserId: { $in: userIds.map((u) => new Types.ObjectId(u)) },
      dateKey: { $gte: fromKey, $lte: toKey },
      status: "approved",
    })
      .select("routineSlotId dateKey finalCoverTeacherUserId absentTeacherUserId")
      .lean(),
  ]);
  const coveredAway = new Map<string, string>(); // `${slotId}:${dateKey}` → cover teacher (someone else takes it)
  for (const su of subsOnOwn) coveredAway.set(`${su.slotId.toString()}:${dateKeyOf(new Date(su.date))}`, su.coverTeacherId.toString());

  // Slots I cover for others (either mechanism), loaded once.
  const coverSlotIds = [
    ...new Set([...subsForMe.map((s) => s.slotId.toString()), ...hrCovers.map((c) => c.routineSlotId.toString())]),
  ].filter((id) => !own.some((s) => s._id.toString() === id));
  const coverSlots = coverSlotIds.length
    ? ((await RoutineSlot.find({ _id: { $in: coverSlotIds }, active: true }).lean()) as unknown as IRoutineSlot[])
    : [];
  const slotById = new Map<string, IRoutineSlot>([...own, ...coverSlots].map((s) => [s._id.toString(), s]));
  // Times differ by date, so each school day gets its own view.
  const enriched = await enrichRoutineSlotsByDate(
    [...own, ...coverSlots].map((s) => ({ ...s, coverTeacherId: null })),
    schoolDays.map((d) => d.date),
  );
  const viewsByDay = new Map(schoolDays.map((d, i) => [d.key, new Map(enriched[i].map((s) => [s._id.toString(), s]))]));

  // Class notes over the range settle "done".
  const noteRows = slotById.size
    ? await ClassNote.find({ slotId: { $in: [...slotById.keys()] }, date: { $gte: rangeStart, $lte: rangeEnd } })
        .select("slotId date")
        .lean()
    : [];
  const noted = new Set(noteRows.map((n) => `${n.slotId.toString()}:${dateKeyOf(new Date(n.date))}`));

  const todayKey = dateKeyOf(new Date());
  // D-#1655: no class-note cards (so no overdue ones) on a CLASS_NOTE_CHASE-paused day.
  const isPaused = await loadPausePredicate(fromKey, toKey);
  const out: WorkCard[] = [];
  const push = (slot: IRoutineSlot, userId: string, dateKey: string, kind: "PERIOD" | "COVER", absentName: string | null) => {
    const view = viewsByDay.get(dateKey)?.get(slot._id.toString());
    const startMin = view?.startTime ? hhmmToMinutes(view.startTime) : null;
    const endMin = view?.endTime ? hhmmToMinutes(view.endTime) : null;
    const effort = startMin != null && endMin != null && endMin > startMin ? endMin - startMin : WORK_EFFORT_MIN.periodFallback;
    const done = noted.has(`${slot._id.toString()}:${dateKey}`);
    const overdue = !done && dateKey < todayKey;
    const group = view?.groupName ?? "";
    out.push({
      key: `${kind}:${slot._id.toString()}:${dateKey}:${userId}`,
      kind,
      userId,
      titleBn: `${bn(slot.periodNumber)}ম পিরিয়ড · ${group} · ${subjectBn(slot.subject)}`,
      detailBn: kind === "COVER" ? `${absentName ?? "সহকর্মী"}-এর বদলে · ক্লাস নোট দিলে শেষ হবে` : done ? "ক্লাস নোট প্রকাশিত" : "ক্লাস নোট দিলে শেষ হবে",
      dateKey,
      slot: slotForMinute(startMin),
      startMin,
      effortMin: effort,
      status: done ? "DONE" : "TODO",
      overdue,
      priority: null,
      blockedReason: null,
      assignedById: null,
      assignedByName: null,
      forLabel: null,
      taskId: null,
      sourceId: slot._id.toString(),
      link: { screen: "MyRoutine", params: {} },
    });
  };

  for (const day of schoolDays) {
    if (isPaused("CLASS_NOTE_CHASE", day.key)) continue;
    const dow = DAYS_OF_WEEK[day.date.getDay()];
    for (const s of own) {
      if (s.dayOfWeek !== dow || !isLiveOn(s, day.date)) continue;
      if (!dayTypeAdmitsTrack(day.dayType, s.track as PeriodTrack)) continue;
      const teacherId = s.teacherId?.toString();
      if (!teacherId || !idSet.has(teacherId)) continue;
      if (coveredAway.has(`${s._id.toString()}:${day.key}`)) continue; // someone else's card that day
      push(s, teacherId, day.key, "PERIOD", null);
    }
  }
  const absentNames = new Map<string, string>();
  const absentIds = [
    ...new Set([
      ...subsForMe.map((s) => s.absentTeacherId?.toString()).filter(Boolean),
      ...hrCovers.map((c) => c.absentTeacherUserId?.toString()).filter(Boolean),
    ]),
  ] as string[];
  if (absentIds.length) {
    const users = await User.find({ _id: { $in: absentIds } }).select("name").lean();
    for (const u of users) absentNames.set(u._id.toString(), u.name);
  }
  const seen = new Set<string>();
  const pushCover = (slotId: string, userId: string, dateKey: string, absentId: string | null) => {
    const k = `${slotId}:${dateKey}:${userId}`;
    if (seen.has(k)) return;
    const slot = slotById.get(slotId);
    const day = schoolDays.find((d) => d.key === dateKey);
    if (!slot || !day) return;
    if (isPaused("CLASS_NOTE_CHASE", dateKey)) return;
    if (!dayTypeAdmitsTrack(day.dayType, slot.track as PeriodTrack)) return;
    seen.add(k);
    const absent = absentId ?? slot.teacherId?.toString() ?? null;
    push(slot, userId, dateKey, "COVER", absent ? absentNames.get(absent) ?? viewsByDay.get(dateKey)?.get(slotId)?.teacherName ?? null : null);
  };
  for (const su of subsForMe) pushCover(su.slotId.toString(), su.coverTeacherId.toString(), dateKeyOf(new Date(su.date)), su.absentTeacherId?.toString() ?? null);
  for (const c of hrCovers) if (c.finalCoverTeacherUserId) pushCover(c.routineSlotId.toString(), c.finalCoverTeacherUserId.toString(), c.dateKey, c.absentTeacherUserId?.toString() ?? null);
  return out;
}

/** A routine slot as the check-owner rule needs it. */
export interface CheckOwnerSlot {
  groupId: string;
  subject: string;
  teacherId: string;
  dayOfWeek: string;
  effectiveFrom: Date;
  effectiveTo?: Date | null;
}

/**
 * Pure: who checks this homework item (owner ask 2026-10-05). The declarer — except when
 * the declarer is Principal/Office staff, who declare on a teacher's behalf (the Principal
 * entered HW-C5-BAN-0036 on 1 Oct while Shah Mahfuj Ahmed was on leave, and its check card
 * then sat on the Principal's board). Then it is the section's subject teacher from the
 * routine: the slot live on the day it was given (that weekday first), else today's, else
 * — no routine teacher at all — the declarer after all, so the card is never lost.
 */
export function checkOwnerOf(
  item: { declaredBy: string; sectionId: string; subject: string; dateGiven: Date },
  adminIds: Set<string>,
  slots: CheckOwnerSlot[],
  now: Date,
): string {
  if (!adminIds.has(item.declaredBy)) return item.declaredBy;
  const mine = slots.filter((s) => s.groupId === item.sectionId && s.subject === item.subject);
  const weekday = DAYS_OF_WEEK[item.dateGiven.getDay()];
  const onDay =
    mine.find((s) => s.dayOfWeek === weekday && isLiveOn(s, item.dateGiven)) ??
    mine.find((s) => isLiveOn(s, item.dateGiven)) ??
    mine.find((s) => isLiveOn(s, now));
  return onDay?.teacherId ?? item.declaredBy;
}

type CheckItem = {
  _id: Types.ObjectId;
  hwId: string;
  subject: string;
  classId: Types.ObjectId;
  sectionId: Types.ObjectId;
  dateGiven: Date;
  declaredBy: Types.ObjectId;
};

/** One "homework to check" pile: an item's SUBMITTED copies on ONE record section. */
type CheckPile = CheckItem & {
  /** The section the copies are on (the student's — after a split, a half). */
  recordSectionId: string;
  /** SUBMITTED copies in this pile. */
  n: number;
  ownerId: string;
};

type SubmittedCount = { _id: { item: Types.ObjectId; sec: Types.ObjectId }; n: number };

/** Homework still to check (given in `dateGiven`) that belongs to one of `userIds`, as
 *  piles of (item, RECORD section) — D-#772. A pile on its item's own section goes to
 *  `checkOwnerOf` (the declarer, or the routine teacher for a Principal/Office
 *  declaration); a pile rehomed to another section by a split goes to THAT section's
 *  routine subject teacher (`recordOwner`), so a pre-split সম্মিলিত item's বালিকা copies
 *  reach the বালিকা teacher's board, not the combined-section declarer's. Oldest
 *  given-date first. */
async function homeworkChecksBy(
  userIds: string[],
  dateGiven: Record<string, Date>,
  now = new Date(),
): Promise<CheckPile[]> {
  const adminIds = new Set(
    ((await User.find(actingAsFilter(["PRINCIPAL", "OFFICE"])).select("_id").lean()) as Array<{ _id: Types.ObjectId }>).map(
      (u) => u._id.toString(),
    ),
  );
  const declarers = [...new Set([...userIds, ...adminIds])].map((u) => new Types.ObjectId(u));
  const ITEM_FIELDS = "hwId subject classId sectionId dateGiven declaredBy";
  const own = (await HomeworkItem.find({ declaredBy: { $in: declarers }, dateGiven })
    .select(ITEM_FIELDS)
    .lean()) as unknown as CheckItem[];
  const ownIds = new Set(own.map((i) => i._id.toString()));

  // Rehomed copies of OTHER declarers' items can only be ours on a section whose routine
  // names one of us — read just those sections' SUBMITTED copies.
  const mySections = [...new Set([...(await routineSectionsOf(userIds)).values()].flatMap((s) => [...s]))];
  const foreignCounts = mySections.length
    ? ((await HomeworkStudentRecord.aggregate([
        { $match: { sectionId: { $in: mySections.map((id) => new Types.ObjectId(id)) }, state: "SUBMITTED" } },
        { $group: { _id: { item: "$hwItemId", sec: "$sectionId" }, n: { $sum: 1 } } },
      ])) as SubmittedCount[]).filter((c) => !ownIds.has(c._id.item.toString()))
    : [];
  const foreign = foreignCounts.length
    ? ((await HomeworkItem.find({
        _id: { $in: [...new Set(foreignCounts.map((c) => c._id.item.toString()))].map((id) => new Types.ObjectId(id)) },
        dateGiven,
      })
        .select(ITEM_FIELDS)
        .lean()) as unknown as CheckItem[])
    : [];
  const items = [...own, ...foreign];
  if (items.length === 0) return [];

  const ownCounts = own.length
    ? ((await HomeworkStudentRecord.aggregate([
        { $match: { hwItemId: { $in: own.map((i) => i._id) }, state: "SUBMITTED" } },
        { $group: { _id: { item: "$hwItemId", sec: "$sectionId" }, n: { $sum: 1 } } },
      ])) as SubmittedCount[])
    : [];

  const byAdmin = own.filter((i) => adminIds.has(i.declaredBy.toString()));
  const slots: CheckOwnerSlot[] = byAdmin.length
    ? (
        (await RoutineSlot.find({
          groupType: "section",
          groupId: { $in: [...new Set(byAdmin.map((i) => i.sectionId.toString()))].map((id) => new Types.ObjectId(id)) },
          subject: { $in: [...new Set(byAdmin.map((i) => i.subject))] },
          teacherId: { $ne: null },
          active: true,
        })
          .select("groupId subject teacherId dayOfWeek effectiveFrom effectiveTo")
          .lean()) as unknown as Array<{ groupId: Types.ObjectId; subject: string; teacherId: Types.ObjectId; dayOfWeek: string; effectiveFrom: Date; effectiveTo?: Date | null }>
      ).map((s) => ({ ...s, groupId: s.groupId.toString(), teacherId: s.teacherId.toString() }))
    : [];
  const itemById = new Map(items.map((i) => [i._id.toString(), i]));
  const itemOwner = new Map(
    items.map((i) => [
      i._id.toString(),
      checkOwnerOf(
        { declaredBy: i.declaredBy.toString(), sectionId: i.sectionId.toString(), subject: i.subject, dateGiven: new Date(i.dateGiven) },
        adminIds,
        slots,
        now,
      ),
    ]),
  );

  const piles = [...ownCounts, ...foreignCounts].flatMap((c) => {
    const it = itemById.get(c._id.item.toString());
    if (!it || c.n === 0) return [];
    return [{ it, recordSectionId: (c._id.sec ?? it.sectionId).toString(), n: c.n }];
  });
  const owners = await resolveRecordOwners(
    piles.map((p) => ({
      itemId: p.it._id.toString(),
      itemSectionId: p.it.sectionId.toString(),
      recordSectionId: p.recordSectionId,
      subject: p.it.subject,
      itemDate: new Date(p.it.dateGiven),
      itemOwnerId: itemOwner.get(p.it._id.toString()) ?? p.it.declaredBy.toString(),
    })),
    now,
  );
  const want = new Set(userIds);
  return piles
    .map((p) => ({
      ...p.it,
      recordSectionId: p.recordSectionId,
      n: p.n,
      ownerId: ownerOf(owners, p.it._id.toString(), p.recordSectionId, p.it.sectionId) ?? p.it.declaredBy.toString(),
    }))
    .filter((p) => want.has(p.ownerId))
    .sort(
      (a, b) =>
        new Date(a.dateGiven).getTime() - new Date(b.dateGiven).getTime() ||
        a.hwId.localeCompare(b.hwId) ||
        a.recordSectionId.localeCompare(b.recordSectionId),
    );
}

/**
 * HOMEWORK_CHECK cards: an item with copies still SUBMITTED (handed in, not yet
 * checked) stays on its owner's board until every copy is checked — there is NO
 * age cutoff (owner ask 2026-10-04; the old 45-day window silently dropped
 * unfinished checks). One card per (item, RECORD section) — D-#772: a pre-split item's
 * halves are two teachers' piles, each labelled with the section its copies are on.
 * The live board asks for the CURRENT month only; earlier months are summarised by
 * `homeworkCheckMonths` and loaded one month at a time by
 * `homeworkCheckCardsForMonth`, so an old backlog never slows the board.
 */
async function homeworkCards(
  userIds: string[],
  todayKey: string,
  labels: { cls: Map<string, string>; sec: Map<string, string> },
  range: { from: Date; to?: Date },
): Promise<WorkCard[]> {
  const piles = await homeworkChecksBy(
    userIds,
    range.to ? { $gte: range.from, $lt: range.to } : { $gte: range.from },
  );
  const out: WorkCard[] = [];
  for (const it of piles) {
    const n = it.n;
    const userId = it.ownerId;
    const sameSection = it.recordSectionId === it.sectionId.toString();
    out.push({
      // The item's own section keeps the pre-D-#772 key; a rehomed pile adds its section.
      key: `HOMEWORK_CHECK:${it._id.toString()}:${userId}${sameSection ? "" : `:${it.recordSectionId}`}`,
      kind: "HOMEWORK_CHECK",
      userId,
      titleBn: `বাড়ির কাজ দেখা · ${labels.cls.get(it.classId.toString()) ?? "?"} / ${labels.sec.get(it.recordSectionId) ?? "?"} · ${subjectBn(it.subject)}`,
      detailBn: `${bn(n)}টি জমা হয়েছে, দেখা বাকি · ${it.hwId}`,
      dateKey: todayKey,
      slot: "ANY",
      startMin: null,
      effortMin: n * WORK_EFFORT_MIN.homeworkPerCopy,
      status: "TODO",
      overdue: false,
      priority: null,
      blockedReason: null,
      assignedById: null,
      assignedByName: null,
      forLabel: null,
      taskId: null,
      sourceId: it._id.toString(),
      link: { screen: "HomeworkWorkspace", params: {} },
    });
  }
  return out;
}

/** "YYYY-MM" — a calendar month, in the server's (Dhaka) local time like every dateKey. */
export function isMonthKey(s: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
}

/** "2026-09" → "2026-10"; December rolls the year. */
export function nextMonthKey(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

export interface HomeworkCheckMonth {
  monthKey: string;
  /** Homework items in that month with at least one copy still unchecked. */
  items: number;
  /** Unchecked copies across those items. */
  copies: number;
}

/** Pure: per-month totals of unchecked copies, newest month first; months with none are dropped. */
export function summarizeCheckMonths(
  items: Array<{ id: string; dateKey: string }>,
  submittedByItem: Map<string, number>,
): HomeworkCheckMonth[] {
  const by = new Map<string, HomeworkCheckMonth>();
  for (const it of items) {
    const n = submittedByItem.get(it.id) ?? 0;
    if (n === 0) continue;
    const monthKey = it.dateKey.slice(0, 7);
    const cur = by.get(monthKey) ?? { monthKey, items: 0, copies: 0 };
    cur.items += 1;
    cur.copies += n;
    by.set(monthKey, cur);
  }
  return [...by.values()].sort((a, b) => b.monthKey.localeCompare(a.monthKey));
}

/** The months BEFORE the current one that still hold unchecked homework for these users —
 *  the collapsed headers under the board. Counts only; the cards load per month. */
export async function homeworkCheckMonths(userIds: string[], now = new Date()): Promise<HomeworkCheckMonth[]> {
  const monthStart = parseDateKey(`${dateKeyOf(now).slice(0, 7)}-01`);
  const piles = await homeworkChecksBy(userIds, { $lt: monthStart }, now);
  if (piles.length === 0) return [];
  // One entry per (item, record section) pile — the same unit the month's cards use.
  const pileId = (p: (typeof piles)[number]): string => `${p._id.toString()}|${p.recordSectionId}`;
  return summarizeCheckMonths(
    piles.map((p) => ({ id: pileId(p), dateKey: dateKeyOf(new Date(p.dateGiven)) })),
    new Map(piles.map((p) => [pileId(p), p.n])),
  );
}

/** One earlier month's homework-check cards, oldest homework first (loaded when its header opens). */
export async function homeworkCheckCardsForMonth(userIds: string[], monthKey: string, now = new Date()): Promise<WorkCard[]> {
  if (!isMonthKey(monthKey)) throw new Error("মাস সঠিক নয়");
  const from = parseDateKey(`${monthKey}-01`);
  const to = parseDateKey(`${nextMonthKey(monthKey)}-01`);
  return homeworkCards(userIds, dateKeyOf(now), await labelMaps(), { from, to });
}

async function classTestCards(userIds: string[], todayKey: string, labels: { cls: Map<string, string>; sec: Map<string, string> }): Promise<WorkCard[]> {
  const ids = userIds.map((u) => new Types.ObjectId(u));
  const today = parseDateKey(todayKey);
  const endOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999);
  const since = new Date(Date.now() - 60 * 24 * 3600 * 1000);
  const tests = (await ClassTest.find({
    $or: [{ teacherId: { $in: ids } }, { requestedBy: { $in: ids }, teacherId: null }],
    status: "PRINTED",
    examDate: { $gte: since, $lte: endOfToday },
  })
    .select("ctId subject classId sectionId examDate deadlineDays teacherId requestedBy")
    .lean()) as unknown as Array<{ _id: Types.ObjectId; ctId: string; subject: string; classId?: Types.ObjectId | null; sectionId?: Types.ObjectId | null; examDate: Date; deadlineDays: number; teacherId?: Types.ObjectId | null; requestedBy: Types.ObjectId }>;
  if (tests.length === 0) return [];
  const results = (await ClassTestResult.find({ testId: { $in: tests.map((t) => t._id) } })
    .select("testId status marks submittedAt publishedAt")
    .lean()) as unknown as Array<{ testId: Types.ObjectId; status: string; marks?: number | null; submittedAt?: Date | null; publishedAt?: Date | null }>;
  const byTest = new Map<string, typeof results>();
  for (const r of results) {
    const k = r.testId.toString();
    const g = byTest.get(k);
    if (g) g.push(r);
    else byTest.set(k, [r]);
  }
  const out: WorkCard[] = [];
  for (const t of tests) {
    const rs = byTest.get(t._id.toString()) ?? [];
    if (classTestSettled(rs)) continue;
    const userId = (t.teacherId ?? t.requestedBy).toString();
    if (!userIds.includes(userId)) continue;
    const exam = new Date(t.examDate);
    const due = new Date(exam.getFullYear(), exam.getMonth(), exam.getDate() + (t.deadlineDays ?? 2));
    const dueKey = dateKeyOf(due);
    const students = rs.length || 20;
    out.push({
      key: `CLASS_TEST_MARKS:${t._id.toString()}:${userId}`,
      kind: "CLASS_TEST_MARKS",
      userId,
      titleBn: `নম্বর এন্ট্রি · ${t.classId ? labels.cls.get(t.classId.toString()) ?? "?" : "?"}${t.sectionId ? " / " + (labels.sec.get(t.sectionId.toString()) ?? "?") : ""} · ${subjectBn(t.subject)} · ${t.ctId}`,
      detailBn: `${bn(students)} জন শিক্ষার্থী · পরীক্ষা ${dateKeyOf(exam)} · জমার শেষ দিন ${dueKey}`,
      dateKey: dueKey < todayKey ? todayKey : dueKey,
      slot: "ANY",
      startMin: null,
      effortMin: students * WORK_EFFORT_MIN.classTestPerStudent,
      status: "TODO",
      overdue: dueKey < todayKey,
      priority: null,
      blockedReason: null,
      assignedById: null,
      assignedByName: null,
      forLabel: null,
      taskId: null,
      sourceId: t._id.toString(),
      link: { screen: "ClassTestResults", params: { testId: t._id.toString(), title: t.ctId } },
    });
  }
  return out;
}

async function videoReviewCards(userIds: string[], todayKey: string): Promise<WorkCard[]> {
  const rows = (await VideoReviewAssignment.find({
    teacherId: { $in: userIds.map((u) => new Types.ObjectId(u)) },
    status: "PENDING",
    active: true,
  })
    .select("teacherId classDate timeLabel classLabel assignedBy")
    .lean()) as unknown as Array<{ _id: Types.ObjectId; teacherId: Types.ObjectId; classDate: string; timeLabel: string; classLabel: string }>;
  return rows.map((r) => ({
    key: `VIDEO_REVIEW:${r._id.toString()}`,
    kind: "VIDEO_REVIEW" as const,
    userId: r.teacherId.toString(),
    titleBn: `ভিডিও পর্যবেক্ষণ · ${r.classLabel}`,
    detailBn: `${r.classDate} ${r.timeLabel}`,
    dateKey: todayKey,
    slot: "ANY" as const,
    startMin: null,
    effortMin: WORK_EFFORT_MIN.videoReview,
    status: "TODO" as const,
    overdue: r.classDate < todayKey,
    priority: null,
    blockedReason: null,
    assignedById: null,
    assignedByName: null,
    forLabel: null,
    taskId: null,
    sourceId: r._id.toString(),
    link: { screen: "FreeMixingHome", params: {} },
  }));
}

/** Plan reviews are one card per reviewer x book x chapter (RS-1). QUESTION reviews share the same model
 *  (QuestionReviewService writes a ReviewAssignment per question) and a reviewer can
 *  hold thousands at once — those become ONE card per reviewer with the count. */
export async function planReviewCards(userIds: string[], todayKey: string): Promise<WorkCard[]> {
  const rows = (await ReviewAssignment.find({
    reviewerId: { $in: userIds.map((u) => new Types.ObjectId(u)) },
    status: "assigned",
  })
    .select("reviewerId docType subject classLevel anchorWord addressNumber artifactId assignedAt sessionIndex")
    .lean()) as unknown as Array<{ _id: Types.ObjectId; reviewerId: Types.ObjectId; docType: string; subject: string; classLevel: number; anchorWord: string; addressNumber: string; artifactId: Types.ObjectId; assignedAt: Date; sessionIndex?: number | null }>;
  const out: WorkCard[] = [];
  const questions = new Map<string, { n: number; oldest: Date }>();
  type PlanRow = (typeof rows)[number];
  const planGroups = new Map<string, { first: PlanRow; n: number; oldest: Date }>();
  for (const r of rows) {
    if (r.docType === "question") {
      const id = r.reviewerId.toString();
      const cur = questions.get(id) ?? { n: 0, oldest: new Date(r.assignedAt) };
      cur.n += 1;
      if (new Date(r.assignedAt) < cur.oldest) cur.oldest = new Date(r.assignedAt);
      questions.set(id, cur);
      continue;
    }
    // RS-1: one card per reviewer x subject x class x chapter (a book's chapter holds ~30
    // session plans; thirty cards buried the board). Projection only - same PLAN_REVIEW kind.
    const gk = `${r.reviewerId.toString()}|${r.subject}|${r.classLevel}|${r.anchorWord}|${r.addressNumber}`;
    const g = planGroups.get(gk);
    if (g) {
      g.n += 1;
      // The card opens the LOWEST session of the chapter.
      if ((r.sessionIndex ?? Number.MAX_SAFE_INTEGER) < (g.first.sessionIndex ?? Number.MAX_SAFE_INTEGER)) g.first = r;
      if (new Date(r.assignedAt) < g.oldest) g.oldest = new Date(r.assignedAt);
    } else {
      planGroups.set(gk, { first: r, n: 1, oldest: new Date(r.assignedAt) });
    }
  }
  for (const [gk, g] of planGroups) {
    const r = g.first;
    out.push({
      key: `PLAN_REVIEW:${gk}`,
      kind: "PLAN_REVIEW",
      userId: r.reviewerId.toString(),
      titleBn: `পরিকল্পনা রিভিউ · ${bn(r.classLevel)}ম শ্রেণি ${subjectBn(r.subject)} · ${r.anchorWord === "পাঠ" ? "পাঠ" : r.anchorWord} ${bn(r.addressNumber)}${g.n > 1 ? ` · ${bn(g.n)}টি পরিকল্পনা` : ""}`,
      detailBn: `সবচেয়ে পুরোনো বরাদ্দ ${dateKeyOf(g.oldest)}`,
      dateKey: todayKey,
      slot: "ANY",
      startMin: null,
      effortMin: g.n * WORK_EFFORT_MIN.planReview,
      status: "TODO",
      overdue: false,
      priority: null,
      blockedReason: null,
      assignedById: null,
      assignedByName: null,
      forLabel: null,
      taskId: null,
      sourceId: r._id.toString(),
      link: { screen: "ReviewSubmit", params: { assignmentId: r._id.toString(), artifactId: r.artifactId.toString() } },
    });
  }
  for (const [userId, q] of questions) {
    out.push({
      key: `QUESTION_REVIEW:${userId}`,
      kind: "QUESTION_REVIEW",
      userId,
      titleBn: `প্রশ্ন রিভিউ · ${bn(q.n)}টি বাকি`,
      detailBn: `সবচেয়ে পুরোনো বরাদ্দ ${dateKeyOf(q.oldest)}`,
      dateKey: todayKey,
      slot: "ANY",
      startMin: null,
      effortMin: q.n * WORK_EFFORT_MIN.questionPerItem,
      status: "TODO",
      overdue: false,
      priority: null,
      blockedReason: null,
      assignedById: null,
      assignedByName: null,
      forLabel: null,
      taskId: null,
      sourceId: null,
      link: { screen: "QuestionReviewQueue", params: {} },
    });
  }
  return out;
}

/** A classroom observation handed to an observer (state ASSIGNED) — gone once reviewed.
 *  A cancelled plan keeps state ASSIGNED (CO-15, D-#428), so it is excluded here exactly
 *  as the review queue and the drawer badge exclude it — otherwise every cancelled
 *  plan lingers on the board as a task the queue no longer offers. */
export async function observationCards(userIds: string[], todayKey: string): Promise<WorkCard[]> {
  const rows = (await ClassroomObservation.find({
    observerId: { $in: userIds.map((u) => new Types.ObjectId(u)) },
    state: "ASSIGNED",
    cancelledAt: null,
  })
    .select("observerId teacherId classDate subject periodNumber")
    .lean()) as unknown as Array<{ _id: Types.ObjectId; observerId: Types.ObjectId; teacherId: Types.ObjectId; classDate: string; subject: string; periodNumber?: number | null }>;
  if (rows.length === 0) return [];
  const names = new Map(
    (await User.find({ _id: { $in: rows.map((r) => r.teacherId) } }).select("name").lean()).map((u) => [u._id.toString(), u.name]),
  );
  return rows.map((r) => ({
    key: `OBSERVATION:${r._id.toString()}`,
    kind: "OBSERVATION" as const,
    userId: r.observerId.toString(),
    titleBn: `শ্রেণি পর্যবেক্ষণ · ${names.get(r.teacherId.toString()) ?? "শিক্ষক"} · ${subjectBn(r.subject)}`,
    detailBn: `ক্লাস ${r.classDate}${r.periodNumber ? ` · ${bn(r.periodNumber)}ম পিরিয়ড` : ""}`,
    dateKey: todayKey,
    slot: "ANY" as const,
    startMin: null,
    effortMin: WORK_EFFORT_MIN.observation,
    status: "TODO" as const,
    overdue: false,
    priority: null,
    blockedReason: null,
    assignedById: null,
    assignedByName: null,
    forLabel: null,
    taskId: null,
    sourceId: r._id.toString(),
    link: { screen: "ObservationDetail", params: { observationId: r._id.toString() } },
  }));
}

async function printCards(officeUsers: BoardUser[], todayKey: string): Promise<WorkCard[]> {
  if (officeUsers.length === 0) return [];
  const jobs = (await PrintRequest.find({ status: "REQUESTED" })
    .select("title copies neededByKey requestedBy requestedAt")
    .sort({ requestedAt: 1 })
    .lean()) as unknown as Array<{ _id: Types.ObjectId; title: string; copies: number; neededByKey?: string; requestedBy: Types.ObjectId }>;
  if (jobs.length === 0) return [];
  const names = new Map(
    (await User.find({ _id: { $in: jobs.map((j) => j.requestedBy) } }).select("name").lean()).map((u) => [u._id.toString(), u.name]),
  );
  const out: WorkCard[] = [];
  for (const u of officeUsers) {
    for (const j of jobs) {
      const due = j.neededByKey ?? todayKey;
      out.push({
        key: `PRINT_JOB:${j._id.toString()}:${u._id.toString()}`,
        kind: "PRINT_JOB",
        userId: u._id.toString(),
        titleBn: `প্রিন্ট · ${j.title} × ${bn(j.copies)}`,
        detailBn: `${names.get(j.requestedBy.toString()) ?? "শিক্ষক"} অনুরোধ করেছেন${j.neededByKey ? ` · ${j.neededByKey}-এর জন্য` : ""}`,
        dateKey: due < todayKey ? todayKey : due,
        slot: "ANY",
        startMin: null,
        effortMin: WORK_EFFORT_MIN.printJob,
        status: "TODO",
        overdue: due < todayKey,
        priority: null,
        blockedReason: null,
        assignedById: null,
        assignedByName: null,
        forLabel: null,
        taskId: null,
        sourceId: j._id.toString(),
        link: { screen: "PrintHome", params: {} },
      });
    }
  }
  return out;
}

async function leaveCards(approvers: BoardUser[], todayKey: string): Promise<WorkCard[]> {
  if (approvers.length === 0) return [];
  const apps = (await StaffLeaveApplication.find({ status: "applied" })
    .select("staffProfileId fromKey toKey days leaveType")
    .lean()) as unknown as Array<{ _id: Types.ObjectId; staffProfileId: Types.ObjectId; fromKey: string; toKey: string; days: number }>;
  if (apps.length === 0) return [];
  const staff = new Map(
    (await StaffProfile.find({ _id: { $in: apps.map((a) => a.staffProfileId) } }).select("name").lean()).map((s) => [s._id.toString(), s.name]),
  );
  const out: WorkCard[] = [];
  for (const u of approvers) {
    for (const a of apps) {
      out.push({
        key: `LEAVE_APPROVAL:${a._id.toString()}:${u._id.toString()}`,
        kind: "LEAVE_APPROVAL",
        userId: u._id.toString(),
        titleBn: `ছুটির আবেদন অনুমোদন · ${staff.get(a.staffProfileId.toString()) ?? "স্টাফ"}`,
        detailBn: `${a.fromKey}${a.toKey !== a.fromKey ? ` – ${a.toKey}` : ""} · ${bn(a.days)} দিন`,
        dateKey: todayKey,
        slot: "ANY",
        startMin: null,
        effortMin: WORK_EFFORT_MIN.leaveApproval,
        status: "TODO",
        overdue: a.fromKey < todayKey,
        priority: null,
        blockedReason: null,
        assignedById: null,
        assignedByName: null,
        forLabel: null,
        taskId: null,
        sourceId: a._id.toString(),
        link: { screen: "LeaveAdmin", params: {} },
      });
    }
  }
  return out;
}

/** Pure: one CT_SCRIPT_UPLOAD card per (ranked test, desk user). The rank leads the
 *  title so it reads the same on every surface that shows the card. */
export function scriptUploadCardsFrom(rows: RankedScriptRow[], users: BoardUser[], todayKey: string): WorkCard[] {
  const out: WorkCard[] = [];
  for (const u of users) {
    for (const r of rows) {
      const left = Math.max(0, r.presentCount - r.resolvedCount);
      out.push({
        key: `CT_SCRIPT_UPLOAD:${r.testId}:${u._id.toString()}`,
        kind: "CT_SCRIPT_UPLOAD",
        userId: u._id.toString(),
        titleBn: `#${bn(r.rank)} · খাতা আপলোড · ${[r.unitLabelBn, r.subjectBn, r.ctId].filter(Boolean).join(" · ")}`,
        detailBn: `${r.teacherName} · ${bn(r.resolvedCount)}/${bn(r.presentCount)} সম্পন্ন · খাতা গৃহীত ${bn(dhakaDayKey(new Date(r.receivedAt!)))}`,
        dateKey: todayKey,
        slot: "ANY",
        startMin: null,
        effortMin: Math.max(1, left) * WORK_EFFORT_MIN.ctScriptPerStudent,
        status: "TODO",
        overdue: false,
        priority: null,
        blockedReason: null,
        assignedById: null,
        assignedByName: null,
        forLabel: null,
        taskId: null,
        sourceId: r.testId,
        link: { screen: "CtScriptUpload", params: { testId: r.testId, title: r.ctId } },
        rank: r.rank,
      });
    }
  }
  return out;
}

async function scriptUploadCards(deskUsers: BoardUser[], todayKey: string): Promise<WorkCard[]> {
  if (deskUsers.length === 0) return [];
  return scriptUploadCardsFrom(await scriptUploadQueue(), deskUsers, todayKey);
}

// ---------------------------------------------------------------------------
// The board
// ---------------------------------------------------------------------------

const PRIORITY_RANK: Record<string, number> = { URGENT: 0, NORMAL: 1, LATER: 2 };
const SLOT_RANK: Record<DaySlot, number> = { MORNING: 0, MIDDAY: 1, AFTERNOON: 2, ANY: 3 };

/** overdue first, then day, then slot/clock, then priority, then title. DONE sinks. */
export function sortCards(cards: WorkCard[]): WorkCard[] {
  return [...cards].sort((a, b) => {
    const aDone = a.status === "DONE" ? 1 : 0;
    const bDone = b.status === "DONE" ? 1 : 0;
    if (aDone !== bDone) return aDone - bDone;
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    if (a.dateKey !== b.dateKey) return a.dateKey < b.dateKey ? -1 : 1;
    const sa = a.startMin ?? (SLOT_RANK[a.slot] * 1000 + 999);
    const sb = b.startMin ?? (SLOT_RANK[b.slot] * 1000 + 999);
    if (SLOT_RANK[a.slot] !== SLOT_RANK[b.slot]) return SLOT_RANK[a.slot] - SLOT_RANK[b.slot];
    if (sa !== sb) return sa - sb;
    const pa = a.priority ? PRIORITY_RANK[a.priority] : 1;
    const pb = b.priority ? PRIORITY_RANK[b.priority] : 1;
    if (pa !== pb) return pa - pb;
    // A ranked queue sorts as ONE block under its kind label, by rank inside it — a
    // title compare would put "#১০" before "#২".
    const ta = a.rank != null ? WORK_CARD_KIND_LABELS_BN[a.kind] : a.titleBn;
    const tb = b.rank != null ? WORK_CARD_KIND_LABELS_BN[b.kind] : b.titleBn;
    if (ta !== tb) return ta.localeCompare(tb);
    if ((a.rank ?? 0) !== (b.rank ?? 0)) return (a.rank ?? 0) - (b.rank ?? 0);
    return a.titleBn.localeCompare(b.titleBn);
  });
}

export async function loadBoardUsers(userIds: string[]): Promise<BoardUser[]> {
  return (await User.find({ _id: { $in: userIds.map((u) => new Types.ObjectId(u)) }, active: true })
    .select("name role phone additionalTemplates grantedPermissions revokedPermissions")
    .lean()) as unknown as BoardUser[];
}

/** All active staff logins (never guardians) — the load grid's rows. */
export async function allStaffUsers(): Promise<BoardUser[]> {
  return (await User.find({ active: true, role: { $in: ["PRINCIPAL", "TEACHER", "OFFICE"] } })
    .select("name role phone email additionalTemplates grantedPermissions revokedPermissions")
    .sort({ name: 1 })
    .lean()) as unknown as BoardUser[];
}

/** StaffProfile category per user id, joined by the staffMatch rule (D-#788): normalised
 *  phone first; when the phone finds no one, the email. One match per key only. */
export async function categoriesFor(users: BoardUser[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const keyed = users.filter((u) => u.phone || u.email);
  if (keyed.length === 0) return out;
  const profiles = (await StaffProfile.find({ active: true, $or: [{ phone: { $ne: null } }, { email: { $nin: [null, ""] } }] })
    .select("phone email category")
    .lean()) as unknown as Array<{ phone?: string; email?: string; category: string }>;
  const normEmail = (e?: string | null): string => (e ?? "").trim().toLowerCase();
  const byPhone = new Map<string, string[]>();
  const byEmail = new Map<string, string[]>();
  for (const p of profiles) {
    if (p.phone) {
      const k = normalizePhone(p.phone);
      byPhone.set(k, [...(byPhone.get(k) ?? []), p.category]);
    }
    const e = normEmail(p.email);
    if (e) byEmail.set(e, [...(byEmail.get(e) ?? []), p.category]);
  }
  for (const u of keyed) {
    const phoneCats = u.phone ? byPhone.get(normalizePhone(u.phone)) ?? [] : [];
    // An ambiguous phone stays unresolved — it is not a cue to try the email.
    const cats = phoneCats.length > 0 ? phoneCats : byEmail.get(normEmail(u.email)) ?? [];
    if (cats.length === 1) out.set(u._id.toString(), cats[0]);
  }
  return out;
}

/** The unified board for a set of users over [fromKey, toKey] (≤ 31 days). */
export async function boardFor(users: BoardUser[], fromKey: string, toKey: string, now = new Date()): Promise<WorkCard[]> {
  if (users.length === 0) return [];
  const keys = dateKeysBetween(fromKey, toKey, 31);
  if (keys.length === 0) return [];
  const todayKey = dateKeyOf(now);
  const userIds = users.map((u) => u._id.toString());
  const nowInRange = fromKey <= todayKey && todayKey <= toKey;

  const [tasks, labels] = await Promise.all([tasksOnBoards(userIds, fromKey, toKey), labelMaps()]);
  const assignerIds = [...new Set(tasks.map((t) => t.assignedBy.toString()))];
  const names = new Map(
    assignerIds.length ? (await User.find({ _id: { $in: assignerIds } }).select("name").lean()).map((u) => [u._id.toString(), u.name]) : [],
  );
  const manual = tasks.map((t) => manualCard(t, todayKey, names));

  // WB-5 (D-#702): office-queue cards belong to the DESK (primary-role OFFICE). While
  // the desk is on leave the backups (OFFICE-template teacher-admins, the Principal)
  // see them too and may pull one; a pulled card sits on the puller's board alone.
  // PM (§5.5): each queue follows its ACTION — print cards the printing:process holders,
  // leave cards the leave:approve holders (was: role OFFICE, ∩ leave:manage for leave).
  const [uncoveredPrint, uncoveredLeave, uncoveredScripts] = nowInRange
    ? await Promise.all([
        officeUncoveredToday(todayKey, CARD_ACTION.PRINT_JOB),
        officeUncoveredToday(todayKey, CARD_ACTION.LEAVE_APPROVAL),
        officeUncoveredToday(todayKey, CARD_ACTION.CT_SCRIPT_UPLOAD),
      ])
    : [false, false, false];
  const pulls = nowInRange ? await pullsFor(PULLABLE_KINDS) : [];
  const pullerIds = new Set(pulls.map((p) => p.userId));
  const withPullers = (base: BoardUser[]): BoardUser[] => {
    const ids = new Set(base.map((u) => u._id.toString()));
    return [...base, ...users.filter((u) => pullerIds.has(u._id.toString()) && !ids.has(u._id.toString()))];
  };
  const officeUsers = withPullers(officeRecipients(users, uncoveredPrint, CARD_ACTION.PRINT_JOB));
  const approvers = withPullers(officeRecipients(users, uncoveredLeave, CARD_ACTION.LEAVE_APPROVAL));
  const scanners = withPullers(officeRecipients(users, uncoveredScripts, CARD_ACTION.CT_SCRIPT_UPLOAD));

  const auto = await Promise.all([
    safe("period", () => periodCards(userIds, fromKey, toKey, keys)),
    // The current month only — earlier months live in the collapsible headers below the board.
    nowInRange
      ? safe("homework", () => homeworkCards(userIds, todayKey, labels, { from: parseDateKey(`${todayKey.slice(0, 7)}-01`) }))
      : Promise.resolve([]),
    nowInRange ? safe("classTest", () => classTestCards(userIds, todayKey, labels)) : Promise.resolve([]),
    nowInRange ? safe("videoReview", () => videoReviewCards(userIds, todayKey)) : Promise.resolve([]),
    nowInRange ? safe("planReview", () => planReviewCards(userIds, todayKey)) : Promise.resolve([]),
    nowInRange ? safe("observation", () => observationCards(userIds, todayKey)) : Promise.resolve([]),
    nowInRange ? safe("print", () => printCards(officeUsers, todayKey)) : Promise.resolve([]),
    nowInRange ? safe("leave", () => leaveCards(approvers, todayKey)) : Promise.resolve([]),
    nowInRange ? safe("ctScriptUpload", () => scriptUploadCards(scanners, todayKey)) : Promise.resolve([]),
  ]);
  const pullerNames = new Map<string, string>();
  if (pulls.length) {
    const rows = await User.find({ _id: { $in: [...pullerIds] } }).select("name").lean();
    for (const r of rows) pullerNames.set(r._id.toString(), r.name);
  }
  return sortCards(applyPulls([...manual, ...auto.flat()], pulls, users, pullerNames));
}

/** Pure (WB-5): a pulled office card shows on the puller's board ALONE; an unpulled one
 *  on a backup's board is marked pullable. Desk logins never see a pull button on their
 *  own queue — it is theirs already. */
export function applyPulls(
  cards: WorkCard[],
  pulls: Array<{ kind: string; sourceId: string; userId: string }>,
  users: CoverUser[],
  names: Map<string, string>,
): WorkCard[] {
  const pulledBy = new Map(pulls.map((p) => [`${p.kind}:${p.sourceId}`, p.userId]));
  const byId = new Map(users.map((u) => [u._id.toString(), u]));
  const out: WorkCard[] = [];
  for (const c of cards) {
    if (!(PULLABLE_KINDS as readonly string[]).includes(c.kind) || !c.sourceId) {
      out.push(c);
      continue;
    }
    const owner = pulledBy.get(`${c.kind}:${c.sourceId}`);
    if (owner) {
      if (owner !== c.userId) continue; // taken by someone else — off this board
      out.push({ ...c, pulledById: owner, pulledByName: names.get(owner) ?? null, canPull: false });
      continue;
    }
    const u = byId.get(c.userId);
    out.push({ ...c, canPull: !!u && isBackup(u, CARD_ACTION[c.kind as PullableKind]), pulledById: null, pulledByName: null });
  }
  return out;
}

export interface WorkBoardCounts {
  openToday: number;
  overdue: number;
}

export async function boardCountsFor(user: BoardUser, now = new Date()): Promise<WorkBoardCounts> {
  const todayKey = dateKeyOf(now);
  const cards = await boardFor([user], todayKey, todayKey, now);
  // Only cards DATED today count as "open today": a marks card whose deadline is
  // still ahead sits on a future day and would otherwise inflate the badge above
  // what the board's আজ view shows (prod, 2026-09-30: badge 14 vs tile 11).
  const open = cards.filter((c) => c.status !== "DONE");
  return {
    openToday: open.filter((c) => !c.overdue && c.dateKey === todayKey).length,
    overdue: open.filter((c) => c.overdue).length,
  };
}
