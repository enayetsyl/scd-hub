/**
 * School fee projection (owner 28 Dec 2026): loads the postings, budgets, payroll total and fee plans
 * for feeProjectionMath, and lets the Principal mark a month's expenses complete.
 * Stored days are UTC midnight; "today" is the Dhaka day.
 */
import { Types } from "mongoose";
import {
  MONTHLY_FEE_HEADS,
  buildProjection,
  type PlannedMonth,
  type Projection,
  type ProjectionMonth,
} from "../feeProjectionMath";
import {
  MONTH_KEY_BAD,
  MONTH_NO_EXPENSE,
  MONTH_NOT_OVER,
  MONTH_PRINCIPAL_ONLY,
  YEAR_NOT_FOUND,
} from "../feeProjectionText";
import { aggregateActuals, monthsBetween } from "../budgetMath";
import { activeAllocationFor, providerShare, type AllocationLike } from "../feeSplit";
import { budgetLines, loadActualPostings, overridesToObject } from "./BudgetService";
import { hrPayrollNetPayableTotal } from "./HrPayrollBridge";
import { FinanceError, type FinanceActor } from "./FinanceLedgerService";
import { assertPrincipal } from "./undoGuard";
import { StudentFeePlan, type FeePlanHead } from "../models/StudentFeePlan";
import { FeeSupportAllocation } from "../models/FeeSupportAllocation";
import { FinanceMonthClose } from "../models/FinanceMonthClose";
import { Enrolment } from "../../foundation/models/Enrolment";
import { Student } from "../../foundation/models/Student";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { PayrollRun } from "../../hr/models/PayrollRun";
import { writeAudit } from "../../platform/services/AuditService";
import { dhakaDayKey } from "../../../lib/dhakaDay";

export interface FeeProjectionResult extends Omit<Projection, "months"> {
  academicYearId: string;
  currentMonth: string;
  months: Array<ProjectionMonth & { completedAt: string | null; canComplete: boolean }>;
}

const utcDay = (key: string): Date => new Date(`${key}T00:00:00.000Z`);

/** The last day of "YYYY-MM" as "YYYY-MM-DD". */
function lastDayKey(monthKey: string): string {
  const [year, month] = monthKey.split("-").map(Number);
  return `${monthKey}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}`;
}

/** "YYYY-MM" moved by a number of months. */
function shiftMonth(monthKey: string, by: number): string {
  const [year, month] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 + by, 1)).toISOString().slice(0, 7);
}

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = out.get(k);
    if (list) list.push(row);
    else out.set(k, [row]);
  }
  return out;
}

/** What the fee plans and fund support say for each month of the year. One query per collection. */
async function plannedFees(academicYearId: string, yearMonths: string[]): Promise<Map<string, PlannedMonth>> {
  const enrolments = await Enrolment.find({ academicYearId }).lean();
  const ids = [...new Set(enrolments.map((e) => String(e.studentId)))];
  const [plans, allocations, notStarted] = await Promise.all([
    // Newest first, so the first one not after a day is the version in force.
    StudentFeePlan.find({ studentId: { $in: ids } })
      .sort({ effectiveDate: -1, createdAt: -1, _id: -1 })
      .lean<Array<{ studentId: Types.ObjectId; heads: FeePlanHead[]; effectiveDate: Date }>>(),
    // Every status: a later ENDED row stops the support.
    FeeSupportAllocation.find({ studentId: { $in: ids } }).lean(),
    Student.find({ _id: { $in: ids }, feesNotStarted: true }).select("_id").lean(),
  ]);

  const plansOf = groupBy(plans, (p) => String(p.studentId));
  const supportOf = groupBy<AllocationLike>(
    allocations.map((a) => ({ ...a, studentId: String(a.studentId), providerId: String(a.providerId) })),
    (a) => a.studentId,
  );
  const excused = new Set(notStarted.map((s) => String(s._id)));

  const out = new Map<string, PlannedMonth>();
  for (const monthKey of yearMonths) {
    const firstKey = `${monthKey}-01`;
    const lastKey = lastDayKey(monthKey);
    const asOf = utcDay(lastKey);
    const students = new Set(
      enrolments
        .filter((e) => e.startKey <= lastKey && (e.status !== "CLOSED" || (e.endKey ?? "") >= firstKey))
        .map((e) => String(e.studentId)),
    );

    const month: PlannedMonth = { byHead: {}, fund: 0, studentsWithoutPlan: 0 };
    for (const studentId of students) {
      const plan = plansOf.get(studentId)?.find((p) => p.effectiveDate <= asOf);
      const heads = (plan?.heads ?? []).filter(
        (h) => h.active && h.amount > 0 && (MONTHLY_FEE_HEADS as readonly string[]).includes(h.head),
      );
      if (heads.length === 0) {
        if (!excused.has(studentId)) month.studentsWithoutPlan++;
        continue;
      }
      const support = activeAllocationFor(supportOf.get(studentId) ?? [], studentId, asOf);
      for (const h of heads) {
        month.byHead[h.head] = (month.byHead[h.head] ?? 0) + h.amount;
        month.fund += providerShare(h.amount, support?.coverage.find((c) => c.head === h.head));
      }
    }
    out.set(monthKey, month);
  }
  return out;
}

/** The newest approved payroll of this month or the three before it (the total only), or null. */
async function recentPayrollTotal(currentMonth: string): Promise<number | null> {
  const run = await PayrollRun.findOne({
    status: "approved_locked",
    monthKey: { $gte: shiftMonth(currentMonth, -3), $lte: currentMonth },
  })
    .sort({ monthKey: -1 })
    .lean();
  if (!run) return null;
  const { found, total } = await hrPayrollNetPayableTotal(run.monthKey);
  return found ? total : null;
}

export async function feeProjection(academicYearId: string, now: Date = new Date()): Promise<FeeProjectionResult> {
  const year = Types.ObjectId.isValid(academicYearId) ? await AcademicYear.findById(academicYearId).lean() : null;
  if (!year) throw new FinanceError(YEAR_NOT_FOUND);

  const yearMonths = monthsBetween(year.startDate, year.endDate);
  const today = dhakaDayKey(now);
  const currentMonth = today.slice(0, 7);

  const [closed, postings, planned, lines, payrollTotal] = await Promise.all([
    FinanceMonthClose.find({ monthKey: { $in: yearMonths } }).lean(),
    loadActualPostings(utcDay(`${shiftMonth(yearMonths[0], -12)}-01`), utcDay(lastDayKey(yearMonths[yearMonths.length - 1]))),
    plannedFees(academicYearId, yearMonths),
    budgetLines(academicYearId),
    recentPayrollTotal(currentMonth),
  ]);
  const completedAt = new Map(closed.map((c) => [c.monthKey, c.completedAt.toISOString()]));

  const projection = buildProjection({
    yearMonths,
    currentMonth,
    completeMonths: new Set(completedAt.keys()),
    actuals: aggregateActuals(postings),
    planned,
    budgets: new Map(
      lines
        .filter((l) => l.kind === "EXPENSE")
        .map((l) => [l.head, { annualAmount: l.annualAmount, overrides: overridesToObject(l.monthlyOverrides) }]),
    ),
    payrollTotal,
  });

  return {
    ...projection,
    academicYearId,
    currentMonth,
    months: projection.months.map((m) => ({
      ...m,
      completedAt: completedAt.get(m.monthKey) ?? null,
      canComplete: !m.complete && today >= lastDayKey(m.monthKey) && m.expenseEntered > 0,
    })),
  };
}

/** The Principal marks a month's expenses complete, or opens it again. Returns whether it is complete now. */
export async function setMonthComplete(
  monthKey: string,
  complete: boolean,
  actor: FinanceActor,
  now: Date = new Date(),
): Promise<boolean> {
  assertPrincipal(actor, MONTH_PRINCIPAL_ONLY);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) throw new FinanceError(MONTH_KEY_BAD);
  const audit = { actorId: actor.userId, actorRole: actor.role, targetKind: "FinanceMonthClose", meta: { monthKey } };

  if (!complete) {
    const row = await FinanceMonthClose.findOneAndDelete({ monthKey });
    if (row) await writeAudit({ ...audit, eventKind: "FINANCE_MONTH_REOPENED", targetId: row._id });
    return false;
  }

  if (await FinanceMonthClose.exists({ monthKey })) return true;
  const lastKey = lastDayKey(monthKey);
  if (dhakaDayKey(now) < lastKey) throw new FinanceError(MONTH_NOT_OVER);
  const { expense } = aggregateActuals(await loadActualPostings(utcDay(`${monthKey}-01`), utcDay(lastKey)));
  const spent = [...expense.values()].reduce((sum, byMonth) => sum + (byMonth.get(monthKey) ?? 0), 0);
  if (spent <= 0) throw new FinanceError(MONTH_NO_EXPENSE);

  let row;
  try {
    row = await FinanceMonthClose.create({ monthKey, completedByUserId: actor.userId, completedAt: now });
  } catch (err) {
    // A second click that got there first.
    if ((err as { code?: number }).code === 11000) return true;
    throw err;
  }
  await writeAudit({ ...audit, eventKind: "FINANCE_MONTH_COMPLETED", targetId: row._id });
  return true;
}
