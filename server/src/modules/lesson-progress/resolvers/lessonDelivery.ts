/**
 * Lesson-plan progress LP-1 resolvers (D-#820–#822). Marking rides the class-note mutations
 * (`publishClassNote` / `updateClassNote` take `lessonPlan`, see routineTriggers.ts); this file
 * holds the card's read, the shared types and the D-#952 school switch (default OFF).
 */
import { callerHasPermission } from "@scd/shared";
import { builder } from "../../../schema";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { ClassNote } from "../../routine/models/ClassNote";
import { RoutineSlot, type IRoutineSlot } from "../../routine/models/RoutineSlot";
import { resolveNoteAuthorization } from "../../routine/services/RoutineTriggerService";
import {
  lessonPlanForSlot,
  type LessonDeliveryView,
  type LessonPlanForSlot,
  type LessonPlanSessionView,
} from "../services/LessonDeliveryService";
import {
  lessonPlanQuestionSetting,
  setLessonPlanQuestionOn,
  type LessonPlanQuestionSetting,
} from "../services/LessonPlanQuestionSwitch";
import { sectionObjectiveRows } from "../services/ObjectiveLessonService";
import { writeAudit } from "../../platform/services/AuditService";
import { SectionObjectiveRowRef } from "./lessonObjectives";

const LessonPlanSessionRef = builder.objectRef<LessonPlanSessionView>("LessonPlanSession").implement({
  fields: (t) => ({
    key: t.exposeString("key"),
    chapter: t.exposeString("chapter"),
    anchorWord: t.exposeString("anchorWord"),
    chapterTitle: t.string({ nullable: true, resolve: (s) => s.chapterTitle }),
    sessionIndex: t.exposeInt("sessionIndex"),
    sessionOf: t.exposeInt("sessionOf"),
    titleBn: t.exposeString("titleBn"),
    artifactId: t.exposeString("artifactId"),
    /** OT-5: the objective codes this session teaches ([] = none). */
    loCodes: t.exposeStringList("loCodes"),
    finishedOn: t.exposeStringList("finishedOn"),
    startedOn: t.exposeStringList("startedOn"),
    /** Class-note auto-fill (all nullable: older apps do not ask). */
    objectiveBn: t.string({ nullable: true, resolve: (s) => s.objectiveBn }),
    homeworkBn: t.string({ nullable: true, resolve: (s) => s.homeworkBn }),
    homeworkMinutes: t.int({ nullable: true, resolve: (s) => s.homeworkMinutes }),
    homeworkNeedsPick: t.boolean({ nullable: true, resolve: (s) => s.homeworkNeedsPick }),
    topicCode: t.string({ nullable: true, resolve: (s) => s.topicCode }),
    isDraft: t.boolean({ nullable: true, resolve: (s) => s.isDraft }),
  }),
});

type DeliverySessionView = LessonDeliveryView["sessions"][number];
const LessonDeliverySessionRef = builder.objectRef<DeliverySessionView>("LessonDeliverySession").implement({
  fields: (t) => ({
    key: t.exposeString("key"),
    chapter: t.exposeString("chapter"),
    anchorWord: t.exposeString("anchorWord"),
    sessionIndex: t.exposeInt("sessionIndex"),
    sessionOf: t.exposeInt("sessionOf"),
    titleBn: t.exposeString("titleBn"),
    finished: t.exposeBoolean("finished"),
    /** OT-5 (D-#949): the codes snapshotted at marking ([] = the plan carried none then). */
    loCodes: t.exposeStringList("loCodes"),
  }),
});

export const LessonDeliveryRef = builder.objectRef<LessonDeliveryView>("LessonDelivery").implement({
  fields: (t) => ({
    noteId: t.exposeString("noteId"),
    dateKey: t.exposeString("dateKey"),
    sessions: t.field({ type: [LessonDeliverySessionRef], resolve: (d) => d.sessions }),
    noneReason: t.string({ nullable: true, resolve: (d) => d.noneReason }),
    noneNote: t.string({ nullable: true, resolve: (d) => d.noneNote }),
  }),
});

const LessonPlanForSlotRef = builder.objectRef<LessonPlanForSlot>("LessonPlanForSlot").implement({
  fields: (t) => ({
    applies: t.exposeBoolean("applies"),
    sessions: t.field({ type: [LessonPlanSessionRef], resolve: (p) => p.sessions }),
    suggestedKey: t.string({ nullable: true, resolve: (p) => p.suggestedKey }),
    delivery: t.field({ type: LessonDeliveryRef, nullable: true, resolve: (p) => p.delivery }),
    /** OT-5 (mock 6): this শাখা's state per code the plan carries — taught on / not yet, absent that day.
     *  Lazy (only a caller that asks pays for it); [] when the plan carries no codes. Rides the card's gate. */
    objectives: t.field({
      type: [SectionObjectiveRowRef],
      resolve: (p) =>
        p.applies && p.sectionId && p.subject && p.sessions.some((s) => s.loCodes.length > 0)
          ? sectionObjectiveRows(p.sectionId, p.subject, { classLevel: p.classLevel ?? null, planOnly: true })
          : [],
    }),
  }),
});

const LessonPlanSessionInput = builder.inputType("LessonPlanSessionInput", {
  fields: (t) => ({
    key: t.string({ required: true }),
    finished: t.boolean({ required: true }),
  }),
});

/** The class note's lesson-plan answer: sessions, OR a reason (D-#821). */
export const LessonPlanInputRef = builder.inputType("LessonPlanInput", {
  fields: (t) => ({
    sessions: t.field({ type: [LessonPlanSessionInput], required: false }),
    noneReason: t.string({ required: false }),
    noneNote: t.string({ required: false }),
  }),
});

function parseDate(s: string): Date {
  const d = new Date(s);
  if (isNaN(d.getTime())) throw new Error("Invalid date");
  return d;
}

/** Slot teacher / cover / class_note:edit_all — or the author of that day's note (the archive edit path). */
async function assertMayMarkSlot(ctx: AppContext, slotId: string, date: Date): Promise<IRoutineSlot> {
  const canManage = callerHasPermission(ctx.auth!, "class_note:edit_all");
  try {
    return await resolveNoteAuthorization({ slotId, date, actorId: ctx.auth!.userId, canManage });
  } catch (e) {
    if (!(e instanceof ForbiddenError)) throw e;
    const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const dayEnd = new Date(dayStart.getTime() + 24 * 3600 * 1000 - 1);
    const own = await ClassNote.exists({ slotId, date: { $gte: dayStart, $lte: dayEnd }, publishedBy: ctx.auth!.userId });
    if (!own) throw e;
    return (await RoutineSlot.findById(slotId).lean()) as unknown as IRoutineSlot;
  }
}

// --- D-#952: the school switch "ক্লাস নোটে পাঠ পরিকল্পনার প্রশ্ন" (default OFF) ----------------

const LessonPlanQuestionSettingRef = builder.objectRef<LessonPlanQuestionSetting>("LessonPlanQuestionSetting").implement({
  fields: (t) => ({
    on: t.exposeBoolean("on"),
    updatedAt: t.string({ nullable: true, resolve: (s) => (s.updatedAt ? new Date(s.updatedAt).toISOString() : null) }),
  }),
});

builder.queryField("lessonPlanQuestionSetting", (t) =>
  t.field({
    type: LessonPlanQuestionSettingRef,
    description:
      "D-#952: whether the class note asks which session plan was taught. OFF by default (a missing row is OFF). " +
      "Readable by class-note writers (the archive hides the session correction while off), lesson-progress viewers " +
      "and whoever may switch it.",
    authScopes: {
      hasAnyPermission: [
        "class_note:create", "class_note:edit", "class_note:edit_all",
        "lesson_progress:view", "lesson_progress:view_all", "reports:lesson_progress", "routine:settings",
      ],
    },
    resolve: () => lessonPlanQuestionSetting(),
  }),
);

builder.mutationField("setLessonPlanQuestionOn", (t) =>
  t.field({
    type: LessonPlanQuestionSettingRef,
    description:
      "D-#952: switch the class note's lesson-plan question on or off for the whole school (routine:settings — " +
      "Principal and Office by default). Off: no class note asks or records a session; existing marks stay readable.",
    authScopes: { hasPermission: "routine:settings" },
    args: { on: t.arg.boolean({ required: true }) },
    resolve: async (_r, args, ctx) => {
      if (!ctx.auth || !callerHasPermission(ctx.auth, "routine:settings")) throw new ForbiddenError();
      const before = await lessonPlanQuestionSetting();
      const after = await setLessonPlanQuestionOn(args.on, ctx.auth.userId);
      if (before.on !== after.on) {
        await writeAudit({
          eventKind: "LESSON_PLAN_QUESTION_SET",
          actorId: ctx.auth.userId,
          targetKind: "LessonProgressConfig",
          meta: { on: after.on },
        });
      }
      return after;
    },
  }),
);

builder.queryField("lessonPlanForSlot", (t) =>
  t.field({
    type: LessonPlanForSlotRef,
    description:
      "LP-1 (D-#820): the class × subject's session plans in book order with this শাখা's progress, the suggested " +
      "next session and this slot × date's own marks. `applies: false` = no lesson plan, no answer needed.",
    authScopes: { hasAnyPermission: ["class_note:create", "class_note:edit", "class_note:edit_all"] },
    args: { slotId: t.arg.string({ required: true }), date: t.arg.string({ required: true }) },
    resolve: async (_r, args, ctx) => {
      const date = parseDate(args.date);
      const slot = await assertMayMarkSlot(ctx, args.slotId, date);
      return lessonPlanForSlot(slot, date);
    },
  }),
);
