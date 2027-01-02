/**
 * Student fee plan (owner 27 Dec 2026): set only with the Principal's approval, filled into Daily Entry with the
 * fund's and the guardian's part, and stamped on receipts. Real in-memory MongoDB; invented names only.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

const mockEmit = jest.fn().mockResolvedValue({ created: true });
jest.mock("../modules/notifications/services/NotificationService", () => ({ emit: (input: unknown) => mockEmit(input) }));

import { builder } from "../schema";
import "../modules/finance/resolvers/financeChange";
import "../modules/finance/resolvers/financePosting";
import "../modules/finance/resolvers/feeSupport";
import "../modules/finance/resolvers/studentFeePlan";
import { Student } from "../modules/foundation/models/Student";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { StudentFeePlan } from "../modules/finance/models/StudentFeePlan";
import { FinanceChangeRequest } from "../modules/finance/models/FinanceChangeRequest";
import { FeeSupportAllocation } from "../modules/finance/models/FeeSupportAllocation";
import { createFeeProvider, providerStatement, recordProviderReceipt, setFeeSupportAllocation } from "../modules/finance/services/FeeSupportService";
import { yearOverview } from "../modules/finance/services/FinanceRollupService";
import { dhakaDayKey } from "../lib/dhakaDay";
import { setStudentFeePlan, studentFeeHeads } from "../modules/finance/services/StudentFeePlanService";
import { recordPosting, reversePosting } from "../modules/finance/services/FinanceSnapshotService";
import { approveUndoRequest as approve, requestChange, STALE_REQUEST } from "../modules/finance/services/FinanceChangeRequestService";

let mongo: MongoMemoryServer;
const office = { userId: String(new Types.ObjectId()), role: "OFFICE" };
const principal = { userId: String(new Types.ObjectId()), role: "PRINCIPAL" };
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const NEEDS = /প্রধান শিক্ষকের অনুমতি লাগে/;

builder.mutationField("_studentFeePlanNoop", (t) => t.boolean({ resolve: () => true }));
const schema = builder.toSchema();
const gql = (source: string, who: { userId: string; role: string }, variableValues?: Record<string, unknown>): Promise<ExecutionResult> =>
  graphql({ schema, source, variableValues, contextValue: { auth: who } }) as Promise<ExecutionResult>;

let rider = "";
let walker = "";
const student = async (schoolId: string, name: string) => {
  const _id = new Types.ObjectId();
  await Student.collection.insertOne({ _id, schoolId, name, active: true });
  return String(_id);
};

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([FinancePosting, StudentFeePlan, FinanceChangeRequest, FeeSupportAllocation].map((m) => m.init()));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  rider = await student("SYN-1", "Syn Rider");
  walker = await student("SYN-2", "Syn Walker");
});

const head = (h: string, amount: number, active = true) => ({ head: h, active, amount });
const HEADS = [head("TRANSPORT", 800), head("TUITION", 3501), head("REVISION", 3500), head("EXAM_FEE", 0, false)];
const plan = (studentId: string, heads = HEADS, effectiveDate = "2026-12-01") => setStudentFeePlan({ studentId, heads, effectiveDate }, principal);
const support = async (coverage: Array<{ head: string; type: string; amount?: number }>, studentId = rider, effective = "2027-01-01", status = "ACTIVE") => {
  const provider = await createFeeProvider({ name: "Syn Fund", nameBn: "উদাহরণ তহবিল" });
  await setFeeSupportAllocation({ studentId, providerId: String(provider._id), coverage, effectiveDate: d(effective), status }, principal);
  return String(provider._id);
};
const fee = (lines: Array<{ head: string; amount: number }>, payer: string | null, date = "2027-01-05", studentId = rider) =>
  recordPosting({ date: d(date), kind: "FEE_COLLECTION", mode: "CASH", studentId, feeLines: lines, payer }, office);

/** An entry as an older app or an Eximus import left it: no payer, so the statement splits it. */
const stored = (amount: number, date: string) =>
  FinancePosting.create({ date: d(date), kind: "FEE_COLLECTION", mode: "CASH", amount, studentId: rider, feeLines: [{ head: "TUITION", amount }], enteredByUserId: office.userId });

const SET = "mutation($studentId: String!, $heads: [FinanceFeePlanHeadInput!]!, $effectiveDate: String) { setStudentFeePlan(studentId: $studentId, heads: $heads, effectiveDate: $effectiveDate) { id effectiveDate heads { head active amount } } }";
const PAGE = "query($studentId: String!, $page: Int, $pageSize: Int) { studentFeePlanPage(studentId: $studentId, page: $page, pageSize: $pageSize) { total page pageSize rows { effectiveDate approvedAt heads { head active amount } } } }";
const HEADS_Q = "query($studentId: String!, $date: String) { studentFeeHeads(studentId: $studentId, date: $date) { planSet fundName heads { head labelBn labelEn amount fundPart guardianPart } coverage { head type amount } } }";

describe("setting a plan", () => {
  it("the Office is refused, directly and over GraphQL, the first plan included", async () => {
    await expect(setStudentFeePlan({ studentId: rider, heads: HEADS }, office)).rejects.toThrow(NEEDS);
    expect((await gql(SET, office, { studentId: rider, heads: HEADS })).errors?.[0].message).toMatch(NEEDS);
    expect((await gql(SET, { ...office, role: "TEACHER" }, { studentId: rider, heads: HEADS })).errors).toBeDefined();
    expect(await StudentFeePlan.countDocuments()).toBe(0);
  });

  it("asked by the Office, it counts only after the Principal approves; the card lists every head", async () => {
    const req = await requestChange({ targetKind: "FEE_PLAN_CHANGE", payload: { studentId: rider, heads: HEADS, effectiveDate: "2027-01-01" }, reason: "new year" }, office);
    expect((await studentFeeHeads(rider, d("2027-01-05"))).planSet).toBe(false);
    expect(req.details).toEqual(["শিক্ষার্থী: Syn Rider · SYN-1", "কার্যকর তারিখ: 2027-01-01", "টিউশন: নেই → ৳3,501", "রিভিশন: নেই → ৳3,500", "পরিবহন: নেই → ৳800", "পরীক্ষা ফি: নেই → ৳0 (বন্ধ)"]);
    await approve(String(req._id), null, principal);
    const row = (await StudentFeePlan.findOne({ studentId: rider }))!;
    expect([String(row.enteredByUserId), String(row.approvedByUserId), row.status]).toEqual([office.userId, principal.userId, "APPROVED"]);
    const next = await requestChange({ targetKind: "FEE_PLAN_CHANGE", payload: { studentId: rider, heads: [head("TUITION", 3600)], effectiveDate: "2027-02-01" }, reason: "raise" }, office);
    expect(next.details).toContain("টিউশন: ৳3,501 → ৳3,600");
    expect(next.details).toContain("পরিবহন: ৳800 → নেই");
  });

  it("the Principal sets it directly and the latest version counts", async () => {
    // A fixed start day: with no date the plan starts today, which is after 1 January 2027 from 2 January on.
    const first = await gql(SET, principal, { studentId: rider, heads: HEADS, effectiveDate: "2026-12-01" });
    expect(first.errors).toBeUndefined();
    await plan(rider, [head("TUITION", 4000)], "2027-01-01");
    expect((await studentFeeHeads(rider, d("2027-01-05"))).heads.map((h) => [h.head, h.amount])).toEqual([["TUITION", 4000]]);
    expect(await StudentFeePlan.countDocuments()).toBe(2);
  });

  it.each([
    ["a fraction of a taka", [head("TUITION", 100.5)]],
    ["a negative amount", [head("TUITION", -1, false)]],
    ["an active head of zero", [head("TUITION", 0)]],
    ["an unknown head", [head("NOPE", 10)]],
    ["a head twice", [head("TUITION", 10), head("TUITION", 20)]],
    ["no head at all", []],
  ])("refuses %s", async (_n, heads) => {
    await expect(plan(rider, heads)).rejects.toThrow();
    expect(await StudentFeePlan.countDocuments()).toBe(0);
  });
});

describe("the plan's effective date", () => {
  const OLD = [head("TUITION", 3000)];
  const NEW = [head("TUITION", 3500)];
  const amounts = async (day: string) => (await studentFeeHeads(rider, d(day))).heads.map((h) => h.amount);

  it("amounts loaded ahead do not touch earlier entries; a later correction of the old year does not override them", async () => {
    await plan(rider, OLD);
    await plan(rider, NEW, "2027-01-01");
    await plan(rider, [head("TUITION", 3100)], "2026-12-15");
    expect([await amounts("2026-12-10"), await amounts("2026-12-31"), await amounts("2027-01-01")]).toEqual([[3000], [3100], [3500]]);
    expect((await fee([{ head: "TUITION", amount: 3000 }], null, "2026-12-20")).toObject().feeLines![0].setAmount).toBe(3100);
    expect((await studentFeeHeads(rider, d("2026-11-30"))).planSet).toBe(false);
  });

  it("defaults to today in Dhaka, takes a day over GraphQL and refuses a bad one", async () => {
    expect((await gql(SET, principal, { studentId: rider, heads: OLD })).data).toMatchObject({ setStudentFeePlan: { effectiveDate: dhakaDayKey(new Date()) } });
    expect((await gql(SET, principal, { studentId: rider, heads: NEW, effectiveDate: "2027-01-01" })).data).toMatchObject({ setStudentFeePlan: { effectiveDate: "2027-01-01" } });
    for (const bad of ["2027-13-01", "2027-02-30", "1 Jan"]) await expect(plan(rider, NEW, bad)).rejects.toThrow(/তারিখ/);
  });

  it("is carried by the request: card, stale check, approval", async () => {
    await plan(rider, OLD);
    const ask = () => requestChange({ targetKind: "FEE_PLAN_CHANGE", payload: { studentId: rider, heads: NEW, effectiveDate: "2027-01-01" }, reason: "2027" }, office);
    const first = await ask();
    expect(first.details).toEqual(["শিক্ষার্থী: Syn Rider · SYN-1", "কার্যকর তারিখ: 2027-01-01", "টিউশন: ৳3,000 → ৳3,500"]);
    await plan(rider, OLD, "2027-03-01");
    await expect(approve(String(first._id), null, principal)).rejects.toThrow(STALE_REQUEST);
    const again = await ask();
    expect(again.details).toContain("2027-03-01 থেকে অন্য একটি হিসাব আগে থেকেই ঠিক করা আছে");
    await approve(String(again._id), null, principal);
    expect([await amounts("2026-12-31"), await amounts("2027-01-05"), await amounts("2027-03-05")]).toEqual([[3000], [3500], [3000]]);
  });

  it("studentFeePlanPage lists every version newest first, inactive heads and effective date included", async () => {
    await plan(rider, OLD);
    await plan(rider, [head("TUITION", 3500), head("TRANSPORT", 800, false)], "2027-01-01");
    await plan(walker, OLD);
    const res = await gql(PAGE, office, { studentId: rider, pageSize: 1 });
    expect(res.errors).toBeUndefined();
    const got = (res.data as { studentFeePlanPage: any }).studentFeePlanPage;
    expect([got.total, got.page, got.pageSize]).toEqual([2, 1, 1]);
    expect(got.rows[0]).toMatchObject({ effectiveDate: "2027-01-01", heads: [head("TUITION", 3500), head("TRANSPORT", 800, false)] });
    const second = await gql(PAGE, office, { studentId: rider, page: 2, pageSize: 1 });
    expect((second.data as { studentFeePlanPage: any }).studentFeePlanPage.rows[0].effectiveDate).toBe("2026-12-01");
    expect((await gql(PAGE, { ...office, role: "TEACHER" }, { studentId: rider })).errors).toBeDefined();
  });
});

describe("studentFeeHeads", () => {
  it("gives only active heads: a rider has transport, a walker does not; no plan is just not set", async () => {
    await plan(rider);
    await plan(walker, [head("TUITION", 3000), head("TRANSPORT", 800, false)]);
    const of = async (id: string) => (await studentFeeHeads(id, d("2027-01-05"))).heads.map((h) => h.head);
    expect(await of(rider)).toEqual(["TUITION", "REVISION", "TRANSPORT"]);
    expect(await of(walker)).toEqual(["TUITION"]);
    const none = await student("SYN-3", "Syn New");
    expect(await studentFeeHeads(none, d("2027-01-05"))).toEqual({ planSet: false, fundName: null, heads: [], coverage: [], offHeads: [], planStartsOn: null });
  });

  it("splits HALF (odd taka to the guardian), FULL and an AMOUNT above the line", async () => {
    await plan(rider);
    await support([{ head: "TUITION", type: "HALF" }, { head: "REVISION", type: "FULL" }, { head: "TRANSPORT", type: "AMOUNT", amount: 1000 }, { head: "EXAM_FEE", type: "HALF" }]);
    const res = await gql(HEADS_Q, office, { studentId: rider, date: "2027-01-05" });
    expect(res.errors).toBeUndefined();
    const got = (res.data as { studentFeeHeads: any }).studentFeeHeads;
    expect(got.fundName).toBe("উদাহরণ তহবিল");
    expect(got.heads.map((h: any) => [h.head, h.amount, h.fundPart, h.guardianPart])).toEqual([["TUITION", 3501, 1750, 1751], ["REVISION", 3500, 3500, 0], ["TRANSPORT", 800, 800, 0]]);
    expect(got.heads[0]).toMatchObject({ labelBn: "টিউশন", labelEn: "Tuition" });
    // Covered heads that are off or not in the plan are listed for a line added by hand.
    expect(got.coverage.map((c: any) => c.head)).toContain("EXAM_FEE");
    // Before the support starts there is none.
    expect((await studentFeeHeads(rider, d("2026-12-31"))).fundName).toBeNull();
  });

  it("is for those who record fees only", async () => {
    for (const role of ["TEACHER", "GUARDIAN"]) {
      expect((await gql(HEADS_Q, { ...office, role }, { studentId: rider })).errors).toBeDefined();
    }
  });
});

describe("receipts", () => {
  it("the server writes what this payer should pay per line and, for FUND, the provider; a client cannot send them", async () => {
    await plan(rider);
    const providerId = await support([{ head: "TUITION", type: "HALF" }, { head: "REVISION", type: "FULL" }], rider, "2026-12-01");
    const row = await fee([{ head: "TUITION", amount: 1750, setAmount: 1 } as never, { head: "REVISION", amount: 3500 }], "FUND", "2026-12-20");
    expect(row.toObject().feeLines).toEqual([{ head: "TUITION", amount: 1750, setAmount: 1750 }, { head: "REVISION", amount: 3500, setAmount: 3500 }]);
    expect([row.payer, String(row.providerId)]).toEqual(["FUND", providerId]);
    const guardian = await fee([{ head: "TUITION", amount: 1751 }, { head: "REVISION", amount: 5 }, { head: "OTHER", amount: 50 }], "GUARDIAN", "2026-12-20");
    expect([guardian.payer, guardian.providerId]).toEqual(["GUARDIAN", undefined]);
    expect(guardian.toObject().feeLines!.map((l: { setAmount?: number }) => l.setAmount)).toEqual([1751, 0, undefined]);
    const M = 'mutation($s: String!) { recordFinancePosting(date: "2026-12-20", kind: "FEE_COLLECTION", mode: "CASH", studentId: $s, payer: "FUND", feeLines: [{ head: "TUITION", amount: 1750 }]) { payer providerId feeLines { setAmount } } }';
    expect((await gql(M, office, { s: rider })).data).toEqual({ recordFinancePosting: { payer: "FUND", providerId, feeLines: [{ setAmount: 1750 }] } });
    expect((await gql(M.replace("amount: 1750 }", "amount: 1750, setAmount: 1 }"), office, { s: rider })).errors).toBeDefined();
    const undone = await reversePosting(String(row._id), principal);
    expect([undone.payer, String(undone.providerId), undone.toObject().feeLines![0].setAmount]).toEqual(["FUND", providerId, 1750]);
  });

  it("refuses an entry without a payer while support is in force, and only then", async () => {
    await support([{ head: "TUITION", type: "HALF" }], rider, "2026-12-01");
    await expect(fee([{ head: "TUITION", amount: 10 }], null, "2026-12-20")).rejects.toThrow(/অ্যাপটি আপডেট/);
    const M = 'mutation($s: String!) { recordFinancePosting(date: "2026-12-20", kind: "FEE_COLLECTION", mode: "CASH", studentId: $s, feeLines: [{ head: "OTHER", amount: 10 }]) { id } }';
    expect((await gql(M, office, { s: rider })).errors?.[0].message).toMatch(/অ্যাপটি আপডেট/);
    expect(await FinancePosting.countDocuments()).toBe(0);
    // Before the support starts, and for a student without it, an old app works as before.
    await fee([{ head: "TUITION", amount: 10 }], null, "2026-11-30");
    await fee([{ head: "TUITION", amount: 10 }], null, "2026-12-20", walker);
    expect(await FinancePosting.countDocuments()).toBe(2);
  });

  it("refuses a FUND receipt with a line the fund does not cover, naming the head", async () => {
    await support([{ head: "TUITION", type: "HALF" }]);
    await expect(fee([{ head: "TUITION", amount: 1750 }, { head: "OTHER", amount: 50 }], "FUND")).rejects.toThrow(/“অন্যান্য”.*Other/);
    expect(await FinancePosting.countDocuments()).toBe(0);
  });

  it("without payer or plan it is the receipt it always was", async () => {
    const row = await fee([{ head: "TUITION", amount: 3000 }], null, "2027-01-05", walker);
    const raw = (await FinancePosting.collection.findOne({ _id: row._id }))!;
    expect(raw.feeLines).toEqual([{ head: "TUITION", amount: 3000 }]);
    expect("payer" in raw || "providerId" in raw).toBe(false);
  });

  it("refuses FUND without support on that date, an unknown payer, and a payer on another kind", async () => {
    await expect(fee([{ head: "TUITION", amount: 10 }], "FUND")).rejects.toThrow(/কোনো ফি সহায়তা নেই/);
    await support([{ head: "TUITION", type: "FULL" }]);
    await expect(fee([{ head: "TUITION", amount: 10 }], "FUND", "2026-12-20")).rejects.toThrow(/কোনো ফি সহায়তা নেই/);
    await expect(fee([{ head: "TUITION", amount: 10 }], "SPONSOR")).rejects.toThrow(/অজানা পরিশোধকারী/);
    await expect(recordPosting({ date: d("2027-01-05"), kind: "EXPENSE", mode: "CASH", expenseHead: "RENT", amount: 5, payer: "FUND" }, office)).rejects.toThrow(/ফি আদায়ে/);
    expect(await FinancePosting.countDocuments()).toBe(0);
  });

  it("the provider statement counts a receipt by its payer and splits only one without", async () => {
    const providerId = await support([{ head: "TUITION", type: "HALF" }]);
    await fee([{ head: "TUITION", amount: 1750 }], "FUND");
    await fee([{ head: "TUITION", amount: 1751 }], "GUARDIAN");
    // The FUND entry is money that has arrived: raised and received.
    expect(await providerStatement(providerId)).toMatchObject({ raised: 1750, received: 1750, outstanding: 0 });
    await stored(201, "2027-01-05");
    expect(await providerStatement(providerId)).toMatchObject({ raised: 1850, received: 1750, outstanding: 100 });
    // A separate receipt is for money not entered as a FUND entry.
    await recordProviderReceipt({ providerId, amount: 60, date: d("2026-12-20"), mode: "BANK" }, office);
    expect(await providerStatement(providerId)).toMatchObject({ raised: 1850, received: 1810, outstanding: 40 });
    const yearId = new Types.ObjectId();
    await AcademicYear.collection.insertOne({ _id: yearId, label: "2027", startDate: d("2027-01-01"), endDate: d("2027-12-31") });
    expect(await yearOverview(String(yearId), d("2027-12-31"))).toMatchObject({ zakatApplied: 1850, providerReceivableOutstanding: 40 });
  });

  it("two providers one after the other keep their own entries", async () => {
    const first = await support([{ head: "TUITION", type: "FULL" }]);
    const second = await support([{ head: "TUITION", type: "HALF" }], rider, "2027-03-01");
    await fee([{ head: "TUITION", amount: 1000 }], "FUND", "2027-02-05");
    await fee([{ head: "TUITION", amount: 500 }], "FUND", "2027-03-05");
    await stored(800, "2027-03-06");
    expect(await providerStatement(first)).toMatchObject({ raised: 1000, received: 1000, outstanding: 0 });
    expect(await providerStatement(second)).toMatchObject({ raised: 900, received: 500, outstanding: 400 });
  });

  it("an ENDED row ends the support", async () => {
    const providerId = await support([{ head: "TUITION", type: "FULL" }]);
    await setFeeSupportAllocation({ studentId: rider, providerId, coverage: [{ head: "TUITION", type: "FULL" }], effectiveDate: d("2027-03-01"), status: "ENDED" }, principal);
    await plan(rider);
    expect((await studentFeeHeads(rider, d("2027-02-28"))).fundName).not.toBeNull();
    expect((await studentFeeHeads(rider, d("2027-03-01"))).heads[0]).toMatchObject({ fundPart: 0, guardianPart: 3501 });
    await expect(fee([{ head: "TUITION", amount: 10 }], "FUND", "2027-03-02")).rejects.toThrow(/কোনো ফি সহায়তা নেই/);
    await fee([{ head: "TUITION", amount: 1000 }], null, "2027-03-02");
    expect((await providerStatement(providerId)).raised).toBe(0);
  });
});

describe("what Daily Entry is told beside the heads", () => {
  it("lists only the heads the plan has off, and nothing without a plan", async () => {
    await plan(rider, [head("TUITION", 1000), head("TRANSPORT", 800, false)], "2027-02-01");
    expect((await studentFeeHeads(rider, d("2027-02-01"))).offHeads).toEqual(["TRANSPORT"]);
    expect((await studentFeeHeads(walker, d("2027-02-01")))).toMatchObject({ planSet: false, offHeads: [], planStartsOn: null });
  });

  it("says from when the fees start for a date before the plan", async () => {
    await plan(rider, HEADS, "2027-02-01");
    expect(await studentFeeHeads(rider, d("2027-01-31"))).toMatchObject({ planSet: false, planStartsOn: "2027-02-01" });
    expect((await studentFeeHeads(rider, d("2027-02-01"))).planStartsOn).toBeNull();
  });

  it("gives the month's saved money head by head, without undone entries, to fee recorders only", async () => {
    await fee([{ head: "TUITION", amount: 500 }], null, "2027-01-05");
    const undone = await fee([{ head: "REVISION", amount: 70 }], null, "2027-01-06");
    await reversePosting(String(undone._id), principal);
    await fee([{ head: "TUITION", amount: 9 }], null, "2026-12-31");
    const query = "query($s: String!) { studentFeePaidInMonth(studentId: $s, date: \"2027-01-20\") { head amount date payer } }";
    const res = await gql(query, office, { s: rider });
    expect(res.errors).toBeUndefined();
    expect(JSON.parse(JSON.stringify(res.data))).toEqual({ studentFeePaidInMonth: [{ head: "TUITION", amount: 500, date: "2027-01-05", payer: null }] });
    expect((await gql(query, { userId: office.userId, role: "TEACHER" }, { s: rider })).errors).toBeDefined();
  });

  it("says whether a plan change is waiting for the Principal", async () => {
    const query = "query($s: String!) { studentFeePlanPending(studentId: $s) }";
    expect((await gql(query, office, { s: rider })).data?.studentFeePlanPending).toBe(false);
    await requestChange({ targetKind: "FEE_PLAN_CHANGE", payload: { studentId: rider, heads: HEADS, effectiveDate: "2027-01-01" }, reason: "new fee" }, office);
    expect((await gql(query, office, { s: rider })).data?.studentFeePlanPending).toBe(true);
    expect((await gql(query, office, { s: walker })).data?.studentFeePlanPending).toBe(false);
  });

  it("the day list and the undo card name the payer, the fund and the set amount", async () => {
    await plan(rider);
    await support([{ head: "TUITION", type: "HALF" }]);
    const saved = await fee([{ head: "TUITION", amount: 1000 }], "FUND");
    const day = await gql("query { financeDayPostingsPage(date: \"2027-01-05\") { rows { providerName posting { payer feeLines { amount setAmount } } } } }", office);
    expect(JSON.parse(JSON.stringify(day.data))).toEqual({
      financeDayPostingsPage: { rows: [{ providerName: "উদাহরণ তহবিল", posting: { payer: "FUND", feeLines: [{ amount: 1000, setAmount: 1750 }] } }] },
    });
    await requestChange({ targetKind: "POSTING", payload: { targetId: String(saved._id) }, reason: "typo" }, office);
    const card = await gql("query { financeChangeRequestsPage { rows { payer providerName feeLines { head amount setAmount } } } }", principal);
    expect(JSON.parse(JSON.stringify(card.data))).toEqual({
      financeChangeRequestsPage: { rows: [{ payer: "FUND", providerName: "উদাহরণ তহবিল", feeLines: [{ head: "TUITION", amount: 1000, setAmount: 1750 }] }] },
    });
  });
});
