/**
 * ExamEnvelopeService — the room envelope handover ("খাম দিন", owner 30 Nov 2026).
 *
 * The Office hands each exam room's invigilator ONE envelope holding mixed papers (e.g. Book 1 x2,
 * Book 2 x2, Quranic x2 = 8). The teacher counts and accepts; after the exam the teacher hands back the
 * answer scripts (and any unused question papers) and the Office accepts them.
 *
 * Nothing new is stored beyond `ExamCustodyEvent.envelope` — the chain IS custody events (stages
 * QUESTION_ISSUE / SCRIPT_RETURN / QUESTION_RETURN_UNUSED), exam-wide (paperId null), so no per-paper
 * balance moves. The two-signature rules stay in `acknowledgeHandover`.
 */
import { Types } from "mongoose";
import { callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { bnNum } from "../../../lib/bnNum";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { personName } from "../../../lib/personName";
import { User } from "../../foundation/models/User";
import { ExamCustodyEvent, type IExamCustodyEnvelope, type IExamCustodyEvent } from "../models/ExamCustodyEvent";
import { ExamSeatPlan } from "../models/ExamSeatPlan";
import { acknowledgeHandover, recordHandover } from "./ExamCustodyService";
import { ExamError } from "./ExamService";
import { envelopesOfPlan, type EnvelopeStudentShape } from "./ExamSeatPlanService";
import { syncExamAttendance } from "./ExamAttendanceService";

const OFFICE_PERMS = ["exam_routine:manage", "exam_results:assign"] as const;
const hasOffice = (ctx: AppContext): boolean => !!ctx.auth && OFFICE_PERMS.some((p) => callerHasPermission(ctx.auth!, p));

export interface EnvelopeEventShape {
  eventId: string;
  declared: number;
  counted: number | null;
  /** PENDING_ACK | ACKNOWLEDGED | DISPUTED */
  status: string;
  fromName: string;
  toName: string;
  at: string;
  note: string;
}

export interface EnvelopeRoomStatusShape {
  planId: string;
  examId: string;
  dateKey: string;
  roomNo: number;
  roomTitle: string;
  invigilatorUserId: string;
  invigilatorName: string;
  total: number;
  counts: { label: string; count: number }[];
  envelope: EnvelopeEventShape | null;
  scriptsBack: EnvelopeEventShape | null;
  unusedBack: EnvelopeEventShape | null;
  /** Everyone seated in the room (D-#1709) - the invigilator names the absentees from this list. */
  students: EnvelopeStudentShape[];
  /** The absentees named when the scripts were handed back. */
  absentStudentIds: string[];
}

const LIVE = { $ne: "CANCELLED" } as const;

async function nameMap(ids: Types.ObjectId[]): Promise<Map<string, string>> {
  const users = ids.length ? await User.find({ _id: { $in: ids } }, { name: 1, nameBn: 1 }).lean() : [];
  return new Map(users.map((u) => [String(u._id), personName(u as { name?: string; nameBn?: string }, "—")]));
}

function eventShape(e: IExamCustodyEvent | undefined, names: Map<string, string>): EnvelopeEventShape | null {
  if (!e) return null;
  return {
    eventId: String(e._id),
    declared: e.declaredCount,
    counted: e.countedCount ?? null,
    status: e.status,
    fromName: names.get(String(e.fromUserId)) ?? "—",
    toName: names.get(String(e.toUserId)) ?? "—",
    at: e.handedOverAt.toISOString(),
    note: e.discrepancyNote ?? "",
  };
}

/** The envelope line shown on a custody row: "কক্ষ ৩ · বুক ২ ×২ · কুরআনিক ×২". */
export function envelopeLineOf(env: IExamCustodyEnvelope | undefined | null): string | null {
  if (!env) return null;
  const parts = (env.counts ?? []).map((c) => `${c.label} ×${bnNum(c.count)}`);
  return [`কক্ষ ${bnNum(env.roomNo)}`, ...parts].join(" · ");
}

async function chainOf(planIds: Types.ObjectId[]): Promise<IExamCustodyEvent[]> {
  return ExamCustodyEvent.find({ "envelope.seatPlanId": { $in: planIds }, status: LIVE }).sort({ handedOverAt: 1 });
}

/** The newest live event of a stage for one room (a DISPUTED one still counts: it is a record, not a retry slot). */
function pick(events: IExamCustodyEvent[], planId: string, roomNo: number, stage: string): IExamCustodyEvent | undefined {
  const rows = events.filter((e) => e.stage === stage && e.envelope && String(e.envelope.seatPlanId) === planId && e.envelope.roomNo === roomNo);
  return rows[rows.length - 1];
}

/** Exported for the Exam centre (ExamCentreService): the envelope chain of every room of the given plans. */
export async function statusOfPlans(planIds: Types.ObjectId[], onlyInvigilator?: string): Promise<EnvelopeRoomStatusShape[]> {
  const plans = await ExamSeatPlan.find({ _id: { $in: planIds } });
  const events = await chainOf(planIds);
  const names = await nameMap(events.flatMap((e) => [e.fromUserId, e.toUserId]));
  const out: EnvelopeRoomStatusShape[] = [];
  for (const plan of [...plans].sort((a, b) => a.dateKey.localeCompare(b.dateKey))) {
    const env = await envelopesOfPlan(plan);
    const pid = String(plan._id);
    for (const r of env.rooms) {
      if (r.total <= 0) continue;
      if (onlyInvigilator && r.invigilatorUserId !== onlyInvigilator) continue;
      out.push({
        planId: pid,
        examId: String(plan.examId),
        dateKey: plan.dateKey,
        roomNo: r.roomNo,
        roomTitle: r.title,
        invigilatorUserId: r.invigilatorUserId,
        invigilatorName: r.invigilatorName,
        total: r.total,
        counts: r.counts,
        envelope: eventShape(pick(events, pid, r.roomNo, "QUESTION_ISSUE"), names),
        scriptsBack: eventShape(pick(events, pid, r.roomNo, "SCRIPT_RETURN"), names),
        unusedBack: eventShape(pick(events, pid, r.roomNo, "QUESTION_RETURN_UNUSED"), names),
        students: r.students,
        absentStudentIds: (pick(events, pid, r.roomNo, "SCRIPT_RETURN")?.envelope?.absentStudentIds ?? []).map(String),
      });
    }
  }
  return out;
}

/** Office view: every room of one day with its envelope chain. */
export async function examEnvelopeStatus(seatPlanId: string): Promise<EnvelopeRoomStatusShape[]> {
  if (!Types.ObjectId.isValid(seatPlanId)) throw new ExamError("আসন পরিকল্পনাটি পাওয়া যায়নি");
  return statusOfPlans([new Types.ObjectId(seatPlanId)]);
}

/** The invigilator's own rooms (published plans, today on) with their envelope chain. */
export async function myExamEnvelopeStatus(ctx: AppContext): Promise<EnvelopeRoomStatusShape[]> {
  if (!ctx.auth) throw new ExamError("লগইন করুন");
  const me = new Types.ObjectId(ctx.auth.userId);
  const plans = await ExamSeatPlan.find(
    { publishedAt: { $ne: null }, dateKey: { $gte: dhakaDayKey(new Date()) }, "rooms.invigilatorUserId": me },
    { _id: 1 },
  ).lean();
  if (!plans.length) return [];
  return statusOfPlans(
    plans.map((p) => p._id as Types.ObjectId),
    ctx.auth.userId,
  );
}

async function roomOf(seatPlanId: string, roomNo: number) {
  if (!Types.ObjectId.isValid(seatPlanId)) throw new ExamError("আসন পরিকল্পনাটি পাওয়া যায়নি");
  const plan = await ExamSeatPlan.findById(seatPlanId);
  if (!plan) throw new ExamError("আসন পরিকল্পনাটি পাওয়া যায়নি");
  const env = await envelopesOfPlan(plan);
  const room = env.rooms.find((r) => r.roomNo === roomNo);
  if (!room) throw new ExamError("কক্ষটি পাওয়া যায়নি");
  return { plan, room };
}

const roomStatus = async (planId: Types.ObjectId, roomNo: number): Promise<EnvelopeRoomStatusShape> =>
  (await statusOfPlans([planId])).find((s) => s.roomNo === roomNo)!;

/** Office: hand one room's envelope to its invigilator. */
export async function giveEnvelope(ctx: AppContext, seatPlanId: string, roomNo: number): Promise<EnvelopeRoomStatusShape> {
  if (!hasOffice(ctx)) throw new ExamError("খাম দেওয়ার অনুমতি নেই");
  const actorId = ctx.auth!.userId;
  const { plan, room } = await roomOf(seatPlanId, roomNo);
  // The invigilator hands scripts back from "আমার পরীক্ষার ডিউটি", which lists PUBLISHED plans only.
  if (!plan.publishedAt) throw new ExamError("আগে আসন পরিকল্পনা প্রকাশ করুন — তারপর খাম দিন");
  if (!room.invigilatorUserId) throw new ExamError("এই কক্ষে পরিদর্শক ঠিক করা নেই");
  if (room.total <= 0) throw new ExamError("এই কক্ষে কোনো শিক্ষার্থী নেই");
  const live = await ExamCustodyEvent.findOne({
    "envelope.seatPlanId": plan._id,
    "envelope.roomNo": roomNo,
    stage: "QUESTION_ISSUE",
    status: LIVE,
  });
  if (live) throw new ExamError("এই কক্ষের খাম আগেই দেওয়া হয়েছে");

  await recordHandover(
    {
      examId: String(plan.examId),
      paperId: null,
      stage: "QUESTION_ISSUE",
      itemKind: "QUESTION_PAPER",
      toUserId: room.invigilatorUserId,
      declaredCount: room.total,
      envelope: { seatPlanId: plan._id, dateKey: plan.dateKey, roomNo, roomTitle: room.title, counts: room.counts },
    },
    actorId,
  );
  return roomStatus(plan._id, roomNo);
}

/** The room's invigilator hands back the answer scripts (and, optionally, unused question papers). */
export async function returnRoomScripts(
  ctx: AppContext,
  seatPlanId: string,
  roomNo: number,
  scripts: number,
  unused: number,
  absentStudentIds: string[] = [],
): Promise<EnvelopeRoomStatusShape> {
  if (!ctx.auth) throw new ExamError("লগইন করুন");
  const actorId = ctx.auth.userId;
  const { plan, room } = await roomOf(seatPlanId, roomNo);
  if (room.invigilatorUserId !== actorId) throw new ExamError("কেবল এই কক্ষের পরিদর্শক খাতা জমা দিতে পারবেন");
  if (!Number.isInteger(scripts) || scripts < 0 || !Number.isInteger(unused) || unused < 0) throw new ExamError("সংখ্যা সঠিক নয়");
  // D-#1709: each absentee must sit in THIS room (the plan's own seats), named once.
  const seated = new Set(room.students.map((x) => x.studentId));
  const absent = [...new Set(absentStudentIds)];
  if (absent.some((id) => !seated.has(id))) throw new ExamError("অনুপস্থিত শিক্ষার্থী এই কক্ষে বসেননি");

  const issue = await ExamCustodyEvent.findOne({
    "envelope.seatPlanId": plan._id,
    "envelope.roomNo": roomNo,
    stage: "QUESTION_ISSUE",
    status: LIVE,
  });
  if (!issue || (issue.status !== "ACKNOWLEDGED" && issue.status !== "DISPUTED")) {
    throw new ExamError("আগে খাম গ্রহণ করুন");
  }
  const already = await ExamCustodyEvent.findOne({
    "envelope.seatPlanId": plan._id,
    "envelope.roomNo": roomNo,
    stage: "SCRIPT_RETURN",
    status: LIVE,
  });
  if (already) throw new ExamError("এই কক্ষের খাতা আগেই জমা দেওয়া হয়েছে");

  const envelope: IExamCustodyEnvelope = { seatPlanId: plan._id, dateKey: plan.dateKey, roomNo, roomTitle: room.title, counts: room.counts };
  const scriptEnvelope: IExamCustodyEnvelope = { ...envelope, absentStudentIds: absent.map((id) => new Types.ObjectId(id)) };
  const base = { examId: String(plan.examId), paperId: null, toUserId: String(issue.fromUserId), envelope } as const;
  await recordHandover({ ...base, envelope: scriptEnvelope, stage: "SCRIPT_RETURN", itemKind: "ANSWER_SCRIPT", declaredCount: scripts }, actorId);
  if (unused > 0) {
    await recordHandover({ ...base, stage: "QUESTION_RETURN_UNUSED", itemKind: "QUESTION_PAPER", declaredCount: unused }, actorId);
  }
  // D-#1709: the invigilator's list is the day's attendance - best effort, never fails the hand-back.
  try {
    await syncExamAttendance(plan.dateKey);
  } catch (err) {
    console.error("[exam-attendance] sync after script return failed (hand-back unaffected):", err);
  }
  return roomStatus(plan._id, roomNo);
}

/**
 * Office accepts a returned envelope event (scripts / unused papers) — any holder of the Office
 * permissions may sign for the named receiver, but never the teacher who handed it back.
 */
export async function acknowledgeEnvelopeReturn(
  ctx: AppContext,
  eventId: string,
  countedCount: number,
  note: string | null,
): Promise<EnvelopeRoomStatusShape> {
  if (!hasOffice(ctx)) throw new ExamError("খাতা গ্রহণ করার অনুমতি নেই");
  if (!Types.ObjectId.isValid(eventId)) throw new ExamError("হস্তান্তর পাওয়া যায়নি");
  const ev = await ExamCustodyEvent.findById(eventId);
  if (!ev || !ev.envelope) throw new ExamError("হস্তান্তর পাওয়া যায়নি");
  if (ev.stage !== "SCRIPT_RETURN" && ev.stage !== "QUESTION_RETURN_UNUSED") throw new ExamError("এটি খাতা জমার হস্তান্তর নয়");
  if (ev.fromUserId.toString() === ctx.auth!.userId) throw new ExamError("যিনি জমা দিয়েছেন তিনি নিজে গ্রহণ করতে পারবেন না");
  await acknowledgeHandover(eventId, countedCount, note, ctx.auth!.userId, { anyActor: true });
  return roomStatus(ev.envelope.seatPlanId, ev.envelope.roomNo);
}
