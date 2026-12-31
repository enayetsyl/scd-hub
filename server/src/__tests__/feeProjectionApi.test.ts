/**
 * Fee projection API (owner 28 Dec 2026). Real in-memory MongoDB; invented names and IDs only.
 * The resolver reads the real clock, so the school year is last calendar year: every month of it is over.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

import { builder } from "../schema";
import "../modules/finance/resolvers/feeProjection";
import "../modules/finance/resolvers/budget";
import { MONTH_KEY_BAD, YEAR_NOT_FOUND } from "../modules/finance/feeProjectionText";
import { monthsBetween } from "../modules/finance/budgetMath";
import { setStudentFeePlan } from "../modules/finance/services/StudentFeePlanService";
import { createFeeProvider, setFeeSupportAllocation } from "../modules/finance/services/FeeSupportService";
import { recordPosting } from "../modules/finance/services/FinanceSnapshotService";
import { FinanceMonthClose } from "../modules/finance/models/FinanceMonthClose";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Student } from "../modules/foundation/models/Student";
import { Enrolment } from "../modules/foundation/models/Enrolment";
import { dhakaDayKey } from "../lib/dhakaDay";

type Who = { userId: string; role: string; grantedPermissions?: string[] } | null;

let mongo: MongoMemoryServer;
const principal = { userId: String(new Types.ObjectId()), role: "PRINCIPAL" };
const office = { userId: String(new Types.ObjectId()), role: "OFFICE" };
const teacher = { userId: String(new Types.ObjectId()), role: "TEACHER" };
const guardian = { userId: String(new Types.ObjectId()), role: "GUARDIAN" };

const year = Number(dhakaDayKey(new Date()).slice(0, 4)) - 1;
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const MONTHS = monthsBetween(d(`${year}-01-01`), d(`${year}-12-31`));
const JAN = MONTHS[0];

const schema = builder.toSchema();
const gql = async (source: string, who: Who, variableValues?: Record<string, unknown>) =>
  (await graphql({ schema, source, variableValues, contextValue: { auth: who } })) as ExecutionResult<any>;

const PROJECTION_QUERY = `
  query($academicYearId: String!) {
    financeFeeProjection(academicYearId: $academicYearId) {
      academicYearId
      currentMonth
      basisMonths
      months {
        monthKey complete completedAt canComplete fees feesFromFund feesReceived otherIncome
        income expense expenseEntered salaryEntered deficit studentsWithoutPlan
      }
      totals { income expense deficit completeDeficit openDeficit completeCount }
      estimate { monthKey total lines { head amount source } }
    }
  }
`;
const SET_COMPLETE = `
  mutation($monthKey: String!, $complete: Boolean!) {
    setFinanceMonthComplete(monthKey: $monthKey, complete: $complete)
  }
`;

let yearId = "";

/** A child enrolled for the whole year. */
async function addChild() {
  const _id = new Types.ObjectId();
  await Student.collection.insertOne({ _id, schoolId: `SYN-${_id}`, name: "Syn Child", active: true });
  await Enrolment.create({
    studentId: _id,
    academicYearId: yearId,
    classId: new Types.ObjectId(),
    classLevel: 1,
    sectionId: new Types.ObjectId(),
    status: "ACTIVE",
    startKey: `${JAN}-01`,
  });
  return String(_id);
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await FinanceMonthClose.init();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const row = await AcademicYear.create({ label: String(year), startDate: d(`${year}-01-01`), endDate: d(`${year}-12-31`) });
  yearId = String(row._id);
});

describe("financeFeeProjection and setFinanceMonthComplete", () => {
  it("gives the Principal the exact figures, before and after January is completed and opened again", async () => {
    const child = await addChild();
    await addChild(); // no plan
    await setStudentFeePlan(
      { studentId: child, heads: [{ head: "TUITION", amount: 1000, active: true }], effectiveDate: `${JAN}-01` },
      principal,
    );
    const providerId = String((await createFeeProvider({ name: "Syn Fund" }))._id);
    await setFeeSupportAllocation(
      { studentId: child, providerId, coverage: [{ head: "TUITION", type: "AMOUNT", amount: 400 }], effectiveDate: d(`${JAN}-01`) },
      principal,
    );
    const date = d(`${JAN}-15`);
    await recordPosting({ date, kind: "EXPENSE", mode: "CASH", amount: 900, expenseHead: "RENT" }, office);
    await recordPosting({ date, kind: "EXPENSE", mode: "CASH", amount: 700, expenseHead: "SALARY" }, office);
    await recordPosting({ date, kind: "OTHER_INCOME", mode: "CASH", amount: 250, incomeHead: "SADAKA" }, office);
    await recordPosting(
      { date, kind: "FEE_COLLECTION", mode: "CASH", studentId: child, payer: "GUARDIAN", feeLines: [{ head: "TUITION", amount: 600 }] },
      office,
    );
    const read = async () => {
      const res = await gql(PROJECTION_QUERY, principal, { academicYearId: yearId });
      expect(res.errors).toBeUndefined();
      return res.data!.financeFeeProjection;
    };

    const before = await read();
    expect(before.months[0]).toMatchObject({ complete: false, completedAt: null, canComplete: true });

    const done = await gql(SET_COMPLETE, principal, { monthKey: JAN, complete: true });
    expect(done.errors).toBeUndefined();
    expect(done.data!.setFinanceMonthComplete).toBe(true);

    const after = await read();
    expect(after.academicYearId).toBe(yearId);
    expect(after.currentMonth).toBe(dhakaDayKey(new Date()).slice(0, 7));
    expect(after.basisMonths).toEqual([JAN]);
    expect(after.months.map((m: { monthKey: string }) => m.monthKey)).toEqual(MONTHS);
    expect(after.months[0]).toEqual({
      monthKey: JAN,
      complete: true,
      completedAt: expect.any(String),
      canComplete: false,
      fees: 1000,
      feesFromFund: 400,
      feesReceived: 600,
      otherIncome: 250,
      income: 1250,
      expense: 1600,
      expenseEntered: 1600,
      salaryEntered: 700,
      deficit: 350,
      studentsWithoutPlan: 1,
    });
    // January 350, then eleven open months of 1600 expense against 1000 fees.
    expect(after.totals).toEqual({
      income: 12250,
      expense: 19200,
      deficit: 6950,
      completeDeficit: 350,
      openDeficit: 6600,
      completeCount: 1,
    });
    expect(after.estimate).toEqual({
      monthKey: MONTHS[11],
      total: 1600,
      lines: [
        { head: "RENT", amount: 900, source: "AVERAGE" },
        { head: "SALARY", amount: 700, source: "AVERAGE" },
      ],
    });

    const open = await gql(SET_COMPLETE, principal, { monthKey: JAN, complete: false });
    expect(open.errors).toBeUndefined();
    expect(open.data!.setFinanceMonthComplete).toBe(false);
    expect((await read()).months[0]).toMatchObject({ complete: false, completedAt: null });
  });
});

describe("permission refusals", () => {
  /** A month that could be completed, so only the permission stands in the way. */
  beforeEach(async () => {
    await recordPosting({ date: d(`${JAN}-15`), kind: "EXPENSE", mode: "CASH", amount: 100, expenseHead: "RENT" }, office);
  });

  async function expectRefused(who: Who) {
    const q = await gql(PROJECTION_QUERY, who, { academicYearId: yearId });
    expect(q.errors).toBeDefined();
    expect(q.data).toEqual({ financeFeeProjection: null }); // the field is nullable: no figure comes back
    const m = await gql(SET_COMPLETE, who, { monthKey: JAN, complete: true });
    expect(m.errors).toBeDefined();
    expect(m.data).toEqual({ setFinanceMonthComplete: null });
    expect(await FinanceMonthClose.countDocuments()).toBe(0);
  }

  it.each([office, teacher, guardian])("refuses $role on both fields", expectRefused);

  it.each([office, teacher, guardian])("refuses $role even with both actions granted (LOCKED)", async (who) => {
    const granted = { ...who, grantedPermissions: ["fee_projection:view", "fee_projection:complete_month", "budget:view"] };
    // The control: the same grant list does work for a permission that is not locked.
    const control = await gql(`query($id: String!) { budgetLines(academicYearId: $id) { head } }`, granted, { id: yearId });
    expect(control.errors).toBeUndefined();
    await expectRefused(granted);
  });

  it("refuses a request with no login", async () => {
    await expectRefused(null);
  });
});

describe("readable errors", () => {
  it("says so for a wrong month key", async () => {
    const res = await gql(SET_COMPLETE, principal, { monthKey: "not-a-month", complete: true });
    expect(res.errors?.[0]?.message).toBe(MONTH_KEY_BAD);
  });

  it("says so for a wrong year id", async () => {
    const res = await gql(PROJECTION_QUERY, principal, { academicYearId: "not-a-valid-id" });
    expect(res.errors?.[0]?.message).toBe(YEAR_NOT_FOUND);
  });
});
