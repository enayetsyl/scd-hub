/**
 * Student fee plan resolvers (owner 27 Dec 2026). Amounts are private: finance permissions only,
 * never guardian- or teacher-readable.
 */
import { builder } from "../../../schema";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { FinanceError, type FinanceActor } from "../services/FinanceLedgerService";
import {
  setStudentFeePlan,
  studentFeeHeads,
  studentFeePaidInMonth,
  studentFeePlanPage,
  studentFeePlanPending,
  type StudentFeeHead,
  type StudentFeeHeads,
  type StudentFeePaid,
} from "../services/StudentFeePlanService";
import type { FeePlanHead, IStudentFeePlan } from "../models/StudentFeePlan";
import {
  feesNotStartedPage,
  feesNotStartedPending,
  setFeesNotStarted,
  type FeesNotStartedRow,
} from "../services/FeesNotStartedService";
import { CoverageItemRef } from "./feeSupport";
import { pageRef } from "../../../pageRef";

function actorOf(ctx: AppContext): FinanceActor {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  return { userId: ctx.auth.userId, role: ctx.auth.role };
}

/** The given date, or today in Dhaka, as the UTC midnight that postings are dated with. */
function onDay(value: string | null | undefined): Date {
  const d = new Date(value || `${dhakaDayKey(new Date())}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) throw new FinanceError(`তারিখ বৈধ নয়: ${value}`);
  return d;
}

const PlanHeadInputRef = builder.inputType("FinanceFeePlanHeadInput", {
  description: "One head of a student's fee plan (head ∈ FINANCE_STUDENT_FEE_HEADS; amount in whole taka).",
  fields: (t) => ({
    head: t.string({ required: true }),
    active: t.boolean({ required: true }),
    amount: t.float({ required: true }),
  }),
});

const PlanHeadRef = builder.objectRef<FeePlanHead>("FinanceFeePlanHead");
PlanHeadRef.implement({
  fields: (t) => ({
    head: t.exposeString("head"),
    active: t.exposeBoolean("active"),
    amount: t.exposeFloat("amount"),
  }),
});

const PlanRef = builder.objectRef<IStudentFeePlan>("FinanceStudentFeePlan");
PlanRef.implement({
  description: "One approved, append-only version of a student's fee plan.",
  fields: (t) => ({
    id: t.id({ resolve: (p) => p._id.toString() }),
    studentId: t.string({ resolve: (p) => p.studentId.toString() }),
    heads: t.field({ type: [PlanHeadRef], resolve: (p) => p.heads.map((h) => ({ head: h.head, active: h.active, amount: h.amount })) }),
    effectiveDate: t.string({ resolve: (p) => p.effectiveDate.toISOString().slice(0, 10) }),
    approvedAt: t.string({ resolve: (p) => p.approvedAt.toISOString() }),
  }),
});

const PlanPageRef = pageRef("FinanceStudentFeePlanPage", PlanRef);

const FeeHeadRef = builder.objectRef<StudentFeeHead>("FinanceStudentFeeHead");
FeeHeadRef.implement({
  fields: (t) => ({
    head: t.exposeString("head"),
    labelBn: t.exposeString("labelBn"),
    labelEn: t.exposeString("labelEn"),
    amount: t.exposeFloat("amount"),
    fundPart: t.exposeFloat("fundPart"),
    guardianPart: t.exposeFloat("guardianPart"),
  }),
});

const FeeHeadsRef = builder.objectRef<StudentFeeHeads>("FinanceStudentFeeHeads");
FeeHeadsRef.implement({
  description: "What Daily Entry fills in for a student. planSet false = no fee heads set yet.",
  fields: (t) => ({
    planSet: t.exposeBoolean("planSet"),
    fundName: t.string({ nullable: true, resolve: (r) => r.fundName }),
    heads: t.field({ type: [FeeHeadRef], resolve: (r) => r.heads }),
    coverage: t.field({ type: [CoverageItemRef], resolve: (r) => r.coverage }),
    offHeads: t.stringList({ description: "Heads the plan in force lists as off.", resolve: (r) => r.offHeads }),
    planStartsOn: t.string({ nullable: true, description: "No plan on the date, but one counts from this later day.", resolve: (r) => r.planStartsOn }),
  }),
});

const FeePaidRef = builder.objectRef<StudentFeePaid>("FinanceStudentFeePaid");
FeePaidRef.implement({
  fields: (t) => ({
    head: t.exposeString("head"),
    amount: t.exposeFloat("amount"),
    date: t.exposeString("date"),
    payer: t.string({ nullable: true, resolve: (r) => r.payer }),
  }),
});

builder.queryField("studentFeePaidInMonth", (t) =>
  t.field({
    type: [FeePaidRef],
    description: "A student's fee money already saved in the month of the date (YYYY-MM-DD, default today). Requires finance_ledger:create.",
    authScopes: { hasPermission: "finance_ledger:create" },
    args: { studentId: t.arg.string({ required: true }), date: t.arg.string({ required: false }) },
    resolve: (_root, args) => studentFeePaidInMonth(args.studentId, onDay(args.date)),
  }),
);

builder.queryField("studentFeePlanPending", (t) =>
  t.boolean({
    description: "Is a fee plan change for this student waiting for the Principal? Requires finance_ledger:create.",
    authScopes: { hasPermission: "finance_ledger:create" },
    args: { studentId: t.arg.string({ required: true }) },
    resolve: (_root, args) => studentFeePlanPending(args.studentId),
  }),
);

builder.queryField("studentFeeHeads", (t) =>
  t.field({
    type: FeeHeadsRef,
    description:
      "A student's active fee heads with the fund's and the guardian's part, on a date (YYYY-MM-DD, default today). " +
      "Requires finance_ledger:create.",
    authScopes: { hasPermission: "finance_ledger:create" },
    args: { studentId: t.arg.string({ required: true }), date: t.arg.string({ required: false }) },
    resolve: (_root, args) => studentFeeHeads(args.studentId, onDay(args.date)),
  }),
);

builder.queryField("studentFeePlanPage", (t) =>
  t.field({
    type: PlanPageRef,
    description:
      "Every version of a student's fee plan, the last written first, paged; inactive heads and effective day " +
      "included. Requires finance_ledger:create.",
    authScopes: { hasPermission: "finance_ledger:create" },
    args: { studentId: t.arg.string({ required: true }), page: t.arg.int({ required: false }), pageSize: t.arg.int({ required: false }) },
    resolve: (_root, args) => studentFeePlanPage(args.studentId, { page: args.page, pageSize: args.pageSize }),
  }),
);

builder.mutationField("setStudentFeePlan", (t) =>
  t.field({
    type: PlanRef,
    description:
      "Set a student's fee heads (a new version; send every head that should be listed). PRINCIPAL only, the first " +
      "one too (others: requestFinanceChange FEE_PLAN_CHANGE). Requires finance_ledger:fee_plan. Audited STUDENT_FEE_PLAN_SET.",
    authScopes: { hasPermission: "finance_ledger:fee_plan" },
    args: {
      studentId: t.arg.string({ required: true }),
      heads: t.arg({ type: [PlanHeadInputRef], required: true }),
      effectiveDate: t.arg.string({ required: false, description: "YYYY-MM-DD the version counts from; default today (Dhaka)." }),
    },
    resolve: (_root, args, ctx) =>
      setStudentFeePlan(
        {
          studentId: args.studentId,
          heads: args.heads.map((h) => ({ head: h.head, active: h.active, amount: h.amount })),
          effectiveDate: args.effectiveDate ?? undefined,
        },
        actorOf(ctx),
      ),
  }),
);

const FeesNotStartedRef = builder.objectRef<FeesNotStartedRow>("FinanceFeesNotStartedStudent");
FeesNotStartedRef.implement({
  description: "A student whose fees have not started (ফি এখনো শুরু হয়নি).",
  fields: (t) => ({
    id: t.exposeID("id"),
    schoolId: t.exposeString("schoolId"),
    name: t.exposeString("name"),
    classNameBn: t.string({ nullable: true, resolve: (r) => r.classNameBn }),
    active: t.exposeBoolean("active"),
    since: t.string({ nullable: true, description: "YYYY-MM-DD (Dhaka).", resolve: (r) => r.since }),
    pending: t.string({
      nullable: true,
      description: "ON or OFF: what the request waiting for the Principal asks; null when none waits.",
      resolve: (r) => r.pending,
    }),
  }),
});
const FeesNotStartedPageRef = pageRef("FinanceFeesNotStartedPage", FeesNotStartedRef);

builder.queryField("financeFeesNotStartedPage", (t) =>
  t.field({
    type: FeesNotStartedPageRef,
    description: "Students whose fees have not started (those not yet active included), by name, paged. Requires finance_ledger:create.",
    authScopes: { hasPermission: "finance_ledger:create" },
    args: { page: t.arg.int({ required: false }), pageSize: t.arg.int({ required: false }) },
    resolve: (_root, args) => feesNotStartedPage({ page: args.page, pageSize: args.pageSize }),
  }),
);

builder.queryField("studentFeesNotStartedPending", (t) =>
  t.string({
    nullable: true,
    description:
      "ON or OFF: what the fees-not-started request waiting for the Principal asks; null when none waits. Requires finance_ledger:create.",
    authScopes: { hasPermission: "finance_ledger:create" },
    args: { studentId: t.arg.string({ required: true }) },
    resolve: (_root, args) => feesNotStartedPending(args.studentId),
  }),
);

builder.mutationField("setStudentFeesNotStarted", (t) =>
  t.boolean({
    description:
      "Switch a student's fees-not-started setting on or off. PRINCIPAL only (others: requestFinanceChange " +
      "FEES_NOT_STARTED_CHANGE). Refused on when money or an active fee plan is saved. Audited STUDENT_FEES_NOT_STARTED_SET.",
    authScopes: { hasPermission: "finance_ledger:fee_plan" },
    args: { studentId: t.arg.string({ required: true }), on: t.arg.boolean({ required: true }) },
    resolve: async (_root, args, ctx) => {
      await setFeesNotStarted(args.studentId, args.on, actorOf(ctx));
      return true;
    },
  }),
);
