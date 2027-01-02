/**
 * Exam seat plan (EF-1, D-#1690) — which student sits where on each exam day.
 *
 *   importExamSeatPlans   — exam_routine:manage: load the days of the seat-plan JSON (the
 *                           artifact shape), resolve every seat's student and every staff
 *                           name, save as UNPUBLISHED plans, return a report of what did not match.
 *   swapSeats / setRoomInvigilator / setSupport — exam_routine:manage: hand edits.
 *   publishExamSeatPlan   — exam_routine:manage: makes the plan visible to the invigilators,
 *                           support teachers and the families of seated students, and tells them once.
 *   examSeatPlans / examSeatPlan — manage: list / one day with envelopes and neighbour flags.
 *   myExamSeatDuties      — view: the caller's rooms and support days from PUBLISHED plans.
 *   guardianExamSeats     — guardian plane: only the caller's own linked child, only published.
 *
 * A seat's paper label (class + the routine subject of that date, or the Arabic book) is derived
 * live, never stored. Unpublished plans are invisible to everyone but the managers.
 */
import { Types } from "mongoose";
import { callerHasPermission, ROUTINE_SUBJECT_LABELS_BN } from "@scd/shared";
import type { AppContext } from "../../../context";
import { bnNum } from "../../../lib/bnNum";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { personName } from "../../../lib/personName";
import { assertGuardianOfStudent } from "../../../middleware/authz";
import { Class } from "../../foundation/models/Class";
import { Section } from "../../foundation/models/Section";
import { Guardian } from "../../foundation/models/Guardian";
import { GuardianLink } from "../../foundation/models/GuardianLink";
import { Student } from "../../foundation/models/Student";
import { User } from "../../foundation/models/User";
import { SubjectGroup } from "../../routine/models/SubjectGroup";
import { membershipOn } from "../../routine/services/GroupMembershipService";
import { writeAudit } from "../../platform/services/AuditService";
import { emitExamSeatDayNotice, emitExamSeatPlanComment, emitExamSeatPlanPublished } from "../../notifications/services/emitters";
import { Exam } from "../models/Exam";
import { ExamRoutine, type IExamRoutineSlot } from "../models/ExamRoutine";
import { ExamSeatPlan, type IExamSeatPlan, type ISeatRoom, type SeatLayout, type SeatSide } from "../models/ExamSeatPlan";

export class ExamSeatPlanError extends Error {}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const HEX24 = /^[0-9a-f]{24}$/i;
const DUTY_ROLES = ["TEACHER", "PRINCIPAL", "OFFICE"];

const oid = (id: string) => {
  if (!Types.ObjectId.isValid(id)) throw new ExamSeatPlanError("ভুল আইডি।");
  return new Types.ObjectId(id);
};

function must(ctx: AppContext, perm: "exam_routine:manage" | "exam_routine:view") {
  if (!ctx.auth || !callerHasPermission(ctx.auth, perm)) throw new ExamSeatPlanError("এই কাজের অনুমতি আপনার নেই।");
  return ctx.auth;
}

// --------------------------------------------------------------------------- shapes

export interface SeatShape {
  /** "" for an empty seat. */
  studentId: string;
  name: string;
  schoolId: string;
  classLabelBn: string;
  gender: string;
  /** The paper this child writes that day ("তৃতীয় শ্রেণি — গণিত", "আরবি — Book 2"). */
  label: string;
}

export interface TableShape {
  t: number;
  row: number;
  side: string;
  seats: SeatShape[];
}

export interface RoomShape {
  no: number;
  title: string;
  layout: string;
  invigilatorUserId: string;
  invigilatorName: string;
  studentCount: number;
  tables: TableShape[];
}

export interface FlagEndShape {
  t: number;
  i: number;
  name: string;
}

export interface FlagShape {
  /** SIDE = same table, FRONT_BACK = the table behind, AISLE = across the aisle. */
  kind: string;
  roomNo: number;
  label: string;
  a: FlagEndShape;
  b: FlagEndShape;
}

export interface EnvelopeCountShape {
  label: string;
  count: number;
}

export interface EnvelopeRoomShape {
  roomNo: number;
  title: string;
  total: number;
  counts: EnvelopeCountShape[];
}

export interface EnvelopesShape {
  rooms: EnvelopeRoomShape[];
  labels: EnvelopeCountShape[];
  /** Rooms that hold at least one student. */
  envelopeCount: number;
}

export interface SeatPlanShape {
  id: string;
  examId: string;
  dateKey: string;
  published: boolean;
  publishedAt: string | null;
  rooms: RoomShape[];
  supportBoysUserId: string;
  supportBoysName: string;
  supportGirlsUserId: string;
  supportGirlsName: string;
  envelopes: EnvelopesShape;
  flags: FlagShape[];
  /** Newest first. */
  comments: CommentShape[];
}

export interface CommentShape {
  id: string;
  byUserId: string;
  byName: string;
  text: string;
  /** 0 = the whole day. */
  roomNo: number;
  at: string;
  resolved: boolean;
  resolvedAt: string | null;
  resolvedByName: string;
}

export interface SeatPlanSummaryShape {
  id: string;
  dateKey: string;
  published: boolean;
  roomCount: number;
  studentCount: number;
  missingInvigilators: number;
  openCommentCount: number;
}

export interface MySeatDutyShape {
  planId: string;
  examId: string;
  examName: string;
  dateKey: string;
  /** ROOM | SUPPORT_BOYS | SUPPORT_GIRLS */
  kind: string;
  roomNo: number;
  roomTitle: string;
  studentCount: number;
}

export interface GuardianSeatShape {
  examId: string;
  examName: string;
  dateKey: string;
  roomNo: number;
  roomTitle: string;
  tableNo: number;
  /** L | R | C (the table's side of the room; C = floor circle). */
  tableSide: string;
  /** 1 or 2 — the place at the table. */
  seatNo: number;
}

export interface ImportUnmatchedSeat {
  dateKey: string;
  roomNo: number;
  name: string;
  cls: string;
  reason: string;
}

export interface ImportReportShape {
  created: number;
  updated: number;
  skippedPublished: string[];
  unmatchedSeats: ImportUnmatchedSeat[];
  unmatchedStaff: string[];
}

// --------------------------------------------------------------------------- import

interface ArtifactSeat {
  name?: string;
  cls?: string;
  id?: string;
  g?: string;
}
interface ArtifactTable {
  t?: number;
  row?: number;
  side?: string;
  seats?: (ArtifactSeat | null)[];
}
interface ArtifactRoom {
  no?: number;
  title?: string;
  layout?: string;
  invigilator?: string | null;
  tables?: ArtifactTable[];
}
interface ArtifactDay {
  dateKey?: string;
  rooms?: ArtifactRoom[];
  support?: { boys?: string | null; girls?: string | null } | null;
}

/** NUR -> -1, KG -> 0, C1..C5 -> 1..5; anything else null. */
function levelOfCls(cls: string | undefined): number | null {
  const c = (cls ?? "").trim().toUpperCase();
  if (c === "NUR" || c === "NURSERY") return -1;
  if (c === "KG") return 0;
  const m = /^C(\d+)$/.exec(c);
  return m ? Number(m[1]) : null;
}

const normName = (s: string | null | undefined) => (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
/** "0059" and "59" are the same child — prod ids are mixed padded/unpadded. */
const numericId = (s: string) => (/^\d+$/.test(s.trim()) ? String(Number(s.trim())) : null);

type StudentLite = { _id: unknown; classId: unknown };

function resolveStudent(
  s: ArtifactSeat,
  classByLevel: Map<number, string>,
  byId: Map<string, StudentLite>,
  bySchoolNum: Map<string, StudentLite[]>,
  byClassName: Map<string, StudentLite[]>,
): { student: StudentLite | null; reason: string } {
  const id = (s.id ?? "").trim();
  // 1. a real ObjectId
  if (HEX24.test(id)) {
    const hit = byId.get(id.toLowerCase());
    if (hit) return { student: hit, reason: "" };
  }
  const lvl = levelOfCls(s.cls);
  const classId = lvl === null ? null : classByLevel.get(lvl) ?? null;
  // 2. the school id, compared as a number ("0059" = "59")
  if (id && !HEX24.test(id)) {
    const key = numericId(id) ?? id;
    const hits = bySchoolNum.get(key) ?? [];
    const inClass = classId ? hits.filter((h) => String(h.classId) === classId) : hits;
    const pick = inClass.length === 1 ? inClass : hits.length === 1 ? hits : [];
    if (pick.length === 1) return { student: pick[0]!, reason: "" };
  }
  // 3. exact name within the class
  if (classId && s.name) {
    const hits = byClassName.get(`${classId}|${normName(s.name)}`) ?? [];
    if (hits.length === 1) return { student: hits[0]!, reason: "" };
    if (hits.length > 1) return { student: null, reason: "একই নামের একাধিক শিক্ষার্থী" };
  }
  return { student: null, reason: "শিক্ষার্থী পাওয়া যায়নি" };
}

export async function importExamSeatPlans(ctx: AppContext, examId: string, json: string, force: boolean): Promise<ImportReportShape> {
  const auth = must(ctx, "exam_routine:manage");
  const exam = await mustExam(examId);
  let days: ArtifactDay[];
  try {
    const parsed: unknown = JSON.parse(json);
    days = Array.isArray(parsed) ? (parsed as ArtifactDay[]) : [];
  } catch {
    throw new ExamSeatPlanError("ফাইলটি পড়া গেল না — সঠিক JSON দিন।");
  }
  if (days.length === 0) throw new ExamSeatPlanError("ফাইলে কোনো দিন পাওয়া যায়নি।");

  const [classes, students, staff] = await Promise.all([
    Class.find({ academicYearId: exam.academicYearId }, { level: 1 }).lean(),
    Student.find({}, { schoolId: 1, name: 1, classId: 1 }).lean(),
    User.find({ role: { $in: DUTY_ROLES }, active: true }, { name: 1, nameBn: 1 }).lean(),
  ]);
  const classByLevel = new Map(classes.map((c) => [c.level as number, String(c._id)]));
  const byId = new Map<string, StudentLite>(students.map((s) => [String(s._id), s]));
  const bySchoolNum = new Map<string, StudentLite[]>();
  const byClassName = new Map<string, StudentLite[]>();
  for (const s of students) {
    const raw = (s.schoolId ?? "").trim();
    const n = numericId(raw) ?? raw;
    if (n) bySchoolNum.set(n, [...(bySchoolNum.get(n) ?? []), s]);
    const k = `${String(s.classId)}|${normName(s.name)}`;
    byClassName.set(k, [...(byClassName.get(k) ?? []), s]);
  }
  const staffByName = new Map<string, Types.ObjectId>();
  for (const u of staff) {
    for (const n of [u.name, (u as { nameBn?: string }).nameBn]) if (n) staffByName.set(normName(n), u._id as Types.ObjectId);
  }

  const report: ImportReportShape = { created: 0, updated: 0, skippedPublished: [], unmatchedSeats: [], unmatchedStaff: [] };
  const unmatchedStaff = new Set<string>();
  const staffId = (name: string | null | undefined): Types.ObjectId | null => {
    if (!name || !name.trim()) return null;
    const id = staffByName.get(normName(name));
    if (!id) unmatchedStaff.add(name.trim());
    return id ?? null;
  };

  for (const day of days) {
    const dateKey = day.dateKey ?? "";
    if (!DATE_KEY.test(dateKey)) throw new ExamSeatPlanError(`তারিখ ঠিক নেই: ${dateKey || "(খালি)"}`);
    const placed = new Set<string>();
    const rooms: ISeatRoom[] = [];
    for (const r of day.rooms ?? []) {
      const roomNo = Number(r.no);
      if (!Number.isInteger(roomNo) || roomNo < 1) throw new ExamSeatPlanError(`${dateKey}: কক্ষ নম্বর ঠিক নেই।`);
      const layout: SeatLayout = (r.layout ?? "").toLowerCase() === "circle" ? "CIRCLE" : "TABLES";
      const tables = (r.tables ?? []).map((tb, idx) => {
        const seats = [0, 1].map((i) => {
          const s = tb.seats?.[i] ?? null;
          if (!s) return null;
          // A floor circle seats one child per place: a second seat is reported, never placed.
          if (layout === "CIRCLE" && i === 1) {
            report.unmatchedSeats.push({ dateKey, roomNo, name: s.name ?? "", cls: s.cls ?? "", reason: "গোল কক্ষে প্রতি আসনে একজন" });
            return null;
          }
          const found = resolveStudent(s, classByLevel, byId, bySchoolNum, byClassName);
          if (!found.student) {
            report.unmatchedSeats.push({ dateKey, roomNo, name: s.name ?? "", cls: s.cls ?? "", reason: found.reason });
            return null;
          }
          const sid = String(found.student._id);
          if (placed.has(sid)) {
            report.unmatchedSeats.push({ dateKey, roomNo, name: s.name ?? "", cls: s.cls ?? "", reason: "একই দিনে দুইবার বসানো" });
            return null;
          }
          placed.add(sid);
          return found.student._id as Types.ObjectId;
        });
        const side: SeatSide = layout === "CIRCLE" ? "C" : (tb.side ?? "L").toUpperCase() === "R" ? "R" : "L";
        return { t: Number(tb.t ?? idx + 1), row: Number(tb.row ?? idx), side, seats };
      });
      rooms.push({ no: roomNo, title: (r.title ?? "").trim(), layout, invigilatorUserId: staffId(r.invigilator), tables });
    }
    const support = { boysUserId: staffId(day.support?.boys), girlsUserId: staffId(day.support?.girls) };

    const existing = await ExamSeatPlan.findOne({ examId: exam._id, dateKey });
    if (existing?.publishedAt && !force) {
      report.skippedPublished.push(dateKey);
      continue;
    }
    if (existing) {
      existing.rooms = rooms;
      existing.support = support;
      existing.publishedAt = null;
      existing.publishedBy = null;
      existing.markModified("rooms");
      await existing.save();
      report.updated += 1;
    } else {
      await ExamSeatPlan.create({ examId: exam._id, dateKey, rooms, support });
      report.created += 1;
    }
  }
  report.unmatchedStaff = [...unmatchedStaff];
  await writeAudit({
    eventKind: "EXAM_SEAT_PLAN_IMPORTED",
    actorId: auth.userId,
    targetId: examId,
    targetKind: "Exam",
    meta: { created: report.created, updated: report.updated, unmatchedSeats: report.unmatchedSeats.length },
  });
  return report;
}

// --------------------------------------------------------------------------- reads

async function mustExam(examId: string) {
  const exam = await Exam.findById(oid(examId)).lean();
  if (!exam) throw new ExamSeatPlanError("পরীক্ষাটি পাওয়া যায়নি।");
  return exam;
}

async function mustPlan(planId: string) {
  const plan = await ExamSeatPlan.findById(oid(planId));
  if (!plan) throw new ExamSeatPlanError("আসন পরিকল্পনাটি পাওয়া যায়নি।");
  return plan;
}

const seatIds = (plan: { rooms: ISeatRoom[] }): Types.ObjectId[] =>
  plan.rooms.flatMap((r) => r.tables.flatMap((t) => (t.seats ?? []).filter((x): x is Types.ObjectId => !!x)));

async function namesOf(ids: (Types.ObjectId | null | undefined)[]): Promise<Map<string, string>> {
  const real = ids.filter((x): x is Types.ObjectId => !!x);
  if (!real.length) return new Map();
  const users = await User.find({ _id: { $in: real } }, { name: 1, nameBn: 1 }).lean();
  return new Map(users.map((u) => [String(u._id), personName(u as { name?: string; nameBn?: string }, "—")]));
}

/** The Arabic book of each given child ("Book 2"), from their Arabic group. */
async function arabicBooks(studentIds: Types.ObjectId[], dateKey?: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!studentIds.length) return out;
  // YC-8: the book of the plan's day.
  const byStudent = await membershipOn(studentIds.map(String), "arabic", dateKey);
  const members = [...byStudent].map(([studentId, groupId]) => ({ studentId, groupId }));
  if (!members.length) return out;
  const groups = await SubjectGroup.find({ _id: { $in: members.map((m) => m.groupId) } }, { nameBn: 1, level: 1 }).lean();
  const gName = new Map(groups.map((g) => [String(g._id), (g.nameBn || g.level).replace(/\s*\([^)]*\)\s*$/, "").trim()]));
  for (const m of members) {
    const n = gName.get(String(m.groupId));
    if (n) out.set(String(m.studentId), n);
  }
  return out;
}

interface Hydrated {
  student: Map<string, { name: string; schoolId: string; gender: string; classId: string }>;
  classLabel: Map<string, string>;
  /** classId -> subjects written that day. */
  subjectsOf: Map<string, { subject: string; label: string }[]>;
  arabic: Map<string, string>;
}

async function hydrate(plan: Pick<IExamSeatPlan, "examId" | "dateKey" | "rooms">): Promise<Hydrated> {
  const ids = seatIds(plan);
  const [studs, routine, arabic] = await Promise.all([
    Student.find({ _id: { $in: ids } }, { name: 1, schoolId: 1, gender: 1, classId: 1 }).lean(),
    ExamRoutine.findOne({ examId: plan.examId }, { slots: 1 }).lean(),
    arabicBooks(ids, plan.dateKey),
  ]);
  const classIds = [...new Set(studs.map((s) => String(s.classId)))];
  const classes = await Class.find({ _id: { $in: classIds } }, { nameBn: 1 }).lean();
  const subjectsOf = new Map<string, { subject: string; label: string }[]>();
  for (const s of (routine?.slots ?? []) as IExamRoutineSlot[]) {
    if (s.dateKey !== plan.dateKey || s.kind !== "WRITTEN") continue;
    const k = String(s.classId);
    const arr = subjectsOf.get(k) ?? [];
    arr.push({ subject: s.subject, label: (ROUTINE_SUBJECT_LABELS_BN as Record<string, string>)[s.subject] ?? s.subject });
    subjectsOf.set(k, arr);
  }
  return {
    student: new Map(
      studs.map((s) => [String(s._id), { name: s.name, schoolId: s.schoolId ?? "", gender: s.gender ?? "", classId: String(s.classId) }]),
    ),
    classLabel: new Map(classes.map((c) => [String(c._id), c.nameBn])),
    subjectsOf,
    arabic,
  };
}

/** The paper a child writes that day: class + routine subject; Arabic by the child's own book. */
function paperLabel(h: Hydrated, studentId: string): string {
  const st = h.student.get(studentId);
  if (!st) return "";
  const cls = h.classLabel.get(st.classId) ?? "";
  const subs = h.subjectsOf.get(st.classId) ?? [];
  if (subs.length === 0) return `${cls} — রুটিনে নেই`;
  return subs
    .map((s) => {
      if (s.subject === "ARABIC") {
        const book = h.arabic.get(studentId);
        // Arabic is sat by book, across classes: the book names the paper.
        if (book) return `আরবি — ${book}`;
      }
      return `${cls} — ${s.label}`;
    })
    .join(" + ");
}

function seatShape(h: Hydrated, id: Types.ObjectId | null | undefined): SeatShape {
  if (!id) return { studentId: "", name: "", schoolId: "", classLabelBn: "", gender: "", label: "" };
  const k = String(id);
  const st = h.student.get(k);
  if (!st) return { studentId: k, name: "—", schoolId: "", classLabelBn: "", gender: "", label: "" };
  return {
    studentId: k,
    name: st.name,
    schoolId: st.schoolId,
    classLabelBn: h.classLabel.get(st.classId) ?? "",
    gender: st.gender,
    label: paperLabel(h, k),
  };
}

/**
 * Neighbours who write the SAME paper (copying risk): the other seat of the table, the table
 * behind on the same side, and across the aisle. On an Arabic day the paper is the book, so two
 * classmates on different books are fine. A floor circle is never flagged.
 */
export function computeFlags(rooms: RoomShape[]): FlagShape[] {
  const flags: FlagShape[] = [];
  for (const room of rooms) {
    const push = (kind: string, ta: TableShape, ia: number, tb: TableShape, ib: number) => {
      const a = ta.seats[ia];
      const b = tb.seats[ib];
      if (a && b && a.studentId && b.studentId && a.label && a.label === b.label) {
        flags.push({ kind, roomNo: room.no, label: a.label, a: { t: ta.t, i: ia, name: a.name }, b: { t: tb.t, i: ib, name: b.name } });
      }
    };
    // A floor circle (Nursery) is one class sitting together by design (owner 28 Nov) — no copy flags there.
    if (room.layout === "CIRCLE") continue;
    const grid = new Map(room.tables.map((t) => [`${t.row}|${t.side}`, t]));
    for (const t of room.tables) {
      push("SIDE", t, 0, t, 1);
      const behind = grid.get(`${t.row + 1}|${t.side}`);
      if (behind) {
        push("FRONT_BACK", t, 0, behind, 0);
        push("FRONT_BACK", t, 1, behind, 1);
      }
      if (t.side === "L") {
        const across = grid.get(`${t.row}|R`);
        if (across) push("AISLE", t, 1, across, 0);
      }
    }
  }
  return flags;
}

/** Per room, the question papers to put in its envelope (count per paper), plus the day's totals. */
export function computeEnvelopes(rooms: RoomShape[]): EnvelopesShape {
  const totals = new Map<string, number>();
  const out: EnvelopeRoomShape[] = rooms.map((r) => {
    const counts = new Map<string, number>();
    for (const t of r.tables) {
      for (const s of t.seats) {
        if (!s.studentId) continue;
        // A class with two WRITTEN papers that day (label "A + B") needs one envelope column per paper.
        for (const label of (s.label || "—").split(" + ")) {
          counts.set(label, (counts.get(label) ?? 0) + 1);
          totals.set(label, (totals.get(label) ?? 0) + 1);
        }
      }
    }
    const list = [...counts.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => a.label.localeCompare(b.label));
    return { roomNo: r.no, title: r.title, total: list.reduce((n, c) => n + c.count, 0), counts: list };
  });
  return {
    rooms: out,
    labels: [...totals.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => a.label.localeCompare(b.label)),
    envelopeCount: out.filter((r) => r.total > 0).length,
  };
}

async function shapePlan(plan: IExamSeatPlan): Promise<SeatPlanShape> {
  const [h, names] = await Promise.all([
    hydrate(plan),
    namesOf([
      ...plan.rooms.map((r) => r.invigilatorUserId),
      plan.support?.boysUserId,
      plan.support?.girlsUserId,
      ...(plan.comments ?? []).flatMap((c) => [c.byUserId, c.resolvedBy]),
    ]),
  ]);
  const rooms: RoomShape[] = [...plan.rooms]
    .sort((a, b) => a.no - b.no)
    .map((r) => {
      const tables: TableShape[] = r.tables.map((t) => ({
        t: t.t,
        row: t.row,
        side: t.side,
        seats: [0, 1].map((i) => seatShape(h, (t.seats?.[i] as Types.ObjectId | null | undefined) ?? null)),
      }));
      return {
        no: r.no,
        title: r.title,
        layout: r.layout,
        invigilatorUserId: r.invigilatorUserId ? String(r.invigilatorUserId) : "",
        invigilatorName: r.invigilatorUserId ? names.get(String(r.invigilatorUserId)) ?? "—" : "",
        studentCount: tables.reduce((n, t) => n + t.seats.filter((s) => s.studentId).length, 0),
        tables,
      };
    });
  const b = plan.support?.boysUserId ? String(plan.support.boysUserId) : "";
  const g = plan.support?.girlsUserId ? String(plan.support.girlsUserId) : "";
  return {
    id: String(plan._id),
    examId: String(plan.examId),
    dateKey: plan.dateKey,
    published: !!plan.publishedAt,
    publishedAt: plan.publishedAt ? plan.publishedAt.toISOString() : null,
    rooms,
    supportBoysUserId: b,
    supportBoysName: b ? names.get(b) ?? "—" : "",
    supportGirlsUserId: g,
    supportGirlsName: g ? names.get(g) ?? "—" : "",
    envelopes: computeEnvelopes(rooms),
    flags: computeFlags(rooms),
    comments: [...(plan.comments ?? [])]
      .sort((x, y) => y.at.getTime() - x.at.getTime())
      .map((c) => ({
        id: String(c._id),
        byUserId: String(c.byUserId),
        byName: names.get(String(c.byUserId)) ?? "—",
        text: c.text,
        roomNo: c.roomNo ?? 0,
        at: c.at.toISOString(),
        resolved: !!c.resolvedAt,
        resolvedAt: c.resolvedAt ? c.resolvedAt.toISOString() : null,
        resolvedByName: c.resolvedBy ? names.get(String(c.resolvedBy)) ?? "—" : "",
      })),
  };
}

/** Owner 3 Dec 2026: any teacher (exam_routine:view) may read PUBLISHED plans; only the manager sees the rest. */
function viewerAuth(ctx: AppContext): { auth: NonNullable<AppContext["auth"]>; isManager: boolean } {
  if (!ctx.auth) throw new ExamSeatPlanError("এই কাজের অনুমতি আপনার নেই।");
  if (callerHasPermission(ctx.auth, "exam_routine:manage")) return { auth: ctx.auth, isManager: true };
  if (callerHasPermission(ctx.auth, "exam_routine:view")) return { auth: ctx.auth, isManager: false };
  throw new ExamSeatPlanError("এই কাজের অনুমতি আপনার নেই।");
}

export async function examSeatPlans(ctx: AppContext, examId: string): Promise<SeatPlanSummaryShape[]> {
  const { isManager } = viewerAuth(ctx);
  const exam = await mustExam(examId);
  const plans = await ExamSeatPlan.find({ examId: exam._id, ...(isManager ? {} : { publishedAt: { $ne: null } }) })
    .sort({ dateKey: 1 })
    .lean();
  return plans.map((p) => ({
    id: String(p._id),
    dateKey: p.dateKey,
    published: !!p.publishedAt,
    roomCount: p.rooms.length,
    studentCount: seatIds(p as unknown as { rooms: ISeatRoom[] }).length,
    missingInvigilators: p.rooms.filter((r) => !r.invigilatorUserId).length,
    openCommentCount: isManager ? (p.comments ?? []).filter((c) => !c.resolvedAt).length : 0,
  }));
}

export async function examSeatPlan(ctx: AppContext, planId: string): Promise<SeatPlanShape> {
  const { isManager } = viewerAuth(ctx);
  const plan = await mustPlan(planId);
  // A viewer meets an unpublished day exactly like a missing one.
  if (!isManager && !plan.publishedAt) throw new ExamSeatPlanError("আসন পরিকল্পনাটি পাওয়া যায়নি।");
  const shaped = await shapePlan(plan);
  // The senior teacher -> Principal check notes are not for viewers.
  return isManager ? shaped : { ...shaped, comments: [] };
}

export interface SeatSearchDayShape {
  planId: string;
  dateKey: string;
  roomNo: number;
  roomTitle: string;
  tableNo: number;
  /** L | R | C */
  tableSide: string;
  /** 1 or 2 — the place at the table (a CIRCLE room: the position). */
  seatNo: number;
  published: boolean;
}

export interface SeatSearchHitShape {
  studentId: string;
  name: string;
  schoolId: string;
  classLabelBn: string;
  sectionLabelBn: string;
  days: SeatSearchDayShape[];
}

const SEARCH_MAX = 20;

/**
 * Find a seated child by name part or ID and say which room/table they sit at. Viewers see published
 * days only; the manager sees all days (each flagged). IDs compare numerically ("59" finds "0059").
 */
export async function examSeatSearch(ctx: AppContext, examId: string, qRaw: string): Promise<SeatSearchHitShape[]> {
  const { isManager } = viewerAuth(ctx);
  // Bangla digits (U+09E6–U+09EF) -> ASCII, so "৫৯" finds "0059".
  const q = (qRaw ?? "").trim().replace(/[০-৯]/g, (c) => String(c.charCodeAt(0) - 0x09e6));
  if (q.length < 2) throw new ExamSeatPlanError("কমপক্ষে ২ অক্ষর লিখুন।");
  const exam = await mustExam(examId);
  const plans = await ExamSeatPlan.find({ examId: exam._id, ...(isManager ? {} : { publishedAt: { $ne: null } }) })
    .sort({ dateKey: 1 })
    .lean();
  if (!plans.length) return [];
  const ids = [
    ...new Map(
      plans
        .flatMap((p) => seatIds(p as unknown as { rooms: ISeatRoom[] }))
        .map((x) => [String(x), x] as const),
    ).values(),
  ];
  const studs = await Student.find({ _id: { $in: ids } }, { name: 1, nameBn: 1, schoolId: 1, classId: 1, sectionId: 1 }).lean();
  const needle = q.toLowerCase();
  const qNum = numericId(q);
  const hit = studs.filter((s) => {
    if ((s.name ?? "").toLowerCase().includes(needle) || (s.nameBn ?? "").toLowerCase().includes(needle)) return true;
    const sid = s.schoolId ?? "";
    if (qNum !== null) {
      const sNum = numericId(sid);
      return sNum !== null && sNum === qNum;
    }
    return sid.toLowerCase().includes(needle);
  });
  hit.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
  const top = hit.slice(0, SEARCH_MAX);
  if (!top.length) return [];
  const [classes, sections] = await Promise.all([
    Class.find({ _id: { $in: [...new Set(top.map((s) => String(s.classId)))] } }, { nameBn: 1 }).lean(),
    Section.find({ _id: { $in: [...new Set(top.map((s) => String(s.sectionId)))] } }, { nameBn: 1 }).lean(),
  ]);
  const clsName = new Map(classes.map((c) => [String(c._id), c.nameBn]));
  const secName = new Map(sections.map((c) => [String(c._id), c.nameBn]));
  const wanted = new Set(top.map((s) => String(s._id)));
  const days = new Map<string, SeatSearchDayShape[]>();
  for (const p of plans) {
    for (const r of p.rooms) {
      for (const t of r.tables) {
        (t.seats ?? []).forEach((x, idx) => {
          if (!x || !wanted.has(String(x))) return;
          const arr = days.get(String(x)) ?? [];
          arr.push({
            planId: String(p._id),
            dateKey: p.dateKey,
            roomNo: r.no,
            roomTitle: r.title,
            tableNo: t.t,
            tableSide: t.side,
            seatNo: idx + 1,
            published: !!p.publishedAt,
          });
          days.set(String(x), arr);
        });
      }
    }
  }
  return top.map((s) => ({
    studentId: String(s._id),
    name: s.name,
    schoolId: s.schoolId ?? "",
    classLabelBn: clsName.get(String(s.classId)) ?? "",
    sectionLabelBn: secName.get(String(s.sectionId)) ?? "",
    days: (days.get(String(s._id)) ?? []).sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
  }));
}

/** Who may be picked as an invigilator / support teacher. */
export async function seatStaffCandidates(ctx: AppContext): Promise<{ userId: string; name: string }[]> {
  must(ctx, "exam_routine:manage");
  const users = await User.find({ role: { $in: DUTY_ROLES }, active: true }, { name: 1, nameBn: 1 }).lean();
  return users
    .map((u) => ({ userId: String(u._id), name: personName(u as { name?: string; nameBn?: string }, "—") }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// --------------------------------------------------------------------------- edits

export interface SeatRef {
  roomNo: number;
  t: number;
  i: number;
}

function seatTable(plan: IExamSeatPlan, ref: SeatRef) {
  const room = plan.rooms.find((r) => r.no === ref.roomNo);
  const table = room?.tables.find((t) => t.t === ref.t);
  if (!room || !table || (ref.i !== 0 && ref.i !== 1)) throw new ExamSeatPlanError("আসনটি পাওয়া যায়নি।");
  if (room.layout === "CIRCLE" && ref.i !== 0) throw new ExamSeatPlanError("আসনটি পাওয়া যায়নি।");
  return table;
}

export async function swapSeats(ctx: AppContext, planId: string, a: SeatRef, b: SeatRef): Promise<SeatPlanShape> {
  const auth = must(ctx, "exam_routine:manage");
  const plan = await mustPlan(planId);
  const ta = seatTable(plan, a);
  const tb = seatTable(plan, b);
  const va = (ta.seats[a.i] as Types.ObjectId | null | undefined) ?? null;
  const vb = (tb.seats[b.i] as Types.ObjectId | null | undefined) ?? null;
  ta.seats = [0, 1].map((idx) => (idx === a.i ? vb : ((ta.seats[idx] as Types.ObjectId | null | undefined) ?? null)));
  // `ta` and `tb` may be the same table: this read sees the first write.
  tb.seats = [0, 1].map((idx) => (idx === b.i ? va : ((tb.seats[idx] as Types.ObjectId | null | undefined) ?? null)));
  plan.markModified("rooms");
  await plan.save();
  await writeAudit({
    eventKind: "EXAM_SEAT_PLAN_SWAPPED",
    actorId: auth.userId,
    targetId: plan._id,
    targetKind: "ExamSeatPlan",
    meta: { a, b },
  });
  return shapePlan(plan);
}

async function mustStaff(userId: string): Promise<Types.ObjectId> {
  const u = await User.findOne({ _id: oid(userId), role: { $in: DUTY_ROLES }, active: true }, { _id: 1 }).lean();
  if (!u) throw new ExamSeatPlanError("শিক্ষককে পাওয়া যায়নি।");
  return u._id as Types.ObjectId;
}

export async function setRoomInvigilator(ctx: AppContext, planId: string, roomNo: number, userId: string | null): Promise<SeatPlanShape> {
  const auth = must(ctx, "exam_routine:manage");
  const plan = await mustPlan(planId);
  const room = plan.rooms.find((r) => r.no === roomNo);
  if (!room) throw new ExamSeatPlanError("কক্ষটি পাওয়া যায়নি।");
  const next = userId ? await mustStaff(userId) : null;
  room.invigilatorUserId = next;
  plan.markModified("rooms");
  await plan.save();
  await writeAudit({
    eventKind: "EXAM_SEAT_PLAN_STAFF_SET",
    actorId: auth.userId,
    targetId: plan._id,
    targetKind: "ExamSeatPlan",
    meta: { kind: "INVIGILATOR", roomNo, userId: userId ?? null },
  });
  // A published plan already told its teachers: a newly named one hears now (once per plan).
  if (plan.publishedAt && next) {
    await emitExamSeatPlanPublished({ planId: plan._id, dateKey: plan.dateKey, teacherUserIds: [next], studentIds: [] });
  }
  return shapePlan(plan);
}

export async function setSupport(
  ctx: AppContext,
  planId: string,
  boysUserId: string | null,
  girlsUserId: string | null,
): Promise<SeatPlanShape> {
  const auth = must(ctx, "exam_routine:manage");
  const plan = await mustPlan(planId);
  const b = boysUserId ? await mustStaff(boysUserId) : null;
  const g = girlsUserId ? await mustStaff(girlsUserId) : null;
  plan.support = { boysUserId: b, girlsUserId: g };
  await plan.save();
  await writeAudit({
    eventKind: "EXAM_SEAT_PLAN_STAFF_SET",
    actorId: auth.userId,
    targetId: plan._id,
    targetKind: "ExamSeatPlan",
    meta: { kind: "SUPPORT", boysUserId: boysUserId ?? null, girlsUserId: girlsUserId ?? null },
  });
  if (plan.publishedAt) {
    await emitExamSeatPlanPublished({
      planId: plan._id,
      dateKey: plan.dateKey,
      teacherUserIds: [b, g].filter((x): x is Types.ObjectId => !!x),
      studentIds: [],
    });
  }
  return shapePlan(plan);
}

/**
 * Correct a room's number and/or title (a placeholder "নতুন কক্ষ" gets its real number). allDays applies
 * it to every day of the same exam that has a room with that number. Works on published plans too.
 */
export async function renameExamRoom(
  ctx: AppContext,
  planId: string,
  roomNo: number,
  newNo: number,
  titleRaw: string,
  allDays: boolean,
): Promise<SeatPlanShape> {
  const auth = must(ctx, "exam_routine:manage");
  const title = (titleRaw ?? "").trim();
  if (title.length < 1 || title.length > 80) throw new ExamSeatPlanError("কক্ষের নাম ১ থেকে ৮০ অক্ষরের মধ্যে হতে হবে।");
  if (!Number.isInteger(newNo) || newNo < 1 || newNo > 999) throw new ExamSeatPlanError("কক্ষ নম্বর ১ থেকে ৯৯৯-এর মধ্যে হতে হবে।");
  const plan = await mustPlan(planId);
  if (!plan.rooms.some((r) => r.no === roomNo)) throw new ExamSeatPlanError("কক্ষটি পাওয়া যায়নি।");
  const targets = allDays ? await ExamSeatPlan.find({ examId: plan.examId, "rooms.no": roomNo }) : [plan];
  if (newNo !== roomNo) {
    for (const p of targets) {
      if (p.rooms.some((r) => r.no === newNo)) {
        throw new ExamSeatPlanError(`${p.dateKey} তারিখে কক্ষ ${newNo} আগে থেকেই আছে — অন্য নম্বর দিন।`);
      }
    }
  }
  for (const p of targets) {
    const room = p.rooms.find((r) => r.no === roomNo);
    if (!room) continue;
    room.no = newNo;
    room.title = title;
    p.markModified("rooms");
    // Comments pinned to the old number follow the room.
    for (const c of p.comments ?? []) if (c.roomNo === roomNo) c.roomNo = newNo;
    // So does the room's "question papers handed out" record (Exam centre).
    for (const o of p.papersOut ?? []) if (o.roomNo === roomNo) o.roomNo = newNo;
    await p.save();
  }
  await writeAudit({
    eventKind: "EXAM_SEAT_ROOM_RENAMED",
    actorId: auth.userId,
    targetId: plan._id,
    targetKind: "ExamSeatPlan",
    meta: { roomNo, newNo, title, allDays, days: targets.map((p) => p.dateKey) },
  });
  // With allDays the edited plan is another document of the same _id: reload for a fresh shape.
  return shapePlan(await mustPlan(planId));
}

/** A senior teacher notes a mistake (or a check) on one day; the Principal(s) hear once per comment. */
export async function addExamSeatPlanComment(ctx: AppContext, planId: string, textRaw: string, roomNo?: number | null): Promise<SeatPlanShape> {
  const auth = must(ctx, "exam_routine:manage");
  const text = (textRaw ?? "").trim();
  if (text.length < 1 || text.length > 1000) throw new ExamSeatPlanError("মন্তব্য ১ থেকে ১০০০ অক্ষরের মধ্যে হতে হবে।");
  const plan = await mustPlan(planId);
  if (roomNo != null && !plan.rooms.some((r) => r.no === roomNo)) throw new ExamSeatPlanError("কক্ষটি পাওয়া যায়নি।");
  plan.comments.push({ byUserId: oid(auth.userId), text, roomNo: roomNo ?? null, at: new Date() } as never);
  await plan.save();
  const added = plan.comments[plan.comments.length - 1]!;
  await writeAudit({
    eventKind: "EXAM_SEAT_PLAN_COMMENTED",
    actorId: auth.userId,
    targetId: plan._id,
    targetKind: "ExamSeatPlan",
    meta: { commentId: String(added._id), roomNo: roomNo ?? null, dateKey: plan.dateKey },
  });
  await emitExamSeatPlanComment({
    planId: plan._id,
    examId: plan.examId,
    commentId: added._id,
    dateKey: plan.dateKey,
    roomNo: roomNo ?? null,
    text,
    authorUserId: auth.userId,
  });
  return shapePlan(plan);
}

export async function resolveExamSeatPlanComment(ctx: AppContext, planId: string, commentId: string, resolved: boolean): Promise<SeatPlanShape> {
  const auth = must(ctx, "exam_routine:manage");
  const plan = await mustPlan(planId);
  const c = plan.comments.find((x) => String(x._id) === commentId);
  if (!c) throw new ExamSeatPlanError("মন্তব্যটি পাওয়া যায়নি।");
  c.resolvedAt = resolved ? new Date() : null;
  c.resolvedBy = resolved ? oid(auth.userId) : null;
  await plan.save();
  await writeAudit({
    eventKind: "EXAM_SEAT_PLAN_COMMENTED",
    actorId: auth.userId,
    targetId: plan._id,
    targetKind: "ExamSeatPlan",
    meta: { commentId, resolved, dateKey: plan.dateKey },
  });
  return shapePlan(plan);
}

export async function publishExamSeatPlan(ctx: AppContext, planId: string, publish: boolean): Promise<SeatPlanShape> {
  const auth = must(ctx, "exam_routine:manage");
  const plan = await mustPlan(planId);
  if (publish) {
    if (seatIds(plan).length === 0) throw new ExamSeatPlanError("আসন পরিকল্পনায় এখনো কোনো শিক্ষার্থী নেই।");
    plan.publishedAt = plan.publishedAt ?? new Date();
    plan.publishedBy = plan.publishedBy ?? oid(auth.userId);
  } else {
    plan.publishedAt = null;
    plan.publishedBy = null;
  }
  await plan.save();
  await writeAudit({
    eventKind: "EXAM_SEAT_PLAN_PUBLISHED",
    actorId: auth.userId,
    targetId: plan._id,
    targetKind: "ExamSeatPlan",
    meta: { published: publish, dateKey: plan.dateKey },
  });
  if (publish) {
    const teachers = [...plan.rooms.map((r) => r.invigilatorUserId), plan.support?.boysUserId, plan.support?.girlsUserId].filter(
      (x): x is Types.ObjectId => !!x,
    );
    await emitExamSeatPlanPublished({ planId: plan._id, dateKey: plan.dateKey, teacherUserIds: teachers, studentIds: seatIds(plan) });
  }
  return shapePlan(plan);
}

// --------------------------------------------------------------------------- teacher + guardian reads

/** The caller's rooms and support days from PUBLISHED plans, today on. */
export async function myExamSeatDuties(ctx: AppContext, examId?: string | null): Promise<MySeatDutyShape[]> {
  const auth = must(ctx, "exam_routine:view");
  const me = oid(auth.userId);
  const today = dhakaDayKey(new Date());
  const plans = await ExamSeatPlan.find({
    ...(examId ? { examId: oid(examId) } : {}),
    publishedAt: { $ne: null },
    dateKey: { $gte: today },
    $or: [{ "rooms.invigilatorUserId": me }, { "support.boysUserId": me }, { "support.girlsUserId": me }],
  }).lean();
  if (!plans.length) return [];
  const exams = await Exam.find({ _id: { $in: [...new Set(plans.map((p) => String(p.examId)))] } }, { name: 1 }).lean();
  const examName = new Map(exams.map((e) => [String(e._id), e.name]));
  const rows: MySeatDutyShape[] = [];
  for (const p of plans) {
    const base = { planId: String(p._id), examId: String(p.examId), examName: examName.get(String(p.examId)) ?? "", dateKey: p.dateKey };
    for (const r of p.rooms) {
      if (r.invigilatorUserId && String(r.invigilatorUserId) === String(me)) {
        const n = r.tables.reduce((c, t) => c + (t.seats ?? []).filter(Boolean).length, 0);
        rows.push({ ...base, kind: "ROOM", roomNo: r.no, roomTitle: r.title, studentCount: n });
      }
    }
    if (p.support?.boysUserId && String(p.support.boysUserId) === String(me)) {
      rows.push({ ...base, kind: "SUPPORT_BOYS", roomNo: 0, roomTitle: "", studentCount: 0 });
    }
    if (p.support?.girlsUserId && String(p.support.girlsUserId) === String(me)) {
      rows.push({ ...base, kind: "SUPPORT_GIRLS", roomNo: 0, roomTitle: "", studentCount: 0 });
    }
  }
  return rows.sort((a, b) => a.dateKey.localeCompare(b.dateKey) || a.roomNo - b.roomNo);
}

/** Where the caller's own linked child sits, per published date. */
export async function guardianExamSeats(ctx: AppContext, studentId: string): Promise<GuardianSeatShape[]> {
  await assertGuardianOfStudent(ctx, studentId);
  const sid = oid(studentId);
  const plans = await ExamSeatPlan.find({ publishedAt: { $ne: null }, "rooms.tables.seats": sid }).lean();
  if (!plans.length) return [];
  const exams = await Exam.find({ _id: { $in: [...new Set(plans.map((p) => String(p.examId)))] } }, { name: 1 }).lean();
  const examName = new Map(exams.map((e) => [String(e._id), e.name]));
  const rows: GuardianSeatShape[] = [];
  for (const p of plans) {
    for (const r of p.rooms) {
      for (const t of r.tables) {
        const idx = (t.seats ?? []).findIndex((x) => x && String(x) === String(sid));
        if (idx >= 0) {
          rows.push({
            examId: String(p.examId),
            examName: examName.get(String(p.examId)) ?? "",
            dateKey: p.dateKey,
            roomNo: r.no,
            roomTitle: r.title,
            tableNo: t.t,
            tableSide: t.side,
            seatNo: idx + 1,
          });
        }
      }
    }
  }
  return rows.sort((a, b) => a.dateKey.localeCompare(b.dateKey));
}

// --------------------------------------------------------------------------- exam-day morning notice

/**
 * Owner 29 Nov 2026: each exam day MORNING the invigilator / support teachers get that day's duty and
 * each seated child's guardian gets that child's room (and table). Only PUBLISHED plans dated today
 * (Dhaka). Deduped per plan + recipient + student, so the scheduler may call it every tick.
 * Returns the number of NEW notices written.
 */
export async function emitExamSeatDayNotices(now: Date): Promise<number> {
  const today = dhakaDayKey(now);
  const plans = await ExamSeatPlan.find({ dateKey: today, publishedAt: { $ne: null } }).lean();
  let count = 0;
  for (const p of plans) {
    const planId = p._id;
    // students -> where they sit
    const where = new Map<string, { roomNo: number; roomTitle: string; tableNo: number }>();
    for (const r of p.rooms) {
      const n = r.tables.reduce((c, t) => c + (t.seats ?? []).filter(Boolean).length, 0);
      for (const t of r.tables) {
        for (const s of t.seats ?? []) {
          if (s) where.set(String(s), { roomNo: r.no, roomTitle: r.title, tableNo: t.t });
        }
      }
      if (r.invigilatorUserId) {
        const ok = await emitExamSeatDayNotice({
          planId,
          dateKey: today,
          recipientUserId: r.invigilatorUserId,
          studentId: `room${r.no}`, // keyed by room: one teacher may hold two rooms on a day
          titleBn: "আজকের পরীক্ষার দায়িত্ব",
          bodyBn: `আজ কক্ষ ${bnNum(r.no)} — ${r.title}। শিক্ষার্থী ${bnNum(n)} জন।`,
        });
        if (ok) count += 1;
      }
    }
    const supports: [unknown, string, string][] = [
      [p.support?.boysUserId, "আজ আপনি সহায়ক শিক্ষক — ছাত্র", "supB"],
      [p.support?.girlsUserId, "আজ আপনি সহায়ক শিক্ষক — ছাত্রী", "supG"],
    ];
    for (const [uid, bodyBn, slot] of supports) {
      if (!uid) continue;
      const ok = await emitExamSeatDayNotice({
        planId,
        dateKey: today,
        recipientUserId: uid as Types.ObjectId,
        studentId: slot,
        titleBn: "আজকের পরীক্ষার দায়িত্ব",
        bodyBn,
      });
      if (ok) count += 1;
    }
    const studentIds = [...where.keys()].map((id) => new Types.ObjectId(id));
    if (!studentIds.length) continue;
    const [students, links] = await Promise.all([
      Student.find({ _id: { $in: studentIds } }, { name: 1, nameBn: 1 }).lean(),
      GuardianLink.find({ studentId: { $in: studentIds }, active: { $ne: false } }, { guardianId: 1, studentId: 1 }).lean(),
    ]);
    const name = new Map(students.map((s) => [String(s._id), personName(s)]));
    const guardianIds = [...new Set(links.map((l) => String(l.guardianId)))];
    const live = new Set(
      (await Guardian.find({ _id: { $in: guardianIds }, loginEnabled: true, active: true }, { _id: 1 }).lean()).map((g) => String(g._id)),
    );
    for (const l of links) {
      if (!live.has(String(l.guardianId))) continue;
      const w = where.get(String(l.studentId));
      if (!w) continue;
      const ok = await emitExamSeatDayNotice({
        planId,
        dateKey: today,
        recipientGuardianId: l.guardianId,
        studentId: l.studentId,
        titleBn: "আজকের পরীক্ষার কক্ষ",
        bodyBn: `আজ ${name.get(String(l.studentId)) ?? "আপনার সন্তান"}-এর পরীক্ষা: কক্ষ ${bnNum(w.roomNo)} (${w.roomTitle}), টেবিল ${bnNum(w.tableNo)}।`,
      });
      if (ok) count += 1;
    }
  }
  return count;
}

/** The per-room envelope contents of a plan (what to put in each room envelope) with each room invigilator — the handover service reads it live. */
export interface EnvelopeStudentShape {
  studentId: string;
  name: string;
  schoolId: string;
  classLabelBn: string;
}

export async function envelopesOfPlan(plan: IExamSeatPlan): Promise<{ rooms: (EnvelopeRoomShape & { invigilatorUserId: string; invigilatorName: string; students: EnvelopeStudentShape[] })[] }> {
  const shaped = await shapePlan(plan);
  const env = computeEnvelopes(shaped.rooms);
  return {
    rooms: env.rooms.map((e) => {
      const r = shaped.rooms.find((x) => x.no === e.roomNo);
      const students = (r?.tables ?? []).flatMap((t) => t.seats).filter((x) => x.studentId).map((x) => ({ studentId: x.studentId, name: x.name, schoolId: x.schoolId, classLabelBn: x.classLabelBn }));
      return { ...e, invigilatorUserId: r?.invigilatorUserId ?? "", invigilatorName: r?.invigilatorName ?? "", students };
    }),
  };
}
