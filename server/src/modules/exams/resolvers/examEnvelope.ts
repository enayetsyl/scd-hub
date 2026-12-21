/**
 * Room envelope handover resolvers ("খাম দিন", owner 30 Nov 2026).
 *
 *   giveExamEnvelope / examEnvelopeStatus / acknowledgeExamEnvelopeReturn — exam_routine:manage or exam_results:assign.
 *   returnExamRoomScripts / myExamEnvelopeStatus — exam_custody:hand_over / :acknowledge (the room's invigilator,
 *   enforced again in the service).
 *   The invigilator accepts the envelope itself with the existing acknowledgeExamCustodyHandover.
 */
import { builder } from "../../../schema";
import { ForbiddenError } from "../../../middleware/authz";
import {
  acknowledgeEnvelopeReturn,
  examEnvelopeStatus,
  giveEnvelope,
  myExamEnvelopeStatus,
  returnRoomScripts,
  type EnvelopeEventShape,
  type EnvelopeRoomStatusShape,
} from "../services/ExamEnvelopeService";
import { ExamError } from "../services/ExamService";

function rethrow(err: unknown): never {
  if (err instanceof ExamError) throw new ForbiddenError(err.message);
  throw err;
}

const CountRef = builder.objectRef<{ label: string; count: number }>("ExamEnvelopeHandoverCount");
CountRef.implement({
  fields: (t) => ({
    label: t.exposeString("label"),
    count: t.exposeInt("count"),
  }),
});

const EventRef = builder.objectRef<EnvelopeEventShape>("ExamEnvelopeHandoverEvent");
EventRef.implement({
  description: "One signature step of a room envelope: declared by the giver, counted by the receiver.",
  fields: (t) => ({
    eventId: t.exposeString("eventId"),
    declared: t.exposeInt("declared"),
    counted: t.int({ nullable: true, resolve: (e) => e.counted }),
    status: t.exposeString("status"),
    fromName: t.exposeString("fromName"),
    toName: t.exposeString("toName"),
    at: t.exposeString("at"),
    note: t.exposeString("note"),
  }),
});

const StudentRef = builder.objectRef<EnvelopeRoomStatusShape["students"][number]>("ExamEnvelopeSeatedStudent");
StudentRef.implement({
  description: "One child seated in an exam room (the invigilator names the absentees from these).",
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    name: t.exposeString("name"),
    schoolId: t.exposeString("schoolId"),
    classLabelBn: t.exposeString("classLabelBn"),
  }),
});

export const RoomRef = builder.objectRef<EnvelopeRoomStatusShape>("ExamEnvelopeHandoverRoom");
RoomRef.implement({
  description: "One exam room's envelope chain: given -> accepted -> scripts back -> accepted.",
  fields: (t) => ({
    planId: t.exposeString("planId"),
    examId: t.exposeString("examId"),
    dateKey: t.exposeString("dateKey"),
    roomNo: t.exposeInt("roomNo"),
    roomTitle: t.exposeString("roomTitle"),
    invigilatorUserId: t.exposeString("invigilatorUserId"),
    invigilatorName: t.exposeString("invigilatorName"),
    total: t.exposeInt("total"),
    counts: t.field({ type: [CountRef], resolve: (r) => r.counts }),
    envelope: t.field({ type: EventRef, nullable: true, resolve: (r) => r.envelope }),
    scriptsBack: t.field({ type: EventRef, nullable: true, resolve: (r) => r.scriptsBack }),
    unusedBack: t.field({ type: EventRef, nullable: true, resolve: (r) => r.unusedBack }),
    students: t.field({ type: [StudentRef], resolve: (r) => r.students }),
    absentStudentIds: t.stringList({ resolve: (r) => r.absentStudentIds }),
  }),
});

builder.queryField("examEnvelopeStatus", (t) =>
  t.field({
    type: [RoomRef],
    description: "Every room of one exam day with its envelope chain (Office).",
    authScopes: { hasAnyPermission: ["exam_routine:manage", "exam_results:assign"] },
    args: { seatPlanId: t.arg.string({ required: true }) },
    resolve: async (_r, a) => {
      try {
        return await examEnvelopeStatus(a.seatPlanId);
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.queryField("myExamEnvelopeStatus", (t) =>
  t.field({
    type: [RoomRef],
    description: "The caller's own invigilation rooms (published plans, today on) with their envelope chain.",
    authScopes: { hasPermission: "exam_custody:acknowledge" },
    resolve: async (_r, _a, ctx) => {
      try {
        return await myExamEnvelopeStatus(ctx);
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("giveExamEnvelope", (t) =>
  t.field({
    type: RoomRef,
    description: "Office hands one room's envelope to its invigilator (declared count = the room's question papers).",
    authScopes: { hasAnyPermission: ["exam_routine:manage", "exam_results:assign"] },
    args: { seatPlanId: t.arg.string({ required: true }), roomNo: t.arg.int({ required: true }) },
    resolve: async (_r, a, ctx) => {
      try {
        return await giveEnvelope(ctx, a.seatPlanId, a.roomNo);
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("returnExamRoomScripts", (t) =>
  t.field({
    type: RoomRef,
    description: "The room's invigilator hands back the answer scripts and (optionally) unused question papers.",
    authScopes: { hasPermission: "exam_custody:hand_over" },
    args: {
      seatPlanId: t.arg.string({ required: true }),
      roomNo: t.arg.int({ required: true }),
      scripts: t.arg.int({ required: true }),
      unused: t.arg.int({ required: true }),
      absentStudentIds: t.arg.stringList({ required: false }),
    },
    resolve: async (_r, a, ctx) => {
      try {
        return await returnRoomScripts(ctx, a.seatPlanId, a.roomNo, a.scripts, a.unused, a.absentStudentIds ?? []);
      } catch (err) { rethrow(err); }
    },
  }),
);

builder.mutationField("acknowledgeExamEnvelopeReturn", (t) =>
  t.field({
    type: RoomRef,
    description: "Office accepts the returned scripts / unused papers of a room with its own count (note when different).",
    authScopes: { hasAnyPermission: ["exam_routine:manage", "exam_results:assign"] },
    args: {
      eventId: t.arg.string({ required: true }),
      countedCount: t.arg.int({ required: true }),
      note: t.arg.string({ required: false }),
    },
    resolve: async (_r, a, ctx) => {
      try {
        return await acknowledgeEnvelopeReturn(ctx, a.eventId, a.countedCount, a.note ?? null);
      } catch (err) { rethrow(err); }
    },
  }),
);
