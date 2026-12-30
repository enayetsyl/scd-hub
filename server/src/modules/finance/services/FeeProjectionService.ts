/**
 * FeeProjectionService — school fee projection (D-#1667, prd-academic-loop-2027.md).
 * Combines actuals, budgets, payroll, and student fee plans into a monthly projection.
 * Identity/operational plane; no corpus path (ADR-005).
 */
import { Types } from "mongoose";
import {
  MONTHLY_FEE_HEADS,
  type ProjectionInput,
  type Projection,
  buildProjection,
} from "../feeProjectionMath";
import { BudgetService, loadActualPostings, overridesToObject } from "./BudgetService";
import { hrPayrollNetPayableTotal } from "./HrPayrollBridge";
import { StudentFeePlanService, feePlanOn } from "./StudentFeePlanService";
import { activeAllocationFor } from "../feeSplit";
import { Enrolment, EnrolmentStatus } from "../../foundation/models/Enrolment";
import { Student } from "../../foundation/models/Student";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { FeeSupportAllocation } from "../models/FeeSupportAllocation";
import { FinanceMonthClose } from "../models/FinanceMonthClose";
import { FinanceError, type FinanceActor } from "./FinanceLedgerService";
import { monthsBetween, monthKeyOf, aggregateActuals } from "../budgetMath";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { writeAudit } from "../../platform/services/AuditService";
import { assertPrincipal, MONTH_PRINCIPAL_ONLY, MONTH_KEY_BAD, MONTH_NOT_OVER, MONTH_NO_EXPENSE } from "./undoGuard";
import { YEAR_NOT_FOUND } from "./FinanceLedgerService";
import { PayrollRun } from "../../hr/models/PayrollRun";

function isValidObjectId(id: string): boolean {
  return Types.ObjectId.isValid(id);
}

export interface FeeProjectionResult {
  academicYearId: string;
  currentMonth: string;
  projection: Projection;
  months: Array<{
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
    completedAt: string | null;
    canComplete: boolean;
  }>;
}

export async function feeProjection(
  academicYearId: string,
  now: Date = new Date()
): Promise<FeeProjectionResult> {
  if (!isValidObjectId(academicYearId)) throw new FinanceError(YEAR_NOT_FOUND);
  const year = await AcademicYear.findById(academicYearId).lean<{ startDate: Date; endDate: Date }>();
  if (!year) throw new FinanceError(YEAR_NOT_FOUND);

  const { start, end } = await loadYearBounds(academicYearId);
  const yearMonths = monthsBetween(start, end);
  const currentMonth = dhakaDayKey(now).slice(0, 7);

  // Load completed months
  const completedDocs = await FinanceMonthClose.find({ monthKey: { $in: yearMonths } }).lean();
  const completeMonths = new Set(completedDocs.map((d) => d.monthKey));

  // Load postings from 12 months before first year month up to last year month
  const preStart = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - 12, 1));
  const endOfRange = new Date(`${end.toISOString().slice(0, 10)}T23:59:59.999Z`);
  const postings = await loadActualPostings(preStart, endOfRange);
  const actuals = aggregateActuals(postings);

  // Payroll total: approved_locked PayrollRun with greatest monthKey <= currentMonth and >= currentMonth - 3
  let payrollTotal: number | null = null;
  const [currYear, currMonth] = currentMonth.split("-").map(Number);
  const threeMonthsAgoDate = new Date(Date.UTC(currYear, currMonth - 3, 1));
  const threeMonthsAgoKey = `${threeMonthsAgoDate.getUTCFullYear()}-${String(threeMonthsAgoDate.getUTCMonth() + 1).padStart(2, "0")}`;
  
  const payrollRun = await PayrollRun.findOne({
    monthKey: { $lte: currentMonth, $gte: threeMonthsAgoKey },
    status: "approved_locked"
  }).sort({ monthKey: -1 }).lean<{ _id: Types.ObjectId }>();
  
  if (payrollRun) {
    const hrResult = await hrPayrollNetPayableTotal(payrollRun.monthKey);
    if (hrResult.found) payrollTotal = hrResult.total;
  }

  // Planned per year month
  // Students = distinct studentId of Enrolment rows of this academicYearId with startKey <= month's last day and (status PLANNED or ACTIVE, or status CLOSED with endKey >= month's first day)
  const enrolments = await Enrolment.find({ academicYearId: new Types.ObjectId(academicYearId) }).lean<
    Array<{ studentId: Types.ObjectId; status: EnrolmentStatus; startKey: string; endKey?: string }>
  >();

  // Load fee plans for all enrolled students (latest per student)
  const studentIds = [...new Set(enrolments.map((e) => String(e.studentId)))];
  const plans = await StudentFeePlan.find({ studentId: { $in: studentIds } }).lean<
    Array<{ _id: Types.ObjectId; studentId: Types.ObjectId; heads: Array<{ head: string; active: boolean; amount: number }>; effectiveDate: Date; createdAt: Date }>
  >();
  
  // Group plans by student, find latest effective per student
  const plansByStudent = new Map<string, typeof plans>();
  for (const plan of plans) {
    const key = String(plan.studentId);
    if (!plansByStudent.has(key)) plansByStudent.set(key, []);
    plansByStudent.get(key)!.push(plan);
  }

  // Load all support allocations for these students
  const allocations = await FeeSupportAllocation.find({ 
    studentId: { $in: studentIds.map((id) => new Types.ObjectId(id)) },
    status: "ACTIVE"
  }).lean<
    Array<{ studentId: Types.ObjectId; providerId: Types.ObjectId; coverage: Array<{ head: string; type: string; amount?: number | null }>; effectiveDate: Date; endDate?: Date | null; createdAt: Date }>
  >();

  // Load feesNotStarted flags
  const students = await Student.find({ _id: { $in: studentIds.map((id) => new Types.ObjectId(id)) } }).lean<
    Array<{ _id: Types.ObjectId; feesNotStarted?: boolean }>
  >();
  const feesNotStarted = new Set(students.filter((s) => s.feesNotStarted).map((s) => String(s._id)));

  const planned = new Map<string, { byHead: Record<string, number>; fund: number; studentsWithoutPlan: number }>();

  for (const monthKey of yearMonths) {
    const [yearNum, monthNum] = monthKey.split("-").map(Number);
    const monthFirst = new Date(Date.UTC(yearNum, monthNum - 1, 1));
    const monthLast = new Date(Date.UTC(yearNum, monthNum, 0, 23, 59, 59));
    
    // Filter enrolments active in this month
    const activeStudentIds = new Set<string>();
    for (const e of enrolments) {
      const startKey = e.startKey;
      const endKey = e.endKey;
      const startDate = new Date(`${startKey}T00:00:00Z`);
      const endDate = endKey ? new Date(`${endKey}T23:59:59Z`) : null;
      
      if (startDate <= monthLast && (e.status === "PLANNED" || e.status === "ACTIVE" || (e.status === "CLOSED" && endDate && endDate >= monthFirst))) {
        activeStudentIds.add(String(e.studentId));
      }
    }

    const byHead: Record<string, number> = { TUITION: 0, REVISION: 0, TRANSPORT: 0 };
    let fund = 0;
    let studentsWithoutPlan = 0;

    for (const studentId of activeStudentIds) {
      if (feesNotStarted.has(studentId)) continue;

      const studentPlans = plansByStudent.get(studentId) ?? [];
      // Find plan version in force on monthLast (latest effectiveDate <= monthLast, ties: latest createdAt, then _id)
      let planInForce: typeof studentPlans[0] | null = null;
      for (const p of studentPlans) {
        if (p.effectiveDate <= monthLast) {
          if (!planInForce || 
              p.effectiveDate > planInForce.effectiveDate || 
              (p.effectiveDate.getTime() === planInForce.effectiveDate.getTime() && p.createdAt > planInForce.createdAt) ||
              (p.effectiveDate.getTime() === planInForce.effectiveDate.getTime() && p.createdAt.getTime() === planInForce.createdAt.getTime() && String(p._id) > String(planInForce._id))) {
            planInForce = p;
          }
        }
      }

      if (!planInForce) {
        studentsWithoutPlan++;
        continue;
      }

      let hasActiveMonthlyHead = false;
      const studentAllocations = allocations.filter((a) => String(a.studentId) === studentId);
      const allocation = activeAllocationFor(studentAllocations, studentId, monthLast);

      for (const head of planInForce.heads) {
        if (!head.active) continue;
        if (!MONTHLY_FEE_HEADS.includes(head.head as any)) continue;
        
        hasActiveMonthlyHead = true;
        byHead[head.head] = (byHead[head.head] ?? 0) + head.amount;
        
        // Fund part
        const coverage = allocation?.coverage.find((c) => c.head === head.head);
        if (coverage) {
          const providerShare = (amount: number, cov: typeof coverage) => {
            if (cov.type === "FULL") return amount;
            if (cov.type === "HALF") return Math.floor(amount / 2);
            if (cov.type === "AMOUNT") return Math.max(0, Math.min(cov.amount ?? 0, amount));
            return 0;
          };
          fund += providerShare(head.amount, coverage);
        }
      }

      if (!hasActiveMonthlyHead) {
        studentsWithoutPlan++;
      }
    }

    planned.set(monthKey, { byHead, fund, studentsWithoutPlan });
  }

  // Budgets: expense heads only
  const budgetLines = await BudgetService.budgetLines(academicYearId);
  const budgets = new Map<string, { annualAmount: number; overrides: Record<string, number> | null }>();
  for (const line of budgetLines) {
    if (line.kind === "EXPENSE") {
      budgets.set(line.head, { annualAmount: line.annualAmount, overrides: overridesToObject(line.monthlyOverrides) });
    }
  }

  // Build projection
  const projectionInput: ProjectionInput = {
    yearMonths,
    currentMonth,
    completeMonths,
    actuals,
    planned,
    budgets,
    payrollTotal
  };

  const projection = buildProjection(projectionInput);

  // Add completedAt and canComplete to months
  const completedMap = new Map(completedDocs.map((d) => [d.monthKey, d.completedAt.toISOString()]));
  const monthsWithMeta = projection.months.map((m) => {
    const completedAt = completedMap.get(m.monthKey) ?? null;
    const [mYear, mMonth] = m.monthKey.split("-").map(Number);
    const monthLastDay = new Date(Date.UTC(mYear, mMonth, 0));
    const canComplete = !m.complete && 
      dhakaDayKey(now) >= dhakaDayKey(monthLastDay) &&
      m.expenseEntered > 0;
    return { ...m, completedAt, canComplete };
  });

  return {
    academicYearId,
    currentMonth,
    projection,
    months: monthsWithMeta
  };
}

async function loadYearBounds(academicYearId: string): Promise<{ start: Date; end: Date }> {
  const year = await AcademicYear.findById(academicYearId).lean<{ startDate: Date; endDate: Date }>();
  if (!year) throw new FinanceError(YEAR_NOT_FOUND);
  return { start: new Date(year.startDate), end: new Date(year.endDate) };
}

export async function setMonthComplete(
  monthKey: string,
  complete: boolean,
  actor: FinanceActor,
  now: Date = new Date()
): Promise<boolean> {
  // Validate monthKey format
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) throw new FinanceError(MONTH_KEY_BAD);

  // Only Principal
  assertPrincipal(actor, MONTH_PRINCIPAL_ONLY);

  if (complete) {
    // Check month is over
    const [year, month] = monthKey.split("-").map(Number);
    const monthLastDay = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));
    if (dhakaDayKey(now) < dhakaDayKey(monthLastDay)) {
      throw new FinanceError(MONTH_NOT_OVER);
    }

    // Check expense > 0 (net expense of that month, pass-through left out)
    // Load postings from year start to month end
    const yearDoc = await AcademicYear.findOne({ 
      startDate: { $lte: new Date(`${year}-${String(month).padStart(2, "0")}-01`) },
      endDate: { $gte: new Date(`${year}-${String(month).padStart(2, "0")}-01`) }
    }).lean<{ _id: Types.ObjectId; startDate: Date }>();
    
    if (!yearDoc) throw new FinanceError(YEAR_NOT_FOUND);
    
    const { start: yearStart } = await loadYearBounds(String(yearDoc._id));
    const postings = await loadActualPostings(yearStart, monthLastDay);
    const actuals = aggregateActuals(postings);
    
    let expenseSum = 0;
    for (const byMonth of actuals.expense.values()) {
      expenseSum += byMonth.get(monthKey) ?? 0;
    }
    
    if (expenseSum <= 0) {
      throw new FinanceError(MONTH_NO_EXPENSE);
    }

    // Try to insert
    try {
      const doc = await FinanceMonthClose.create({
        monthKey,
        completedByUserId: new Types.ObjectId(actor.userId),
        completedAt: now,
      });
      
      await writeAudit({
        eventKind: "FINANCE_MONTH_COMPLETED",
        actorId: actor.userId,
        actorRole: actor.role,
        targetId: doc._id,
        targetKind: "FinanceMonthClose",
        meta: { monthKey },
      });
      
      return true;
    } catch (err: any) {
      if (err.code === 11000) {
        // Already complete - return true, no second audit
        return true;
      }
      throw err;
    }
  } else {
    // Reopen: delete the row
    const result = await FinanceMonthClose.deleteOne({ monthKey });
    if (result.deletedCount === 0) {
      return false;
    }
    
    await writeAudit({
      eventKind: "FINANCE_MONTH_REOPENED",
      actorId: actor.userId,
      actorRole: actor.role,
      targetId: monthKey, // targetId is the monthKey since row is deleted
      targetKind: "FinanceMonthClose",
      meta: { monthKey },
    });
    
    return false; // Returns whether the month is complete afterwards (false)
  }
}