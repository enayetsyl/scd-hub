/**
 * Online-payment settlement resolvers (finance adoption S3) — "online payments → bank".
 * View = reconciliation:view; auto-settle / manual settle / unsettle = reconciliation:create
 * (the existing finance permissions, like the bank statement, S2). Identity/operational plane;
 * no corpus path (ADR-005). Dates cross as ISO strings.
 */
import { builder } from "../../../schema";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import type { FinanceActor } from "../services/FinanceLedgerService";
import {
  onlineReceiptsPage,
  onlineTotals,
  ambiguousOnlineLines,
  autoSettleOnline,
  settleOnlineManual,
  unsettleOnline,
  settleOnlineToLine,
  settleOnlineMonthManual,
  monthSettleBatches,
  undoOnlineMonthSettle,
  type MonthSettleBatch,
  type OnlineReceiptRow,
  type OnlineTotals,
  type AmbiguousLine,
  type AutoSettleResult,
} from "../services/OnlineSettlementService";
import { pageRef } from "../../../pageRef";

function actorOf(ctx: AppContext): FinanceActor {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  return { userId: ctx.auth.userId, role: ctx.auth.role };
}

const ReceiptRef = builder.objectRef<OnlineReceiptRow>("OnlineReceiptSettlement");
ReceiptRef.implement({
  description: "One Sylhet online receipt and whether its money reached the bank (finance adoption S3).",
  fields: (t) => ({
    postingId: t.exposeID("postingId"),
    date: t.string({ resolve: (r) => r.date.toISOString() }),
    schoolId: t.string({ nullable: true, resolve: (r) => r.schoolId }),
    studentName: t.string({ nullable: true, resolve: (r) => r.studentName }),
    head: t.exposeString("head"),
    amount: t.exposeFloat("amount"),
    voucherNo: t.string({ nullable: true, resolve: (r) => r.voucherNo }),
    state: t.exposeString("state", { description: "PENDING | SETTLED | SETTLED_MANUAL | BEFORE_STATEMENTS" }),
    bankDate: t.string({ nullable: true, resolve: (r) => r.bankDate?.toISOString() ?? null }),
    bankLineId: t.string({ nullable: true, resolve: (r) => r.bankLineId }),
    batchFee: t.exposeFloat("batchFee"),
    batchSize: t.exposeInt("batchSize"),
    note: t.string({ nullable: true, resolve: (r) => r.note }),
    ageDays: t.int({ nullable: true, resolve: (r) => r.ageDays }),
  }),
});
const ReceiptPageRef = pageRef("OnlineReceiptSettlementPage", ReceiptRef);

const TotalsRef = builder.objectRef<OnlineTotals>("OnlineSettlementTotals");
TotalsRef.implement({
  fields: (t) => ({
    pendingCount: t.exposeInt("pendingCount"),
    pendingTotal: t.exposeFloat("pendingTotal"),
    oldestPendingDate: t.string({ nullable: true, resolve: (r) => r.oldestPendingDate?.toISOString() ?? null }),
    oldestPendingAgeDays: t.int({ nullable: true, resolve: (r) => r.oldestPendingAgeDays }),
    settledCount: t.exposeInt("settledCount"),
    settledTotal: t.exposeFloat("settledTotal"),
    manualCount: t.exposeInt("manualCount"),
    beforeStatementsCount: t.exposeInt("beforeStatementsCount"),
    beforeStatementsTotal: t.exposeFloat("beforeStatementsTotal"),
  }),
});

const AmbiguousRef = builder.objectRef<AmbiguousLine>("OnlineSettlementAmbiguous");
AmbiguousRef.implement({
  description: "A bank credit the app would not guess a receipt set for.",
  fields: (t) => ({
    lineId: t.exposeID("lineId"),
    bankDate: t.string({ resolve: (r) => r.bankDate.toISOString() }),
    credit: t.exposeFloat("credit"),
    reason: t.exposeString("reason", { description: "SEVERAL_FIT | TOO_MANY_CANDIDATES | RIVAL_LINE" }),
    candidateCount: t.exposeInt("candidateCount"),
    candidateTotal: t.exposeFloat("candidateTotal"),
  }),
});

const MonthBatchRef = builder.objectRef<MonthSettleBatch>("OnlineMonthSettleBatch");
MonthBatchRef.implement({
  description: "One \"settle a month by hand\" action that can still be undone as a whole.",
  fields: (t) => ({
    batchId: t.exposeID("batchId"),
    month: t.exposeString("month"),
    note: t.exposeString("note"),
    settledAt: t.string({ resolve: (r) => r.settledAt.toISOString() }),
    count: t.exposeInt("count"),
  }),
});

const AutoRef = builder.objectRef<AutoSettleResult>("OnlineAutoSettleResult");
AutoRef.implement({
  fields: (t) => ({
    settled: t.exposeInt("settled"),
    receiptsSettled: t.exposeInt("receiptsSettled"),
    ambiguous: t.exposeInt("ambiguous"),
  }),
});

builder.queryField("onlineReceiptsPage", (t) =>
  t.field({
    type: ReceiptPageRef,
    description: "One page of Sylhet online receipts with settlement state, pending first (D-#761). Filters: month (YYYY-MM), state (PENDING|SETTLED|SETTLED_MANUAL). Requires reconciliation:view.",
    authScopes: { hasPermission: "reconciliation:view" },
    args: { month: t.arg.string({ required: false }), state: t.arg.string({ required: false }), page: t.arg.int({ required: false }), pageSize: t.arg.int({ required: false }) },
    resolve: (_root, args) => onlineReceiptsPage(args),
  }),
);

builder.queryField("onlineSettlementTotals", (t) =>
  t.field({
    type: TotalsRef,
    description: "Collected online but not yet in the bank: count, total, oldest pending age (optionally one month). Requires reconciliation:view.",
    authScopes: { hasPermission: "reconciliation:view" },
    args: { month: t.arg.string({ required: false }) },
    resolve: (_root, args) => onlineTotals(args.month),
  }),
);

builder.queryField("onlineSettlementAmbiguous", (t) =>
  t.field({
    type: [AmbiguousRef],
    description: "Bank credits the matcher would not decide (several sets fit / too many candidates). Requires reconciliation:view.",
    authScopes: { hasPermission: "reconciliation:view" },
    resolve: () => ambiguousOnlineLines(),
  }),
);

builder.queryField("onlineMonthSettleBatches", (t) =>
  t.field({
    type: [MonthBatchRef],
    description: "Month settles done by hand that can still be undone (newest first; optional month YYYY-MM). Requires reconciliation:view.",
    authScopes: { hasPermission: "reconciliation:view" },
    args: { month: t.arg.string({ required: false }) },
    resolve: (_root, args) => monthSettleBatches(args.month),
  }),
);

builder.mutationField("autoSettleOnlinePayments", (t) =>
  t.field({
    type: AutoRef,
    description: "Match bank credit lines to online receipts (bank date 0–5 days after, gateway fee tolerance). Never guesses; re-running changes nothing. Requires reconciliation:create.",
    authScopes: { hasPermission: "reconciliation:create" },
    resolve: (_root, _args, ctx) => autoSettleOnline(actorOf(ctx)),
  }),
);

builder.mutationField("settleOnlineReceiptManual", (t) =>
  t.boolean({
    description: "Mark one online receipt as reached the bank, by hand, with a note. Requires reconciliation:create.",
    authScopes: { hasPermission: "reconciliation:create" },
    args: { postingId: t.arg.string({ required: true }), note: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      await settleOnlineManual(args.postingId, args.note, actorOf(ctx));
      return true;
    },
  }),
);

builder.mutationField("unsettleOnlineReceipt", (t) =>
  t.int({
    description: "Take an online receipt back to pending (a bank-settled one releases its whole bank line); returns how many holds were removed. Requires reconciliation:create.",
    authScopes: { hasPermission: "reconciliation:create" },
    args: { postingId: t.arg.string({ required: true }), note: t.arg.string({ required: false }) },
    resolve: (_root, args, ctx) => unsettleOnline(args.postingId, args.note, actorOf(ctx)),
  }),
);

builder.mutationField("settleOnlineMonthManual", (t) =>
  t.int({
    description: "Mark the month's before-statements online receipts (YYYY-MM) as reached the bank, by hand, with ONE note; refused when the month has pending receipts or statement lines; returns how many. Audited. Requires reconciliation:create.",
    authScopes: { hasPermission: "reconciliation:create" },
    args: { month: t.arg.string({ required: true }), note: t.arg.string({ required: true }) },
    resolve: (_root, args, ctx) => settleOnlineMonthManual(args.month, args.note, actorOf(ctx)),
  }),
);

builder.mutationField("undoOnlineMonthSettle", (t) =>
  t.int({
    description: "Undo a hand month settle as a whole (by its batch id): its receipts go back to before-statements / pending; returns how many. Audited. Requires reconciliation:create.",
    authScopes: { hasPermission: "reconciliation:create" },
    args: { batchId: t.arg.string({ required: true }) },
    resolve: (_root, args, ctx) => undoOnlineMonthSettle(args.batchId, actorOf(ctx)),
  }),
);

builder.mutationField("settleOnlineReceiptsToLine", (t) =>
  t.boolean({
    description: "Settle chosen online receipts against one bank credit line (same window + fee rules as auto). Requires reconciliation:create.",
    authScopes: { hasPermission: "reconciliation:create" },
    args: { lineId: t.arg.string({ required: true }), postingIds: t.arg.stringList({ required: true }) },
    resolve: async (_root, args, ctx) => {
      await settleOnlineToLine(args.lineId, args.postingIds, actorOf(ctx));
      return true;
    },
  }),
);
