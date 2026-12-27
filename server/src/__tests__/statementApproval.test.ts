/**
 * Bank statement upload and bank line details need the Principal (owner 27 Dec 2026).
 * Real in-memory MongoDB and real services; synthetic data only (public repo).
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

const mockEmit = jest.fn().mockResolvedValue({ created: true });
jest.mock("../modules/notifications/services/NotificationService", () => ({ emit: (input: unknown) => mockEmit(input) }));

import { builder } from "../schema";
import "../modules/finance/resolvers/financeChange";
import "../modules/finance/resolvers/bankStatement";
import { BankStatementLine } from "../modules/finance/models/BankStatementLine";
import { BankStatementUpload } from "../modules/finance/models/BankStatementUpload";
import { FinanceChangeRequest } from "../modules/finance/models/FinanceChangeRequest";
import { Audit } from "../modules/platform/models/Audit";
import { applyStatementImport, reviewStatement, setLineNotes, statementBalanceForDate } from "../modules/finance/services/BankStatementService";
import { statementRequestLines } from "../modules/finance/services/BankStatementPendingService";
import {
  requestChange,
  approveUndoRequest as approve,
  refuseUndoRequest as refuse,
  STALE_REQUEST,
} from "../modules/finance/services/FinanceChangeRequestService";
import { flushOnlineRefreshesForTest } from "../modules/finance/services/OnlineSettlementService";

let mongo: MongoMemoryServer;
const office = { userId: String(new Types.ObjectId()), role: "OFFICE" };
const principal = { userId: String(new Types.ObjectId()), role: "PRINCIPAL" };
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const NEEDS = /প্রধান শিক্ষকের অনুমতি লাগে/;

builder.mutationField("_statementApprovalNoop", (t) => t.boolean({ resolve: () => true }));
const schema = builder.toSchema();
const gql = (source: string, who: { userId: string; role: string }, variableValues?: Record<string, unknown>): Promise<ExecutionResult> =>
  graphql({ schema, source, variableValues, contextValue: { auth: who } }) as Promise<ExecutionResult>;
/** graphql-js hands back null-prototype objects. */
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([BankStatementLine.init(), BankStatementUpload.init(), FinanceChangeRequest.init()]);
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

const HEAD = "Trans Date,Post Date,Particulars,Instrument No,Debit Amount,Credit Amount,Balance";
const csv = (...rows: string[]) => Buffer.from([HEAD, ...rows].join("\n")).toString("base64");
const FILE = csv("01/06/2026,01/06/2026,Deposit,,,1000,11000", "02/06/2026,02/06/2026,Fee,,50,,10950");

const askUpload = (fileBase64 = FILE, filename = "june.csv") =>
  requestChange({ targetKind: "BANK_STATEMENT_IMPORT", payload: { fileBase64, filename }, reason: "June statement" }, office);
const count = () => BankStatementLine.countDocuments();
const statusOf = async (id: unknown) => (await FinanceChangeRequest.findById(id))!.status;

describe("statement upload", () => {
  it("a non-Principal upload writes no line, directly or by asking; an old app is told why", async () => {
    await expect(applyStatementImport(FILE, "june.csv", office)).rejects.toThrow(NEEDS);
    const res = await gql("mutation($f: String!) { importBankStatement(fileBase64: $f) { inserted } }", office, { f: FILE });
    expect(res.errors?.[0].message).toMatch(NEEDS);
    const req = await askUpload();
    expect(await count()).toBe(0);
    expect(await Audit.countDocuments({ eventKind: "BANK_STATEMENT_IMPORTED" })).toBe(0);
    const stored = await BankStatementUpload.findOne().select("+bytes");
    expect(stored!.bytes.toString("base64")).toBe(FILE);
    expect(req.payload).not.toContain(FILE);
    expect(req.details).toEqual(
      expect.arrayContaining(["ফাইল: june.csv", "সময়: 2026-06-01 থেকে 2026-06-02", "সারি: নতুন 2টি, আগের 0টি", "মোট জমা: ৳1,000", "মোট উত্তোলন: ৳50", "শুরুর ব্যালেন্স: ৳10,000", "শেষ ব্যালেন্স: ৳10,950"]),
    );
    expect(req.details.join()).not.toContain("সতর্কতা");
    expect(JSON.parse(req.payload).warnings).toEqual([]);
  });

  it("approval writes exactly the stored file, once, on a double tap too", async () => {
    const id = String((await askUpload())._id);
    await expect(approve(id, null, office)).rejects.toThrow(/প্রধান শিক্ষক/);
    const taps = await Promise.allSettled([approve(id, null, principal), approve(id, null, principal)]);
    expect(taps.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(approve(id, null, principal)).rejects.toThrow(/আগেই/);
    const lines = await BankStatementLine.find().sort({ rowNo: 1 }).lean();
    expect(lines.map((l) => [l.particulars, l.credit, l.debit, l.balance, l.importBatch, String(l.enteredByUserId)])).toEqual([
      ["Deposit", 1000, 0, 11000, id, office.userId],
      ["Fee", 0, 50, 10950, id, office.userId],
    ]);
    // Stopped after the write, before it was recorded: finishing adds nothing.
    await FinanceChangeRequest.updateOne({ _id: id }, { $set: { resultId: null, applyingAt: null } });
    expect((await approve(id, null, principal)).resultId).toBe(id);
    expect(await count()).toBe(2);
  });

  it("an approval cut off after the insert is finished, not reopened", async () => {
    const id = String((await askUpload())._id);
    const spy = jest.spyOn(BankStatementUpload, "updateOne").mockImplementationOnce((() => {
      throw new Error("disk full");
    }) as never);
    await expect(approve(id, null, principal)).rejects.toThrow("disk full");
    spy.mockRestore();
    expect(await statusOf(id)).toBe("APPROVED");
    expect((await approve(id, null, principal)).resultId).toBe(id);
    expect(await count()).toBe(2);
  });

  it("reject writes nothing and keeps the file", async () => {
    const id = String((await askUpload())._id);
    await refuse(id, "wrong file", principal);
    expect(await count()).toBe(0);
    expect(await BankStatementUpload.countDocuments()).toBe(1);
    await expect(approve(id, null, principal)).rejects.toThrow(/আগেই/);
  });

  it("refuses as stale when the new lines differ from what was shown", async () => {
    const id = String((await askUpload())._id);
    await applyStatementImport(csv("01/06/2026,01/06/2026,Deposit,,,1000,11000"), "one.csv", principal);
    await expect(approve(id, null, principal)).rejects.toThrow(STALE_REQUEST);
    expect(await count()).toBe(1);
    expect(await statusOf(id)).toBe("REFUSED");
  });

  it("the same file cannot wait twice", async () => {
    await askUpload();
    await expect(askUpload(FILE, "again.csv")).rejects.toThrow(/আগেই/);
    expect(await FinanceChangeRequest.countDocuments()).toBe(1);
    expect(await BankStatementUpload.countDocuments()).toBe(1);
  });

  it("the Principal uploads directly and does not ask", async () => {
    expect((await applyStatementImport(FILE, "june.csv", principal)).inserted).toBe(2);
    await expect(
      requestChange({ targetKind: "BANK_STATEMENT_IMPORT", payload: { fileBase64: FILE }, reason: "x" }, principal),
    ).rejects.toThrow(/সরাসরি/);
  });

  it("approval takes no file from the client; only the Principal reads the stored lines", async () => {
    const id = String((await askUpload())._id);
    const other = csv("09/06/2026,09/06/2026,Forged,,,999999,999999");
    const tampered = await gql(
      "mutation($id: String!, $f: String!) { approveFinanceChangeRequest(requestId: $id, fileBase64: $f) { id } }",
      principal,
      { id, f: other },
    );
    expect(tampered.errors).toBeDefined();
    expect(await count()).toBe(0);
    const q = "query($id: String!) { bankStatementRequestLines(requestId: $id) { total rows { particulars isNew } } }";
    expect((await gql(q, office, { id })).errors).toBeDefined();
    expect(plain((await gql(q, principal, { id })).data?.bankStatementRequestLines)).toEqual({
      total: 2,
      rows: [{ particulars: "Deposit", isNew: true }, { particulars: "Fee", isNew: true }],
    });
    const waiting = await gql("query { bankStatementPendingUploadsPage { total rows { filename requestId } } }", office);
    expect(plain(waiting.data?.bankStatementPendingUploadsPage)).toEqual({ total: 1, rows: [{ filename: "june.csv", requestId: id }] });
    await approve(id, null, principal);
    expect((await BankStatementLine.find().lean()).map((l) => l.particulars).sort()).toEqual(["Deposit", "Fee"]);
  });
});

/** What the approval card shows for a waiting upload: the warnings as they stand now. */
const warningsOf = async (requestId: string) =>
  (await statementRequestLines(requestId, {}, principal)).warnings.map((w) => w.key);
const codes = (keys: string[]) => [...new Set(keys.map((k) => k.split(":")[0]))].sort();
const reviewCodes = async (file: string) => (await reviewStatement(file)).warnings.map((w) => w.code).sort();
const save = (...rows: string[]) => applyStatementImport(csv(...rows), "saved.csv", principal);

const JAN = ["05/01/2026,,Jan A,,,100,1100", "20/01/2026,,Jan B,,,100,1200"];
const FEB = ["05/02/2026,,Feb A,,,100,1300", "20/02/2026,,Feb B,,,100,1400"];
const MAR = ["05/03/2026,,Mar A,,,100,1500", "20/03/2026,,Mar B,,,100,1600"];

describe("statement warnings, against the saved lines on both sides", () => {
  it("an honest back-filled month gives no warning, nor does a later month or the rest of a part-saved day", async () => {
    await save(...JAN, ...MAR);
    expect(await reviewCodes(csv(...FEB))).toEqual([]);
    // With the saved lines around it in the file too.
    expect(await reviewCodes(csv(JAN[1], ...FEB, MAR[0]))).toEqual([]);
    expect(await reviewCodes(csv("05/04/2026,,Apr,,,100,1700"))).toEqual([]);
    expect(await reviewCodes(csv("20/03/2026,,Mar C,,,100,1700"))).toEqual([]);
    expect(await reviewCodes(csv("05/12/2025,,Dec,,,100,1000"))).toEqual([]);
  });

  it("a day back-filled after its later lines is still read in balance order", async () => {
    await save("10/01/2026,,Second,,,100,1200");
    await save("10/01/2026,,First,,,100,1100");
    expect(await reviewCodes(csv("11/01/2026,,Next day,,,100,1300"))).toEqual([]);
  });

  it("a backdated line whose balance fits the newest line is warned about", async () => {
    await save(...JAN, ...MAR);
    expect(await reviewCodes(csv("06/01/2026,,Forged,,,100,1700"))).toEqual(["AFTER", "BEFORE", "INSIDE"]);
    // Before everything saved: only the line after it can be checked.
    expect(await reviewCodes(csv("01/12/2025,,Forged,,,100,1700"))).toEqual(["AFTER"]);
    const inside = (await reviewStatement(csv("06/01/2026,,Forged,,,100,1200"))).warnings;
    expect(inside.map((w) => w.code)).toContain("INSIDE");
    expect(inside[0]).toMatchObject({ from: "2026-01-06", to: "2026-01-06" });
  });

  it("warns on a future date, dates going backwards, a broken chain and a file that changes nothing", async () => {
    expect(await reviewCodes(csv("05/06/2090,,Deposit,,,100,1100"))).toEqual(["FUTURE"]);
    expect(await reviewCodes(csv("05/06/2026,,A,,,100,1100", "03/06/2026,,B,,,100,1200", "07/06/2026,,C,,,100,1300"))).toEqual(["BACKWARDS"]);
    expect(await reviewCodes(csv("05/06/2026,,A,,,100,1100", "06/06/2026,,B,,,100,5000"))).toEqual(["CHAIN"]);
    await save(...JAN);
    expect(await reviewCodes(csv(...JAN))).toEqual(["NOTHING"]);
  });

  it("a newest-first file is turned round first", async () => {
    await save(...JAN, ...MAR);
    expect(await reviewCodes(csv(FEB[1], FEB[0]))).toEqual([]);
    expect(await reviewCodes(csv(MAR[1], MAR[0], FEB[1], FEB[0]))).toEqual([]);
  });

  it("two files waiting together, the second forged: its new warning stops the approval until it was shown", async () => {
    await save(...JAN);
    const honest = String((await askUpload(csv(...FEB), "feb.csv"))._id);
    const forged = String((await askUpload(csv("25/01/2026,,Forged,,,900,2100"), "forged.csv"))._id);
    expect(await warningsOf(forged)).toEqual([]);
    await approve(honest, null, principal);
    const now = await warningsOf(forged);
    expect(codes(now)).toEqual(["AFTER", "INSIDE"]);
    // The card still showed none; so does an app that sends nothing.
    await expect(approve(forged, null, principal, [])).rejects.toThrow(/নতুন সতর্কতা.*পরের সংরক্ষিত/);
    await expect(approve(forged, null, principal)).rejects.toThrow(/নতুন সতর্কতা/);
    expect(await statusOf(forged)).toBe("PENDING");
    expect(await count()).toBe(4);
    const m = "mutation($id: String!, $w: [String!]) { approveFinanceChangeRequest(requestId: $id, shownWarnings: $w) { status } }";
    expect((await gql(m, principal, { id: forged, w: now })).errors).toBeUndefined();
    expect(await count()).toBe(5);
  });

  it("an honest later month sent before an earlier one is approved does not go stale", async () => {
    await save(...JAN);
    const march = String((await askUpload(csv(...MAR), "mar.csv"))._id);
    const feb = String((await askUpload(csv(...FEB), "feb.csv"))._id);
    expect(codes(await warningsOf(march))).toEqual(["BEFORE"]);
    await approve(feb, null, principal);
    expect(await warningsOf(march)).toEqual([]);
    await approve(march, null, principal, []);
    expect(await count()).toBe(6);
  });

  it("the other order: the later month approved first, knowingly, then the earlier one is clean", async () => {
    await save(...JAN);
    const march = String((await askUpload(csv(...MAR), "mar.csv"))._id);
    const feb = String((await askUpload(csv(...FEB), "feb.csv"))._id);
    await approve(march, null, principal);
    expect(await warningsOf(feb)).toEqual([]);
    await approve(feb, null, principal);
    expect(await count()).toBe(6);
  });

  it("the same file can be sent again after a refusal and after an approval", async () => {
    await refuse(String((await askUpload())._id), "no", principal);
    await approve(String((await askUpload())._id), null, principal);
    const again = await askUpload();
    expect(again.details.join()).toContain("কিছুই বদলাবে না");
    await approve(String(again._id), null, principal);
    expect(await count()).toBe(2);
    expect(await BankStatementUpload.countDocuments()).toBe(1);
  });

  it("a cut-off with only some lines in is finished, and the audit counts the whole batch", async () => {
    const id = String((await askUpload())._id);
    const real = BankStatementLine.insertMany.bind(BankStatementLine) as (docs: unknown[]) => Promise<unknown>;
    const spy = jest.spyOn(BankStatementLine, "insertMany").mockImplementationOnce((async (docs: unknown[]) => {
      await real(docs.slice(0, 1));
      throw new Error("disk full");
    }) as never);
    await expect(approve(id, null, principal)).rejects.toThrow("disk full");
    spy.mockRestore();
    expect(await count()).toBe(1);
    expect(await statusOf(id)).toBe("APPROVED");
    await approve(id, null, principal);
    expect(await count()).toBe(2);
    const audit = (await Audit.findOne({ eventKind: "BANK_STATEMENT_IMPORTED" }).lean())!;
    expect(audit.meta).toMatchObject({ inserted: 2, duplicates: 0 });
  });

  it("every line of a long file can be read, 50 a page", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => `01/06/2026,,Line ${i + 1},,,10,${1000 + (i + 1) * 10}`);
    const id = String((await askUpload(csv(...rows), "long.csv"))._id);
    const q = "query($id: String!, $p: Int) { bankStatementRequestLines(requestId: $id, page: $p, pageSize: 500) { total pageSize rows { particulars } } }";
    const page = async (p: number) => plain((await gql(q, principal, { id, p })).data?.bankStatementRequestLines);
    const [first, last] = [await page(1), await page(3)];
    expect([first.total, first.pageSize, first.rows.length, first.rows[0].particulars]).toEqual([120, 50, 50, "Line 1"]);
    expect([last.rows.length, last.rows[19].particulars]).toEqual([20, "Line 120"]);
    expect((await gql(q, office, { id, p: 1 })).errors).toBeDefined();
  });
});

describe("approvals side by side, resumed approvals, the day's balance", () => {
  const wipe = () => Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));

  it("two files approved at the same moment: the second is checked against what the first wrote (10 times)", async () => {
    for (let i = 0; i < 10; i++) {
      await wipe();
      await save(...JAN);
      const honest = String((await askUpload(csv(...FEB), "feb.csv"))._id);
      const forged = String((await askUpload(csv("25/01/2026,,Forged,,,900,2100"), "forged.csv"))._id);
      const res = await Promise.allSettled([approve(honest, null, principal, []), approve(forged, null, principal, [])]);
      expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(String((res.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toMatch(/নতুন সতর্কতা/);
      expect(await FinanceChangeRequest.countDocuments({ status: "PENDING" })).toBe(1);
    }
  });

  it("a resumed approval with nothing written is checked again and stays open", async () => {
    await save(...JAN);
    const id = String((await askUpload(csv("25/01/2026,,Forged,,,900,2100"), "forged.csv"))._id);
    // Cut off after the claim, before any line went in.
    await FinanceChangeRequest.updateOne({ _id: id }, { $set: { status: "APPROVED", resultId: null, applyingAt: null } });
    await save(...FEB);
    await expect(approve(id, null, principal)).rejects.toThrow(/অ্যাপ আপডেট করুন/);
    expect(await statusOf(id)).toBe("PENDING");
    expect(await count()).toBe(4);
    const now = await warningsOf(id);
    await approve(id, null, principal, now);
    expect(await count()).toBe(5);
    const audit = (await Audit.findOne({ eventKind: "FINANCE_CHANGE_APPROVED" }).lean())!;
    expect(audit.meta!.acceptedWarnings).toEqual(now);
  });

  it("the day's balance follows the running balance, not the upload order", async () => {
    await save("10/01/2026,,Second,,,100,1200");
    await save("10/01/2026,,First,,,100,1100");
    expect((await statementBalanceForDate("2026-01-10"))!.balance).toBe(1200);
  });

  it("a day from one file that adds up keeps its order across a gap, with no false warning after it", async () => {
    await save("05/01/2026,,Old,,,50,1050");
    await save("10/01/2026,,A,,,50,950", "10/01/2026,,B,,,100,1050", "10/01/2026,,C,,,50,1100", "10/01/2026,,D,,,50,1150");
    expect((await statementBalanceForDate("2026-01-10"))!.balance).toBe(1150);
    expect(await reviewCodes(csv("11/01/2026,,Next day,,,100,1250"))).toEqual([]);
  });

  it("a row with money both in and out is warned about", async () => {
    expect(await reviewCodes(csv("05/06/2026,,Both,,50,100,1100"))).toEqual(["BOTH"]);
  });
});

describe("bank line details", () => {
  const newLine = async (over: Record<string, unknown> = {}) =>
    String(
      (await BankStatementLine.create({
        txnDate: d("2026-12-03"), particulars: "DEPOSIT 55", credit: 500, balance: 1, importBatch: "b1", importedAt: new Date(), enteredByUserId: office.userId, ...over,
      }))._id,
    );
  const lineOf = async (id: string) => (await BankStatementLine.findById(id).lean())!;
  const ask = (lineId: string, payload: Record<string, unknown>) =>
    requestChange({ targetKind: "BANK_LINE_NOTES", payload: { lineId, ...payload }, reason: "typo" }, office);

  it("the first fill and the note are free", async () => {
    const id = await newLine();
    await setLineNotes(id, { claimedBy: "Syn A", eximusReceiptNo: "R1", note: "one" }, office);
    await setLineNotes(id, { claimedBy: "Syn A", eximusReceiptNo: "R1", note: "two" }, office);
    expect(await lineOf(id)).toMatchObject({ claimedBy: "Syn A", eximusReceiptNo: "R1", note: "two" });
    const audits = await Audit.find({ targetKind: "BankStatementLine" }).sort({ _id: 1 }).lean();
    expect(audits[1].meta!.fields).toEqual({
      claimedBy: { old: "Syn A", new: "Syn A" },
      eximusReceiptNo: { old: "R1", new: "R1" },
      note: { old: "one", new: "two" },
    });
  });

  it("changing or clearing a filled value needs approval, and nothing of that save is written", async () => {
    const id = await newLine({ claimedBy: "Syn A" });
    await expect(setLineNotes(id, { claimedBy: "Syn B" }, office)).rejects.toThrow(NEEDS);
    await expect(setLineNotes(id, { claimedBy: "" }, office)).rejects.toThrow(NEEDS);
    await expect(setLineNotes(id, { eximusReceiptNo: "R9", claimedBy: "Syn B", note: "n" }, office)).rejects.toThrow(NEEDS);
    const res = await gql('mutation($id: String!) { updateBankStatementLine(lineId: $id, claimedBy: "Syn B") { id } }', office, { id });
    expect(res.errors?.[0].message).toMatch(NEEDS);
    expect(await lineOf(id)).toMatchObject({ claimedBy: "Syn A", eximusReceiptNo: null, note: null });

    const req = await ask(id, { claimedBy: "Syn B", eximusReceiptNo: "R9" });
    expect(req.details).toEqual(expect.arrayContaining(["বিবরণ: DEPOSIT 55", "জমা: ৳500", "কার জমা (দাবিদার): Syn A → Syn B", "এক্সিমাস রশিদ নম্বর: নেই → R9"]));
    expect(await lineOf(id)).toMatchObject({ claimedBy: "Syn A", eximusReceiptNo: null });
    const rid = String(req._id);
    const taps = await Promise.allSettled([approve(rid, null, principal), approve(rid, null, principal)]);
    expect(taps.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await lineOf(id)).toMatchObject({ claimedBy: "Syn B", eximusReceiptNo: "R9" });
    const audit = (await Audit.findOne({ targetKind: "BankStatementLine" }).lean())!;
    expect(audit.meta!.fields).toMatchObject({ claimedBy: { old: "Syn A", new: "Syn B" }, eximusReceiptNo: { old: null, new: "R9" } });
  });

  it("a request that only fills an empty field is not one", async () => {
    await expect(ask(await newLine(), { claimedBy: "Syn A" })).rejects.toThrow(/সরাসরি/);
  });

  it("reject writes nothing; the Principal changes directly", async () => {
    const id = await newLine({ claimedBy: "Syn A" });
    await refuse(String((await ask(id, { claimedBy: "" }))._id), null, principal);
    expect((await lineOf(id)).claimedBy).toBe("Syn A");
    await setLineNotes(id, { claimedBy: "" }, principal);
    expect((await lineOf(id)).claimedBy).toBeNull();
  });

  it("two people filling one empty field at once: one wins", async () => {
    const id = await newLine();
    const res = await Promise.allSettled([
      setLineNotes(id, { claimedBy: "Syn A" }, office),
      setLineNotes(id, { claimedBy: "Syn B" }, { ...office, userId: String(new Types.ObjectId()) }),
    ]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const winner = res[0].status === "fulfilled" ? "Syn A" : "Syn B";
    expect((await lineOf(id)).claimedBy).toBe(winner);
    expect(await Audit.countDocuments({ targetKind: "BankStatementLine" })).toBe(1);
  });

  it("a value that moved since the request closes it as stale", async () => {
    const id = await newLine({ claimedBy: "Syn A" });
    const rid = String((await ask(id, { claimedBy: "Syn B" }))._id);
    await setLineNotes(id, { claimedBy: "Syn C" }, principal);
    await expect(approve(rid, null, principal)).rejects.toThrow(STALE_REQUEST);
    expect((await lineOf(id)).claimedBy).toBe("Syn C");
    expect(await statusOf(rid)).toBe("REFUSED");
  });

  it("the screen is told which lines wait, who asked and when", async () => {
    await mongoose.connection.collections.users.insertOne({ _id: new Types.ObjectId(office.userId), name: "Syn Office" });
    const id = await newLine({ claimedBy: "Syn A" });
    await ask(id, { claimedBy: "Syn B" });
    const res = await gql("query($ids: [String!]!) { bankStatementPendingNotes(lineIds: $ids) { targetId requestedByName } }", office, { ids: [id] });
    expect(plain(res.data?.bankStatementPendingNotes)).toEqual([{ targetId: id, requestedByName: "Syn Office" }]);
  });
});
