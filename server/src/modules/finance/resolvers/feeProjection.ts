/**
 * Fee projection resolvers (owner 28 Dec 2026).
 *
 * The year's fees against the expenses (staff pay included).
 * BOTH actions are LOCKED (Principal only).
 * Requires fee_projection:view / fee_projection:complete_month.
 * Audited FINANCE_MONTH_COMPLETED / FINANCE_MONTH_REOPENED.
 */
import { builder } from "../../../schema";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import {
  feeProjection,
  setMonthComplete,
  type FeeProjectionResult,
} from "../services/FeeProjectionService";
import {
  MONTHLY_FEE_HEADS,
  type ProjectionMonth,
  type EstimateLine,
  type Projection,
} from "../feeProjectionMath";
import { FinanceError, type FinanceActor } from "../services/FinanceLedgerService";

function actorOf(ctx: AppContext): FinanceActor {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  return { userId: ctx.auth.userId, role: ctx.auth.role };
}

// --- Output types -----------------------------------------------------------

const EstimateLineRef = builder.objectRef<EstimateLine>("FinanceProjectionEstimateLine");
EstimateLineRef.implement({
  description: "One estimated expense line for the next open month.",
  fields: (t) => ({
    head: t.exposeString("head"),
    amount: t.exposeFloat("amount"),
    source: t.exposeString("source"),
  }),
});

const EstimateRef = builder.objectRef<Projection["estimate"]>("FinanceProjectionEstimate");
EstimateRef.implement({
  description: "Estimated expenses for the next open month (or the last open month if none ahead).",
  fields: (t) => ({
    monthKey: t.exposeString("monthKey"),
    total: t.exposeFloat("total"),
    lines: t.field({ type: [EstimateLineRef], resolve: (e) => e?.lines ?? [] }),
  }),
});

const ProjectionMonthRef = builder.objectRef<ProjectionMonth & { completedAt: string | null; canComplete: boolean }>("FinanceProjectionMonth");
ProjectionMonthRef.implement({
  description: "One month's fee projection — fees, other income, expenses, deficit, and completion state.",
  fields: (t) => ({
    monthKey: t.exposeString("monthKey"),
    complete: t.exposeBoolean("complete"),
    completedAt: t.string({ nullable: true, resolve: (m) => m.completedAt ?? null }),
    canComplete: t.exposeBoolean("canComplete"),
    fees: t.exposeFloat("fees"),
    feesFromFund: t.exposeFloat("feesFromFund"),
    feesReceived: t.exposeFloat("feesReceived"),
    otherIncome: t.exposeFloat("otherIncome"),
    income: t.exposeFloat("income"),
    expense: t.exposeFloat("expense"),
    expenseEntered: t.exposeFloat("expenseEntered"),
    salaryEntered: t.exposeFloat("salaryEntered"),
    deficit: t.exposeFloat("deficit"),
    studentsWithoutPlan: t.exposeInt("studentsWithoutPlan"),
  }),
});

const TotalsRef = builder.objectRef<Projection["totals"]>("FinanceProjectionTotals");
TotalsRef.implement({
  description: "Year totals across all months.",
  fields: (t) => ({
    income: t.exposeFloat("income"),
    expense: t.exposeFloat("expense"),
    deficit: t.exposeFloat("deficit"),
    completeDeficit: t.exposeFloat("completeDeficit"),
    openDeficit: t.exposeFloat("openDeficit"),
    completeCount: t.exposeInt("completeCount"),
  }),
});

const FeeProjectionRef = builder.objectRef<FeeProjectionResult>("FinanceFeeProjection");
FeeProjectionRef.implement({
  description:
    "The academic year's fee and deficit projection. Principal only (fee_projection:view).",
  fields: (t) => ({
    academicYearId: t.exposeString("academicYearId"),
    currentMonth: t.exposeString("currentMonth"),
    basisMonths: t.exposeStringList("basisMonths"),
    months: t.field({ type: [ProjectionMonthRef], resolve: (p) => p.months }),
    totals: t.field({ type: TotalsRef, resolve: (p) => p.totals }),
    estimate: t.field({ type: EstimateRef, nullable: true, resolve: (p) => p.estimate ?? null }),
  }),
});

// --- Mutation (fee_projection:complete_month) ----------------------------------------------

builder.mutationField("setFinanceMonthComplete", (t) =>
  t.field({
    type: "Boolean",
    description:
      "Mark a month's expenses complete, or open it again. Returns whether it is complete now. " +
      "Requires fee_projection:complete_month. Audited FINANCE_MONTH_COMPLETED / FINANCE_MONTH_REOPENED.",
    authScopes: { hasPermission: "fee_projection:complete_month" },
    args: {
      monthKey: t.arg.string({ required: true }),
      complete: t.arg.boolean({ required: true }),
    },
    resolve: (_root, args, ctx) => setMonthComplete(args.monthKey, args.complete, actorOf(ctx)),
  }),
);

// --- Query (fee_projection:view) -------------------------------------------------

builder.queryField("financeFeeProjection", (t) =>
  t.field({
    type: FeeProjectionRef,
    description: "The academic year's fee and deficit projection. Requires fee_projection:view.",
    authScopes: { hasPermission: "fee_projection:view" },
    args: { academicYearId: t.arg.string({ required: true }) },
    resolve: (_root, args) => feeProjection(args.academicYearId),
  }),
);
