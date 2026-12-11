/**
 * Bank statement lines (finance adoption S2): parser + auto-matcher. SYNTHETIC data only —
 * the repo is public, so no real names, amounts or account numbers appear here.
 */
import ExcelJS from "exceljs";
import {
  parseStatementGrid,
  parseStatementFile,
  parseCsvText,
  parseStatementDate,
  parseStatementAmount,
} from "../modules/finance/bankStatementParse";
import { autoMatch, bankCandidates, type MatchLine, type MatchPosting } from "../modules/finance/bankStatementMatch";
import { monthRange } from "../modules/finance/services/BankStatementService";

const HEADER = ["Trans Date", "Post Date", "Particulars", "Instrument No", "Debit Amount", "Credit Amount", "Balance"];
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe("parser — the bank's real layout (synthetic values)", () => {
  const grid = [
    ["", "Branch name", "", "", "", "", "", ""],
    ["", "Account Statement for the period of 01/11/2026 to 13/12/2026", "", "", "", "", "", ""],
    ["", "Account no 000", "", "", "", "", "", ""],
    [], [], [],
    ["", "Trans Date", "Post Date", "Particulars", "Instrument No", "Withdraw", "Deposit", "Balance"],
    ["", "01/11/26", "01/11/26", "B/F", " ", "0.00", "0.00", "100,000.00"],
    ["", "02/11/26", "02/11/26", "Inter bank transfer from X", "RRN:1", "0.00", "2,500.50", "102,500.50"],
    ["", "05/11/26", "05/11/26", "Cash withdrawal", " ", "1,000.00", "0.00", "101,500.50"],
    [],
    ["", "", "", "TOTAL", "", "1,000.00", "2,500.50", "101,500.50"],
    ["", "Page 1 of 1", "", "", "", "", "", ""],
  ];
  test("Withdraw/Deposit headers, dd/mm/yy text dates, comma amounts, B/F opening, TOTAL skipped", () => {
    const r = parseStatementGrid(grid);
    expect(r.openingBalance).toBe(100000);
    expect(r.lines).toHaveLength(2);
    expect(r.lines[0]).toMatchObject({ debit: 0, credit: 2500.5, balance: 102500.5, instrumentNo: "RRN:1" });
    expect(r.lines[0].txnDate.toISOString()).toBe("2026-11-02T00:00:00.000Z");
    expect(r.lines[1]).toMatchObject({ debit: 1000, credit: 0, balance: 101500.5, instrumentNo: "" });
  });
  test("a B/F row that carries a date is still not a line", () => {
    const g = grid.map((r) => r.slice());
    expect(parseStatementGrid(g).lines.map((l) => l.particulars)).not.toContain("B/F");
  });
  test("the same layout as an xlsx file", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("s");
    grid.forEach((r) => ws.addRow(r));
    const r = await parseStatementFile(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(r.openingBalance).toBe(100000);
    expect(r.lines).toHaveLength(2);
  });
});

describe("parser", () => {
  test("dates and amounts in the bank's styles", () => {
    expect(parseStatementDate("05/03/2026")?.toISOString()).toBe("2026-03-05T00:00:00.000Z");
    expect(parseStatementDate("05-Mar-2026")?.toISOString()).toBe("2026-03-05T00:00:00.000Z");
    expect(parseStatementDate("2026-03-05")?.toISOString()).toBe("2026-03-05T00:00:00.000Z");
    expect(parseStatementDate("31/02/2026")).toBeNull();
    expect(parseStatementDate("Total")).toBeNull();
    expect(parseStatementAmount("1,234.50")).toBe(1234.5);
    expect(parseStatementAmount("")).toBe(0);
    expect(parseStatementAmount("500 Dr")).toBe(-500);
    expect(parseStatementAmount("abc")).toBeNull();
  });

  test("finds the header under a title block, skips total rows, normalises newest-first", () => {
    const grid = [
      ["Statement of account", "", "", "", "", "", ""],
      [],
      HEADER,
      ["03/03/2026", "03/03/2026", "Cash deposit", "", "", "700", "1,700"],
      ["02/03/2026", "02/03/2026", "Cheque paid", "CHQ1", "300", "", "1,000"],
      ["Total", "", "", "", "300", "700", ""],
    ];
    const { lines } = parseStatementGrid(grid);
    expect(lines).toHaveLength(2);
    expect(lines[0].txnDate.toISOString().slice(0, 10)).toBe("2026-03-02");
    expect(lines[0]).toMatchObject({ debit: 300, credit: 0, balance: 1000, instrumentNo: "CHQ1", rowNo: 0 });
    expect(lines[1]).toMatchObject({ credit: 700, balance: 1700, rowNo: 1 });
  });

  test("missing columns → a readable error", () => {
    expect(() => parseStatementGrid([["a", "b"], ["1", "2"]])).toThrow(/columns not found/);
  });

  test("csv with quotes", () => {
    expect(parseCsvText('a,"b,c",d\r\n1,"he said ""hi""",3\n')).toEqual([
      ["a", "b,c", "d"],
      ["1", 'he said "hi"', "3"],
    ]);
  });

  test("csv file and xlsx file give the same lines; .xls is refused clearly", async () => {
    const csv = [HEADER.join(","), "01/04/2026,01/04/2026,Deposit,,,2000,2000", "02/04/2026,02/04/2026,Fee,,50,,1950"].join("\n");
    const a = await parseStatementFile(Buffer.from(csv));
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("s");
    ws.addRow(HEADER);
    ws.addRow([d("2026-04-01"), d("2026-04-01"), "Deposit", "", null, 2000, 2000]);
    ws.addRow([d("2026-04-02"), d("2026-04-02"), "Fee", "", 50, null, 1950]);
    const b = await parseStatementFile(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(b.lines.map((l) => [l.txnDate.toISOString(), l.debit, l.credit, l.balance])).toEqual(
      a.lines.map((l) => [l.txnDate.toISOString(), l.debit, l.credit, l.balance]),
    );
    const xls = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]);
    await expect(parseStatementFile(xls)).rejects.toThrow(/\.xlsx|\.csv/);
  });
});

const posting = (id: string, date: string, amount: number, extra: Partial<MatchPosting> = {}): MatchPosting => ({
  id, date: d(date), kind: "FEE_COLLECTION", mode: "BANK", amount, ...extra,
});
const line = (id: string, date: string, credit: number, extra: Partial<MatchLine> = {}): MatchLine => ({
  id, txnDate: d(date), debit: 0, credit, particulars: "Deposit", ...extra,
});

describe("auto-match", () => {
  test("one posting, same amount, within 3 days", () => {
    const c = bankCandidates([posting("p1", "2026-05-10", 1500)]);
    expect(autoMatch([line("l1", "2026-05-12", 1500)], c)).toEqual([{ lineId: "l1", postingIds: ["p1"] }]);
  });

  test("outside the window, wrong amount or wrong direction → no match", () => {
    const c = bankCandidates([posting("p1", "2026-05-10", 1500)]);
    expect(autoMatch([line("l1", "2026-05-14", 1500)], c)).toEqual([]);
    expect(autoMatch([line("l1", "2026-05-10", 1400)], c)).toEqual([]);
    expect(autoMatch([{ ...line("l1", "2026-05-10", 0), debit: 1500 }], c)).toEqual([]);
  });

  test("an expense (money out) matches a debit line", () => {
    const c = bankCandidates([{ id: "e1", date: d("2026-05-10"), kind: "EXPENSE", mode: "BANK", amount: 800 }]);
    expect(autoMatch([{ ...line("l1", "2026-05-11", 0), debit: 800 }], c)).toEqual([{ lineId: "l1", postingIds: ["e1"] }]);
  });

  test("one deposit = several receipts", () => {
    const c = bankCandidates([posting("p1", "2026-05-10", 1000), posting("p2", "2026-05-10", 2500), posting("p3", "2026-05-11", 700)]);
    const r = autoMatch([line("l1", "2026-05-11", 3500)], c);
    expect(r).toHaveLength(1);
    expect(r[0].postingIds.sort()).toEqual(["p1", "p2"]);
  });

  test("ambiguous cases are never matched", () => {
    // two postings of the same amount
    expect(autoMatch([line("l1", "2026-05-10", 1500)], bankCandidates([posting("p1", "2026-05-10", 1500), posting("p2", "2026-05-11", 1500)]))).toEqual([]);
    // two equal lines, one posting
    expect(autoMatch([line("l1", "2026-05-10", 1500), line("l2", "2026-05-11", 1500)], bankCandidates([posting("p1", "2026-05-10", 1500)]))).toEqual([]);
    // two different subsets give the same total
    const c = bankCandidates([posting("a", "2026-05-10", 100), posting("b", "2026-05-10", 200), posting("c", "2026-05-10", 150), posting("d", "2026-05-10", 150)]);
    expect(autoMatch([line("l1", "2026-05-10", 300)], c)).toEqual([]);
  });

  test("a voucher number in the line text settles an otherwise ambiguous pair", () => {
    const c = bankCandidates([
      posting("p1", "2026-05-10", 1500, { voucherNo: "RCP-0042" }),
      posting("p2", "2026-05-10", 1500, { voucherNo: "RCP-0043" }),
    ]);
    expect(autoMatch([line("l1", "2026-05-10", 1500, { particulars: "Deposit ref RCP-0043" })], c)).toEqual([{ lineId: "l1", postingIds: ["p2"] }]);
  });

  test("a posting is used by at most one line", () => {
    const c = bankCandidates([posting("p1", "2026-05-10", 1500), posting("p2", "2026-05-10", 900)]);
    const r = autoMatch([line("l1", "2026-05-10", 1500), line("l2", "2026-05-10", 900)], c);
    expect(r).toEqual([{ lineId: "l1", postingIds: ["p1"] }, { lineId: "l2", postingIds: ["p2"] }]);
  });
});

test("monthRange", () => {
  expect(monthRange("2026-02").to.toISOString()).toBe("2026-02-28T23:59:59.999Z");
  expect(() => monthRange("2026-13")).toThrow();
});
