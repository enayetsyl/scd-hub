/**
 * Finance adoption S4 — Qard/IOU import, Zakat pass-through, excluded ledger, Subsidy view.
 * Synthetic data only (invented names/amounts). The acceptance test imports CASH, BANK, ONLINE,
 * QARD and IOU files of the same period and checks every ledger's app closing == file closing − excluded net.
 */
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { parseQardIouHead, normalisePartyKey, partyKeyInfo, buildAliasMap, isPassThroughHead } from "@scd/shared";
import { dryRun, apply, previewImport, parseAliasCsv } from "../modules/finance/services/EximusImportService";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { QardIouEntry } from "../modules/finance/models/QardIouEntry";
import { BudgetLine } from "../modules/finance/models/BudgetLine";
import { FinanceParty } from "../modules/finance/models/FinanceParty";
import { FinanceImportBatch } from "../modules/finance/models/FinanceImportBatch";
import { LedgerOpeningBalance } from "../modules/finance/models/LedgerOpeningBalance";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { ledgerBalanceAsOf, setOpeningBalance } from "../modules/finance/services/FinanceLedgerService";
import { subsidyView, budgetVsActual } from "../modules/finance/services/BudgetService";
import { monthToDate } from "../modules/finance/services/FinanceSnapshotService";
import { partyOutstanding } from "../modules/finance/qardIouMath";
import { monthKeyOf, aggregateActuals } from "../modules/finance/budgetMath";
import { planQardIouImport, partyOfFreeText } from "../modules/finance/qardIouImportPlan";
import { parseEximusCsv } from "../modules/finance/eximusParser";

const row = (d: string, p: string, v: string, dep: string, wd: string, bal: string, branch = "Sylhet Branch") =>
  `"${d}","${p}","${v}","${branch}","${dep}","${wd}","${bal}"`;
const OPEN = (bal: string) => `"01-01-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","${bal}"`;

const CASH = [
  OPEN("10,000.00"),
  row("02-01-2026", "Tuition FeeFees received", "V-1", "5,000.00", "", "15,000.00"),
  row("03-01-2026", "Transfer Out to Qard E Hasana (Syl)To Alpha Bhai", "V-2", "", "2,000.00", "13,000.00"),
  row("04-01-2026", "Transfer In from IOU (Syl)From Beta Apa", "V-3", "700.00", "", "13,700.00"),
  row("05-01-2026", "Transfer Out to Guardian Quran Study (Syl)support", "V-4", "", "300.00", "13,400.00"),
  row("06-01-2026", "Transfer Out to Bank (Syl)deposit", "V-5", "", "4,000.00", "9,400.00"),
  row("07-01-2026", "RentOffice", "V-6", "", "1,000.00", "8,400.00"),
  row("08-01-2026", "ZakatZakat Fund Received", "V-7", "900.00", "", "9,300.00"),
  row("09-01-2026", "Transfer Out to IOU (Syl)To Gamma Ustaza", "V-8", "", "400.00", "8,900.00"),
  row("09-01-2026", "Transfer Out to IOU (Syl)", "V-9", "", "100.00", "8,800.00"),
  row("10-01-2026", "Total / Closing Balance", "", "6,600.00", "7,800.00", "8,800.00", ""),
].join("\n");
const BANK = [
  OPEN("20,000.00"),
  row("03-01-2026", "SubsidySubsidy from head office", "B-1", "6,000.00", "", "26,000.00"),
  row("04-01-2026", "Transfer In from Cash (Syl)deposit", "B-2", "4,000.00", "", "30,000.00"),
  row("05-01-2026", "Transfer Out to Qard E Hasana (Syl)To Alpha Bhai", "B-3", "", "1,500.00", "28,500.00"),
  row("06-01-2026", "Transfer In from Guardian Quran Study (Syl)support", "B-4", "250.00", "", "28,750.00"),
  row("07-01-2026", "ZakatZakat Fund's passed on", "B-5", "", "800.00", "27,950.00"),
  row("08-01-2026", "Transfer In from Qard E Hasana (Syl)From alpha", "B-6", "500.00", "", "28,450.00"),
].join("\n");
const ONLINE = [
  OPEN("0.00"),
  row("02-01-2026", "Tuition Fee", "O-1", "1,000.00", "", "1,000.00"),
  row("02-01-2026", "Tuition Fee", "O-2", "700.00", "", "1,700.00", "Other Branch"),
  row("03-01-2026", "Transfer Out to Qard E Hasana (Syl)To Alpha", "O-3", "", "300.00", "1,400.00"),
].join("\n");
const QARD = [
  OPEN("5,000.00"),
  row("03-01-2026", "Transfer In from Cash (Syl)To Alpha Bhai", "V-2", "2,000.00", "", "7,000.00"),
  row("03-01-2026", "Transfer In from Online Payment (Syl)To Alpha", "O-3", "300.00", "", "7,300.00"),
  row("05-01-2026", "Transfer In from Bank (Syl)To  ALPHA  Bhai.", "B-3", "1,500.00", "", "8,800.00"),
  row("08-01-2026", "Transfer Out to Bank (Syl)From alpha", "B-6", "", "500.00", "8,300.00"),
].join("\n");
const IOU = [
  OPEN("800.00"),
  row("04-01-2026", "Transfer Out to Cash (Syl)From Beta Apa", "V-3", "", "700.00", "100.00"),
  row("09-01-2026", "Transfer In from Cash (Syl)To Gamma Ustaza", "V-8", "400.00", "", "500.00"),
  row("09-01-2026", "Transfer In from Cash (Syl)", "V-9", "100.00", "", "600.00"),
].join("\n");

let mongo: MongoMemoryServer;
// Applying an import is the Principal's (27 Dec 2026).
const actor = { userId: new mongoose.Types.ObjectId().toString(), role: "PRINCIPAL" };

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await FinancePosting.init();
  await QardIouEntry.init();
  await FinanceImportBatch.init();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([FinancePosting.deleteMany({}), QardIouEntry.deleteMany({}), FinanceParty.deleteMany({}), FinanceImportBatch.deleteMany({}), LedgerOpeningBalance.deleteMany({}), AcademicYear.deleteMany({})]);
});

async function importFile(csvText: string, ledger: string, extra: Record<string, string> = {}) {
  const { batch, report } = await dryRun({ csvText, fileName: `${ledger}.csv`, ledger, ...extra }, actor);
  const r = await apply(batch._id.toString(), actor);
  return { report, applied: r };
}

describe("pure helpers", () => {
  test("parseQardIouHead reads the transfer head, mode, direction and free text", () => {
    expect(parseQardIouHead("Transfer In from Cash (Syl)To Alpha Bhai")).toEqual({ direction: "IN", mode: "CASH", freeText: "To Alpha Bhai" });
    expect(parseQardIouHead("Transfer Out to Online Payment (Syl)")).toEqual({ direction: "OUT", mode: "ONLINE", freeText: "" });
    expect(parseQardIouHead("Transfer Out to Bank (Syl)  Returned from X")?.mode).toBe("BANK");
    expect(parseQardIouHead("Tuition Fee")).toBeNull();
    expect(parseQardIouHead("Transfer In from Guardian Quran Study (Syl)")).toBeNull();
  });
  test("party keys ignore case, spaces, punctuation, honorifics and 'from/to/returned from'", () => {
    const k = normalisePartyKey("To  ALPHA  Bhai.");
    expect(k).toBe("alpha");
    for (const t of ["From alpha", "Returned from Alpha Ustaz", "refund from  alpha-bhai", "Hafez Alpha Bhai"]) expect(normalisePartyKey(t)).toBe(k);
    expect(normalisePartyKey("V-1234")).toBe("");
    expect(normalisePartyKey("")).toBe("");
    expect(normalisePartyKey("To Alpha Beta")).toBe("alpha beta");
  });
  test("honorifics: only a leading/trailing title with a name left; honorific-only keeps its full text; place names stay; apu is a name part", () => {
    for (const t of ["Mama", "Hafez", "Hafez Mama", "Bhai"]) {
      const info = partyKeyInfo(t);
      expect(info.key).not.toBe("");
      expect(info.key).toBe(t.toLowerCase());
      expect(info.honorificOnly).toBe(true);
    }
    expect(normalisePartyKey("Alpha (Dhaka)")).not.toBe(normalisePartyKey("Alpha (Sylhet)"));
    expect(normalisePartyKey("Alpha (Dhaka)")).toBe("alpha dhaka");
    expect(normalisePartyKey("Apu Rahman")).toBe("apu rahman"); // "apu" is no longer a title
    expect(partyKeyInfo("Apu")).toEqual({ key: "apu", honorificOnly: false });
    expect(normalisePartyKey("Rahman Apa")).toBe("rahman");
    expect(normalisePartyKey("Alpha Bhai Beta")).toBe("alpha bhai beta"); // a title in the middle is part of the name
    expect(partyKeyInfo("Alpha Bhai").honorificOnly).toBe(false);
  });
  test("alias csv: alias → canonical, header ignored, problems listed", () => {
    const { pairs, problems } = parseAliasCsv("alias,canonical\nAl,Alpha Bhai\nbroken\n");
    expect(pairs).toEqual([["Al", "Alpha Bhai"]]);
    expect(problems).toHaveLength(1);
    const a = buildAliasMap(pairs);
    expect(partyOfFreeText("To Al", "QARD_CONTROL", a.keys, a.display)).toMatchObject({ key: "alpha", name: "Alpha Bhai" });
    expect(partyOfFreeText("", "IOU_CONTROL", a.keys, a.display)).toMatchObject({ key: "(unassigned)", name: "(unassigned — IOU)" });
  });
  test("pass-through heads and the month key", () => {
    expect(isPassThroughHead("ZAKAT_RECEIVED")).toBe(true);
    expect(isPassThroughHead("SUBSIDY")).toBe(false);
    expect(monthKeyOf(new Date("2026-01-01T00:00:00.000Z"))).toBe("2026-01"); // 2025-12-31T18:00Z
    expect(monthKeyOf(new Date("2026-01-31T00:00:00Z"))).toBe("2026-01");
    const a = aggregateActuals([
      { kind: "OTHER_INCOME", date: new Date("2026-01-02"), amount: 100, incomeHead: "ZAKAT_RECEIVED" },
      { kind: "EXPENSE", date: new Date("2026-01-03"), amount: 40, expenseHead: "ZAKAT_PASSED_ON" },
      { kind: "OTHER_INCOME", date: new Date("2026-01-03"), amount: 7, incomeHead: "SADAKA" },
    ]);
    expect(a.income.has("ZAKAT_RECEIVED")).toBe(false);
    expect(a.expense.has("ZAKAT_PASSED_ON")).toBe(false);
    expect(a.passThrough.received.get("2026-01")).toBe(100);
    expect(a.passThrough.passedOn.get("2026-01")).toBe(40);
  });
  test("planner: guardian-quran-study rows are EXCLUDED, a non-transfer head is UNMAPPED, a wrong column is INVALID", () => {
    const csv = [
      OPEN("0.00"),
      row("02-01-2026", "Transfer In from Guardian Quran Study (Syl)", "Q-1", "50.00", "", "50.00"),
      row("02-01-2026", "Mystery", "Q-2", "10.00", "", "60.00"),
      row("02-01-2026", "Transfer Out to Cash (Syl)X", "Q-3", "5.00", "", "65.00"),
    ].join("\n");
    const parsed = parseEximusCsv(csv, { branch: "Sylhet Branch" });
    const items = planQardIouImport({ parsed, ledger: "QARD_CONTROL", existingKeys: new Set(), aliasKeys: new Map(), aliasDisplay: new Map() });
    expect(items.map((i) => i.action)).toEqual(["EXCLUDED", "UNMAPPED", "INVALID"]);
  });
});

describe("Zakat pass-through + excluded ledger (CASH / BANK files)", () => {
  test("Zakat rows become ZAKAT_RECEIVED / ZAKAT_PASSED_ON; Guardian-Quran-Study rows are reported, never posted", async () => {
    const cash = await importFile(CASH, "CASH");
    expect(cash.report).toMatchObject({ excluded: 1, unmapped: 0, new: 4 });
    expect(cash.report.excludedReasons).toEqual([{ reason: "owner ruling: not tracked in the app", count: 1, net: -300 }]);
    expect(cash.report.closingCheck).toMatchObject({ excludedNet: -300, fileClosing: 8800, expectedAppClosing: 9100 });
    expect(await FinancePosting.countDocuments({ note: /Guardian Quran/ })).toBe(0);
    expect(await FinancePosting.findOne({ "source.voucherNo": "V-7" }).lean()).toMatchObject({ kind: "OTHER_INCOME", incomeHead: "ZAKAT_RECEIVED", amount: 900 });
    await importFile(BANK, "BANK");
    expect(await FinancePosting.findOne({ "source.voucherNo": "B-5" }).lean()).toMatchObject({ kind: "EXPENSE", expenseHead: "ZAKAT_PASSED_ON", amount: 800 });
  });

  test("operating figures leave Zakat out; the month shows it in its own section", async () => {
    await importFile(CASH, "CASH");
    await importFile(BANK, "BANK");
    const m = await monthToDate("2026-01");
    expect(m.totalIn).toBe(5000 + 6000); // fee + subsidy; NOT zakat 900
    expect(m.totalOut).toBe(1000); // rent; NOT zakat 800, NOT transfers
    expect(m.passThrough).toEqual({ received: 900, passedOn: 800, held: 100 });
    expect(m.incomeByHead.map((h) => h.head)).not.toContain("ZAKAT_RECEIVED");
  });
});

describe("Qard / IOU import", () => {
  test("dry run lists new parties, writes nothing; apply creates parties + entries once; cash side hits CASH exactly once", async () => {
    await importFile(CASH, "CASH");
    await importFile(BANK, "BANK");
    await importFile(ONLINE, "ONLINE");
    const before = await ledgerBalanceAsOf("CASH", new Date("2026-01-31T00:00:00.000Z"));
    expect(before).toBe(10000 + 5000 - 4000 - 1000 + 900); // the Qard/IOU rows are SKIPPED in the cash export

    const { batch, report } = await dryRun({ csvText: QARD, fileName: "q.csv", ledger: "QARD_CONTROL" }, actor);
    expect(await FinanceParty.countDocuments()).toBe(0);
    expect(await QardIouEntry.countDocuments()).toBe(0);
    expect(report).toMatchObject({ new: 4, unmapped: 0, excluded: 0 });
    expect(report.qard?.newParties).toEqual([
      { name: "Alpha Bhai", rows: 4, net: 3300 },
      { name: "(opening — not split by person — Qard)", rows: 0, net: 5000 },
    ]);
    expect(report.qard?.disbursements).toEqual({ count: 3, total: 3800 });
    expect(report.qard?.repayments).toEqual({ count: 1, total: 500 });
    expect(report.qard?.opening).toMatchObject({ amount: 5000, willWrite: true, residual: 5000 });

    const r = await apply(batch._id.toString(), actor);
    expect(r.written).toBe(5); // 4 movements + the opening adjustment
    expect(await QardIouEntry.countDocuments()).toBe(5);
    expect(await FinanceParty.countDocuments()).toBe(2); // Alpha + the opening pseudo-party
    expect(await FinancePosting.countDocuments({ "source.ledger": "QARD_CONTROL" })).toBe(0); // no paired posting (D-#233)
    const adj = await QardIouEntry.findOne({ direction: "ADJUSTMENT" }).lean();
    expect(adj).toMatchObject({ amount: 5000, type: "QARD_E_HASANA", source: { system: "EXIMUS", voucherNo: "OPENING" } });
    // CASH now carries the Qard cash side once (−2000)
    expect(await ledgerBalanceAsOf("CASH", new Date("2026-01-31T00:00:00.000Z"))).toBe(before - 2000);
    expect(await ledgerBalanceAsOf("QARD_CONTROL", new Date("2026-01-31T00:00:00.000Z"))).toBe(8300);

    // re-import: nothing new, nothing doubled
    const again = await importFile(QARD, "QARD_CONTROL");
    expect(again.report).toMatchObject({ new: 0, duplicate: 4 });
    expect(again.applied.written).toBe(0);
    expect(again.report.qard?.opening?.willWrite).toBe(false);
    expect(await QardIouEntry.countDocuments()).toBe(5);
    expect(await ledgerBalanceAsOf("QARD_CONTROL", new Date("2026-01-31T00:00:00.000Z"))).toBe(8300);
  });

  test("party matching: spellings of one person share one party; an existing party is reused; the lead's alias CSV merges names", async () => {
    const existing = await FinanceParty.create({ name: "Alpha Ustaz", kind: "INDIVIDUAL", enteredByUserId: actor.userId });
    const { report } = await dryRun({ csvText: QARD, fileName: "q.csv", ledger: "QARD_CONTROL" }, actor);
    expect(report.qard?.matchedParties).toBe(1);
    expect(report.qard?.newParties.map((p) => p.name)).toEqual([expect.stringContaining("opening")]);
    const r = await previewImport({ csvText: IOU, fileName: "i.csv", ledger: "IOU_CONTROL", aliasText: "alias,canonical\nGamma,Beta Apa\n" });
    expect(r.qard?.newParties.map((p) => p.name).sort()).toEqual(expect.arrayContaining(["(unassigned — IOU)"]));
    expect(r.qard?.newParties.filter((p) => !p.name.startsWith("(")).length).toBe(1); // Gamma folded into Beta
    void existing;
  });

  test("rows with no party text → ONE '(unassigned)' party per ledger; opening split CSV splits the opening", async () => {
    await importFile(IOU, "IOU_CONTROL", { openingSplitText: "party,amount\nBeta Apa,300\nDelta,200\n" });
    const names = (await FinanceParty.find().lean()).map((p) => p.name).sort();
    expect(names).toEqual(expect.arrayContaining(["(unassigned — IOU)", "(opening — not split by person — IOU)"]));
    const unassigned = await FinanceParty.findOne({ name: "(unassigned — IOU)" }).lean();
    expect(await QardIouEntry.countDocuments({ partyId: unassigned!._id })).toBe(1);
    const opening = await QardIouEntry.find({ direction: "ADJUSTMENT" }).lean();
    expect(opening.map((o) => o.amount).sort((a, b) => a - b)).toEqual([200, 300, 300]); // 800 = Beta 300 + Delta 200 + unsplit 300
    const beta = await FinanceParty.findOne({ name: "Beta Apa" }).lean();
    // Beta: opening 300, then repaid 700 on 04-01 → −400 (the synthetic split is arbitrary)
    expect(partyOutstanding(
      (await QardIouEntry.find({ partyId: beta!._id }).lean()).map((e) => ({ ...e, partyId: String(e.partyId), date: new Date(e.date) })),
      String(beta!._id), new Date("2026-02-01"),
    )).toBe(-400);
  });

  test("a Qard file whose opening the ledger already has (declared) does not write another", async () => {
    await setOpeningBalance({ ledger: "QARD_CONTROL", amount: 5000, effectiveDate: new Date("2026-01-01T00:00:00.000Z") }, actor);
    const { report } = await importFile(QARD, "QARD_CONTROL");
    expect(report.openingBalance?.willWrite).toBe(false);
    expect(await QardIouEntry.countDocuments({ direction: "ADJUSTMENT" })).toBe(0);
    expect(await ledgerBalanceAsOf("QARD_CONTROL", new Date("2026-01-31T00:00:00.000Z"))).toBe(8300);
  });
});

describe("ACCEPTANCE — all five ledgers: app closing == file closing − excluded net", () => {
  test("CASH, BANK, ONLINE (Sylhet only), QARD, IOU", async () => {
    const reports = {
      CASH: (await importFile(CASH, "CASH")).report,
      BANK: (await importFile(BANK, "BANK")).report,
      ONLINE: (await importFile(ONLINE, "ONLINE")).report,
      QARD_CONTROL: (await importFile(QARD, "QARD_CONTROL")).report,
      IOU_CONTROL: (await importFile(IOU, "IOU_CONTROL")).report,
    };
    const fileClosing = { CASH: 8800, BANK: 28450, ONLINE: 1400, QARD_CONTROL: 8300, IOU_CONTROL: 600 };
    const excludedNet = { CASH: -300, BANK: 250, ONLINE: 0, QARD_CONTROL: 0, IOU_CONTROL: 0 };
    const otherBranches = { CASH: 0, BANK: 0, ONLINE: 700, QARD_CONTROL: 0, IOU_CONTROL: 0 };
    const end = new Date("2026-01-31T23:59:59.999Z");
    for (const ledger of Object.keys(fileClosing) as Array<keyof typeof fileClosing>) {
      const expected = fileClosing[ledger] - excludedNet[ledger] - otherBranches[ledger];
      expect(reports[ledger].closingCheck.fileClosing).toBe(fileClosing[ledger]);
      expect(reports[ledger].closingCheck.excludedNet).toBe(excludedNet[ledger]);
      expect(reports[ledger].closingCheck.expectedAppClosing).toBe(expected);
      expect(await ledgerBalanceAsOf(ledger, end)).toBe(expected);
    }
    // Online uses Sylhet rows only: the other branch's 700 never reached the app
    expect(await FinancePosting.countDocuments({ mode: "ONLINE" })).toBe(1);
    // the imports are idempotent as a set
    const n = (await FinancePosting.countDocuments()) + (await QardIouEntry.countDocuments());
    for (const [csv, ledger] of [[CASH, "CASH"], [BANK, "BANK"], [ONLINE, "ONLINE"], [QARD, "QARD_CONTROL"], [IOU, "IOU_CONTROL"]] as const) await importFile(csv, ledger);
    expect((await FinancePosting.countDocuments()) + (await QardIouEntry.countDocuments())).toBe(n);
  });
});

describe("Subsidy view", () => {
  test("per month: operating income (excl. Subsidy + Zakat), expense, deficit, subsidy received, gap; YTD; Zakat section", async () => {
    await importFile(CASH, "CASH");
    await importFile(BANK, "BANK");
    await importFile(ONLINE, "ONLINE");
    const year = await AcademicYear.create({ label: "2026", startDate: new Date("2026-01-01T00:00:00Z"), endDate: new Date("2026-12-31T00:00:00Z") });
    // February typed in the app: a salary month with a head-office subsidy that does not cover it
    await FinancePosting.create({ date: new Date("2026-02-10T00:00:00Z"), kind: "EXPENSE", mode: "CASH", amount: 20000, expenseHead: "SALARY", enteredByUserId: actor.userId });
    await FinancePosting.create({ date: new Date("2026-02-05T00:00:00Z"), kind: "OTHER_INCOME", mode: "BANK", amount: 2000, incomeHead: "SADAKA", enteredByUserId: actor.userId });
    await FinancePosting.create({ date: new Date("2026-02-12T00:00:00Z"), kind: "OTHER_INCOME", mode: "BANK", amount: 8000, incomeHead: "SUBSIDY", enteredByUserId: actor.userId });
    const v = await subsidyView(year._id.toString(), new Date("2026-02-20T00:00:00Z"));
    const jan = v.months.find((m) => m.monthKey === "2026-01")!;
    const feb = v.months.find((m) => m.monthKey === "2026-02")!;
    expect(jan).toEqual({ monthKey: "2026-01", operatingIncome: 6000, expense: 1000, deficit: 0, subsidyReceived: 6000, gap: -6000 });
    expect(feb).toEqual({ monthKey: "2026-02", operatingIncome: 2000, expense: 20000, deficit: 18000, subsidyReceived: 8000, gap: 10000 });
    // NET: Σ income 8000 − Σ expense 21000 = −13000 → deficit 13000; received 14000 → gap −1000 (extra received).
    // (The sum of the monthly deficits would have been 18000 — January's surplus must offset February.)
    expect(v.ytd).toEqual({ operatingIncome: 8000, expense: 21000, surplusDeficit: -13000, deficit: 13000, subsidyReceived: 14000, gap: -1000 });
    expect(v.passThrough.ytd).toEqual({ received: 900, passedOn: 800, held: 100 });
    expect(v.passThrough.months.find((m) => m.monthKey === "2026-01")).toMatchObject({ received: 900, passedOn: 800, held: 100 });
  });
});

describe("dates: imported rows are UTC midnight like every other row", () => {
  test("a row on the 1st of a month lands in that month — budget actuals, month-to-date, subsidy view", async () => {
    const csv = [
      OPEN("0.00"),
      row("01-02-2026", "Tuition FeeFees received", "D-1", "700.00", "", "700.00"),
      row("28-02-2026", "RentOffice", "D-2", "", "100.00", "600.00"),
      row("01-03-2026", "RentOffice", "D-3", "", "50.00", "550.00"),
    ].join("\n");
    await importFile(csv, "CASH");
    const first = await FinancePosting.findOne({ "source.voucherNo": "D-1" }).lean();
    expect(first!.date.toISOString()).toBe("2026-02-01T00:00:00.000Z");
    const feb = await monthToDate("2026-02");
    expect([feb.totalIn, feb.totalOut]).toEqual([700, 100]);
    const mar = await monthToDate("2026-03");
    expect([mar.totalIn, mar.totalOut]).toEqual([0, 50]);
    const year = await AcademicYear.create({ label: "2026", startDate: new Date("2026-01-01T00:00:00Z"), endDate: new Date("2026-12-31T00:00:00Z") });
    const v = await subsidyView(year._id.toString(), new Date("2026-03-15T00:00:00Z"));
    expect(v.months.find((m) => m.monthKey === "2026-02")).toMatchObject({ operatingIncome: 700, expense: 100 });
    expect(v.months.find((m) => m.monthKey === "2026-03")).toMatchObject({ operatingIncome: 0, expense: 50 });
    expect(v.months.find((m) => m.monthKey === "2026-01")).toMatchObject({ operatingIncome: 0, expense: 0 });
    await BudgetLine.create({ academicYearId: year._id, head: "RENT", kind: "EXPENSE", annualAmount: 1200, enteredByUserId: actor.userId });
    const b = await budgetVsActual(year._id.toString(), new Date("2026-03-15T00:00:00Z"));
    const rent = b.lines.find((l) => l.head === "RENT")!;
    expect(rent.months.find((m) => m.monthKey === "2026-02")).toMatchObject({ actual: 100 });
    expect(rent.months.find((m) => m.monthKey === "2026-03")).toMatchObject({ actual: 50 });
    expect(rent.cumulativeActual).toBe(150);
  });
});

describe("BudgetScreen subsidy rows", () => {
  test("a monthly row never wears the year-to-date label", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "../../../app/src/screens/finance/BudgetScreen.tsx"), "utf8") as string;
    const months = src.slice(src.indexOf("subsidy.months.map"), src.indexOf("finZakatSection"));
    expect(months).toContain("finMonthExpense");
    expect(months).not.toContain("finYtdExpense");
  });
});

describe("party collisions, honorific-only rows, openings, window guard", () => {
  const CSV = (text: string) => [OPEN("0.00"), row("03-01-2026", `Transfer In from Cash (Syl)${text}`, "H-1", "100.00", "", "100.00")].join("\n");

  test("two existing parties sharing a key → AMBIGUOUS_PARTY, not posted, listed; the rest still imports", async () => {
    await FinanceParty.create({ name: "Alpha Ustaz", kind: "INDIVIDUAL", enteredByUserId: actor.userId });
    await FinanceParty.create({ name: "Alpha Bhai", kind: "INDIVIDUAL", enteredByUserId: actor.userId });
    const csv = [OPEN("0.00"), row("03-01-2026", "Transfer In from Cash (Syl)To Alpha", "A-1", "100.00", "", "100.00"), row("04-01-2026", "Transfer In from Cash (Syl)To Beta", "A-2", "50.00", "", "150.00")].join("\n");
    const { batch, report } = await dryRun({ csvText: csv, fileName: "q.csv", ledger: "QARD_CONTROL" }, actor);
    expect(report).toMatchObject({ new: 1 });
    expect(report.qard?.collisions).toEqual([{ key: "alpha", parties: ["Alpha Bhai", "Alpha Ustaz"] }]);
    expect(report.qard?.ambiguousRows).toHaveLength(1);
    expect(report.qard?.ambiguousRows[0]).toMatchObject({ voucherNo: "A-1" });
    const r = await apply(batch._id.toString(), actor);
    expect(r.written).toBe(1);
    expect(await QardIouEntry.countDocuments({ "source.voucherNo": "A-1" })).toBe(0);
  });

  test("honorific-only party text keeps its text as the key and is listed; never an empty key", async () => {
    const { report } = await dryRun({ csvText: CSV("To Mama"), fileName: "q.csv", ledger: "QARD_CONTROL" }, actor);
    expect(report.qard?.honorificOnlyRows).toEqual([{ rowNo: expect.any(Number), voucherNo: "H-1", text: "Mama" }]);
    expect(report.qard?.newParties.map((p) => p.name)).toEqual(["Mama"]);
    expect(report.qard?.unassignedRows).toBe(0);
  });

  test("Qard and IOU get separate opening pseudo-parties", async () => {
    await importFile(QARD, "QARD_CONTROL");
    await importFile(IOU, "IOU_CONTROL");
    const names = (await FinanceParty.find({ name: /^\(opening/ }).lean()).map((p) => p.name).sort();
    expect(names).toEqual(["(opening — not split by person — IOU)", "(opening — not split by person — Qard)"]);
  });

  test("a split CSV that totals more than the opening is an error in the dry run", async () => {
    await expect(dryRun({ csvText: QARD, fileName: "q.csv", ledger: "QARD_CONTROL", openingSplitText: "party,amount\nAlpha,3000\nBeta,3000\n" }, actor)).rejects.toThrow(/split must not exceed/);
    expect((await previewImport({ csvText: QARD, fileName: "q.csv", ledger: "QARD_CONTROL", openingSplitText: "party,amount\nAlpha,6000\n" })).qard?.errors[0]).toMatch(/6000/);
    expect(await FinanceImportBatch.countDocuments()).toBe(0);
  });

  test("window guard: Qard/IOU must end on the same day as the latest applied Cash/Bank import", async () => {
    await importFile(CASH, "CASH", { to: "2026-01-09" });
    await expect(dryRun({ csvText: QARD, fileName: "q.csv", ledger: "QARD_CONTROL" }, actor)).rejects.toThrow(/--to 2026-01-09/);
    await expect(dryRun({ csvText: QARD, fileName: "q.csv", ledger: "QARD_CONTROL", to: "2026-01-05" }, actor)).rejects.toThrow(/--to 2026-01-09/);
    const ok = await dryRun({ csvText: QARD, fileName: "q.csv", ledger: "QARD_CONTROL", to: "2026-01-09" }, actor);
    expect(ok.report.qard?.errors).toEqual([]);
  });
});

describe("permissions: the Qard/IOU import needs qard:create as well", () => {
  test("a caller without qard:create is refused for QARD/IOU ledgers; CASH is unaffected", () => {
    const { assertQardCreate } = require("../modules/finance/resolvers/eximusImport");
    const { callerHasPermission } = require("@scd/shared");
    const noQard = { auth: { userId: "u1", role: "TEACHER", additionalTemplates: [], grants: [], revokes: [] } };
    expect(callerHasPermission(noQard.auth, "qard:create")).toBe(false);
    expect(() => assertQardCreate(noQard, "QARD_CONTROL")).toThrow(/qard:create/);
    expect(() => assertQardCreate(noQard, "IOU_CONTROL")).toThrow(/qard:create/);
    expect(() => assertQardCreate({ auth: null }, "IOU_CONTROL")).toThrow();
    expect(() => assertQardCreate(noQard, "CASH")).not.toThrow();
    const principal = { auth: { userId: "u2", role: "PRINCIPAL" } };
    expect(() => assertQardCreate(principal, "QARD_CONTROL")).not.toThrow();
  });
});
