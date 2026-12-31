/**
 * Fee projection (owner 28 Dec 2026). Real in-memory MongoDB; invented names and IDs only.
 * Worked example checked to the taka.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { buildProjection, type PlannedMonth, type ProjectionInput } from "../modules/finance/feeProjectionMath";
import {
  MONTH_KEY_BAD,
  MONTH_NO_EXPENSE,
  MONTH_NOT_OVER,
  MONTH_PRINCIPAL_ONLY,
  YEAR_NOT_FOUND,
} from "../modules/finance/feeProjectionText";
import { aggregateActuals, monthsBetween, type ActualPostingLike } from "../modules/finance/budgetMath";
import { feeProjection, setMonthComplete } from "../modules/finance/services/FeeProjectionService";
import { setBudgetLine } from "../modules/finance/services/BudgetService";
import { setStudentFeePlan } from "../modules/finance/services/StudentFeePlanService";
import { createFeeProvider, setFeeSupportAllocation } from "../modules/finance/services/FeeSupportService";
import { recordPosting, reversePosting } from "../modules/finance/services/FinanceSnapshotService";
import * as AuditService from "../modules/platform/services/AuditService";
import { Audit } from "../modules/platform/models/Audit";
import { FinanceMonthClose } from "../modules/finance/models/FinanceMonthClose";
import { StudentFeePlan } from "../modules/finance/models/StudentFeePlan";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Student } from "../modules/foundation/models/Student";
import { Enrolment } from "../modules/foundation/models/Enrolment";
import { PayrollRun } from "../modules/hr/models/PayrollRun";
import { Payslip } from "../modules/hr/models/Payslip";

let mongo: MongoMemoryServer;
const principal = { userId: String(new Types.ObjectId()), role: "PRINCIPAL" };
const office = { userId: String(new Types.ObjectId()), role: "OFFICE" };
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const NOW = d("2031-02-10");
const YEAR = monthsBetween(d("2031-01-01"), d("2031-12-31"));

let yearId = "";
let child1 = "";
let child2 = "";
let fundId = "";

/** A child of the year with an optional TUITION plan from the start day. */
async function addChild(tuition: number | null, extra: { start?: string; end?: string; feesNotStarted?: boolean } = {}) {
  const _id = new Types.ObjectId();
  const startKey = extra.start ?? "2031-01-01";
  await Student.collection.insertOne({ _id, schoolId: `SYN-${_id}`, name: "Syn Child", active: true });
  await Enrolment.create({
    studentId: _id,
    academicYearId: yearId,
    classId: new Types.ObjectId(),
    classLevel: 1,
    sectionId: new Types.ObjectId(),
    status: extra.end ? "CLOSED" : "ACTIVE",
    startKey,
    endKey: extra.end,
  });
  if (tuition !== null) await plan(String(_id), [["TUITION", tuition]], startKey);
  if (extra.feesNotStarted) await Student.updateOne({ _id }, { feesNotStarted: true });
  return String(_id);
}

const plan = (studentId: string, heads: Array<[string, number]>, effectiveDate: string) =>
  setStudentFeePlan({ studentId, heads: heads.map(([head, amount]) => ({ head, amount, active: true })), effectiveDate }, principal);

const support = (studentId: string, from: string, extra: { status?: string; endDate?: Date } = {}) =>
  setFeeSupportAllocation(
    { studentId, providerId: fundId, coverage: [{ head: "TUITION", type: "AMOUNT", amount: 400 }], effectiveDate: d(from), ...extra },
    principal,
  );

const spend = (date: string, amount: number, expenseHead: string) =>
  recordPosting({ date: d(date), kind: "EXPENSE", mode: "CASH", amount, expenseHead }, office);
const earn = (date: string, amount: number, incomeHead: string) =>
  recordPosting({ date: d(date), kind: "OTHER_INCOME", mode: "CASH", amount, incomeHead }, office);
const fee = (date: string, amount: number, head: string) =>
  recordPosting({ date: d(date), kind: "FEE_COLLECTION", mode: "CASH", studentId: child2, feeLines: [{ head, amount }] }, office);

async function payroll(monthKey: string, status: string, ...nets: number[]) {
  const run = await PayrollRun.create({ monthKey, status, workingDays: 26, preparedBy: new Types.ObjectId(), preparedAt: new Date() });
  await Payslip.collection.insertMany(nets.map((netPay) => ({ payrollRunId: run._id, staffProfileId: new Types.ObjectId(), netPay })));
}

const view = () => feeProjection(yearId, NOW);
const month = async (key: string) => (await view()).months.find((m) => m.monthKey === key)!;
const line = async (head: string) => (await view()).estimate!.lines.find((l) => l.head === head);
/** Expense history of the two months before the year. */
async function history() {
  await spend("2030-11-15", 900, "RENT");
  await spend("2030-11-20", 300, "LUNCH");
  await spend("2030-12-10", 1100, "RENT");
  await spend("2030-12-15", 500, "LUNCH");
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([FinanceMonthClose, StudentFeePlan].map((m) => m.init()));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  yearId = String((await AcademicYear.create({ label: "2031", startDate: d("2031-01-01"), endDate: d("2031-12-31") }))._id);
  child1 = await addChild(1000);
  child2 = await addChild(1000);
  fundId = String((await createFeeProvider({ name: "Syn Fund" }))._id);
  await support(child1, "2031-01-01");
});

describe("buildProjection", () => {
  const build = (postings: ActualPostingLike[], extra: Partial<ProjectionInput> = {}) =>
    buildProjection({
      yearMonths: YEAR,
      currentMonth: "2031-02",
      completeMonths: new Set(),
      actuals: aggregateActuals(postings),
      planned: new Map<string, PlannedMonth>(),
      budgets: new Map(),
      payrollTotal: null,
      ...extra,
    });
  const rent = (date: string, amount = 100): ActualPostingLike => ({ kind: "EXPENSE", date: d(date), amount, expenseHead: "RENT" });
  const feeRow = (date: string, amount: number): ActualPostingLike => ({
    kind: "FEE_COLLECTION",
    date: d(date),
    amount,
    feeLines: [{ head: "REVISION", amount }],
  });

  it("keeps the latest 12 basis months", () => {
    const earlier = monthsBetween(d("2029-01-01"), d("2030-12-31")).map((m) => rent(`${m}-15`));
    const result = build(earlier, { completeMonths: new Set(["2031-01", "2031-02"]) });
    expect(result.basisMonths).toEqual([...monthsBetween(d("2030-03-01"), d("2030-12-31")), "2031-01", "2031-02"]);
  });

  it("uses the received or average fee where no plan says an amount, planned entry or not", () => {
    const result = build([
      rent("2030-11-15"),
      rent("2030-12-15"),
      feeRow("2030-11-05", 600),
      feeRow("2030-12-05", 400),
      feeRow("2031-03-05", 700),
    ]);
    expect(result.months[0]).toMatchObject({ fees: 500, feesReceived: 0 });
    expect(result.months[2]).toMatchObject({ fees: 700, feesReceived: 700 });
  });

  it("has no estimate when every month is complete", () => {
    expect(build([], { completeMonths: new Set(YEAR) }).estimate).toBeNull();
  });
});

describe("feeProjection", () => {
  it("the worked example: before the button, after it, and opened again", async () => {
    await history();
    await payroll("2030-12", "approved_locked", 500, 300);
    await spend("2031-01-05", 1000, "RENT");
    await spend("2031-01-10", 900, "SALARY");
    await spend("2031-01-15", 700, "LUNCH");
    await spend("2031-01-20", 400, "ASSETS");
    await fee("2031-01-05", 500, "SESSION");

    const before = await view();
    expect(before.months.map((m) => m.fees)).toEqual(Array(12).fill(2000));
    expect(before.months.map((m) => m.feesFromFund)).toEqual(Array(12).fill(400));
    expect(before.months.map((m) => m.deficit)).toEqual([500, ...Array(11).fill(200)]);
    expect(before.totals.deficit).toBe(2700);
    expect(before.basisMonths).toEqual(["2030-11", "2030-12"]);

    await expect(setMonthComplete("2031-01", true, principal, NOW)).resolves.toBe(true);
    const after = await view();
    expect(after.months.map((m) => m.deficit)).toEqual([500, ...Array(11).fill(433)]);
    expect(after.totals).toMatchObject({ deficit: 5263, completeDeficit: 500, openDeficit: 4763, completeCount: 1 });
    expect(after.basisMonths).toEqual(["2030-11", "2030-12", "2031-01"]);
    expect(after.months[0]).toMatchObject({ complete: true, completedAt: NOW.toISOString(), canComplete: false });

    await expect(setMonthComplete("2031-01", false, principal)).resolves.toBe(false);
    expect((await view()).totals.deficit).toBe(2700);
    expect(await Audit.countDocuments({ eventKind: "FINANCE_MONTH_REOPENED" })).toBe(1);
    await expect(setMonthComplete("2031-01", false, principal)).resolves.toBe(false);
    expect(await Audit.countDocuments({ eventKind: "FINANCE_MONTH_REOPENED" })).toBe(1);
  });

  it("counts session and admission money as other income", async () => {
    await fee("2031-01-05", 500, "SESSION");
    await fee("2031-01-06", 300, "ADMISSION");
    expect(await month("2031-01")).toMatchObject({ fees: 2000, otherIncome: 800, income: 2800 });
  });

  it("shows a surplus month as negative", async () => {
    await earn("2031-01-05", 5000, "SADAKA");
    await spend("2031-01-10", 100, "RENT");
    expect((await month("2031-01")).deficit).toBe(-6900);
  });

  it("lowers the expense by a reversal", async () => {
    const posting = await spend("2031-01-05", 1000, "RENT");
    await spend("2031-01-06", 100, "RENT");
    await reversePosting(String(posting._id), principal);
    expect((await month("2031-01")).expenseEntered).toBe(100);
  });

  it("is not changed by Zakat or Subsidy rows", async () => {
    await history();
    await spend("2031-01-10", 100, "RENT");
    const without = await view();
    await earn("2030-12-05", 1000, "ZAKAT_RECEIVED");
    await spend("2030-12-06", 1000, "ZAKAT_PASSED_ON");
    await earn("2031-01-05", 1000, "ZAKAT_RECEIVED");
    await spend("2031-01-06", 1000, "ZAKAT_PASSED_ON");
    await earn("2031-01-07", 500, "SUBSIDY");
    expect(await view()).toEqual(without);
  });

  it("estimates nothing for a head with a budget of 0", async () => {
    await history();
    expect(await line("RENT")).toEqual({ head: "RENT", amount: 1000, source: "AVERAGE" });
    await setBudgetLine({ academicYearId: yearId, head: "RENT", kind: "EXPENSE", annualAmount: 0 }, principal);
    expect(await line("RENT")).toBeUndefined();
    expect((await month("2031-02")).expense).toBe(400);
  });

  it("follows the budget override of one month", async () => {
    await setBudgetLine(
      { academicYearId: yearId, head: "RENT", kind: "EXPENSE", annualAmount: 12000, monthlyOverrides: { "2031-01": 5000 } },
      principal,
    );
    expect((await month("2031-01")).expense).toBe(5000);
    expect((await month("2031-02")).expense).toBe(1000);
  });

  it("uses the written amount when it is more than the estimate", async () => {
    await history();
    await spend("2031-02-05", 2000, "RENT");
    expect((await month("2031-02")).expense).toBe(2400);
  });

  it("counts a child who left up to the month they left", async () => {
    await addChild(1000, { end: "2031-03-15" });
    expect((await month("2031-03")).fees).toBe(3000);
    expect((await month("2031-04")).fees).toBe(2000);
  });

  it("counts a child from the month they start", async () => {
    await addChild(1000, { start: "2031-05-10" });
    expect((await month("2031-04")).fees).toBe(2000);
    expect((await month("2031-05")).fees).toBe(3000);
  });

  it("changes the fees from the month of a new plan version", async () => {
    await plan(child1, [["TUITION", 1500]], "2031-07-01");
    expect((await month("2031-06")).fees).toBe(2000);
    expect((await month("2031-07")).fees).toBe(2500);
  });

  it("counts the fund once for a plan with two heads", async () => {
    await plan(child1, [["TUITION", 1000], ["TRANSPORT", 300]], "2031-01-01");
    expect(await month("2031-01")).toMatchObject({ fees: 2300, feesFromFund: 400 });
  });

  it("stops the support after its end date", async () => {
    await support(child1, "2031-01-01", { endDate: d("2031-06-30") });
    expect((await month("2031-06")).feesFromFund).toBe(400);
    expect((await month("2031-07")).feesFromFund).toBe(0);
  });

  it("stops the support from a later ENDED row", async () => {
    await support(child1, "2031-07-01", { status: "ENDED" });
    expect((await month("2031-06")).feesFromFund).toBe(400);
    expect((await month("2031-07")).feesFromFund).toBe(0);
  });

  it("counts children without a plan, a 0 plan too, but not one whose fees have not started", async () => {
    await addChild(null);
    const zero = await addChild(null);
    await StudentFeePlan.collection.insertOne({
      studentId: new Types.ObjectId(zero),
      heads: [{ head: "TUITION", active: true, amount: 0 }],
      effectiveDate: d("2031-01-01"),
    });
    await addChild(null, { feesNotStarted: true });
    expect((await month("2031-01")).studentsWithoutPlan).toBe(2);
  });

  it("takes the salary from a locked payroll of the last 3 months", async () => {
    await payroll("2030-12", "approved_locked", 500, 300);
    expect(await line("SALARY")).toEqual({ head: "SALARY", amount: 800, source: "PAYROLL" });
  });

  it("ignores an unlocked payroll and one older than 3 months", async () => {
    await payroll("2031-01", "prepared", 1000);
    await payroll("2030-10", "approved_locked", 1000);
    expect(await line("SALARY")).toBeUndefined();
  });

  it("refuses a bad or unknown year", async () => {
    await expect(feeProjection("nope")).rejects.toThrow(YEAR_NOT_FOUND);
    await expect(feeProjection(String(new Types.ObjectId()))).rejects.toThrow(YEAR_NOT_FOUND);
  });
});

describe("setMonthComplete", () => {
  const close = (key: string, at: Date = NOW, actor = principal) => setMonthComplete(key, true, actor, at);

  it("refuses anyone but the Principal, a bad month and a month with no expense", async () => {
    await expect(close("2031-01", NOW, office)).rejects.toThrow(MONTH_PRINCIPAL_ONLY);
    await expect(close("2031-13")).rejects.toThrow(MONTH_KEY_BAD);
    await expect(close("2031-01")).rejects.toThrow(MONTH_NO_EXPENSE);
  });

  it("opens the button only from the month's last Dhaka day", async () => {
    await spend("2031-02-02", 100, "RENT");
    await expect(close("2031-02", d("2031-02-03"))).rejects.toThrow(MONTH_NOT_OVER);
    await expect(close("2031-02", new Date("2031-02-27T12:00:00Z"))).rejects.toThrow(MONTH_NOT_OVER);
    expect((await feeProjection(yearId, d("2031-02-27"))).months[1].canComplete).toBe(false);
    expect((await feeProjection(yearId, d("2031-02-28"))).months[1].canComplete).toBe(true);
    await expect(close("2031-02", new Date("2031-02-28T00:30:00+06:00"))).resolves.toBe(true);
  });

  it("writes one audit row when completed twice", async () => {
    await spend("2031-01-05", 100, "RENT");
    await close("2031-01");
    await expect(close("2031-01")).resolves.toBe(true);
    expect(await Audit.countDocuments({ eventKind: "FINANCE_MONTH_COMPLETED" })).toBe(1);
  });

  it("does not take a failing audit for a second click", async () => {
    await spend("2031-01-05", 100, "RENT");
    const spy = jest.spyOn(AuditService, "writeAudit").mockRejectedValueOnce(Object.assign(new Error("audit down"), { code: 11000 }));
    await expect(close("2031-01")).rejects.toThrow("audit down");
    spy.mockRestore();
  });
});
