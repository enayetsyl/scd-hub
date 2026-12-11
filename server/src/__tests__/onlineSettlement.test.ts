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
import { planSettlement, withinSettleWindow } from "../modules/finance/onlineSettleMatch";
import {
  autoSettleOnline,
  ambiguousOnlineLines,
  onlineReceiptsPage,
  onlineTotals,
  settleOnlineManual,
  settleOnlineToLine,
  unsettleOnline,
} from "../modules/finance/services/OnlineSettlementService";
import { autoMatchRange, setManualMatch, setLineIgnored } from "../modules/finance/services/BankStatementService";
import { reversePosting } from "../modules/finance/services/FinanceSnapshotService";
import { ledgerBalanceAsOf, type FinanceActor } from "../modules/finance/services/FinanceLedgerService";

let mongo: MongoMemoryServer;
const userId = new Types.ObjectId();
const ACTOR: FinanceActor = { userId: userId.toString(), role: "OFFICE" };
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await BankStatementLine.init();
  await FinancePosting.init();
  await OnlineManualSettlement.init();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([BankStatementLine.deleteMany({}), FinancePosting.deleteMany({}), OnlineManualSettlement.deleteMany({})]);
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
    txnDate: d(date), particulars: "GATEWAY CREDIT", instrumentNo: "", debit: 0, credit: amount, balance: 100000 + row, rowNo: row,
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
    const ok = planSettlement([{ id: "L", date: d("2026-11-03"), cents: 98_500 }], [R("a", "2026-11-01", 100_000)]);
    expect(ok.matches).toEqual([{ lineId: "L", receiptIds: ["a"], feeCents: 1_500 }]);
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
    await reversePosting(id(reversedR), ACTOR);
    // another branch's online money never appears
    await FinancePosting.create({ date: d("2026-11-02"), kind: "FEE_COLLECTION", mode: "ONLINE", amount: 999, feeLines: [{ head: "TUITION", amount: 999 }], enteredByUserId: userId, source: { system: "EXIMUS", ledger: "ONLINE", branch: "Mohammadpur Branch", voucherNo: "X1", lineNo: 1, dateKey: "2026-11-02" } });
    const lBatch = await credit("2026-11-05", 4925); // 5000 − 75 fee (1.5 %)
    const lSingle = await credit("2026-11-07", 3290); // 3333 − 43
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
      expect(row.batchFee).toBe(75);
      expect(row.batchSize).toBe(4);
      expect(row.schoolId).toMatch(/^S1/);
    }
    expect(by.get(id(s.single))!.state).toBe("SETTLED");
    expect(by.get(id(s.single))!.batchFee).toBe(43);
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
    await reversePosting(id(s.batch[1]), ACTOR);
    const line = (await BankStatementLine.findById(s.lBatch._id))!;
    expect(line.onlineReceiptIds ?? []).toHaveLength(0);
    expect(line.matchStatus).toBe("UNMATCHED");
    expect(line.note).toMatch(/reversed/);
    const rows = (await onlineReceiptsPage({ pageSize: 100 })).rows;
    expect(rows.filter((r) => r.state === "PENDING").map((r) => r.amount).sort((a, b) => a - b)).toEqual([400, 500, 800, 800, 1000, 1234, 1500]);
    expect(await autoSettleOnline(ACTOR)).toMatchObject({ settled: 0 });

    // unsettle of the single's receipt releases its line
    expect(await unsettleOnline(id(s.single), null, ACTOR)).toBe(1);
    expect((await BankStatementLine.findById(s.lSingle._id))!.matchStatus).toBe("UNMATCHED");
    await expect(unsettleOnline(id(s.single), null, ACTOR)).rejects.toThrow();
  });

  test("a hand settlement is removed on reversal; manual settle needs a note and one writer wins", async () => {
    const s = await seed();
    await expect(settleOnlineManual(id(s.manual), "  ", ACTOR)).rejects.toThrow(/note/i);
    await settleOnlineManual(id(s.manual), "ok", ACTOR);
    await expect(settleOnlineManual(id(s.manual), "again", ACTOR)).rejects.toThrow();
    await reversePosting(id(s.manual), ACTOR);
    expect(await OnlineManualSettlement.countDocuments()).toBe(0);
    await autoSettleOnline(ACTOR);
    await expect(settleOnlineManual(id(s.single), "x", ACTOR)).rejects.toThrow(/already settled/i); // bank line holds it
  });
});

describe("one claim model with the bank statement (S2)", () => {
  test("a line S2 matched to a plain BANK posting is not free for S3; a line S3 holds is skipped by S2 and refuses a plain BANK match", async () => {
    const r = await receipt("2026-11-02", 1000);
    const l = await credit("2026-11-03", 1000);
    const bankPost = await FinancePosting.create({ date: d("2026-11-03"), kind: "OTHER_INCOME", mode: "BANK", amount: 1000, incomeHead: "TUITION_FEE", enteredByUserId: userId });
    expect(await autoMatchRange(d("2026-11-01"), d("2026-11-30"))).toBe(1); // S2 takes it
    expect((await BankStatementLine.findById(l._id))!.matchStatus).toBe("AUTO");
    expect(await autoSettleOnline(ACTOR)).toMatchObject({ settled: 0 });
    await expect(settleOnlineToLine(id(l), [id(r)], ACTOR)).rejects.toThrow(/not free/i);

    // release S2, let S3 take the line
    await setManualMatch(id(l), [], ACTOR);
    expect(await autoSettleOnline(ACTOR)).toMatchObject({ settled: 1 });
    const held = (await BankStatementLine.findById(l._id))!;
    expect(held.matchStatus).toBe("ONLINE");
    expect(await autoMatchRange(d("2026-11-01"), d("2026-11-30"))).toBe(0); // S2 skips it
    await expect(setManualMatch(id(l), [id(bankPost)], ACTOR)).rejects.toThrow();
    await expect(setLineIgnored(id(l), true, ACTOR)).rejects.toThrow();
    // a receipt can only be held by one line: a second line cannot take it
    const l2 = await credit("2026-11-04", 1000);
    await expect(settleOnlineToLine(id(l2), [id(r)], ACTOR)).rejects.toThrow();
  });

  test("the ONLINE→BANK transfer is the bridge: the line carries both, reversing the transfer releases everything", async () => {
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

    await reversePosting(id(transfer), ACTOR);
    const after = (await BankStatementLine.findById(l._id))!;
    expect(after.matchStatus).toBe("UNMATCHED");
    expect(after.onlineReceiptIds ?? []).toHaveLength(0);
    expect((await onlineTotals()).pendingTotal).toBe(1000);
  });
});
