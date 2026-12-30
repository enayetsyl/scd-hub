/**
 * Fee projection math — owner 28 Dec 2026.
 * Pure calculation: no DB, no clock.
 */

import {
  ActualsByHead,
  monthlyTarget,
  FEE_HEAD_TO_INCOME_HEAD,
} from "./budgetMath";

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

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function sumMonth(actuals: Map<string, Map<string, number>>, monthKey: string, skip?: string): number {
  let t = 0;
  for (const [head, byMonth] of actuals) {
    if (head === skip) continue;
    t += byMonth.get(monthKey) ?? 0;
  }
  return t;
}

function estimateOf(
  head: string,
  month: string,
  input: ProjectionInput,
  basisMonths: string[]
): { amount: number; source: EstimateSource } {
  const budget = input.budgets.get(head);
  if (budget) {
    const estimated = Math.round(monthlyTarget(budget.annualAmount, budget.overrides, month));
    return { amount: estimated, source: "BUDGET" };
  }
  if (head === "SALARY" && input.payrollTotal !== null) {
    return { amount: Math.round(input.payrollTotal), source: "PAYROLL" };
  }
  let sum = 0;
  for (const m of basisMonths) {
    sum += input.actuals.expense.get(head)?.get(m) ?? 0;
  }
  const avg = basisMonths.length > 0 ? Math.round(sum / basisMonths.length) : 0;
  return { amount: avg, source: "AVERAGE" };
}

export function buildProjection(input: ProjectionInput): Projection {
  const yearStart = input.yearMonths[0];

  const candidateMonths: string[] = [];

  for (const month of input.yearMonths) {
    if (input.completeMonths.has(month)) {
      candidateMonths.push(month);
    }
  }

  const expenseMonthsBeforeYear = new Set<string>();
  for (const head of input.actuals.expense.keys()) {
    for (const month of input.actuals.expense.get(head)!.keys()) {
      if (month < yearStart && month < input.currentMonth && sumMonth(input.actuals.expense, month) > 0) {
        expenseMonthsBeforeYear.add(month);
      }
    }
  }
  for (const month of expenseMonthsBeforeYear) {
    candidateMonths.push(month);
  }

  candidateMonths.sort();
  const basisMonths = candidateMonths.slice(-12);

  const allExpenseHeads = new Set<string>();
  for (const head of input.actuals.expense.keys()) allExpenseHeads.add(head);
  for (const head of input.budgets.keys()) allExpenseHeads.add(head);
  if (input.payrollTotal !== null) allExpenseHeads.add("SALARY");

  let estimateMonth: string | null = null;
  for (const month of input.yearMonths) {
    if (!input.completeMonths.has(month) && month >= input.currentMonth) {
      estimateMonth = month;
      break;
    }
  }
  if (!estimateMonth) {
    for (let i = input.yearMonths.length - 1; i >= 0; i--) {
      if (!input.completeMonths.has(input.yearMonths[i])) {
        estimateMonth = input.yearMonths[i];
        break;
      }
    }
  }

  const months: ProjectionMonth[] = [];
  let totalIncome = 0;
  let totalExpense = 0;
  let completeDeficit = 0;
  let openDeficit = 0;
  let completeCount = 0;

  const estimateLines: EstimateLine[] = [];
  let estimateTotal = 0;

  for (const monthKey of input.yearMonths) {
    const complete = input.completeMonths.has(monthKey);

    let expense = 0;
    let expenseEntered = 0;
    let salaryEntered = 0;

    for (const head of allExpenseHeads) {
      const actual = input.actuals.expense.get(head)?.get(monthKey) ?? 0;
      const { amount: estimated } = estimateOf(head, monthKey, input, basisMonths);

      if (complete) {
        expense += actual;
      } else {
        expense += Math.max(estimated, actual);
      }

      expenseEntered += actual;
      if (head === "SALARY") {
        salaryEntered = actual;
      }
    }

    const plannedMonth = input.planned.get(monthKey);
    let fees = 0;
    let feesReceived = 0;
    let feesFromFund = 0;

    if (plannedMonth) {
      feesFromFund = plannedMonth.fund;
      for (const head of MONTHLY_FEE_HEADS) {
        const planned = plannedMonth.byHead[head] ?? 0;
        const incomeHead = FEE_HEAD_TO_INCOME_HEAD[head];
        const received = input.actuals.income.get(incomeHead)?.get(monthKey) ?? 0;

        if (planned > 0) {
          fees += planned;
        } else {
          if (complete) {
            fees += received;
          } else {
            let sum = 0;
            for (const m of basisMonths) {
              sum += input.actuals.income.get(incomeHead)?.get(m) ?? 0;
            }
            const avg = basisMonths.length > 0 ? Math.round(sum / basisMonths.length) : 0;
            fees += Math.max(received, avg);
          }
        }
        feesReceived += received;
      }
    }

    let otherIncome = 0;
    for (const [head, byMonth] of input.actuals.income) {
      if (head !== "SUBSIDY" && !Object.values(FEE_HEAD_TO_INCOME_HEAD).includes(head)) {
        otherIncome += byMonth.get(monthKey) ?? 0;
      }
    }

    const income = fees + otherIncome;
    const deficit = expense - income;

    months.push({
      monthKey,
      complete,
      fees: round2(fees),
      feesFromFund: round2(feesFromFund),
      feesReceived: round2(feesReceived),
      otherIncome: round2(otherIncome),
      income: round2(income),
      expense: round2(expense),
      expenseEntered: round2(expenseEntered),
      salaryEntered: round2(salaryEntered),
      deficit: round2(deficit),
      studentsWithoutPlan: plannedMonth?.studentsWithoutPlan ?? 0,
    });

    totalIncome += income;
    totalExpense += expense;

    if (complete) {
      completeDeficit += deficit;
      completeCount++;
    } else {
      openDeficit += deficit;
    }

    if (monthKey === estimateMonth) {
      for (const head of allExpenseHeads) {
        const { amount, source } = estimateOf(head, monthKey, input, basisMonths);
        if (amount > 0) {
          estimateLines.push({ head, amount, source });
        }
      }
      estimateLines.sort((a, b) => b.amount - a.amount);
      estimateTotal = estimateLines.reduce((sum, line) => sum + line.amount, 0);
    }
  }

  return {
    months,
    totals: {
      income: round2(totalIncome),
      expense: round2(totalExpense),
      deficit: round2(totalExpense - totalIncome),
      completeDeficit: round2(completeDeficit),
      openDeficit: round2(openDeficit),
      completeCount,
    },
    estimate: estimateMonth ? { monthKey: estimateMonth, lines: estimateLines, total: round2(estimateTotal) } : null,
    basisMonths,
  };
}