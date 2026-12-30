/**
 * Fee projection API tests (owner 28 Dec 2026).
 * Real in-memory MongoDB and graphql({ schema, source, contextValue: { auth } }).
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

const mockEmit = jest.fn().mockResolvedValue({ created: true });
jest.mock("../modules/notifications/services/NotificationService", () => ({ emit: (input: unknown) => mockEmit(input) }));

import { builder } from "../schema";
import "../modules/finance/resolvers/feeProjection";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { FinanceMonthClose } from "../modules/finance/models/FinanceMonthClose";
import { Audit } from "../modules/platform/models/Audit";
import { dhakaDayKey } from "../lib/dhakaDay";

let mongo: MongoMemoryServer;
const principal = { userId: String(new Types.ObjectId()), role: "PRINCIPAL" };
const office = { userId: String(new Types.ObjectId()), role: "OFFICE" };
const teacher = { userId: String(new Types.ObjectId()), role: "TEACHER" };
const guardian = { userId: String(new Types.ObjectId()), role: "GUARDIAN" };
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

builder.mutationField("_feeProjectionNoop", (t) => t.boolean({ resolve: () => true }));
const schema = builder.toSchema();
const gql = (source: string, who: { userId: string; role: string }, variableValues?: Record<string, unknown>): Promise<ExecutionResult> =>
  graphql({ schema, source, variableValues, contextValue: { auth: who } }) as Promise<ExecutionResult>;

let yearId = "";

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await FinanceMonthClose.init();
  await Audit.init();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const year = await AcademicYear.create({ name: "2031", startDate: d("2031-01-01"), endDate: d("2031-12-31") });
  yearId = String(year._id);
});

describe("financeFeeProjection query", () => {
  const PROJECTION_QUERY = `
    query($academicYearId: String!) {
      financeFeeProjection(academicYearId: $academicYearId) {
        academicYearId
        currentMonth
        basisMonths
        months {
          monthKey
          complete
          completedAt
          canComplete
          fees
          feesFromFund
          feesReceived
          otherIncome
          income
          expense
          expenseEntered
          salaryEntered
          deficit
          studentsWithoutPlan
        }
        totals {
          income
          expense
          deficit
          completeDeficit
          openDeficit
          completeCount
        }
        estimate {
          monthKey
          total
          lines {
            head
            amount
            source
          }
        }
      }
    }
  `;

  it("Principal reads the projection (small invented data, year 2031)", async () => {
    const res = await gql(PROJECTION_QUERY, principal, { academicYearId: yearId });
    expect(res.errors).toBeUndefined();
    const data = res.data?.financeFeeProjection;
    expect(data).toBeDefined();
    expect(data.academicYearId).toBe(yearId);
    expect(data.currentMonth).toBe("2031-01");
    expect(Array.isArray(data.basisMonths)).toBe(true);
    expect(Array.isArray(data.months)).toBe(true);
    expect(data.months.length).toBe(12);
    expect(data.totals).toBeDefined();
    expect(typeof data.totals.income).toBe("number");
    expect(typeof data.totals.expense).toBe("number");
    expect(typeof data.totals.deficit).toBe("number");
    expect(typeof data.totals.completeDeficit).toBe("number");
    expect(typeof data.totals.openDeficit).toBe("number");
    expect(typeof data.totals.completeCount).toBe("number");
    // estimate may be null or present
    if (data.estimate) {
      expect(typeof data.estimate.monthKey).toBe("string");
      expect(typeof data.estimate.total).toBe("number");
      expect(Array.isArray(data.estimate.lines)).toBe(true);
    }
  });

  it("Principal marks a month complete; next read shows it complete; reopening works", async () => {
    // First read
    let res = await gql(PROJECTION_QUERY, principal, { academicYearId: yearId });
    expect(res.errors).toBeUndefined();
    const firstMonth = res.data?.financeFeeProjection.months[0];
    expect(firstMonth.complete).toBe(false);
    expect(firstMonth.completedAt).toBeNull();

    // Mark January complete
    const SET_COMPLETE = `
      mutation($monthKey: String!, $complete: Boolean!) {
        setFinanceMonthComplete(monthKey: $monthKey, complete: $complete)
      }
    `;
    const m1 = await gql(SET_COMPLETE, principal, { monthKey: "2031-01", complete: true });
    expect(m1.errors).toBeUndefined();
    expect(m1.data?.setFinanceMonthComplete).toBe(true);

    // Read again — should show complete
    res = await gql(PROJECTION_QUERY, principal, { academicYearId: yearId });
    expect(res.errors).toBeUndefined();
    const afterComplete = res.data?.financeFeeProjection.months[0];
    expect(afterComplete.complete).toBe(true);
    expect(afterComplete.completedAt).not.toBeNull();

    // Reopen it
    const m2 = await gql(SET_COMPLETE, principal, { monthKey: "2031-01", complete: false });
    expect(m2.errors).toBeUndefined();
    expect(m2.data?.setFinanceMonthComplete).toBe(false);

    // Read again — should show not complete
    res = await gql(PROJECTION_QUERY, principal, { academicYearId: yearId });
    expect(res.errors).toBeUndefined();
    const afterReopen = res.data?.financeFeeProjection.months[0];
    expect(afterReopen.complete).toBe(false);
    expect(afterReopen.completedAt).toBeNull();
  });
});

describe("permission refusals", () => {
  const PROJECTION_QUERY = `
    query($academicYearId: String!) {
      financeFeeProjection(academicYearId: $academicYearId) {
        academicYearId
      }
    }
  `;
  const SET_COMPLETE = `
    mutation($monthKey: String!, $complete: Boolean!) {
      setFinanceMonthComplete(monthKey: $monthKey, complete: $complete)
    }
  `;

  it("OFFICE is refused on BOTH fields", async () => {
    const q = await gql(PROJECTION_QUERY, office, { academicYearId: yearId });
    expect(q.errors).toBeDefined();
    const m = await gql(SET_COMPLETE, office, { monthKey: "2031-01", complete: true });
    expect(m.errors).toBeDefined();
  });

  it("TEACHER is refused on BOTH fields", async () => {
    const q = await gql(PROJECTION_QUERY, teacher, { academicYearId: yearId });
    expect(q.errors).toBeDefined();
    const m = await gql(SET_COMPLETE, teacher, { monthKey: "2031-01", complete: true });
    expect(m.errors).toBeDefined();
  });

  it("GUARDIAN is refused on BOTH fields", async () => {
    const q = await gql(PROJECTION_QUERY, guardian, { academicYearId: yearId });
    expect(q.errors).toBeDefined();
    const m = await gql(SET_COMPLETE, guardian, { monthKey: "2031-01", complete: true });
    expect(m.errors).toBeDefined();
  });

  it("OFFICE with extra grant of these permissions is still refused (LOCKED)", async () => {
    const officeWithGrant = { ...office, grants: ["fee_projection:view", "fee_projection:complete_month"] };
    const q = await gql(PROJECTION_QUERY, officeWithGrant, { academicYearId: yearId });
    expect(q.errors).toBeDefined();
    const m = await gql(SET_COMPLETE, officeWithGrant, { monthKey: "2031-01", complete: true });
    expect(m.errors).toBeDefined();
  });

  it("TEACHER with extra grant of these permissions is still refused (LOCKED)", async () => {
    const teacherWithGrant = { ...teacher, grants: ["fee_projection:view", "fee_projection:complete_month"] };
    const q = await gql(PROJECTION_QUERY, teacherWithGrant, { academicYearId: yearId });
    expect(q.errors).toBeDefined();
    const m = await gql(SET_COMPLETE, teacherWithGrant, { monthKey: "2031-01", complete: true });
    expect(m.errors).toBeDefined();
  });

  it("GUARDIAN with extra grant of these permissions is still refused (LOCKED)", async () => {
    const guardianWithGrant = { ...guardian, grants: ["fee_projection:view", "fee_projection:complete_month"] };
    const q = await gql(PROJECTION_QUERY, guardianWithGrant, { academicYearId: yearId });
    expect(q.errors).toBeDefined();
    const m = await gql(SET_COMPLETE, guardianWithGrant, { monthKey: "2031-01", complete: true });
    expect(m.errors).toBeDefined();
  });

  it("No login is refused", async () => {
    const q = await gql(PROJECTION_QUERY, { userId: "", role: "" }, { academicYearId: yearId });
    expect(q.errors).toBeDefined();
    const m = await gql(SET_COMPLETE, { userId: "", role: "" }, { monthKey: "2031-01", complete: true });
    expect(m.errors).toBeDefined();
  });
});

describe("readable errors", () => {
  const SET_COMPLETE = `
    mutation($monthKey: String!, $complete: Boolean!) {
      setFinanceMonthComplete(monthKey: $monthKey, complete: $complete)
    }
  `;
  const PROJECTION_QUERY = `
    query($academicYearId: String!) {
      financeFeeProjection(academicYearId: $academicYearId) {
        academicYearId
      }
    }
  `;

  it("Wrong month key gives a readable error, not a crash", async () => {
    const res = await gql(SET_COMPLETE, principal, { monthKey: "not-a-month", complete: true });
    expect(res.errors).toBeDefined();
    const msg = res.errors?.[0]?.message ?? "";
    expect(msg).toContain("মাস বৈধ নয়");
  });

  it("Wrong year id gives a readable error, not a crash", async () => {
    const res = await gql(PROJECTION_QUERY, principal, { academicYearId: "not-a-valid-id" });
    expect(res.errors).toBeDefined();
    const msg = res.errors?.[0]?.message ?? "";
    expect(msg).toContain("শিক্ষাবর্ষ পাওয়া যায়নি");
  });
});
