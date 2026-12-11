/** Finance adoption S1 — the PURE Eximus CSV parser + head map + planner (synthetic fixtures only). */
import { parseEximusCsv, parseAmount, parseEximusDate, splitCsv } from "../modules/finance/eximusParser";
import { planEximusImport, parseSidecar, headOf } from "../modules/finance/eximusImportPlan";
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
  test("the same voucher on two lines gets lineNo 1 and 2", () => {
    expect(p.rows.filter((r) => r.voucherNo === "V-1001").map((r) => r.lineNo)).toEqual([1, 2]);
  });
  test("a bad date/number row is an error, not a crash", () => {
    expect(parseEximusCsv(SYN_CSV + '\nxx,Rent,V-9,Sylhet Branch,,5.00,1').errors).toHaveLength(1);
  });
  test("a header row is honoured when present", () => {
    const q = parseEximusCsv("Date,Particulars,Voucher,Branch,Deposit,Withdrawal,Running Balance\n01-01-2026,Opening,,Sylhet Branch,,,100\n02-01-2026,Rent,V-1,Sylhet Branch,,10,90");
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
    const items = plan({ existingKeys: new Set(["V-1002|1"]), sidecar: new Map([["V-1001", { schoolId: "SYN-1", name: "Syn One" }]]), knownSchoolIds: new Set(["SYN-1"]) });
    expect(items).toHaveLength(9);
    const n = (a: string) => items.filter((i) => i.action === a).length;
    // V-1001 x2 fee, V-1005 deposit, V-1007 withdrawal, V-1009 exam fee = 5 NEW; V-1002 duplicate;
    // V-1003 + V-1008 (zakat) unmapped; V-1006 IOU skipped
    expect([n("NEW"), n("DUPLICATE"), n("UNMAPPED"), n("SKIPPED")]).toEqual([5, 1, 2, 1]);
    expect(by(items, "V-1008").action).toBe("UNMAPPED"); // zakat waits for the owner
    expect(by(items, "V-1006").reason).toMatch(/S4/);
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
    expect(by(plan(), "V-1001", 2).studentNotLinked).toBe(true);
  });
  test("transfers: Cash→Bank deposit and Bank→Cash withdrawal each import once, from the Cash export", () => {
    const items = plan();
    expect(by(items, "V-1005").posting).toMatchObject({ kind: "TRANSFER", mode: "CASH", toLedger: "BANK", movementHead: "BANK_DEPOSIT" });
    expect(by(items, "V-1007").posting).toMatchObject({ kind: "TRANSFER", mode: "BANK", toLedger: "CASH", movementHead: "BANK_WITHDRAWAL" });
    const bank = planEximusImport({ parsed: parseEximusCsv('"01-01-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","0.00"\n"02-01-2026","Transfer In from Cash (Syl)","V-1005","Sylhet Branch","1,000.00","","1,000.00"'), ledger: "BANK", existingKeys: new Set(), sidecar: new Map(), knownSchoolIds: new Set() });
    expect(bank[0].action).toBe("SKIPPED");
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
