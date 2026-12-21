/**
 * ExamCentreService — "পরীক্ষা কেন্দ্র" (Exam centre): the EXAM-DAY work only (owner rulings 20 Dec 2026).
 *
 *   examCentreDay        — one exam day: every room with its invigilators, seat count, question papers handed
 *                          out or not, scripts collected or not, plus the day list and the setup summary.
 *   recordExamPapersOut  — the room's invigilator (or the Office) records how many question papers were
 *                          handed out and when.
 *
 * Nothing here is a second flow. A room's day is the existing seat-plan room; the envelope chain (Office gives
 * the envelope → invigilator accepts → scripts handed back with the absentees → Office counts them) is the
 * existing custody chain (ExamEnvelopeService), reused as is. The ONLY new data is `ExamSeatPlan.papersOut`
 * (the count handed out to the students, who, when).
 *
 * Reach: the Principal / Office (`exam_results:assign`) and a supervisor (`exam_results:supervise`, read only)
 * see every room (of a published plan or not); a plain teacher sees only the rooms they invigilate or hold a
 * sitting duty for, on PUBLISHED plans. A supervisor never acts.
 */
import { Types } from "mongoose";
import { callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { personName } from "../../../lib/personName";
import { Student } from "../../foundation/models/Student";
import { User } from "../../foundation/models/User";
import { writeAudit } from "../../platform/services/AuditService";
import { Exam } from "../models/Exam";
import { ExamRoutine, type IExamRoutineSlot } from "../models/ExamRoutine";
import { ExamSeatPlan, type IExamSeatPlan } from "../models/ExamSeatPlan";
import { ExamSittingDuty } from "../models/ExamSittingDuty";
import { statusOfPlans, type EnvelopeRoomStatusShape } from "./ExamEnvelopeService";

export class ExamCentreError extends Error {}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const TIME_HM = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface CentreDutyShape {
  userId: string;
  name: string;
  seat: number;
}

export interface CentrePapersOutShape {
  count: number;
  byUserId: string;
  byName: string;
  at: string;
  recordedByName: string;
}

export interface CentreRoomShape {
  planId: string;
  roomNo: number;
  roomTitle: string;
  dateKey: string;
  /** "10:00" / "12:00" from the routine ("" when it has no time). */
  start: string;
  end: string;
  /** The papers sat in the room: "তৃতীয় শ্রেণি — ইংরেজি" with how many children write each. */
  papers: { label: string; count: number }[];
  invigilatorUserId: string;
  invigilatorName: string;
  /** Sitting-duty teachers of the classes in this room that day (exam sitting duties, D-#1660). */
  duties: CentreDutyShape[];
  seated: number;
  /** Named absent when the scripts were handed back (D-#1709); 0 before that. */
  absent: number;
  absentNames: string[];
  present: number;
  /** Question papers the room needs (the envelope total). */
  papersNeeded: number;
  /** Scripts expected back = papers of the children present. */
  scriptsExpected: number;
  papersOut: CentrePapersOutShape | null;
  /** May record the hand-out for THIS room (Office, or the room's own invigilator / duty teacher). */
  canAct: boolean;
  /** The envelope chain of the room (the existing custody events), with the seated students. */
  chain: EnvelopeRoomStatusShape;
}

export interface CentreSetupShape {
  routinePublished: boolean;
  routineSittings: number;
  seatPlanDays: number;
  seatPlanPublished: number;
  dutySittings: number;
  sittingsWithoutDuty: number;
}

export interface CentreDayShape {
  examId: string;
  dateKey: string;
  /** Every day with a written sitting or a seat plan, oldest first. */
  days: string[];
  /** The caller may record on any room (Office / Principal). */
  isOffice: boolean;
  /** Read-only watcher (supervisor): sees every room, acts on none. */
  readOnly: boolean;
  rooms: CentreRoomShape[];
  /** Only for the Office / Principal / supervisor. */
  setup: CentreSetupShape | null;
}

const idStr = (x: unknown): string => String(x);

async function namesOf(ids: (Types.ObjectId | string)[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.map(String))].filter((i) => Types.ObjectId.isValid(i));
  if (!uniq.length) return new Map();
  const users = await User.find({ _id: { $in: uniq } }, { name: 1, nameBn: 1 }).lean();
  return new Map(users.map((u) => [String(u._id), personName(u as { name?: string; nameBn?: string }, "—")]));
}

function reach(ctx: AppContext): { userId: string; isOffice: boolean; watcher: boolean } {
  if (!ctx.auth) throw new ExamCentreError("লগইন করুন");
  const isOffice = callerHasPermission(ctx.auth, "exam_results:assign");
  const watcher = !isOffice && callerHasPermission(ctx.auth, "exam_results:supervise");
  return { userId: ctx.auth.userId, isOffice, watcher };
}

async function mustExam(examId: string) {
  if (!Types.ObjectId.isValid(examId)) throw new ExamCentreError("পরীক্ষাটি পাওয়া যায়নি");
  const exam = await Exam.findById(examId, { _id: 1 }).lean();
  if (!exam) throw new ExamCentreError("পরীক্ষাটি পাওয়া যায়নি");
  return exam;
}

/** The earliest start and latest end of the given slots ("" when none carries a time). */
function spanOf(slots: IExamRoutineSlot[]): { start: string; end: string } {
  const starts = slots.map((s) => s.start).filter(Boolean).sort();
  const ends = slots.map((s) => s.end).filter(Boolean).sort();
  return { start: starts[0] ?? "", end: ends[ends.length - 1] ?? "" };
}

/** Scripts expected back: the room's papers scaled by the share of children present (two papers a child is fine). */
export function scriptsExpectedOf(total: number, seated: number, absent: number): number {
  return seated > 0 ? Math.round((total * (seated - absent)) / seated) : 0;
}

/** Every room of one exam day, as the caller may see it. `onlyKey` narrows to one room (after a write). */
async function buildDay(ctx: AppContext, examId: string, dateKey: string, onlyRoom?: number): Promise<CentreDayShape> {
  const { userId, isOffice, watcher } = reach(ctx);
  const exam = await mustExam(examId);
  const examOid = exam._id as Types.ObjectId;

  const [routine, plans, duties] = await Promise.all([
    ExamRoutine.findOne({ examId: examOid }, { slots: 1, publishedAt: 1 }).lean(),
    ExamSeatPlan.find({ examId: examOid }, { dateKey: 1, publishedAt: 1 }).lean(),
    ExamSittingDuty.find({ examId: examOid, kind: "WRITTEN" }).sort({ seat: 1 }).lean(),
  ]);
  const written = ((routine?.slots ?? []) as IExamRoutineSlot[]).filter((s) => s.kind === "WRITTEN");
  const days = [...new Set([...written.map((s) => s.dateKey), ...plans.map((p) => p.dateKey)])].sort();

  const seesAll = isOffice || watcher;
  const plan = await ExamSeatPlan.findOne({ examId: examOid, dateKey });
  const visiblePlan: IExamSeatPlan | null = plan && (seesAll || plan.publishedAt) ? plan : null;

  const rooms: CentreRoomShape[] = [];
  if (visiblePlan) {
    const chains = await statusOfPlans([visiblePlan._id as Types.ObjectId]);
    const dayDuties = duties.filter((d) => d.dateKey === dateKey);
    const dutyNames = await namesOf(dayDuties.map((d) => d.teacherId));
    const studentIds = [...new Set(chains.flatMap((c) => c.students.map((s) => s.studentId)))];
    const studs = studentIds.length ? await Student.find({ _id: { $in: studentIds } }, { classId: 1 }).lean() : [];
    const classOfStudent = new Map(studs.map((s) => [String(s._id), String(s.classId)]));
    const outNames = await namesOf((visiblePlan.papersOut ?? []).flatMap((o) => [o.byUserId, o.recordedBy]));

    for (const chain of chains) {
      if (onlyRoom !== undefined && chain.roomNo !== onlyRoom) continue;
      const classIds = new Set(chain.students.map((s) => classOfStudent.get(s.studentId)).filter((x): x is string => !!x));
      const roomDuties = dayDuties.filter((d) => classIds.has(idStr(d.classId)));
      const dutyList: CentreDutyShape[] = [];
      for (const d of roomDuties) {
        const uid = idStr(d.teacherId);
        if (dutyList.some((x) => x.userId === uid)) continue;
        dutyList.push({ userId: uid, name: dutyNames.get(uid) ?? "—", seat: d.seat });
      }
      const mine = chain.invigilatorUserId === userId || dutyList.some((d) => d.userId === userId);
      if (!seesAll && !mine) continue;

      const absentSet = new Set(chain.absentStudentIds);
      const absentNames = chain.students.filter((s) => absentSet.has(s.studentId)).map((s) => s.name);
      const seated = chain.students.length;
      const out = (visiblePlan.papersOut ?? []).find((o) => o.roomNo === chain.roomNo);
      const span = spanOf(written.filter((s) => s.dateKey === dateKey && classIds.has(idStr(s.classId))));
      rooms.push({
        planId: chain.planId,
        roomNo: chain.roomNo,
        roomTitle: chain.roomTitle,
        dateKey,
        start: span.start,
        end: span.end,
        papers: chain.counts,
        invigilatorUserId: chain.invigilatorUserId,
        invigilatorName: chain.invigilatorName,
        duties: dutyList,
        seated,
        absent: absentSet.size,
        absentNames,
        present: seated - absentSet.size,
        papersNeeded: chain.total,
        scriptsExpected: scriptsExpectedOf(chain.total, seated, absentSet.size),
        papersOut: out
          ? {
              count: out.count,
              byUserId: idStr(out.byUserId),
              byName: outNames.get(idStr(out.byUserId)) ?? "—",
              at: out.at.toISOString(),
              recordedByName: outNames.get(idStr(out.recordedBy)) ?? "—",
            }
          : null,
        canAct: isOffice || mine,
        chain,
      });
    }
    rooms.sort((a, b) => a.roomNo - b.roomNo);
  }

  let setup: CentreSetupShape | null = null;
  if (seesAll) {
    const keyOf = (x: { classId: unknown; dateKey: string; subject: string }) => `${idStr(x.classId)}|${x.dateKey}|${x.subject}`;
    const withDuty = new Set(duties.map(keyOf));
    setup = {
      routinePublished: !!routine?.publishedAt,
      routineSittings: written.length,
      seatPlanDays: plans.length,
      seatPlanPublished: plans.filter((p) => !!p.publishedAt).length,
      dutySittings: written.filter((s) => withDuty.has(keyOf(s))).length,
      sittingsWithoutDuty: written.filter((s) => !withDuty.has(keyOf(s))).length,
    };
  }
  return { examId: idStr(examOid), dateKey, days, isOffice, readOnly: watcher, rooms, setup };
}

/** One exam day of the Exam centre. `dateKey` defaults to today (Dhaka). */
export async function examCentreDay(ctx: AppContext, examId: string, dateKeyRaw?: string | null): Promise<CentreDayShape> {
  const dateKey = (dateKeyRaw ?? "").trim() || dhakaDayKey(new Date());
  if (!DATE_KEY.test(dateKey)) throw new ExamCentreError("তারিখ সঠিক নয়");
  return buildDay(ctx, examId, dateKey);
}

/**
 * Record (or correct) the question papers handed out in one room. The room's own invigilator or a sitting-duty
 * teacher of it may do it, and the Office for any room; a supervisor never. Not before the exam day.
 */
export async function recordExamPapersOut(
  ctx: AppContext,
  seatPlanId: string,
  roomNo: number,
  count: number,
  time?: string | null,
): Promise<CentreRoomShape> {
  const { userId, isOffice, watcher } = reach(ctx);
  if (watcher) throw new ExamCentreError("আপনি শুধু দেখতে পারবেন");
  if (!Types.ObjectId.isValid(seatPlanId)) throw new ExamCentreError("আসন পরিকল্পনাটি পাওয়া যায়নি");
  if (!Number.isInteger(count) || count < 0 || count > 999) throw new ExamCentreError("সংখ্যা সঠিক নয়");
  const hm = (time ?? "").trim();
  if (hm && !TIME_HM.test(hm)) throw new ExamCentreError("সময় সঠিক নয়");

  const plan = await ExamSeatPlan.findById(seatPlanId);
  if (!plan) throw new ExamCentreError("আসন পরিকল্পনাটি পাওয়া যায়নি");
  if (!isOffice && !plan.publishedAt) throw new ExamCentreError("আসন পরিকল্পনা এখনও প্রকাশ হয়নি");
  if (plan.dateKey > dhakaDayKey(new Date())) throw new ExamCentreError("পরীক্ষার দিনের আগে প্রশ্নপত্র বিতরণ লেখা যায় না");

  const chain = (await statusOfPlans([plan._id as Types.ObjectId])).find((c) => c.roomNo === roomNo);
  if (!chain) throw new ExamCentreError("কক্ষটি পাওয়া যায়নি");
  const day = await buildDay(ctx, String(plan.examId), plan.dateKey, roomNo);
  const room = day.rooms.find((r) => r.roomNo === roomNo);
  if (!room || !room.canAct) throw new ExamCentreError("কেবল এই কক্ষের পরিদর্শক বা অফিস প্রশ্নপত্র বিতরণ লিখতে পারবেন");

  const own = room.invigilatorUserId === userId || room.duties.some((d) => d.userId === userId);
  const by = own ? userId : room.invigilatorUserId || userId;
  const at = hm ? new Date(`${plan.dateKey}T${hm}:00+06:00`) : new Date();
  const row = { roomNo, count, byUserId: new Types.ObjectId(by), at, recordedBy: new Types.ObjectId(userId) };
  const rest = (plan.papersOut ?? []).filter((o) => o.roomNo !== roomNo);
  plan.papersOut = [...rest, row] as typeof plan.papersOut;
  plan.markModified("papersOut");
  await plan.save();
  await writeAudit({
    eventKind: "EXAM_PAPERS_OUT",
    actorId: userId,
    targetId: plan._id,
    targetKind: "ExamSeatPlan",
    meta: { roomNo, count, dateKey: plan.dateKey, needed: chain.total },
  });
  const fresh = await buildDay(ctx, String(plan.examId), plan.dateKey, roomNo);
  return fresh.rooms.find((r) => r.roomNo === roomNo)!;
}
