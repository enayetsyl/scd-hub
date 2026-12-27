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
import { EximusDayCheck } from "../modules/finance/models/EximusDayCheck";
import { LedgerOpeningBalance } from "../modules/finance/models/LedgerOpeningBalance";
import { unreconciledDays, mostRecentReconciliation } from "../modules/finance/services/ReconciliationService";
import { Student } from "../modules/foundation/models/Student";
import { Audit } from "../modules/platform/models/Audit";

let mongo: MongoMemoryServer;
// Applying an import is the Principal's (27 Dec 2026).
const actor = { userId: new mongoose.Types.ObjectId().toString(), role: "PRINCIPAL" };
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
  // a one-day window later in the period shows the SAME closing difference for that day as the full window
  const narrow = await checkEximus({ ...input, from: "2026-12-12", to: "2026-12-12" });
  expect(narrow.days[0]).toMatchObject({ dateKey: "2026-12-12", closingDifference: -1620 });
  expect(r.canRecord).toBe(true);
  expect(await FinancePosting.countDocuments()).toBe(before.p);
  expect(await ReconciliationEntry.countDocuments()).toBe(before.r);
  expect(await FinanceImportBatch.countDocuments()).toBe(before.b);
});

test("record: figures go to their own collection, never to the reconciliation history; a re-run writes nothing; the figure changing is 'replaced'", async () => {
  // a real manual entry exists for 10-12 (bank balance): it must stay exactly as it is
  await recordReconciliation({ date: "2026-12-10", bankStatementBalance: 5000 }, actor);
  const entriesBefore = await ReconciliationEntry.countDocuments();
  const lastBefore = await mostRecentReconciliation();

  const first = await recordEximusClosings(input, actor);
  expect(first.recorded).toMatchObject({ written: 5, unchanged: 0, replaced: 0 });
  expect(await ReconciliationEntry.countDocuments()).toBe(entriesBefore); // nothing appended
  expect(String((await mostRecentReconciliation())?._id)).toBe(String(lastBefore?._id));
  expect(await unreconciledDays("2026-12-08", "2026-12-12")).toEqual(["2026-12-08", "2026-12-11", "2026-12-12"]); // still not "reconciled"
  const day12 = await EximusDayCheck.findOne({ dateKey: "2026-12-12", ledger: "CASH" });
  expect(day12).toMatchObject({ eximusClosing: 8500, knownDifference: 100, adjustedClosing: 8400, appClosing: 6780, difference: -1620, fileName: "cash-dec.csv" });
  expect(String(day12?.batchId)).toBe(first.recorded.batchId);
  expect(await EximusDayCheck.countDocuments()).toBe(5);

  const batches = await FinanceImportBatch.countDocuments({ kind: "CHECK" });
  const again = await recordEximusClosings(input, actor);
  expect(again.recorded).toMatchObject({ batchId: null, written: 0, unchanged: 5 });
  expect(await EximusDayCheck.countDocuments()).toBe(5);
  expect(await FinanceImportBatch.countDocuments({ kind: "CHECK" })).toBe(batches);

  // the accountant fixes the typo in the app → the app closing moves, the Eximus figure does NOT → refreshed, not "replaced"
  const typo = await FinancePosting.findOne({ expenseHead: "UTILITIES" });
  const { reversePosting } = await import("../modules/finance/services/FinanceSnapshotService");
  await reversePosting(String(typo?._id), { ...actor, role: "PRINCIPAL" });
  await recordPosting({ date: d("2026-12-10"), kind: "EXPENSE", mode: "CASH", amount: 1200, expenseHead: "UTILITIES" }, actor);
  const r3 = await recordEximusClosings({ ...input, from: "2026-12-10", to: "2026-12-10" }, actor);
  expect(r3.recorded).toMatchObject({ written: 1, replaced: 0 });
  expect(r3.result.eximusOnly.map((e) => e.voucherNo)).toEqual([]);
  expect(await EximusDayCheck.countDocuments()).toBe(5); // latest wins: same row, not a new one
  expect(await EximusDayCheck.findOne({ dateKey: "2026-12-10", ledger: "CASH" }).lean()).toMatchObject({ eximusClosing: 9400, knownDifference: 100, appClosing: 7800, adjustedClosing: 9300, difference: -1500, openingGap: 0 }); // V-3 (1,500) is still missing in the app: a narrower re-upload must NOT turn it into 0
  expect(r3.result.openingDifference).toBe(0);
  expect(r3.result.days[0].closingDifference).toBe(-1500);
  expect(await Audit.countDocuments({ eventKind: "FINANCE_EXIMUS_CHECK_RECORDED" })).toBe(6);
  expect(await Audit.countDocuments({ eventKind: "FINANCE_EXIMUS_CHECK_RECORDED", "meta.replaced": true })).toBe(0);

  // Eximus itself now shows another closing for that day (a corrected export) → the figure is replaced + audited
  const changed = CASH.replace('"9,400.00"', '"9,500.00"');
  const r4 = await recordEximusClosings({ ...input, csvText: changed, from: "2026-12-10", to: "2026-12-10" }, actor);
  expect(r4.recorded).toMatchObject({ written: 1, replaced: 1 });
  expect(await Audit.countDocuments({ eventKind: "FINANCE_EXIMUS_CHECK_RECORDED", "meta.replaced": true })).toBe(1);
});

test("known differences: an Online file with an excluded Quran row and an other-branch row records difference 0", async () => {
  const csv = [
    '"07-12-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","0.00"',
    '"13-12-2026","Exam Fee","K-1","Sylhet Branch","100.00","","100.00"',
    '"13-12-2026","Transfer Out to Guardian Quran Study (Syl)","K-2","Sylhet Branch","","50.00","50.00"',
    '"13-12-2026","Tuition Fee","K-3","Other Branch","70.00","","120.00"',
  ].join("\n");
  // the app holds only the Exam Fee; the Quran row (excluded) and the other branch's row are known differences
  await recordPosting({ date: d("2026-12-13"), kind: "OTHER_INCOME", mode: "ONLINE", amount: 100, incomeHead: "EXAM_FEE" }, actor);
  const args = { csvText: csv, fileName: "online.csv", ledger: "ONLINE", from: "2026-12-07", to: "2026-12-13" };
  const cur = await checkEximus(args);
  const day = cur.days.find((x) => x.dateKey === "2026-12-13");
  expect(day).toMatchObject({ eximusClosing: 120, knownDifference: 20, adjustedClosing: 100, appClosing: 100, closingDifference: 0, netDifference: 0 });
  expect(cur.openingDifference).toBe(0);
  expect(cur.counts).toMatchObject({ excludedRows: 1, otherBranchRows: 1, eximusOnly: 0, appOnly: 0 });
  await recordEximusClosings(args, actor);
  expect(await EximusDayCheck.findOne({ dateKey: "2026-12-13", ledger: "ONLINE" })).toMatchObject({ difference: 0, knownDifference: 20, eximusClosing: 120, adjustedClosing: 100 });
});

test("the opening gap (other branches' share of the file's opening) is shown once and left out of the recorded difference", async () => {
  // file opening 12,000 (all branches); the app held 100 on Online before → gap −11,900 before this period
  const csv = [
    '"01-03-2027","Opening Balance","Voucher","Branch","Deposit","Withdrawal","12,000.00"',
    '"02-03-2027","Exam Fee","G-1","Sylhet Branch","40.00","","12,040.00"',
  ].join("\n");
  await recordPosting({ date: d("2027-03-02"), kind: "OTHER_INCOME", mode: "ONLINE", amount: 40, incomeHead: "EXAM_FEE" }, actor);
  const args = { csvText: csv, fileName: "gap.csv", ledger: "ONLINE", from: "2027-03-02", to: "2027-03-02" };
  const r = await checkEximus(args);
  expect(r.openingDifference).toBe(-11900);
  expect(r.days[0]).toMatchObject({ netDifference: 0, closingDifference: 0 });
  await recordEximusClosings(args, actor);
  expect(await EximusDayCheck.findOne({ dateKey: "2027-03-02", ledger: "ONLINE" })).toMatchObject({ difference: 0, eximusClosing: 12040, adjustedClosing: 140, appClosing: 140, openingGap: -11900 });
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

test("opening day: the file's opening figure is the balance BEFORE that day's rows (the day's own rows are not absorbed into the gap)", async () => {
  // Clear BANK ledger data to make this test independent
  await FinancePosting.deleteMany({ $or: [{ mode: "BANK" }, { toLedger: "BANK" }] });
  await LedgerOpeningBalance.deleteMany({ ledger: "BANK" });
  await EximusDayCheck.deleteMany({ ledger: "BANK" });
  await FinanceImportBatch.deleteMany({ ledger: "BANK", kind: "CHECK" });

  const csv = [
    '"01-05-2027","Opening Balance","Voucher","Branch","Deposit","Withdrawal","50,000.00"',
    '"01-05-2027","Exam Fee","O-1","Sylhet Branch","2,000.00","","52,000.00"',
  ].join("\n");
  // the app's own opening is declared so that its balance at the start of 01-05 is 50,000, and it holds the Exam Fee
  const { setOpeningBalance: declare } = await import("../modules/finance/services/FinanceLedgerService");
  await declare({ ledger: "BANK", amount: 50000, effectiveDate: d("2027-05-01") }, actor);
  await recordPosting({ date: d("2027-05-01"), kind: "OTHER_INCOME", mode: "BANK", amount: 2000, incomeHead: "EXAM_FEE" }, actor);
  const args = { csvText: csv, fileName: "open.csv", ledger: "BANK", from: "2027-05-01", to: "2027-05-01" };
  const ok = await checkEximus(args);
  expect(ok.openingDifference).toBe(0);
  expect(ok.days[0]).toMatchObject({ netDifference: 0, closingDifference: 0 });
  // the SAME file with a row the app does not hold (a real missing entry on the opening day) shows as −amount, not absorbed
  const missing = csv + '\n"01-05-2027","Exam Fee","O-2","Sylhet Branch","300.00","","52,300.00"';
  const bad = await checkEximus({ ...args, csvText: missing });
  expect(bad.openingDifference).toBe(0);
  expect(bad.days[0]).toMatchObject({ netDifference: -300, closingDifference: -300 });
});

test("the app's own opening takes effect later than the file's opening date: the gap is measured from the later day", async () => {
  // Clear ONLINE ledger data to make this test independent
  await FinancePosting.deleteMany({ mode: "ONLINE" });
  await LedgerOpeningBalance.deleteMany({ ledger: "ONLINE" });
  await EximusDayCheck.deleteMany({ ledger: "ONLINE" });
  await FinanceImportBatch.deleteMany({ ledger: "ONLINE", kind: "CHECK" });

  const csv = [
    '"01-07-2027","Opening Balance","Voucher","Branch","Deposit","Withdrawal","10,000.00"',
    '"03-07-2027","Exam Fee","L-1","Sylhet Branch","100.00","","10,100.00"',
  ].join("\n");
  const { setOpeningBalance: declare } = await import("../modules/finance/services/FinanceLedgerService");
  // App declares opening of 10,500 on 03-07, plus a prior posting of 140 on 01-07 (before the declaration)
  // The app's balance at start of 03-07 = 10,500 + 140 = 10,640 vs file's 10,000 → gap 640
  await declare({ ledger: "ONLINE", amount: 10500, effectiveDate: d("2027-07-03") }, actor);
  await recordPosting({ date: d("2027-07-01"), kind: "OTHER_INCOME", mode: "ONLINE", amount: 140, incomeHead: "OTHER" }, actor);
  await recordPosting({ date: d("2027-07-03"), kind: "OTHER_INCOME", mode: "ONLINE", amount: 100, incomeHead: "EXAM_FEE" }, actor);
  const r = await checkEximus({ csvText: csv, fileName: "later.csv", ledger: "ONLINE", from: "2027-07-03", to: "2027-07-03" });
  expect(r.openingDifference).toBe(640);
  expect(r.days[0]).toMatchObject({ netDifference: 0, closingDifference: 0 });
});

test("days before the app's opening declaration (gapKey) produce no closing row in recording; later days record 0 difference", async () => {
  // Clear CASH ledger data for the date range this test uses (2027-07-01 to 2027-07-05)
  // to make this test independent of beforeAll and other tests
  await FinancePosting.deleteMany({ mode: "CASH", date: { $gte: d("2027-07-01"), $lte: d("2027-07-05") } });
  // beforeAll declared a CASH opening on 2026-12-07; the gap uses the EARLIEST declaration, so remove them all here
  // (this is the last test in the file) and declare only 05-07 below.
  await LedgerOpeningBalance.deleteMany({ ledger: "CASH" });
  await EximusDayCheck.deleteMany({ ledger: "CASH", dateKey: { $gte: "2027-07-01", $lte: "2027-07-05" } });
  await FinanceImportBatch.deleteMany({ ledger: "CASH", kind: "CHECK", from: { $gte: "2027-07-01" }, to: { $lte: "2027-07-05" } });

  // Eximus file opens 01-07, app declares opening on 05-07 → gapKey = 05-07
  // App has postings on 01-07, 03-07, 04-07 (before gapKey) and 05-07 (on gapKey)
  // The days before gapKey should not get EximusDayCheck rows recorded
  const csv = [
    '"01-07-2027","Opening Balance","Voucher","Branch","Deposit","Withdrawal","10,000.00"',
    '"01-07-2027","Tuition Fee","G-1","Sylhet Branch","500.00","","10,500.00"',
    '"03-07-2027","Exam Fee","G-2","Sylhet Branch","200.00","","10,700.00"',
    '"04-07-2027","Transport","G-3","Sylhet Branch","","300.00","10,400.00"',
    '"05-07-2027","Exam Fee","G-4","Sylhet Branch","100.00","","10,500.00"',
  ].join("\n");
  const { setOpeningBalance: declare } = await import("../modules/finance/services/FinanceLedgerService");
  await declare({ ledger: "CASH", amount: 10000, effectiveDate: d("2027-07-05") }, actor);
  // Postings before gapKey (01, 03, 04 July) — these should not produce closing rows
  // Use OTHER_INCOME/EXPENSE instead of FEE_COLLECTION (which requires studentId)
  await recordPosting({ date: d("2027-07-01"), kind: "OTHER_INCOME", mode: "CASH", amount: 500, incomeHead: "OTHER" }, actor);
  await recordPosting({ date: d("2027-07-03"), kind: "OTHER_INCOME", mode: "CASH", amount: 200, incomeHead: "EXAM_FEE" }, actor);
  await recordPosting({ date: d("2027-07-04"), kind: "EXPENSE", mode: "CASH", amount: 300, expenseHead: "TRANSPORT" }, actor);
  // Posting on gapKey (05 July) — this should produce a closing row with 0 difference
  await recordPosting({ date: d("2027-07-05"), kind: "OTHER_INCOME", mode: "CASH", amount: 100, incomeHead: "EXAM_FEE" }, actor);
  const args = { csvText: csv, fileName: "gapkey.csv", ledger: "CASH", from: "2027-07-01", to: "2027-07-05" };
  const recorded = await recordEximusClosings(args, actor);
  // Only days from gapKey (05-07) onwards should be recorded
  const checks = await EximusDayCheck.find({ ledger: "CASH", dateKey: { $gte: "2027-07-01", $lte: "2027-07-05" } }).lean();
  expect(checks.length).toBe(1);
  expect(checks[0].dateKey).toBe("2027-07-05");
  expect(checks[0].difference).toBe(0);
  // The check result still shows all active days with netDifference
  const checkResult = recorded.result;
  const dayKeys = checkResult.days.map((d) => d.dateKey).sort();
  expect(dayKeys).toEqual(["2027-07-01", "2027-07-03", "2027-07-04", "2027-07-05"]);
  // Days before gapKey have netDifference but closingDifference is not adjusted (raw)
  // Day on gapKey has closingDifference = 0 after adjustment
  const day05 = checkResult.days.find((d) => d.dateKey === "2027-07-05");
  expect(day05?.closingDifference).toBe(0);
});

test("an exam fee typed as a student's fee matches the Eximus exam fee income row", async () => {
  await recordPosting({ date: d("2026-12-13"), kind: "FEE_COLLECTION", mode: "CASH", studentId, feeLines: [{ head: "EXAM_FEE", amount: 250 }] }, actor);
  const csvText = `${CASH}\n"13-12-2026","Exam Fee","V-9","Sylhet Branch","250.00","","8,750.00"`;
  const r = await checkEximus({ ...input, csvText, from: "2026-12-13", to: "2026-12-13" });
  expect(r.eximusOnly.filter((e) => e.voucherNo === "V-9")).toEqual([]);
  expect(r.appOnly.filter((a) => a.amount === 250)).toEqual([]);
});
