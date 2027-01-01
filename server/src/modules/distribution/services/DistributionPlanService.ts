/**
 * Plan settings (`distribution:manage`, gated in the resolver): items, numbers per section,
 * responsible teacher, exceptions per child. None of these touches what was already given.
 */
import { randomInt } from "crypto";
import { isValidObjectId, Types } from "mongoose";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { writeAudit } from "../../platform/services/AuditService";
import { Student } from "../../foundation/models/Student";
import { User } from "../../foundation/models/User";
import { DistributionPlan, type IDistributionPlan } from "../models/DistributionPlan";
import { DistributionSectionPlan } from "../models/DistributionSectionPlan";
import { DistributionChildRecord } from "../models/DistributionChildRecord";
import { DistributionError } from "../distributionText";
import { ITEM_KEY_RE, MAX_CHILD_QTY, type DistributionNumber } from "../types";
import { loadDistributionSection, requireDistributionPlan } from "./distributionScope";

export interface SaveItemInput { itemKey?: string | null; nameBn: string; active: boolean }
export interface SetNumbersInput { sectionId: string; lines: DistributionNumber[] }
export interface SetTeacherInput { sectionId: string; teacherId?: string | null }
export interface SetExceptionInput { studentId: string; itemKey: string; qty?: number | null }

const MAX_NAME = 60;
const KEY_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

type Item = IDistributionPlan["items"][number];
type VersionedPlan = IDistributionPlan & { __v?: number };

const newItemKey = (): string => "x" + Array.from({ length: 8 }, () => KEY_CHARS[randomInt(KEY_CHARS.length)]).join("");
const cleanName = (s: string): string => s.normalize("NFC").replace(/\s+/g, " ").trim();
const sameName = (a: string, b: string): boolean => cleanName(a).toLowerCase() === cleanName(b).toLowerCase();
const isDuplicateKey = (e: unknown): boolean => (e as { code?: number } | null)?.code === 11000;

async function audit(ctx: AppContext, targetKind: string, targetId: Types.ObjectId | string, meta: Record<string, unknown>) {
  await writeAudit({
    eventKind: "DISTRIBUTION_PLAN_CHANGED",
    actorId: ctx.auth!.userId,
    actorRole: ctx.auth!.role,
    targetKind,
    targetId,
    meta,
  });
}

/** Two first writes of the same row at once: the loser of the unique index tries again and updates. */
async function upsertOnce(write: () => Promise<unknown>): Promise<void> {
  try {
    await write();
  } catch (e) {
    if (!isDuplicateKey(e)) throw e;
    await write();
  }
}

function requireItem(plan: IDistributionPlan, itemKey: string, { activeOnly }: { activeOnly: boolean }): Item {
  const item = ITEM_KEY_RE.test(itemKey) ? plan.items.find((i) => i.key === itemKey) : undefined;
  if (!item || (activeOnly && !item.active)) throw new DistributionError("NO_ITEM");
  return item;
}

const validQty = (q: number): boolean => Number.isInteger(q) && q >= 0 && q <= MAX_CHILD_QTY;

export async function saveDistributionItem(ctx: AppContext, input: SaveItemInput): Promise<boolean> {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  const nameBn = cleanName(input.nameBn ?? "");
  if (!nameBn || nameBn.length > MAX_NAME) throw new DistributionError("BAD_NAME");

  // The item list is one array: write it only if nobody else did since we read it.
  for (let attempt = 0; attempt < 5; attempt++) {
    const plan = (await requireDistributionPlan()) as VersionedPlan;
    const items: Item[] = plan.items.map((i) => ({ key: i.key, nameBn: i.nameBn, order: i.order, active: i.active }));
    let key = input.itemKey || "";
    if (key) requireItem(plan, key, { activeOnly: false });
    if (items.some((i) => i.key !== key && sameName(i.nameBn, nameBn))) throw new DistributionError("SAME_NAME");

    if (key) {
      Object.assign(items.find((i) => i.key === key)!, { nameBn, active: input.active });
    } else {
      key = newItemKey();
      items.push({ key, nameBn, order: Math.max(0, ...items.map((i) => i.order)) + 1, active: input.active });
    }
    const res = await DistributionPlan.updateOne({ _id: plan._id, __v: plan.__v ?? 0 }, { $set: { items }, $inc: { __v: 1 } });
    if (res.matchedCount === 1) {
      await audit(ctx, "DistributionPlan", plan._id, { itemKey: key, active: input.active });
      return true;
    }
  }
  throw new DistributionError("CHANGED");
}

export async function setDistributionNumbers(ctx: AppContext, input: SetNumbersInput): Promise<boolean> {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  const plan = await requireDistributionPlan();
  const { section } = await loadDistributionSection(plan, input.sectionId);
  if (input.lines.length === 0) throw new DistributionError("NO_ROWS");
  const set: Record<string, number> = {};
  for (const line of input.lines) {
    requireItem(plan, line.itemKey, { activeOnly: true });
    if (`numbers.${line.itemKey}` in set) throw new DistributionError("BAD_ROWS");
    if (!validQty(line.qty)) throw new DistributionError("BAD_QTY");
    set[`numbers.${line.itemKey}`] = line.qty;
  }
  // Dot paths: only the listed items change, even when someone else saves another item at once.
  await upsertOnce(() =>
    DistributionSectionPlan.updateOne({ planId: plan._id, sectionId: section._id }, { $set: set }, { upsert: true }),
  );
  await audit(ctx, "Section", section._id, { planId: String(plan._id), count: input.lines.length });
  return true;
}

export async function setDistributionTeacher(ctx: AppContext, input: SetTeacherInput): Promise<boolean> {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  const plan = await requireDistributionPlan();
  const { section } = await loadDistributionSection(plan, input.sectionId);
  const teacherId = input.teacherId || null;
  if (teacherId) {
    if (!isValidObjectId(teacherId)) throw new DistributionError("BAD_ID");
    const teacher = await User.exists({
      _id: teacherId,
      active: true,
      $or: [{ role: "TEACHER" }, { additionalTemplates: "TEACHER" }],
    });
    if (!teacher) throw new DistributionError("NO_TEACHER");
  }
  await upsertOnce(() =>
    DistributionSectionPlan.updateOne(
      { planId: plan._id, sectionId: section._id },
      teacherId ? { $set: { responsibleTeacherId: teacherId } } : { $unset: { responsibleTeacherId: 1 } },
      { upsert: true },
    ),
  );
  await audit(ctx, "Section", section._id, { planId: String(plan._id), teacherId });
  return true;
}

export async function setDistributionException(ctx: AppContext, input: SetExceptionInput): Promise<boolean> {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  const plan = await requireDistributionPlan();
  if (!input.studentId || !isValidObjectId(input.studentId)) throw new DistributionError("BAD_ID");
  const qty = input.qty ?? null;
  // Clearing is allowed for an item that was switched off meanwhile; setting is not.
  requireItem(plan, input.itemKey, { activeOnly: qty !== null });
  if (qty !== null && !validQty(qty)) throw new DistributionError("BAD_QTY");
  const student = await Student.findOne({ _id: input.studentId, active: true }).select("sectionId").lean();
  if (!student) throw new DistributionError("NO_STUDENT");
  await loadDistributionSection(plan, String(student.sectionId));

  const path = `overrides.${input.itemKey}`;
  await upsertOnce(() =>
    DistributionChildRecord.updateOne(
      { planId: plan._id, studentId: student._id },
      qty === null ? { $unset: { [path]: 1 } } : { $set: { [path]: qty } },
      { upsert: true },
    ),
  );
  await audit(ctx, "Student", student._id, { planId: String(plan._id), itemKey: input.itemKey, qty });
  return true;
}
