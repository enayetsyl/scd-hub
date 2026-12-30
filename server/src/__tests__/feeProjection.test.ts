/**
 * feeProjection tests — real in-memory MongoDB; invented names and IDs only.
 * Worked example checked to the taka.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { FinanceError, type FinanceActor } from "../modules/finance/services/FinanceLedgerService";
import {
  MONTHLY_FEE_HEADS,
  buildProjection,
  type ProjectionInput,
  type PlannedMonth,
} from "../modules/finance/feeProjectionMath";
import { feeProjection, setMonthComplete } from "../modules/finance/services/FeeProjectionService";
import { BudgetService } from "../modules/finance/services/BudgetService";
import { setStudentFeePlan } from "../modules/finance/services/StudentFeePlanService";
import { createFeeProvider, setFeeSupportAllocation } from "../modules/finance/services/FeeSupportService";
import { recordPosting, reversePosting } from "../modules/finance/services/FinanceSnapshotService";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";
import { Enrolment } from "../modules/foundation/models/Enrolment";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { FinanceMonthClose } from "../modules/finance/models/FinanceMonthClose";
import { FeeSupportAllocation } from "../modules/finance/models/FeeSupportAllocation";
import { PayrollRun } from "../modules/hr/models/PayrollRun";
import { Payslip } from "../modules/hr/models/Payslip";
import { Audit } from "../modules/platform/models/Audit";
import { dhakaDayKey } from "../lib/dhakaDay";
import { monthsBetween, monthKeyOf, aggregateActuals } from "../modules/finance/budgetMath";

let mongo: MongoMemoryServer;

const principal: FinanceActor = { userId: String(new Types.ObjectId()), role: "PRINCIPAL" };
const office: FinanceActor = { userId: String(new Types.ObjectId()), role: "OFFICE" };
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

async function setupYear() {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));

  const year = await AcademicYear.create({
    _id: new Types.ObjectId(),
    name: "2031",
    label: "2031",
    startDate: d("2031-01-01"),
    endDate: d("2031-12-31"),
  });

  const cls = await Class.create({ _id: new Types.ObjectId(), name: "Class 1", level: 1 });
  const sec = await Section.create({ _id: new Types.ObjectId(), classId: cls._id, name: "A" });

  const child1 = await Student.create({ _id: new Types.ObjectId(), schoolId: "C1", name: "Child One", active: true });
  const child2 = await Student.create({ _id: new Types.ObjectId(), schoolId: "C2", name: "Child Two", active: true });

  await Enrolment.create([
    { studentId: child1._id, academicYearId: year._id, classId: cls._id, classLevel: 1, sectionId: sec._id, status: "ACTIVE", startKey: "2031-01-01" },
    { studentId: child2._id, academicYearId: year._id, classId: cls._id, classLevel: 1, sectionId: sec._id, status: "ACTIVE", startKey: "2031-01-01" },
  ]);

  await setStudentFeePlan({ studentId: String(child1._id), heads: [{ head: "TUITION", active: true, amount: 1000 }], effectiveDate: "2031-01-01" }, principal);
  await setStudentFeePlan({ studentId: String(child2._id), heads: [{ head: "TUITION", active: true, amount: 1000 }], effectiveDate: "2031-01-01" }, principal);

  const provider = await createFeeProvider({ name: "Test Fund" });
  await setFeeSupportAllocation(
    { studentId: String(child1._id), providerId: String(provider._id), coverage: [{ head: "TUITION", type: "AMOUNT", amount: 400 }], effectiveDate: d("2031-01-01"), status: "ACTIVE" },
    principal
  );

  return { yearId: String(year._id), child1Id: String(child1._id), child2Id: String(child2._id), classId: String(cls._id), sectionId: String(sec._id) };
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([
    AcademicYear.init(), Class.init(), Section.init(), Student.init(), Enrolment.init(),
    FinancePosting.init(), FinanceMonthClose.init(), FeeSupportAllocation.init(),
    PayrollRun.init(), Payslip.init(), Audit.init()
  ]);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
});

describe("feeProjectionMath - buildProjection (pure)", () => {
  it("computes the worked example to the taka", () => {
    const yearMonths = monthsBetween(d("2031-01-01"), d("2031-12-31"));
    const currentMonth = "2031-02";
    const completeMonths = new Set<string>(["2031-01"]);

    const postings = [
      { kind: "EXPENSE", date: d("2030-11-15"), amount: 900, expenseHead: "RENT" },
      { kind: "EXPENSE", date: d("2030-11-20"), amount: 300, expenseHead: "LUNCH" },
      { kind: "EXPENSE", date: d("2030-12-10"), amount: 1100, expenseHead: "RENT" },
      { kind: "EXPENSE", date: d("2030-12-15"), amount: 500, expenseHead: "LUNCH" },
      { kind: "EXPENSE", date: d("2031-01-05"), amount: 1000, expenseHead: "RENT" },
      { kind: "EXPENSE", date: d("2031-01-10"), amount: 900, expenseHead: "SALARY" },
      { kind: "EXPENSE", date: d("2031-01-15"), amount: 700, expenseHead: "LUNCH" },
      { kind: "EXPENSE", date: d("2031-01-20"), amount: 400, expenseHead: "ASSETS" },
      { kind: "FEE_COLLECTION", date: d("2031-01-05"), amount: 500, feeLines: [{ head: "SESSION", amount: 500 }] },
    ];

    const actuals = aggregateActuals(postings);

    const planned = new Map<string, PlannedMonth>();
    for (const month of yearMonths) {
      planned.set(month, { byHead: { TUITION: 2000, REVISION: 0, TRANSPORT: 0 }, fund: 400, studentsWithoutPlan: 0 });
    }

    const budgets = new Map<string, { annualAmount: number; overrides: Record<string, number> | null }>();
    const payrollTotal = 800;

    const input: ProjectionInput = {
      yearMonths,
      currentMonth,
      completeMonths,
      actuals,
      planned,
      budgets,
      payrollTotal,
    };

    const result = buildProjection(input);

    expect(result.basisMonths).toEqual(["2030-11", "2030-12", "2031-01"]);

    const janMonth = result.months.find((m) => m.monthKey === "2031-01");
    expect(janMonth!.deficit).toBe(500);
    expect(janMonth!.complete).toBe(true);

    const febMonth = result.months.find((m) => m.monthKey === "2031-02");
    expect(febMonth!.deficit).toBe(433);
    expect(febMonth!.complete).toBe(false);

    expect(result.totals.deficit).toBe(5263);
    expect(result.totals.completeDeficit).toBe(500);
    expect(result.totals.openDeficit).toBe(4763);
  });

  it("open month before any complete: uses estimates for all months, Jan deficit -200", () => {
    const yearMonths = monthsBetween(d("2031-01-01"), d("2031-12-31"));
    const currentMonth = "2031-02";
    const completeMonths = new Set<string>();

    const postings = [
      { kind: "EXPENSE", date: d("2030-11-15"), amount: 900, expenseHead: "RENT" },
      { kind: "EXPENSE", date: d("2030-12-10"), amount: 1100, expenseHead: "RENT" },
      { kind: "EXPENSE", date: d("2030-12-28"), amount: 800, expenseHead: "SALARY" },
    ];

    const actuals = aggregateActuals(postings);

    const planned = new Map<string, PlannedMonth>();
    for (const month of yearMonths) {
      planned.set(month, { byHead: { TUITION: 2000, REVISION: 0, TRANSPORT: 0 }, fund: 400, studentsWithoutPlan: 0 });
    }

    const budgets = new Map<string, { annualAmount: number; overrides: Record<string, number> | null }>();
    const payrollTotal = 800;

    const input: ProjectionInput = {
      yearMonths,
      currentMonth,
      completeMonths,
      actuals,
      planned,
      budgets,
      payrollTotal,
    };

    const result = buildProjection(input);

    expect(result.basisMonths).toEqual(["2030-11", "2030-12"]);

    const janMonth = result.months.find((m) => m.monthKey === "2031-01");
    expect(janMonth!.complete).toBe(false);
    expect(janMonth!.deficit).toBe(-200);
  });

  it("more than 12 candidate months keeps the latest 12", () => {
    const yearMonths = monthsBetween(d("2031-01-01"), d("2031-12-31"));
    const currentMonth = "2031-02";
    const completeMonths = new Set<string>(yearMonths.slice(0, 12));

    const postings: any[] = [];
    for (let y = 2029; y <= 2030; y++) {
      for (let m = 1; m <= 12; m++) {
        postings.push({ kind: "EXPENSE", date: d(`${y}-${String(m).padStart(2, "0")}-15`), amount: 100, expenseHead: "RENT" });
      }
    }

    const actuals = aggregateActuals(postings);

    const planned = new Map<string, PlannedMonth>();
    for (const month of yearMonths) {
      planned.set(month, { byHead: { TUITION: 2000, REVISION: 0, TRANSPORT: 0 }, fund: 400, studentsWithoutPlan: 0 });
    }

    const budgets = new Map<string, { annualAmount: number; overrides: Record<string, number> | null }>();
    const payrollTotal = 800;

    const input: ProjectionInput = {
      yearMonths,
      currentMonth,
      completeMonths,
      actuals,
      planned,
      budgets,
      payrollTotal,
    };

    const result = buildProjection(input);
    expect(result.basisMonths.length).toBe(12);
    expect(result.basisMonths[0]).toBe("2030-01");
    expect(result.basisMonths[11]).toBe("2031-12");
  });

  it("two planned heads count the fund once", () => {
    const yearMonths = monthsBetween(d("2031-01-01"), d("2031-12-31"));
    const currentMonth = "2031-02";
    const completeMonths = new Set<string>(["2031-01"]);

    const postings = [
      { kind: "EXPENSE", date: d("2030-11-15"), amount: 900, expenseHead: "RENT" },
      { kind: "EXPENSE", date: d("2030-12-10"), amount: 1100, expenseHead: "RENT" },
    ];

    const actuals = aggregateActuals(postings);

    const planned = new Map<string, PlannedMonth>();
    for (const month of yearMonths) {
      planned.set(month, { byHead: { TUITION: 1000, REVISION: 500, TRANSPORT: 0 }, fund: 400, studentsWithoutPlan: 0 });
    }

    const budgets = new Map<string, { annualAmount: number; overrides: Record<string, number> | null }>();
    const payrollTotal = 800;

    const input: ProjectionInput = {
      yearMonths,
      currentMonth,
      completeMonths,
      actuals,
      planned,
      budgets,
      payrollTotal,
    };

    const result = buildProjection(input);
    const janMonth = result.months.find((m) => m.monthKey === "2031-01");
    expect(janMonth!.feesFromFund).toBe(400);
  });

  it("REVISION received without a plan is averaged in open months", () => {
    const yearMonths = monthsBetween(d("2031-01-01"), d("2031-12-31"));
    const currentMonth = "2031-02";
    const completeMonths = new Set<string>();

    const postings = [
      { kind: "FEE_COLLECTION", date: d("2030-11-15"), amount: 600, feeLines: [{ head: "REVISION", amount: 600 }] },
      { kind: "FEE_COLLECTION", date: d("2030-12-10"), amount: 400, feeLines: [{ head: "REVISION", amount: 400 }] },
      { kind: "EXPENSE", date: d("2030-11-15"), amount: 100, expenseHead: "RENT" },
      { kind: "EXPENSE", date: d("2030-12-10"), amount: 100, expenseHead: "RENT" },
    ];

    const actuals = aggregateActuals(postings);

    const planned = new Map<string, PlannedMonth>();
    for (const month of yearMonths) {
      planned.set(month, { byHead: { TUITION: 1000, REVISION: 0, TRANSPORT: 0 }, fund: 0, studentsWithoutPlan: 0 });
    }

    const budgets = new Map<string, { annualAmount: number; overrides: Record<string, number> | null }>();
    const payrollTotal = 800;

    const input: ProjectionInput = {
      yearMonths,
      currentMonth,
      completeMonths,
      actuals,
      planned,
      budgets,
      payrollTotal,
    };

    const result = buildProjection(input);
    const janMonth = result.months.find((m) => m.monthKey === "2031-01");
    expect(janMonth!.fees).toBeGreaterThan(1000);
  });
});

describe("FeeProjectionService - feeProjection + setMonthComplete", () => {
  it("full worked example: projection before/after complete, reopen", async () => {
    const { yearId, child1Id, child2Id } = await setupYear();

    await recordPosting({ date: d("2030-11-15"), kind: "EXPENSE", mode: "CASH", amount: 900, expenseHead: "RENT" }, office);
    await recordPosting({ date: d("2030-11-20"), kind: "EXPENSE", mode: "CASH", amount: 300, expenseHead: "LUNCH" }, office);

    await recordPosting({ date: d("2030-12-10"), kind: "EXPENSE", mode: "CASH", amount: 1100, expenseHead: "RENT" }, office);
    await recordPosting({ date: d("2030-12-15"), kind: "EXPENSE", mode: "CASH", amount: 500, expenseHead: "LUNCH" }, office);

    const run = await PayrollRun.create({ monthKey: "2030-12", status: "approved_locked", runByUserId: principal.userId, lockedAt: new Date() });
    await Payslip.create({ payrollRunId: run._id, staffId: new Types.ObjectId(), netPay: 500 });
    await Payslip.create({ payrollRunId: run._id, staffId: new Types.ObjectId(), netPay: 300 });

    await recordPosting({ date: d("2031-01-05"), kind: "EXPENSE", mode: "CASH", amount: 1000, expenseHead: "RENT" }, office);
    await recordPosting({ date: d("2031-01-10"), kind: "EXPENSE", mode: "CASH", amount: 900, expenseHead: "SALARY" }, office);
    await recordPosting({ date: d("2031-01-15"), kind: "EXPENSE", mode: "CASH", amount: 700, expenseHead: "LUNCH" }, office);
    await recordPosting({ date: d("2031-01-20"), kind: "EXPENSE", mode: "CASH", amount: 400, expenseHead: "ASSETS" }, office);
    await recordPosting({ date: d("2031-01-05"), kind: "FEE_COLLECTION", mode: "CASH", studentId: child1Id, amount: 500, feeLines: [{ head: "SESSION", amount: 500 }] }, office);

    const proj1 = await feeProjection(yearId, d("2031-02-10"));

    expect(proj1.basisMonths).toEqual(["2030-11", "2030-12"]);

    const janMonth = proj1.months.find((m) => m.monthKey === "2031-01");
    expect(janMonth!.deficit).toBe(500);

    const febMonth = proj1.months.find((m) => m.monthKey === "2031-02");
    expect(febMonth!.deficit).toBe(200);

    expect(proj1.totals.deficit).toBe(2700);

    const nowJanEnd = d("2031-01-31");
    const completed = await setMonthComplete("2031-01", true, principal, nowJanEnd);
    expect(completed).toBe(true);

    const proj2 = await feeProjection(yearId, d("2031-02-10"));

    const janMonth2 = proj2.months.find((m) => m.monthKey === "2031-01");
    expect(janMonth2!.complete).toBe(true);
    expect(janMonth2!.deficit).toBe(500);

    expect(proj2.totals.deficit).toBe(5263);
    expect(proj2.totals.completeDeficit).toBe(500);
    expect(proj2.totals.openDeficit).toBe(4763);
    expect(proj2.basisMonths).toEqual(["2030-11", "2030-12", "2031-01"]);

    const reopened = await setMonthComplete("2031-01", false, principal);
    expect(reopened).toBe(false);

    const proj3 = await feeProjection(yearId, d("2031-02-10"));
    expect(proj3.totals.deficit).toBe(2700);
  });

  it("surplus month is negative and not clamped", async () => {
    const { yearId } = await setupYear();

    await recordPosting({ date: d("2031-01-05"), kind: "OTHER_INCOME", mode: "CASH", amount: 5000, incomeHead: "SADAKA" }, office);
    await recordPosting({ date: d("2031-01-10"), kind: "EXPENSE", mode: "CASH", amount: 100, expenseHead: "RENT" }, office);

    const proj = await feeProjection(yearId, d("2031-02-10"));
    const janMonth = proj.months.find((m) => m.monthKey === "2031-01");
    expect(janMonth!.deficit).toBeLessThan(0);
  });

  it("reversal posting lowers the expense", async () => {
    const { yearId } = await setupYear();

    const expense = await recordPosting({ date: d("2031-01-05"), kind: "EXPENSE", mode: "CASH", amount: 1000, expenseHead: "RENT" }, office);
    await reversePosting({ originalPostingId: String(expense._id), actor: principal });

    const proj = await feeProjection(yearId, d("2031-02-10"));
    const janMonth = proj.months.find((m) => m.monthKey === "2031-01");
    expect(janMonth!.expenseEntered).toBe(0);
  });

  it("ZAKAT_PASSED_ON / ZAKAT_RECEIVED / SUBSIDY change nothing", async () => {
    const { yearId } = await setupYear();

    await recordPosting({ date: d("2031-01-05"), kind: "OTHER_INCOME", mode: "CASH", amount: 1000, incomeHead: "ZAKAT_RECEIVED" }, office);
    await recordPosting({ date: d("2031-01-05"), kind: "EXPENSE", mode: "CASH", amount: 1000, expenseHead: "ZAKAT_PASSED_ON" }, office);
    await recordPosting({ date: d("2031-01-05"), kind: "OTHER_INCOME", mode: "CASH", amount: 500, incomeHead: "SUBSIDY" }, office);

    const proj = await feeProjection(yearId, d("2031-02-10"));
    const janMonth = proj.months.find((m) => m.monthKey === "2031-01");

    const { yearId: yearId2 } = await setupYear();
    await recordPosting({ date: d("2031-01-10"), kind: "EXPENSE", mode: "CASH", amount: 100, expenseHead: "RENT" }, office);
    const proj2 = await feeProjection(yearId2, d("2031-02-10"));
    const janMonth2 = proj2.months.find((m) => m.monthKey === "2031-01");

    expect(janMonth!.expense).toBe(janMonth2!.expense);
    expect(janMonth!.income).toBe(janMonth2!.income);
    expect(janMonth!.deficit).toBe(janMonth2!.deficit);
    expect(janMonth!.otherIncome).toBe(0);
  });

  it("budget 0 removes a head's estimate", async () => {
    const { yearId } = await setupYear();

    await recordPosting({ date: d("2030-11-15"), kind: "EXPENSE", mode: "CASH", amount: 900, expenseHead: "RENT" }, office);
    await recordPosting({ date: d("2030-12-10"), kind: "EXPENSE", mode: "CASH", amount: 1100, expenseHead: "RENT" }, office);

    await BudgetService.setBudgetLine({ academicYearId: yearId, head: "RENT", kind: "EXPENSE", annualAmount: 0 }, principal);

    const proj = await feeProjection(yearId, d("2031-02-10"));
    const rentLine = proj.estimate?.lines.find((l) => l.head === "RENT");
    expect(rentLine?.amount).toBe(0);
  });

  it("budget override of one month", async () => {
    const { yearId } = await setupYear();

    await BudgetService.setBudgetLine({ academicYearId: yearId, head: "RENT", kind: "EXPENSE", annualAmount: 12000, monthlyOverrides: { "2031-01": 5000 } }, principal);

    const proj = await feeProjection(yearId, d("2031-02-10"));
    const janMonth = proj.months.find((m) => m.monthKey === "2031-01");
    expect(janMonth!.expense).toBeGreaterThanOrEqual(5000);
  });

  it("open month where more is written than estimated uses the written amount", async () => {
    const { yearId } = await setupYear();

    await recordPosting({ date: d("2031-02-05"), kind: "EXPENSE", mode: "CASH", amount: 2000, expenseHead: "RENT" }, office);

    const proj = await feeProjection(yearId, d("2031-02-10"));
    const febMonth = proj.months.find((m) => m.monthKey === "2031-02");
    expect(febMonth!.expense).toBe(2000);
  });

  it("child who left (CLOSED, endKey 2031-03-15) counts in March and not in April", async () => {
    const { yearId, classId, sectionId } = await setupYear();
    const child3 = await Student.create({ _id: new Types.ObjectId(), schoolId: "C3", name: "Child Three", active: true });
    await Enrolment.create({ studentId: child3._id, academicYearId: new Types.ObjectId(yearId), classId: new Types.ObjectId(classId), classLevel: 1, sectionId: new Types.ObjectId(sectionId), status: "CLOSED", startKey: "2031-01-01", endKey: "2031-03-15" });
    await setStudentFeePlan({ studentId: String(child3._id), heads: [{ head: "TUITION", active: true, amount: 1000 }], effectiveDate: "2031-01-01" }, principal);

    const proj = await feeProjection(yearId, d("2031-02-10"));
    const marMonth = proj.months.find((m) => m.monthKey === "2031-03");
    const aprMonth = proj.months.find((m) => m.monthKey === "2031-04");

    expect(marMonth!.fees).toBeGreaterThan(0);
    expect(aprMonth!.fees).toBe(2000);
  });

  it("child starting 2031-05-10 counts from May", async () => {
    const { yearId, classId, sectionId } = await setupYear();
    const child3 = await Student.create({ _id: new Types.ObjectId(), schoolId: "C3", name: "Child Three", active: true });
    await Enrolment.create({ studentId: child3._id, academicYearId: new Types.ObjectId(yearId), classId: new Types.ObjectId(classId), classLevel: 1, sectionId: new Types.ObjectId(sectionId), status: "ACTIVE", startKey: "2031-05-10" });
    await setStudentFeePlan({ studentId: String(child3._id), heads: [{ head: "TUITION", active: true, amount: 1000 }], effectiveDate: "2031-05-10" }, principal);

    const proj = await feeProjection(yearId, d("2031-02-10"));
    const aprMonth = proj.months.find((m) => m.monthKey === "2031-04");
    const mayMonth = proj.months.find((m) => m.monthKey === "2031-05");

    expect(aprMonth!.fees).toBe(2000);
    expect(mayMonth!.fees).toBe(3000);
  });

  it("plan version from 2031-07-01 changes fees from July", async () => {
    const { yearId, child1Id } = await setupYear();

    await setStudentFeePlan({ studentId: child1Id, heads: [{ head: "TUITION", active: true, amount: 1500 }], effectiveDate: "2031-07-01" }, principal);

    const proj = await feeProjection(yearId, d("2031-02-10"));
    const junMonth = proj.months.find((m) => m.monthKey === "2031-06");
    const julMonth = proj.months.find((m) => m.monthKey === "2031-07");

    expect(junMonth!.fees).toBe(2000);
    expect(julMonth!.fees).toBe(2500);
  });

  it("support with endDate 2031-06-30 stops in July", async () => {
    const { yearId, child1Id } = await setupYear();
    const provider = await createFeeProvider({ name: "Test Fund 2" });

    await setFeeSupportAllocation(
      { studentId: child1Id, providerId: String(provider._id), coverage: [{ head: "TUITION", type: "AMOUNT", amount: 400 }], effectiveDate: d("2031-07-01"), status: "ACTIVE", endDate: d("2031-06-30") },
      principal
    );

    const proj = await feeProjection(yearId, d("2031-02-10"));
    const junMonth = proj.months.find((m) => m.monthKey === "2031-06");
    const julMonth = proj.months.find((m) => m.monthKey === "2031-07");

    expect(junMonth!.feesFromFund).toBe(400);
    expect(julMonth!.feesFromFund).toBe(0);
  });

  it("later ENDED row stops the support", async () => {
    const { yearId, child1Id } = await setupYear();
    const provider = await createFeeProvider({ name: "Test Fund 3" });

    await setFeeSupportAllocation(
      { studentId: child1Id, providerId: String(provider._id), coverage: [{ head: "TUITION", type: "AMOUNT", amount: 400 }], effectiveDate: d("2031-01-01"), status: "ACTIVE", endDate: null },
      principal
    );
    await setFeeSupportAllocation(
      { studentId: child1Id, providerId: String(provider._id), coverage: [{ head: "TUITION", type: "AMOUNT", amount: 400 }], effectiveDate: d("2031-07-01"), status: "ENDED", endDate: d("2031-06-30") },
      principal
    );

    const proj = await feeProjection(yearId, d("2031-02-10"));
    const junMonth = proj.months.find((m) => m.monthKey === "2031-06");
    const julMonth = proj.months.find((m) => m.monthKey === "2031-07");

    expect(junMonth!.feesFromFund).toBe(400);
    expect(julMonth!.feesFromFund).toBe(0);
  });

  it("feesNotStarted child not counted as 'without plan'", async () => {
    const { yearId, classId, sectionId } = await setupYear();
    const child3 = await Student.create({ _id: new Types.ObjectId(), schoolId: "C3", name: "Child Three", active: true, feesNotStarted: true });
    await Enrolment.create({ studentId: child3._id, academicYearId: new Types.ObjectId(yearId), classId: new Types.ObjectId(classId), classLevel: 1, sectionId: new Types.ObjectId(sectionId), status: "ACTIVE", startKey: "2031-01-01" });

    const proj = await feeProjection(yearId, d("2031-02-10"));
    const janMonth = proj.months.find((m) => m.monthKey === "2031-01");
    expect(janMonth!.studentsWithoutPlan).toBe(0);
  });

  it("unlocked payroll and one older than 3 months are ignored", async () => {
    const { yearId } = await setupYear();

    const run1 = await PayrollRun.create({ monthKey: "2031-01", status: "draft", runByUserId: principal.userId });
    await Payslip.create({ payrollRunId: run1._id, staffId: new Types.ObjectId(), netPay: 1000 });

    const run2 = await PayrollRun.create({ monthKey: "2030-10", status: "approved_locked", runByUserId: principal.userId, lockedAt: new Date() });
    await Payslip.create({ payrollRunId: run2._id, staffId: new Types.ObjectId(), netPay: 1000 });

    const proj = await feeProjection(yearId, d("2031-02-10"));
    const estimate = proj.estimate;
    const salaryLine = estimate?.lines.find((l) => l.head === "SALARY");
    expect(salaryLine?.amount).toBe(800);
  });

  it("payroll test: 2030-12 locked run 500+300, then only unlocked and old run", async () => {
    const { yearId } = await setupYear();

    const run = await PayrollRun.create({ monthKey: "2030-12", status: "approved_locked", runByUserId: principal.userId, lockedAt: new Date() });
    await Payslip.create({ payrollRunId: run._id, staffId: new Types.ObjectId(), netPay: 500 });
    await Payslip.create({ payrollRunId: run._id, staffId: new Types.ObjectId(), netPay: 300 });

    const proj1 = await feeProjection(yearId, d("2031-02-10"));
    const salaryLine1 = proj1.estimate?.lines.find((l) => l.head === "SALARY");
    expect(salaryLine1?.amount).toBe(800);

    await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
    await setupYear();

    const runDraft = await PayrollRun.create({ monthKey: "2031-01", status: "draft", runByUserId: principal.userId });
    await Payslip.create({ payrollRunId: runDraft._id, staffId: new Types.ObjectId(), netPay: 1000 });

    const runOld = await PayrollRun.create({ monthKey: "2030-10", status: "approved_locked", runByUserId: principal.userId, lockedAt: new Date() });
    await Payslip.create({ payrollRunId: runOld._id, staffId: new Types.ObjectId(), netPay: 1000 });

    const proj2 = await feeProjection(yearId, d("2031-02-10"));
    const salaryLine2 = proj2.estimate?.lines.find((l) => l.head === "SALARY");
    expect(salaryLine2).toBeUndefined();
  });

  it("setMonthComplete refuses: OFFICE", async () => {
    const { yearId } = await setupYear();
    await expect(setMonthComplete("2031-01", true, office, d("2031-01-31"))).rejects.toThrow(/প্রধান শিক্ষক/);
  });

  it("setMonthComplete refuses: invalid monthKey 2031-13", async () => {
    const { yearId } = await setupYear();
    await expect(setMonthComplete("2031-13", true, principal, d("2031-01-31"))).rejects.toThrow(/মাস বৈধ নয়/);
  });

  it("setMonthComplete refuses: month before its last day", async () => {
    const { yearId } = await setupYear();
    await recordPosting({ date: d("2031-02-05"), kind: "EXPENSE", mode: "CASH", amount: 100, expenseHead: "RENT" }, office);
    await expect(setMonthComplete("2031-02", true, principal, new Date("2031-02-27T12:00:00Z"))).rejects.toThrow(/মাস শেষ হওয়ার আগে/);
    const result = await setMonthComplete("2031-02", true, principal, new Date("2031-02-28T00:30:00+06:00"));
    expect(result).toBe(true);
  });

  it("setMonthComplete refuses: month with no expense", async () => {
    const { yearId } = await setupYear();
    await expect(setMonthComplete("2031-03", true, principal, d("2031-03-31"))).rejects.toThrow(/খরচ লেখা নেই/);
  });

  it("completing twice writes one audit row", async () => {
    const { yearId } = await setupYear();
    await recordPosting({ date: d("2031-01-05"), kind: "EXPENSE", mode: "CASH", amount: 100, expenseHead: "RENT" }, office);

    await setMonthComplete("2031-01", true, principal, d("2031-01-31"));
    await setMonthComplete("2031-01", true, principal, d("2031-01-31"));

    const audits = await Audit.find({ eventKind: "FINANCE_MONTH_COMPLETED", "meta.monthKey": "2031-01" }).lean();
    expect(audits.length).toBe(1);
  });

  it("bad and unknown year ids are refused", async () => {
    await expect(feeProjection("invalid-id")).rejects.toThrow(/শिक्षাবর্ষ পাওয়া যায়নি/);
    await expect(feeProjection(String(new Types.ObjectId()))).rejects.toThrow(/শিক্ষাবর্ষ পাওয়া যায়নি/);
  });

  it("canComplete true/false", async () => {
    const { yearId } = await setupYear();
    await recordPosting({ date: d("2031-01-05"), kind: "EXPENSE", mode: "CASH", amount: 100, expenseHead: "RENT" }, office);

    const proj1 = await feeProjection(yearId, d("2031-01-15"));
    const janMonth1 = proj1.months.find((m) => m.monthKey === "2031-01");
    expect(janMonth1!.canComplete).toBe(false);

    const proj2 = await feeProjection(yearId, d("2031-01-31"));
    const janMonth2 = proj2.months.find((m) => m.monthKey === "2031-01");
    expect(janMonth2!.canComplete).toBe(true);

    const proj3 = await feeProjection(yearId, d("2031-02-10"));
    const febMonth = proj3.months.find((m) => m.monthKey === "2031-02");
    expect(febMonth!.canComplete).toBe(false);
  });
});