/**
 * Online payments → bank settlement (finance adoption S3) — in-memory MongoDB, real services,
 * SYNTHETIC data only (public repo).
 *   pure matcher rules · acceptance scenario (10 receipts / 3 credits) · re-run changes nothing ·
 *   reversal of a receipt or of the bridge transfer releases · one claim model with S2 ·
 *   no posting written, ledger balances untouched.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { BankStatementLine } from "../modules/finance/models/BankStatementLine";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { OnlineManualSettlement } from "../modules/finance/models/OnlineManualSettlement";
import { OnlineSettleRun } from "../modules/finance/models/OnlineSettleRun";
import { Audit } from "../modules/platform/models/Audit";
import { planSettlement, withinSettleWindow, isBeforeCutoff } from "../modules/finance/onlineSettleMatch";
import {
  autoSettleOnline,
  ambiguousOnlineLines,
  onlineReceiptsPage,
  onlineTotals,
  settleOnlineManual,
  settleOnlineToLine,
  settleOnlineMonthManual,
  monthSettleBatches,
  undoOnlineMonthSettle,
  refreshOnlineAmbiguousLogged,
  flushOnlineRefreshesForTest,
  unsettleOnline,
  claimForTest,
  onlineNotInBankTotal,
  gatewayPattern,
} from "../modules/finance/services/OnlineSettlementService";
import { isGatewayLine } from "../modules/finance/onlineSettleMatch";
import { autoMatchRange, setManualMatch, setLineIgnored } from "../modules/finance/services/BankStatementService";
import { reversePosting } from "../modules/finance/services/FinanceSnapshotService";
import { ledgerBalanceAsOf, type FinanceActor } from "../modules/finance/services/FinanceLedgerService";

jest.mock("../modules/finance/onlineSettleMatch", () => {
  const actual = jest.requireActual("../modules/finance/onlineSettleMatch");
  return { ...actual, planSettlement: jest.fn(actual.planSettlement) };
});

let mongo: MongoMemoryServer;
const userId = new Types.ObjectId();
const ACTOR: FinanceActor = { userId: userId.toString(), role: "OFFICE" };
// Changing money data is the Principal's (27 Dec 2026).
const HEAD: FinanceActor = { userId: ACTOR.userId, role: "PRINCIPAL" };
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await BankStatementLine.init();
  await FinancePosting.init();
  await OnlineManualSettlement.init();
});
afterEach(() => flushOnlineRefreshesForTest()); // fire-and-log refreshes must not outlive their test
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([BankStatementLine.deleteMany({}), FinancePosting.deleteMany({}), OnlineManualSettlement.deleteMany({}), OnlineSettleRun.deleteMany({})]);
});

let seq = 0;
const receipt = (date: string, amount: number, extra: Record<string, unknown> = {}) => {
  seq += 1;
  return FinancePosting.create({
    date: d(date), kind: "FEE_COLLECTION", mode: "ONLINE", amount,
    feeLines: [{ head: "TUITION", amount }], enteredByUserId: userId,
    source: { system: "EXIMUS", ledger: "ONLINE", branch: "Sylhet Branch", voucherNo: `V${seq}`, lineNo: 1, dateKey: date, student: { schoolId: `S${100 + seq}`, name: `Student ${seq}` } },
    ...extra,
  });
};
let row = 0;
const credit = (date: string, amount: number) => {
  row += 1;
  return BankStatementLine.create({
    txnDate: d(date), particulars: "ACME PAYMENT GATEWAY CREDIT", instrumentNo: "", debit: 0, credit: amount, balance: 100000 + row, rowNo: row,
    importBatch: "b1", importedAt: new Date(), enteredByUserId: userId,
  });
};
const id = (x: { _id: Types.ObjectId }) => String(x._id);

describe("pure matcher", () => {
  const R = (i: string, date: string, cents: number) => ({ id: i, date: d(date), cents });
  test("window is bank date 0–5 days AFTER the receipt", () => {
    expect(withinSettleWindow(d("2026-11-01"), d("2026-11-01"))).toBe(true);
    expect(withinSettleWindow(d("2026-11-01"), d("2026-11-06"))).toBe(true);
    expect(withinSettleWindow(d("2026-11-01"), d("2026-11-07"))).toBe(false);
    expect(withinSettleWindow(d("2026-11-02"), d("2026-11-01"))).toBe(false);
  });
  test("fee tolerance: credit below the sum by ≤ the limit settles, a bigger gap does not", () => {
    const ok = planSettlement([{ id: "L", date: d("2026-11-03"), cents: 99_700 }], [R("a", "2026-11-01", 100_000)]);
    expect(ok.matches).toEqual([{ lineId: "L", receiptIds: ["a"], feeCents: 300, round: 1 }]);
    const tooBig = planSettlement([{ id: "L", date: d("2026-11-03"), cents: 90_000 }], [R("a", "2026-11-01", 100_000)]);
    expect(tooBig.matches).toEqual([]);
    const over = planSettlement([{ id: "L", date: d("2026-11-03"), cents: 100_100 }], [R("a", "2026-11-01", 100_000)]);
    expect(over.matches).toEqual([]); // the bank never pays MORE than was collected
  });
  test("two equal receipts for one credit is ambiguous, never a guess", () => {
    const p = planSettlement([{ id: "L", date: d("2026-11-03"), cents: 50_000 }], [R("a", "2026-11-01", 50_000), R("b", "2026-11-01", 50_000)]);
    expect(p.matches).toEqual([]);
    expect(p.ambiguous).toEqual([{ lineId: "L", reason: "SEVERAL_FIT" }]);
  });
  test("two lines fighting for one receipt are both left alone", () => {
    const p = planSettlement(
      [{ id: "L1", date: d("2026-11-03"), cents: 50_000 }, { id: "L2", date: d("2026-11-04"), cents: 50_000 }],
      [R("a", "2026-11-01", 50_000)],
    );
    expect(p.matches).toEqual([]);
    expect(p.ambiguous.map((a) => a.reason)).toEqual(["RIVAL_LINE", "RIVAL_LINE"]);
  });
});

describe("acceptance scenario", () => {
  async function seed() {
    const batch = [await receipt("2026-11-02", 1000), await receipt("2026-11-02", 2000), await receipt("2026-11-03", 1500), await receipt("2026-11-03", 500)];
    const single = await receipt("2026-11-05", 3333);
    const twinA = await receipt("2026-11-10", 800);
    const twinB = await receipt("2026-11-10", 800);
    const never = await receipt("2026-11-20", 1234);
    const manual = await receipt("2026-11-21", 400);
    const reversedR = await receipt("2026-11-22", 250);
    await reversePosting(id(reversedR), { ...ACTOR, role: "PRINCIPAL" });
    // another branch's online money never appears
    await FinancePosting.create({ date: d("2026-11-02"), kind: "FEE_COLLECTION", mode: "ONLINE", amount: 999, feeLines: [{ head: "TUITION", amount: 999 }], enteredByUserId: userId, source: { system: "EXIMUS", ledger: "ONLINE", branch: "Other Branch", voucherNo: "X1", lineNo: 1, dateKey: "2026-11-02" } });
    const lBatch = await credit("2026-11-05", 4990); // 5000 − 10 fee (0.2 %)
    const lSingle = await credit("2026-11-07", 3320); // 3333 − 13 (0.4 %)
    const lTwin = await credit("2026-11-12", 800);
    return { batch, single, twinA, twinB, never, manual, lBatch, lSingle, lTwin };
  }

  test("states, pending total, ambiguity — and a re-run changes nothing", async () => {
    const s = await seed();
    await settleOnlineManual(id(s.manual), "paid at the bank counter", ACTOR);
    const before = await Promise.all(["CASH", "BANK", "ONLINE"].map((l) => ledgerBalanceAsOf(l, d("2026-12-31"))));
    const postingsBefore = await FinancePosting.countDocuments();

    const run = await autoSettleOnline(ACTOR);
    expect(run).toEqual({ settled: 2, receiptsSettled: 5, ambiguous: 1 });

    const all = (await onlineReceiptsPage({ pageSize: 100 })).rows;
    expect(all).toHaveLength(9); // 10 Sylhet postings − 1 reversed receipt; the other branch is not listed
    const by = new Map(all.map((r) => [r.postingId, r]));
    for (const r of s.batch) {
      const row = by.get(id(r))!;
      expect(row.state).toBe("SETTLED");
      expect(row.bankDate).toEqual(d("2026-11-05"));
      expect(row.batchFee).toBe(10);
      expect(row.batchSize).toBe(4);
      expect(row.schoolId).toMatch(/^S1/);
    }
    expect(by.get(id(s.single))!.state).toBe("SETTLED");
    expect(by.get(id(s.single))!.batchFee).toBe(13);
    expect(by.get(id(s.manual))!.state).toBe("SETTLED_MANUAL");
    expect(by.get(id(s.manual))!.note).toBe("paid at the bank counter");
    for (const r of [s.twinA, s.twinB, s.never]) expect(by.get(id(r))!.state).toBe("PENDING");

    const t = await onlineTotals(null, d("2026-12-11"));
    expect(t.pendingCount).toBe(3);
    expect(t.pendingTotal).toBe(800 + 800 + 1234);
    expect(t.oldestPendingDate).toEqual(d("2026-11-10"));
    expect(t.oldestPendingAgeDays).toBe(31);
    expect((await onlineTotals("2026-11", d("2026-12-11"))).pendingCount).toBe(3);
    expect((await onlineReceiptsPage({ state: "PENDING" })).total).toBe(3);

    const amb = await ambiguousOnlineLines();
    expect(amb).toHaveLength(1);
    expect(amb[0]).toMatchObject({ lineId: id(s.lTwin), reason: "SEVERAL_FIT", credit: 800 });

    // re-run: nothing moves
    const snap = JSON.stringify(await BankStatementLine.find().sort({ _id: 1 }).lean());
    expect(await autoSettleOnline(ACTOR)).toEqual({ settled: 0, receiptsSettled: 0, ambiguous: 1 });
    expect(JSON.stringify(await BankStatementLine.find().sort({ _id: 1 }).lean())).toBe(snap);

    // S3 wrote no posting and moved no ledger (nothing is counted twice)
    expect(await FinancePosting.countDocuments()).toBe(postingsBefore);
    expect(await Promise.all(["CASH", "BANK", "ONLINE"].map((l) => ledgerBalanceAsOf(l, d("2026-12-31"))))).toEqual(before);

    // the accountant resolves the ambiguity by hand: twinA
    await settleOnlineToLine(id(s.lTwin), [id(s.twinA)], ACTOR);
    expect((await onlineTotals(null, d("2026-12-11"))).pendingTotal).toBe(800 + 1234);
    await expect(settleOnlineToLine(id(s.lTwin), [id(s.twinB)], ACTOR)).rejects.toThrow(); // line already holds one
  });

  test("reversing a settled receipt releases its whole bank line; unsettle does the same", async () => {
    const s = await seed();
    await autoSettleOnline(ACTOR);
    await reversePosting(id(s.batch[1]), { ...ACTOR, role: "PRINCIPAL" });
    const line = (await BankStatementLine.findById(s.lBatch._id))!;
    expect(line.onlineReceiptIds ?? []).toHaveLength(0);
    expect(line.matchStatus).toBe("UNMATCHED");
    expect(line.note).toMatch(/reversed/);
    const rows = (await onlineReceiptsPage({ pageSize: 100 })).rows;
    expect(rows.filter((r) => r.state === "PENDING").map((r) => r.amount).sort((a, b) => a - b)).toEqual([400, 500, 800, 800, 1000, 1234, 1500]);
    expect(await autoSettleOnline(ACTOR)).toMatchObject({ settled: 0 });

    // unsettle of the single's receipt releases its line
    expect(await unsettleOnline(id(s.single), null, HEAD)).toBe(1);
    expect((await BankStatementLine.findById(s.lSingle._id))!.matchStatus).toBe("UNMATCHED");
    await expect(unsettleOnline(id(s.single), null, HEAD)).rejects.toThrow();
  });

  test("a hand settlement is removed on reversal; manual settle needs a note and one writer wins", async () => {
    const s = await seed();
    await expect(settleOnlineManual(id(s.manual), "  ", ACTOR)).rejects.toThrow(/note/i);
    await settleOnlineManual(id(s.manual), "ok", ACTOR);
    await expect(settleOnlineManual(id(s.manual), "again", ACTOR)).rejects.toThrow();
    await reversePosting(id(s.manual), { ...ACTOR, role: "PRINCIPAL" });
    expect(await OnlineManualSettlement.countDocuments()).toBe(0);
    await autoSettleOnline(ACTOR);
    await expect(settleOnlineManual(id(s.single), "x", ACTOR)).rejects.toThrow(/already settled/i); // bank line holds it
  });
});

describe("one claim model with the bank statement (S2)", () => {
  test("a line S2 matched to a plain BANK posting is not free for S3; a line S3 holds is skipped by S2 and refuses a plain BANK match", async () => {
    const r = await receipt("2026-11-02", 1000);
    const l = await ledgerLine("2026-11-03", 1000, "SOME CREDIT"); // not gateway money: S2 may take it with a plain posting
    const bankPost = await FinancePosting.create({ date: d("2026-11-03"), kind: "OTHER_INCOME", mode: "BANK", amount: 1000, incomeHead: "TUITION_FEE", enteredByUserId: userId });
    expect(await autoMatchRange(d("2026-11-01"), d("2026-11-30"))).toBe(1); // S2 takes it
    expect((await BankStatementLine.findById(l._id))!.matchStatus).toBe("AUTO");
    expect(await autoSettleOnline(ACTOR)).toMatchObject({ settled: 0 });
    await expect(settleOnlineToLine(id(l), [id(r)], ACTOR)).rejects.toThrow(/not free/i);

    // release S2, let S3 take the line (by hand: it is not a gateway line)
    await setManualMatch(id(l), [], ACTOR);
    await settleOnlineToLine(id(l), [id(r)], ACTOR);
    const held = (await BankStatementLine.findById(l._id))!;
    expect(held.matchStatus).toBe("ONLINE");
    expect(await autoMatchRange(d("2026-11-01"), d("2026-11-30"))).toBe(0); // S2 skips it
    await expect(setManualMatch(id(l), [id(bankPost)], ACTOR)).rejects.toThrow();
    await expect(setLineIgnored(id(l), true, ACTOR)).rejects.toThrow();
    // a receipt can only be held by one line: a second line cannot take it
    const l2 = await ledgerLine("2026-11-04", 1000, "SOME CREDIT");
    await expect(settleOnlineToLine(id(l2), [id(r)], ACTOR)).rejects.toThrow();
  });

  test("the ONLINE→BANK transfer is the bridge: the line carries both; reversing the transfer keeps the receipts (line back to ONLINE)", async () => {
    const r = await receipt("2026-11-02", 1000);
    const l = await credit("2026-11-03", 1000);
    const transfer = await FinancePosting.create({ date: d("2026-11-03"), kind: "TRANSFER", mode: "ONLINE", toLedger: "BANK", movementHead: "BANK_DEPOSIT", amount: 1000, enteredByUserId: userId });
    expect(await autoMatchRange(d("2026-11-01"), d("2026-11-30"))).toBe(1); // S2: line ↔ transfer
    const online0 = await ledgerBalanceAsOf("ONLINE", d("2026-12-31"));
    const bank0 = await ledgerBalanceAsOf("BANK", d("2026-12-31"));
    expect(await autoSettleOnline(ACTOR)).toMatchObject({ settled: 1 }); // bridged line is free for S3
    const line = (await BankStatementLine.findById(l._id))!;
    expect(line.matchStatus).toBe("AUTO"); // status stays the S2 one
    expect((line.onlineReceiptIds ?? []).map(String)).toEqual([id(r)]);
    expect([await ledgerBalanceAsOf("ONLINE", d("2026-12-31")), await ledgerBalanceAsOf("BANK", d("2026-12-31"))]).toEqual([online0, bank0]);

    await reversePosting(id(transfer), { ...ACTOR, role: "PRINCIPAL" });
    const after = (await BankStatementLine.findById(l._id))!;
    // the money is still on the statement: the receipts stay settled, the line is ONLINE again (item 6)
    expect(after.matchStatus).toBe("ONLINE");
    expect(after.matchedPostingIds).toHaveLength(0);
    expect((after.onlineReceiptIds ?? []).map(String)).toEqual([id(r)]);
    expect((await onlineTotals()).pendingTotal).toBe(0);
  });
});


const ledgerLine = (date: string, amount: number, particulars: string) => {
  row += 1;
  return BankStatementLine.create({
    txnDate: d(date), particulars, instrumentNo: "", debit: 0, credit: amount, balance: 100000 + row, rowNo: row,
    importBatch: "b1", importedAt: new Date(), enteredByUserId: userId,
  });
};

describe("fix round — rivals and cost (pure)", () => {
  const R = (i: string, date: string, cents: number) => ({ id: i, date: d(date), cents });
  test("a TOO_MANY line is a rival for every receipt in its window: the other line's unique answer is NOT settled", () => {
    const pool = Array.from({ length: 22 }, (_, i) => R(`p${i}`, `2026-11-0${5 + (i % 5)}`, 10_000 + i));
    const X = R("X", "2026-11-10", 77_700);
    const p = planSettlement(
      [{ id: "L1", date: d("2026-11-10"), cents: 55_555 }, { id: "L2", date: d("2026-11-15"), cents: 77_700 }],
      [...pool, X],
    );
    expect(p.matches).toEqual([]);
    expect(p.ambiguous).toEqual([{ lineId: "L1", reason: "TOO_MANY_CANDIDATES" }, { lineId: "L2", reason: "RIVAL_LINE" }]);
  });
  test("one fitting set stays ONE set when smaller receipts are left over (no duplicate counted as a second fit)", () => {
    const p = planSettlement([{ id: "L", date: d("2026-11-05"), cents: 33_200 }], [R("big", "2026-11-04", 33_300), R("s1", "2026-11-04", 5_000), R("s2", "2026-11-04", 4_000)]);
    expect(p.matches).toEqual([{ lineId: "L", receiptIds: ["big"], feeCents: 100, round: 1 }]);
  });
  test("an AMBIGUOUS line is a rival for a receipt in its window that is not even in its two sets", () => {
    const p = planSettlement(
      [{ id: "L1", date: d("2026-11-10"), cents: 50_000 }, { id: "L2", date: d("2026-11-15"), cents: 31_000 }],
      [R("a", "2026-11-08", 50_000), R("b", "2026-11-08", 50_000), R("X", "2026-11-10", 31_000)],
    );
    expect(p.matches).toEqual([]);
    expect(p.ambiguous.find((a) => a.lineId === "L2")?.reason).toBe("RIVAL_LINE");
  });
  test("subset-search step budget: past it the line is TOO_MANY, never a guess; the pool cap is 16", () => {
    const rs = Array.from({ length: 12 }, (_, i) => R(`r${i}`, "2026-11-02", 1_000 + i * 7));
    const line = { id: "L", date: d("2026-11-03"), cents: 1_000 + 1_007 + 1_014 };
    expect(planSettlement([line], rs, undefined, { stepBudget: 20 }).ambiguous).toEqual([{ lineId: "L", reason: "TOO_MANY_CANDIDATES" }]);
    const seventeen = Array.from({ length: 17 }, (_, i) => R(`q${i}`, "2026-11-02", 500 + i));
    expect(planSettlement([{ id: "L", date: d("2026-11-03"), cents: 500 }], seventeen).ambiguous).toEqual([{ lineId: "L", reason: "TOO_MANY_CANDIDATES" }]);
  });
});

describe("fix round — only gateway lines (S3) and the bridge (S2)", () => {
  test("default pattern selects gateway names, not a cash deposit / personal transfer; env overrides (invalid → default)", () => {
    const re = gatewayPattern();
    expect(re.test("INCOMING TRANSFER FROM ACME SSL PAY BATCH")).toBe(true);
    expect(re.test("incoming from acme software shop ltd")).toBe(true);
    expect(re.test("PAYMENT GATEWAY SETTLEMENT 0042")).toBe(true);
    expect(re.test("CASH DEPOSIT AT BRANCH ZED")).toBe(false);
    expect(re.test("FUND TRANSFER FROM SOME PERSON")).toBe(false);
    expect(re.test("MERCHANT PAYOUT")).toBe(false); // bank / mobile-money / bare words are the env pattern's job
    process.env.ONLINE_GATEWAY_PATTERN = "mycustomgw";
    expect(gatewayPattern().test("MYCUSTOMGW batch")).toBe(true);
    process.env.ONLINE_GATEWAY_PATTERN = "([";
    expect(gatewayPattern().test("ACME SSL PAY")).toBe(true);
    delete process.env.ONLINE_GATEWAY_PATTERN;
  });

  test("a cash deposit line is not taken by S3 (auto); the accountant can still settle it by hand", async () => {
    const r = await receipt("2026-11-02", 1000);
    const cash = await ledgerLine("2026-11-03", 1000, "CASH DEPOSIT AT BRANCH ZED");
    expect(await autoSettleOnline(ACTOR)).toMatchObject({ settled: 0 });
    expect((await BankStatementLine.findById(cash._id))!.matchStatus).toBe("UNMATCHED");
    await settleOnlineToLine(id(cash), [id(r)], ACTOR);
    expect((await BankStatementLine.findById(cash._id))!.matchStatus).toBe("ONLINE");
  });

  test("a bridged line (ONLINE→BANK transfer) is online money by the books' say-so even without a gateway word", async () => {
    const r = await receipt("2026-11-02", 1000);
    const l = await ledgerLine("2026-11-03", 1000, "SOME TRANSFER");
    await FinancePosting.create({ date: d("2026-11-03"), kind: "TRANSFER", mode: "ONLINE", toLedger: "BANK", movementHead: "BANK_DEPOSIT", amount: 1000, enteredByUserId: userId });
    expect(await autoMatchRange(d("2026-11-01"), d("2026-11-30"))).toBe(1);
    expect(await autoSettleOnline(ACTOR)).toMatchObject({ settled: 1 });
    expect(((await BankStatementLine.findById(l._id))!.onlineReceiptIds ?? []).map(String)).toEqual([id(r)]);
  });

  test("S2 sees an ONLINE line as a rival, but only the bridge may take it — a plain deposit posting never does", async () => {
    const r = await receipt("2026-11-02", 1000);
    const online = await credit("2026-11-03", 1000);
    await autoSettleOnline(ACTOR);
    expect((await BankStatementLine.findById(online._id))!.matchStatus).toBe("ONLINE");
    // a cash-deposit posting of the same amount: the ONLINE line is not its line
    const cashPost = await FinancePosting.create({ date: d("2026-11-03"), kind: "OTHER_INCOME", mode: "BANK", amount: 1000, incomeHead: "TUITION_FEE", enteredByUserId: userId });
    expect(await autoMatchRange(d("2026-11-01"), d("2026-11-30"))).toBe(0);
    expect((await BankStatementLine.findById(online._id))!.matchStatus).toBe("ONLINE");
    // …and it still matches its OWN unmatched line, the ONLINE line is no rival for a plain posting
    const cashLine = await ledgerLine("2026-11-03", 1000, "CASH DEPOSIT");
    expect(await autoMatchRange(d("2026-11-01"), d("2026-11-30"))).toBe(1);
    expect((await BankStatementLine.findById(cashLine._id))!.matchedPostingIds.map(String)).toEqual([id(cashPost)]);
    // the bridge transfer matches the ONLINE line (the only line that can take it): receipts kept, status AUTO
    const bridge = await FinancePosting.create({ date: d("2026-11-03"), kind: "TRANSFER", mode: "ONLINE", toLedger: "BANK", movementHead: "BANK_DEPOSIT", amount: 1000, enteredByUserId: userId });
    expect(await autoMatchRange(d("2026-11-01"), d("2026-11-30"))).toBe(1);
    const after = (await BankStatementLine.findById(online._id))!;
    expect(after.matchStatus).toBe("AUTO");
    expect(after.matchedPostingIds.map(String)).toEqual([id(bridge)]);
    expect((after.onlineReceiptIds ?? []).map(String)).toEqual([id(r)]);

    // reversing the bridge keeps the receipts: the money is still on the statement → ONLINE again
    await reversePosting(id(bridge), { ...ACTOR, role: "PRINCIPAL" });
    const rel = (await BankStatementLine.findById(online._id))!;
    expect(rel.matchStatus).toBe("ONLINE");
    expect(rel.matchedPostingIds).toHaveLength(0);
    expect((rel.onlineReceiptIds ?? []).map(String)).toEqual([id(r)]);
    expect((await onlineTotals()).pendingTotal).toBe(0);
  });

  test("a bridge posting two lines could take (an ONLINE line and an unmatched one) is a coin toss → left alone", async () => {
    await receipt("2026-11-02", 1000);
    const online = await credit("2026-11-03", 1000);
    await autoSettleOnline(ACTOR);
    const other = await ledgerLine("2026-11-04", 1000, "SOME OTHER CREDIT");
    await FinancePosting.create({ date: d("2026-11-03"), kind: "TRANSFER", mode: "ONLINE", toLedger: "BANK", movementHead: "BANK_DEPOSIT", amount: 1000, enteredByUserId: userId });
    expect(await autoMatchRange(d("2026-11-01"), d("2026-11-30"))).toBe(0);
    expect((await BankStatementLine.findById(online._id))!.matchStatus).toBe("ONLINE");
    expect((await BankStatementLine.findById(other._id))!.matchStatus).toBe("UNMATCHED");
  });
});

describe("fix round — cut-off, month settle, ages", () => {
  test("receipts older than the first statement line − 5 days are BEFORE_STATEMENTS: greyed state, out of the pending figure", async () => {
    await receipt("2026-01-15", 700); // way before
    await receipt("2026-10-30", 300); // 6 days before the first line → before
    await receipt("2026-11-02", 500); // inside
    await credit("2026-11-05", 99999);
    const rows = (await onlineReceiptsPage({ pageSize: 100 })).rows;
    expect(rows.map((r) => [r.amount, r.state]).sort((a, b) => (a[0] as number) - (b[0] as number))).toEqual([[300, "BEFORE_STATEMENTS"], [500, "PENDING"], [700, "BEFORE_STATEMENTS"]]);
    const t = await onlineTotals(null, d("2026-12-11"));
    expect(t).toMatchObject({ pendingCount: 1, pendingTotal: 500, beforeStatementsCount: 2, beforeStatementsTotal: 1000, oldestPendingAgeDays: 39 });
    expect(await onlineNotInBankTotal()).toBe(500);
    expect((await onlineReceiptsPage({ state: "BEFORE_STATEMENTS" })).total).toBe(2);
    expect((await ambiguousOnlineLines()).length).toBe(0);
  });

  test("no statement uploaded → nothing is cut off; ONLINE_SETTLE_FROM moves the cut-off later", async () => {
    await receipt("2026-01-15", 700);
    await receipt("2026-11-02", 500);
    expect(await onlineNotInBankTotal()).toBe(1200);
    process.env.ONLINE_SETTLE_FROM = "2026-11-01";
    try {
      expect(await onlineNotInBankTotal()).toBe(500);
    } finally {
      delete process.env.ONLINE_SETTLE_FROM;
    }
  });

  test("settle a month by hand: only BEFORE_STATEMENTS receipts, one note, one batch; refused with pending receipts or statement lines", async () => {
    const a = await receipt("2026-01-10", 700);
    await receipt("2026-01-20", 200);
    const other = await receipt("2026-03-03", 300);
    await credit("2026-03-05", 99999); // statement starts Mar 5 → Jan receipts are BEFORE, Mar 3 is inside the window (pending)
    await expect(settleOnlineMonthManual("2026-01", "  ", ACTOR)).rejects.toThrow(/note/i);
    expect(await settleOnlineMonthManual("2026-01", "statement lost, checked by the principal", ACTOR)).toBe(2);
    const by = new Map((await onlineReceiptsPage({ pageSize: 100 })).rows.map((r) => [r.postingId, r]));
    expect(by.get(id(a))).toMatchObject({ state: "SETTLED_MANUAL", note: "statement lost, checked by the principal" });
    expect(by.get(id(other))!.state).toBe("PENDING");
    expect(await settleOnlineMonthManual("2026-01", "again", ACTOR)).toBe(0);
    await expect(settleOnlineMonthManual("nope", "x", ACTOR)).rejects.toThrow();
    const m = await OnlineManualSettlement.find({ postingId: a._id }).lean();
    expect(m[0].settledAt.getTime() % 86_400_000).toBe(0); // a Dhaka date stored at UTC midnight
    expect(m[0].batchId).toBeTruthy();
    // a month that has a PENDING receipt, or statement lines, is refused (the money can be matched)
    await expect(settleOnlineMonthManual("2026-03", "x", ACTOR)).rejects.toThrow(/statement lines/i);
  });

  test("settle a month by hand is refused when the month still has a pending receipt", async () => {
    await receipt("2026-01-10", 700);
    await receipt("2026-01-12", 200);
    // statement begins 2026-01-14: the first receipt is BEFORE (cut-off 01-09 → 01-10 is NOT before!) — use a later start
    await credit("2026-02-20", 5000);
    await receipt("2026-02-17", 100); // inside the window of the Feb 20 line, pending
    await receipt("2026-02-01", 50);
    await expect(settleOnlineMonthManual("2026-02", "x", ACTOR)).rejects.toThrow(/statement lines|pending/i);
    // January: both before statements, no lines, no pending → ok
    expect(await settleOnlineMonthManual("2026-01", "no statements for January", ACTOR)).toBe(2);
    // a pending receipt in a statement-less month blocks it
    await receipt("2026-04-01", 10); // after the statement: pending, month has no lines
    await expect(settleOnlineMonthManual("2026-04", "x", ACTOR)).rejects.toThrow(/pending/i);
  });

  test("month settle checks held lines with ONE query, and can be undone as a whole (audited)", async () => {
    await receipt("2026-01-10", 700);
    await receipt("2026-01-11", 200);
    await receipt("2026-01-12", 100);
    await credit("2026-06-01", 99999);
    const spy = jest.spyOn(BankStatementLine, "find");
    expect(await settleOnlineMonthManual("2026-01", "hand", ACTOR)).toBe(3);
    const heldQueries = (spy.mock.calls as unknown[][]).filter((c) => JSON.stringify(c[0] ?? {}).includes('"onlineReceiptIds":{"$in"'));
    spy.mockRestore();
    expect(heldQueries.length).toBe(1);
    const batches = await monthSettleBatches("2026-01");
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({ count: 3, note: "hand", month: "2026-01" });
    expect((await onlineTotals()).beforeStatementsCount).toBe(0);
    await expect(undoOnlineMonthSettle("nope", HEAD)).rejects.toThrow();
    expect(await undoOnlineMonthSettle(batches[0].batchId, HEAD)).toBe(3);
    expect(await OnlineManualSettlement.countDocuments({})).toBe(0);
    expect((await onlineTotals()).beforeStatementsCount).toBe(3);
    await expect(undoOnlineMonthSettle(batches[0].batchId, HEAD)).rejects.toThrow(/not found|already/i);
    expect(await Audit.countDocuments({ "meta.undoMonthSettle": true })).toBe(1);
    // both audit rows (settle, undo) point at the batch with targetKind OnlineManualSettlement
    const rows = await Audit.find({ targetKind: "OnlineManualSettlement", targetId: new Types.ObjectId(batches[0].batchId) }).lean();
    expect(rows).toHaveLength(2);
  });

  test("age is counted in Dhaka calendar days", async () => {
    await receipt("2026-12-11", 500);
    await credit("2026-12-11", 99999);
    // 2026-12-11 20:00 UTC = 2026-12-12 02:00 in Dhaka → one day old (UTC alone would say 0)
    const t = await onlineTotals(null, new Date("2026-12-11T20:00:00.000Z"));
    expect(t.oldestPendingAgeDays).toBe(1);
  });
});

describe("fix round — races", () => {
  test("(a) S2 manual match with a plain posting cannot land on a line S3 claimed after it was read", async () => {
    const r = await receipt("2026-11-02", 1000);
    const l = await ledgerLine("2026-11-03", 1000, "SOME CREDIT");
    const plain = await FinancePosting.create({ date: d("2026-11-03"), kind: "OTHER_INCOME", mode: "BANK", amount: 1000, incomeHead: "TUITION_FEE", enteredByUserId: userId });
    const stale = await BankStatementLine.findById(l._id); // S2 has read the line: still UNMATCHED
    await settleOnlineToLine(id(l), [id(r)], ACTOR); // S3 claims it in between
    const spy = jest.spyOn(BankStatementLine, "findById").mockResolvedValueOnce(stale as never);
    await expect(setManualMatch(id(l), [id(plain)], ACTOR)).rejects.toThrow(/just claimed/i);
    spy.mockRestore();
    const line = (await BankStatementLine.findById(l._id))!;
    expect(line.matchedPostingIds).toHaveLength(0);
    expect(line.matchStatus).toBe("ONLINE");
  });

  test("(b) S3 claim is refused when S2 changed the line's postings after S3 read it", async () => {
    const r = await receipt("2026-11-02", 1000);
    const l = await credit("2026-11-03", 1000);
    const stale = (await BankStatementLine.findById(l._id))!; // S3 read: UNMATCHED, no postings
    const bridge = await FinancePosting.create({ date: d("2026-11-03"), kind: "TRANSFER", mode: "ONLINE", toLedger: "BANK", movementHead: "BANK_DEPOSIT", amount: 1000, enteredByUserId: userId });
    await BankStatementLine.updateOne({ _id: l._id }, { $set: { matchedPostingIds: [bridge._id] } }); // S2 landed in between (status kept: only the posting guard can catch it)
    expect(await claimForTest(stale as never, [id(r)], 0, "AUTO")).toBe(false);
    expect((await BankStatementLine.findById(l._id))!.onlineReceiptIds ?? []).toHaveLength(0);
  });

  test("(c) S3 claim is rolled back when a receipt was reversed after it was chosen", async () => {
    const r = await receipt("2026-11-02", 1000);
    const l = await credit("2026-11-03", 1000);
    const line = (await BankStatementLine.findById(l._id))!;
    // the reversal posting exists, but the release hook has not run yet
    await FinancePosting.create({ date: d("2026-11-04"), kind: "FEE_COLLECTION", mode: "ONLINE", amount: -1000, feeLines: [{ head: "TUITION", amount: -1000 }], reversesPostingId: r._id, enteredByUserId: userId });
    expect(await claimForTest(line as never, [id(r)], 0, "AUTO")).toBe(false);
    const after = (await BankStatementLine.findById(l._id))!;
    expect(after.onlineReceiptIds ?? []).toHaveLength(0);
    expect(after.matchStatus).toBe("UNMATCHED");
  });
});

describe("fix round — cost and reversal re-match", () => {
  test("the bridge lookup is ONE query for all free lines", async () => {
    for (let i = 0; i < 4; i++) await ledgerLine(`2026-11-0${i + 1}`, 1000 + i, "GATEWAY CREDIT");
    const spy = jest.spyOn(FinancePosting, "find");
    await autoSettleOnline(ACTOR);
    const idQueries = (spy.mock.calls as unknown[][]).filter((c) => JSON.stringify(c[0] ?? {}).includes('"_id"'));
    spy.mockRestore();
    expect(idQueries.length).toBeLessThanOrEqual(1);
  });

  test("the ambiguous list is read from the last run, not recomputed per screen load; settled lines drop out", async () => {
    await receipt("2026-11-02", 800);
    await receipt("2026-11-02", 800);
    const l = await credit("2026-11-03", 800);
    await autoSettleOnline(ACTOR);
    await FinancePosting.deleteMany({}); // a recompute would now find nothing…
    const amb = await ambiguousOnlineLines();
    expect(amb.map((a) => a.lineId)).toEqual([id(l)]); // …but the stored run still lists it
    expect(amb[0]).toMatchObject({ reason: "SEVERAL_FIT", candidateCount: 2, candidateTotal: 1600 });
    await BankStatementLine.updateOne({ _id: l._id }, { $set: { onlineReceiptIds: [new Types.ObjectId()], matchStatus: "ONLINE" } });
    expect(await ambiguousOnlineLines()).toEqual([]);
  });

  test("never run yet → the first read runs the matcher once", async () => {
    await receipt("2026-11-02", 800);
    await receipt("2026-11-02", 800);
    await credit("2026-11-03", 800);
    expect(await ambiguousOnlineLines()).toHaveLength(1);
  });

  test("after a receipt is reversed the released line is offered to the matcher again", async () => {
    const r1 = await receipt("2026-11-02", 1000);
    const l = await credit("2026-11-04", 1000);
    await autoSettleOnline(ACTOR);
    expect(((await BankStatementLine.findById(l._id))!.onlineReceiptIds ?? []).map(String)).toEqual([id(r1)]);
    const r2 = await receipt("2026-11-03", 1000); // arrived later; ambiguous with r1 while r1 was free? no — r1 is held, so r2 simply waits
    expect((await onlineTotals(null, d("2026-12-11"))).pendingTotal).toBe(1000);
    await reversePosting(id(r1), { ...ACTOR, role: "PRINCIPAL" });
    const line = (await BankStatementLine.findById(l._id))!;
    expect((line.onlineReceiptIds ?? []).map(String)).toEqual([id(r2)]); // re-matched at once, no button
    expect(line.matchStatus).toBe("ONLINE");
    expect((await onlineTotals(null, d("2026-12-11"))).pendingTotal).toBe(0);
  });
});

describe("fix round 3", () => {
  const planMock = planSettlement as unknown as jest.Mock;

  test("1 · a gateway line is bridge-only for S2: a cash-deposit posting of the same amount leaves it UNMATCHED, S3 settles the receipts", async () => {
    const r = await receipt("2026-11-02", 1000);
    const gw = await ledgerLine("2026-11-03", 1000, "ACME PAYMENT GATEWAY CREDIT");
    const cash = await FinancePosting.create({ date: d("2026-11-04"), kind: "OTHER_INCOME", mode: "BANK", amount: 1000, incomeHead: "TUITION_FEE", enteredByUserId: userId });
    expect(await autoMatchRange(d("2026-11-01"), d("2026-11-30"))).toBe(0);
    expect((await BankStatementLine.findById(gw._id))!.matchStatus).toBe("UNMATCHED");
    // the manual S2 claim with a plain posting is refused too
    await expect(setManualMatch(id(gw), [id(cash)], ACTOR)).rejects.toThrow(/ONLINE→BANK/);
    expect((await BankStatementLine.findById(gw._id))!.matchedPostingIds).toHaveLength(0);
    expect(await autoSettleOnline(ACTOR)).toMatchObject({ settled: 1, receiptsSettled: 1 });
    expect(((await BankStatementLine.findById(gw._id))!.onlineReceiptIds ?? []).map(String)).toEqual([id(r)]);
  });

  test("1b · the gateway test counts for CREDIT lines only: a debit 'SSL …' bill is matched by S2 to an expense; a credit 'HASSLE TRADERS' is no gateway line", async () => {
    expect(isGatewayLine("HASSLE TRADERS")).toBe(false);
    expect(isGatewayLine("TUSSLE LTD")).toBe(false);
    expect(isGatewayLine("SSL WIRELESS SMS BILL")).toBe(true);
    // a gateway code glued in front of SSL still counts; SSLCOMMERZ counts
    expect(isGatewayLine("TRANSFER(XYZSSL TCSA|INWARD EFT")).toBe(true);
    expect(isGatewayLine("SSLCOMMERZ SETTLEMENT")).toBe(true);
    const exp = await FinancePosting.create({ date: d("2026-11-03"), kind: "EXPENSE", mode: "BANK", amount: 700, expenseHead: "RENT", enteredByUserId: userId });
    row += 1;
    const debitLine = await BankStatementLine.create({
      txnDate: d("2026-11-03"), particulars: "SSL WIRELESS SMS BILL", instrumentNo: "", debit: 700, credit: 0, balance: 100000 + row, rowNo: row,
      importBatch: "b1", importedAt: new Date(), enteredByUserId: userId,
    });
    const hassle = await ledgerLine("2026-11-04", 400, "HASSLE TRADERS");
    const plain = await FinancePosting.create({ date: d("2026-11-04"), kind: "OTHER_INCOME", mode: "BANK", amount: 400, incomeHead: "TUITION_FEE", enteredByUserId: userId });
    expect(await autoMatchRange(d("2026-11-01"), d("2026-11-30"))).toBe(2);
    const dl = (await BankStatementLine.findById(debitLine._id))!;
    expect(dl.matchStatus).toBe("AUTO");
    expect(dl.matchedPostingIds.map(String)).toEqual([id(exp)]);
    expect((await BankStatementLine.findById(hassle._id))!.matchedPostingIds.map(String)).toEqual([id(plain)]);
  });

  test("1c · the batch list filters by month BEFORE the 100-row limit (an old month is still found behind 100 newer batches)", async () => {
    const mk = (i: number, month: string, at: string) => ({ postingId: new Types.ObjectId(), note: `n${i}`, settledAt: d(at), settledByUserId: userId, batchId: new Types.ObjectId(), month });
    await OnlineManualSettlement.insertMany([
      mk(0, "2026-01", "2026-01-20"),
      ...Array.from({ length: 105 }, (_, i) => mk(i + 1, "2026-02", "2026-02-20")),
    ]);
    const jan = await monthSettleBatches("2026-01");
    expect(jan).toHaveLength(1);
    expect(jan[0]).toMatchObject({ month: "2026-01", note: "n0", count: 1 });
    expect(await monthSettleBatches()).toHaveLength(100);
  });

  test("2 · month settle: a pending receipt in the month refuses it (error names the count)", async () => {
    await receipt("2026-04-01", 10);
    await expect(settleOnlineMonthManual("2026-04", "x", ACTOR)).rejects.toThrow(/1 pending/);
  });

  test("3 · a failed round-1 claim stops the later rounds (nothing is claimed on it)", async () => {
    const r1 = await receipt("2026-11-02", 1000);
    const r2 = await receipt("2026-11-10", 500);
    const l1 = await credit("2026-11-03", 1000);
    const l2 = await credit("2026-11-11", 500);
    planMock.mockReturnValueOnce({
      matches: [
        { lineId: id(l1), receiptIds: [id(r1)], feeCents: 0, round: 1 },
        { lineId: id(l2), receiptIds: [id(r2)], feeCents: 0, round: 2 },
      ],
      ambiguous: [],
    });
    const spy = jest.spyOn(BankStatementLine, "updateOne").mockResolvedValueOnce({ matchedCount: 0 } as never); // round-1 claim loses a race
    const res = await autoSettleOnline(ACTOR);
    spy.mockRestore();
    expect(res).toMatchObject({ settled: 0, receiptsSettled: 0 });
    expect((await BankStatementLine.findById(l2._id))!.onlineReceiptIds ?? []).toHaveLength(0);
    expect((await BankStatementLine.findById(l1._id))!.onlineReceiptIds ?? []).toHaveLength(0);
  });

  test("4 · hand settle / settle-to-line / unsettle do not wait for the undecided-list refresh", async () => {
    const r1 = await receipt("2026-11-02", 500);
    const r2 = await receipt("2026-11-02", 300);
    const l = await credit("2026-11-03", 300);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((res) => { release = res; });
    const up = jest.spyOn(OnlineSettleRun, "updateOne").mockImplementation((() => gate.then(() => ({}))) as never);
    try {
      // each call resolves while the refresh is still blocked on `gate`
      await settleOnlineManual(id(r1), "paid", ACTOR);
      await settleOnlineToLine(id(l), [id(r2)], ACTOR);
      expect(await unsettleOnline(id(r1), null, HEAD)).toBe(1);
      expect(up).toHaveBeenCalled();
    } finally {
      release();
      await flushOnlineRefreshesForTest();
      up.mockRestore();
    }
  });

  test("5 · default fee tolerance is 0.5 % (cap 3.5), the default gateway pattern names no bank", async () => {
    const { feeTolerance } = await import("../modules/finance/services/OnlineSettlementService");
    expect(feeTolerance().pct).toBe(0.5);
    process.env.ONLINE_FEE_PCT = "9";
    expect(feeTolerance().pct).toBe(3.5);
    delete process.env.ONLINE_FEE_PCT;
    const { DEFAULT_GATEWAY_PATTERN } = await import("../modules/finance/onlineSettleMatch");
    expect(DEFAULT_GATEWAY_PATTERN).toBe("SSL(?![A-Z])|SSL ?COMMERZ|SOFTWARE ?SHOP|SHURJO|AAMAR ?PAY|PORT ?WALLET|PAYSTATION|PAYMENT ?GATEWAY");
    // 0.6 % over is outside the default tolerance, 0.4 % is inside
    expect(planSettlement([{ id: "L", date: d("2026-11-03"), cents: 99_400 }], [{ id: "a", date: d("2026-11-01"), cents: 100_000 }]).matches).toEqual([]);
    expect(planSettlement([{ id: "L", date: d("2026-11-03"), cents: 99_600 }], [{ id: "a", date: d("2026-11-01"), cents: 100_000 }]).matches).toHaveLength(1);
  });

  test("7 · the stored undecided list drops lines no longer free, and is refreshed after a hand settle; a refresh error is logged, not thrown", async () => {
    await receipt("2026-11-02", 500);
    await receipt("2026-11-02", 500);
    const amb = await credit("2026-11-03", 500); // two equal receipts fit → undecided
    const other = await credit("2026-11-30", 777);
    await autoSettleOnline(ACTOR);
    expect((await ambiguousOnlineLines()).map((a) => a.lineId)).toEqual([id(amb)]);
    // the line gets matched to a plain (non-bridge) posting behind the list's back → no longer free
    const plain = await FinancePosting.create({ date: d("2026-11-03"), kind: "OTHER_INCOME", mode: "BANK", amount: 500, incomeHead: "TUITION_FEE", enteredByUserId: userId });
    await BankStatementLine.updateOne({ _id: amb._id }, { $set: { matchStatus: "MANUAL", matchedPostingIds: [plain._id] } });
    expect(await ambiguousOnlineLines()).toEqual([]);
    await BankStatementLine.updateOne({ _id: amb._id }, { $set: { matchStatus: "UNMATCHED", matchedPostingIds: [] } });
    expect((await ambiguousOnlineLines()).map((a) => a.lineId)).toEqual([id(amb)]);
    // a hand settle refreshes the stored list at once
    const [first] = await FinancePosting.find({ mode: "ONLINE", kind: "FEE_COLLECTION" }).sort({ _id: 1 });
    await settleOnlineManual(id(first), "paid", ACTOR);
    await flushOnlineRefreshesForTest(); // the refresh is fire-and-log: the settle does not wait for it
    const run = await OnlineSettleRun.findOne({ key: "last" }).lean();
    expect(run!.trigger).toBe("CHANGE");
    expect(run!.ambiguous.map((a) => String(a.lineId))).toEqual([]); // one receipt left → the line has ONE fit now, no longer undecided
    void other;
    // a failure in the refresh is logged and swallowed
    const err = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const up = jest.spyOn(OnlineSettleRun, "updateOne").mockRejectedValueOnce(new Error("boom"));
    await expect(refreshOnlineAmbiguousLogged("UPLOAD")).resolves.toBeUndefined();
    expect(err).toHaveBeenCalled();
    up.mockRestore();
    err.mockRestore();
  });

  test("8 · cut-off boundary: a receipt on the cut-off day is NOT before the statements AND is inside the first line's window", async () => {
    expect(isBeforeCutoff(d("2026-11-05"), d("2026-11-05"))).toBe(false);
    expect(isBeforeCutoff(d("2026-11-04"), d("2026-11-05"))).toBe(true);
    const onCutoff = await receipt("2026-11-05", 1000); // first line 2026-11-10 → cut-off 2026-11-05
    const before = await receipt("2026-11-04", 300);
    await credit("2026-11-10", 1000);
    const by = new Map((await onlineReceiptsPage({ pageSize: 50 })).rows.map((r) => [r.postingId, r.state]));
    expect(by.get(id(onCutoff))).toBe("PENDING");
    expect(by.get(id(before))).toBe("BEFORE_STATEMENTS");
    expect(withinSettleWindow(d("2026-11-05"), d("2026-11-10"))).toBe(true); // same rule: day 5 is in, day 4 is out
    expect(withinSettleWindow(d("2026-11-04"), d("2026-11-10"))).toBe(false);
    expect(await autoSettleOnline(ACTOR)).toMatchObject({ settled: 1 }); // the cut-off-day receipt IS matchable
  });

  describe("9 · settledAt is the Dhaka calendar date at UTC midnight", () => {
    const FAKE = ["nextTick", "setImmediate", "setTimeout", "setInterval", "clearTimeout", "clearInterval", "clearImmediate", "queueMicrotask", "performance", "hrtime"] as never;
    afterEach(() => jest.useRealTimers());
    test("23:30 Dhaka on the 5th (17:30 UTC) → the 5th, not the 6th; 00:30 Dhaka on the 6th → the 6th", async () => {
      const r = await receipt("2026-03-01", 100);
      const r2 = await receipt("2026-03-02", 100);
      jest.useFakeTimers({ now: new Date("2026-03-05T17:30:00.000Z"), doNotFake: FAKE });
      await settleOnlineManual(id(r), "late evening", ACTOR);
      jest.setSystemTime(new Date("2026-03-05T18:30:00.000Z")); // 00:30 on the 6th in Dhaka
      await settleOnlineManual(id(r2), "after midnight", ACTOR);
      jest.useRealTimers();
      expect((await OnlineManualSettlement.findOne({ postingId: r._id }).lean())!.settledAt.toISOString()).toBe("2026-03-05T00:00:00.000Z");
      expect((await OnlineManualSettlement.findOne({ postingId: r2._id }).lean())!.settledAt.toISOString()).toBe("2026-03-06T00:00:00.000Z");
    });
  });

  test("10 · planning cost: thousands of receipts × hundreds of lines finish fast and agree with a small hand-check", () => {
    const receipts = Array.from({ length: 3000 }, (_, i) => ({ id: `r${i}`, date: new Date(Date.UTC(2026, 0, 1) + (i % 300) * 86_400_000), cents: 10_000 + i * 7 }));
    const lines = Array.from({ length: 300 }, (_, i) => ({ id: `l${i}`, date: new Date(Date.UTC(2026, 0, 3) + i * 86_400_000), cents: 99_999_999 }));
    const t0 = Date.now();
    const p = planSettlement(lines, receipts);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(p.matches).toEqual([]);
    // a window slice is exact: receipt on day 0, line on day 5 → inside; line on day 6 → outside
    const one = (lineDay: number) => planSettlement([{ id: "L", date: new Date(Date.UTC(2026, 0, 1 + lineDay)), cents: 5_000 }], [{ id: "a", date: d("2026-01-01"), cents: 5_000 }]).matches.length;
    expect([one(0), one(5), one(6)]).toEqual([1, 1, 0]);
  });
});
