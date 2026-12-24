/**
 * HomeworkReconciliationService — the daily budget reconciliation (handoff §4, HW-T2).
 *
 * "The Homework Tracker is the only place the daily ceiling becomes real" (§5.3).
 *
 *   tallyDay           — live DAY_TOTAL vs the 120 ceiling + band warnings (§4.2, T2.1/T2.5)
 *   getTrimCandidates  — the §4.4 candidates, pre-ranked ক→খ→গ (T2.3)
 *   applyTrim          — one logged cut: by question count, never time; appends an
 *                        immutable trim-log row (§4.4/§4.5, T2.3/T2.4)
 *   confirmHomeworkDay — the gate: block if DAY_TOTAL > 120, else issue all the day's
 *                        items + finalise the reconciliation (§4.3/§4.5, T2.2/T2.6)
 *
 * Trim reduces Q_COUNT; TIME_DECL follows PROPORTIONALLY (count is the lever, time
 * is the target it is tuned to — D-030). No path extends time. The per-subject band
 * (>40 min) only WARNS; only the day-SUM (120) blocks.
 *
 * Write-scope is enforced by the resolver. The class-teacher-only narrowing of who
 * may reconcile/confirm (handoff §9 / T5.1) is deferred — see D-#38.
 */
import {
  HW_DAILY_CEILING_MIN,
  HW_SUBJECT_BAND_MAX_MIN,
  HW_DECLARATION_EXPECTED_SUBJECTS,
  DAYS_OF_WEEK,
  TRIM_RANKS,
} from "@scd/shared";
import type { HwSubject, TrimRank, ReconState } from "@scd/shared";
import { isValidObjectId } from "mongoose";
import { HomeworkItem } from "../models/HomeworkItem";
import { HomeworkReconciliation, reconDayKey } from "../models/HomeworkReconciliation";
import { HomeworkNilDeclaration } from "../models/HomeworkNilDeclaration";
import { Section } from "../../foundation/models/Section";
import { RoutineSlot } from "../../routine/models/RoutineSlot";
import { HolidayException } from "../../routine/models/HolidayException";
import { dayTypeFor } from "../../routine/calendar";
import { dateKeyOf } from "../../attendance/dates";
import {
  EMPTY_SECTION_ISSUE_ERROR,
  issueHomeworkItem,
  listDailyItems,
  topicLabelByCode,
  joinTopicLabels,
  type IssueRosterEntry,
} from "./HomeworkService";
import { hasQuestions } from "../homeworkQCount";
import { isWeekend } from "../calendar";
import { isLoop2027On } from "../../assessment/services/QuestionUseService";
import { isPausedOn } from "../../academic-pause/services/AcademicPauseService";
import { paperCodesOf } from "../paperCodes";

// ---------------------------------------------------------------------------
// tallyDay (handoff §4.2 — live DAY_TOTAL vs ceiling)
// ---------------------------------------------------------------------------

export interface DayItemView {
  itemId: string;
  hwId: string;
  subject: HwSubject;
  timeDecl: number;
  qCount: number | null;
  revItem: boolean;
  status: string;
  /** TIME_DECL exceeds the 40-min band (warn only, never blocks — T2.5). */
  bandWarning: boolean;
  /** The item's topic(s), resolved to Bangla catalog labels (joined). "" if none. */
  topicLabelBn: string;
  /** D-#317: the teacher's brief "what is the homework" — null on pre-D-#317 items. */
  description: string | null;
  /** Raw topic codes (D-#336) — the edit form prefills its picker from these. */
  topTags: string[];
  poolRef: string | null;
  attachmentIds: string[];
  /** WHO declared this item. The Edit/Delete controls are theirs (plus Office/
   *  Principal) — another subject teacher looking at the same day must not be able
   *  to rewrite or delete work they did not set (owner report 2026-08-04). */
  declaredBy: string;
  /** AL-5: the item's HW paper (MasteryPaper Mongo id) and free lines — the edit form's picker loads from them. */
  paperId?: string | null;
  /** AL-5: that paper's code ("MP-…") for the mastery reads and writes. */
  paperCode?: string | null;
  freeLines?: { kind: string; textBn: string; estMinutes: number }[];
}

export interface DayTallyResult {
  classId: string;
  dayTotal: number;
  ceiling: number;
  overBy: number;
  withinCeiling: boolean;
  /** within_ceiling | over_ceiling (live) — or reconciled once confirmed (§2.3). */
  state: ReconState;
  items: DayItemView[];
  /** Items whose single-subject TIME_DECL > 40 (advisory, handoff §4 close). */
  bandWarnings: string[];
}

type LeanItem = Awaited<ReturnType<typeof listDailyItems>>[number];

function toItemView(d: LeanItem): DayItemView {
  return {
    itemId: d._id.toString(),
    hwId: d.hwId,
    subject: d.subject,
    timeDecl: d.timeDecl,
    qCount: d.qCount ?? null,
    revItem: d.revItem,
    status: d.status,
    bandWarning: d.timeDecl > HW_SUBJECT_BAND_MAX_MIN,
    topicLabelBn: "",
    description: d.description ?? null,
    topTags: d.topTags ?? [],
    poolRef: d.poolRef ?? null,
    attachmentIds: (d.attachmentIds ?? []).map((id) => id.toString()),
    declaredBy: d.declaredBy ? d.declaredBy.toString() : "",
    paperId: d.paperId ? d.paperId.toString() : null,
    freeLines: (d.freeLines ?? []).map((l) => ({ kind: l.kind, textBn: l.textBn, estMinutes: l.estMinutes })),
  };
}

/** The class to tally. A caller can send `classId: ""` (a selection/slot with no class
 *  yet, or an older bundle) — Mongo cannot cast "" to an ObjectId and the query 500s
 *  (GlitchTip #74). Take the class from the section instead; null = nothing to tally. */
async function resolveTallyClassId(classId: string, sectionId?: string): Promise<string | null> {
  if (isValidObjectId(classId)) return classId;
  if (!sectionId || !isValidObjectId(sectionId)) return null;
  const sec = await Section.findById(sectionId).select("classId").lean();
  return sec?.classId ? sec.classId.toString() : null;
}

export async function tallyDay(classIdGiven: string, date: Date, sectionId?: string): Promise<DayTallyResult> {
  const classId = (await resolveTallyClassId(classIdGiven, sectionId)) ?? "";
  if (!classId) {
    return {
      classId: classIdGiven,
      dayTotal: 0,
      ceiling: HW_DAILY_CEILING_MIN,
      overBy: 0,
      withinCeiling: true,
      state: "within_ceiling",
      items: [],
      bandWarnings: [],
    };
  }
  const docs = await listDailyItems(classId, date, sectionId);
  const labelByCode = await topicLabelByCode(docs.flatMap((d) => d.topTags ?? []));
  const codes = await paperCodesOf(docs.map((d) => d.paperId));
  const items = docs.map((d) => ({ ...toItemView(d), paperCode: d.paperId ? codes.get(String(d.paperId)) ?? null : null, topicLabelBn: joinTopicLabels(d.topTags ?? [], labelByCode) }));
  const dayTotal = items.reduce((sum, it) => sum + it.timeDecl, 0);
  const overBy = Math.max(0, dayTotal - HW_DAILY_CEILING_MIN);
  const withinCeiling = dayTotal <= HW_DAILY_CEILING_MIN;

  const recon = await HomeworkReconciliation.findOne({
    classId,
    reconDate: reconDayKey(date),
  }).lean();
  // The reconciliation row is per CLASS; a split class has two sections confirming
  // separately, so one section's confirm must not read as "reconciled" for the other
  // while it still has items to issue.
  const sectionPending = !!sectionId && docs.some((d) => d.status === "declared" && hasQuestions(d.qCount));
  const reconciled = recon?.reconState === "reconciled" && !sectionPending;

  const state: ReconState = reconciled
    ? "reconciled"
    : withinCeiling
      ? "within_ceiling"
      : "over_ceiling";

  return {
    classId,
    dayTotal,
    ceiling: HW_DAILY_CEILING_MIN,
    overBy,
    withinCeiling,
    state,
    items,
    bandWarnings: items.filter((it) => it.bandWarning).map((it) => it.hwId),
  };
}

// ---------------------------------------------------------------------------
// getTrimCandidates (handoff §4.4 — offered ק→খ→গ)
// ---------------------------------------------------------------------------

export interface TrimCandidates {
  /** (a/ক) pure-revision items — cut the revision question first. */
  rankA: DayItemView[];
  /** (b/খ) lightest-priority subjects, sorted ASCENDING by TIME_DECL. */
  rankB: DayItemView[];
  /** (c/গ) zero-out candidates (any item still carrying time). */
  rankC: DayItemView[];
}

export async function getTrimCandidates(classId: string, date: Date, sectionId?: string): Promise<TrimCandidates> {
  const { items } = await tallyDay(classId, date, sectionId);
  const live = items.filter((it) => it.status === "declared" && hasQuestions(it.qCount));
  return {
    rankA: live.filter((it) => it.revItem),
    rankB: [...live].sort((a, b) => a.timeDecl - b.timeDecl),
    rankC: live,
  };
}

// ---------------------------------------------------------------------------
// applyTrim (handoff §4.4/§4.5 — one logged cut, by count not time)
// ---------------------------------------------------------------------------

/** TIME_DECL follows Q_COUNT proportionally (D-030). Zeroing the count zeroes time. */
function proportionalTime(oldTime: number, oldQ: number, newQ: number): number {
  if (oldQ <= 0 || newQ <= 0) return 0;
  return Math.round((oldTime * newQ) / oldQ);
}

export interface ApplyTrimInput {
  classId: string;
  /** The section the caller was authorized on — the item must belong to it. */
  sectionId?: string;
  date: Date;
  itemId: string;
  /** The new count — for an item that has one. */
  newQCount?: number | null;
  /** The new minutes — for an item saved without a count (plan homework). */
  newMinutes?: number | null;
  rank: string;
  actorId: string;
}

export interface ApplyTrimResult {
  hwId: string;
  rank: TrimRank;
  trimFrom: number;
  trimTo: number;
  trimMin: number;
  tally: DayTallyResult;
}

export async function applyTrim(input: ApplyTrimInput): Promise<ApplyTrimResult> {
  if (!(TRIM_RANKS as readonly string[]).includes(input.rank)) {
    throw new Error(`Unknown trim rank "${input.rank}" (allowed: a, b, c → ক/খ/গ)`);
  }
  const rank = input.rank as TrimRank;
  const dayKey = reconDayKey(input.date);

  const existing = await HomeworkReconciliation.findOne({ classId: input.classId, reconDate: dayKey }).lean();
  const classReconciled = !!existing && existing.reconState === "reconciled";
  if (classReconciled && !input.sectionId) {
    throw new Error("Day already reconciled — the trim log is immutable (handoff §4.5)");
  }

  const item = await HomeworkItem.findById(input.itemId);
  if (!item) throw new Error("HomeworkItem not found");
  if (item.classId.toString() !== input.classId) throw new Error("Item is not in this class");
  if (input.sectionId && item.sectionId.toString() !== input.sectionId) throw new Error("Item is not in this section");
  if (reconDayKey(item.dateGiven).getTime() !== dayKey.getTime()) {
    throw new Error("Item is not part of this reconciliation day");
  }
  // Cannot trim once the day is reconciled (trim log is immutable, §4.5). The row is per
  // CLASS, so for a split class "reconciled" is judged on the item's own section: has
  // it already issued that day? The other section's first confirm may still be ahead.
  if (classReconciled) {
    const sectionDocs = await listDailyItems(input.classId, input.date, item.sectionId.toString());
    if (sectionDocs.some((d) => d.status === "issued")) {
      throw new Error("Day already reconciled — the trim log is immutable (handoff §4.5)");
    }
  }
  if (item.status !== "declared") throw new Error("Only a declared (not-yet-issued) item can be trimmed");
  // AL-4 (switch on): a paper-linked item's time is its marks × 1.8 — trim by changing the questions, not the count.
  if (item.paperId && (await isLoop2027On())) throw new Error("প্রশ্নভিত্তিক শিটের সময় প্রশ্ন বদলে কমান");

  // No count given: the minutes are the lever (and what the trim row's FROM/TO record).
  const byMinutes = item.qCount == null;
  const lever = byMinutes ? "minutes" : "Q_COUNT";
  const to = byMinutes ? input.newMinutes : input.newQCount;
  if (to == null || !Number.isInteger(to) || to < 0) {
    throw new Error(byMinutes ? "প্রশ্ন সংখ্যা দেওয়া নেই — নতুন সময় (মিনিট) দিন" : "newQCount must be a non-negative integer");
  }
  const from = byMinutes ? item.timeDecl : (item.qCount as number);
  if (to >= from) {
    throw new Error(`A trim must REDUCE ${lever} (never extend time — D-030)`);
  }

  // Rank-specific guards (handoff §4.4).
  if (rank === "a" && !item.revItem) {
    throw new Error("Rank ক (a) cuts a revision item first — this item carries no revision item");
  }
  if (rank === "b" && to < 1) {
    throw new Error(`Rank খ (b) reduces ${lever}; zeroing a subject is rank গ (c)`);
  }
  if (rank === "c" && to !== 0) {
    throw new Error(`Rank গ (c) zeroes the subject (new ${lever} must be 0)`);
  }

  const trimFrom = from;
  const trimTo = to;
  const newTime = byMinutes ? to : proportionalTime(item.timeDecl, from, to);
  const trimMin = item.timeDecl - newTime;

  // Zeroed minutes zero a count-less item too, so confirm does not issue it.
  if (!byMinutes || to === 0) item.qCount = to;
  item.timeDecl = newTime;
  if (rank === "a") item.revItem = false; // the revision question is the thing cut
  await item.save();

  const now = new Date();
  await HomeworkReconciliation.findOneAndUpdate(
    { classId: input.classId, reconDate: dayKey },
    {
      $setOnInsert: {
        sectionId: item.sectionId,
        academicYearId: item.academicYearId,
        ceiling: HW_DAILY_CEILING_MIN,
      },
      // Never re-open a row the class's other section already reconciled.
      ...(classReconciled ? {} : { $set: { reconState: "open" } }),
      $push: {
        trimLog: {
          trimHw: item._id,
          hwId: item.hwId,
          rank,
          trimFrom,
          trimTo,
          trimMin,
          ...(byMinutes ? { byMinutes: true } : {}),
          at: now,
          by: input.actorId,
        },
      },
    },
    { upsert: true, new: true },
  );

  const tally = await tallyDay(input.classId, input.date, item.sectionId.toString());
  return { hwId: item.hwId, rank, trimFrom, trimTo, trimMin, tally };
}

// ---------------------------------------------------------------------------
// confirmHomeworkDay (handoff §4.3/§4.5 — the gate: block over-ceiling, else issue)
// ---------------------------------------------------------------------------

export interface ConfirmHomeworkDayInput {
  classId: string;
  date: Date;
  roster: IssueRosterEntry[];
  actorId: string;
  /** D-#314: set by the auto-issue sweep so the reconciliation row records a
   *  SYSTEM confirm (never sent by the manual resolver path). */
  autoIssued?: boolean;
  /** The section the roster belongs to. Only THIS section's items are gated and
   *  issued — a class split into Boys/Girls confirms each half on its own roster
   *  (2026-10-01: a C4 Girls confirm issued the C4 Boys items to the girls).
   *  Omitted = every item of the class (single-section callers). */
  sectionId?: string;
}

export interface ConfirmHomeworkDayResult {
  classId: string;
  reconDate: string;
  dayTotal: number;
  ceiling: number;
  reconState: ReconState;
  issuedItems: number;
  issuedRecords: number;
}

export async function confirmHomeworkDay(
  input: ConfirmHomeworkDayInput,
): Promise<ConfirmHomeworkDayResult> {
  // Cadence: HW-… never issues on Fri/Sat (handoff §6.1). Thursday is a normal night.
  if (isWeekend(input.date)) {
    throw new Error("HW-… cannot be issued on Fri/Sat — the weekend is blocked (handoff §6.1)");
  }

  const dayKey = reconDayKey(input.date);
  const existing = await HomeworkReconciliation.findOne({ classId: input.classId, reconDate: dayKey }).lean();
  const classReconciled = !!existing && existing.reconState === "reconciled";

  const docs = await listDailyItems(input.classId, input.date, input.sectionId);
  if (docs.length === 0) throw new Error("No homework declared for this day");
  // The reconciliation row is per CLASS. For a section-scoped confirm, this section
  // counts as reconciled only once it has itself issued that day — the class's other
  // section confirming first must not turn this one's first confirm into a top-up.
  const alreadyReconciled = classReconciled && (!input.sectionId || docs.some((d) => d.status === "issued"));

  // D-#319: a LATE TOP-UP confirm — items declared AFTER the day was confirmed
  // were stranded (`declared` forever: re-confirm refused, the sweep skipped
  // reconciled days). A reconciled day may now confirm again ONLY while it has
  // still-declared items: the ceiling re-checks across ALL items, the issue
  // loop below issues only the still-declared ones (nothing double-issues),
  // and a fully-issued day still refuses exactly as before.
  const pendingItems = docs.filter((d) => d.status === "declared" && hasQuestions(d.qCount));
  if (alreadyReconciled && pendingItems.length === 0) {
    throw new Error("Day already reconciled");
  }

  // D-#310: subject-coverage gate — every routine-expected subject that day
  // must carry a declaration or an explicit "no homework today" (D-#299)
  // before the class teacher can issue. Expectation mirrors the recon report
  // (D-#293/D-#308: FULL days only; ARABIC never expected); weekends are
  // already hard-blocked above, holiday-overridden days owe nothing.
  // A D-#319 top-up SKIPS the gate — the day already passed a human confirm
  // once; blocking the stranded items on coverage would re-strand them.
  const sectionId = input.sectionId ?? docs[0].sectionId;
  const dayStart = new Date(input.date);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart);
  dayEnd.setHours(23, 59, 59, 999);
  const holiday = await HolidayException.findOne({
    active: true,
    fromDate: { $lte: dayEnd },
    toDate: { $gte: dayStart },
  }).lean();
  // D-#1655: on a HOMEWORK_REQUIRED-paused day homework is optional, so every subject without a
  // declaration counts as nil — the gate is skipped and what WAS declared issues normally.
  const hwPaused = await isPausedOn("HOMEWORK_REQUIRED", dateKeyOf(input.date));
  if (!alreadyReconciled && !hwPaused && dayTypeFor(input.date, !!holiday) === "FULL") {
    const slots = (await RoutineSlot.find({
      groupType: "section",
      groupId: sectionId,
      active: true,
      isBreak: false,
      subject: { $in: HW_DECLARATION_EXPECTED_SUBJECTS as readonly string[] },
      dayOfWeek: DAYS_OF_WEEK[input.date.getDay()],
    })
      .select("subject effectiveFrom effectiveTo")
      .lean()) as unknown as Array<{ subject: string; effectiveFrom: Date; effectiveTo?: Date | null }>;
    const expected = new Set<string>();
    for (const s of slots) {
      if (new Date(s.effectiveFrom).getTime() > dayEnd.getTime()) continue;
      if (s.effectiveTo && new Date(s.effectiveTo).getTime() < dayStart.getTime()) continue;
      expected.add(s.subject);
    }
    if (expected.size > 0) {
      const covered = new Set<string>(docs.map((d) => d.subject));
      const nils = (await HomeworkNilDeclaration.find({ sectionId, dateKey: dateKeyOf(input.date) })
        .select("subject")
        .lean()) as unknown as Array<{ subject: string }>;
      for (const n of nils) covered.add(n.subject);
      const missing = [...expected].filter((s) => !covered.has(s)).sort();
      if (missing.length > 0) {
        throw new Error(
          `Cannot confirm: ${missing.join(", ")} still owe a declaration — every routine-expected ` +
            `subject needs homework or an explicit "no homework today" before the day is issued (D-#310)`,
        );
      }
    }
  }

  const dayTotal = docs.reduce((sum, d) => sum + d.timeDecl, 0);

  // THE GATE (handoff §4.3 / T2.2): never silently issue an over-ceiling day.
  if (dayTotal > HW_DAILY_CEILING_MIN) {
    throw new Error(
      `Day total ${dayTotal} min exceeds the ${HW_DAILY_CEILING_MIN}-min ceiling — ` +
        `trim required before issuing (handoff §4.3)`,
    );
  }

  // Refuse BEFORE issuing anything: an empty roster (a section with no students) would
  // otherwise mark every item issued with zero records, invisible in every workspace.
  if (pendingItems.length > 0 && input.roster.length === 0) throw new Error(EMPTY_SECTION_ISSUE_ERROR);

  // Issue every declared item that still carries homework (zeroed subjects spawn nothing).
  let issuedItems = 0;
  let issuedRecords = 0;
  for (const d of docs) {
    if (d.status !== "declared" || !hasQuestions(d.qCount)) continue;
    const res = await issueHomeworkItem(d._id.toString(), input.roster, input.actorId);
    issuedItems += 1;
    issuedRecords += res.issuedCount;
  }

  const now = new Date();
  const first = docs[0];
  await HomeworkReconciliation.findOneAndUpdate(
    { classId: input.classId, reconDate: dayKey },
    {
      $setOnInsert: {
        sectionId: first.sectionId,
        academicYearId: first.academicYearId,
      },
      $set: {
        reconState: "reconciled",
        dayTotal,
        ceiling: HW_DAILY_CEILING_MIN,
        reconBy: input.actorId,
        confirmedAt: now,
        autoIssued: input.autoIssued ?? false,
      },
    },
    { upsert: true, new: true },
  );

  return {
    classId: input.classId,
    reconDate: dayKey.toISOString(),
    dayTotal,
    ceiling: HW_DAILY_CEILING_MIN,
    reconState: "reconciled",
    issuedItems,
    issuedRecords,
  };
}

// ---------------------------------------------------------------------------
// pendingHomeworkSections (the pending-confirm reminder ladder source)
// ---------------------------------------------------------------------------

export interface PendingHomeworkSection {
  sectionId: string;
  classId: string;
  nameBn: string;
  classTeacherId: string | null;
  homeworkConfirmerId: string | null;
}

/**
 * Sections whose homework is DECLARED today but not yet confirmed/issued — i.e. there
 * is ≥1 still-`declared` item and the class's reconciliation is not `reconciled`. The
 * confirmer (delegate ?? class teacher) still owes a reconcile/confirm. Drives the
 * pending-confirm notification ladder (13:00/13:30/14:00 confirmer, 14:00 Office,
 * 16:00 Principal). Active sections only.
 */
export async function pendingHomeworkSections(date: Date): Promise<PendingHomeworkSection[]> {
  const dayStart = new Date(date);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);

  const items = await HomeworkItem.find({
    dateGiven: { $gte: dayStart, $lt: dayEnd },
    status: "declared",
  })
    .select("sectionId classId")
    .lean();
  if (items.length === 0) return [];

  const sectionClass = new Map<string, string>();
  for (const i of items) sectionClass.set(i.sectionId.toString(), i.classId.toString());

  const reconciled = await HomeworkReconciliation.find({
    reconDate: reconDayKey(date),
    reconState: "reconciled",
  })
    .select("classId")
    .lean();
  const reconciledClassIds = new Set(reconciled.map((r) => r.classId.toString()));
  // The reconciliation row is per CLASS: in a split class, one section's confirm must
  // not silence the other's reminders. A section counts as confirmed once it has
  // itself issued that day (a late top-up in a confirmed section stays quiet, as before).
  const issuedSectionIds = reconciledClassIds.size
    ? new Set(
        (
          await HomeworkItem.find({ dateGiven: { $gte: dayStart, $lt: dayEnd }, status: "issued" })
            .select("sectionId")
            .lean()
        ).map((i) => i.sectionId.toString()),
      )
    : new Set<string>();

  const pendingSectionIds = [...sectionClass.entries()]
    .filter(([sectionId, classId]) => !reconciledClassIds.has(classId) || !issuedSectionIds.has(sectionId))
    .map(([sectionId]) => sectionId);
  if (pendingSectionIds.length === 0) return [];

  const sections = await Section.find({ _id: { $in: pendingSectionIds }, active: true })
    .select("nameBn classId classTeacherId homeworkConfirmerId")
    .lean();
  return sections.map((s) => ({
    sectionId: s._id.toString(),
    classId: s.classId.toString(),
    nameBn: s.nameBn,
    classTeacherId: s.classTeacherId ? s.classTeacherId.toString() : null,
    homeworkConfirmerId: s.homeworkConfirmerId ? s.homeworkConfirmerId.toString() : null,
  }));
}
