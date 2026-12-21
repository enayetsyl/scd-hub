/**
 * Exam centre resolvers ("পরীক্ষা কেন্দ্র", the exam-day area, owner 20 Dec 2026).
 *
 *   examCentreDay        — the Principal / Office (`exam_results:assign`), a read-only supervisor
 *                          (`exam_results:supervise`), or any invigilator (`exam_custody:hand_over`; the service
 *                          then narrows to the rooms they invigilate or hold a sitting duty for).
 *   recordExamPapersOut  — `exam_custody:papers_out`; the service allows only the room's own invigilator /
 *                          duty teacher, or the Office, and never a supervisor.
 *
 * Scripts are NOT handled here: the room's envelope chain keeps using giveExamEnvelope / returnExamRoomScripts /
 * acknowledgeExamEnvelopeReturn (examEnvelope.ts).
 */
import { builder } from "../../../schema";
import { ForbiddenError } from "../../../middleware/authz";
import {
  examCentreDay,
  recordExamPapersOut,
  ExamCentreError,
  type CentreDayShape,
  type CentreDutyShape,
  type CentrePapersOutShape,
  type CentreRoomShape,
  type CentreSetupShape,
} from "../services/ExamCentreService";
import { ExamError } from "../services/ExamService";
import { RoomRef as ChainRef } from "./examEnvelope";

function rethrow(err: unknown): never {
  if (err instanceof ExamCentreError || err instanceof ExamError) throw new ForbiddenError(err.message);
  throw err;
}

const PaperRef = builder.objectRef<{ label: string; count: number }>("ExamCentrePaper");
PaperRef.implement({
  fields: (t) => ({ label: t.exposeString("label"), count: t.exposeInt("count") }),
});

const DutyRef = builder.objectRef<CentreDutyShape>("ExamCentreDuty");
DutyRef.implement({
  description: "A teacher on a sitting duty (exam routine slot) of a class sitting in the room.",
  fields: (t) => ({ userId: t.exposeString("userId"), name: t.exposeString("name"), seat: t.exposeInt("seat") }),
});

const OutRef = builder.objectRef<CentrePapersOutShape>("ExamCentrePapersOut");
OutRef.implement({
  description: "Question papers handed out to the students of one room.",
  fields: (t) => ({
    count: t.exposeInt("count"),
    byUserId: t.exposeString("byUserId"),
    byName: t.exposeString("byName"),
    at: t.exposeString("at"),
    recordedByName: t.exposeString("recordedByName"),
  }),
});

const RoomRef = builder.objectRef<CentreRoomShape>("ExamCentreRoom");
RoomRef.implement({
  description: "One exam room of one exam day: invigilators, seat count, papers handed out, scripts collected.",
  fields: (t) => ({
    planId: t.exposeString("planId"),
    roomNo: t.exposeInt("roomNo"),
    roomTitle: t.exposeString("roomTitle"),
    dateKey: t.exposeString("dateKey"),
    start: t.exposeString("start"),
    end: t.exposeString("end"),
    papers: t.field({ type: [PaperRef], resolve: (r) => r.papers }),
    invigilatorUserId: t.exposeString("invigilatorUserId"),
    invigilatorName: t.exposeString("invigilatorName"),
    duties: t.field({ type: [DutyRef], resolve: (r) => r.duties }),
    seated: t.exposeInt("seated"),
    absent: t.exposeInt("absent"),
    absentNames: t.exposeStringList("absentNames"),
    present: t.exposeInt("present"),
    papersNeeded: t.exposeInt("papersNeeded"),
    scriptsExpected: t.exposeInt("scriptsExpected"),
    papersOut: t.field({ type: OutRef, nullable: true, resolve: (r) => r.papersOut }),
    canAct: t.exposeBoolean("canAct"),
    chain: t.field({ type: ChainRef, resolve: (r) => r.chain }),
  }),
});

const SetupRef = builder.objectRef<CentreSetupShape>("ExamCentreSetup");
SetupRef.implement({
  description: "Where the exam-day preparation stands (links to the existing setup screens).",
  fields: (t) => ({
    routinePublished: t.exposeBoolean("routinePublished"),
    routineSittings: t.exposeInt("routineSittings"),
    seatPlanDays: t.exposeInt("seatPlanDays"),
    seatPlanPublished: t.exposeInt("seatPlanPublished"),
    dutySittings: t.exposeInt("dutySittings"),
    sittingsWithoutDuty: t.exposeInt("sittingsWithoutDuty"),
  }),
});

const DayRef = builder.objectRef<CentreDayShape>("ExamCentreDay");
DayRef.implement({
  fields: (t) => ({
    examId: t.exposeString("examId"),
    dateKey: t.exposeString("dateKey"),
    days: t.exposeStringList("days"),
    isOffice: t.exposeBoolean("isOffice"),
    readOnly: t.exposeBoolean("readOnly"),
    rooms: t.field({ type: [RoomRef], resolve: (d) => d.rooms }),
    setup: t.field({ type: SetupRef, nullable: true, resolve: (d) => d.setup }),
  }),
});

builder.queryField("examCentreDay", (t) =>
  t.field({
    type: DayRef,
    description: "One exam day of the Exam centre (dateKey defaults to today). A plain teacher gets only their own rooms.",
    authScopes: { hasAnyPermission: ["exam_results:assign", "exam_results:supervise", "exam_custody:hand_over"] },
    args: { examId: t.arg.string({ required: true }), dateKey: t.arg.string({ required: false }) },
    resolve: async (_r, a, ctx) => {
      try {
        return await examCentreDay(ctx, a.examId, a.dateKey);
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("recordExamPapersOut", (t) =>
  t.field({
    type: RoomRef,
    description: "Record how many question papers were handed out in one room (replaces an earlier record). time = HH:mm, optional.",
    authScopes: { hasPermission: "exam_custody:papers_out" },
    args: {
      seatPlanId: t.arg.string({ required: true }),
      roomNo: t.arg.int({ required: true }),
      count: t.arg.int({ required: true }),
      time: t.arg.string({ required: false }),
    },
    resolve: async (_r, a, ctx) => {
      try {
        return await recordExamPapersOut(ctx, a.seatPlanId, a.roomNo, a.count, a.time);
      } catch (err) { rethrow(err); }
    },
  }),
);
