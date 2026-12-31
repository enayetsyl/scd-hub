/**
 * Fee projection math — owner 28 Dec 2026.
 * Pure calculation: no DB, no clock.
 */

import { monthlyTarget, FEE_HEAD_TO_INCOME_HEAD, type ActualsByHead } from "./budgetMath";

export const MONTHLY_FEE_HEADS = ["TUITION", "REVISION", "TRANSPORT"] as const;
export type EstimateSource = "BUDGET" | "PAYROLL" | "AVERAGE";

export interface PlannedMonth {
  byHead: Record<string, number>;
  fund: number;
  studentsWithoutPlan: number;
}

export interface ProjectionInput {
  yearMonths: string[];
  currentMonth: string;
  completeMonths: ReadonlySet<string>;
  actuals: ActualsByHead;
  planned: ReadonlyMap<string, PlannedMonth>;
  budgets: ReadonlyMap<string, { annualAmount: number; overrides: Record<string, number> | null }>;
  payrollTotal: number | null;
}

export interface ProjectionMonth {
  monthKey: string;
  complete: boolean;
  fees: number;
  feesFromFund: number;
  feesReceived: number;
  otherIncome: number;
  income: number;
  expense: number;
  expenseEntered: number;
  salaryEntered: number;
  deficit: number;
  studentsWithoutPlan: number;
}

export interface EstimateLine {
  head: string;
  amount: number;
  source: EstimateSource;
}

export interface Projection {
  months: ProjectionMonth[];
  totals: { income: number; expense: number; deficit: number; completeDeficit: number; openDeficit: number; completeCount: number };
  estimate: { monthKey: string; lines: EstimateLine[]; total: number } | null;
  basisMonths: string[];
}

type ByHead = ReadonlyMap<string, ReadonlyMap<string, number>>;

const round2 = (n: number): number => Math.round(n * 100) / 100;

const sumOfMonth = (byHead: ByHead, monthKey: string): number =>
  [...byHead.values()].reduce((sum, byMonth) => sum + (byMonth.get(monthKey) ?? 0), 0);

/** A head's whole-taka average over the basis months (0 when there are none). */
function average(byHead: ByHead, head: string, months: readonly string[]): number {
  if (months.length === 0) return 0;
  return Math.round(months.reduce((sum, m) => sum + (byHead.get(head)?.get(m) ?? 0), 0) / months.length);
}

/** The latest 12 of: complete year months, and earlier months with expense written. */
function basisOf(input: ProjectionInput): string[] {
  const earlier = new Set<string>();
  for (const byMonth of input.actuals.expense.values()) {
    for (const m of byMonth.keys()) {
      if (m < input.yearMonths[0] && m < input.currentMonth && sumOfMonth(input.actuals.expense, m) !== 0) earlier.add(m);
    }
  }
  return [...earlier, ...input.yearMonths.filter((m) => input.completeMonths.has(m))].sort().slice(-12);
}

function estimateOf(head: string, monthKey: string, input: ProjectionInput, basisMonths: string[]): EstimateLine {
  const budget = input.budgets.get(head);
  if (budget) return { head, amount: Math.round(monthlyTarget(budget.annualAmount, budget.overrides, monthKey)), source: "BUDGET" };
  if (head === "SALARY" && input.payrollTotal !== null) return { head, amount: Math.round(input.payrollTotal), source: "PAYROLL" };
  return { head, amount: average(input.actuals.expense, head, basisMonths), source: "AVERAGE" };
}

const FEE_INCOME_HEADS: string[] = MONTHLY_FEE_HEADS.map((h) => FEE_HEAD_TO_INCOME_HEAD[h]);

function monthOf(monthKey: string, input: ProjectionInput, heads: string[], basisMonths: string[]): ProjectionMonth {
  const { income: received, expense: spent } = input.actuals;
  const complete = input.completeMonths.has(monthKey);
  const planned = input.planned.get(monthKey);

  const expenseEntered = sumOfMonth(spent, monthKey);
  const expense = complete
    ? expenseEntered
    : heads.reduce((sum, head) => sum + Math.max(estimateOf(head, monthKey, input, basisMonths).amount, spent.get(head)?.get(monthKey) ?? 0), 0);

  let fees = 0;
  let feesReceived = 0;
  for (const head of MONTHLY_FEE_HEADS) {
    const incomeHead = FEE_HEAD_TO_INCOME_HEAD[head];
    const got = received.get(incomeHead)?.get(monthKey) ?? 0;
    const plan = planned?.byHead[head] ?? 0;
    feesReceived += got;
    if (plan > 0) fees += plan;
    else fees += complete ? got : Math.max(got, average(received, incomeHead, basisMonths));
  }

  let otherIncome = 0;
  for (const [head, byMonth] of received) {
    if (head !== "SUBSIDY" && !FEE_INCOME_HEADS.includes(head)) otherIncome += byMonth.get(monthKey) ?? 0;
  }

  const income = fees + otherIncome;
  return {
    monthKey,
    complete,
    fees: round2(fees),
    feesFromFund: round2(planned?.fund ?? 0),
    feesReceived: round2(feesReceived),
    otherIncome: round2(otherIncome),
    income: round2(income),
    expense: round2(expense),
    expenseEntered: round2(expenseEntered),
    salaryEntered: round2(spent.get("SALARY")?.get(monthKey) ?? 0),
    deficit: round2(expense - income),
    studentsWithoutPlan: planned?.studentsWithoutPlan ?? 0,
  };
}

export function buildProjection(input: ProjectionInput): Projection {
  const basisMonths = basisOf(input);
  const heads = [...new Set([...input.actuals.expense.keys(), ...input.budgets.keys(), ...(input.payrollTotal !== null ? ["SALARY"] : [])])];
  const months = input.yearMonths.map((m) => monthOf(m, input, heads, basisMonths));

  const open = months.filter((m) => !m.complete);
  const shown = open.find((m) => m.monthKey >= input.currentMonth) ?? open[open.length - 1];
  let estimate: Projection["estimate"] = null;
  if (shown) {
    const lines = heads
      .map((head) => estimateOf(head, shown.monthKey, input, basisMonths))
      .filter((line) => line.amount > 0)
      .sort((a, b) => b.amount - a.amount);
    estimate = { monthKey: shown.monthKey, lines, total: round2(lines.reduce((sum, l) => sum + l.amount, 0)) };
  }

  const total = (rows: ProjectionMonth[], key: "income" | "expense" | "deficit") => round2(rows.reduce((sum, m) => sum + m[key], 0));
  const done = months.filter((m) => m.complete);
  return {
    months,
    totals: {
      income: total(months, "income"),
      expense: total(months, "expense"),
      deficit: total(months, "deficit"),
      completeDeficit: total(done, "deficit"),
      openDeficit: total(open, "deficit"),
      completeCount: done.length,
    },
    estimate,
    basisMonths,
  };
}
