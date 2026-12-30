/**
 * FeeProjectionService — school fee projection.
 * Combines actuals, budgets, payroll, and student fee plans into a monthly projection.
 */
import { Types } from "mongoose";
import {
  MONTHLY_FEE_HEADS,
  type ProjectionInput,
  type Projection,
  buildProjection,
} from "../feeProjectionMath";
import { budgetLines, loadActualPostings, overridesToObject } from "./BudgetService";
import { hrPayrollNetPayableTotal } from "./HrPayrollBridge";
import { StudentFeePlan, type IStudentFeePlan } from "../models/StudentFeePlan";
import { activeAllocationFor, providerShare } from "../feeSplit";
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
import { YEAR_NOT_FOUND } from "./feeProjectionText";
import { PayrollRun } from "../../hr/models/PayrollRun";

function isValidObjectId(id: string): boolean {
  return Types.ObjectId.isValid(id);
}

export interface FeeProjectionResult {
  academicYearId: string;
  currentMonth: string;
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
  totals: { income: number; expense: number; deficit: number; completeDeficit: number; openDeficit: number; completeCount: number };
  estimate: { monthKey: string; lines: Array<{ head: string; amount: number; source: string }>; total: number } | null;
  basisMonths: string[];
}

export async function feeProjection(
  academicYearId: string,
  now: Date = new Date()
): Promise<FeeProjectionResult> {
  if (!isValidObjectId(academicYearId)) throw new FinanceError(YEAR_NOT_FOUND);
  const year = await AcademicYear.findById(academicYearId).lean<{ startDate: Date; endDate: Date }>();
  if (!year) throw new FinanceError(YEAR_NOT_FOUND);

  const start = new Date(year.startDate);
  const end = new Date(year.endDate);
  const yearMonths = monthsBetween(start, end);
  const currentMonth = dhakaDayKey(now).slice(0, 7);

  const completedDocs = await FinanceMonthClose.find({ monthKey: { $in: yearMonths } }).lean();
  const completeMonths = new Set(completedDocs.map((d) => d.monthKey));

  const preStart = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - 12, 1));
  const endOfRange = new Date(`${end.toISOString().slice(0, 10)}T23:59:59.999Z`);
  const postings = await loadActualPostings(preStart, endOfRange);
  const actuals = aggregateActuals(postings);

  let payrollTotal: number | null = null;
  const [currYear, currMonth] = currentMonth.split("-").map(Number);
  const threeMonthsAgoDate = new Date(Date.UTC(currYear, currMonth - 4, 1));
  const threeMonthsAgoKey = `${threeMonthsAgoDate.getUTCFullYear()}-${String(threeMonthsAgoDate.getUTCMonth() + 1).padStart(2, "0")}`;

  const payrollRun = await PayrollRun.findOne({
    monthKey: { $lte: currentMonth, $gte: threeMonthsAgoKey },
    status: "approved_locked",
  }).sort({ monthKey: -1 }).lean<{ _id: Types.ObjectId; monthKey: string }>();

  if (payrollRun) {
    const hrResult = await hrPayrollNetPayableTotal(payrollRun.monthKey);
    if (hrResult.found) payrollTotal = hrResult.total;
  }

  const enrolments = await Enrolment.find({ academicYearId: new Types.ObjectId(academicYearId) }).lean<
    Array<{ studentId: Types.ObjectId; status: EnrolmentStatus; startKey: string; endKey?: string }>
  >();

  const studentIds = [...new Set(enrolments.map((e) => String(e.studentId)))];

  const plans = await StudentFeePlan.find({ studentId: { $in: studentIds.map((id) => new Types.ObjectId(id)) } }).lean<
    Array<{ _id: Types.ObjectId; studentId: Types.ObjectId; heads: Array<{ head: string; active: boolean; amount: number }>; effectiveDate: Date; createdAt: Date }>
  >();

  const plansByStudent = new Map<string, typeof plans>();
  for (const plan of plans) {
    const key = String(plan.studentId);
    if (!plansByStudent.has(key)) plansByStudent.set(key, []);
    plansByStudent.get(key)!.push(plan);
  }

  const allocations = await FeeSupportAllocation.find({
    studentId: { $in: studentIds.map((id) => new Types.ObjectId(id)) },
  }).lean<
    Array<{ studentId: Types.ObjectId; providerId: Types.ObjectId; coverage: Array<{ head: string; type: string; amount?: number | null }>; effectiveDate: Date; endDate?: Date | null; createdAt: Date; status: string }>
  >();

  const allocationsByStudent = new Map<string, typeof allocations>();
  for (const alloc of allocations) {
    const key = String(alloc.studentId);
    if (!allocationsByStudent.has(key)) allocationsByStudent.set(key, []);
    allocationsByStudent.get(key)!.push(alloc);
  }

  const students = await Student.find({ _id: { $in: studentIds.map((id) => new Types.ObjectId(id)) } }).lean<
    Array<{ _id: Types.ObjectId; feesNotStarted?: boolean }>
  >();
  const feesNotStarted = new Set(students.filter((s) => s.feesNotStarted).map((s) => String(s._id)));

  const planned = new Map<string, { byHead: Record<string, number>; fund: number; studentsWithoutPlan: number }>();

  for (const monthKey of yearMonths) {
    const [yearNum, monthNum] = monthKey.split("-").map(Number);
    const monthFirst = new Date(Date.UTC(yearNum, monthNum - 1, 1));
    const monthLast = new Date(Date.UTC(yearNum, monthNum, 0));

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
      const studentAllocations = allocationsByStudent.get(studentId) ?? [];
      const allocation = activeAllocationFor(studentAllocations, studentId, monthLast);

      for (const head of planInForce.heads) {
        if (!head.active) continue;
        if (!MONTHLY_FEE_HEADS.includes(head.head as any)) continue;

        hasActiveMonthlyHead = true;
        byHead[head.head] = (byHead[head.head] ?? 0) + head.amount;

        const coverage = allocation?.coverage.find((c) => c.head === head.head);
        if (coverage) {
          fund += providerShare(head.amount, coverage);
        }
      }

      if (!hasActiveMonthlyHead) {
        studentsWithoutPlan++;
      }
    }

    planned.set(monthKey, { byHead, fund, studentsWithoutPlan });
  }

  const budgetLinesResult = await budgetLines(academicYearId);
  const budgets = new Map<string, { annualAmount: number; overrides: Record<string, number> | null }>();
  for (const line of budgetLinesResult) {
    if (line.kind === "EXPENSE") {
      budgets.set(line.head, { annualAmount: line.annualAmount, overrides: overridesToObject(line.monthlyOverrides) });
    }
  }

  const projectionInput: ProjectionInput = {
    yearMonths,
    currentMonth,
    completeMonths,
    actuals,
    planned,
    budgets,
    payrollTotal,
  };

  const projection = buildProjection(projectionInput);

  const completedMap = new Map(completedDocs.map((d) => [d.monthKey, d.completedAt.toISOString()]));
  const monthsWithMeta = projection.months.map((m) => {
    const completedAt = completedMap.get(m.monthKey) ?? null;
    const [mYear, mMonth] = m.monthKey.split("-").map(Number);
    const monthLastDay = new Date(Date.UTC(mYear, mMonth, 0));
    const lastDayNumber = new Date(Date.UTC(mYear, mMonth, 0)).getUTCDate();
    const lastDayKey = `${m.monthKey}-${String(lastDayNumber).padStart(2, "0")}`;
    const canComplete = !m.complete &&
      dhakaDayKey(now) >= lastDayKey &&
      m.expenseEntered > 0;
    return { ...m, completedAt, canComplete };
  });

  return {
    academicYearId,
    currentMonth,
    months: monthsWithMeta,
    totals: projection.totals,
    estimate: projection.estimate,
    basisMonths: projection.basisMonths,
  };
}

export async function setMonthComplete(
  monthKey: string,
  complete: boolean,
  actor: FinanceActor,
  now: Date = new Date()
): Promise<boolean> {
  assertPrincipal(actor, MONTH_PRINCIPAL_ONLY);

  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) throw new FinanceError(MONTH_KEY_BAD);

  const existing = await FinanceMonthClose.findOne({ monthKey }).lean<{ _id: Types.ObjectId }>();
  if (existing) {
    if (complete) return true;
  }

  if (complete) {
    const [year, month] = monthKey.split("-").map(Number);
    const monthFirst = new Date(Date.UTC(year, month - 1, 1));
    const monthLast = new Date(Date.UTC(year, month, 0));
    const lastDayKey = `${monthKey}-${String(month).padStart(2, "0")}`;

    if (dhakaDayKey(now) < lastDayKey) {
      throw new FinanceError(MONTH_NOT_OVER);
    }

    const postings = await loadActualPostings(monthFirst, monthLast);
    const actuals = aggregateActuals(postings);

    let expenseSum = 0;
    for (const byMonth of actuals.expense.values()) {
      expenseSum += byMonth.get(monthKey) ?? 0;
    }

    if (expenseSum <= 0) {
      throw new FinanceError(MONTH_NO_EXPENSE);
    }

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
    } catch (err) {
      if (err instanceof Error && "code" in err && (err as { code: number }).code === 11000) {
        return true;
      }
      throw err;
    }
  } else {
    const deleted = await FinanceMonthClose.findOneAndDelete({ monthKey }).lean<{ _id: Types.ObjectId }>();
    if (!deleted) {
      return false;
    }

    await writeAudit({
      eventKind: "FINANCE_MONTH_REOPENED",
      actorId: actor.userId,
      actorRole: actor.role,
      targetId: deleted._id,
      targetKind: "FinanceMonthClose",
      meta: { monthKey },
    });

    return false;
  }
}