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
import { applyStatementImport, setLineNotes } from "../modules/finance/services/BankStatementService";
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

  it("warns on a broken balance chain, a gap from the saved lines, and a file that changes nothing", async () => {
    await applyStatementImport(FILE, "june.csv", principal);
    const gap = await askUpload(csv("05/06/2026,05/06/2026,Deposit,,,100,99100"), "gap.csv");
    expect(gap.details.join("\n")).toContain("শেষ সংরক্ষিত লাইনের");
    const broken = await askUpload(csv("03/06/2026,,Deposit,,,100,11050", "04/06/2026,,Deposit,,,100,12000"), "broken.csv");
    expect(broken.details.join("\n")).toContain("চলতি ব্যালেন্স");
    expect(broken.details.join("\n")).not.toContain("শেষ সংরক্ষিত লাইনের");
    const nothing = await askUpload(FILE, "june.csv");
    expect(nothing.details.join("\n")).toContain("কিছুই বদলাবে না");
    await approve(String(nothing._id), null, principal);
    expect(await count()).toBe(2);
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
