/**
 * Money changes need the Principal (owner 27 Dec 2026): the six paths besides undo, and the Principal's
 * past-dated list. Real in-memory MongoDB and real services; synthetic data only.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

const mockEmit = jest.fn().mockResolvedValue({ created: true });
jest.mock("../modules/notifications/services/NotificationService", () => ({ emit: (input: unknown) => mockEmit(input) }));

import { builder } from "../schema";
import "../modules/finance/resolvers/eximusImport";
import "../modules/finance/resolvers/financeChange";
import "../modules/finance/resolvers/financeLedger";
import "../modules/finance/resolvers/salaryLink";
import "../modules/finance/resolvers/onlineSettlement";
import "../modules/finance/resolvers/qardIou";
import "../modules/finance/resolvers/budget";
import "../modules/finance/resolvers/feeSupport";
import "../modules/finance/resolvers/studentFeePlan";
import "../modules/finance/resolvers/bankStatement";
import { setLineIgnored, setManualMatch, setLineNotes, autoMatchRange } from "../modules/finance/services/BankStatementService";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { CHANGE_HANDLERS } from "../modules/finance/services/changeHandlers";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { QardIouEntry } from "../modules/finance/models/QardIouEntry";
import { FinanceParty } from "../modules/finance/models/FinanceParty";
import { FinanceChangeRequest, type FinanceChangeTarget } from "../modules/finance/models/FinanceChangeRequest";
import { LedgerOpeningBalance } from "../modules/finance/models/LedgerOpeningBalance";
import { BudgetLine } from "../modules/finance/models/BudgetLine";
import { FeeSupportAllocation } from "../modules/finance/models/FeeSupportAllocation";
import { StudentFeePlan } from "../modules/finance/models/StudentFeePlan";
import { setStudentFeePlan } from "../modules/finance/services/StudentFeePlanService";
import { FinanceImportBatch } from "../modules/finance/models/FinanceImportBatch";
import { SalaryPostingLink } from "../modules/finance/models/SalaryPostingLink";
import { OnlineManualSettlement } from "../modules/finance/models/OnlineManualSettlement";
import { BankStatementLine } from "../modules/finance/models/BankStatementLine";
import { Student } from "../modules/foundation/models/Student";
import { PayrollRun } from "../modules/hr/models/PayrollRun";
import { Payslip } from "../modules/hr/models/Payslip";
import { recordPosting } from "../modules/finance/services/FinanceSnapshotService";
import { recordEntry } from "../modules/finance/services/QardIouService";
import { setOpeningBalance } from "../modules/finance/services/FinanceLedgerService";
import { dryRun, apply } from "../modules/finance/services/EximusImportService";
import { linkSalaryPostings, unlinkSalaryPosting } from "../modules/finance/services/SalaryLinkService";
import {
  settleOnlineManual,
  settleOnlineMonthManual,
  monthSettleBatches,
  unsettleOnline,
  undoOnlineMonthSettle,
  flushOnlineRefreshesForTest,
} from "../modules/finance/services/OnlineSettlementService";
import { setBudgetLine } from "../modules/finance/services/BudgetService";
import { createFeeProvider, setFeeSupportAllocation } from "../modules/finance/services/FeeSupportService";
import {
  requestChange,
  approveUndoRequest as approve,
  refuseUndoRequest as refuse,
  openUndoRequestsPage,
  myChangeRequestsPage,
  withdrawUndoRequest,
  STALE_REQUEST,
} from "../modules/finance/services/FinanceChangeRequestService";
import { pastDatedPage } from "../modules/finance/services/PastDatedService";
import { SYN_CSV } from "./eximusFixture";

let mongo: MongoMemoryServer;
const office = { userId: String(new Types.ObjectId()), role: "OFFICE" };
const principal = { userId: String(new Types.ObjectId()), role: "PRINCIPAL" };
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const NEEDS = /প্রধান শিক্ষকের অনুমতি লাগে/;

builder.mutationField("_financeChangeNoop", (t) => t.boolean({ resolve: () => true }));
const schema = builder.toSchema();
const gql = (source: string, who: { userId: string; role: string }, variableValues?: Record<string, unknown>): Promise<ExecutionResult> =>
  graphql({ schema, source, variableValues, contextValue: { auth: who } }) as Promise<ExecutionResult>;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all(
    [FinancePosting, QardIouEntry, FinanceChangeRequest, LedgerOpeningBalance, BudgetLine, FeeSupportAllocation, FinanceImportBatch, SalaryPostingLink, OnlineManualSettlement, StudentFeePlan]
      .map((m) => m.init()),
  );
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  mockEmit.mockClear();
});
afterEach(() => flushOnlineRefreshesForTest());

interface Path {
  payload: Record<string, unknown>;
  /** The same change, tried directly by the Office. */
  direct: () => Promise<unknown>;
  /** The money data the change touches, as one comparable value. */
  look: () => Promise<unknown>;
  before: unknown;
  after: unknown;
  /** Somebody else (the Principal) changes the target meanwhile. */
  move: () => Promise<unknown>;
}

const receipt = (date: string, amount: number) =>
  FinancePosting.create({
    date: d(date), kind: "FEE_COLLECTION", mode: "ONLINE", amount,
    feeLines: [{ head: "TUITION", amount }], enteredByUserId: office.userId,
    source: { system: "EXIMUS", ledger: "ONLINE", branch: "Sylhet Branch", voucherNo: `V-${date}-${amount}`, lineNo: 1, dateKey: date, student: { schoolId: "SYN-1", name: "Syn One" } },
  });

let bankRows = 0;
const bankRow = (over: Record<string, unknown>) =>
  BankStatementLine.create({
    txnDate: d("2026-12-03"), particulars: "CHEQUE 55", instrumentNo: "", debit: 0, credit: 0, balance: 1, rowNo: ++bankRows,
    importBatch: "b1", importedAt: new Date(), enteredByUserId: office.userId, ...over,
  });
const bankPosting = (amount: number) => recordPosting({ date: d("2026-12-03"), kind: "EXPENSE", mode: "BANK", expenseHead: "SALARY", amount }, office);

const PATHS: Array<[FinanceChangeTarget, () => Promise<Path>]> = [
  ["QARD_ADJUSTMENT", async () => {
    const party = await FinanceParty.create({ name: "Syn Party", kind: "INDIVIDUAL", enteredByUserId: office.userId });
    const base = { partyId: String(party._id), type: "QARD_E_HASANA", mode: "CASH" };
    await recordEntry({ ...base, direction: "NEW_DISBURSEMENT", amount: 1000, date: d("2026-12-01") }, office);
    const payload = { ...base, direction: "ADJUSTMENT", amount: -200, date: "2026-12-03" };
    return {
      payload,
      direct: () => recordEntry({ ...payload, date: d(payload.date) }, office),
      look: () => QardIouEntry.countDocuments({ amount: -200 }),
      before: 0,
      after: 1,
      move: () => recordEntry({ ...base, direction: "REPAYMENT_RECEIVED", amount: 100, date: d("2026-12-02") }, office),
    };
  }],
  ["OPENING_BALANCE", async () => {
    const payload = { ledger: "CASH", amount: 500, effectiveDate: "2026-01-01" };
    return {
      payload,
      direct: () => setOpeningBalance({ ...payload, effectiveDate: d("2026-01-01") }, office),
      look: () => LedgerOpeningBalance.countDocuments({ amount: 500 }),
      before: 0,
      after: 1,
      move: () => setOpeningBalance({ ledger: "CASH", amount: 900, effectiveDate: d("2026-01-01") }, principal),
    };
  }],
  ["EXIMUS_IMPORT", async () => {
    const file = { csvText: SYN_CSV.replace('"Other Branch"', '"Sylhet Branch"'), fileName: "syn.csv", ledger: "CASH" };
    const { batch } = await dryRun(file, office); // the dry run stays open to the Office
    const payload = { batchId: String(batch._id) };
    return {
      payload,
      direct: () => apply(payload.batchId, office),
      look: () => FinancePosting.countDocuments(),
      before: 0,
      after: 8,
      move: async () => apply(String((await dryRun(file, office)).batch._id), principal),
    };
  }],
  ["SALARY_UNLINK", async () => {
    const run = await PayrollRun.create({ monthKey: "2026-11", status: "approved_locked", workingDays: 26, preparedBy: new Types.ObjectId(), preparedAt: new Date() });
    await Payslip.create({ payrollRunId: run._id, staffProfileId: new Types.ObjectId(), monthKey: "2026-11", snapshotName: "Staff 1", category: "teacher", grossSalary: 3000, dayRate: 100, netPay: 3000 });
    const p = await recordPosting({ date: d("2026-12-03"), kind: "EXPENSE", mode: "BANK", expenseHead: "SALARY", amount: 3000 }, office);
    const postingId = String(p._id);
    await linkSalaryPostings(String(run._id), [postingId], null, office);
    return {
      payload: { postingId },
      direct: () => unlinkSalaryPosting(postingId, office),
      look: () => SalaryPostingLink.countDocuments(),
      before: 1,
      after: 0,
      move: () => unlinkSalaryPosting(postingId, principal),
    };
  }],
  ["ONLINE_UNSETTLE", async () => {
    const postingId = String((await receipt("2026-01-10", 700))._id);
    await settleOnlineManual(postingId, "seen in the bank", principal);
    return {
      payload: { postingId },
      direct: () => unsettleOnline(postingId, null, office),
      look: () => OnlineManualSettlement.countDocuments(),
      before: 1,
      after: 0,
      move: () => unsettleOnline(postingId, null, principal),
    };
  }],
  ["ONLINE_MONTH_UNDO", async () => {
    await receipt("2026-01-10", 700);
    await receipt("2026-01-12", 200);
    await BankStatementLine.create({
      txnDate: d("2026-03-05"), particulars: "ACME PAYMENT GATEWAY CREDIT", instrumentNo: "", debit: 0, credit: 99999, balance: 1, rowNo: 1,
      importBatch: "b1", importedAt: new Date(), enteredByUserId: office.userId,
    });
    await settleOnlineMonthManual("2026-01", "statement lost", principal);
    const batchId = (await monthSettleBatches())[0].batchId;
    return {
      payload: { batchId },
      direct: () => undoOnlineMonthSettle(batchId, office),
      look: () => OnlineManualSettlement.countDocuments(),
      before: 2,
      after: 0,
      move: () => undoOnlineMonthSettle(batchId, principal),
    };
  }],
  ["ONLINE_SETTLE", async () => {
    const postingId = String((await receipt("2026-01-10", 700))._id);
    const payload = { postingId, note: "seen in the passbook" };
    return {
      payload,
      direct: () => settleOnlineManual(postingId, payload.note, office),
      look: () => OnlineManualSettlement.countDocuments(),
      before: 0,
      after: 1,
      move: () => settleOnlineManual(postingId, "by the Principal", principal),
    };
  }],
  ["ONLINE_MONTH_SETTLE", async () => {
    await receipt("2026-01-10", 700);
    await receipt("2026-01-12", 200);
    await bankRow({ txnDate: d("2026-03-05"), particulars: "ACME PAYMENT GATEWAY CREDIT", credit: 99999 });
    const payload = { month: "2026-01", note: "statement lost" };
    return {
      payload,
      direct: () => settleOnlineMonthManual(payload.month, payload.note, office),
      look: () => OnlineManualSettlement.countDocuments(),
      before: 0,
      after: 2,
      move: () => settleOnlineMonthManual(payload.month, "by the Principal", principal),
    };
  }],
  ["BANK_LINE_IGNORE", async () => {
    const lineId = String((await bankRow({ debit: 100 }))._id);
    return {
      payload: { lineId },
      direct: () => setLineIgnored(lineId, true, office),
      look: async () => (await BankStatementLine.findById(lineId))!.matchStatus,
      before: "UNMATCHED",
      after: "IGNORED",
      move: () => setLineIgnored(lineId, true, principal),
    };
  }],
  ["BANK_MATCH_CHANGE", async () => {
    const lineId = String((await bankRow({ debit: 100 }))._id);
    const first = String((await bankPosting(100))._id);
    const second = String((await bankPosting(100))._id);
    await setManualMatch(lineId, [first], office); // a first match is free
    return {
      payload: { lineId, postingIds: [second] },
      direct: () => setManualMatch(lineId, [second], office),
      look: async () => (await BankStatementLine.findById(lineId))!.matchedPostingIds.map(String).join(),
      before: first,
      after: second,
      move: () => setManualMatch(lineId, [], principal),
    };
  }],
  ["BUDGET_CHANGE", async () => {
    const payload = { academicYearId: String(new Types.ObjectId()), head: "SALARY", kind: "EXPENSE", annualAmount: 2000 };
    await setBudgetLine({ ...payload, annualAmount: 1000 }, office); // a new line needs no approval
    return {
      payload,
      direct: () => setBudgetLine(payload, office),
      look: async () => (await BudgetLine.findOne({}))!.annualAmount,
      before: 1000,
      after: 2000,
      move: () => setBudgetLine({ ...payload, annualAmount: 1500 }, principal),
    };
  }],
  ["FEE_SUPPORT_CHANGE", async () => {
    const studentId = new Types.ObjectId();
    await Student.collection.insertOne({ _id: studentId, schoolId: "SYN-1", name: "Syn One", active: true });
    const provider = await createFeeProvider({ name: "Syn Fund" });
    const payload = { studentId: String(studentId), providerId: String(provider._id), coverage: [{ head: "TUITION", type: "FULL" }], effectiveDate: "2026-12-01" };
    const set = (who: typeof office) => setFeeSupportAllocation({ ...payload, effectiveDate: d(payload.effectiveDate) }, who);
    await set(principal); // every declaration, the first included, is the Principal's
    return {
      payload,
      direct: () => set(office),
      look: () => FeeSupportAllocation.countDocuments(),
      before: 1,
      after: 2,
      move: () => set(principal),
    };
  }],
  ["FEE_PLAN_CHANGE", async () => {
    const studentId = new Types.ObjectId();
    await Student.collection.insertOne({ _id: studentId, schoolId: "SYN-1", name: "Syn One", active: true });
    const payload = { studentId: String(studentId), heads: [{ head: "TUITION", active: true, amount: 3000 }] };
    return {
      payload,
      direct: () => setStudentFeePlan(payload, office),
      look: () => StudentFeePlan.countDocuments(),
      before: 0,
      after: 1,
      move: () => setStudentFeePlan(payload, principal),
    };
  }],
];

const ask = (kind: FinanceChangeTarget, p: Path) => requestChange({ targetKind: kind, payload: p.payload, reason: "correction" }, office);
const statusOf = async (id: unknown) => (await FinanceChangeRequest.findById(id))!.status;

describe.each(PATHS)("%s", (kind, setup) => {
  it("the Office cannot do it directly; asking changes nothing; refusing changes nothing", async () => {
    const p = await setup();
    await expect(p.direct()).rejects.toThrow(NEEDS);
    const req = await ask(kind, p);
    expect(await p.look()).toEqual(p.before);
    await expect(ask(kind, p)).rejects.toThrow(/আগেই/);
    await expect(approve(String(req._id), null, office)).rejects.toThrow(/প্রধান শিক্ষক/);
    await refuse(String(req._id), "no", principal);
    expect(await p.look()).toEqual(p.before);
    expect(await statusOf(req._id)).toBe("REFUSED");
  });

  it("approval applies it once, also on a double tap; a resumed approval does not apply twice", async () => {
    const p = await setup();
    const req = await ask(kind, p);
    const id = String(req._id);
    const taps = await Promise.allSettled([approve(id, null, principal), approve(id, null, principal)]);
    expect(taps.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await p.look()).toEqual(p.after);
    expect(await statusOf(id)).toBe("APPROVED");
    await expect(approve(id, null, principal)).rejects.toThrow(/আগেই/);
    // Stopped after the change, before it was recorded.
    await FinanceChangeRequest.updateOne({ _id: req._id }, { $set: { resultId: null, applyingAt: null } });
    expect((await openUndoRequestsPage({}, principal)).total).toBe(1);
    expect((await approve(id, null, principal)).resultId).toBeTruthy();
    expect(await p.look()).toEqual(p.after);
    expect((await openUndoRequestsPage({}, principal)).total).toBe(0);
  });

  it("a target that moved since the request closes it and is not applied", async () => {
    const p = await setup();
    const req = await ask(kind, p);
    await p.move();
    const moved = await p.look();
    await expect(approve(String(req._id), null, principal)).rejects.toThrow(STALE_REQUEST);
    expect(await p.look()).toEqual(moved);
    expect(await statusOf(req._id)).toBe("REFUSED");
  });
});

describe("who may ask", () => {
  const m = 'mutation($kind: String!, $payload: String!) { requestFinanceChange(kind: $kind, payload: $payload, reason: "typo") { id summary } }';
  const vars = { kind: "OPENING_BALANCE", payload: JSON.stringify({ ledger: "CASH", amount: 5, effectiveDate: "2026-01-01" }) };

  it("needs what the direct change needed; the Principal does it directly; undo kinds have their own door", async () => {
    expect((await gql(m, { ...office, role: "TEACHER" }, vars)).errors).toBeDefined();
    expect((await gql(m, principal, vars)).errors?.[0].message).toMatch(/সরাসরি/);
    expect((await gql(m, office, { kind: "POSTING", payload: "{}" })).errors).toBeDefined();
    expect((await gql(m, office, { kind: "OPENING_BALANCE", payload: "[1" })).errors).toBeDefined();
  });
});

describe("past-dated entries", () => {
  const row = (date: string, typed: string, extra: Record<string, unknown> = {}) =>
    FinancePosting.collection.insertOne({ date: d(date), createdAt: new Date(typed), kind: "EXPENSE", mode: "CASH", amount: 10, enteredByUserId: new Types.ObjectId(office.userId), source: { system: "APP" }, ...extra });

  it("lists hand-typed late rows by the Dhaka day, newest typed first, by entry month, for the Principal", async () => {
    await row("2026-12-03", "2026-12-03T10:00:00Z"); // same day
    await row("2026-12-03", "2026-12-03T19:00:00Z", { amount: 1 }); // already 4 Dec in Dhaka
    await row("2026-11-30", "2026-12-05T04:00:00Z", { amount: 2 });
    await row("2026-11-01", "2026-12-06T04:00:00Z", { source: { system: "EXIMUS" } });
    await row("2026-11-01", "2026-12-06T04:00:00Z", { reversesPostingId: new Types.ObjectId() });
    await QardIouEntry.collection.insertOne({ date: d("2026-12-01"), createdAt: new Date("2026-12-07T04:00:00Z"), direction: "NEW_DISBURSEMENT", amount: 3, enteredByUserId: new Types.ObjectId(office.userId), source: { system: "APP" } });
    const all = await pastDatedPage({}, principal);
    expect(all.rows.map((r) => [r.table, r.amount, r.daysLate])).toEqual([["QARD", 3, 6], ["POSTING", 2, 5], ["POSTING", 1, 1]]);
    expect(all.total).toBe(3);
    expect((await pastDatedPage({ month: "2026-11" }, principal)).rows.map((r) => r.amount)).toEqual([2]);
    expect((await pastDatedPage({ page: 2, pageSize: 2 }, principal)).rows.map((r) => r.amount)).toEqual([1]);
    await expect(pastDatedPage({ month: "2026-13" }, principal)).rejects.toThrow();
    await expect(pastDatedPage({}, office)).rejects.toThrow(/প্রধান শিক্ষক/);
    expect((await gql("query { financePastDatedPage { total } }", office)).errors).toBeDefined();
  });
});

/** The office holding every extra a person can be given short of being the Principal. */
const loaded = {
  ...office,
  additionalTemplates: ["PRINCIPAL"],
  grantedPermissions: [
    "finance_ledger:settings", "finance_ledger:create", "finance_ledger:reverse", "qard:create",
    "reconciliation:create", "budget:edit", "fee_support:edit", "finance_ledger:fee_plan",
  ],
};

const DIRECT: Partial<Record<FinanceChangeTarget, string>> = {
  QARD_ADJUSTMENT: "mutation($partyId: String!, $type: String!, $direction: String!, $amount: Float!, $date: String!, $mode: String!) { recordQardIouEntry(partyId: $partyId, type: $type, direction: $direction, amount: $amount, date: $date, mode: $mode) { id } }",
  OPENING_BALANCE: "mutation($ledger: String!, $amount: Float!, $effectiveDate: String!) { setLedgerOpeningBalance(ledger: $ledger, amount: $amount, effectiveDate: $effectiveDate) { __typename } }",
  EXIMUS_IMPORT: "mutation($batchId: String!) { financeImportEximusApply(batchId: $batchId) { __typename } }",
  SALARY_UNLINK: "mutation($postingId: String!) { unlinkSalaryPosting(postingId: $postingId) }",
  ONLINE_UNSETTLE: "mutation($postingId: String!) { unsettleOnlineReceipt(postingId: $postingId) }",
  ONLINE_MONTH_UNDO: "mutation($batchId: String!) { undoOnlineMonthSettle(batchId: $batchId) }",
  ONLINE_SETTLE: "mutation($postingId: String!, $note: String!) { settleOnlineReceiptManual(postingId: $postingId, note: $note) }",
  ONLINE_MONTH_SETTLE: "mutation($month: String!, $note: String!) { settleOnlineMonthManual(month: $month, note: $note) }",
  BANK_LINE_IGNORE: "mutation($lineId: String!) { ignoreBankStatementLine(lineId: $lineId, ignored: true) { id } }",
  BANK_MATCH_CHANGE: "mutation($lineId: String!, $postingIds: [String!]!) { setBankStatementMatch(lineId: $lineId, postingIds: $postingIds) { id } }",
  BUDGET_CHANGE: "mutation($academicYearId: String!, $head: String!, $kind: String!, $annualAmount: Float!) { setBudgetLine(academicYearId: $academicYearId, head: $head, kind: $kind, annualAmount: $annualAmount) { id } }",
  FEE_SUPPORT_CHANGE: "mutation($studentId: String!, $providerId: String!, $coverage: [FinanceCoverageItemInput!]!, $effectiveDate: String!) { setFeeSupportAllocation(studentId: $studentId, providerId: $providerId, coverage: $coverage, effectiveDate: $effectiveDate) { id } }",
  FEE_PLAN_CHANGE: "mutation($studentId: String!, $heads: [FinanceFeePlanHeadInput!]!) { setStudentFeePlan(studentId: $studentId, heads: $heads) { id } }",
};

describe("the direct mutations, over GraphQL", () => {
  it.each(PATHS)("%s: the Office with extra grants is refused and nothing changes", async (kind, setup) => {
    const p = await setup();
    const res = await gql(DIRECT[kind]!, loaded, p.payload);
    expect(res.errors?.[0].message).toMatch(NEEDS);
    expect(await p.look()).toEqual(p.before);
  });
});

const path = (kind: FinanceChangeTarget) => PATHS.find(([k]) => k === kind)![1]();

describe("an Eximus import that stops half-way", () => {
  const failAfter = (n: number) => {
    const real = FinancePosting.insertMany.bind(FinancePosting) as (docs: unknown[]) => Promise<unknown>;
    return jest.spyOn(FinancePosting, "insertMany").mockImplementationOnce((async (docs: unknown[]) => {
      await real(docs.slice(0, n));
      throw new Error("disk full");
    }) as never);
  };
  const longAgo = () => new Date(Date.now() - 17 * 60 * 1000);

  it("a partial insert stays with the Principal, and approving again adds only the rest", async () => {
    const p = await path("EXIMUS_IMPORT");
    const id = String((await ask("EXIMUS_IMPORT", p))._id);
    const spy = failAfter(3);
    await expect(approve(id, null, principal)).rejects.toThrow("disk full");
    spy.mockRestore();
    expect(await p.look()).toBe(3);
    expect(await statusOf(id)).toBe("APPROVED");
    expect((await openUndoRequestsPage({}, principal)).total).toBe(1);
    await expect(refuse(id, null, principal)).rejects.toThrow(/আগেই/);
    expect((await approve(id, null, principal)).resultId).toBeTruthy();
    expect(await p.look()).toBe(8);
    expect((await FinanceImportBatch.findById(p.payload.batchId))!.status).toBe("APPLIED");
  });

  it("a restart mid-apply: resumed after the lock, not before", async () => {
    const p = await path("EXIMUS_IMPORT");
    const id = String((await ask("EXIMUS_IMPORT", p))._id);
    const spy = failAfter(3);
    await expect(approve(id, null, principal)).rejects.toThrow("disk full");
    spy.mockRestore();
    // As a restart leaves it: nothing put back, both locks still held.
    const stop = async (at: Date) => {
      await FinanceChangeRequest.updateOne({ _id: id }, { $set: { applyingAt: at } });
      await FinanceImportBatch.updateOne({ _id: p.payload.batchId }, { $set: { status: "APPLYING", applyingAt: at } });
    };
    await stop(new Date());
    await expect(approve(id, null, principal)).rejects.toThrow(/কয়েক মিনিট পরে/);
    const q = "query { financeMyChangeRequestsPage { rows { request { status unfinished stillApplying } } } }";
    const mine = async () => ((await gql(q, office)).data as any).financeMyChangeRequestsPage.rows[0].request;
    expect(await mine()).toEqual({ status: "APPROVED", unfinished: true, stillApplying: true });
    // Longer than other kinds wait: the batch lock is 15 minutes.
    await stop(new Date(Date.now() - 6 * 60 * 1000));
    await expect(approve(id, null, principal)).rejects.toThrow(/কয়েক মিনিট পরে/);
    await stop(longAgo());
    expect((await approve(id, null, principal)).resultId).toBeTruthy();
    expect(await p.look()).toBe(8);
  });

  it("a restart before anything was written gets the full comparison", async () => {
    const p = await path("EXIMUS_IMPORT");
    const id = String((await ask("EXIMUS_IMPORT", p))._id);
    await FinanceChangeRequest.updateOne({ _id: id }, { $set: { status: "APPROVED", applyingAt: longAgo() } });
    await p.move(); // somebody else imported the same rows meanwhile
    const moved = await p.look();
    await expect(approve(id, null, principal)).rejects.toThrow(STALE_REQUEST);
    expect(await p.look()).toBe(moved);
  });

  it("an opening written before the stop counts as half-written", async () => {
    const p = await path("EXIMUS_IMPORT");
    const req = await ask("EXIMUS_IMPORT", p);
    const spy = failAfter(0);
    await expect(approve(String(req._id), null, principal)).rejects.toThrow("disk full");
    spy.mockRestore();
    expect(await LedgerOpeningBalance.countDocuments({ importBatchId: new Types.ObjectId(p.payload.batchId as string) })).toBe(1);
    expect(await statusOf(req._id)).toBe("APPROVED");
    await approve(String(req._id), null, principal);
    expect(await p.look()).toBe(8);
    expect(await LedgerOpeningBalance.countDocuments()).toBe(1);
  });

  it("other kinds can be resumed after five minutes", async () => {
    const p = await path("OPENING_BALANCE");
    const id = String((await ask("OPENING_BALANCE", p))._id);
    const at = (minutes: number) =>
      FinanceChangeRequest.updateOne({ _id: id }, { $set: { status: "APPROVED", applyingAt: new Date(Date.now() - minutes * 60 * 1000) } });
    await at(4);
    await expect(approve(id, null, principal)).rejects.toThrow(/কয়েক মিনিট পরে/);
    await at(6);
    await approve(id, null, principal);
    expect(await p.look()).toEqual(p.after);
  });

  it("a batch cut off long ago can be asked for; a fresh APPLYING one cannot", async () => {
    const p = await path("EXIMUS_IMPORT");
    const lock = (at: Date) => FinanceImportBatch.updateOne({ _id: p.payload.batchId }, { $set: { status: "APPLYING", applyingAt: at } });
    await lock(new Date());
    await expect(ask("EXIMUS_IMPORT", p)).rejects.toThrow(/এখন চলছে/);
    await lock(longAgo());
    await approve(String((await ask("EXIMUS_IMPORT", p))._id), null, principal);
    expect(await p.look()).toBe(8);
  });
});

describe("the chg: client key", () => {
  it("is refused from a client, and a row carrying it does not make an approval do nothing", async () => {
    const p = await path("QARD_ADJUSTMENT");
    const req = await ask("QARD_ADJUSTMENT", p);
    const clientKey = `chg:${String(req._id)}`;
    const entry = { partyId: p.payload.partyId as string, type: "QARD_E_HASANA", mode: "CASH", direction: "NEW_DISBURSEMENT", amount: 1, date: d("2026-12-01") };
    await expect(recordEntry({ ...entry, clientKey }, office)).rejects.toThrow(/বৈধ নয়/);
    // A row already holding the key (saved before this rule): the approval looks for its own request id.
    await QardIouEntry.collection.insertOne({ ...entry, partyId: new Types.ObjectId(entry.partyId), enteredByUserId: new Types.ObjectId(office.userId), clientKey, createdAt: new Date() });
    const state = await CHANGE_HANDLERS.QARD_ADJUSTMENT.state(JSON.parse(req.payload));
    await FinanceChangeRequest.updateOne({ _id: req._id }, { $set: { snapshot: state } });
    await approve(String(req._id), null, principal);
    expect(await p.look()).toBe(1);
  });
});

describe("the approval card shows every field asked for", () => {
  const lines = async (kind: FinanceChangeTarget, payload: Record<string, unknown>) =>
    (await requestChange({ targetKind: kind, payload, reason: "correction" }, office)).details.join("\n");
  const has = (text: string, parts: string[]) => parts.forEach((x) => expect(text).toContain(x));

  it("Qard/IOU, opening balance", async () => {
    const q = await path("QARD_ADJUSTMENT");
    has(await lines("QARD_ADJUSTMENT", { ...q.payload, dueDate: "2027-01-05", note: "waived part" }), [
      "পক্ষ: Syn Party", "ধরন: ", "দিক: ", "বকেয়া: ৳1,000 → ৳800", "পরিমাণ: ৳-200", "তারিখ: 2026-12-03", "মাধ্যম: ", "ফেরতের তারিখ: 2027-01-05", "নোট: waived part",
    ]);
    await setOpeningBalance({ ledger: "CASH", amount: 900, effectiveDate: d("2026-01-01") }, principal);
    has(await lines("OPENING_BALANCE", { ledger: "CASH", amount: 500, effectiveDate: "2026-02-01", note: "recount" }), [
      "লেজার: নগদ", "শুরুর ব্যালেন্স: ৳900 → ৳500", "কার্যকর তারিখ: 2026-02-01", "নোট: recount",
    ]);
  });

  it("Eximus: file, money in and out, date window, opening balance", async () => {
    const x = await path("EXIMUS_IMPORT");
    has(await lines("EXIMUS_IMPORT", x.payload), [
      "ফাইল: syn.csv", "লেজার: নগদ", "শাখা: ", "সারি: নতুন 8টি", "মোট জমা: ৳", "মোট খরচ: ৳", "নতুন সারির তারিখ: 20", "বেছে নেওয়া সময়: পুরো ফাইল", "শুরুর ব্যালেন্স: লেখা হবে",
    ]);
  });

  it("Eximus: counts what came with the file", async () => {
    const csv = [
      '"01-01-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","5,000.00"',
      '"03-01-2026","Transfer In from Cash (Syl)To Alpha Bhai","V-2","Sylhet Branch","2,000.00","","7,000.00"',
    ].join("\n");
    const { batch } = await dryRun(
      { csvText: csv, fileName: "q.csv", ledger: "QARD_CONTROL", aliasText: "alias,canonical\nAlpha Bhai,Alpha", openingSplitText: "party,amount\nBeta,300\nDelta,200", sidecarText: "voucher,schoolId\nV-2,SYN-1\nV-3,SYN-1" },
      office,
    );
    has(await lines("EXIMUS_IMPORT", { batchId: String(batch._id) }), ["সাথের তথ্য: নামের বিকল্প 1টি, শুরুর বকেয়ার ভাগ 2টি, শিক্ষার্থী 1জন"]);
  });

  it("salary unlink and the two online undos", async () => {
    const s = await path("SALARY_UNLINK");
    has(await lines("SALARY_UNLINK", s.payload), ["পেরোল রান: 2026-11 → যুক্ত থাকবে না", "তারিখ: 2026-12-03", "পরিমাণ: ৳3,000", "মাধ্যম: "]);
    const u = await path("ONLINE_UNSETTLE");
    has(await lines("ONLINE_UNSETTLE", { ...u.payload, note: "wrong receipt" }), ["অবস্থা: ", "রশিদের তারিখ: 2026-01-10", "পরিমাণ: ৳700", "নোট: wrong receipt"]);
    await mongoose.connection.collections.onlinemanualsettlements.deleteMany({});
    await mongoose.connection.collections.financepostings.deleteMany({});
    await mongoose.connection.collections.bankstatementlines.deleteMany({});
    const m = await path("ONLINE_MONTH_UNDO");
    has(await lines("ONLINE_MONTH_UNDO", m.payload), ["মাস: 2026-01", "2টি রশিদ", "মোট পরিমাণ: ৳900"]);
  });

  it("budget: kind, amounts, monthly overrides (kept when none are sent, said when wiped), note", async () => {
    const year = await AcademicYear.collection.insertOne({ label: "2027" });
    const base = { academicYearId: String(year.insertedId), head: "SALARY", kind: "EXPENSE" };
    await setBudgetLine({ ...base, annualAmount: 1000, monthlyOverrides: { "2027-01": 90 }, note: "old" }, office);
    const again = async (extra: Record<string, unknown>) => {
      await FinanceChangeRequest.deleteMany({});
      return lines("BUDGET_CHANGE", { ...base, annualAmount: 2000, ...extra });
    };
    has(await again({ note: "new" }), ["শিক্ষাবর্ষ: 2027", "খাত: ", "ধরন: ", "বার্ষিক পরিমাণ: ৳1,000 → ৳2,000", "2027-01 ৳90 (আগেরটাই থাকবে)", "নোট: old → new"]);
    has(await again({ monthlyOverrides: [{ monthKey: "2027-02", amount: 70 }] }), ["2027-01 ৳90 → 2027-02 ৳70", "নোট: old → নেই"]);
    has(await again({ monthlyOverrides: {} }), ["2027-01 ৳90 → সব মুছে যাবে"]);
    await setBudgetLine({ ...base, annualAmount: 1100 }, principal);
    expect(Object.fromEntries((await BudgetLine.findOne({}))!.monthlyOverrides as Map<string, number>)).toEqual({ "2027-01": 90 });
  });

  it("fee support: what the student has now and every field asked for", async () => {
    const f = await path("FEE_SUPPORT_CHANGE");
    const other = await createFeeProvider({ name: "Syn Trust" });
    has(await lines("FEE_SUPPORT_CHANGE", { ...f.payload, providerId: String(other._id), coverage: [{ head: "TUITION", type: "AMOUNT", amount: 300 }], endDate: "2027-06-30", status: "ACTIVE", note: "moved" }), [
      "শিক্ষার্থী: ", "SYN-1", "প্রদানকারী: Syn Fund → Syn Trust", "খাত: ", "৳300", "কার্যকর তারিখ: 2026-12-01 → 2026-12-01", "শেষ তারিখ: নেই → 2027-06-30", "অবস্থা: ", "নোট: নেই → moved",
    ]);
  });
});

describe("fee support card", () => {
  it("shows as present the row in force on the asked day, not one scheduled for later", async () => {
    const f = await path("FEE_SUPPORT_CHANGE");
    const { studentId, providerId } = f.payload as { studentId: string; providerId: string };
    await setFeeSupportAllocation({ studentId, providerId, coverage: [{ head: "TUITION", type: "HALF" }], effectiveDate: d("2027-03-01") }, principal);
    const text = await requestChange({ targetKind: "FEE_SUPPORT_CHANGE", payload: { ...f.payload, note: "typo" }, reason: "correction" }, office);
    expect(text.details).toContain("খাত: টিউশন সম্পূর্ণ → টিউশন সম্পূর্ণ");
    expect(text.details).toContain("কার্যকর তারিখ: 2026-12-01 → 2026-12-01");
  });
});

describe("notices and one's own list", () => {
  it("a notice carries the kind and amount only; a stale close does not say nothing changed", async () => {
    const p = await path("FEE_SUPPORT_CHANGE");
    await mongoose.connection.collections.users.insertOne({ _id: new Types.ObjectId(principal.userId), role: "PRINCIPAL", active: true, name: "Syn Principal" });
    const req = await ask("FEE_SUPPORT_CHANGE", p);
    await p.move();
    await expect(approve(String(req._id), null, principal)).rejects.toThrow(STALE_REQUEST);
    const sent = mockEmit.mock.calls.map(([e]) => `${e.titleBn} ${e.bodyBn}`);
    expect(sent).toHaveLength(2);
    for (const text of sent) expect(text).not.toMatch(/Syn|SYN-1|correction/);
    expect(sent[1]).toContain("কার্যকর করা হয়নি");
    expect(sent[1]).not.toContain("আগের মতোই");
  });

  it("lists one's own requests of every state, paged, and an open one can be taken back", async () => {
    const p = await path("OPENING_BALANCE");
    const first = await ask("OPENING_BALANCE", p);
    await refuse(String(first._id), "no", principal);
    const second = await ask("OPENING_BALANCE", p);
    const page = await myChangeRequestsPage({ page: 1, pageSize: 1 }, office);
    expect([page.total, page.rows[0].request.status]).toEqual([2, "PENDING"]);
    await withdrawUndoRequest(String(second._id), office);
    expect((await myChangeRequestsPage({}, office)).rows.map((r) => r.request.status)).toEqual(["WITHDRAWN", "REFUSED"]);
    expect((await myChangeRequestsPage({}, principal)).total).toBe(0);
    const res = await gql("query { financeMyChangeRequestsPage { total rows { request { status details decisionNote } } } }", office);
    expect(res.errors).toBeUndefined();
  });
});

describe("bank actions: what stays free, and no way around", () => {
  const lineOf = async (id: string) => (await BankStatementLine.findById(id))!;

  it("first match, same match again, notes, auto-match and un-ignore need nobody", async () => {
    const lineId = String((await bankRow({ debit: 100 }))._id);
    const posting = String((await bankPosting(100))._id);
    await setManualMatch(lineId, [posting], office);
    await setManualMatch(lineId, [posting], office);
    await setLineNotes(lineId, { note: "seen" }, office);
    expect((await lineOf(lineId)).matchStatus).toBe("MANUAL");
    expect(await autoMatchRange(d("2026-12-01"), d("2026-12-31"))).toBe(0);
    expect((await lineOf(lineId)).matchedPostingIds.map(String)).toEqual([posting]);
    await setLineIgnored(lineId, true, principal);
    await setLineIgnored(lineId, false, office);
    expect((await lineOf(lineId)).matchStatus).toBe("UNMATCHED");
  });

  it("the Office cannot unmatch first and then match again, or ignore to clear", async () => {
    const lineId = String((await bankRow({ debit: 100 }))._id);
    const posting = String((await bankPosting(100))._id);
    await setManualMatch(lineId, [posting], office);
    await expect(setManualMatch(lineId, [], office)).rejects.toThrow(NEEDS);
    await expect(setLineIgnored(lineId, true, office)).rejects.toThrow(NEEDS);
    expect((await lineOf(lineId)).matchedPostingIds.map(String)).toEqual([posting]);
  });

  it("a month settle stopped half-way settles only the receipts that were shown", async () => {
    const p = await path("ONLINE_MONTH_SETTLE");
    const req = await ask("ONLINE_MONTH_SETTLE", p);
    const real = OnlineManualSettlement.create.bind(OnlineManualSettlement) as (doc: unknown) => Promise<unknown>;
    let calls = 0;
    const spy = jest.spyOn(OnlineManualSettlement, "create").mockImplementation((async (doc: unknown) => {
      if (++calls > 1) throw new Error("disk full");
      return real(doc);
    }) as never);
    await expect(approve(String(req._id), null, principal)).rejects.toThrow("disk full");
    spy.mockRestore();
    expect(await statusOf(req._id)).toBe("APPROVED");
    await receipt("2026-01-20", 55); // arrived after the card was read
    await approve(String(req._id), null, principal);
    const rows = await OnlineManualSettlement.find().lean();
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => String(r.batchId) === String(req._id) && String(r.settledByUserId) === office.userId)).toBe(true);
  });

  it("the cards show each receipt, the month, the line and the match now and after", async () => {
    const card = async (kind: FinanceChangeTarget) => {
      await mongoose.connection.collections.financepostings.deleteMany({});
      await mongoose.connection.collections.bankstatementlines.deleteMany({});
      await mongoose.connection.collections.onlinemanualsettlements.deleteMany({});
      const p = await path(kind);
      return (await ask(kind, p)).details.join("\n");
    };
    const has = (text: string, parts: string[]) => parts.forEach((x) => expect(text).toContain(x));
    has(await card("ONLINE_SETTLE"), ["রশিদের তারিখ: 2026-01-10", "পরিমাণ: ৳700", "মাধ্যম: ", "টীকা: seen in the passbook"]);
    has(await card("ONLINE_MONTH_SETTLE"), ["মাস: 2026-01", "2টি রশিদ", "মোট পরিমাণ: ৳900", "প্রথম রশিদ: 2026-01-10", "শেষ রশিদ: 2026-01-12", "টীকা: statement lost"]);
    has(await card("BANK_LINE_IGNORE"), ["তারিখ: 2026-12-03", "বিবরণ: CHEQUE 55", "উত্তোলন: ৳100", "অবস্থা: মেলেনি → বাদ", "যে মিল মুছে যাবে: নেই"]);
    has(await card("BANK_MATCH_CHANGE"), ["তারিখ: 2026-12-03", "উত্তোলন: ৳100", "মিল: 2026-12-03 ৳100 ", " → 2026-12-03 ৳100 "]);
  });
});

describe("review fixes on the approval cards", () => {
  const card = (kind: FinanceChangeTarget, payload: Record<string, unknown>) =>
    requestChange({ targetKind: kind, payload, reason: "correction" }, office);

  it("hand settle names student, school ID and voucher", async () => {
    const posting = String((await receipt("2026-01-10", 700))._id);
    const req = await card("ONLINE_SETTLE", { postingId: posting, note: "seen" });
    expect(req.details).toEqual(expect.arrayContaining(["শিক্ষার্থী: Syn One · SYN-1", "ভাউচার: V-2026-01-10-700"]));
    expect(req.summary).toContain("Syn One · SYN-1 · V-2026-01-10-700");
  });

  it("unsettling a bank-settled receipt shows the whole line, its total and five names", async () => {
    const ids: Types.ObjectId[] = [];
    for (let i = 1; i <= 7; i++) {
      const p = await receipt(`2026-12-0${i}`, 100);
      await FinancePosting.collection.updateOne({ _id: p._id }, { $set: { "source.student": { schoolId: `SYN-${i}`, name: `Syn ${i}` } } });
      ids.push(p._id as Types.ObjectId);
    }
    await bankRow({ txnDate: d("2026-12-08"), credit: 699, matchStatus: "ONLINE", onlineReceiptIds: ids });
    const req = await card("ONLINE_UNSETTLE", { postingId: String(ids[0]) });
    expect(req.details).toEqual(expect.arrayContaining(["অবস্থা: 7টি রশিদ ব্যাংকে এসেছে বলে চিহ্নিত → আবার অপেক্ষায়", "তারিখ: 2026-12-08", "জমা: ৳699", "মোট পরিমাণ: ৳700"]));
    expect(req.details).toContain("শিক্ষার্থী: Syn 1 · SYN-1, Syn 2 · SYN-2, Syn 3 · SYN-3, Syn 4 · SYN-4, Syn 5 · SYN-5, আরও ২ জন");
  });

  it("two requests approved at once on one line: only one applies, the other closes as stale", async () => {
    const lineId = String((await bankRow({ debit: 100 }))._id);
    const first = String((await bankPosting(100))._id);
    const second = String((await bankPosting(100))._id);
    await setManualMatch(lineId, [first], office);
    const ignore = await card("BANK_LINE_IGNORE", { lineId });
    const rematch = await card("BANK_MATCH_CHANGE", { lineId, postingIds: [second] });
    // Hold both approvals until each has passed the "is the line as it was" check.
    let arrived = 0;
    let open!: () => void;
    const both = new Promise<void>((resolve) => (open = resolve));
    const spies = (["BANK_LINE_IGNORE", "BANK_MATCH_CHANGE"] as const).map((kind) => {
      const real = CHANGE_HANDLERS[kind].apply;
      return jest.spyOn(CHANGE_HANDLERS[kind], "apply").mockImplementation(async (...args) => {
        if (++arrived === 2) open();
        await both;
        return real(...args);
      });
    });
    const done = await Promise.allSettled([approve(String(ignore._id), null, principal), approve(String(rematch._id), null, principal)]);
    spies.forEach((s) => s.mockRestore());
    expect(done.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((done.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.message).toBe(STALE_REQUEST);
    expect([await statusOf(ignore._id), await statusOf(rematch._id)].sort()).toEqual(["APPROVED", "REFUSED"]);
    const after = (await BankStatementLine.findById(lineId))!;
    expect([after.matchStatus, after.matchedPostingIds.map(String).join()]).toEqual(done[0].status === "fulfilled" ? ["IGNORED", ""] : ["MANUAL", second]);
  });

  it("a match change tells two same-day, same-amount entries apart", async () => {
    const lineId = String((await bankRow({ debit: 100 }))._id);
    const entry = (note: string) => recordPosting({ date: d("2026-12-03"), kind: "EXPENSE", mode: "BANK", expenseHead: "SALARY", amount: 100, note }, office);
    const first = String((await entry("first cheque"))._id);
    const second = String((await entry("second cheque"))._id);
    await setManualMatch(lineId, [first], office);
    const text = (await card("BANK_MATCH_CHANGE", { lineId, postingIds: [second] })).details.join("\n");
    expect(text).toMatch(/first cheque → .*second cheque/);
  });

  it("uses the screen's words, and does not call a receipt from before the statements waiting", async () => {
    const posting = String((await receipt("2026-01-10", 700))._id);
    await bankRow({ txnDate: d("2026-03-05"), credit: 5 });
    const settle = await card("ONLINE_SETTLE", { postingId: posting, note: "seen" });
    expect(settle.details).toContain("অবস্থা: স্টেটমেন্টের আগের সময়ের → ব্যাংকে এসেছে বলে হাতে চিহ্ন দেওয়া");
    const ignore = await card("BANK_LINE_IGNORE", { lineId: String((await bankRow({ debit: 100 }))._id) });
    expect(ignore.summary).toContain("ব্যাংক লাইন বাদ");
    expect(ignore.details).toContain("অবস্থা: মেলেনি → বাদ");
  });
});
