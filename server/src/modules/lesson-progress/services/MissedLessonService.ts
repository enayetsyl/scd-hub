/**
 * missed-classes (D-#1758) — what an absent child missed, one row per missed class period (date × slot).
 *
 *  - Absent = the whole-day attendance (`dayRecords`), ছুটি = that absence covered by a recorded leave.
 *  - Section and Quran/Arabic groups are those of the ABSENT day. A placement without an enrolment row (today's
 *    pointer) is overruled by a delivery's roster snapshot.
 *  - LESSON = the class note chose lesson-plan sessions; NO_LESSON = a note with none; NO_NOTE = a live routine
 *    period with no note (never on a break, an off day / holiday, an exam day, a paused day, a future day, or
 *    today before the period has ended).
 *
 * The base list is a FIXED number of queries; names and plans are read for the page's rows only, batched.
 * Operational plane (names students and teachers); no corpus path (ADR-005).
 */
import { Types } from "mongoose";
import { callerHasPermission, DAYS_OF_WEEK, type AccessProfile } from "@scd/shared";
import { appNow } from "../../../lib/devClock";
import { dhakaDayKey, dhakaDayStart } from "../../../lib/dhakaDay";
import { pageOf, type Page, type PageArgs } from "../../../lib/paging";
import { loadPausePredicate } from "../../academic-pause/services/AcademicPauseService";
import { dateKeyOf, dateKeysBetween, isValidDateKey, parseDateKey } from "../../attendance/dates";
import { examDayInfoRange, statusOfClasses } from "../../attendance/examDayStatus";
import { ContentArtifact } from "../../content/models/ContentArtifact";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { Class } from "../../foundation/models/Class";
import { Section } from "../../foundation/models/Section";
import { Student } from "../../foundation/models/Student";
import { User } from "../../foundation/models/User";
import { placementSpans, spanOn, type PlacementSpan } from "../../foundation/services/EnrolmentService";
import { periodTimesFor } from "../../guardian/services/GuardianPortalService";
import { movedAliases } from "../../mastery/bank";
import { MasteryOutcome } from "../../mastery/models/MasteryOutcome";
import { buildDayTypeResolver, dayTypeAdmitsTrack } from "../../routine/calendar";
import { isLiveOn, liveWindow } from "../../routine/liveWindow";
import { ClassNote } from "../../routine/models/ClassNote";
import { RoutineSlot } from "../../routine/models/RoutineSlot";
import { RoutineSubstitution } from "../../routine/models/RoutineSubstitution";
import { hhmmToMinutes } from "../../routine/schedule";
import { SubjectGroup } from "../../routine/models/SubjectGroup";
import { membershipTimeline, type MembershipTimeline } from "../../routine/services/GroupMembershipService";
import { LessonDelivery, type ILessonDelivery, type ILessonDeliverySession } from "../models/LessonDelivery";
import { planTeaching, type TeachingPlanShape } from "../planTeaching";
import { LessonProgressError, sessionKey, sessionPlansFor } from "./LessonDeliveryService";
import { deliveredCodes } from "./ObjectiveLessonService";
import { dayRecords } from "./StudentLessonService";

type Auth = AccessProfile & { userId: string; role: string };

export type MissedState = "LESSON" | "NO_LESSON" | "NO_NOTE";

export interface MissedSession {
  key: string;
  chapter: string;
  chapterTitle: string | null;
  anchorWord: string;
  sessionIndex: number;
  sessionOf: number;
  titleBn: string;
  finished: boolean;
  topics: string[];
  objectives: string[];
  /** The same session was also taught on another day when the child was recorded present. */
  presentOtherDay: boolean;
}

export interface MissedClass {
  dateKey: string;
  subject: string;
  groupType: "section" | "subjectgroup";
  groupId: string;
  groupNameBn: string | null;
  periodNumber: number | null;
  teacherName: string | null;
  state: MissedState;
  sessions: MissedSession[];
  noteBn: string | null;
  noneReason: string | null;
  onLeave: boolean;
  /** Internal (not on the wire): the guardian view reads the note's homework and the class level's home guides. */
  noteId: string | null;
  classLevel: number | null;
}

export interface MissedFilter {
  fromKey?: string | null;
  toKey?: string | null;
  /** That one day (any year). */
  dateKey?: string | null;
  subjects?: string[] | null;
  /** Row rule, applied BEFORE paging so `total` counts only what the caller may see. */
  allow?: (row: { groupType: "section" | "subjectgroup"; groupId: string; subject: string }) => boolean;
  today?: Date;
}

const DEFAULT_MISSED_PAGE = 10;

type Base = Omit<MissedClass, "groupNameBn" | "teacherName" | "sessions"> & { teacherId: string | null; marked: ILessonDeliverySession[] };

interface Range {
  from: string;
  to: string;
  today: string;
  now: Date;
}

async function rangeOf(filter: MissedFilter): Promise<Range> {
  const now = filter.today ?? appNow();
  const today = dhakaDayKey(now);
  const given = (v: string | null | undefined): string | null => {
    const key = v?.trim();
    if (!key) return null;
    if (!isValidDateKey(key)) throw new LessonProgressError("তারিখটি ঠিক নয়।");
    return key;
  };
  const day = given(filter.dateKey);
  if (day) return { from: day, to: day, today, now };
  let from = given(filter.fromKey);
  if (!from) {
    const year = await AcademicYear.findOne({ current: true }).select("startDate").lean();
    from = year ? dateKeyOf(new Date(year.startDate)) : `${today.slice(0, 4)}-01-01`;
  }
  return { from, to: given(filter.toKey) ?? today, today, now };
}

const daysOf = (r: Range): string[] => (r.from > r.to ? [] : dateKeysBetween(r.from, r.to, 800));

async function childOf(studentId: string): Promise<{ sectionId: Types.ObjectId }> {
  if (!Types.ObjectId.isValid(studentId)) throw new LessonProgressError("শিক্ষার্থী পাওয়া যায়নি।");
  const st = await Student.findById(studentId).select("sectionId").lean();
  if (!st) throw new LessonProgressError("শিক্ষার্থী পাওয়া যায়নি।");
  return st as unknown as { sectionId: Types.ObjectId };
}

interface Placement {
  spans: PlacementSpan[];
  groups: MembershipTimeline;
}

async function placementOf(studentId: string, range: Range): Promise<Placement> {
  const [spans, groups] = await Promise.all([
    placementSpans({ studentIds: [studentId], includeInactive: true }, { from: range.from, to: range.to }),
    membershipTimeline([studentId]),
  ]);
  return { spans, groups };
}

type NoteRow = {
  _id: Types.ObjectId;
  slotId: Types.ObjectId;
  groupType: "section" | "subjectgroup";
  groupId: Types.ObjectId;
  date: Date;
  subject: string;
  taughtSummaryBn: string;
  publishedBy: Types.ObjectId;
};
type SlotRow = {
  _id: Types.ObjectId;
  groupType: "section" | "subjectgroup";
  groupId: Types.ObjectId;
  dayOfWeek: string;
  periodNumber: number;
  subject: string;
  track: "general" | "quran" | "arabic";
  isBreak?: boolean;
  active: boolean;
  teacherId?: Types.ObjectId;
  effectiveFrom: Date;
  effectiveTo?: Date;
};
type DeliveryRow = Pick<ILessonDelivery, "noteId" | "sectionId" | "dateKey" | "classLevel" | "sessions" | "noneReason" | "rosterStudentIds" | "attendanceUnits">;
const DELIVERY_FIELDS = "noteId sectionId dateKey classLevel sessions noneReason rosterStudentIds attendanceUnits";

/** Every missed class period of the range, unsorted and unnamed. */
async function missedBase(studentId: string, range: Range, placement: Placement): Promise<Base[]> {
  const dayKeys = daysOf(range);
  if (dayKeys.length === 0) return [];
  const sid = new Types.ObjectId(studentId);
  const own = (await LessonDelivery.find({ rosterStudentIds: sid, dateKey: { $gte: range.from, $lte: range.to } })
    .select(DELIVERY_FIELDS)
    .lean()) as unknown as DeliveryRow[];
  const records = await dayRecords(studentId, dayKeys, own);
  const absent = dayKeys.filter((k) => records.get(k)?.absent === true);
  if (absent.length === 0) return [];
  const absentSet = new Set(absent);

  // Without an enrolment row the span is only today's শাখা: a roster snapshot of that day says where the child really was.
  const rosteredIn = new Map<string, Set<string>>();
  for (const d of own) rosteredIn.set(d.dateKey, (rosteredIn.get(d.dateKey) ?? new Set()).add(String(d.sectionId)));
  const where = new Map(
    absent.map((k) => {
      const span = spanOn(placement.spans, k);
      const rostered = span?.fromEnrolment ? undefined : rosteredIn.get(k);
      const sections = rostered ?? new Set(span ? [span.sectionId] : []);
      return [k, { span, sections, groupIds: new Set(placement.groups.allOn(studentId, k).map((g) => g.groupId)) }];
    }),
  );
  const sectionIds = [...new Set([...where.values()].flatMap((w) => [...w.sections]))];
  const groupIds = [...new Set([...where.values()].flatMap((w) => [...w.groupIds]))];
  const units = [
    ...sectionIds.map((id) => ({ groupType: "section" as const, groupId: new Types.ObjectId(id) })),
    ...groupIds.map((id) => ({ groupType: "subjectgroup" as const, groupId: new Types.ObjectId(id) })),
  ];
  const first = parseDateKey(absent[0]);
  const last = parseDateKey(absent[absent.length - 1]);
  const lastEnd = new Date(last.getFullYear(), last.getMonth(), last.getDate(), 23, 59, 59, 999);

  const rosterNotes = own.filter((d) => absentSet.has(d.dateKey)).map((d) => d.noteId);
  const noteOr = [...units, ...(rosterNotes.length ? [{ _id: { $in: rosterNotes } }] : [])];
  const notes = noteOr.length
    ? ((await ClassNote.find({ date: { $gte: first, $lte: lastEnd }, $or: noteOr })
        .select("slotId groupType groupId date subject taughtSummaryBn publishedBy")
        .lean()) as unknown as NoteRow[])
    : [];
  const deliveries = notes.length
    ? ((await LessonDelivery.find({ noteId: { $in: notes.map((n) => n._id) } })
        .select(DELIVERY_FIELDS)
        .lean()) as unknown as DeliveryRow[])
    : [];
  const deliveryOf = new Map(deliveries.map((d) => [String(d.noteId), d]));

  // A note's own slot is read even when it is closed by now.
  const slotOr = [
    ...(notes.length ? [{ _id: { $in: notes.map((n) => n.slotId) } }] : []),
    ...(units.length ? [{ active: true, $or: units }] : []),
  ];
  const slots = slotOr.length ? ((await RoutineSlot.find({ $or: slotOr }).lean()) as unknown as SlotRow[]) : [];
  const slotById = new Map(slots.map((s) => [String(s._id), s]));

  const out: Base[] = [];
  const noted = new Set<string>();
  for (const n of notes) {
    const dateKey = dateKeyOf(new Date(n.date));
    const periodNumber = slotById.get(String(n.slotId))?.periodNumber ?? null;
    noted.add(`${n.slotId}|${dateKey}`);
    noted.add(`${n.groupId}|${periodNumber}|${dateKey}`);
    const at = where.get(dateKey);
    if (!at) continue;
    const groupId = String(n.groupId);
    const delivery = deliveryOf.get(String(n._id));
    const theirs =
      n.groupType === "subjectgroup"
        ? at.groupIds.has(groupId)
        : delivery && at.span && !at.span.fromEnrolment
          ? delivery.rosterStudentIds.some((x) => String(x) === studentId)
          : at.sections.has(groupId);
    if (!theirs) continue;
    const marked = delivery?.sessions ?? [];
    out.push({
      dateKey,
      subject: n.subject,
      groupType: n.groupType,
      groupId,
      periodNumber,
      teacherId: String(n.publishedBy),
      state: marked.length ? "LESSON" : "NO_LESSON",
      marked,
      noteBn: n.taughtSummaryBn,
      noneReason: delivery?.noneReason ?? null,
      onLeave: records.get(dateKey)!.leaveCovered,
      noteId: String(n._id),
      classLevel: delivery?.classLevel ?? null,
    });
  }

  const live = slots.filter((s) => s.active && !s.isBreak);
  if (live.length === 0) return out;
  const [subs, dayTypeOf, isPaused, examOn] = await Promise.all([
    RoutineSubstitution.find({ active: true, slotId: { $in: live.map((s) => s._id) }, date: { $gte: first, $lte: lastEnd } })
      .select("slotId date coverTeacherId")
      .lean(),
    buildDayTypeResolver(first, last),
    loadPausePredicate(absent[0], absent[absent.length - 1]),
    examDayInfoRange(absent[0], absent[absent.length - 1]),
  ]);
  const coverOf = new Map(subs.map((s) => [`${s.slotId}|${dateKeyOf(new Date(s.date))}`, String(s.coverTeacherId)]));
  for (const dateKey of absent) {
    if (dateKey > range.today || isPaused("CLASS_NOTE_CHASE", dateKey)) continue;
    const { span, sections, groupIds: dayGroups } = where.get(dateKey)!;
    if (span && statusOfClasses(examOn(dateKey), [span.classId]) !== "NONE") continue;
    const date = parseDateKey(dateKey);
    const dayType = dayTypeOf(date);
    // Today a period owes a note only once it has ended, by the timetable's own times for the child's class.
    const endedPeriods = dateKey === range.today ? await periodsEnded(span?.classId, date, range.now) : null;
    for (const s of live) {
      const groupId = String(s.groupId);
      if (s.groupType === "section" ? !sections.has(groupId) : !dayGroups.has(groupId)) continue;
      if (s.dayOfWeek !== DAYS_OF_WEEK[date.getDay()] || !isLiveOn(s, date) || !dayTypeAdmitsTrack(dayType, s.track)) continue;
      if (endedPeriods && !endedPeriods.has(s.periodNumber)) continue;
      if (noted.has(`${s._id}|${dateKey}`) || noted.has(`${groupId}|${s.periodNumber}|${dateKey}`)) continue;
      const teacherId = coverOf.get(`${s._id}|${dateKey}`) ?? (s.teacherId ? String(s.teacherId) : null);
      if (!teacherId) continue; // nobody owes this note (the same rule as the note reminders)
      out.push({
        dateKey,
        subject: s.subject,
        groupType: s.groupType,
        groupId,
        periodNumber: s.periodNumber,
        teacherId,
        state: "NO_NOTE",
        marked: [],
        noteBn: null,
        noneReason: null,
        onLeave: records.get(dateKey)!.leaveCovered,
        noteId: null,
        classLevel: null,
      });
    }
  }
  return out;
}

/** The period numbers over by `now`; none when the class or its period times are unknown. */
async function periodsEnded(classId: string | undefined, date: Date, now: Date): Promise<Set<number>> {
  const cls = classId ? await Class.findById(classId).select("level").lean() : null;
  if (!cls) return new Set();
  const minutes = (now.getTime() - dhakaDayStart(now).getTime()) / 60_000;
  const times = await periodTimesFor(cls.level, date);
  return new Set([...times].filter(([, t]) => hhmmToMinutes(t.endHHMM) <= minutes).map(([n]) => n));
}

type PlanDoc = {
  _id: Types.ObjectId;
  address?: { title?: string };
  envelopeJson?: { payload?: { session_plan?: TeachingPlanShape } };
};

/** The page's sessions with chapter title, বিষয়বস্তু, objectives and "was there another day" — all batched. */
async function sessionsOf(studentId: string, rows: Base[]): Promise<MissedSession[][]> {
  const lessonRows = rows.filter((r) => r.marked.length);
  if (lessonRows.length === 0) return rows.map(() => []);
  const marked = lessonRows.flatMap((r) => r.marked.map((s) => ({ row: r, s })));

  const artifactIds = marked.flatMap(({ s }) => (s.artifactId ? [s.artifactId] : []));
  const docs = artifactIds.length
    ? ((await ContentArtifact.find({ _id: { $in: artifactIds } })
        .select({
          address: 1,
          "envelopeJson.payload.session_plan.session_header.must_cover": 1,
          "envelopeJson.payload.session_plan.session_header.objective": 1,
          "envelopeJson.payload.session_plan.spine.must_cover.items": 1,
          "envelopeJson.payload.session_plan.spine.objective.text": 1,
        })
        .lean()) as unknown as PlanDoc[])
    : [];
  const docById = new Map(docs.map((d) => [String(d._id), d]));

  // The current plan only matters for sessions marked without a code snapshot (D-#949).
  const planCodes = new Map<string, Map<string, string[]>>();
  for (const { row, s } of marked) {
    const k = `${row.classLevel}|${row.subject}`;
    if (s.loCodes?.length || planCodes.has(k)) continue;
    planCodes.set(k, new Map((await sessionPlansFor(row.classLevel!, row.subject)).map((p) => [p.key, p.loCodes])));
  }
  const codesOf = (row: Base, s: ILessonDeliverySession) => deliveredCodes(s, planCodes.get(`${row.classLevel}|${row.subject}`) ?? new Map());
  const alias = await movedAliases(marked.flatMap(({ row, s }) => codesOf(row, s)));
  const codes = [...new Set(marked.flatMap(({ row, s }) => codesOf(row, s).map(alias.canon)))];
  const outcomes = codes.length
    ? ((await MasteryOutcome.find({ code: { $in: codes }, status: "LOCKED" })
        .select("code labelBn")
        .lean()) as unknown as Array<{ code: string; labelBn: string }>)
    : [];
  const labels = new Map(outcomes.map((o) => [o.code, o.labelBn]));

  // Was the child present when the same session was taught on another day?
  const taught = (await LessonDelivery.find({
    rosterStudentIds: new Types.ObjectId(studentId),
    subject: { $in: [...new Set(lessonRows.map((r) => r.subject))] },
    "sessions.chapter": { $in: [...new Set(marked.map(({ s }) => s.chapter))] },
  })
    .select("classLevel subject dateKey sessions attendanceUnits")
    .lean()) as unknown as Array<Pick<ILessonDelivery, "classLevel" | "subject" | "dateKey" | "sessions" | "attendanceUnits">>;
  const idOf = (level: number | null, subject: string, s: ILessonDeliverySession) => `${level}|${subject}|${sessionKey(s.chapter, s.sessionIndex)}`;
  const wanted = new Set(marked.map(({ row, s }) => idOf(row.classLevel, row.subject, s)));
  const daysBySession = new Map<string, Set<string>>();
  for (const d of taught) {
    for (const s of d.sessions) {
      const id = idOf(d.classLevel, d.subject, s);
      if (wanted.has(id)) daysBySession.set(id, (daysBySession.get(id) ?? new Set()).add(d.dateKey));
    }
  }
  const otherDays = [...new Set(marked.flatMap(({ row, s }) => [...(daysBySession.get(idOf(row.classLevel, row.subject, s)) ?? [])].filter((d) => d !== row.dateKey)))].sort();
  const records = otherDays.length ? await dayRecords(studentId, otherDays, taught) : new Map<string, { absent: boolean }>();

  return rows.map((row) =>
    row.marked.map((s) => {
      const doc = s.artifactId ? docById.get(String(s.artifactId)) : undefined;
      const teaching = planTeaching(doc?.envelopeJson?.payload?.session_plan);
      const fromCodes = codesOf(row, s).flatMap((c) => labels.get(alias.canon(c)) ?? []);
      return {
        key: sessionKey(s.chapter, s.sessionIndex),
        chapter: s.chapter,
        chapterTitle: doc?.address?.title?.trim() || null,
        anchorWord: s.anchorWord ?? "",
        sessionIndex: s.sessionIndex,
        sessionOf: s.sessionOf,
        titleBn: s.titleBn,
        finished: s.finished,
        topics: teaching.topicsBn,
        objectives: [...new Set([...(teaching.objectiveBn ? [teaching.objectiveBn] : []), ...fromCodes])],
        presentOtherDay: [...(daysBySession.get(idOf(row.classLevel, row.subject, s)) ?? [])].some(
          (d) => d !== row.dateKey && records.get(d)?.absent === false,
        ),
      };
    }),
  );
}

/** Names and plan text for the page's rows only. */
async function named(studentId: string, rows: Base[]): Promise<MissedClass[]> {
  const groupIds = [...new Set(rows.filter((r) => r.groupType === "subjectgroup").map((r) => r.groupId))];
  const teacherIds = [...new Set(rows.flatMap((r) => (r.teacherId ? [r.teacherId] : [])))];
  const [groups, teachers, sessions] = await Promise.all([
    groupIds.length ? SubjectGroup.find({ _id: { $in: groupIds } }).select("nameBn").lean() : Promise.resolve([]),
    teacherIds.length ? User.find({ _id: { $in: teacherIds } }).select("name").lean() : Promise.resolve([]),
    sessionsOf(studentId, rows),
  ]);
  const groupName = new Map(groups.map((g) => [String(g._id), g.nameBn as string]));
  const teacherName = new Map(teachers.map((u) => [String(u._id), u.name as string]));
  return rows.map(({ teacherId, marked: _marked, ...row }, i) => ({
    ...row,
    groupNameBn: row.groupType === "subjectgroup" ? (groupName.get(row.groupId) ?? null) : null,
    teacherName: teacherId ? (teacherName.get(teacherId) ?? null) : null,
    sessions: sessions[i],
  }));
}

/** A page plus every subject the reader may see a missed class of (whatever the subject filter), for the subject chips. */
export type MissedPage = Page<MissedClass> & { subjects: string[] };

async function pageFor(studentId: string, range: Range, placement: Placement, filter: MissedFilter, args: PageArgs): Promise<MissedPage> {
  const subjects = filter.subjects?.filter(Boolean);
  const visible = (await missedBase(studentId, range, placement)).filter((r) => !filter.allow || filter.allow(r));
  const rows = visible
    .filter((r) => !subjects?.length || subjects.includes(r.subject))
    // Newest day first, then the day's periods in order.
    .sort(
      (a, b) =>
        b.dateKey.localeCompare(a.dateKey) ||
        (a.periodNumber ?? 999) - (b.periodNumber ?? 999) ||
        a.subject.localeCompare(b.subject) ||
        a.groupId.localeCompare(b.groupId),
    );
  const page = pageOf(rows, args, DEFAULT_MISSED_PAGE);
  return { ...page, rows: await named(studentId, page.rows), subjects: [...new Set(visible.map((r) => r.subject))].sort() };
}

/** The missed classes of one child. No gate: the caller's (`studentMissedClassesPage`, the guardian link). */
export async function missedClassesPage(studentId: string, filter: MissedFilter = {}, args: PageArgs = {}): Promise<MissedPage> {
  await childOf(studentId);
  const range = await rangeOf(filter);
  return pageFor(studentId, range, await placementOf(studentId, range), filter, args);
}

export interface StaffMissedArgs extends PageArgs {
  /** A past academic year's window (the profile's year picker); default = the current year to date. */
  fromKey?: string | null;
  toKey?: string | null;
  dateKey?: string | null;
  subject?: string | null;
  today?: Date;
}

/**
 * The staff view: `view_all` and the child's current class teacher see every row; others only the rows of a শাখা they
 * are class teacher of, or a subject the routine gives them (there, or in the child's current শাখা). A caller with no
 * tie to the child at all is refused.
 */
export async function studentMissedClassesPage(
  studentId: string,
  args: StaffMissedArgs,
  auth: Auth,
): Promise<MissedPage & { narrowed: boolean }> {
  const child = await childOf(studentId);
  const filter: MissedFilter = { fromKey: args.fromKey, toKey: args.toKey, dateKey: args.dateKey, subjects: args.subject ? [args.subject] : null, today: args.today };
  const range = await rangeOf(filter);
  const placement = await placementOf(studentId, range);
  const everything = async () => ({ ...(await pageFor(studentId, range, placement, filter, args)), narrowed: false });
  if (callerHasPermission(auth, "lesson_progress:view_all")) return everything();

  const current = String(child.sectionId);
  const [classSections, slots] = await Promise.all([
    Section.find({ classTeacherId: new Types.ObjectId(auth.userId) }).select("_id").lean(),
    RoutineSlot.find({ teacherId: new Types.ObjectId(auth.userId), active: true, isBreak: { $ne: true }, ...liveWindow(args.today ?? appNow()) })
      .select("groupType groupId subject")
      .lean(),
  ]);
  const classTeacherOf = new Set(classSections.map((s) => String(s._id)));
  if (classTeacherOf.has(current)) return everything();

  const childUnits = new Set([
    current,
    ...placement.spans.map((s) => s.sectionId),
    ...daysOf(range).flatMap((k) => placement.groups.allOn(studentId, k).map((g) => g.groupId)),
  ]);
  if (![...childUnits].some((id) => classTeacherOf.has(id) || slots.some((s) => String(s.groupId) === id))) {
    throw new LessonProgressError("এই শিক্ষার্থীর পাঠের তথ্য দেখার অনুমতি আপনার নেই।");
  }
  const taught = new Set(slots.map((s) => `${s.groupType}|${s.groupId}|${s.subject}`));
  const currentSubjects = new Set(slots.filter((s) => s.groupType === "section" && String(s.groupId) === current).map((s) => String(s.subject)));
  let narrowed = false;
  const page = await pageFor(
    studentId,
    range,
    placement,
    {
      ...filter,
      allow: (row) => {
        const ok =
          (row.groupType === "section" && (classTeacherOf.has(row.groupId) || currentSubjects.has(row.subject))) ||
          taught.has(`${row.groupType}|${row.groupId}|${row.subject}`);
        if (!ok) narrowed = true;
        return ok;
      },
    },
    args,
  );
  return { ...page, narrowed };
}
