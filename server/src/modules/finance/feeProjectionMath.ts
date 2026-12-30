/**
 * feeProjectionMath — PURE fee projection math (D-#1667, prd-academic-loop-2027.md).
 * No DB, no clock — unit-tested directly. Calculates a school's projected monthly income
 * and expense, with fee estimates from budget/payroll/actuals history.
 */

export const MONTHLY_FEE_HEADS = ["TUITION", "REVISION", "TRANSPORT"] as const;
export type EstimateSource = "BUDGET" | "PAYROLL" | "AVERAGE";
export interface PlannedMonth { byHead: Record<string, number>; fund: number; studentsWithoutPlan: number }
export interface ProjectionInput {
  yearMonths: string[];                 // "YYYY-MM", the school year, in order
  currentMonth: string;                 // Dhaka month of today
  completeMonths: ReadonlySet<string>;  // marked complete
  actuals: ActualsByHead;               // aggregateActuals over the year AND the 12 months before it
  planned: ReadonlyMap<string, PlannedMonth>;  // per year month
  budgets: ReadonlyMap<string, { annualAmount: number; overrides: Record<string, number> | null }>; // EXPENSE heads only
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
  studentsWithoutPlan: number 
}
export interface EstimateLine { head: string; amount: number; source: EstimateSource }
export interface Projection {
  months: ProjectionMonth[];
  totals: { income: number; expense: number; deficit: number; completeDeficit: number; openDeficit: number; completeCount: number };
  estimate: { monthKey: string; lines: EstimateLine[]; total: number } | null; // see 6
  basisMonths: string[];
}

interface ActualsByHead {
  income: Map<string, Map<string, number>>;
  expense: Map<string, Map<string, number>>;
  passThrough: { received: Map<string, number>; passedOn: Map<string, number> };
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

export function buildProjection(input: ProjectionInput): Projection {
  // 1. basisMonths = the LATEST (at most 12) of: year months that are in completeMonths, plus months BEFORE yearMonths[0] that have a non-zero expense sum in actuals.expense and are < currentMonth. Oldest first.
  const basisMonths: string[] = [];
  
  // Add complete year months (up to 12)
  for (const month of input.yearMonths) {
    if (input.completeMonths.has(month)) {
      basisMonths.push(month);
      if (basisMonths.length >= 12) break;
    }
  }
  
  // Add months before year start (up to remaining needed)
  const yearStart = input.yearMonths[0];
  const beforeStart = [];
  for (let month of input.actuals.expense.keys()) {
    if (month < yearStart && month < input.currentMonth && sumMonth(input.actuals.expense, month) > 0) {
      beforeStart.push(month);
    }
  }
  beforeStart.sort();
  for (const month of beforeStart) {
    if (basisMonths.length < 12) {
      basisMonths.push(month);
    }
  }
  
  // Oldest first
  basisMonths.sort();
  
  // 2. average(map, head) = sum over basisMonths of map.get(head)?.get(month) ?? 0, divided by basisMonths.length (0 when there are none), Math.round.
  function average(actuals: Map<string, Map<string, number>>, head: string): number {
    let sum = 0;
    for (const month of basisMonths) {
      sum += actuals.get(head)?.get(month) ?? 0;
    }
    return basisMonths.length > 0 ? Math.round(sum / basisMonths.length) : 0;
  }
  
  // 3. estimate for an EXPENSE head in month m: if budgets has the head -> BUDGET, Math.round(monthlyTarget(annualAmount, overrides, m)) (a budget of 0 means 0, not "no budget"); else if head === "SALARY" and payrollTotal != null -> PAYROLL, Math.round(payrollTotal); else AVERAGE.
  //    Heads = every head in actuals.expense, budgets, plus SALARY when payrollTotal != null.
  function estimateExpense(head: string, month: string): number {
    const budget = input.budgets.get(head);
    if (budget) {
      // monthlyTarget from budgetMath
      const monthly = (annual: number, overrides: Record<string, number> | null, month: string) => {
        const o = overrides?.[month];
        return o != null ? o : annual / 12;
      };
      return round2(monthly(budget.annualAmount, budget.overrides, month));
    }
    if (head === "SALARY" && input.payrollTotal !== null) {
      return round2(input.payrollTotal);
    }
    return round2(average(input.actuals.expense, head));
  }
  
  // Collect all expense heads
  const allExpenseHeads = new Set<string>();
  for (const head of input.actuals.expense.keys()) allExpenseHeads.add(head);
  for (const head of input.budgets.keys()) allExpenseHeads.add(head);
  if (input.payrollTotal !== null) allExpenseHeads.add("SALARY");
  
  // 4. month expense: complete -> sum of actual expense of m. Open -> sum over heads of max(estimate, actual of m).
  //    expenseEntered = sum of actual expense of m (always); salaryEntered = actual SALARY of m.
  
  // 5. fees for each MONTHLY_FEE_HEADS head: planned amount if > 0; otherwise the received amount of m (income head through FEE_HEAD_TO_INCOME_HEAD) when complete, or max(received, average over actuals.income) when open. fees = their sum.
  //    feesReceived = actually received under those three income heads. feesFromFund = planned.fund (0 if absent).
  //    otherIncome = every OTHER income head of m except SUBSIDY (actual, never estimated). Pass-through (Zakat) heads are already outside actuals.income/expense.
  //    income = fees + otherIncome; deficit = expense - income (negative = surplus). Never clamp it.
  
  // 6. estimate = the lines (amount > 0, largest first) of the first OPEN year month >= currentMonth, or, if there is none, the last open month; null when every month is complete.
  
  // 7. totals: sums over all year months; completeDeficit / openDeficit split by `complete`. Round every output to 2 decimals.
  
  const months: ProjectionMonth[] = [];
  let totalIncome = 0;
  let totalExpense = 0;
  let completeDeficit = 0;
  let openDeficit = 0;
  let completeCount = 0;
  
  const feeHeadToIncomeHead: Record<string, string> = {
    TUITION: "TUITION_FEE",
    REVISION: "REVISION_FEE", 
    TRANSPORT: "TRANSPORT_FEE"
  };
  
  // Find first open month >= currentMonth for estimate
  let estimateMonth: string | null = null;
  for (const month of input.yearMonths) {
    if (!input.completeMonths.has(month) && month >= input.currentMonth) {
      estimateMonth = month;
      break;
    }
  }
  if (!estimateMonth) {
    // Find last open month
    for (let i = input.yearMonths.length - 1; i >= 0; i--) {
      if (!input.completeMonths.has(input.yearMonths[i])) {
        estimateMonth = input.yearMonths[i];
        break;
      }
    }
  }
  
  const estimateLines: EstimateLine[] = [];
  let estimateTotal = 0;
  
  for (const monthKey of input.yearMonths) {
    const complete = input.completeMonths.has(monthKey);
    
    // Expense calculation
    let expense = 0;
    let expenseEntered = 0;
    let salaryEntered = 0;
    
    for (const head of allExpenseHeads) {
      const actual = input.actuals.expense.get(head)?.get(monthKey) ?? 0;
      const estimated = estimateExpense(head, monthKey);
      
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
    
    // Fee calculation
    let fees = 0;
    let feesReceived = 0;
    let feesFromFund = 0;
    
    for (const head of MONTHLY_FEE_HEADS) {
      const planned = input.planned.get(monthKey)?.byHead[head] ?? 0;
      const incomeHead = feeHeadToIncomeHead[head];
      const received = input.actuals.income.get(incomeHead)?.get(monthKey) ?? 0;
      
      if (planned > 0) {
        fees += planned;
        feesFromFund += input.planned.get(monthKey)?.fund ?? 0;
      } else {
        if (complete) {
          fees += received;
        } else {
          const avg = average(input.actuals.income, incomeHead);
          fees += Math.max(received, avg);
        }
      }
      
      feesReceived += received;
    }
    
    // Other income (all income heads except SUBSIDY and fee heads)
    let otherIncome = 0;
    for (const [head, byMonth] of input.actuals.income) {
      if (head !== "SUBSIDY" && !Object.values(feeHeadToIncomeHead).includes(head)) {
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
      studentsWithoutPlan: input.planned.get(monthKey)?.studentsWithoutPlan ?? 0
    });
    
    // Totals
    totalIncome += income;
    totalExpense += expense;
    
    if (complete) {
      completeDeficit += deficit;
      completeCount++;
    } else {
      openDeficit += deficit;
    }
    
    // Build estimate lines for the first open month
    if (monthKey === estimateMonth) {
      for (const head of allExpenseHeads) {
        const budget = input.budgets.get(head);
        if (budget) {
          const estimated = estimateExpense(head, monthKey);
          if (estimated > 0) {
            estimateLines.push({ head, amount: estimated, source: "BUDGET" });
          }
        } else if (head === "SALARY" && input.payrollTotal !== null) {
          estimateLines.push({ head, amount: round2(input.payrollTotal), source: "PAYROLL" });
        } else {
          const avg = average(input.actuals.expense, head);
          if (avg > 0) {
            estimateLines.push({ head, amount: avg, source: "AVERAGE" });
          }
        }
      }
      
      // Sort by amount descending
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
      completeCount
    },
    estimate: estimateMonth ? { monthKey: estimateMonth, lines: estimateLines, total: round2(estimateTotal) } : null,
    basisMonths
  };
}