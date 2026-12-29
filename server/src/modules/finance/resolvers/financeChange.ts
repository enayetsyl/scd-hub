/**
 * Undo requests (owner 27 Dec 2026): ask / withdraw for holders of finance_ledger:request_undo, the open list and
 * approve / refuse for the Principal (the service checks the role; a permission switch cannot grant it).
 */
import { builder } from "../../../schema";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { callerHasPermission, type CataloguePermission } from "@scd/shared";
import { pastDatedPage, type PastDatedRow } from "../services/PastDatedService";
import { FinanceImportBatch } from "../models/FinanceImportBatch";
import { assertQardCreate } from "./eximusImport";
import { pageRef } from "../../../pageRef";
import { FinanceError, type FinanceActor } from "../services/FinanceLedgerService";
import {
  requestUndo,
  requestChange,
  withdrawUndoRequest,
  approveUndoRequest,
  refuseUndoRequest,
  openUndoRequestsPage,
  myChangeRequestsPage,
  isUnfinished,
  isStillApplying,
  type FinanceChangeRequestRow,
} from "../services/FinanceChangeRequestService";
import { FinanceChangeRequest, type IFinanceChangeRequest } from "../models/FinanceChangeRequest";

/** Asking for a change needs what doing it needed before. */
const CHANGE_PERMISSION = {
  QARD_ADJUSTMENT: "qard:create",
  OPENING_BALANCE: "finance_ledger:settings",
  EXIMUS_IMPORT: "finance_ledger:create",
  SALARY_UNLINK: "finance_ledger:create",
  ONLINE_UNSETTLE: "reconciliation:create",
  ONLINE_MONTH_UNDO: "reconciliation:create",
  ONLINE_SETTLE: "reconciliation:create",
  ONLINE_MONTH_SETTLE: "reconciliation:create",
  BANK_LINE_IGNORE: "reconciliation:create",
  BANK_MATCH_CHANGE: "reconciliation:create",
  BUDGET_CHANGE: "budget:edit",
  FEE_SUPPORT_CHANGE: "fee_support:edit",
  FEE_PLAN_CHANGE: "finance_ledger:fee_plan",
  FEES_NOT_STARTED_CHANGE: "finance_ledger:fee_plan",
  BANK_STATEMENT_IMPORT: "reconciliation:create",
  BANK_LINE_NOTES: "reconciliation:create",
} as const satisfies Record<string, CataloguePermission>;
const ASKERS: CataloguePermission[] = [...new Set<CataloguePermission>(Object.values(CHANGE_PERMISSION))];

function parsePayload(json: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(json);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // falls through to the same answer
  }
  throw new FinanceError("অনুরোধের তথ্য বৈধ নয়");
}

function actorOf(ctx: AppContext): FinanceActor {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  return { userId: ctx.auth.userId, role: ctx.auth.role };
}

const UndoRequestRef = builder.objectRef<IFinanceChangeRequest>("FinanceChangeRequest");
UndoRequestRef.implement({
  description: "A request to change money data, waiting for (or answered by) the Principal.",
  fields: (t) => ({
    id: t.id({ resolve: (r) => r._id.toString() }),
    targetKind: t.exposeString("targetKind"),
    targetId: t.string({ resolve: (r) => r.targetId.toString() }),
    reason: t.exposeString("reason"),
    status: t.exposeString("status"),
    unfinished: t.boolean({ description: "Approved, but the change is not made yet.", resolve: (r) => isUnfinished(r) }),
    stillApplying: t.boolean({ description: "Unfinished and running: wait a few minutes before approving again.", resolve: (r) => isStillApplying(r) }),
    summary: t.exposeString("summary"),
    details: t.stringList({ resolve: (r) => r.details ?? [] }),
    amount: t.float({ nullable: true, resolve: (r) => r.amount ?? null }),
    decisionNote: t.string({ nullable: true, resolve: (r) => r.decisionNote ?? null }),
    decidedAt: t.string({ nullable: true, resolve: (r) => (r.decidedAt ? r.decidedAt.toISOString() : null) }),
    createdAt: t.string({ resolve: (r) => r.createdAt.toISOString() }),
  }),
});

const RowFeeLineRef = builder.objectRef<FinanceChangeRequestRow["feeLines"][number]>("FinanceChangeFeeLine");
RowFeeLineRef.implement({
  fields: (t) => ({
    head: t.exposeString("head"),
    amount: t.exposeFloat("amount"),
    setAmount: t.float({ nullable: true, resolve: (l) => l.setAmount }),
  }),
});

const UndoRowRef = builder.objectRef<FinanceChangeRequestRow>("FinanceChangeRequestRow");
UndoRowRef.implement({
  fields: (t) => ({
    request: t.field({ type: UndoRequestRef, resolve: (r) => r.request }),
    requestedByName: t.string({ nullable: true, resolve: (r) => r.requestedByName }),
    enteredByName: t.string({ nullable: true, resolve: (r) => r.enteredByName }),
    date: t.string({ nullable: true, resolve: (r) => r.date }),
    amount: t.float({ nullable: true, resolve: (r) => r.amount }),
    rowKind: t.string({ nullable: true, resolve: (r) => r.rowKind }),
    mode: t.string({ nullable: true, resolve: (r) => r.mode }),
    toLedger: t.string({ nullable: true, resolve: (r) => r.toLedger }),
    head: t.string({ nullable: true, resolve: (r) => r.head }),
    personName: t.string({ nullable: true, resolve: (r) => r.personName }),
    note: t.string({ nullable: true, resolve: (r) => r.note }),
    reversed: t.exposeBoolean("reversed"),
    payer: t.string({ nullable: true, resolve: (r) => r.payer }),
    providerName: t.string({ nullable: true, resolve: (r) => r.providerName }),
    feeLines: t.field({ type: [RowFeeLineRef], resolve: (r) => r.feeLines }),
  }),
});
const UndoPageRef = pageRef("FinanceChangeRequestPage", UndoRowRef);

builder.queryField("financeChangeRequestsPage", (t) =>
  t.field({
    type: UndoPageRef,
    description: "Open change requests, newest first, paged. PRINCIPAL only.",
    authScopes: { hasPermission: "finance_ledger:reverse" },
    args: { page: t.arg.int({ required: false }), pageSize: t.arg.int({ required: false }) },
    resolve: (_root, args, ctx) => openUndoRequestsPage({ page: args.page, pageSize: args.pageSize }, actorOf(ctx)),
  }),
);

builder.queryField("financeMyChangeRequestsPage", (t) =>
  t.field({
    type: UndoPageRef,
    description: "One's own change requests, every state, newest first, paged.",
    authScopes: { hasAnyPermission: ["finance_ledger:request_undo", ...ASKERS] },
    args: { page: t.arg.int({ required: false }), pageSize: t.arg.int({ required: false }) },
    resolve: (_root, args, ctx) => myChangeRequestsPage({ page: args.page, pageSize: args.pageSize }, actorOf(ctx)),
  }),
);

builder.mutationField("requestFinanceUndo", (t) =>
  t.field({
    type: UndoRequestRef,
    description: "Ask the Principal to undo a posting (reason required). Audited FINANCE_CHANGE_REQUESTED.",
    authScopes: { hasPermission: "finance_ledger:request_undo" },
    args: { postingId: t.arg.string({ required: true }), reason: t.arg.string({ required: true }) },
    resolve: (_root, args, ctx) => requestUndo({ targetKind: "POSTING", targetId: args.postingId, reason: args.reason }, actorOf(ctx)),
  }),
);

builder.mutationField("requestQardIouUndo", (t) =>
  t.field({
    type: UndoRequestRef,
    description: "Ask the Principal to undo a Qard/IOU entry (reason required). Audited FINANCE_CHANGE_REQUESTED.",
    authScopes: { hasPermission: "finance_ledger:request_undo" },
    args: { entryId: t.arg.string({ required: true }), reason: t.arg.string({ required: true }) },
    resolve: (_root, args, ctx) => requestUndo({ targetKind: "QARD", targetId: args.entryId, reason: args.reason }, actorOf(ctx)),
  }),
);

builder.mutationField("requestFinanceChange", (t) =>
  t.field({
    type: UndoRequestRef,
    description:
      "Ask the Principal for a change of money data (reason required). kind = a FINANCE_CHANGE_KINDS value other " +
      "than POSTING/QARD; payload = the JSON of the direct mutation's arguments. Needs the permission the direct " +
      "change needs. Audited FINANCE_CHANGE_REQUESTED.",
    authScopes: { hasAnyPermission: ASKERS },
    args: {
      kind: t.arg.string({ required: true }),
      payload: t.arg.string({ required: true }),
      reason: t.arg.string({ required: true }),
    },
    resolve: async (_root, args, ctx) => {
      const actor = actorOf(ctx);
      if (!(args.kind in CHANGE_PERMISSION)) throw new FinanceError("অজানা অনুরোধ");
      const kind = args.kind as keyof typeof CHANGE_PERMISSION;
      if (!callerHasPermission(ctx.auth!, CHANGE_PERMISSION[kind])) throw new ForbiddenError("এই কাজের অনুমতি আপনার নেই");
      const payload = parsePayload(args.payload);
      if (kind === "EXIMUS_IMPORT" && typeof payload.batchId === "string" && /^[a-f0-9]{24}$/i.test(payload.batchId)) {
        const b = await FinanceImportBatch.findById(payload.batchId).select("ledger").lean<{ ledger: string } | null>();
        if (b) assertQardCreate(ctx, b.ledger);
      }
      return requestChange({ targetKind: kind, payload, reason: args.reason }, actor);
    },
  }),
);

builder.mutationField("withdrawFinanceChangeRequest", (t) =>
  t.field({
    type: UndoRequestRef,
    description: "Take back one's own open request. Audited FINANCE_CHANGE_WITHDRAWN.",
    authScopes: { hasAnyPermission: ["finance_ledger:request_undo", ...ASKERS] },
    args: { requestId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      const actor = actorOf(ctx);
      // Taking a request back needs what asking for that kind needs.
      const req = /^[a-f0-9]{24}$/i.test(args.requestId) ? await FinanceChangeRequest.findById(args.requestId).select("targetKind").lean() : null;
      if (req) {
        const needs = req.targetKind === "POSTING" || req.targetKind === "QARD" ? "finance_ledger:request_undo" : CHANGE_PERMISSION[req.targetKind];
        if (!callerHasPermission(ctx.auth!, needs)) throw new ForbiddenError("এই কাজের অনুমতি আপনার নেই");
      }
      return withdrawUndoRequest(args.requestId, actor);
    },
  }),
);

builder.mutationField("approveFinanceChangeRequest", (t) =>
  t.field({
    type: UndoRequestRef,
    description: "Approve: makes the change that was asked for. PRINCIPAL only. Audited FINANCE_CHANGE_APPROVED.",
    authScopes: { hasPermission: "finance_ledger:reverse" },
    args: {
      requestId: t.arg.string({ required: true }),
      note: t.arg.string({ required: false }),
      shownWarnings: t.arg.stringList({ required: false }),
    },
    resolve: (_root, args, ctx) => approveUndoRequest(args.requestId, args.note ?? null, actorOf(ctx), args.shownWarnings ?? null),
  }),
);

builder.mutationField("refuseFinanceChangeRequest", (t) =>
  t.field({
    type: UndoRequestRef,
    description: "Refuse: nothing changes. PRINCIPAL only. Audited FINANCE_CHANGE_REFUSED.",
    authScopes: { hasPermission: "finance_ledger:reverse" },
    args: { requestId: t.arg.string({ required: true }), note: t.arg.string({ required: false }) },
    resolve: (_root, args, ctx) => refuseUndoRequest(args.requestId, args.note ?? null, actorOf(ctx)),
  }),
);

const PastDatedRowRef = builder.objectRef<PastDatedRow>("FinancePastDatedRow");
PastDatedRowRef.implement({
  fields: (t) => ({
    id: t.exposeID("id"),
    table: t.exposeString("table"),
    rowKind: t.exposeString("rowKind"),
    date: t.exposeString("date"),
    amount: t.exposeFloat("amount"),
    enteredByName: t.string({ nullable: true, resolve: (r) => r.enteredByName }),
    typedAt: t.exposeString("typedAt"),
    daysLate: t.exposeInt("daysLate"),
  }),
});
const PastDatedPageRef = pageRef("FinancePastDatedPage", PastDatedRowRef);

builder.queryField("financePastDatedPage", (t) =>
  t.field({
    type: PastDatedPageRef,
    description:
      "Hand-typed money rows dated before the day they were typed, newest typed first, paged; month (YYYY-MM) " +
      "filters by entry date. PRINCIPAL only, read only.",
    authScopes: { hasPermission: "finance_ledger:view" },
    args: { month: t.arg.string({ required: false }), page: t.arg.int({ required: false }), pageSize: t.arg.int({ required: false }) },
    resolve: (_root, args, ctx) => pastDatedPage({ month: args.month, page: args.page, pageSize: args.pageSize }, actorOf(ctx)),
  }),
);
