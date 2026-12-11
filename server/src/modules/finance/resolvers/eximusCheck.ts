/**
 * Eximus parallel-check resolvers (finance adoption S6). Upload an Eximus ledger CSV and read how it
 * compares with the app (writes nothing), or record each day's Eximus closing on the reconciliation
 * entries. RBAC reuses existing actions: the check = finance_ledger:view (+ qard:view for the Qard/IOU
 * ledgers); recording = reconciliation:create. No new action. Identity/operational plane (ADR-005).
 */
import { builder } from "../../../schema";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { callerHasPermission } from "@scd/shared";
import type { FinanceActor } from "../services/FinanceLedgerService";
import { checkEximus, recordEximusClosings, type EximusCheckInput, type EximusCheckResult, type RecordedSummary } from "../services/EximusCheckService";

const isControl = (ledger: string): boolean => ledger === "QARD_CONTROL" || ledger === "IOU_CONTROL";

function actorOf(ctx: AppContext): FinanceActor {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  return { userId: ctx.auth.userId, role: ctx.auth.role };
}

/** The Qard/IOU ledgers also need qard:view (the rows carry party names). */
function assertLedgerView(ctx: AppContext, ledger: string): void {
  if (!isControl(ledger)) return;
  if (!ctx.auth || !callerHasPermission(ctx.auth, "qard:view")) throw new ForbiddenError("Qard/IOU মিলের জন্য qard:view অনুমতি লাগে");
}

const RecordedRef = builder.objectRef<RecordedSummary>("FinanceEximusRecorded");
RecordedRef.implement({
  fields: (t) => ({
    batchId: t.string({ nullable: true, resolve: (r) => r.batchId }),
    written: t.exposeInt("written"),
    unchanged: t.exposeInt("unchanged"),
    replaced: t.exposeInt("replaced"),
  }),
});

interface CheckPayload {
  result: EximusCheckResult;
  recorded: RecordedSummary | null;
}
const CheckRef = builder.objectRef<CheckPayload>("FinanceEximusCheck");
CheckRef.implement({
  description: "Result of comparing an Eximus ledger file with the app (finance adoption S6).",
  fields: (t) => ({
    ledger: t.string({ resolve: (p) => p.result.ledger }),
    from: t.string({ resolve: (p) => p.result.from }),
    to: t.string({ resolve: (p) => p.result.to }),
    canRecord: t.boolean({ resolve: (p) => p.result.canRecord }),
    /** The full result (days, counts, the lists) as JSON — the screen parses it. */
    resultJson: t.string({ resolve: (p) => JSON.stringify(p.result) }),
    recorded: t.field({ type: RecordedRef, nullable: true, resolve: (p) => p.recorded }),
  }),
});

const checkArgs = (t: Parameters<Parameters<typeof builder.mutationField>[1]>[0]) => ({
  csv: t.arg.string({ required: true }),
  fileName: t.arg.string({ required: true }),
  ledger: t.arg.string({ required: true }),
  branch: t.arg.string({ required: false }),
  sidecar: t.arg.string({ required: false, description: "Optional lines `voucherNo,schoolId[,name]` so fee rows carry a student id." }),
  from: t.arg.string({ required: false }),
  to: t.arg.string({ required: false }),
});

const inputOf = (a: { csv: string; fileName: string; ledger: string; branch?: string | null; sidecar?: string | null; from?: string | null; to?: string | null }): EximusCheckInput => ({
  csvText: a.csv,
  fileName: a.fileName,
  ledger: a.ledger,
  branch: a.branch ?? null,
  sidecarText: a.sidecar ?? null,
  from: a.from ?? null,
  to: a.to ?? null,
});

builder.mutationField("financeEximusCheck", (t) =>
  t.field({
    type: CheckRef,
    description:
      "Compare an Eximus ledger CSV with the app per day (net + closing, known differences shown separately) and per item " +
      "(matched / in Eximus not in the app / in the app not in Eximus / ambiguous). Writes NOTHING. A mutation only because the " +
      "file travels in the body. Requires finance_ledger:view (+ qard:view for Qard/IOU ledgers).",
    authScopes: { hasPermission: "finance_ledger:view" },
    args: checkArgs(t),
    resolve: async (_root, args, ctx) => {
      assertLedgerView(ctx, args.ledger);
      return { result: await checkEximus(inputOf(args)), recorded: null };
    },
  }),
);

builder.mutationField("financeEximusRecordClosings", (t) =>
  t.field({
    type: CheckRef,
    description:
      "Run the same check, then write each active day's Eximus closing (Cash/Bank/Online only) onto that day's reconciliation " +
      "entry with the source file batch id. Recording a day/ledger again replaces the figure (latest upload wins); an unchanged " +
      "figure writes nothing. No posting is written. Requires finance_ledger:view and reconciliation:create. " +
      "Audited FINANCE_EXIMUS_CHECK_RECORDED.",
    authScopes: { hasPermission: "reconciliation:create" },
    args: checkArgs(t),
    resolve: async (_root, args, ctx) => {
      if (!ctx.auth || !callerHasPermission(ctx.auth, "finance_ledger:view")) throw new ForbiddenError("finance_ledger:view অনুমতি লাগে");
      assertLedgerView(ctx, args.ledger);
      const r = await recordEximusClosings(inputOf(args), actorOf(ctx));
      return { result: r.result, recorded: r.recorded };
    },
  }),
);
