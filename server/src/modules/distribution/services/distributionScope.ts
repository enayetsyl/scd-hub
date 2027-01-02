/**
 * Who may read and write which section. Own section = the responsible teacher, or the class teacher.
 * Never assertCanRead / assertCanWrite: those also let every subject teacher of the section in.
 */
import { isValidObjectId } from "mongoose";
import { callerHasPermission, type Permission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { ForbiddenError, isClassTeacher } from "../../../middleware/authz";
import { currentAcademicYearId } from "../../foundation/services/currentYear";
import { Section, type ISection } from "../../foundation/models/Section";
import { Class } from "../../foundation/models/Class";
import { DistributionPlan, type IDistributionPlan } from "../models/DistributionPlan";
import { DistributionSectionPlan } from "../models/DistributionSectionPlan";
import { DistributionError } from "../distributionText";

export const holds = (ctx: AppContext, perm: Permission): boolean =>
  !!ctx.auth && ctx.auth.role !== "GUARDIAN" && callerHasPermission(ctx.auth, perm);

/** The current academic year's plan, or null (also when no year is current). */
export async function currentDistributionPlan(): Promise<IDistributionPlan | null> {
  const academicYearId = await currentAcademicYearId();
  if (!academicYearId) return null;
  return DistributionPlan.findOne({ academicYearId }).lean<IDistributionPlan>();
}

export async function requireDistributionPlan(): Promise<IDistributionPlan> {
  const plan = await currentDistributionPlan();
  if (!plan) throw new DistributionError("NO_PLAN");
  return plan;
}

/** An active section of a class in the plan's year. */
export async function loadDistributionSection(
  plan: IDistributionPlan,
  sectionId: string,
): Promise<{ section: ISection; classLevel: number }> {
  if (!sectionId || !isValidObjectId(sectionId)) throw new DistributionError("BAD_ID");
  const section = await Section.findOne({ _id: sectionId, active: true }).lean<ISection>();
  const cls = section
    ? await Class.findOne({ _id: section.classId, academicYearId: plan.academicYearId }).select("level").lean()
    : null;
  if (!section || !cls) throw new DistributionError("NO_SECTION");
  return { section, classLevel: cls.level };
}

async function activeSectionsOfYear(plan: IDistributionPlan): Promise<Array<{ id: string; classTeacherId: string | null }>> {
  const classes = await Class.find({ academicYearId: plan.academicYearId }).select("_id").lean();
  const sections = await Section.find({ classId: { $in: classes.map((c) => c._id) }, active: true })
    .select("_id classTeacherId")
    .lean();
  return sections.map((s) => ({ id: String(s._id), classTeacherId: s.classTeacherId ? String(s.classTeacherId) : null }));
}

export async function ownDistributionSectionIds(ctx: AppContext, plan: IDistributionPlan): Promise<string[]> {
  if (!ctx.auth || ctx.auth.role === "GUARDIAN") return [];
  const userId = ctx.auth.userId;
  const [sections, chosen] = await Promise.all([
    activeSectionsOfYear(plan),
    DistributionSectionPlan.find({ planId: plan._id, responsibleTeacherId: userId }).select("sectionId").lean(),
  ]);
  const responsible = new Set(chosen.map((c) => String(c.sectionId)));
  return sections.filter((s) => responsible.has(s.id) || isClassTeacher(s.classTeacherId, userId)).map((s) => s.id);
}

/** Every active section of the year with view_all, else the caller's own. */
export async function distributionSectionIds(ctx: AppContext, plan: IDistributionPlan): Promise<string[]> {
  if (holds(ctx, "distribution:view_all")) return (await activeSectionsOfYear(plan)).map((s) => s.id);
  return ownDistributionSectionIds(ctx, plan);
}

async function assertReach(ctx: AppContext, plan: IDistributionPlan, sectionId: string, reach: Permission): Promise<void> {
  if (holds(ctx, reach)) return;
  if (!(await ownDistributionSectionIds(ctx, plan)).includes(String(sectionId))) throw new ForbiddenError();
}

export async function assertDistributionRead(ctx: AppContext, plan: IDistributionPlan, sectionId: string): Promise<void> {
  await assertReach(ctx, plan, sectionId, "distribution:view_all");
}

export async function assertDistributionWrite(ctx: AppContext, plan: IDistributionPlan, sectionId: string): Promise<void> {
  await assertReach(ctx, plan, sectionId, "distribution:edit_all");
}

/** The real person who writes. "View as" is refused: the record must name them. */
export function distributionWriter(ctx: AppContext): { userId: string; role: string } {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  if (ctx.auth.impersonatorId) throw new DistributionError("VIEW_AS");
  return { userId: ctx.auth.userId, role: ctx.auth.role };
}
