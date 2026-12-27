/**
 * Bank statement service (finance adoption S2 fix round) — in-memory MongoDB, real services,
 * SYNTHETIC data only (public repo).
 *   re-upload adds 0 · genuine same-day repeat kept · a posting is claimed by one line only ·
 *   reversed postings are never offered · manual-match validation (direction + ±3 days) ·
 *   the day's balance = the LAST line of the day, carried forward over days with no line.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { readFileSync, readdirSync } from "fs";
import path from "path";
import ExcelJS from "exceljs";
import { roleHasPermission } from "@scd/shared";
import { BankStatementLine } from "../modules/finance/models/BankStatementLine";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import {
  applyStatementImport,
  previewStatementImport,
  autoMatchRange,
  candidatePostingsForLine,
  setManualMatch,
  statementBalanceForDate,
  REVERSED_NOTE,
} from "../modules/finance/services/BankStatementService";
import { reversePosting } from "../modules/finance/services/FinanceSnapshotService";
import type { FinanceActor } from "../modules/finance/services/FinanceLedgerService";

let mongo: MongoMemoryServer;
const userId = new Types.ObjectId();
// A statement is applied at once for the Principal only (owner 27 Dec 2026); others ask (statementApproval.test.ts).
const ACTOR: FinanceActor = { userId: userId.toString(), role: "PRINCIPAL" };
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await BankStatementLine.init();
  await FinancePosting.init();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([BankStatementLine.deleteMany({}), FinancePosting.deleteMany({})]);
});

const HEAD = "Trans Date,Post Date,Particulars,Instrument No,Debit Amount,Credit Amount,Balance";
const csv = (...rows: string[]) => Buffer.from([HEAD, ...rows].join("\n")).toString("base64");

const bankPosting = (date: string, amount: number, extra: Record<string, unknown> = {}) =>
  FinancePosting.create({ date: d(date), kind: "OTHER_INCOME", mode: "BANK", amount, incomeHead: "TUITION_FEE", enteredByUserId: userId, ...extra });

describe("import — dedup is occurrence-based", () => {
  const f1 = csv("01/06/2026,01/06/2026,Deposit,,,1000,11000", "02/06/2026,02/06/2026,Fee,,50,,10950");

  test("a re-upload of the same file adds 0; an overlapping period only adds the new lines", async () => {
    const first = await applyStatementImport(f1, "a.csv", ACTOR);
    expect(first.inserted).toBe(2);
    const again = await applyStatementImport(f1, "a.csv", ACTOR);
    expect(again.inserted).toBe(0);
    expect(again.duplicateRows).toBe(2);
    const overlap = csv("02/06/2026,02/06/2026,Fee,,50,,10950", "03/06/2026,03/06/2026,Deposit,,,200,11150");
    const third = await applyStatementImport(overlap, "b.csv", ACTOR);
    expect(third.inserted).toBe(1);
    expect(await BankStatementLine.countDocuments()).toBe(3);
  });

  test("charge / reversal / charge on one day (same balance twice) keeps all three lines, and a re-upload still adds 0", async () => {
    const f = csv(
      "05/06/2026,05/06/2026,Bank charge,,20,,980",
      "05/06/2026,05/06/2026,Charge reversal,,,20,1000",
      "05/06/2026,05/06/2026,Bank charge,,20,,980",
    );
    expect((await applyStatementImport(f, "c.csv", ACTOR)).inserted).toBe(3);
    expect((await applyStatementImport(f, "c.csv", ACTOR)).inserted).toBe(0);
    expect(await BankStatementLine.countDocuments()).toBe(3);
    expect((await previewStatementImport(f, "c.csv")).newRows).toBe(0);
  });
});

describe("import — instrument no is one stable key across .xlsx and .csv", () => {
  test("a REAL numeric xlsx cell (555) then a csv text cell (0555) of the same line adds 0", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("s");
    ws.addRow(HEAD.split(","));
    ws.addRow([d("2026-06-01"), d("2026-06-01"), "Cheque", 555, 100, "-", 900]);
    const xlsx = Buffer.from(await wb.xlsx.writeBuffer()).toString("base64");
    expect((await applyStatementImport(xlsx, "a.xlsx", ACTOR)).inserted).toBe(1);
    const again = await applyStatementImport(csv("01/06/2026,01/06/2026,Cheque,0555,100,,900"), "a.csv", ACTOR);
    expect(again.inserted).toBe(0);
    expect(again.duplicateRows).toBe(1);
    expect(await BankStatementLine.countDocuments()).toBe(1);
    // a dash in the instrument column is the same as blank
    expect((await applyStatementImport(csv("02/06/2026,,Fee,-,5,,895"), "b.csv", ACTOR)).inserted).toBe(1);
    expect((await applyStatementImport(csv("02/06/2026,,Fee,,5,,895"), "c.csv", ACTOR)).inserted).toBe(0);
  });
});

describe("matching", () => {
  test("a posting is claimed by one line only — a later upload cannot take it again, however far away", async () => {
    const p = await bankPosting("2026-06-10", 1500);
    await applyStatementImport(csv("10/06/2026,10/06/2026,Deposit,,,1500,2500"), "a.csv", ACTOR);
    const first = await BankStatementLine.findOne();
    expect(first!.matchStatus).toBe("AUTO");
    expect(first!.matchedPostingIds.map(String)).toEqual([String(p._id)]);
    // a second, identical-amount line a day later (new upload) — the posting is already taken
    const res = await applyStatementImport(csv("11/06/2026,11/06/2026,Deposit,,,1500,4000"), "b.csv", ACTOR);
    expect(res.autoMatched).toBe(0);
    const second = await BankStatementLine.findOne({ txnDate: d("2026-06-11") });
    expect(second!.matchStatus).toBe("UNMATCHED");
    // …and it is not offered as a manual candidate either
    expect(await candidatePostingsForLine(String(second!._id))).toEqual([]);
    await expect(setManualMatch(String(second!._id), [String(p._id)], ACTOR)).rejects.toThrow(/open BANK posting/);
  });

  test("a reversed posting and its reversal are never matched or offered", async () => {
    const orig = await bankPosting("2026-06-10", 700);
    await bankPosting("2026-06-10", 700, { reversesPostingId: orig._id });
    await applyStatementImport(csv("10/06/2026,10/06/2026,Deposit,,,700,1700"), "a.csv", ACTOR);
    const line = await BankStatementLine.findOne();
    expect(line!.matchStatus).toBe("UNMATCHED");
    expect(await candidatePostingsForLine(String(line!._id))).toEqual([]);
    await expect(setManualMatch(String(line!._id), [String(orig._id)], ACTOR)).rejects.toThrow(/open BANK posting/);
  });

  test("a reversal booked on a far later day still hides the original", async () => {
    const orig = await bankPosting("2026-06-10", 700);
    await bankPosting("2026-08-30", 700, { reversesPostingId: orig._id });
    await applyStatementImport(csv("10/06/2026,10/06/2026,Deposit,,,700,1700"), "a.csv", ACTOR);
    expect((await BankStatementLine.findOne())!.matchStatus).toBe("UNMATCHED");
  });

  test("manual match: direction and ±3 days are checked on the server", async () => {
    const inNear = await bankPosting("2026-06-11", 900);
    const inFar = await bankPosting("2026-06-20", 900);
    const out = await FinancePosting.create({ date: d("2026-06-10"), kind: "EXPENSE", mode: "BANK", amount: 900, expenseHead: "RENT", enteredByUserId: userId });
    await applyStatementImport(csv("10/06/2026,10/06/2026,Deposit,,,900,1900", "10/06/2026,10/06/2026,Other,,5,,1895"), "a.csv", ACTOR);
    await BankStatementLine.updateMany({}, { $set: { matchStatus: "UNMATCHED", statusRank: 0, matchedPostingIds: [] } });
    const dep = (await BankStatementLine.findOne({ credit: 900 }))!;
    await expect(setManualMatch(String(dep._id), [String(out._id)], ACTOR)).rejects.toThrow(/direction or date/);
    await expect(setManualMatch(String(dep._id), [String(inFar._id)], ACTOR)).rejects.toThrow(/open BANK posting|direction or date/);
    const ok = await setManualMatch(String(dep._id), [String(inNear._id)], ACTOR);
    expect(ok.matchStatus).toBe("MANUAL");
    // Clearing a match is the Principal's (27 Dec 2026).
    expect(await setManualMatch(String(dep._id), [], { ...ACTOR, role: "PRINCIPAL" }).then((l) => l.matchStatus)).toBe("UNMATCHED");
  });

  test("a posting 3 whole days away matches (even late in the day), 4 does not — day arithmetic, not raw ms", async () => {
    await FinancePosting.create({ date: new Date("2026-06-07T23:30:00.000Z"), kind: "OTHER_INCOME", mode: "BANK", amount: 300, incomeHead: "TUITION_FEE", enteredByUserId: userId });
    await FinancePosting.create({ date: new Date("2026-06-06T23:30:00.000Z"), kind: "OTHER_INCOME", mode: "BANK", amount: 400, incomeHead: "TUITION_FEE", enteredByUserId: userId });
    await applyStatementImport(csv("10/06/2026,10/06/2026,Deposit,,,300,1300", "10/06/2026,10/06/2026,Deposit,,,400,1700"), "a.csv", ACTOR);
    expect((await BankStatementLine.findOne({ credit: 300 }))!.matchStatus).toBe("AUTO");
    expect((await BankStatementLine.findOne({ credit: 400 }))!.matchStatus).toBe("UNMATCHED");
  });
});

describe("range edges, atomic claim, reversal", () => {
  test("a rival line just outside the range blocks an ambiguous auto-match (and is not written itself)", async () => {
    // one 500 posting on 10 Jun; two 500 deposits: 10 Jun (in range) and 12 Jun (outside) — a coin toss
    await bankPosting("2026-06-10", 500);
    await applyStatementImport(csv("10/06/2026,,Dep A,,,500,1500", "12/06/2026,,Dep B,,,500,2000"), "a.csv", ACTOR);
    await BankStatementLine.updateMany({}, { $set: { matchStatus: "UNMATCHED", statusRank: 0, matchedPostingIds: [] } });
    expect(await autoMatchRange(d("2026-06-01"), d("2026-06-10"))).toBe(0);
    expect(await BankStatementLine.countDocuments({ matchStatus: "UNMATCHED" })).toBe(2);
    // whole month sees both lines inside → still ambiguous
    expect(await autoMatchRange(d("2026-06-01"), d("2026-06-30"))).toBe(0);
  });

  test("a lone line at the edge still matches, and an outside line is never written", async () => {
    await bankPosting("2026-06-10", 500);
    await bankPosting("2026-06-13", 700);
    await applyStatementImport(csv("10/06/2026,,Dep A,,,500,1500", "13/06/2026,,Dep B,,,700,2200"), "a.csv", ACTOR);
    await BankStatementLine.updateMany({}, { $set: { matchStatus: "UNMATCHED", statusRank: 0, matchedPostingIds: [] } });
    expect(await autoMatchRange(d("2026-06-01"), d("2026-06-10"))).toBe(1);
    expect((await BankStatementLine.findOne({ credit: 500 }))!.matchStatus).toBe("AUTO");
    expect((await BankStatementLine.findOne({ credit: 700 }))!.matchStatus).toBe("UNMATCHED"); // outside [from,to]
  });

  test("manual claim is atomic — a posting already held by another line cannot be taken, even from a stale read", async () => {
    const p = await bankPosting("2026-06-10", 900);
    await applyStatementImport(csv("10/06/2026,,Dep A,,,900,1900", "11/06/2026,,Dep B,,,900,2800"), "a.csv", ACTOR);
    await BankStatementLine.updateMany({}, { $set: { matchStatus: "UNMATCHED", statusRank: 0, matchedPostingIds: [] } });
    const [a, b] = await BankStatementLine.find().sort({ txnDate: 1 });
    // both pass validation (open posting), then race: exactly one wins
    const results = await Promise.allSettled([
      setManualMatch(String(a._id), [String(p._id)], ACTOR),
      setManualMatch(String(b._id), [String(p._id)], ACTOR),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await BankStatementLine.countDocuments({ matchedPostingIds: p._id })).toBe(1);
    // the loser stays UNMATCHED
    expect(await BankStatementLine.countDocuments({ matchStatus: "UNMATCHED" })).toBe(1);
  });

  test("the database refuses a second line holding the same posting", async () => {
    const p = await bankPosting("2026-06-10", 900);
    await applyStatementImport(csv("10/06/2026,,Dep A,,,900,1900", "11/06/2026,,Dep B,,,900,2800"), "a.csv", ACTOR);
    await BankStatementLine.updateMany({}, { $set: { matchStatus: "UNMATCHED", statusRank: 0, matchedPostingIds: [] } });
    const [a, b] = await BankStatementLine.find().sort({ txnDate: 1 });
    await BankStatementLine.updateOne({ _id: a._id }, { $set: { matchedPostingIds: [p._id], matchStatus: "MANUAL" } });
    await expect(BankStatementLine.updateOne({ _id: b._id }, { $set: { matchedPostingIds: [p._id], matchStatus: "MANUAL" } })).rejects.toThrow(/duplicate key/);
  });

  test("reversing a matched posting sends its line back to UNMATCHED with a note", async () => {
    const p = await bankPosting("2026-06-10", 1500);
    await applyStatementImport(csv("10/06/2026,,Dep,,,1500,2500"), "a.csv", ACTOR);
    expect((await BankStatementLine.findOne())!.matchStatus).toBe("AUTO");
    await reversePosting(String(p._id), { ...ACTOR, role: "PRINCIPAL" });
    const line = (await BankStatementLine.findOne())!;
    expect(line.matchStatus).toBe("UNMATCHED");
    expect(line.statusRank).toBe(0);
    expect(line.matchedPostingIds).toHaveLength(0);
    expect(line.note).toBe(REVERSED_NOTE);
    // and the reversed posting is not offered again
    expect(await candidatePostingsForLine(String(line._id))).toEqual([]);
  });

  test("a line matched to several postings is released whole when one of them is reversed; unrelated lines stay", async () => {
    const p1 = await bankPosting("2026-06-10", 300);
    await bankPosting("2026-06-10", 200);
    await bankPosting("2026-06-10", 50);
    await applyStatementImport(csv("10/06/2026,,Dep,,,500,1500", "10/06/2026,,Other,,,50,1550"), "a.csv", ACTOR);
    const multi = (await BankStatementLine.findOne({ credit: 500 }))!;
    expect(multi.matchedPostingIds).toHaveLength(2);
    await reversePosting(String(p1._id), { ...ACTOR, role: "PRINCIPAL" });
    expect((await BankStatementLine.findOne({ credit: 500 }))!.matchStatus).toBe("UNMATCHED");
    expect((await BankStatementLine.findOne({ credit: 500 }))!.matchedPostingIds).toHaveLength(0);
    expect((await BankStatementLine.findOne({ credit: 50 }))!.matchStatus).toBe("AUTO");
  });
});

describe("statement balance for a date", () => {
  beforeEach(async () => {
    await applyStatementImport(
      csv(
        "10/06/2026,10/06/2026,Deposit,,,100,1100",
        "10/06/2026,10/06/2026,Fee,,30,,1070",
        "12/06/2026,12/06/2026,Deposit,,,50,1120",
      ),
      "a.csv",
      ACTOR,
    );
  });
  test("the LAST line of the day wins", async () => {
    expect(await statementBalanceForDate("2026-06-10")).toMatchObject({ balance: 1070, source: "STATEMENT", lineDate: "2026-06-10" });
  });
  test("a day with no line carries the previous closing forward and says so", async () => {
    expect(await statementBalanceForDate("2026-06-11")).toMatchObject({ balance: 1070, source: "STATEMENT_CARRIED", lineDate: "2026-06-10" });
  });
  test("a day AFTER the newest uploaded line is not covered by any upload → null (no stale carry-forward)", async () => {
    expect(await statementBalanceForDate("2026-06-12")).toMatchObject({ balance: 1120, source: "STATEMENT" });
    expect(await statementBalanceForDate("2026-06-13")).toBeNull();
    expect(await statementBalanceForDate("2026-06-30")).toBeNull();
  });
  test("once a later upload runs past the gap, the carried figure appears with its lineDate", async () => {
    await applyStatementImport(csv("20/06/2026,20/06/2026,Deposit,,,10,1130"), "later.csv", ACTOR);
    expect(await statementBalanceForDate("2026-06-15")).toMatchObject({ balance: 1120, source: "STATEMENT_CARRIED", lineDate: "2026-06-12" });
    expect(await statementBalanceForDate("2026-06-30")).toBeNull();
  });
  test("before the first line there is nothing", async () => {
    expect(await statementBalanceForDate("2026-06-09")).toBeNull();
  });
});

describe("permissions — every bank-statement resolver is gated", () => {
  const src = readFileSync(path.join(__dirname, "..", "modules", "finance", "resolvers", "bankStatement.ts"), "utf8");
  const re = /builder\.(query|mutation)Field\(\s*"([^"]+)"/g;
  const hits: Array<{ kind: string; name: string; start: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) hits.push({ kind: m[1], name: m[2], start: m.index });
  const body = (i: number) => src.slice(hits[i].start, i + 1 < hits.length ? hits[i + 1].start : src.length);

  test("reads the expected fields", () => {
    expect(hits.map((h) => h.name).sort()).toEqual(
      ["autoMatchBankStatement", "bankStatementCandidates", "bankStatementLinesPage", "bankStatementPendingNotes", "bankStatementPendingUploadsPage", "bankStatementRequestLines", "bankStatementSummary", "ignoreBankStatementLine", "importBankStatement", "previewBankStatementImport", "setBankStatementMatch", "updateBankStatementLine"].sort(),
    );
  });
  test.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])("field #%i names its permission (queries: view, mutations: create) and no role check", (i) => {
    expect(hits[i]).toBeDefined();
    // The stored file of a waiting upload is the Principal's to read.
    const want = hits[i].name === "bankStatementRequestLines" ? "finance_ledger:reverse" : hits[i].kind === "query" ? "reconciliation:view" : "reconciliation:create";
    expect(body(i)).toContain(`authScopes: { hasPermission: "${want}" }`);
    expect(body(i)).not.toMatch(/isAdminStaff|role\s*===/);
  });
  test("Office holds both, teachers and guardians neither", () => {
    for (const p of ["reconciliation:view", "reconciliation:create"] as const) {
      expect(roleHasPermission("OFFICE", p)).toBe(true);
      expect(roleHasPermission("TEACHER", p)).toBe(false);
      expect(roleHasPermission("GUARDIAN", p)).toBe(false);
    }
  });
  test("the directory has the resolver file (guard reads something)", () => {
    expect(readdirSync(path.join(__dirname, "..", "modules", "finance", "resolvers"))).toContain("bankStatement.ts");
  });
});
