/** Finance adoption S1 — the PURE Eximus CSV parser + head map + planner (synthetic fixtures only). */
import { parseEximusCsv, parseAmount, parseEximusDate, splitCsv } from "../modules/finance/eximusParser";
import { planEximusImport, parseSidecar, headOf, sourceKey } from "../modules/finance/eximusImportPlan";
import { mapEximusHead } from "@scd/shared";
import { SYN_CSV } from "./eximusFixture";

describe("amounts and dates", () => {
  test("thousands commas, blanks, parentheses, junk", () => {
    expect(parseAmount("1,234.50")).toBe(1234.5);
    expect(parseAmount("")).toBe(0);
    expect(parseAmount("(50)")).toBe(-50);
    expect(parseAmount("12x")).toBeNull();
  });
  test("dd-mm-yyyy only, real dates only", () => {
    expect(parseEximusDate("05-03-2026")?.dateKey).toBe("2026-03-05");
    expect(parseEximusDate("31-02-2026")).toBeNull();
    expect(parseEximusDate("2026-03-05")).toBeNull();
  });
  test("quoted commas stay in one cell", () => {
    expect(splitCsv('a,"b, c",d')[0]).toEqual(["a", "b, c", "d"]);
  });
});

describe("parseEximusCsv", () => {
  const p = parseEximusCsv(SYN_CSV);
  test("first row is the opening even with literal words in its amount cells; footer is dropped", () => {
    expect(p.opening).toMatchObject({ dateKey: "2026-01-01", balance: 10000 });
    expect(p.rows).toHaveLength(10);
    expect(p.declaredTotals).toEqual({ deposit: 3650, withdrawal: 4150, closing: 9500 });
    expect(p.errors).toEqual([]);
  });
  test("branch filter defaults to Sylhet Branch (case-insensitive)", () => {
    expect(p.branchFilter).toBe("Sylhet Branch");
    expect(p.selected).toHaveLength(9);
    expect(parseEximusCsv(SYN_CSV, { branch: "other branch" }).selected).toHaveLength(1);
    expect(p.branchesInFile).toEqual(["Other Branch", "Sylhet Branch"]);
  });
  test("a clean chain has no breaks; closing = last balance", () => {
    expect(p.chainBreaks).toEqual([]);
    expect(p.closingBalance).toBe(9500);
  });
  test("a date window keeps its own closing and counts what it left out", () => {
    const q = parseEximusCsv(SYN_CSV, { to: "2026-01-04" });
    expect(q.selected).toHaveLength(5);
    expect(q.outOfRange).toBe(4);
    expect(q.closingBalance).toBe(9150);
  });
  test("a broken chain is reported with expected vs actual", () => {
    const q = parseEximusCsv(SYN_CSV.replace('"12,500.00"', '"12,400.00"'));
    expect(q.chainBreaks[0]).toMatchObject({ rowNo: 2, expected: 12500, actual: 12400 });
  });
  test("lineNo counts within (branch, day, voucher): same voucher on another day is line 1 again, twice on one day is 1 and 2", () => {
    expect(p.rows.filter((r) => r.voucherNo === "V-1001").map((r) => r.lineNo)).toEqual([1, 1]);
    const q = parseEximusCsv(
      '"01-01-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","0.00"\n' +
        '"02-01-2026","Tuition Fee","V-7","Sylhet Branch","10.00","","10.00"\n' +
        '"02-01-2026","Tuition Fee","V-7","Sylhet Branch","5.00","","15.00"\n' +
        '"02-01-2026","Tuition Fee","V-7","Other Branch","1.00","","16.00"',
    );
    expect(q.rows.map((r) => r.lineNo)).toEqual([1, 2, 1]);
  });
  test("the same Sylhet line has the same key in a full export and in a later slice with other branches' rows", () => {
    const full = parseEximusCsv(SYN_CSV).selected.find((r) => r.voucherNo === "V-1002")!;
    const slice = parseEximusCsv(
      '"03-01-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","12,000.00"\n' +
        '"03-01-2026","Tuition Fee","V-5","Other Branch","5.00","","12,005.00"\n' +
        '"03-01-2026","RentOffice, ground floor","V-1002","Sylhet Branch","","3,000.00","9,005.00"',
    ).selected[0];
    expect(slice.dateKey).toBe("2026-01-03"); // a different date → a different row (no collision)
    const same = parseEximusCsv(
      '"02-01-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","12,500.00"\n' +
        '"02-01-2026","Tuition Fee","V-5","Other Branch","5.00","","12,505.00"\n' +
        '"02-01-2026","RentOffice, ground floor","V-1002","Sylhet Branch","","3,000.00","9,505.00"',
    ).selected[0];
    expect(sourceKey(same.branch, same.dateKey, same.voucherNo, same.lineNo)).toBe(sourceKey(full.branch, full.dateKey, full.voucherNo, full.lineNo));
  });
  test("the opening row is found by its particulars; a file without one is fatal and plans nothing", () => {
    const q = parseEximusCsv('"02-01-2026","Tuition Fee","V-1","Sylhet Branch","10.00","","10.00"');
    expect(q.opening).toBeNull();
    expect(q.fatal).toMatch(/Opening Balance/);
    expect(q.rows).toHaveLength(0);
    expect(planEximusImport({ parsed: q, ledger: "CASH", existingKeys: new Set(), sidecar: new Map(), knownSchoolIds: new Set() })).toEqual([]);
    // an opening row with real money in its cells is a movement, not an opening
    expect(parseEximusCsv('"01-01-2026","Opening Balance","V","Sylhet Branch","5.00","","5.00"').fatal).toMatch(/Opening Balance/);
  });
  test("a branch that is not in the file is fatal", () => {
    expect(parseEximusCsv(SYN_CSV, { branch: "Dhaka Branch" }).fatal).toMatch(/not in the file/);
    expect(p.fatal).toBeNull();
  });
  test("a bad date/number row is an error, not a crash", () => {
    expect(parseEximusCsv(SYN_CSV + '\nxx,Rent,V-9,Sylhet Branch,,5.00,1').errors).toHaveLength(1);
  });
  test("a header row is honoured when present", () => {
    const q = parseEximusCsv("Date,Particulars,Voucher,Branch,Deposit,Withdrawal,Running Balance\n01-01-2026,Opening Balance,,Sylhet Branch,,,100\n02-01-2026,Rent,V-1,Sylhet Branch,,10,90");
    expect(q.rows[0]).toMatchObject({ withdrawal: 10, balance: 90 });
  });
});

describe("head map + planner", () => {
  const plan = (over: Partial<Parameters<typeof planEximusImport>[0]> = {}) =>
    planEximusImport({ parsed: parseEximusCsv(SYN_CSV), ledger: "CASH", existingKeys: new Set(), sidecar: new Map(), knownSchoolIds: new Set(), ...over });
  const by = (items: ReturnType<typeof plan>, v: string, line = 1) => items.find((i) => i.row.voucherNo === v && i.row.lineNo === line)!;

  test("direction-aware longest prefix", () => {
    expect(mapEximusHead("Transport Fee", "IN")?.feeHead).toBe("TRANSPORT");
    expect(mapEximusHead("TransportVan repair", "OUT")?.expenseHead).toBe("TRANSPORT");
    expect(mapEximusHead("Books & StationeriesSold", "IN")?.kind).toBe("OTHER_INCOME");
    expect(mapEximusHead("Books & Stationery (Fees)", "IN")?.kind).toBe("FEE_COLLECTION");
    expect(mapEximusHead("BooksX", "IN")?.feeHead).toBe("BOOKS_STATIONERIES");
    expect(mapEximusHead("Others Fee", "IN")?.feeHead).toBe("OTHER");
    expect(mapEximusHead("OthersMisc", "OUT")?.expenseHead).toBe("OTHER");
    expect(mapEximusHead("Assets", "OUT")?.expenseHead).toBe("ASSETS");
    expect(mapEximusHead("Education Board Reg. Fees", "IN")?.incomeHead).toBe("EXAM_FEE");
    expect(mapEximusHead("Nothing like it", "IN")).toBeNull();
  });
  test("headOf takes the text before the first separator", () => {
    expect(headOf("Mystery Head - something")).toBe("Mystery Head");
  });
  test("every selected row lands in exactly one bucket; unmapped is never dropped", () => {
    const items = plan({ existingKeys: new Set([sourceKey("Sylhet Branch", "2026-01-02", "V-1002", 1)]), sidecar: new Map([["V-1001", { schoolId: "SYN-1", name: "Syn One" }]]), knownSchoolIds: new Set(["SYN-1"]) });
    expect(items).toHaveLength(9);
    const n = (a: string) => items.filter((i) => i.action === a).length;
    // V-1001 x2 fee, V-1005 deposit, V-1007 withdrawal, V-1008 zakat (pass-through), V-1009 exam fee = 6 NEW;
    // V-1002 duplicate; V-1003 unmapped; V-1006 IOU skipped (the Qard/IOU export carries it)
    expect([n("NEW"), n("DUPLICATE"), n("UNMAPPED"), n("SKIPPED")]).toEqual([6, 1, 1, 1]);
    expect(by(items, "V-1008").posting).toMatchObject({ kind: "OTHER_INCOME", incomeHead: "ZAKAT_RECEIVED" });
    expect(by(items, "V-1006").reason).toMatch(/Qard\/IOU/);
  });
  test("a fee keeps its fee head and links when the sidecar id is on the roster", () => {
    const items = plan({ sidecar: new Map([["V-1001", { schoolId: "SYN-1", name: "Syn One" }]]), knownSchoolIds: new Set(["SYN-1"]) });
    expect(by(items, "V-1001").posting).toMatchObject({ kind: "FEE_COLLECTION", feeHead: "TUITION", studentSchoolId: "SYN-1", studentName: "Syn One", studentLinked: true });
    expect(by(items, "V-1001").studentNotLinked).toBe(false);
  });
  test("a fee with a roster miss (or no id) is STILL a fee posting with its fee head, listed as not linked", () => {
    const items = plan({ sidecar: new Map([["V-1001", { schoolId: "GONE", name: "Left Student" }]]) });
    expect(by(items, "V-1001").posting).toMatchObject({ kind: "FEE_COLLECTION", feeHead: "TUITION", studentSchoolId: "GONE", studentLinked: false });
    expect(by(items, "V-1001").studentNotLinked).toBe(true);
    expect(plan().filter((i) => i.row.voucherNo === "V-1001").every((i) => i.studentNotLinked)).toBe(true);
  });
  test("transfers: Cash→Bank deposit and Bank→Cash withdrawal each import once, from the Cash export", () => {
    const items = plan();
    expect(by(items, "V-1005").posting).toMatchObject({ kind: "TRANSFER", mode: "CASH", toLedger: "BANK", movementHead: "BANK_DEPOSIT" });
    expect(by(items, "V-1007").posting).toMatchObject({ kind: "TRANSFER", mode: "BANK", toLedger: "CASH", movementHead: "BANK_WITHDRAWAL" });
    const bank = planEximusImport({ parsed: parseEximusCsv('"01-01-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","0.00"\n"02-01-2026","Transfer In from Cash (Syl)","V-1005","Sylhet Branch","1,000.00","","1,000.00"'), ledger: "BANK", existingKeys: new Set(), sidecar: new Map(), knownSchoolIds: new Set() });
    expect(bank[0].action).toBe("SKIPPED");
  });
  test("a transfer rule is applied only on the ledger whose side of the move the row is", () => {
    const csv = (ledgerRows: string) => parseEximusCsv('"01-01-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","0.00"\n' + ledgerRows);
    const row = '"02-01-2026","Transfer Out to Bank (Syl)","V-1","Sylhet Branch","","100.00","-100.00"';
    const back = '"03-01-2026","Transfer In from Bank (Syl)","V-2","Sylhet Branch","50.00","","-50.00"';
    const run = (ledger: string, r: string) => planEximusImport({ parsed: csv(r), ledger, existingKeys: new Set(), sidecar: new Map(), knownSchoolIds: new Set() })[0];
    expect(run("CASH", row).action).toBe("NEW");
    expect(run("ONLINE", row).action).toBe("UNMAPPED"); // BANK_DEPOSIT head on the wrong ledger
    expect(run("BANK", row).action).toBe("UNMAPPED");
    expect(run("CASH", back).action).toBe("NEW");
    expect(run("ONLINE", back).action).toBe("UNMAPPED"); // BANK_WITHDRAWAL head on the wrong ledger
    expect(run("BANK", back).action).toBe("UNMAPPED");
  });
  test("a negative deposit or withdrawal cell is INVALID, never posted", () => {
    const q = parseEximusCsv('"01-01-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","0.00"\n"02-01-2026","Tuition Fee","V-1","Sylhet Branch","-5.00","","-5.00"\n"02-01-2026","Rent","V-2","Sylhet Branch","","-7.00","2.00"');
    const items = planEximusImport({ parsed: q, ledger: "CASH", existingKeys: new Set(), sidecar: new Map(), knownSchoolIds: new Set() });
    expect(items.map((i) => i.action)).toEqual(["INVALID", "INVALID"]);
  });
  test("Qard/IOU ledgers plan nothing for posting (S4)", () => {
    expect(plan({ ledger: "QARD_CONTROL" }).every((i) => i.action === "SKIPPED")).toBe(true);
  });
  test("sidecar parsing: header ignored, name kept, conflicts counted", () => {
    const { map, conflicts } = parseSidecar("voucher,id,name\nV-1,A,Syn A\nV-1,B,Syn B\nV-2,C");
    expect([...map]).toEqual([["V-1", { schoolId: "A", name: "Syn A" }], ["V-2", { schoolId: "C", name: null }]]);
    expect(conflicts).toBe(1);
  });
});
