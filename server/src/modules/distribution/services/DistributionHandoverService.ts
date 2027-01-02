/**
 * Hand-overs between the office and a section's teacher. OUT office->teacher, BACK teacher->office.
 * A hand-over waits (SENT) until the other side counts it (CONFIRMED) or it is cancelled; both moves are
 * one conditional update from SENT, so two people can never both decide it. Nothing here blocks giving.
 */
import { isValidObjectId } from "mongoose";
import { callerHasPermission, type Permission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { queryPage, type Page } from "../../../lib/paging";
import { writeAudit } from "../../platform/services/AuditService";
import type { AuditEventKind } from "../../platform/models/Audit";
import { User } from "../../foundation/models/User";
import { Section } from "../../foundation/models/Section";
import { Class } from "../../foundation/models/Class";
import { DistributionHandover, type IDistributionHandover } from "../models/DistributionHandover";
import type { IDistributionPlan } from "../models/DistributionPlan";
import { DistributionError } from "../distributionText";
import { MAX_HANDOVER_QTY, type DistributionHandoverRow, type DistributionNumber } from "../types";
import { distributionAccountLines } from "./DistributionReadService";
import {
  assertDistributionRead,
  assertDistributionWrite,
  distributionSectionIds,
  distributionWriter,
  loadDistributionSection,
  ownDistributionSectionIds,
  requireDistributionPlan,
} from "./distributionScope";

export interface HandoversPageArgs { sectionId?: string | null; page?: number | null; pageSize?: number | null }
export interface SendHandoverInput { sectionId: string; lines: DistributionNumber[]; noteBn?: string | null; clientKey: string }
export interface ConfirmHandoverInput { handoverId: string; lines: DistributionNumber[] }
export interface CancelHandoverInput { handoverId: string; reasonBn: string }

type Kind = IDistributionHandover["kind"];

const holds = (ctx: AppContext, perm: Permission): boolean =>
  !!ctx.auth && ctx.auth.role !== "GUARDIAN" && callerHasPermission(ctx.auth, perm);

const isQty = (n: number): boolean => Number.isInteger(n) && n >= 0 && n <= MAX_HANDOVER_QTY;

/** The wire rows of some hand-overs, with what THIS caller may still do to each. */
async function toRows(
  ctx: AppContext,
  plan: IDistributionPlan,
  docs: IDistributionHandover[],
): Promise<DistributionHandoverRow[]> {
  if (!docs.length) return [];
  const userIds = docs.flatMap((d) => [d.sentById, d.confirmedById, d.cancelledById]).filter(Boolean);
  const [users, sections, own] = await Promise.all([
    User.find({ _id: { $in: userIds } }).select("name").lean(),
    Section.find({ _id: { $in: docs.map((d) => d.sectionId) } }).select("nameBn classId").lean(),
    ownDistributionSectionIds(ctx, plan),
  ]);
  const classes = await Class.find({ _id: { $in: sections.map((s) => s.classId) } }).select("level").lean();
  const names = new Map(users.map((u) => [String(u._id), u.name]));
  const sectionOf = new Map(sections.map((s) => [String(s._id), s]));
  const levelOf = new Map(classes.map((c) => [String(c._id), c.level]));
  const mayHandOver = holds(ctx, "distribution:hand_over");
  const mayReceive = holds(ctx, "distribution:receive");
  const writesAll = holds(ctx, "distribution:edit_all");
  const ownIds = new Set(own);
  const me = ctx.auth?.userId;
  const viewAs = !!ctx.auth?.impersonatorId;
  const name = (id: unknown): string | null => (id ? (names.get(String(id)) ?? "") : null);

  return docs.map((d) => {
    const section = sectionOf.get(String(d.sectionId));
    const open = d.status === "SENT" && !viewAs;
    const teacherSide = mayReceive && (writesAll || ownIds.has(String(d.sectionId)));
    return {
      id: String(d._id),
      sectionId: String(d.sectionId),
      classLevel: section ? (levelOf.get(String(section.classId)) ?? 0) : 0,
      sectionNameBn: section?.nameBn ?? "",
      kind: d.kind,
      status: d.status,
      lines: d.lines.map((l) => ({ itemKey: l.itemKey, qty: l.qty, confirmedQty: l.confirmedQty ?? null })),
      sentByName: name(d.sentById) ?? "",
      sentAt: d.sentAt.toISOString(),
      noteBn: d.noteBn ?? null,
      confirmedByName: name(d.confirmedById),
      confirmedAt: d.confirmedAt?.toISOString() ?? null,
      cancelledByName: name(d.cancelledById),
      cancelledAt: d.cancelledAt?.toISOString() ?? null,
      cancelReasonBn: d.cancelReasonBn ?? null,
      hasDifference: d.status === "CONFIRMED" && d.lines.some((l) => l.confirmedQty !== l.qty),
      canConfirm: open && String(d.sentById) !== me && (d.kind === "OUT" ? teacherSide : mayHandOver),
      canCancel: open && (d.kind === "OUT" ? mayHandOver : mayHandOver || teacherSide),
    };
  });
}

const toRow = async (ctx: AppContext, plan: IDistributionPlan, doc: IDistributionHandover) =>
  (await toRows(ctx, plan, [doc]))[0];

export async function distributionHandoversPage(
  ctx: AppContext,
  args: HandoversPageArgs,
): Promise<Page<DistributionHandoverRow>> {
  const plan = await requireDistributionPlan();
  const filter: Record<string, unknown> = { planId: plan._id };
  if (args.sectionId) {
    const { section } = await loadDistributionSection(plan, args.sectionId);
    await assertDistributionRead(ctx, plan, String(section._id));
    filter.sectionId = section._id;
  } else if (!holds(ctx, "distribution:view_all")) {
    filter.sectionId = { $in: await distributionSectionIds(ctx, plan) };
  }
  return queryPage<IDistributionHandover, DistributionHandoverRow>(
    DistributionHandover,
    filter,
    { sentAt: -1, _id: -1 },
    args,
    (docs) => toRows(ctx, plan, docs),
  );
}

async function audit(
  eventKind: AuditEventKind,
  writer: { userId: string; role: string },
  doc: IDistributionHandover,
): Promise<void> {
  await writeAudit({
    eventKind,
    actorId: writer.userId,
    actorRole: writer.role,
    targetId: doc._id,
    targetKind: "DistributionHandover",
    meta: {
      sectionId: String(doc.sectionId),
      items: doc.lines.length,
      qty: doc.lines.reduce((sum, l) => sum + (l.confirmedQty ?? l.qty), 0),
    },
  });
}

async function send(ctx: AppContext, kind: Kind, input: SendHandoverInput): Promise<DistributionHandoverRow> {
  const writer = distributionWriter(ctx);
  const plan = await requireDistributionPlan();
  const { section } = await loadDistributionSection(plan, input.sectionId);
  // The office hands over to any section; a return is the section's own.
  if (kind === "BACK") await assertDistributionWrite(ctx, plan, String(section._id));
  const { clientKey } = input;
  if (typeof clientKey !== "string" || clientKey.length < 8 || clientKey.length > 100) {
    throw new DistributionError("BAD_KEY");
  }

  // A repeat of a saved send is answered with it; a key used for something else is refused, not swallowed.
  const saved = async (): Promise<DistributionHandoverRow | null> => {
    const doc = await DistributionHandover.findOne({ sentById: writer.userId, clientKey }).lean<IDistributionHandover>();
    if (!doc) return null;
    if (doc.kind !== kind || String(doc.sectionId) !== String(section._id)) throw new DistributionError("BAD_KEY");
    return toRow(ctx, plan, doc);
  };
  const before = await saved();
  if (before) return before;

  const keys = input.lines.map((l) => l.itemKey);
  if (new Set(keys).size !== keys.length) throw new DistributionError("BAD_ROWS");
  const off = keys.filter((k) => !plan.items.some((i) => i.key === k && i.active));
  if (off.length) {
    // A switched-off item is never handed out, but what the teacher still holds can go back.
    const stock = kind === "BACK" ? await distributionAccountLines(plan, String(section._id)) : [];
    if (off.some((k) => !stock.some((l) => l.itemKey === k && l.left > 0))) throw new DistributionError("NO_ITEM");
  }
  if (input.lines.some((l) => !isQty(l.qty))) throw new DistributionError("BAD_QTY");
  const lines = input.lines.filter((l) => l.qty > 0).map((l) => ({ itemKey: l.itemKey, qty: l.qty }));
  if (!lines.length) throw new DistributionError("NO_ROWS");
  const noteBn = input.noteBn?.trim();
  if (noteBn && noteBn.length > 300) throw new DistributionError("BAD_ROWS");

  let doc: IDistributionHandover;
  try {
    const created = await DistributionHandover.create({
      planId: plan._id,
      sectionId: section._id,
      kind,
      lines,
      sentById: writer.userId,
      sentAt: new Date(),
      clientKey,
      ...(noteBn ? { noteBn } : {}),
    });
    doc = created.toObject();
  } catch (e) {
    if ((e as { code?: number }).code !== 11000) throw e;
    const first = await saved(); // the same send arrived twice at once
    if (!first) throw e;
    return first;
  }
  await audit(kind === "OUT" ? "DISTRIBUTION_HANDED_OVER" : "DISTRIBUTION_RETURNED", writer, doc);
  return toRow(ctx, plan, doc);
}

export async function handOverDistribution(ctx: AppContext, input: SendHandoverInput): Promise<DistributionHandoverRow> {
  return send(ctx, "OUT", input);
}
export async function returnDistribution(ctx: AppContext, input: SendHandoverInput): Promise<DistributionHandoverRow> {
  return send(ctx, "BACK", input);
}

async function findHandover(plan: IDistributionPlan, handoverId: string): Promise<IDistributionHandover> {
  if (!isValidObjectId(handoverId)) throw new DistributionError("BAD_ID");
  const doc = await DistributionHandover.findOne({ _id: handoverId, planId: plan._id }).lean<IDistributionHandover>();
  if (!doc) throw new DistributionError("NO_HANDOVER");
  return doc;
}

/** The counting side: the teacher for OUT, the office for BACK. */
async function confirm(ctx: AppContext, kind: Kind, input: ConfirmHandoverInput): Promise<DistributionHandoverRow> {
  const writer = distributionWriter(ctx);
  const plan = await requireDistributionPlan();
  const doc = await findHandover(plan, input.handoverId);
  // Kind before anything else: a teacher must not decide a return through "receive", nor the reverse.
  if (doc.kind !== kind) throw new DistributionError("NO_HANDOVER");
  if (kind === "OUT") await assertDistributionWrite(ctx, plan, String(doc.sectionId));
  if (String(doc.sentById) === writer.userId) throw new DistributionError("SELF_CONFIRM");

  const counted = new Map(input.lines.map((l) => [l.itemKey, l.qty]));
  if (
    counted.size !== input.lines.length ||
    counted.size !== doc.lines.length ||
    doc.lines.some((l) => !counted.has(l.itemKey))
  ) {
    throw new DistributionError("LINES_MISMATCH");
  }
  if (input.lines.some((l) => !isQty(l.qty))) throw new DistributionError("BAD_QTY");

  const updated = await DistributionHandover.findOneAndUpdate(
    { _id: doc._id, status: "SENT" },
    {
      $set: {
        status: "CONFIRMED",
        confirmedById: writer.userId,
        confirmedAt: new Date(),
        lines: doc.lines.map((l) => ({ itemKey: l.itemKey, qty: l.qty, confirmedQty: counted.get(l.itemKey) })),
      },
    },
    { new: true },
  ).lean<IDistributionHandover>();
  if (updated) {
    await audit(kind === "OUT" ? "DISTRIBUTION_RECEIVED" : "DISTRIBUTION_RETURN_ACCEPTED", writer, updated);
    return toRow(ctx, plan, updated);
  }

  const now = await findHandover(plan, input.handoverId);
  const repeat =
    now.status === "CONFIRMED" &&
    String(now.confirmedById) === writer.userId &&
    now.lines.every((l) => l.confirmedQty === counted.get(l.itemKey));
  if (!repeat) throw new DistributionError("ALREADY_DONE");
  return toRow(ctx, plan, now);
}

export async function receiveDistribution(ctx: AppContext, input: ConfirmHandoverInput): Promise<DistributionHandoverRow> {
  return confirm(ctx, "OUT", input);
}
export async function acceptDistributionReturn(ctx: AppContext, input: ConfirmHandoverInput): Promise<DistributionHandoverRow> {
  return confirm(ctx, "BACK", input);
}

export async function cancelDistributionHandover(
  ctx: AppContext,
  input: CancelHandoverInput,
): Promise<DistributionHandoverRow> {
  const writer = distributionWriter(ctx);
  const plan = await requireDistributionPlan();
  const doc = await findHandover(plan, input.handoverId);
  // The office takes back what it sent; a return is cancelled by its section or by the office.
  if (!holds(ctx, "distribution:hand_over")) {
    if (doc.kind === "OUT" || !holds(ctx, "distribution:receive")) throw new ForbiddenError();
    await assertDistributionWrite(ctx, plan, String(doc.sectionId));
  }
  const reason = (input.reasonBn ?? "").trim();
  if (reason.length < 3 || reason.length > 300) throw new DistributionError("NEED_REASON");

  const updated = await DistributionHandover.findOneAndUpdate(
    { _id: doc._id, status: "SENT" },
    { $set: { status: "CANCELLED", cancelledById: writer.userId, cancelledAt: new Date(), cancelReasonBn: reason } },
    { new: true },
  ).lean<IDistributionHandover>();
  if (updated) {
    await audit("DISTRIBUTION_HANDOVER_CANCELLED", writer, updated);
    return toRow(ctx, plan, updated);
  }

  const now = await findHandover(plan, input.handoverId);
  const repeat =
    now.status === "CANCELLED" && String(now.cancelledById) === writer.userId && now.cancelReasonBn === reason;
  if (!repeat) throw new DistributionError("ALREADY_DONE");
  return toRow(ctx, plan, now);
}
