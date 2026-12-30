/**
 * "Fees not started" (owner 29 Dec 2026). Real in-memory MongoDB; invented names and IDs only.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

const mockEmit = jest.fn().mockResolvedValue({ created: true });
jest.mock("../modules/notifications/services/NotificationService", () => ({ emit: (input: unknown) => mockEmit(input) }));

import { builder } from "../schema";
import "../modules/finance/resolvers/financeChange";
import "../modules/finance/resolvers/financePosting";
import "../modules/finance/resolvers/studentFeePlan";
import { Student } from "../modules/foundation/models/Student";
import { Audit } from "../modules/platform/models/Audit";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { StudentFeePlan } from "../modules/finance/models/StudentFeePlan";
import { FinanceChangeRequest } from "../modules/finance/models/FinanceChangeRequest";
import { QardIouEntry } from "../modules/finance/models/QardIouEntry";
import { FinanceImportBatch } from "../modules/finance/models/FinanceImportBatch";
import { financeStudentOptions } from "../modules/finance/services/FinanceStudentService";
import {
  FEES_NOT_STARTED_DONE_DIRECTLY,
  FEES_NOT_STARTED_HAS_MONEY,
  FEES_NOT_STARTED_HAS_PLAN,
  feesNotStartedPage,
  feesNotStartedPlan,
  setFeesNotStarted,
} from "../modules/finance/services/FeesNotStartedService";
import { setStudentFeePlan, studentFeeHeads } from "../modules/finance/services/StudentFeePlanService";
import { dailySnapshot, recordPosting, reversePosting, studentFeeHistory } from "../modules/finance/services/FinanceSnapshotService";
import { approveUndoRequest as approve, requestChange } from "../modules/finance/services/FinanceChangeRequestService";
import { chaseFeeDue, createFeeProvider, setFeeSupportAllocation } from "../modules/finance/services/FeeSupportService";
import { dhakaDayKey } from "../lib/dhakaDay";
import { childFeeDue } from "../modules/guardian/services/GuardianPortalService";
import { apply, dryRun } from "../modules/finance/services/EximusImportService";
import { ledgerBalanceAsOf } from "../modules/finance/services/FinanceLedgerService";
import { SYN_CSV } from "./eximusFixture";

let mongo: MongoMemoryServer;
const office = { userId: String(new Types.ObjectId()), role: "OFFICE" };
const principal = { userId: String(new Types.ObjectId()), role: "PRINCIPAL" };
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const BLOCKED = /ফি এখনো শুরু হয়নি/;

builder.mutationField("_feesNotStartedNoop", (t) => t.boolean({ resolve: () => true }));
const schema = builder.toSchema();
const gql = (source: string, who: { userId: string; role: string }, variableValues?: Record<string, unknown>): Promise<ExecutionResult> =>
  graphql({ schema, source, variableValues, contextValue: { auth: who } }) as Promise<ExecutionResult>;

let little = "";
let sibling = "";
const student = async (schoolId: string, name: string, extra: Record<string, unknown> = {}) => {
  const _id = new Types.ObjectId();
  await Student.collection.insertOne({ _id, schoolId, name, active: true, ...extra });
  return String(_id);
};

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([FinancePosting, StudentFeePlan, FinanceChangeRequest, QardIouEntry, FinanceImportBatch].map((m) => m.init()));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  little = await student("SYN-1", "Syn Little");
  sibling = await student("SYN-2", "Syn Sibling");
});

const on = (id = little) => setFeesNotStarted(id, true, principal);
const off = (id = little) => setFeesNotStarted(id, false, principal);
const ask = (value: boolean) =>
  requestChange({ targetKind: "FEES_NOT_STARTED_CHANGE", payload: { studentId: little, on: value }, reason: "new child" }, office);
const fee = (studentId: string) =>
  recordPosting({ date: d("2027-01-05"), kind: "FEE_COLLECTION", mode: "CASH", studentId, feeLines: [{ head: "TUITION", amount: 500 }] }, office);
const plan = (studentId: string, active = true, effectiveDate = "2026-01-01") =>
  setStudentFeePlan({ studentId, heads: [{ head: "TUITION", active, amount: 500 }], effectiveDate }, principal);
const picker = async () => (await financeStudentOptions()).map((s) => s.schoolId).sort();
const flag = async (id = little) => (await Student.findById(id).lean())!;

describe("the switch", () => {
  it("is off by default; only the Principal turns it, with since/by and an audit row", async () => {
    expect((await flag()).feesNotStarted).toBeUndefined();
    await expect(setFeesNotStarted(little, true, office)).rejects.toThrow(/প্রধান শিক্ষকের অনুমতি/);
    await on();
    const s = await flag();
    expect(s.feesNotStarted).toBe(true);
    expect(s.feesNotStartedSince).toBeInstanceOf(Date);
    expect(String(s.feesNotStartedBy)).toBe(principal.userId);
    await off();
    expect((await flag()).feesNotStartedSince).toBeUndefined();
    const audit = await Audit.find({ eventKind: "STUDENT_FEES_NOT_STARTED_SET" }).lean();
    expect(audit.map((a) => (a.meta as { on: boolean }).on).sort()).toEqual([false, true]);
    await expect(off()).rejects.toThrow(BLOCKED);
  });

  it("the mutation refuses anyone but the Principal", async () => {
    const SET = "mutation($studentId: String!) { setStudentFeesNotStarted(studentId: $studentId, on: true) }";
    const teacher = { userId: String(new Types.ObjectId()), role: "TEACHER" };
    expect((await gql(SET, teacher, { studentId: little })).errors).toBeDefined();
    expect((await gql(SET, office, { studentId: little })).errors).toBeDefined();
    expect((await gql(SET, principal, { studentId: little })).errors).toBeUndefined();
  });

  it("others ask through the change request; approval applies it", async () => {
    const req = await requestChange({ targetKind: "FEES_NOT_STARTED_CHANGE", payload: { studentId: little, on: true }, reason: "new child" }, office);
    expect((await flag()).feesNotStarted).toBeUndefined();
    await approve(String(req._id), null, principal);
    expect((await flag()).feesNotStarted).toBe(true);
    const back = await requestChange({ targetKind: "FEES_NOT_STARTED_CHANGE", payload: { studentId: little, on: false }, reason: "staying" }, office);
    const page = await gql("{ financeFeesNotStartedPage { total rows { schoolId pending } } }", office);
    expect(JSON.parse(JSON.stringify(page.data))).toEqual({ financeFeesNotStartedPage: { total: 1, rows: [{ schoolId: "SYN-1", pending: "OFF" }] } });
    await approve(String(back._id), null, principal);
    expect((await flag()).feesNotStarted).toBe(false);
  });

  it("a direct change leaves another child's waiting request alone", async () => {
    const theirs = await requestChange({ targetKind: "FEES_NOT_STARTED_CHANGE", payload: { studentId: sibling, on: true }, reason: "new child" }, office);
    await on(little);
    expect((await FinanceChangeRequest.findById(theirs._id).lean())!.status).toBe("PENDING");
  });

  it("says whether the waiting request is to switch on or off", async () => {
    const PENDING = "query($studentId: String!) { studentFeesNotStartedPending(studentId: $studentId) }";
    const pending = async () => (await gql(PENDING, office, { studentId: little })).data!.studentFeesNotStartedPending;
    expect(await pending()).toBeNull();
    await ask(true);
    expect(await pending()).toBe("ON");
    await FinanceChangeRequest.deleteMany({});
    await on();
    await ask(false);
    expect(await pending()).toBe("OFF");
  });

  it.each([true, false])("the Principal's direct change closes a waiting request for the same value (on: %s), with audit", async (value) => {
    if (!value) await on();
    const req = await ask(value);
    await (value ? on() : off());
    expect(await FinanceChangeRequest.findById(req._id).lean()).toMatchObject({ status: "REFUSED", decisionNote: FEES_NOT_STARTED_DONE_DIRECTLY });
    const audit = await Audit.find({ eventKind: "FINANCE_CHANGE_REFUSED", targetId: req._id }).lean();
    expect(audit.map((a) => (a.meta as { stale: boolean }).stale)).toEqual([true]);
    await expect(approve(String(req._id), null, principal)).rejects.toThrow(/সিদ্ধান্ত আগেই হয়ে গেছে/);
    // the next request is free to be made
    await expect(ask(!value)).resolves.toBeDefined();
  });
});

describe("refused while money or a plan is saved", () => {
  it("a posting, even a reversed one", async () => {
    const posting = await fee(little);
    await expect(on()).rejects.toThrow(FEES_NOT_STARTED_HAS_MONEY);
    await reversePosting(String(posting._id), principal);
    await expect(on()).rejects.toThrow(FEES_NOT_STARTED_HAS_MONEY);
  });

  it("an imported receipt not yet linked to the student", async () => {
    await FinancePosting.collection.insertOne({ kind: "FEE_COLLECTION", studentId: null, amount: 5, source: { system: "EXIMUS", student: { schoolId: "SYN-1" } } });
    await expect(on()).rejects.toThrow(FEES_NOT_STARTED_HAS_MONEY);
  });

  it("a plan in force, or one that starts later; not a plan with every head off", async () => {
    await plan(little);
    await expect(on()).rejects.toThrow(FEES_NOT_STARTED_HAS_PLAN);
    await plan(little, false);
    await plan(little, true, "2099-01-01");
    await expect(on()).rejects.toThrow(FEES_NOT_STARTED_HAS_PLAN);
    await plan(little, false, "2099-01-01");
    await on();
    expect((await flag()).feesNotStarted).toBe(true);
  });

  it("goes by the plan in force today: any head on blocks, an older or stopped plan does not", async () => {
    const heads = (tuition: boolean, admission: boolean) => [
      { head: "TUITION", active: tuition, amount: 500 },
      { head: "ADMISSION", active: admission, amount: 900 },
    ];
    const set = (studentId: string, tuition: boolean, admission: boolean, effectiveDate: string) =>
      setStudentFeePlan({ studentId, heads: heads(tuition, admission), effectiveDate }, principal);
    // one head still on today, and a later plan that stops everything: still refused today
    await set(little, true, false, "2026-01-01");
    await set(little, false, false, "2099-01-01");
    await expect(on(little)).rejects.toThrow(FEES_NOT_STARTED_HAS_PLAN);
    // an old plan that a later one (already in force) stopped no longer counts
    await set(sibling, true, true, "2025-01-01");
    await set(sibling, false, false, dhakaDayKey(new Date())); // a stop counts from its own day
    await on(sibling);
    expect((await flag(sibling)).feesNotStarted).toBe(true);
  });

  it("also at approval time", async () => {
    const req = await requestChange({ targetKind: "FEES_NOT_STARTED_CHANGE", payload: { studentId: little, on: true }, reason: "new child" }, office);
    await fee(little);
    await expect(approve(String(req._id), null, principal)).rejects.toThrow(FEES_NOT_STARTED_HAS_MONEY);
    expect((await flag()).feesNotStarted).toBeUndefined();
  });
});

describe("while it is on", () => {
  it("is left off the finance picker, and back when switched off", async () => {
    await on();
    expect(await picker()).toEqual(["SYN-2"]);
    const listed = async (args: string) =>
      JSON.parse(JSON.stringify((await gql(`{ financeStudents${args} { schoolId } }`, office)).data)).financeStudents.map(
        (s: { schoolId: string }) => s.schoolId,
      );
    expect(await listed("")).toEqual(["SYN-2"]);
    // the read-only fee history picker still offers the child
    expect((await listed("(includeFeesNotStarted: true)")).sort()).toEqual(["SYN-1", "SYN-2"]);
    await off();
    expect(await picker()).toEqual(["SYN-1", "SYN-2"]);
    await plan(little, true, "2027-01-01");
    await expect(fee(little)).resolves.toBeDefined();
  });

  it("refuses fee entry, fee heads, a plan, support and reminders; the sibling is as usual", async () => {
    await on();
    await expect(fee(little)).rejects.toThrow(BLOCKED);
    await expect(studentFeeHeads(little, d("2027-01-05"))).rejects.toThrow(BLOCKED);
    await expect(plan(little)).rejects.toThrow(BLOCKED);
    const provider = await createFeeProvider({ name: "Syn Fund" });
    const support = (status: string) =>
      setFeeSupportAllocation(
        { studentId: little, providerId: String(provider._id), coverage: [{ head: "TUITION", type: "FULL" }], effectiveDate: d("2027-01-01"), status },
        principal,
      );
    await expect(support("ACTIVE")).rejects.toThrow(BLOCKED);
    await expect(support("ENDED")).resolves.toBeDefined();
    process.env.FINANCE_GUARDIAN_REMINDER_ENABLED = "1";
    try {
      await expect(chaseFeeDue(little, office)).rejects.toThrow(BLOCKED);
    } finally {
      delete process.env.FINANCE_GUARDIAN_REMINDER_ENABLED;
    }
    expect(await FinancePosting.countDocuments()).toBe(0);
    await expect(fee(sibling)).resolves.toBeDefined();
    await expect(studentFeeHistory(little)).resolves.toEqual([]);
  });

  it("the guardian gets no due for that child and the usual answer for a sibling", async () => {
    await fee(sibling);
    await on();
    expect(await childFeeDue(little)).toBeNull();
    expect((await childFeeDue(sibling))!.guardianDue).toBe(500);
  });
});

describe("an import onto a flagged child", () => {
  it("stays in every ledger and shows in the fee history", async () => {
    await on();
    const single = SYN_CSV.replace('"Other Branch"', '"Sylhet Branch"');
    const sidecarText = "voucher,id,name\nV-1001,SYN-1,Syn Little\n";
    const { batch } = await dryRun({ csvText: single, fileName: "syn.csv", ledger: "CASH", sidecarText }, principal);
    expect((await apply(String(batch._id), principal)).written).toBe(8);

    const history = await studentFeeHistory(little);
    expect(history.map((p) => `${p.source?.voucherNo}:${p.amount}`).sort()).toEqual(["V-1001:2500", "V-1001:50"]);
    // the same closing balances as an import with nobody flagged (eximusImport.test)
    expect(await ledgerBalanceAsOf("CASH", d("2026-01-31"))).toBe(9550);
    expect(await ledgerBalanceAsOf("BANK", d("2026-01-31"))).toBe(600);
    const day = (await dailySnapshot("2026-01-02")).ledgers.find((l) => l.ledger === "CASH")!;
    expect(day).toMatchObject({ opening: 10000, in: 2500, out: 3000, closing: 9500 });
    expect((await flag()).feesNotStarted).toBe(true);
  });
});

describe("inactive students and the script's dry run", () => {
  it("can be switched on and are listed as inactive", async () => {
    const next = await student("SYN-3", "Syn Next", { active: false });
    await on(next);
    expect((await feesNotStartedPage({})).rows).toMatchObject([{ schoolId: "SYN-3", active: false }]);
    expect(await picker()).toEqual(["SYN-1", "SYN-2"]);
  });

  it("reports each school ID and writes nothing", async () => {
    await fee(sibling);
    await student("SYN-3", "Syn Next", { active: false });
    await student("SYN-4", "Syn Done", { feesNotStarted: true });
    const rows = await feesNotStartedPlan(["SYN-1", "SYN-2", "SYN-3", "SYN-4", "SYN-9", "SYN-1"]);
    expect(rows.map((r) => `${r.schoolId}:${r.outcome}`)).toEqual(["SYN-1:READY", "SYN-2:REFUSED", "SYN-3:READY", "SYN-4:ALREADY", "SYN-9:NOT_FOUND"]);
    expect(await Student.countDocuments({ feesNotStarted: true })).toBe(1);
  });
});
