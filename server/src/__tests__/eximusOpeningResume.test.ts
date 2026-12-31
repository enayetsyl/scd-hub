/**
 * Eximus Qard/IOU opening (one row per person): a run after a stop must complete the opening —
 * only the missing rows, never a second copy, and a stop when what is there differs from the plan.
 * A row that was undone is a person's decision: no import writes it again, and it never blocks the file.
 * Synthetic data only (invented names/amounts).
 */
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

jest.mock("../modules/notifications/services/NotificationService", () => ({ emit: jest.fn().mockResolvedValue({ created: true }) }));

import { dryRun, apply, previewImport } from "../modules/finance/services/EximusImportService";
import { requestChange, approveUndoRequest } from "../modules/finance/services/FinanceChangeRequestService";
import { FinanceChangeRequest } from "../modules/finance/models/FinanceChangeRequest";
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
const office = { userId: new mongoose.Types.ObjectId().toString(), role: "OFFICE" };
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
  await Promise.all([FinancePosting, QardIouEntry, FinanceParty, FinanceImportBatch, LedgerOpeningBalance, FinanceChangeRequest].map((m) => (m as typeof QardIouEntry).deleteMany({})));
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
const openingRow = async (name: string) => (await QardIouEntry.findOne({ direction: "ADJUSTMENT", reversesEntryId: null, partyId: (await FinanceParty.findOne({ name }))!._id }).sort({ _id: -1 }))!;
const byHand = async (name: string, amount: number, date = JAN1) =>
  recordEntry({ partyId: String((await FinanceParty.findOne({ name }))!._id), type: "QARD_E_HASANA", direction: "ADJUSTMENT", amount, date, mode: "CASH" }, actor);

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

describe("undone rows are never written again and never block the file", () => {
  const JAN5 = new Date("2026-01-05T00:00:00.000Z");
  /** The same opening with one movement more (+70 on 10 Feb). */
  const LONGER = [FILE, row("10-02-2026", "Transfer In from Cash (Syl)To Gamma", "T-3", "70.00", "", "1,100.00")].join("\n");
  const undo = async (...names: string[]) => { for (const n of names) await reverseEntry(String((await openingRow(n))._id), actor); };
  const ALL = [REST, "Alpha", "Beta", "Gamma"];
  const balance = () => ledgerBalanceAsOf("QARD_CONTROL", END);
  const without = (...names: string[]) => Object.fromEntries(Object.entries(OPENING).filter(([n]) => !names.includes(n)));
  const card = async (extra: Record<string, unknown> = {}) => {
    const { batch } = await dryRun(input(extra), actor);
    return requestChange({ targetKind: "EXIMUS_IMPORT", payload: { batchId: batch._id.toString() }, reason: "import" }, office);
  };

  test("an undone row stays out, is listed with person and amount, and new movements import", async () => {
    await run();
    await undo("Beta");
    const { batch, report } = await dryRun(input({ csvText: LONGER }), actor);
    const expected = { willWrite: false, willAdd: [], undoneEarlier: [{ party: "Beta", amount: 300 }], replacesUndone: [], expectedTotal: 700, conflicts: [] };
    expect(report.qard?.opening).toMatchObject(expected);
    expect(JSON.parse((await FinanceImportBatch.findById(batch._id))!.reportJson!).qard.opening).toMatchObject(expected);
    expect(report.openingBalance?.reason).toMatch(/not brought back: Beta 300; expected opening total 1000 − 300 = 700/);
    expect(await apply(batch._id.toString(), actor)).toMatchObject({ written: 1, openingWritten: false });
    expect(await liveOpening()).toEqual(without("Beta"));
    expect(await balance()).toBe(800);
  });

  test("undone, then typed by hand as 300 on 5 Jan: no second 300", async () => {
    await run();
    await undo("Beta");
    await byHand("Beta", 300, JAN5);
    expect((await run()).applied.written).toBe(0);
    expect(await balance()).toBe(1030);
  });

  test.each([["Beta", 250], ["Beta", 300], ["Alpha", 250]])("undone, then typed on the opening day as %s %i: no conflict, new movements import", async (name, amount) => {
    await run();
    await undo("Beta");
    await byHand(name, amount);
    for (const openingSplitText of [SPLIT, null]) {
      const { report } = await dryRun(input({ csvText: LONGER, openingSplitText }), actor);
      expect(report.qard?.opening).toMatchObject({ willWrite: false, undoneEarlier: [{ party: "Beta", amount: 300 }], expectedTotal: 700, conflicts: [] });
    }
    expect((await run({ csvText: LONGER })).applied.written).toBe(1);
    expect(await balance()).toBe(800 + amount);
  });

  test("the approval card names the undone rows and the expected total", async () => {
    await run();
    await undo("Beta");
    const one = (await card()).details;
    expect(one).toContain("শুরুর ব্যালেন্স: লেখা হবে না");
    expect(one).toContain("আগে বাতিল করা, ফেরত আনা হবে না: Beta ৳300");
    expect(one).toContain("শুরুর বকেয়ার প্রত্যাশিত মোট: ৳1,000 − বাতিল ৳300 = ৳700 (হাতে লেখা সারি বাদে)");
    await undo(REST, "Alpha", "Gamma");
    const req = await card();
    expect(req.details).toContain("শুরুর ব্যালেন্স: লেখা হবে না");
    expect(req.details).toContain(`আগে বাতিল করা, ফেরত আনা হবে না: ${REST} ৳100, Alpha ৳400, Beta ৳300, Gamma ৳200`);
    expect(req.details).toContain("শুরুর বকেয়ার প্রত্যাশিত মোট: ৳1,000 − বাতিল ৳1,000 = ৳0 (হাতে লেখা সারি বাদে)");
    await approveUndoRequest(String(req._id), null, actor);
    expect(await liveOpening()).toEqual({});
    expect(await balance()).toBe(30);
  });

  test("a half-written approval, a row undone in between: approving again leaves that row out", async () => {
    const id = String((await card())._id);
    const real = QardIouEntry.insertMany.bind(QardIouEntry) as (docs: unknown[], o: unknown) => Promise<unknown>;
    jest.spyOn(QardIouEntry, "insertMany").mockImplementationOnce((async (docs: unknown[], o: unknown) => {
      await real(docs.slice(0, 3), o); // unsplit rest, Alpha, Beta
      throw new Error("cut off");
    }) as never);
    await expect(approveUndoRequest(id, null, actor)).rejects.toThrow("cut off");
    await undo("Beta");
    const done = await approveUndoRequest(id, null, actor);
    expect(await liveOpening()).toEqual(without("Beta"));
    expect(await balance()).toBe(730);
    const stored = JSON.parse((await FinanceImportBatch.findById(done.resultId))!.reportJson!);
    expect(stored.qard.opening).toMatchObject({ willAdd: [{ party: "Gamma", amount: 200 }], undoneEarlier: [{ party: "Beta", amount: 300 }], expectedTotal: 700 });
  });

  test("a stop, then an undo and a retyped amount: only the rows never written are added", async () => {
    await runStoppedAfter(3);
    await undo("Beta");
    await byHand("Beta", 250);
    expect((await run()).applied.written).toBe(3); // Gamma and the two movements
    expect(await balance()).toBe(980);
    expect((await run()).applied.written).toBe(0);
  });

  test.each([JAN1, JAN5])("a stop, the written row undone, the whole opening typed by hand (%s): refused, not added on top", async (date) => {
    await runStoppedAfter(1);
    await undo(REST);
    await byHand(REST, 1000, date);
    await expect(dryRun(input(), actor)).rejects.toThrow(/1000 was typed by hand/);
    expect(await liveOpening()).toEqual({ [REST]: [1000] });
  });

  test("a stop, then a missing row typed by hand for a later day: refused, it cannot be known", async () => {
    await runStoppedAfter(3);
    const hand = await byHand("Gamma", 200, JAN5);
    await expect(dryRun(input(), actor)).rejects.toThrow(/Gamma: 200 was typed by hand for 2026-01-05/);
    await reverseEntry(String(hand._id), actor);
    await run();
    await expectComplete();
  });

  test("a standing row that differs stays a conflict beside an undone one", async () => {
    await run();
    await undo("Beta");
    await expect(dryRun(input({ openingSplitText: "party,amount\nAlpha,350\nBeta,300\nGamma,250\n" }), actor)).rejects.toThrow(/Alpha.*400.*350.*Gamma.*200.*250/);
  });

  test("undone and no split sent: only the total is known, nothing comes back", async () => {
    await run();
    await undo("Beta", REST);
    const { report, applied } = await run({ openingSplitText: null });
    expect(report.qard?.opening).toMatchObject({ undoneEarlier: [{ party: REST, amount: 100 }, { party: "Beta", amount: 300 }], expectedTotal: 600, conflicts: [] });
    expect(applied.written).toBe(0);
    await undo("Alpha", "Gamma");
    expect((await run({ openingSplitText: null })).applied.written).toBe(0);
    expect(await liveOpening()).toEqual({});
  });

  test("a stopped opening, undone, then no split: refused, the rest is unknown", async () => {
    await runStoppedAfter(1);
    await undo(REST);
    await expect(dryRun(input({ openingSplitText: null }), actor)).rejects.toThrow(/send the same split CSV/);
  });

  test("a later file with another opening day does not bring an undone opening back", async () => {
    await run({ to: "2026-01-02" }); // the opening alone, no movement
    await undo(...ALL);
    const later = [`"01-02-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","1,000.00"`, row("05-02-2026", "Transfer Out to Cash (Syl)From Beta", "T-2", "", "20.00", "980.00")].join("\n");
    const { report, applied } = await run({ csvText: later });
    expect(report.openingBalance).toMatchObject({ willWrite: false, reason: expect.stringMatching(/undone/) });
    expect(applied).toMatchObject({ written: 1, openingWritten: false });
    expect(await balance()).toBe(-20);
  });

  describe("a corrected split after an undo", () => {
    const ONE = { openingSplitText: "party,amount\nAlpha,1000\n" };

    test("the whole opening undone: the new rows are written once, the card says what they replace", async () => {
      await run();
      await undo(...ALL);
      const req = await card(ONE);
      expect(req.details).toContain("শুরুর ব্যালেন্স: লেখা হবে · ৳1,000");
      expect(req.details).toContain(`আগে বাতিল করা এই সারির বদলে নতুন ভাগ: ${REST} ৳100, Alpha ৳400, Beta ৳300, Gamma ৳200`);
      await approveUndoRequest(String(req._id), null, actor);
      expect(await liveOpening()).toEqual({ Alpha: [1000] });
      expect(await balance()).toBe(1030);
      for (const extra of [ONE, { openingSplitText: null }]) expect((await run(extra)).applied.written).toBe(0);
      await expect(dryRun(input(), actor)).rejects.toThrow(/Alpha: 1000 is in the app, 400 in this plan/);
      await undo("Alpha");
      for (const extra of [ONE, {}, { openingSplitText: null }]) expect((await run(extra)).applied.written).toBe(0);
      expect(await balance()).toBe(30);
    });

    test("one amount corrected (the unsplit rest moves with it)", async () => {
      await run();
      await undo("Beta", REST);
      const { report, applied } = await run({ openingSplitText: "party,amount\nAlpha,400\nBeta,250\nGamma,200\n" });
      expect(report.qard?.opening).toMatchObject({ willAdd: [{ party: REST, amount: 150 }, { party: "Beta", amount: 250 }], replacesUndone: [{ party: REST, amount: 100 }, { party: "Beta", amount: 300 }], expectedTotal: 1000 });
      expect(applied.written).toBe(2);
      expect(await balance()).toBe(1030);
    });

    test("an undone row the corrected split still has stays out", async () => {
      await run();
      await undo(...ALL);
      const { report } = await run({ openingSplitText: "party,amount\nAlpha,400\nBeta,250\nGamma,250\n" });
      expect(report.qard?.opening).toMatchObject({ undoneEarlier: [{ party: REST, amount: 100 }, { party: "Alpha", amount: 400 }], expectedTotal: 500 });
      expect(await liveOpening()).toEqual({ Beta: [250], Gamma: [250] });
      expect(await balance()).toBe(530);
    });

    test("typed by hand after the undo: refused when it cannot be known, and the earlier split still imports", async () => {
      await run();
      await undo("Beta", REST);
      await byHand("Beta", 250, JAN5);
      const split = { openingSplitText: "party,amount\nAlpha,400\nBeta,250\nGamma,200\n" };
      const n = await QardIouEntry.countDocuments();
      await expect(dryRun(input(split), actor)).rejects.toThrow(/Beta: 250 was typed by hand for 2026-01-05.*earlier import/);
      expect(await QardIouEntry.countDocuments()).toBe(n);
      expect((await run({ csvText: LONGER })).applied.written).toBe(1);
    });

    test("typed by hand on the opening day exactly as the corrected split says: complete, nothing written", async () => {
      await run();
      await undo(...ALL);
      await byHand("Alpha", 1000);
      expect((await run(ONE)).applied.written).toBe(0);
      expect(await balance()).toBe(1030);
    });
  });
});

describe("card and dry run: who gets an opening row, and the warnings", () => {
  const ADD = "শুরুর বকেয়া যোগ হবে: ";
  const TYPED = "সতর্কতা, হাতে লেখা আছে কি না দেখুন: ";
  const STOPPED = "সতর্কতা, আগের থেমে যাওয়া আমদানির শুরুর বকেয়া বাকি: ";
  const EARLIER = "সতর্কতা, ফাইলের শুরুর দিন আগের: ";
  const ALL_ROWS = `${REST} ৳100, Alpha ৳400, Beta ৳300, Gamma ৳200`;
  /** An opening on the 1st and one movement on the 5th of that month. */
  const opened = (day: string, balance = "1,000.00") => [
    `"${day}","Opening Balance","Voucher","Branch","Deposit","Withdrawal","${balance}"`,
    row(day.replace(/^01/, "05"), "Transfer In from Cash (Syl)To Alpha", "T-9", "10.00", "", "0.00"),
  ].join("\n");
  const LATER = opened("01-02-2026");
  const BEFORE = opened("01-12-2025");
  const JAN5 = new Date("2026-01-05T00:00:00.000Z");
  /** The lines of the dry run; the stored report and the approval card must carry the same ones. */
  const linesOf = async (extra: Record<string, unknown> = {}) => {
    const { batch, report } = await dryRun(input(extra), actor);
    const lines = report.qard!.opening!.lines;
    expect(JSON.parse((await FinanceImportBatch.findById(batch._id))!.reportJson!).qard.opening.lines).toEqual(lines);
    const req = await requestChange({ targetKind: "EXIMUS_IMPORT", payload: { batchId: batch._id.toString() }, reason: "import" }, office);
    expect(req.details.filter((d) => d.startsWith("সতর্কতা") || d.startsWith(ADD))).toEqual(lines);
    return { lines, req };
  };
  const party = async (name: string) => String((await FinanceParty.findOne({ name }) ?? await FinanceParty.create({ name, kind: "INDIVIDUAL", enteredByUserId: actor.userId }))._id);
  const lend = async (name: string, amount: number, date: Date, type = "QARD_E_HASANA") =>
    recordEntry({ partyId: await party(name), type, direction: "NEW_DISBURSEMENT", amount, date, mode: "CASH" }, actor);

  test("a first import names every row; a run after a stop only the missing ones; a complete one none", async () => {
    expect((await linesOf()).lines).toEqual([ADD + ALL_ROWS]);
    await FinanceChangeRequest.deleteMany({});
    await runStoppedAfter(2);
    expect((await linesOf()).lines).toEqual([`${ADD}Beta ৳300, Gamma ৳200`]);
    await run();
    expect((await linesOf()).lines).toEqual([]);
  });

  test.each([[10, ""], [13, ", আরও ৩ জন"]])("%i people: the first 10, then how many more", async (n, more) => {
    const names = Array.from({ length: n }, (_, i) => `Person ${String.fromCharCode(65 + i)}`);
    const { lines } = await linesOf({ csvText: opened("01-01-2026", `${n}00.00`), openingSplitText: names.map((p) => `${p},100`).join("\n") });
    expect(lines).toEqual([ADD + names.slice(0, 10).map((p) => `${p} ৳100`).join(", ") + more]);
  });

  test("a hand-typed disbursement of the same person and amount on or after the opening day: warned, not blocked", async () => {
    await lend("Alpha", 400, JAN1);
    await lend("Beta", 300, JAN5);
    const { lines, req } = await linesOf();
    expect(lines).toEqual([ADD + ALL_ROWS, `${TYPED}Alpha ৳400 (2026-01-01), Beta ৳300 (2026-01-05)`]);
    await approveUndoRequest(String(req._id), null, actor);
    expect(await liveOpening()).toEqual(OPENING);
  });

  test("no such warning for another amount, the other register, an undone row or a person not being added", async () => {
    await runStoppedAfter(2); // unsplit rest, Alpha
    await lend("Alpha", 400, JAN5);
    await lend("Beta", 299, JAN5);
    await lend("Beta", 300, JAN5, "IOU");
    await reverseEntry(String((await lend("Gamma", 200, JAN5))._id), actor);
    expect((await linesOf()).lines).toEqual([`${ADD}Beta ৳300, Gamma ৳200`]);
  });

  test("a disbursement typed while the request waits does not close it", async () => {
    await party("Beta");
    const { req } = await linesOf();
    await lend("Beta", 300, JAN5);
    await approveUndoRequest(String(req._id), null, actor);
    expect(await liveOpening()).toEqual(OPENING);
  });

  test("a stopped opening and a file with a later opening day: the missing rows are named, nothing is added", async () => {
    await runStoppedAfter(2);
    const { lines, req } = await linesOf({ csvText: LATER });
    expect(lines).toEqual([`${STOPPED}Beta ৳300, Gamma ৳200। শুরু 2026-01-01; এই ফাইলের শুরু 2026-02-01, তাই এটি তা যোগ করবে না`]);
    await approveUndoRequest(String(req._id), null, actor);
    expect(await liveOpening()).toEqual({ [REST]: [100], Alpha: [400] });
  });

  test("still named when the stopped batch was later marked applied without its opening", async () => {
    const id = await runStoppedAfter(2);
    await FinanceImportBatch.updateOne({ _id: id }, { $set: { status: "APPLIED", appliedCounts: { postings: 2, opening: false } } });
    expect((await linesOf({ csvText: LATER })).lines).toEqual([expect.stringContaining(`${STOPPED}Beta ৳300, Gamma ৳200।`)]);
  });

  test("no such line when the opening is complete: in one run, by a second run, or stopped only after it", async () => {
    await runStoppedAfter(5);
    expect((await linesOf({ csvText: LATER })).lines).toEqual([]);
    await QardIouEntry.deleteMany({});
    await FinanceChangeRequest.deleteMany({});
    await runStoppedAfter(2);
    await run();
    await reverseEntry(String((await openingRow("Beta"))._id), actor);
    expect((await linesOf({ csvText: LATER })).lines).toEqual([]);
  });

  test("a file with an earlier opening day than the imported one is said, standing or undone", async () => {
    await run({ to: "2026-01-02" });
    expect((await linesOf({ csvText: BEFORE })).lines).toEqual([
      ADD + ALL_ROWS,
      `${EARLIER}এই ফাইল শুরু 2025-12-01, কিন্তু 2026-01-01 তারিখের শুরুর বকেয়া আগেই আমদানি করা হয়েছে। একই টাকা দুবার গোনা হতে পারে`,
    ]);
    for (const n of [REST, "Alpha", "Beta", "Gamma"]) await reverseEntry(String((await openingRow(n))._id), actor);
    expect((await previewImport(input({ csvText: BEFORE }))).qard!.opening!.lines[1]).toBe(`${EARLIER}এই ফাইল শুরু 2025-12-01, কিন্তু 2026-01-01 তারিখের শুরুর বকেয়া আগেই আমদানি করা হয়েছে (পরে বাতিল করা)`);
  });
});

test("an opening typed by hand and undone does not block the import", async () => {
  await FinanceParty.create({ name: "Alpha", kind: "INDIVIDUAL", enteredByUserId: actor.userId });
  const hand = await byHand("Alpha", 1000);
  expect((await previewImport(input())).openingBalance?.willWrite).toBe(false);
  await reverseEntry(String(hand._id), actor);
  await run();
  await expectComplete();
});
