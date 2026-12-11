/** Finance adoption S1 — EximusImportService on a real in-memory Mongo (synthetic data only). */
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { dryRun, apply, batchesPage, linkImportedStudents } from "../modules/finance/services/EximusImportService";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { QardIouEntry } from "../modules/finance/models/QardIouEntry";
import { LedgerOpeningBalance } from "../modules/finance/models/LedgerOpeningBalance";
import { FinanceImportBatch } from "../modules/finance/models/FinanceImportBatch";
import { Student } from "../modules/foundation/models/Student";
import { ledgerBalanceAsOf } from "../modules/finance/services/FinanceLedgerService";
import { SYN_CSV } from "./eximusFixture";

let mongo: MongoMemoryServer;
const actor = { userId: new mongoose.Types.ObjectId().toString(), role: "OFFICE" };
const SIDECAR = "voucher,id,name\nV-1001,SYN-1,Syn One\nV-1004,SYN-2,Syn Two\n";
const single = SYN_CSV.replace('"Other Branch"', '"Sylhet Branch"'); // single-branch variant (opening is then ours)

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await FinancePosting.init();
  await QardIouEntry.init();
  await FinanceImportBatch.init();
  await Student.collection.insertOne({ schoolId: "SYN-1" });
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

test("dry run writes no posting; reports unmapped (zakat), skipped, opening, chain and footer", async () => {
  const { report, batch } = await dryRun({ csvText: SYN_CSV, fileName: "syn.csv", ledger: "CASH", sidecarText: SIDECAR }, actor);
  expect(await FinancePosting.countDocuments()).toBe(0);
  expect(report).toMatchObject({ new: 6, duplicate: 0, unmapped: 2, skipped: 1, rowsSelected: 9, studentNotLinked: 0 });
  expect(report.unmappedHeads.map((h) => h.head).sort()).toEqual(["Mystery HeadSomething", "Zakat"]);
  expect(report.closingCheck).toMatchObject({ chainOk: true, fileClosing: 9500, footerCheck: { depositMatches: true, withdrawalMatches: true, closingMatches: true } });
  expect(report.openingBalance).toMatchObject({ amount: 10000, willWrite: false }); // mixed-branch file
  expect(batch.status).toBe("DRY_RUN");
});

test("apply: fee keeps its fee head with source.student; links when on roster; transfers carry the right movement head; idempotent", async () => {
  const { batch } = await dryRun({ csvText: single, fileName: "syn.csv", ledger: "CASH", sidecarText: SIDECAR }, actor);
  const r = await apply(batch._id.toString(), actor);
  expect(r.written).toBe(7); // 1001 x2, 1002, 1004, 1005, 1007, 1009
  expect(r.openingWritten).toBe(true);
  const fee = await FinancePosting.findOne({ "source.voucherNo": "V-1001", "source.lineNo": 1 }).lean();
  expect(fee).toMatchObject({ kind: "FEE_COLLECTION", amount: 2500, mode: "CASH", feeLines: [{ head: "TUITION", amount: 2500 }] });
  expect(fee?.studentId).toBeTruthy();
  expect(fee?.source).toMatchObject({ system: "EXIMUS", ledger: "CASH", branch: "Sylhet Branch", student: { schoolId: "SYN-1", name: "Syn One" } });
  const unlinked = await FinancePosting.findOne({ "source.voucherNo": "V-1004" }).lean();
  expect(unlinked?.studentId).toBeNull();
  expect(unlinked?.source?.student).toMatchObject({ schoolId: "SYN-2", name: "Syn Two" });
  expect(unlinked?.kind).toBe("FEE_COLLECTION");
  expect(await FinancePosting.findOne({ "source.voucherNo": "V-1005" }).lean()).toMatchObject({ kind: "TRANSFER", mode: "CASH", toLedger: "BANK", movementHead: "BANK_DEPOSIT" });
  expect(await FinancePosting.findOne({ "source.voucherNo": "V-1007" }).lean()).toMatchObject({ kind: "TRANSFER", mode: "BANK", toLedger: "CASH", movementHead: "BANK_WITHDRAWAL" });
  expect(await FinancePosting.findOne({ "source.voucherNo": "V-1009" }).lean()).toMatchObject({ kind: "OTHER_INCOME", incomeHead: "EXAM_FEE" });
  // CASH: 10000 +2500 −3000 +500 −1000 +50 +400(withdrawn from bank) +30 = 9480; bank→cash row is a Cash IN, IOU/zakat/mystery not posted
  expect(await ledgerBalanceAsOf("CASH", new Date("2026-01-31T00:00:00+06:00"))).toBe(9480);
  expect(await ledgerBalanceAsOf("BANK", new Date("2026-01-31T00:00:00+06:00"))).toBe(1000 - 400);

  const again = await dryRun({ csvText: single, fileName: "syn.csv", ledger: "CASH", sidecarText: SIDECAR }, actor);
  expect(again.report).toMatchObject({ new: 0, duplicate: 7 });
  const r2 = await apply(again.batch._id.toString(), actor);
  expect(r2.written).toBe(0);
  expect(r2.openingWritten).toBe(false);
  expect(await FinancePosting.countDocuments()).toBe(7);
  expect(await LedgerOpeningBalance.countDocuments({ ledger: "CASH" })).toBe(1);
  await expect(apply(batch._id.toString(), actor)).rejects.toThrow();
});

test("same voucher number in another ledger is a different row (key includes ledger)", async () => {
  const bank = '"01-01-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","0.00"\n"02-01-2026","Tuition Fee","V-1001","Sylhet Branch","800.00","","800.00"';
  const { batch, report } = await dryRun({ csvText: bank, fileName: "bank.csv", ledger: "BANK", sidecarText: SIDECAR }, actor);
  expect(report).toMatchObject({ new: 1, duplicate: 0 });
  expect((await apply(batch._id.toString(), actor)).written).toBe(1);
  expect(await FinancePosting.countDocuments({ "source.voucherNo": "V-1001" })).toBe(3);
});

test("the unique index refuses the same EXIMUS ledger/voucher line twice; APP rows are unaffected", async () => {
  await expect(
    FinancePosting.create({ date: new Date(), kind: "OTHER_INCOME", mode: "CASH", amount: 1, incomeHead: "OTHER", enteredByUserId: actor.userId, source: { system: "EXIMUS", ledger: "CASH", voucherNo: "V-1002", lineNo: 1 } }),
  ).rejects.toThrow(/duplicate key|E11000/);
  const a = await FinancePosting.create({ date: new Date(), kind: "OTHER_INCOME", mode: "CASH", amount: 1, incomeHead: "OTHER", enteredByUserId: actor.userId });
  const b = await FinancePosting.create({ date: new Date(), kind: "OTHER_INCOME", mode: "CASH", amount: 1, incomeHead: "OTHER", enteredByUserId: actor.userId });
  expect(a.source?.system).toBe("APP");
  await FinancePosting.deleteMany({ _id: { $in: [a._id, b._id] } });
});

test("linkImportedStudents sets studentId only where null and the id matches; nothing else changes", async () => {
  const before = await FinancePosting.findOne({ "source.voucherNo": "V-1004" }).lean(); // SYN-2 not on roster yet
  expect(await linkImportedStudents(null, actor)).toBe(0);
  await Student.collection.insertOne({ schoolId: "SYN-2" });
  const sid = await Student.findOne({ schoolId: "SYN-2" }).lean();
  expect(await linkImportedStudents("SYN-1", actor)).toBe(0); // already linked
  expect(await linkImportedStudents(null, actor)).toBe(1); // V-1004 now has a roster match
  const after = await FinancePosting.findOne({ "source.voucherNo": "V-1004" }).lean();
  expect(String(after?.studentId)).toBe(String(sid?._id));
  expect({ ...after, studentId: null, updatedAt: null }).toEqual({ ...before, studentId: null, updatedAt: null });
  expect(await linkImportedStudents(null, actor)).toBe(0); // idempotent
});

test("a date window imports only that window", async () => {
  const { report } = await dryRun({ csvText: single, fileName: "w.csv", ledger: "ONLINE", sidecarText: SIDECAR, to: "2026-01-02" }, actor);
  expect(report.rowsSelected).toBe(2);
  expect(report.outOfRange).toBe(8);
});

test("Qard/IOU ledger: dry run reports, apply refuses (S4); bad input is a readable error", async () => {
  const { batch, report } = await dryRun({ csvText: single, fileName: "q.csv", ledger: "QARD_CONTROL" }, actor);
  expect(report.new).toBe(0);
  await expect(apply(batch._id.toString(), actor)).rejects.toThrow(/S4/);
  await expect(dryRun({ csvText: "", fileName: "x.csv", ledger: "CASH" }, actor)).rejects.toThrow();
  await expect(dryRun({ csvText: single, fileName: "x.csv", ledger: "NOPE" }, actor)).rejects.toThrow();
  await expect(apply("not-an-id", actor)).rejects.toThrow();
});

test("batches are paged, newest first, without the raw upload", async () => {
  const page = await batchesPage({ page: 1, pageSize: 2 });
  expect(page.total).toBeGreaterThanOrEqual(4);
  expect(page.rows).toHaveLength(2);
  expect((page.rows[0] as unknown as { csvText?: string }).csvText).toBeUndefined();
});
