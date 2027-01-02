/**
 * Lesson-plan progress LP-2 (docs/prd-lesson-progress.md §3, D-#824/#826) — read-only views built
 * from the `LessonDelivery` rows LP-1 writes.
 *
 *  - `sectionTracker` — one শাখা × subject in book order: finished / started / skipped / not yet.
 *  - `progressRows` — one summary row per শাখা × subject (the Office overview, a teacher's list):
 *    finished of total, pace over the last 4 weeks, projected finish, lag behind the parallel
 *    শাখা of the same class level, notes published without an answer since marking began.
 *
 * Shows; never acts (D-#824 — corrective action is an owner decision for later).
 */
import { Types } from "mongoose";
import { callerHasPermission, LESSON_NONE_REASONS, type AccessProfile, type LessonNoneReason } from "@scd/shared";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { Class } from "../../foundation/models/Class";
import { Section } from "../../foundation/models/Section";
import { SectionMerge } from "../../foundation/models/SectionMerge";
import { User } from "../../foundation/models/User";
import { Student } from "../../foundation/models/Student";
import { StudentLeaveApplication } from "../../attendance/models/StudentLeaveApplication";
import { applicationCovers } from "../../attendance/services/LeaveApplicationService";
import { personName } from "../../../lib/personName";
import { pageOf, type Page, type PageArgs } from "../../../lib/paging";
import { ContentArtifact } from "../../content/models/ContentArtifact";
import { ClassNote } from "../../routine/models/ClassNote";
import { RoutineSlot } from "../../routine/models/RoutineSlot";
import { liveWindow } from "../../routine/liveWindow";
import { teachesSectionSubject } from "../../trackers/subjectTeacher";
import { dateKeyOf, parseDateKey } from "../../attendance/dates";
import { LessonDelivery, type ILessonDelivery } from "../models/LessonDelivery";
import { LessonProgressError, sessionKey, sessionPlansFor, type PlanSession } from "./LessonDeliveryService";
import { absencesByNote } from "../presence";
import { catchupsFor, openCatchupCounts } from "./LessonCatchupService";
import { NO_TARGET_READ, loadPaceEnv, resolveTermRead, type TargetRead } from "./SyllabusTargetService";

export type Auth = AccessProfile & { userId: string; role: string };

export type SessionStatus = "FINISHED" | "STARTED" | "SKIPPED" | "NOT_YET";

export interface TrackerSession extends PlanSession {
  status: SessionStatus;
  finishedOn: string[];
  startedOn: string[];
  teacherNames: string[];
  /** LP-4 (D-#827): roster students absent on at least one day this session was taught. */
  absentCount: number;
  /** False when some teaching day had no attendance taken (the count is then a floor). */
  attendanceComplete: boolean;
}

export interface ProgressSummary {
  total: number;
  finished: number;
  pct: number;
  /** Sessions first finished in the last 28 days. */
  finishedLast4Weeks: number;
  /** finishedLast4Weeks ÷ 4, one decimal. */
  pacePerWeek: number;
  /** today + remaining ÷ pace; null when nothing was finished in 4 weeks (or nothing remains). */
  projectedFinishKey: string | null;
  lastFinishedKey: string | null;
  daysSinceLastFinished: number | null;
  skipped: number;
  reasons: Record<LessonNoneReason, number>;
  /** Notes of this শাখা × subject since its first mark, with no answer (older app build, or skipped). */
  unansweredNotes: number;
}

export interface ProgressRow extends ProgressSummary {
  /** AL-11: the year being read has at least one target — with none, the screens hide the on-track line altogether. */
  yearHasTargets: boolean;
  /** AL-11 (D-#1675): the on-track read against the class × subject's term target (NO_TARGET with none). */
  targetState: TargetRead["state"];
  targetTerm: TargetRead["term"];
  targetDate: string | null;
  targetSessions: number;
  expectedByToday: number;
  behindBy: number;
  /** Null when the শাখা has no routine period for the subject (no honest weeks figure). */
  weeksBehind: number | null;
  sectionId: string;
  classLevel: number;
  classNameBn: string;
  sectionNameBn: string;
  subject: string;
  /** Sessions behind the furthest parallel শাখা of the same class level × subject (0 = leading / alone). */
  lagSessions: number;
  /** LP-4 (D-#827): catch-up tasks raised on this শাখা × subject that are not done yet. */
  openCatchups: number;
}

export interface CatchupView {
  id: string;
  taskId: string;
  titleBn: string;
  assigneeName: string;
  dueKey: string;
  /** TODO | DOING | DONE | CANCELLED */
  status: string;
  blockedReason: string | null;
  createdAt: string;
  snapshot: { finished: number; total: number; lagSessions: number; skipped: number };
}

export interface SectionTracker {
  row: ProgressRow;
  sessions: TrackerSession[];
  catchups: CatchupView[];
}

const DAY = 24 * 3600 * 1000;

function daysBetween(fromKey: string, toKey: string): number {
  return Math.round((parseDateKey(toKey).getTime() - parseDateKey(fromKey).getTime()) / DAY);
}

function addDays(key: string, days: number): string {
  return dateKeyOf(new Date(parseDateKey(key).getTime() + days * DAY));
}

type DeliveryLite = Pick<ILessonDelivery, "noteId" | "dateKey" | "sessions" | "noneReason" | "teacherId">;

/** Per-session state from one শাখা × subject's deliveries (date order). Pure. */
export function sessionStates(
  plan: PlanSession[],
  deliveries: DeliveryLite[],
): Array<{ key: string; status: SessionStatus; finishedOn: string[]; startedOn: string[]; teacherIds: string[] }> {
  const by = new Map<string, { finishedOn: string[]; startedOn: string[]; teacherIds: Set<string> }>();
  for (const d of [...deliveries].sort((a, b) => a.dateKey.localeCompare(b.dateKey))) {
    for (const s of d.sessions) {
      const k = sessionKey(s.chapter, s.sessionIndex);
      const st = by.get(k) ?? { finishedOn: [], startedOn: [], teacherIds: new Set<string>() };
      (s.finished ? st.finishedOn : st.startedOn).push(d.dateKey);
      st.teacherIds.add(String(d.teacherId));
      by.set(k, st);
    }
  }
  // The furthest finished session in book order: anything unfinished before it was skipped.
  let lastFinishedIdx = -1;
  plan.forEach((p, i) => {
    if ((by.get(p.key)?.finishedOn.length ?? 0) > 0) lastFinishedIdx = i;
  });
  return plan.map((p, i) => {
    const st = by.get(p.key);
    const finished = (st?.finishedOn.length ?? 0) > 0;
    const started = (st?.startedOn.length ?? 0) > 0;
    const status: SessionStatus = finished ? "FINISHED" : i < lastFinishedIdx ? "SKIPPED" : started ? "STARTED" : "NOT_YET";
    return { key: p.key, status, finishedOn: st?.finishedOn ?? [], startedOn: st?.startedOn ?? [], teacherIds: [...(st?.teacherIds ?? [])] };
  });
}

/** The summary numbers for one শাখা × subject. Pure. */
export function summarize(
  plan: PlanSession[],
  deliveries: DeliveryLite[],
  noteIdsSinceFirstMark: string[],
  todayKey: string,
): ProgressSummary {
  const states = sessionStates(plan, deliveries);
  const finished = states.filter((s) => s.status === "FINISHED");
  const firstFinish = finished.map((s) => [...s.finishedOn].sort()[0]);
  const windowStart = addDays(todayKey, -27);
  const finishedLast4Weeks = firstFinish.filter((k) => k >= windowStart && k <= todayKey).length;
  const pacePerWeek = Math.round((finishedLast4Weeks / 4) * 10) / 10;
  const remaining = plan.length - finished.length;
  const projectedFinishKey =
    remaining > 0 && finishedLast4Weeks > 0 ? addDays(todayKey, Math.ceil((remaining / finishedLast4Weeks) * 28)) : null;
  const allFinishDates = finished.flatMap((s) => s.finishedOn).sort();
  const lastFinishedKey = allFinishDates.length ? allFinishDates[allFinishDates.length - 1] : null;
  const reasons = Object.fromEntries(LESSON_NONE_REASONS.map((r) => [r, 0])) as Record<LessonNoneReason, number>;
  for (const d of deliveries) if (d.sessions.length === 0 && d.noneReason) reasons[d.noneReason] += 1;
  const answered = new Set(deliveries.map((d) => String(d.noteId)));
  return {
    total: plan.length,
    finished: finished.length,
    pct: plan.length ? Math.round((finished.length / plan.length) * 100) : 0,
    finishedLast4Weeks,
    pacePerWeek,
    projectedFinishKey,
    lastFinishedKey,
    daysSinceLastFinished: lastFinishedKey ? daysBetween(lastFinishedKey, todayKey) : null,
    skipped: states.filter((s) => s.status === "SKIPPED").length,
    reasons,
    unansweredNotes: noteIdsSinceFirstMark.filter((id) => !answered.has(id)).length,
  };
}

interface Pair {
  sectionId: string;
  subject: string;
}

export interface SectionInfo {
  /** The year of the section's class — a target read only applies when it is the year the targets are read for. */
  academicYearId: string;
  classId: string;
  sectionId: string;
  classLevel: number;
  classNameBn: string;
  sectionNameBn: string;
}

/** Active sections of the current academic year at class levels 1–5 (where session plans exist). */
export async function currentSections(): Promise<Map<string, SectionInfo>> {
  const year = await AcademicYear.findOne({ current: true }).select("_id").lean();
  if (!year) return new Map();
  const classes = (await Class.find({ academicYearId: year._id, active: { $ne: false }, level: { $gte: 1, $lte: 5 } })
    .select("level nameBn")
    .lean()) as unknown as Array<{ _id: Types.ObjectId; level: number; nameBn: string }>;
  const byClass = new Map(classes.map((c) => [String(c._id), c]));
  const sections = (await Section.find({ classId: { $in: classes.map((c) => c._id) }, active: { $ne: false } })
    .select("classId nameBn")
    .lean()) as unknown as Array<{ _id: Types.ObjectId; classId: Types.ObjectId; nameBn: string }>;
  const out = new Map<string, SectionInfo>();
  for (const s of sections) {
    const c = byClass.get(String(s.classId));
    if (c) out.set(String(s._id), { academicYearId: String(year._id), sectionId: String(s._id), classId: String(c._id), classLevel: c.level, classNameBn: c.nameBn, sectionNameBn: s.nameBn });
  }
  return out;
}

/** Which (class level, subject) pairs have session plans at all. */
export async function planSubjectsByLevel(): Promise<Map<number, Set<string>>> {
  const rows = (await ContentArtifact.aggregate([
    { $match: { docType: "session_plan", current: true, retiredAt: null } },
    { $group: { _id: { c: "$classLevel", s: "$subject" } } },
  ])) as Array<{ _id: { c: number; s: string } }>;
  const out = new Map<number, Set<string>>();
  for (const r of rows) {
    const set = out.get(r._id.c) ?? new Set<string>();
    set.add(r._id.s);
    out.set(r._id.c, set);
  }
  return out;
}

/** Every শাখা × subject that has plans AND a live routine slot today (the school's real pairs). */
async function schoolPairs(sections: Map<string, SectionInfo>, today: Date): Promise<Pair[]> {
  const planSubjects = await planSubjectsByLevel();
  const slots = (await RoutineSlot.find({
    groupType: "section",
    groupId: { $in: [...sections.keys()].map((id) => new Types.ObjectId(id)) },
    active: true,
    isBreak: { $ne: true },
    ...liveWindow(today),
  })
    .select("groupId subject")
    .lean()) as unknown as Array<{ groupId: Types.ObjectId; subject: string }>;
  const seen = new Set<string>();
  const out: Pair[] = [];
  for (const s of slots) {
    const info = sections.get(String(s.groupId));
    if (!info || !planSubjects.get(info.classLevel)?.has(s.subject)) continue;
    const k = `${s.groupId}|${s.subject}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ sectionId: String(s.groupId), subject: s.subject });
  }
  return out;
}

/**
 * Summary rows for the given pairs, with the lag computed across EVERY parallel শাখা of the same
 * class level × subject (not only the requested ones — a teacher's own row still knows the leader).
 */
async function rowsFor(pairs: Pair[], sections: Map<string, SectionInfo>, allPairs: Pair[], todayKey: string): Promise<ProgressRow[]> {
  const needed = new Map<string, Pair>();
  const peerKey = (p: Pair) => `${sections.get(p.sectionId)?.classLevel}|${p.subject}`;
  const wantedPeers = new Set(pairs.map(peerKey));
  for (const p of allPairs) if (wantedPeers.has(peerKey(p))) needed.set(`${p.sectionId}|${p.subject}`, p);
  for (const p of pairs) needed.set(`${p.sectionId}|${p.subject}`, p);
  const list = [...needed.values()];
  if (list.length === 0) return [];

  // AL-11 / PRD §3.7: a COMBINED শাখা (active SectionMerge) also reads the deliveries of its source শাখা, so the
  // sessions its children's earlier classes finished count for it.
  const mergeSources = await mergeSourcesOf(list.map((p) => p.sectionId));
  const ownersOf = new Map<string, string[]>(); // source শাখা -> the combined শাখা that read it
  for (const [combined, srcs] of mergeSources) for (const src of srcs) ownersOf.set(src, [...(ownersOf.get(src) ?? []), combined]);
  const deliveries = (await LessonDelivery.find({
    $or: list.flatMap((p) => [p.sectionId, ...(mergeSources.get(p.sectionId) ?? [])].map((id) => ({ sectionId: new Types.ObjectId(id), subject: p.subject }))),
  })
    .select("noteId sectionId subject dateKey sessions noneReason teacherId")
    .lean()) as unknown as Array<DeliveryLite & { sectionId: Types.ObjectId; subject: string }>;
  const byPair = new Map<string, typeof deliveries>();
  for (const d of deliveries) {
    for (const id of [String(d.sectionId), ...(ownersOf.get(String(d.sectionId)) ?? [])]) {
      const k = `${id}|${d.subject}`;
      byPair.set(k, [...(byPair.get(k) ?? []), d]);
    }
  }

  // Notes since each pair's first mark (the unanswered count only starts when marking did).
  const firstMark = new Map<string, string>();
  for (const [k, ds] of byPair) firstMark.set(k, ds.map((d) => d.dateKey).sort()[0]);
  const notes = firstMark.size
    ? ((await ClassNote.find({
        $or: [...firstMark.entries()].map(([k, from]) => {
          const [sectionId, subject] = k.split("|");
          return { groupType: "section", groupId: new Types.ObjectId(sectionId), subject, date: { $gte: parseDateKey(from) } };
        }),
      })
        .select("_id groupId subject")
        .lean()) as unknown as Array<{ _id: Types.ObjectId; groupId: Types.ObjectId; subject: string }>)
    : [];
  const notesByPair = new Map<string, string[]>();
  for (const n of notes) {
    const k = `${n.groupId}|${n.subject}`;
    notesByPair.set(k, [...(notesByPair.get(k) ?? []), String(n._id)]);
  }

  // AL-11: the term calendar once per call + each শাখা's routine periods per week for the subject.
  const paceEnv = await loadPaceEnv();
  const perWeek = new Map<string, number>();
  for (const sl of (paceEnv && paceEnv.targets.size > 0 ? await RoutineSlot.find({
    groupType: "section",
    groupId: { $in: list.map((p) => new Types.ObjectId(p.sectionId)) },
    active: true,
    isBreak: { $ne: true },
    ...liveWindow(parseDateKey(todayKey)),
  })
    .select("groupId subject")
    .lean() : []) as unknown as Array<{ groupId: Types.ObjectId; subject: string }>) {
    const slotKey = `${sl.groupId}|${sl.subject}`;
    perWeek.set(slotKey, (perWeek.get(slotKey) ?? 0) + 1);
  }

  const plans = new Map<string, PlanSession[]>();
  const rows: ProgressRow[] = [];
  for (const p of list) {
    const info = sections.get(p.sectionId);
    if (!info) continue;
    const planKey = `${info.classLevel}|${p.subject}`;
    if (!plans.has(planKey)) plans.set(planKey, await sessionPlansFor(info.classLevel, p.subject));
    const k = `${p.sectionId}|${p.subject}`;
    const summary = summarize(plans.get(planKey)!, byPair.get(k) ?? [], notesByPair.get(k) ?? [], todayKey);
    const read =
      info.classLevel >= 1 && info.classLevel <= 5 && paceEnv && info.academicYearId === paceEnv.yearId
        ? resolveTermRead(paceEnv, {
            academicYearId: info.academicYearId,
            classId: info.classId,
            classLevel: info.classLevel,
            subject: p.subject,
            plan: plans.get(planKey)!,
            finished: summary.finished,
            periodsPerWeek: perWeek.get(k) ?? 0,
            todayKey,
          })
        : NO_TARGET_READ;
    rows.push({
      ...info,
      subject: p.subject,
      lagSessions: 0,
      openCatchups: 0,
      yearHasTargets: !!paceEnv && paceEnv.targets.size > 0 && info.academicYearId === paceEnv.yearId,
      targetState: read.state,
      targetTerm: read.term,
      targetDate: read.targetDate,
      targetSessions: read.targetSessions,
      expectedByToday: read.expectedByToday,
      behindBy: read.behindBy,
      weeksBehind: read.weeksBehind,
      ...summary,
    });
  }
  const lead = new Map<string, number>();
  for (const r of rows) {
    const k = `${r.classLevel}|${r.subject}`;
    lead.set(k, Math.max(lead.get(k) ?? 0, r.finished));
  }
  for (const r of rows) r.lagSessions = (lead.get(`${r.classLevel}|${r.subject}`) ?? 0) - r.finished;
  const open = await openCatchupCounts(rows.map((r) => ({ sectionId: r.sectionId, subject: r.subject })));
  for (const r of rows) r.openCatchups = open.get(`${r.sectionId}|${r.subject}`) ?? 0;
  const asked = new Set(pairs.map((p) => `${p.sectionId}|${p.subject}`));
  return rows
    .filter((r) => asked.has(`${r.sectionId}|${r.subject}`))
    .sort((a, b) => b.lagSessions - a.lagSessions || a.classLevel - b.classLevel || a.sectionNameBn.localeCompare(b.sectionNameBn) || a.subject.localeCompare(b.subject));
}

/** The Office overview (`lesson_progress:view_all`), optionally narrowed to a class level / subject. */
export async function progressOverview(filter: { classLevel?: number | null; subject?: string | null }, today = new Date()): Promise<ProgressRow[]> {
  const sections = await currentSections();
  const all = await schoolPairs(sections, today);
  const pairs = all.filter(
    (p) => (filter.classLevel == null || sections.get(p.sectionId)?.classLevel === filter.classLevel) && (!filter.subject || p.subject === filter.subject),
  );
  return rowsFor(pairs, sections, all, dateKeyOf(today));
}

/** A teacher's own rows: the শাখা × subjects the routine gives them, plus every plan subject of their class-teacher শাখা. */
export async function myProgressRows(auth: Auth, today = new Date()): Promise<ProgressRow[]> {
  const sections = await currentSections();
  const all = await schoolPairs(sections, today);
  const mine = (await RoutineSlot.find({ groupType: "section", teacherId: new Types.ObjectId(auth.userId), active: true,
    isBreak: { $ne: true }, ...liveWindow(today) })
    .select("groupId subject")
    .lean()) as unknown as Array<{ groupId: Types.ObjectId; subject: string }>;
  const ownKeys = new Set(mine.map((s) => `${s.groupId}|${s.subject}`));
  const ctSections = new Set(
    ((await Section.find({ classTeacherId: new Types.ObjectId(auth.userId), active: true }).select("_id").lean()) as unknown as Array<{ _id: Types.ObjectId }>).map((s) =>
      String(s._id),
    ),
  );
  const pairs = all.filter((p) => ownKeys.has(`${p.sectionId}|${p.subject}`) || ctSections.has(p.sectionId));
  return rowsFor(pairs, sections, all, dateKeyOf(today));
}

/** Row rule (D-#826): view_all, or the routine gives the caller this শাখা × subject, or they are its class teacher. */
export async function assertMayViewSection(auth: Auth, sectionId: string, subject: string): Promise<void> {
  if (callerHasPermission(auth, "lesson_progress:view_all")) return;
  if (await teachesSectionSubject(auth.userId, sectionId, subject)) return;
  const sec = await Section.findById(sectionId).select("classTeacherId").lean();
  if (sec?.classTeacherId && String(sec.classTeacherId) === auth.userId) return;
  throw new LessonProgressError("এই শাখা ও বিষয়ের অগ্রগতি দেখার অনুমতি আপনার নেই।");
}

/** combined শাখা id -> its source শাখা ids, for the active merges among `ids`. */
async function mergeSourcesOf(ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  const merges = (await SectionMerge.find({ status: "active", combinedSectionId: { $in: ids.map((id) => new Types.ObjectId(id)) } })
    .select("combinedSectionId sourceSectionIds")
    .lean()) as unknown as Array<{ combinedSectionId: Types.ObjectId; sourceSectionIds: Types.ObjectId[] }>;
  for (const m of merges) out.set(String(m.combinedSectionId), m.sourceSectionIds.map(String));
  return out;
}

/** What the tracker reads for one শাখা × subject: its own marks and, when combined, its source শাখা's. */
async function trackerDeliveries(sectionId: string, subject: string) {
  const srcIds = (await mergeSourcesOf([sectionId])).get(sectionId) ?? [];
  return (await LessonDelivery.find({ sectionId: { $in: [sectionId, ...srcIds].map((id) => new Types.ObjectId(id)) }, subject })
    .select("noteId dateKey sessions noneReason teacherId rosterStudentIds attendanceUnits")
    .lean()) as unknown as Array<DeliveryLite & { rosterStudentIds: Types.ObjectId[]; attendanceUnits?: string[] }>;
}

export interface SessionAbsentee {
  studentId: string;
  name: string;
  /** Days of this session the child was listed absent, oldest first; `leaveOn` = those covered by a recorded leave. */
  absentOn: string[];
  leaveOn: string[];
  /** Recorded present on another day this session was taught. */
  presentOtherDay: boolean;
}

/** Who is behind one session's `absentCount` (D-#1758): the same deliveries, so `total` equals it. */
export async function sessionAbsenteesPage(
  sectionId: string,
  subject: string,
  key: string,
  args: PageArgs,
  auth: Auth,
): Promise<Page<SessionAbsentee>> {
  if (!Types.ObjectId.isValid(sectionId)) throw new LessonProgressError("শাখা পাওয়া যায়নি।");
  await assertMayViewSection(auth, sectionId, subject);
  const deliveries = (await trackerDeliveries(sectionId, subject)).filter((d) => d.sessions.some((s) => sessionKey(s.chapter, s.sessionIndex) === key));
  const absences = await absencesByNote(deliveries);
  const absentOn = new Map<string, Set<string>>();
  const presentOn = new Map<string, Set<string>>();
  for (const d of deliveries) {
    const a = absences.get(String(d.noteId))!;
    for (const id of a.absent) absentOn.set(id, (absentOn.get(id) ?? new Set()).add(d.dateKey));
    if (!a.recorded) continue;
    for (const id of d.rosterStudentIds.map(String)) if (!a.absent.has(id)) presentOn.set(id, (presentOn.get(id) ?? new Set()).add(d.dateKey));
  }
  const ids = [...absentOn.keys()];
  if (ids.length === 0) return pageOf([], args);
  const students = (await Student.find({ _id: { $in: ids } }).select("name nameBn").lean()) as unknown as Array<{ _id: Types.ObjectId; name?: string; nameBn?: string }>;
  const names = new Map(students.map((s) => [String(s._id), personName(s)]));
  const page = pageOf(
    ids.map((id) => ({ studentId: id, name: names.get(id) ?? "" })).sort((a, b) => a.name.localeCompare(b.name) || a.studentId.localeCompare(b.studentId)),
    args,
  );
  const apps = page.rows.length
    ? await StudentLeaveApplication.find({ studentId: { $in: page.rows.map((r) => new Types.ObjectId(r.studentId)) } }).lean()
    : [];
  return {
    ...page,
    rows: page.rows.map((r) => {
      const days = [...absentOn.get(r.studentId)!].sort();
      return {
        ...r,
        absentOn: days,
        leaveOn: days.filter((k) => applicationCovers(apps as never, r.studentId, k)),
        presentOtherDay: [...(presentOn.get(r.studentId) ?? [])].some((k) => !days.includes(k)),
      };
    }),
  };
}

/** One শাখা × subject in book order, with its summary row. */
export async function sectionTracker(sectionId: string, subject: string, auth: Auth, today = new Date()): Promise<SectionTracker> {
  if (!Types.ObjectId.isValid(sectionId)) throw new LessonProgressError("শাখা পাওয়া যায়নি।");
  await assertMayViewSection(auth, sectionId, subject);
  const sections = await currentSections();
  let info = sections.get(sectionId);
  if (!info) {
    // A section outside the current year (or deactivated) still reads its own history.
    const sec = await Section.findById(sectionId).select("classId nameBn").lean();
    const cls = sec ? await Class.findById(sec.classId).select("level nameBn academicYearId").lean() : null;
    if (!sec || !cls) throw new LessonProgressError("শাখা পাওয়া যায়নি।");
    info = { academicYearId: String(cls.academicYearId), sectionId, classId: String(sec.classId), classLevel: cls.level as number, classNameBn: cls.nameBn as string, sectionNameBn: sec.nameBn as string };
    sections.set(sectionId, info);
  }
  const all = await schoolPairs(sections, today);
  const pair = { sectionId, subject };
  const [row] = await rowsFor([pair], sections, [...all, pair], dateKeyOf(today));
  const plan = await sessionPlansFor(info.classLevel, subject);
  const deliveries = await trackerDeliveries(sectionId, subject);
  const states = sessionStates(plan, deliveries);
  const absences = await absencesByNote(deliveries);
  const absentBySession = new Map<string, { ids: Set<string>; complete: boolean }>();
  for (const d of deliveries) {
    const a = absences.get(String(d.noteId));
    for (const s of d.sessions) {
      const k = sessionKey(s.chapter, s.sessionIndex);
      const cur = absentBySession.get(k) ?? { ids: new Set<string>(), complete: true };
      for (const id of a?.absent ?? []) cur.ids.add(id);
      cur.complete = cur.complete && (a?.recorded ?? false);
      absentBySession.set(k, cur);
    }
  }
  const teacherIds = [...new Set(states.flatMap((s) => s.teacherIds))];
  const names = new Map(
    ((await User.find({ _id: { $in: teacherIds.map((id) => new Types.ObjectId(id)) } }).select("name").lean()) as unknown as Array<{ _id: Types.ObjectId; name: string }>).map(
      (u) => [String(u._id), u.name],
    ),
  );
  return {
    row,
    sessions: plan.map((p, i) => ({
      ...p,
      status: states[i].status,
      finishedOn: states[i].finishedOn,
      startedOn: states[i].startedOn,
      teacherNames: states[i].teacherIds.map((id) => names.get(id) ?? ""),
      absentCount: absentBySession.get(p.key)?.ids.size ?? 0,
      attendanceComplete: absentBySession.get(p.key)?.complete ?? true,
    })),
    catchups: await catchupsFor(sectionId, subject),
  };
}
