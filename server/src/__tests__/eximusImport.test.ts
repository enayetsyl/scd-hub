/** Finance adoption S1 — EximusImportService on a real in-memory Mongo (synthetic data only). */
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { dryRun, apply, previewImport, batchesPage, linkImportedStudents } from "../modules/finance/services/EximusImportService";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { QardIouEntry } from "../modules/finance/models/QardIouEntry";
import { LedgerOpeningBalance } from "../modules/finance/models/LedgerOpeningBalance";
import { FinanceImportBatch } from "../modules/finance/models/FinanceImportBatch";
import { Student } from "../modules/foundation/models/Student";
import { ledgerBalanceAsOf } from "../modules/finance/services/FinanceLedgerService";
import { reversePosting, dailySnapshot } from "../modules/finance/services/FinanceSnapshotService";
import { recordReconciliation } from "../modules/finance/services/ReconciliationService";
import { SYN_CSV } from "./eximusFixture";

let mongo: MongoMemoryServer;
// Applying an import is the Principal's (27 Dec 2026).
const actor = { userId: new mongoose.Types.ObjectId().toString(), role: "PRINCIPAL" };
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

test("dry run writes no posting; reports unmapped, zakat pass-through, skipped, opening, chain and footer", async () => {
  const { report, batch } = await dryRun({ csvText: SYN_CSV, fileName: "syn.csv", ledger: "CASH", sidecarText: SIDECAR }, actor);
  expect(await FinancePosting.countDocuments()).toBe(0);
  expect(report).toMatchObject({ new: 7, duplicate: 0, unmapped: 1, skipped: 1, rowsSelected: 9, studentNotLinked: 0 });
  expect(report.unmappedHeads.map((h) => h.head).sort()).toEqual(["Mystery HeadSomething"]);
  expect(report.closingCheck).toMatchObject({ chainOk: true, fileClosing: 9500, footerCheck: { depositMatches: true, withdrawalMatches: true, closingMatches: true } });
  expect(report.openingBalance).toMatchObject({ amount: 10000, willWrite: false }); // mixed-branch file
  expect(batch.status).toBe("DRY_RUN");
});

test("apply: fee keeps its fee head with source.student; links when on roster; transfers carry the right movement head; idempotent", async () => {
  const { batch } = await dryRun({ csvText: single, fileName: "syn.csv", ledger: "CASH", sidecarText: SIDECAR }, actor);
  const r = await apply(batch._id.toString(), actor);
  expect(r.written).toBe(8); // 1001 x2, 1002, 1004, 1005, 1007, 1008 (zakat), 1009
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
  // CASH: 10000 +2500 −3000 +500 −1000 +50 +400(withdrawn from bank) +70(zakat, pass-through but real cash) +30 = 9550; IOU/mystery not posted
  expect(await ledgerBalanceAsOf("CASH", new Date("2026-01-31T00:00:00.000Z"))).toBe(9550);
  expect(await ledgerBalanceAsOf("BANK", new Date("2026-01-31T00:00:00.000Z"))).toBe(1000 - 400);

  const again = await dryRun({ csvText: single, fileName: "syn.csv", ledger: "CASH", sidecarText: SIDECAR }, actor);
  expect(again.report).toMatchObject({ new: 0, duplicate: 8 });
  const r2 = await apply(again.batch._id.toString(), actor);
  expect(r2.written).toBe(0);
  expect(r2.openingWritten).toBe(false);
  expect(await FinancePosting.countDocuments()).toBe(8);
  expect(await LedgerOpeningBalance.countDocuments({ ledger: "CASH" })).toBe(1);
  await expect(apply(batch._id.toString(), actor)).rejects.toThrow();
});

test("dates: a row dated 02-01-2026 is stored at UTC midnight and lands on 2026-01-02 (snapshot + reconciliation), not 01-01", async () => {
  const fee = await FinancePosting.findOne({ "source.voucherNo": "V-1001", "source.lineNo": 1 }).lean();
  expect(fee?.date.toISOString()).toBe("2026-01-02T00:00:00.000Z");
  const d2 = (await dailySnapshot("2026-01-02")).ledgers.find((l) => l.ledger === "CASH")!;
  expect(d2).toMatchObject({ opening: 10000, in: 2500, out: 3000, closing: 9500 });
  const d1 = (await dailySnapshot("2026-01-01")).ledgers.find((l) => l.ledger === "CASH")!;
  expect(d1).toMatchObject({ in: 0, out: 0, closing: 10000 });
  const rec = await recordReconciliation({ date: "2026-01-02", eximusClosing: { CASH: 9500, BANK: 1000, ONLINE: 0 } }, actor);
  expect(rec.appClosing.CASH).toBe(9500); // includes the 02-01 rows (10000 + 2500 − 3000)
  expect(rec.eximusDiff?.CASH).toBe(0);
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
    FinancePosting.create({ date: new Date(), kind: "OTHER_INCOME", mode: "CASH", amount: 1, incomeHead: "OTHER", enteredByUserId: actor.userId, source: { system: "EXIMUS", ledger: "CASH", branch: "Sylhet Branch", dateKey: "2026-01-02", voucherNo: "V-1002", lineNo: 1 } }),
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

test("Qard/IOU ledger: a cash-style file is planned by the Qard planner (rows that are not Cash/Bank transfers stay unmapped); bad input is a readable error", async () => {
  const { report } = await dryRun({ csvText: single, fileName: "q.csv", ledger: "QARD_CONTROL" }, actor);
  expect(report.qard).not.toBeNull();
  expect(report.unmapped).toBeGreaterThan(0); // fees / rent are not Qard/IOU transfers — reported, never posted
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

const HEAD = '"01-01-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","';
const mini = (opening: string, ...rows: string[]) => `${HEAD}${opening}"\n${rows.join("\n")}`;

describe("later files, locks, reversals (fix round)", () => {
  beforeAll(async () => {
    await FinancePosting.deleteMany({});
    await LedgerOpeningBalance.deleteMany({});
    await FinanceImportBatch.deleteMany({});
  });

  test("preview writes nothing at all; a missing Opening Balance row is a reported error", async () => {
    const before = [await FinanceImportBatch.countDocuments(), await FinancePosting.countDocuments()];
    const rep = await previewImport({ csvText: single, fileName: "p.csv", ledger: "CASH" });
    expect(rep.new).toBeGreaterThan(0);
    const bad = await previewImport({ csvText: '"02-01-2026","Tuition Fee","V-1","Sylhet Branch","10.00","","10.00"', fileName: "n.csv", ledger: "CASH" });
    expect(bad.fatalError).toMatch(/Opening Balance/);
    expect(bad.new).toBe(0);
    expect([await FinanceImportBatch.countDocuments(), await FinancePosting.countDocuments()]).toEqual(before);
    await expect(dryRun({ csvText: '"02-01-2026","Tuition Fee","V-1","Sylhet Branch","10.00","","10.00"', fileName: "n.csv", ledger: "CASH" }, actor)).rejects.toThrow();
    expect(await FinanceImportBatch.countDocuments()).toBe(before[0]);
  });

  test("from/to must be real YYYY-MM-DD; the branch must be in the file", async () => {
    await expect(previewImport({ csvText: single, fileName: "x.csv", ledger: "CASH", from: "01-01-2026" })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(previewImport({ csvText: single, fileName: "x.csv", ledger: "CASH", to: "2026-02-30" })).rejects.toThrow(/YYYY-MM-DD/);
    expect((await previewImport({ csvText: single, fileName: "x.csv", ledger: "CASH", branch: "Dhaka Branch" })).fatalError).toMatch(/not in the file/);
  });

  test("first file writes the opening; a later file writes none, and shows the gap against the app's balance", async () => {
    const first = mini("1,000.00", '"02-01-2026","Tuition Fee","V-1","Sylhet Branch","200.00","","1,200.00"');
    const d1 = await dryRun({ csvText: first, fileName: "jan.csv", ledger: "CASH" }, actor);
    expect(d1.report.openingBalance).toMatchObject({ willWrite: true });
    expect((await apply(d1.batch._id.toString(), actor)).openingWritten).toBe(true);
    // a later file: opening 1,300 on 01-02 while the app holds 1,200 → willWrite false, difference 100
    const later = '"01-02-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","1,300.00"\n"05-02-2026","Tuition Fee","V-2","Sylhet Branch","50.00","","1,350.00"';
    const d2 = await dryRun({ csvText: later, fileName: "feb.csv", ledger: "CASH" }, actor);
    expect(d2.report.openingBalance?.willWrite).toBe(false);
    expect(d2.report.openingCheck).toMatchObject({ fileOpening: 1300, appBalanceDayBefore: 1200, difference: 100, matches: false });
    const r2 = await apply(d2.batch._id.toString(), actor);
    expect(r2.openingWritten).toBe(false);
    expect(await LedgerOpeningBalance.countDocuments({ ledger: "CASH" })).toBe(1);
    expect(await ledgerBalanceAsOf("CASH", new Date("2026-02-28T00:00:00.000Z"))).toBe(1250);
  });

  test("a --from window cuts the file: the check uses the file's running balance the day before `from`", async () => {
    // app holds 1,200 on 2026-01-02 (from the previous test: opening 1,000 + 200 on 02-01)
    const full = mini("1,000.00", '"02-01-2026","Tuition Fee","V-1","Sylhet Branch","200.00","","1,200.00"', '"05-01-2026","Tuition Fee","V-9","Sylhet Branch","50.00","","1,250.00"');
    const rep = await previewImport({ csvText: full, fileName: "w.csv", ledger: "CASH", from: "2026-01-04" });
    // file balance on 03-01 = 1,200 (last row before from), app balance on 03-01 = 1,200 → matches
    expect(rep.openingCheck).toMatchObject({ date: "2026-01-04", fileOpening: 1200, appBalanceDayBefore: 1200, difference: 0, matches: true });
    // no row before from → the opening row's balance
    const rep2 = await previewImport({ csvText: full, fileName: "w.csv", ledger: "CASH", from: "2026-01-02" });
    expect(rep2.openingCheck).toMatchObject({ fileOpening: 1000, appBalanceDayBefore: 1000, matches: true });
  });

  test("no opening declaration but a posting before the file's first day → no opening either", async () => {
    await FinancePosting.create({ date: new Date("2025-12-01T00:00:00.000Z"), kind: "OTHER_INCOME", mode: "ONLINE", amount: 5, incomeHead: "OTHER", enteredByUserId: actor.userId });
    const rep = await previewImport({ csvText: mini("0.00", '"02-01-2026","Tuition Fee","V-1","Sylhet Branch","1.00","","1.00"'), fileName: "o.csv", ledger: "ONLINE" });
    expect(rep.openingBalance).toMatchObject({ willWrite: false });
    expect(rep.openingBalance?.reason).toMatch(/before/);
  });

  test("the same Sylhet line from a re-export with another date range and another branch's rows is a duplicate, not a new row", async () => {
    const a = mini("0.00", '"02-01-2026","Tuition Fee","V-9","Sylhet Branch","10.00","","10.00"');
    const d = await dryRun({ csvText: a, fileName: "a.csv", ledger: "BANK" }, actor);
    await apply(d.batch._id.toString(), actor);
    const b = '"02-01-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","0.00"\n"02-01-2026","Tuition Fee","V-9","Other Branch","99.00","","99.00"\n"02-01-2026","Tuition Fee","V-9","Sylhet Branch","10.00","","109.00"';
    const rep = await previewImport({ csvText: b, fileName: "b.csv", ledger: "BANK" });
    expect(rep).toMatchObject({ new: 0, duplicate: 1 });
  });

  test("two applies cannot both write: the second is refused while the first holds the ledger lock; a failure leaves the batch re-runnable", async () => {
    const csv = mini("0.00", '"02-01-2026","Tuition Fee","V-L1","Sylhet Branch","10.00","","10.00"');
    const d = await dryRun({ csvText: csv, fileName: "l.csv", ledger: "ONLINE" }, actor);
    const other = await dryRun({ csvText: csv, fileName: "l2.csv", ledger: "ONLINE" }, actor);
    // simulate a running apply on the ledger
    await FinanceImportBatch.updateOne({ _id: other.batch._id }, { $set: { status: "APPLYING", applyingAt: new Date() } });
    await expect(apply(d.batch._id.toString(), actor)).rejects.toThrow(/আরেকটি আমদানি/);
    expect(await FinancePosting.countDocuments({ "source.voucherNo": "V-L1" })).toBe(0);
    await FinanceImportBatch.updateOne({ _id: other.batch._id }, { $set: { status: "DRY_RUN", applyingAt: null } });
    expect((await FinanceImportBatch.findById(d.batch._id).lean())?.status).toBe("DRY_RUN"); // still re-runnable
    // a failure mid-way (actor id that is not valid for the audit/opening) puts the batch back to DRY_RUN
    const spy = jest.spyOn(FinancePosting, "insertMany").mockRejectedValueOnce(new Error("boom"));
    await expect(apply(d.batch._id.toString(), actor)).rejects.toThrow("boom");
    spy.mockRestore();
    expect((await FinanceImportBatch.findById(d.batch._id).lean())?.status).toBe("DRY_RUN");
    expect((await apply(d.batch._id.toString(), actor)).written).toBe(1);
    expect((await apply(other.batch._id.toString(), actor)).written).toBe(0); // re-plan skips what exists
  });

  test("a reversal of an imported posting keeps source.student/system/ledger/batch (not the line key), can be repeated for others, and links with its original", async () => {
    await Student.collection.insertOne({ schoolId: "SYN-R" });
    const csv = mini("0.00", '"02-01-2026","Tuition Fee","V-R1","Sylhet Branch","10.00","","10.00"', '"02-01-2026","Tuition Fee","V-R2","Sylhet Branch","20.00","","30.00"');
    const d = await dryRun({ csvText: csv, fileName: "r.csv", ledger: "CASH", sidecarText: "V-R1,SYN-R,Syn R\nV-R2,SYN-R,Syn R\n" }, actor);
    // SYN-R is on the roster only after the import → not linked yet
    await Student.deleteOne({ schoolId: "SYN-R" });
    await apply(d.batch._id.toString(), actor);
    const o1 = await FinancePosting.findOne({ "source.voucherNo": "V-R1" });
    const o2 = await FinancePosting.findOne({ "source.voucherNo": "V-R2" });
    const rev1 = await reversePosting(String(o1!._id), { ...actor, role: "PRINCIPAL" });
    const rev2 = await reversePosting(String(o2!._id), { ...actor, role: "PRINCIPAL" }); // two reversals: no unique-key clash
    expect(rev1.source).toMatchObject({ system: "EXIMUS", ledger: "CASH", student: { schoolId: "SYN-R" } });
    expect(rev1.source?.batchId).toBeTruthy();
    expect(rev1.source?.voucherNo).toBeNull();
    expect(rev1.source?.lineNo).toBeNull();
    expect(rev2.source?.voucherNo).toBeNull();
    await Student.collection.insertOne({ schoolId: "SYN-R" });
    const sid = (await Student.findOne({ schoolId: "SYN-R" }).lean())!._id;
    expect(await linkImportedStudents(null, actor)).toBe(4); // 2 originals + their 2 reversals
    for (const r of [rev1, rev2]) expect(String((await FinancePosting.findById(r._id).lean())?.studentId)).toBe(String(sid));
    // an older reversal (made before the fix: no source.student) is linked via reversesPostingId
    await FinancePosting.updateOne({ _id: rev1._id }, { $set: { studentId: null, source: { system: "APP" } } });
    expect(await linkImportedStudents(null, actor)).toBe(1);
    expect(String((await FinancePosting.findById(rev1._id).lean())?.studentId)).toBe(String(sid));
  });
});
