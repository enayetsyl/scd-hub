/**
 * Salary ↔ payroll-run link resolvers (finance adoption S5, D-#1726). Read = finance_ledger:view,
 * link / unlink / post = finance_ledger:create. Only the run's NET TOTAL crosses — per-staff
 * lines stay behind HR's payslipsForRun (payroll:view); finance stores no per-staff amount (ADR-005).
 */
import { builder } from "../../../schema";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { FinanceError, type FinanceActor, assertNotAfterToday } from "../services/FinanceLedgerService";
import {
  salaryMonth,
  salaryYear,
  linkSalaryPostings,
  unlinkSalaryPosting,
  type SalaryMonthRow,
  type SalaryPostingRow,
} from "../services/SalaryLinkService";
import { postSalaryFromRun } from "../services/FinanceSnapshotService";

function actorOf(ctx: AppContext): FinanceActor {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  return { userId: ctx.auth.userId, role: ctx.auth.role };
}

const PostingRowRef = builder.objectRef<SalaryPostingRow>("SalaryPostingRow");
PostingRowRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    date: t.exposeString("date"),
    mode: t.exposeString("mode"),
    amount: t.exposeFloat("amount"),
    note: t.exposeString("note", { nullable: true }),
    linkedRunId: t.exposeString("linkedRunId", { nullable: true }),
  }),
});

const RunRef = builder.objectRef<NonNullable<SalaryMonthRow["run"]>>("SalaryMonthRun");
RunRef.implement({
  description: "A locked payroll run's NET TOTAL only (no per-staff amounts).",
  fields: (t) => ({
    id: t.exposeString("id"),
    netTotal: t.exposeFloat("netTotal"),
    payslipCount: t.exposeInt("payslipCount"),
  }),
});

const MonthRef = builder.objectRef<SalaryMonthRow>("SalaryMonth");
MonthRef.implement({
  fields: (t) => ({
    monthKey: t.exposeString("monthKey"),
    run: t.field({ type: RunRef, nullable: true, resolve: (m) => m.run }),
    postingTotal: t.exposeFloat("postingTotal"),
    linkedTotal: t.exposeFloat("linkedTotal"),
    difference: t.exposeFloat("difference", { nullable: true }),
    linked: t.field({ type: [PostingRowRef], resolve: (m) => m.linked }),
    unlinked: t.field({ type: [PostingRowRef], resolve: (m) => m.unlinked }),
  }),
});

builder.queryField("financeSalaryYear", (t) =>
  t.field({
    type: [MonthRef],
    description:
      "The 12 months of a year: payroll-run net total vs the linked SALARY postings, the difference and " +
      "the unlinked postings (D-#1726). Bounded (12 rows). Requires finance_ledger:view.",
    authScopes: { hasPermission: "finance_ledger:view" },
    args: { year: t.arg.int({ required: true }) },
    resolve: (_r, a) => salaryYear(a.year),
  }),
);

builder.queryField("financeSalaryMonth", (t) =>
  t.field({
    type: MonthRef,
    description: "One month of the salary ↔ payroll-run view (YYYY-MM). Requires finance_ledger:view.",
    authScopes: { hasPermission: "finance_ledger:view" },
    args: { monthKey: t.arg.string({ required: true }) },
    resolve: (_r, a) => salaryMonth(a.monthKey),
  }),
);

builder.mutationField("linkSalaryPostings", (t) =>
  t.field({
    type: "Int",
    description: "Link live SALARY postings to an approved_locked payroll run; returns how many were newly linked. Requires finance_ledger:create. Audited.",
    authScopes: { hasPermission: "finance_ledger:create" },
    args: {
      runId: t.arg.string({ required: true }),
      postingIds: t.arg.stringList({ required: true }),
      note: t.arg.string({ required: false }),
    },
    resolve: (_r, a, ctx) => linkSalaryPostings(a.runId, a.postingIds, a.note ?? null, actorOf(ctx)),
  }),
);

builder.mutationField("unlinkSalaryPosting", (t) =>
  t.field({
    type: "Boolean",
    description: "Remove a SALARY posting's link to a payroll run (the posting is untouched). Requires finance_ledger:create. Audited.",
    authScopes: { hasPermission: "finance_ledger:create" },
    args: { postingId: t.arg.string({ required: true }) },
    resolve: (_r, a, ctx) => unlinkSalaryPosting(a.postingId, actorOf(ctx)),
  }),
);

builder.mutationField("postSalaryFromRun", (t) =>
  t.field({
    type: "String",
    description:
      "Post the unpaid remainder (or a part, for an instalment) of an approved_locked run as a SALARY expense " +
      "and link it. Refuses when nothing remains. Returns the new posting id. Requires finance_ledger:create.",
    authScopes: { hasPermission: "finance_ledger:create" },
    args: {
      runId: t.arg.string({ required: true }),
      mode: t.arg.string({ required: true }),
      date: t.arg.string({ required: true }),
      amount: t.arg.float({ required: false }),
      note: t.arg.string({ required: false }),
      clientKey: t.arg.string({ required: false }),
    },
    resolve: async (_r, a, ctx) => {
      // YYYY-MM-DD only, stored as UTC midnight (D-#1724).
      const date = new Date(`${a.date}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== a.date) {
        throw new FinanceError(`তারিখ বৈধ নয় (YYYY-MM-DD): ${a.date}`);
      }
      assertNotAfterToday(date);
      const row = await postSalaryFromRun(
        { runId: a.runId, mode: a.mode, date, amount: a.amount ?? null, note: a.note ?? null, clientKey: a.clientKey ?? null },
        actorOf(ctx),
      );
      return String(row._id);
    },
  }),
);
