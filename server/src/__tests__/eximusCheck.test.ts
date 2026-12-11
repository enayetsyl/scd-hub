/** Finance adoption S6 — the Eximus parallel check on a real in-memory Mongo (synthetic data only). */
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { checkEximus, recordEximusClosings } from "../modules/finance/services/EximusCheckService";
import { dryRun, apply } from "../modules/finance/services/EximusImportService";
import { setOpeningBalance } from "../modules/finance/services/FinanceLedgerService";
import { recordPosting } from "../modules/finance/services/FinanceSnapshotService";
import { recordReconciliation } from "../modules/finance/services/ReconciliationService";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { QardIouEntry } from "../modules/finance/models/QardIouEntry";
import { FinanceImportBatch } from "../modules/finance/models/FinanceImportBatch";
import { ReconciliationEntry } from "../modules/finance/models/ReconciliationEntry";
import { Student } from "../modules/foundation/models/Student";
import { Audit } from "../modules/platform/models/Audit";

let mongo: MongoMemoryServer;
const actor = { userId: new mongoose.Types.ObjectId().toString(), role: "OFFICE" };
const d = (k: string): Date => new Date(`${k}T00:00:00.000Z`);
const SIDECAR = "voucher,id,name\nV-1,SYN-1,Syn One\n";

// Cash, Sylhet Branch; opening 10,000 on 07-12. V-4 = excluded Quran row; V-6 = another branch.
const CASH = [
  '"07-12-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","10,000.00"',
  '"08-12-2026","Tuition FeeFees received","V-1","Sylhet Branch","2,000.00","","12,000.00"',
  '"08-12-2026","RentOffice","V-2","Sylhet Branch","","3,000.00","9,000.00"',
  '"09-12-2026","Tuition Fee","V-3","Sylhet Branch","1,500.00","","10,500.00"',
  '"09-12-2026","Transfer Out to Guardian Quran Study (Syl)","V-4","Sylhet Branch","","700.00","9,800.00"',
  '"10-12-2026","UtilitiesElectric","V-5","Sylhet Branch","","1,200.00","8,600.00"',
  '"10-12-2026","Tuition Fee","V-6","Other Branch","800.00","","9,400.00"',
  '"11-12-2026","Transfer Out to Bank (Syl)","V-7","Sylhet Branch","","1,000.00","8,400.00"',
  '"12-12-2026","Exam Fee","V-8","Sylhet Branch","100.00","","8,500.00"',
].join("\n");

let studentId: string;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await FinancePosting.init();
  await QardIouEntry.init();
  await FinanceImportBatch.init();
  const st = await Student.collection.insertOne({ schoolId: "SYN-1" });
  studentId = String(st.insertedId);

  await setOpeningBalance({ ledger: "CASH", amount: 10000, effectiveDate: d("2026-12-07") }, actor);
  // V-1 + V-2 arrive through the S1 import (window to 08-12) → source EXIMUS.
  const { batch } = await dryRun({ csvText: CASH, fileName: "cash.csv", ledger: "CASH", sidecarText: SIDECAR, to: "2026-12-08" }, actor);
  await apply(String(batch._id), actor);
  // the accountant types the rest into the app: matched (V-8), a day late (V-7), an amount typo (V-5), and one Eximus never had.
  await recordPosting({ date: d("2026-12-12"), kind: "OTHER_INCOME", mode: "CASH", amount: 100, incomeHead: "EXAM_FEE" }, actor);
  await recordPosting({ date: d("2026-12-12"), kind: "TRANSFER", mode: "CASH", amount: 1000, toLedger: "BANK", movementHead: "BANK_DEPOSIT" } as never, actor);
  await recordPosting({ date: d("2026-12-10"), kind: "EXPENSE", mode: "CASH", amount: 1020, expenseHead: "UTILITIES" }, actor);
  await recordPosting({ date: d("2026-12-11"), kind: "EXPENSE", mode: "CASH", amount: 300, expenseHead: "MOBILE_BILLS" }, actor);
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const input = { csvText: CASH, fileName: "cash-dec.csv", ledger: "CASH", sidecarText: SIDECAR, from: "2026-12-08", to: "2026-12-12" };

test("check: exactly the lists and day differences the data has; writes nothing", async () => {
  const before = { p: await FinancePosting.countDocuments(), r: await ReconciliationEntry.countDocuments(), b: await FinanceImportBatch.countDocuments() };
  const r = await checkEximus(input);
  expect(r.counts).toMatchObject({ matched: 4, matchedImported: 2, matchedNextDay: 1, eximusOnly: 2, appOnly: 2, ambiguous: 0, possibleTypos: 1, excludedRows: 1, otherBranchRows: 1 });
  expect(r.eximusOnly.map((e) => e.voucherNo).sort()).toEqual(["V-3", "V-5"]);
  expect(r.appOnly.map((a) => [a.amount, a.head]).sort()).toEqual([[-1020, "EXP:UTILITIES"], [-300, "EXP:MOBILE_BILLS"]]);
  expect(r.possibleTypos[0].eximus.voucherNo).toBe("V-5");
  const byDay = Object.fromEntries(r.days.map((x) => [x.dateKey, x]));
  expect(byDay["2026-12-08"]).toMatchObject({ netDifference: 0, differs: false, eximusClosing: 9000, appClosing: 9000 });
  expect(byDay["2026-12-09"]).toMatchObject({ eximusNet: 1500, excludedNet: -700, netDifference: -1500, differs: true });
  expect(byDay["2026-12-10"]).toMatchObject({ otherBranchesNet: 800, netDifference: 180, differs: true });
  expect(byDay["2026-12-11"]).toMatchObject({ netDifference: 700, differs: true });
  expect(byDay["2026-12-12"]).toMatchObject({ netDifference: -1000, eximusClosing: 8500, appClosing: 6780, knownDifference: 100, closingDifference: -1620 });
  expect(r.totals).toMatchObject({ netDifference: -1620, daysDiffering: 4, excludedNet: -700, otherBranchesNet: 800 });
  expect(r.openingDifference).toBe(0);
  expect(r.canRecord).toBe(true);
  expect(await FinancePosting.countDocuments()).toBe(before.p);
  expect(await ReconciliationEntry.countDocuments()).toBe(before.r);
  expect(await FinanceImportBatch.countDocuments()).toBe(before.b);
});

test("record: Eximus closing lands on each day's entry; a second run writes nothing; a changed figure replaces it", async () => {
  // a manual entry already exists for 10-12 (bank balance + a triple): its other figures must carry forward
  await recordReconciliation({ date: "2026-12-10", bankStatementBalance: 5000, eximusClosing: { CASH: 1, BANK: 2, ONLINE: 3 } }, actor);

  const first = await recordEximusClosings(input, actor);
  expect(first.recorded).toMatchObject({ written: 5, unchanged: 0, replaced: 0 });
  const day12 = await ReconciliationEntry.findOne({ date: new Date("2026-12-12T23:59:59.999Z") });
  expect(day12?.eximusCheck?.CASH).toMatchObject({ closing: 8500, knownDifference: 100, appClosing: 6780, difference: -1620, fileName: "cash-dec.csv" });
  expect(String(day12?.eximusCheck?.CASH?.batchId)).toBe(first.recorded.batchId);
  const day10 = await ReconciliationEntry.findOne({ date: new Date("2026-12-10T23:59:59.999Z") }).sort({ createdAt: -1 });
  expect(day10?.bankStatementBalance).toBe(5000);
  expect(day10?.eximusClosing).toMatchObject({ CASH: 8600 + 800, BANK: 2, ONLINE: 3 });
  expect(await ReconciliationEntry.countDocuments()).toBe(6); // 5 days + the manual one

  const batches = await FinanceImportBatch.countDocuments({ kind: "CHECK" });
  const again = await recordEximusClosings(input, actor);
  expect(again.recorded).toMatchObject({ batchId: null, written: 0, unchanged: 5 });
  expect(await ReconciliationEntry.countDocuments()).toBe(6);
  expect(await FinanceImportBatch.countDocuments({ kind: "CHECK" })).toBe(batches);

  // the accountant fixes the typo in the app (reversal + retype) → the 10-12 app closing moves → the figure is replaced
  const typo = await FinancePosting.findOne({ expenseHead: "UTILITIES" });
  const { reversePosting } = await import("../modules/finance/services/FinanceSnapshotService");
  await reversePosting(String(typo?._id), actor);
  await recordPosting({ date: d("2026-12-10"), kind: "EXPENSE", mode: "CASH", amount: 1200, expenseHead: "UTILITIES" }, actor);
  const r3 = await recordEximusClosings({ ...input, from: "2026-12-10", to: "2026-12-10" }, actor);
  expect(r3.recorded).toMatchObject({ written: 1, replaced: 1 });
  expect(r3.result.eximusOnly.map((e) => e.voucherNo)).toEqual([]); // typo fixed → V-5 now matched (the reversal pair is ignored)
  const latest = await ReconciliationEntry.findOne({ date: new Date("2026-12-10T23:59:59.999Z") }).sort({ createdAt: -1 });
  expect(latest?.eximusCheck?.CASH).toMatchObject({ closing: 9400, knownDifference: 100, appClosing: 7800, difference: -1500 });
  expect(await Audit.countDocuments({ eventKind: "FINANCE_EXIMUS_CHECK_RECORDED" })).toBe(6);
  expect(await Audit.countDocuments({ eventKind: "FINANCE_EXIMUS_CHECK_RECORDED", "meta.replaced": true })).toBe(1);
});

test("Qard/IOU ledgers compare but cannot be recorded", async () => {
  const q = ['"07-12-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","0.00"', '"08-12-2026","Qard givenx","Q-1","Sylhet Branch","200.00","","200.00"'].join("\n");
  await expect(recordEximusClosings({ csvText: q, fileName: "q.csv", ledger: "QARD_CONTROL" }, actor)).rejects.toThrow();
  const r = await checkEximus({ csvText: q, fileName: "q.csv", ledger: "QARD_CONTROL" });
  expect(r.canRecord).toBe(false);
  expect(r.counts.eximusOnly).toBe(1);
});

test("a file without an opening row is refused", async () => {
  await expect(checkEximus({ csvText: '"08-12-2026","Tuition Fee","V","Sylhet Branch","1","","1"', fileName: "x.csv", ledger: "CASH" })).rejects.toThrow();
});
