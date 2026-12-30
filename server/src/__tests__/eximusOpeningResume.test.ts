/**
 * Eximus Qard/IOU opening (one row per person): a run after a stop must complete the opening —
 * only the missing rows, never a second copy, and a stop when what is there differs from the plan.
 * Synthetic data only (invented names/amounts).
 */
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { dryRun, apply, previewImport } from "../modules/finance/services/EximusImportService";
import { reverseEntry, recordEntry } from "../modules/finance/services/QardIouService";
import { ledgerBalanceAsOf, setOpeningBalance } from "../modules/finance/services/FinanceLedgerService";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { QardIouEntry } from "../modules/finance/models/QardIouEntry";
import { FinanceParty } from "../modules/finance/models/FinanceParty";
import { FinanceImportBatch } from "../modules/finance/models/FinanceImportBatch";
import { LedgerOpeningBalance } from "../modules/finance/models/LedgerOpeningBalance";

const row = (d: string, p: string, v: string, dep: string, wd: string, bal: string) => `"${d}","${p}","${v}","Sylhet Branch","${dep}","${wd}","${bal}"`;
const FILE = [
  `"01-01-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","1,000.00"`,
  row("04-01-2026", "Transfer In from Cash (Syl)To Alpha", "T-1", "50.00", "", "1,050.00"),
  row("05-02-2026", "Transfer Out to Cash (Syl)From Beta", "T-2", "", "20.00", "1,030.00"),
].join("\n");
// Planned opening: unsplit 100 (line 1), Alpha 400, Beta 300, Gamma 200.
const SPLIT = "party,amount\nAlpha,400\nBeta,300\nGamma,200\n";
const REST = "(opening — not split by person — Qard)";
const OPENING = { Alpha: [400], Beta: [300], Gamma: [200], [REST]: [100] };
const END = new Date("2026-03-01T00:00:00.000Z");
const JAN1 = new Date("2026-01-01T00:00:00.000Z");

let mongo: MongoMemoryServer;
const actor = { userId: new mongoose.Types.ObjectId().toString(), role: "PRINCIPAL" };
const input = (extra: Record<string, unknown> = {}) => ({ csvText: FILE, fileName: "q.csv", ledger: "QARD_CONTROL", openingSplitText: SPLIT, ...extra });

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([QardIouEntry.init(), FinanceImportBatch.init(), FinancePosting.init()]);
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([FinancePosting, QardIouEntry, FinanceParty, FinanceImportBatch, LedgerOpeningBalance].map((m) => (m as typeof QardIouEntry).deleteMany({})));
});
afterEach(() => jest.restoreAllMocks());

const run = async (extra: Record<string, unknown> = {}) => {
  const { batch, report } = await dryRun(input(extra), actor);
  return { report, applied: await apply(batch._id.toString(), actor) };
};

/** Apply a batch that is cut off after `n` rows reached the database. */
async function runStoppedAfter(n: number): Promise<string> {
  const { batch } = await dryRun(input(), actor);
  const real = QardIouEntry.insertMany.bind(QardIouEntry) as (docs: unknown[], o: unknown) => Promise<unknown>;
  jest.spyOn(QardIouEntry, "insertMany").mockImplementationOnce((async (docs: unknown[], o: unknown) => {
    await real(docs.slice(0, n), o);
    throw new Error("cut off");
  }) as never);
  await expect(apply(batch._id.toString(), actor)).rejects.toThrow("cut off");
  expect(await QardIouEntry.countDocuments()).toBe(n);
  return batch._id.toString();
}

/** Opening amounts per party that still count (undone pairs left out). */
async function liveOpening(): Promise<Record<string, number[]>> {
  const all = await QardIouEntry.find({ direction: "ADJUSTMENT" }).lean();
  const undone = new Set(all.filter((e) => e.reversesEntryId).map((e) => String(e.reversesEntryId)));
  const names = new Map((await FinanceParty.find().lean()).map((p) => [String(p._id), p.name]));
  const out: Record<string, number[]> = {};
  for (const e of all) if (!e.reversesEntryId && !undone.has(String(e._id))) (out[names.get(String(e.partyId))!] ??= []).push(e.amount);
  return out;
}
const openingRow = async (name: string) => (await QardIouEntry.findOne({ direction: "ADJUSTMENT", reversesEntryId: null, partyId: (await FinanceParty.findOne({ name }))!._id }))!;
const byHand = async (name: string, amount: number) =>
  recordEntry({ partyId: String((await FinanceParty.findOne({ name }))!._id), type: "QARD_E_HASANA", direction: "ADJUSTMENT", amount, date: JAN1, mode: "CASH" }, actor);

async function expectComplete() {
  expect(await liveOpening()).toEqual(OPENING);
  expect(await QardIouEntry.countDocuments({ "source.voucherNo": { $in: ["T-1", "T-2"] } })).toBe(2);
  expect(await ledgerBalanceAsOf("QARD_CONTROL", END)).toBe(1030);
}

describe("a run after a stop completes the opening", () => {
  test.each([1, 2, 3])("stopped after row %i: a new upload adds only the rest", async (n) => {
    await runStoppedAfter(n);
    const { report, applied } = await run();
    expect(report.qard?.opening?.alreadyThere).toHaveLength(n);
    expect(report.qard?.opening?.willAdd).toHaveLength(4 - n);
    expect(report.openingBalance?.willWrite).toBe(true);
    expect(applied).toMatchObject({ written: 4 - n + 2, openingWritten: true });
    await expectComplete();
  });

  test("the same batch applied again completes it too", async () => {
    const id = await runStoppedAfter(2);
    await apply(id, actor);
    await expectComplete();
  });

  test("stopped inside the opening, then run with a `from` day after it", async () => {
    await runStoppedAfter(2);
    await run({ from: "2026-02-01" });
    expect(await liveOpening()).toEqual(OPENING);
  });

  test("stopped after the opening: only the movements are added", async () => {
    await runStoppedAfter(5);
    const { report, applied } = await run();
    expect(report.qard?.opening).toMatchObject({ willWrite: false, willAdd: [], conflicts: [] });
    expect(applied).toMatchObject({ written: 1, openingWritten: false });
    await expectComplete();
  });
});

describe("a complete import run again changes nothing", () => {
  test("same file and split; also a later file sent without the split", async () => {
    await run();
    await expectComplete();
    for (const extra of [{}, { openingSplitText: null }]) {
      const { report, applied } = await run(extra);
      expect(report.qard?.opening).toMatchObject({ willWrite: false, willAdd: [], conflicts: [] });
      expect(report.qard?.opening?.alreadyThere).toHaveLength(4);
      expect(applied).toMatchObject({ written: 0, openingWritten: false });
    }
    expect(await QardIouEntry.countDocuments()).toBe(6);
    await expectComplete();
  });

  test("a hand adjustment on the opening day does not reopen a complete opening", async () => {
    await run();
    await byHand("Alpha", -10);
    expect((await run()).applied.written).toBe(0);
  });
});

describe("rows that differ from the plan stop the import before anything is written", () => {
  const refused = async (extra: Record<string, unknown>, message: RegExp) => {
    const n = await QardIouEntry.countDocuments();
    const parties = await FinanceParty.countDocuments();
    const preview = await previewImport(input(extra));
    expect(preview.qard?.opening?.conflicts.length).toBeGreaterThan(0);
    expect(preview.openingBalance?.willWrite).toBe(false);
    await expect(dryRun(input(extra), actor)).rejects.toThrow(message);
    expect(await QardIouEntry.countDocuments()).toBe(n);
    expect(await FinanceParty.countDocuments()).toBe(parties);
  };

  test("another amount, another person, a forgotten split", async () => {
    await runStoppedAfter(3); // unsplit 100, Alpha 400, Beta 300
    await refused({ openingSplitText: "party,amount\nAlpha,350\nBeta,350\nGamma,200\n" }, /Alpha.*400.*350/);
    await refused({ openingSplitText: "party,amount\nAlpha,400\nDelta,300\nGamma,200\n" }, /Beta.*300/);
    await refused({ openingSplitText: null }, /split/);
  });

  test("a batch planned before the rows changed is refused at apply as well", async () => {
    const id = await runStoppedAfter(2);
    await QardIouEntry.collection.updateOne({ _id: (await openingRow("Alpha"))._id }, { $set: { amount: 390 } });
    await expect(apply(id, actor)).rejects.toThrow(/Alpha.*390.*400/);
    expect(await QardIouEntry.countDocuments()).toBe(2);
    expect((await FinanceImportBatch.findById(id))!.status).toBe("DRY_RUN");
  });

  test("half an opening beside a declared opening", async () => {
    await runStoppedAfter(2);
    await setOpeningBalance({ ledger: "QARD_CONTROL", amount: 500, effectiveDate: JAN1 }, actor);
    await refused({}, /another opening/);
  });
});

describe("undone rows", () => {
  test("an undone opening row counts as missing: it is added once more, and shown as such", async () => {
    await run();
    await reverseEntry(String((await openingRow("Beta"))._id), actor);
    const { report, applied } = await run();
    expect(report.qard?.opening?.willAdd).toEqual([{ party: "Beta", amount: 300, undoneBefore: true }]);
    expect(applied.written).toBe(1);
    await expectComplete();
    expect((await run()).applied.written).toBe(0);
    await expectComplete();
  });

  test("the whole opening undone: a corrected split can be imported", async () => {
    await run();
    for (const e of await QardIouEntry.find({ direction: "ADJUSTMENT", reversesEntryId: null })) await reverseEntry(String(e._id), actor);
    await run({ openingSplitText: "party,amount\nAlpha,1000\n" });
    expect(await liveOpening()).toEqual({ Alpha: [1000] });
    expect(await ledgerBalanceAsOf("QARD_CONTROL", END)).toBe(1030);
  });

  test("undone and typed again by hand: the hand row fills the place; with another amount it is a conflict", async () => {
    await run();
    await reverseEntry(String((await openingRow("Beta"))._id), actor);
    const hand = await byHand("Beta", 300);
    expect((await run()).applied.written).toBe(0);
    await reverseEntry(String(hand._id), actor);
    await byHand("Beta", 250);
    await expect(dryRun(input(), actor)).rejects.toThrow(/Beta.*250.*300/);
  });

  test("an opening typed by hand and undone does not block the import", async () => {
    await FinanceParty.create({ name: "Alpha", kind: "INDIVIDUAL", enteredByUserId: actor.userId });
    const hand = await byHand("Alpha", 1000);
    expect((await previewImport(input())).openingBalance?.willWrite).toBe(false);
    await reverseEntry(String(hand._id), actor);
    await run();
    await expectComplete();
  });
});
