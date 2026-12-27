/**
 * Finance entry fixes: pick-a-student (bad / unknown id), one day's entries, undo and double undo,
 * undo of salary-linked and imported rows, and the guardian-reminder switch.
 * Real in-memory MongoDB and the real resolvers. Synthetic data only.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

const mockEmit = jest.fn().mockResolvedValue([]);
jest.mock("../modules/notifications/services/emitters", () => ({ emitFinanceFeeDue: (...a: unknown[]) => mockEmit(...a) }));
jest.mock("../modules/templates/services/MessageTemplateService", () => ({ renderTemplate: (k: string) => Promise.resolve(k) }));
jest.mock("../modules/staff-mistakes/services/StaffMistakeNoteService", () => ({
  recordPlaceMistake: jest.fn().mockResolvedValue(true),
  hasPlaceNote: jest.fn().mockResolvedValue(false),
}));

import { builder } from "../schema";
import "../modules/finance/resolvers/financePosting";
import "../modules/finance/resolvers/feeSupport";
import "../modules/finance/resolvers/qardIou";
import "../modules/finance/resolvers/salaryLink";
import { PayrollRun } from "../modules/hr/models/PayrollRun";
import { Payslip } from "../modules/hr/models/Payslip";
import { QardIouEntry } from "../modules/finance/models/QardIouEntry";
import { FinanceParty } from "../modules/finance/models/FinanceParty";
import { ProviderReceipt } from "../modules/finance/models/ProviderReceipt";
import { FeeProvider } from "../modules/finance/models/FeeProvider";
import { dhakaDayKey, endOfDhakaDay } from "../lib/dhakaDay";
import { recordEntry, reverseEntry, overdueList, partyOutstanding } from "../modules/finance/services/QardIouService";
import { readFileSync } from "fs";
import path from "path";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { SalaryPostingLink } from "../modules/finance/models/SalaryPostingLink";
import { Student } from "../modules/foundation/models/Student";
import { Class } from "../modules/foundation/models/Class";
import { User } from "../modules/foundation/models/User";
import { recordPosting, reversePosting, dailySnapshot, studentFeeHistory } from "../modules/finance/services/FinanceSnapshotService";
import { dayPostingsPage } from "../modules/finance/services/DayPostingsService";
import { chaseFeeDue, setFeeSupportAllocation } from "../modules/finance/services/FeeSupportService";
import { ledgerBalanceAsOf, FinanceError } from "../modules/finance/services/FinanceLedgerService";

let mongo: MongoMemoryServer;
const userId = new Types.ObjectId();
const actor = { userId: userId.toString(), role: "OFFICE" };
const DAY = "2026-12-03";
const date = new Date(`${DAY}T00:00:00.000Z`);
let studentId = "";
let leftId = "";

builder.mutationField("_entryFixNoop", (t) => t.boolean({ resolve: () => true }));
const schema = builder.toSchema();
const gql = (source: string, role: string | null, variableValues?: Record<string, unknown>): Promise<ExecutionResult> =>
  graphql({ schema, source, variableValues, contextValue: { auth: role ? { role, userId: actor.userId } : null } }) as Promise<ExecutionResult>;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await FinancePosting.init();
  const cls = await Class.create({ level: 1, nameBn: "প্রথম শ্রেণি", academicYearId: new Types.ObjectId() });
  const base = { classId: cls._id, sectionId: new Types.ObjectId() };
  studentId = String((await Student.create({ ...base, schoolId: "T005", name: "Sample Child", phone: "01000000000" }))._id);
  leftId = String((await Student.create({ ...base, schoolId: "T006", name: "Left Child", active: false }))._id);
  await User.collection.insertOne({ _id: userId, name: "Sample Office" });
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([FinancePosting.deleteMany({}), SalaryPostingLink.deleteMany({})]);
  mockEmit.mockClear();
  delete process.env.FINANCE_GUARDIAN_REMINDER_ENABLED;
});

const fee = (id: string, amount = 500) =>
  recordPosting({ date, kind: "FEE_COLLECTION", mode: "CASH", studentId: id, feeLines: [{ head: "TUITION", amount }] }, actor);
const rent = (amount = 200) => recordPosting({ date, kind: "EXPENSE", mode: "CASH", expenseHead: "RENT", amount }, actor);
const cash = async (day: string) => (await dailySnapshot(day)).ledgers.find((l) => l.ledger === "CASH")!;

describe("student id", () => {
  const unknown = new Types.ObjectId().toString();
  it.each([
    ["a school ID typed as the id", "T005", /চেনা যায়নি/],
    ["an unknown id", unknown, /পাওয়া যায়নি/],
  ])("%s is refused with a clear message and writes nothing", async (_n, bad, msg) => {
    process.env.FINANCE_GUARDIAN_REMINDER_ENABLED = "1";
    for (const call of [
      () => fee(bad),
      () => studentFeeHistory(bad),
      () => chaseFeeDue(bad, actor),
      () => setFeeSupportAllocation({ studentId: bad, providerId: unknown, coverage: [{ head: "TUITION", type: "FULL" }], effectiveDate: date }, actor),
    ]) {
      const err = await (call() as Promise<unknown>).then(() => null, (e: Error) => e);
      expect(err).toBeInstanceOf(FinanceError);
      expect(err?.message).toMatch(msg);
    }
    expect(await FinancePosting.countDocuments({})).toBe(0);
  });

  it("a fee from an inactive child (left, or admitted and not yet active) is still recorded", async () => {
    await expect(fee(leftId)).resolves.toMatchObject({ amount: 500 });
  });

  it("the picker lookup gives name, class, school ID; refused to a teacher", async () => {
    const q = "query { financeStudents { id schoolId name classNameBn active } }";
    expect((await gql(q, "TEACHER")).errors).toBeDefined();
    expect((await gql(q, null)).errors).toBeDefined();
    const ok = await gql(q, "OFFICE");
    expect(ok.errors).toBeUndefined();
    const rows = (ok.data as { financeStudents: Array<Record<string, unknown>> }).financeStudents;
    expect(rows.map((r) => [r.schoolId, r.classNameBn, r.active])).toEqual([["T005", "প্রথম শ্রেণি", true], ["T006", "প্রথম শ্রেণি", false]]);
    expect((await gql("query { financeStudents { phone } }", "OFFICE")).errors).toBeDefined();
  });
});

describe("one day's entries", () => {
  it("lists only that day, with student and enterer, marks reversed and reversal, and pages", async () => {
    const a = await fee(studentId);
    await rent();
    await recordPosting({ date: new Date("2026-12-04T00:00:00.000Z"), kind: "EXPENSE", mode: "CASH", expenseHead: "RENT", amount: 9 }, actor);
    const rev = await reversePosting(String(a._id), { ...actor, role: "PRINCIPAL" });
    const all = await dayPostingsPage(DAY, {});
    expect(all.total).toBe(3);
    const by = new Map(all.rows.map((r) => [String(r.posting._id), r]));
    expect(by.get(String(a._id))).toMatchObject({ reversed: true, studentName: "Sample Child", studentSchoolId: "T005", enteredByName: "Sample Office", imported: false });
    expect(String(by.get(String(rev._id))!.posting.reversesPostingId)).toBe(String(a._id));
    const two = await dayPostingsPage(DAY, { page: 2, pageSize: 2 });
    expect([two.total, two.rows.length]).toEqual([3, 1]);
    await expect(dayPostingsPage("3 Dec", {})).rejects.toThrow(FinanceError);
  });

  it("list needs finance_ledger:view and undo needs finance_ledger:reverse", async () => {
    const row = await rent();
    const q = `query { financeDayPostingsPage(date: "${DAY}") { total rows { reversed posting { id amount } } } }`;
    const m = "mutation($id: String!) { reverseFinancePosting(postingId: $id) { reversesPostingId } }";
    expect((await gql(q, "TEACHER")).errors).toBeDefined();
    expect((await gql(m, "TEACHER", { id: String(row._id) })).errors).toBeDefined();
    expect(await FinancePosting.countDocuments({})).toBe(1);
    expect((await gql(q, "OFFICE")).errors).toBeUndefined();
    // Owner 27 Dec 2026: the switch is not enough, only the Principal reverses.
    expect((await gql(m, "OFFICE", { id: String(row._id) })).errors).toBeDefined();
    expect(await FinancePosting.countDocuments({})).toBe(1);
    expect((await gql(m, "PRINCIPAL", { id: String(row._id) })).errors).toBeUndefined();
  });
});

describe("undo", () => {
  it("is dated on the original's day, so that day's closing comes right", async () => {
    await fee(studentId, 500);
    const wrong = await rent(200);
    expect((await cash(DAY)).closing).toBe(300);
    const rev = await reversePosting(String(wrong._id), { ...actor, role: "PRINCIPAL" });
    expect(rev.date.toISOString()).toBe(date.toISOString());
    expect((await cash(DAY)).closing).toBe(500);
    expect((await cash("2026-12-04")).opening).toBe(500);
  });

  it("twice is refused: one after the other, and two calls at once", async () => {
    const a = await rent();
    await reversePosting(String(a._id), { ...actor, role: "PRINCIPAL" });
    await expect(reversePosting(String(a._id), { ...actor, role: "PRINCIPAL" })).rejects.toThrow(/ইতিমধ্যে/);
    for (let i = 0; i < 5; i++) {
      const b = await rent();
      const res = await Promise.allSettled([reversePosting(String(b._id), { ...actor, role: "PRINCIPAL" }), reversePosting(String(b._id), { ...actor, role: "PRINCIPAL" })]);
      expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect((res.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(FinanceError);
      expect(await FinancePosting.countDocuments({ reversesPostingId: b._id })).toBe(1);
    }
  });

  it("refuses a bad posting id cleanly", async () => {
    await expect(reversePosting("abc", { ...actor, role: "PRINCIPAL" })).rejects.toThrow(FinanceError);
  });

  it("a salary-linked entry is marked in the list, can be undone and keeps its link row", async () => {
    const sal = await recordPosting({ date, kind: "EXPENSE", mode: "BANK", expenseHead: "SALARY", amount: 100 }, actor);
    await SalaryPostingLink.create({ payrollRunId: new Types.ObjectId(), postingId: sal._id, linkedBy: userId });
    expect((await dayPostingsPage(DAY, {})).rows[0].salaryLinked).toBe(true);
    await reversePosting(String(sal._id), { ...actor, role: "PRINCIPAL" });
    expect(await SalaryPostingLink.countDocuments({ postingId: sal._id })).toBe(1);
  });

  it("an imported row can be undone once; it is marked imported and names the export's student", async () => {
    const raw = await FinancePosting.create({
      date, kind: "OTHER_INCOME", mode: "CASH", amount: 70, incomeHead: "EXAM_FEE", enteredByUserId: userId,
      source: { system: "EXIMUS", ledger: "CASH", voucherNo: "V1", lineNo: 1, dateKey: DAY, branch: "X", student: { schoolId: "T999", name: "Export Name" } },
    });
    expect((await dayPostingsPage(DAY, {})).rows[0]).toMatchObject({ imported: true, studentName: "Export Name", studentSchoolId: "T999" });
    await reversePosting(String(raw._id), { ...actor, role: "PRINCIPAL" });
    await expect(reversePosting(String(raw._id), { ...actor, role: "PRINCIPAL" })).rejects.toThrow(/ইতিমধ্যে/);
  });
});

describe("guardian fee reminder switch", () => {
  const q = "query { financeFeeReminderOn }";
  const m = "mutation($id: String!) { chaseFeeDue(studentId: $id) { guardianDue waLink } }";

  it("is off by default: the server refuses and nothing reaches a guardian", async () => {
    await fee(studentId);
    expect(((await gql(q, "OFFICE")).data as { financeFeeReminderOn: boolean }).financeFeeReminderOn).toBe(false);
    const res = await gql(m, "OFFICE", { id: studentId });
    expect(res.errors?.[0].message).toMatch(/বন্ধ/);
    expect(mockEmit).not.toHaveBeenCalled();
    process.env.FINANCE_GUARDIAN_REMINDER_ENABLED = "0";
    await expect(chaseFeeDue(studentId, actor)).rejects.toThrow(FinanceError);
  });

  it("on: the reminder works as before", async () => {
    process.env.FINANCE_GUARDIAN_REMINDER_ENABLED = "1";
    await fee(studentId);
    expect(((await gql(q, "OFFICE")).data as { financeFeeReminderOn: boolean }).financeFeeReminderOn).toBe(true);
    const res = await gql(m, "OFFICE", { id: studentId });
    expect(res.errors).toBeUndefined();
    expect(mockEmit).toHaveBeenCalledTimes(1);
  });
});

// The app has no test runner: its pure form rules are required from here.
const form = require("../../../app/src/lib/financeInput") as {
  parseAmount: (text: string, opts?: { signed?: boolean }) => number | null;
  isAfterToday: (day: string, today: string) => boolean;
  emptyEntry: () => Record<string, unknown>;
  makeSubmitLock: () => (save: () => Promise<void>) => Promise<void>;
  latinDigits: (text: string) => string;
  makeKeyKeeper: () => { keyFor: (f: unknown) => string; saved: () => void };
  readFeeForm: (
    rows: Array<{ head: string | null; amount: string; set: number | null; other: number }>,
    opts: { supported: boolean; payer: string | null; coverage: { head: string }[] },
  ) => { lines: { head: string; amount: number }[]; total: number; problem: string | null };
};
const screen = (name: string) => readFileSync(path.join(__dirname, "../../../app/src/screens/finance", name), "utf8");

describe("amount boxes", () => {
  it.each([
    ["৫৩০", 530],
    ["1,650", 1650],
    ["১,৬৫০", 1650],
    ["1,00,000", 100000],
    [" 45.50 ", 45.5],
    ["", null],
  ])("reads %j", (typed, value) => expect(form.parseAmount(typed as string)).toBe(value));

  it.each(["12a", "৫০০ টাকা", "1,6", "-5", "1e3", "0x10", "1.2.3", ",500"])("refuses %j", (typed) => expect(form.parseAmount(typed)).toBeNaN());

  it("a minus only where asked (bank balance, write-off)", () => expect(form.parseAmount("-1,200", { signed: true })).toBe(-1200));

  it("no finance screen turns typed text into a number by itself", () => {
    for (const f of ["DailyEntryScreen", "SalaryLinkScreen", "QardIouScreen", "FeesZakatScreen", "BudgetScreen", "ReconciliationScreen"]) {
      expect(screen(`${f}.tsx`)).toContain("parseAmount(");
      expect(screen(`${f}.tsx`)).not.toMatch(/Number\((amount|salaryBase|annualAmount|bankBal|r\.amount)\)/);
    }
  });
});

describe("Daily Entry after a save", () => {
  it("every field of the entry is cleared (date, kind and ledger are not part of it)", () => {
    expect(form.emptyEntry()).toEqual({ studentId: "", payer: null, byHand: false, feeLines: null, incomeHead: null, expenseHead: null, toLedger: null, salaryBase: "", amount: "", note: "" });
    const s = screen("DailyEntryScreen.tsx");
    expect(s).toContain("setEntry(emptyEntry())");
    expect(s).toContain("lock(onSubmit)");
    expect(s).not.toMatch(/setDate\(""\)|setMode\(null\)/);
  });

  it("a second tap while saving does not save again", async () => {
    const lock = form.makeSubmitLock();
    let calls = 0;
    let finish!: () => void;
    const save = () => { calls++; return new Promise<void>((r) => { finish = r; }); };
    const first = lock(save);
    await lock(save);
    expect(calls).toBe(1);
    finish();
    await first;
    const third = lock(save);
    expect(calls).toBe(2);
    finish();
    await third;
  });
});

describe("no entry after today", () => {
  const dayFromNow = (n: number) => dhakaDayKey(new Date(Date.now() + n * 86_400_000));

  it("today is the Dhaka day, in the form too", () => {
    expect(dhakaDayKey(new Date("2026-12-25T19:00:00Z"))).toBe("2026-12-26");
    expect(form.isAfterToday("2027-01-01", "2026-12-26")).toBe(true);
    expect(form.isAfterToday("2026-12-26", "2026-12-26")).toBe(false);
    expect(form.isAfterToday("2026-12-01", "2026-12-26")).toBe(false);
  });

  it("every entry mutation refuses tomorrow; today and 1 December 2026 are accepted", async () => {
    const party = await FinanceParty.create({ name: "Sample Party", kind: "INDIVIDUAL", enteredByUserId: userId });
    const provider = await FeeProvider.create({ name: "Sample Fund" });
    const run = await PayrollRun.create({ monthKey: "2026-11", status: "approved_locked", workingDays: 26, preparedBy: userId, preparedAt: new Date() });
    await Payslip.create({ payrollRunId: run._id, staffProfileId: new Types.ObjectId(), monthKey: "2026-11", snapshotName: "Sample Staff", category: "teacher", grossSalary: 1000, dayRate: 1, netPay: 1000 });
    const calls = (day: string) => [
      `mutation { recordFinancePosting(date: "${day}", kind: "EXPENSE", mode: "CASH", expenseHead: "RENT", amount: 1) { id } }`,
      `mutation { recordQardIouEntry(partyId: "${party._id}", type: "IOU", direction: "NEW_DISBURSEMENT", amount: 1, date: "${day}", mode: "CASH") { id } }`,
      `mutation { recordProviderReceipt(providerId: "${provider._id}", amount: 1, date: "${day}", mode: "CASH") { id } }`,
      `mutation { postSalaryFromRun(runId: "${run._id}", mode: "CASH", date: "${day}", amount: 1) }`,
    ];
    for (const m of calls(dayFromNow(1))) {
      expect((await gql(m, "PRINCIPAL")).errors?.[0].message).toMatch(/আজকের পরের/);
    }
    expect(await FinancePosting.countDocuments({})).toBe(0);
    expect(await QardIouEntry.countDocuments({})).toBe(0);
    expect(await ProviderReceipt.countDocuments({})).toBe(0);
    for (const day of ["2026-12-01", dayFromNow(0)]) {
      for (const m of calls(day)) expect((await gql(m, "PRINCIPAL")).errors).toBeUndefined();
    }
    // The salary posting keeps the chosen day.
    expect((await FinancePosting.findOne({ expenseHead: "SALARY" }).sort({ date: 1 }).lean())?.date.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });

  it("the salary screen sends the chosen day, not today's", () => {
    const s = screen("SalaryLinkScreen.tsx");
    expect(s).toContain("date: postDate");
    expect(s).not.toContain("date: dateKey()");
  });
});

describe("transfers", () => {
  it("never go into or come out of the Qard/IOU control ledgers", async () => {
    for (const [mode, toLedger] of [["CASH", "QARD_CONTROL"], ["BANK", "IOU_CONTROL"], ["QARD_CONTROL", "CASH"], ["IOU_CONTROL", "BANK"]]) {
      await expect(recordPosting({ date, kind: "TRANSFER", mode, toLedger, amount: 5 }, actor)).rejects.toThrow(FinanceError);
    }
    expect(await FinancePosting.countDocuments({})).toBe(0);
    await expect(recordPosting({ date, kind: "TRANSFER", mode: "CASH", toLedger: "BANK", amount: 5 }, actor)).resolves.toMatchObject({ amount: 5 });
    expect(screen("DailyEntryScreen.tsx")).not.toContain("LEDGER_KINDS");
  });
});

describe("Qard/IOU day list and undo", () => {
  const list = `query { qardIouDayEntriesPage(date: "${DAY}") { total rows { partyName enteredByName reversed entry { id reversesEntryId } } } }`;
  const undo = "mutation($id: String!) { reverseQardIouEntry(entryId: $id) { reversesEntryId date } }";
  type Listed = { qardIouDayEntriesPage: { total: number; rows: Array<{ partyName: string; reversed: boolean; entry: { id: string } }> } };

  it("lists the day, undoes once on the same date (also two calls at once), and drops the due date", async () => {
    await QardIouEntry.init();
    await QardIouEntry.deleteMany({});
    const party = await FinanceParty.create({ name: "Sample Borrower", kind: "INDIVIDUAL", enteredByUserId: userId });
    const lend = () =>
      recordEntry({ partyId: String(party._id), type: "IOU", direction: "NEW_DISBURSEMENT", amount: 100, date, mode: "CASH", dueDate: date }, actor);
    const a = await lend();
    expect((await gql(undo, "TEACHER", { id: String(a._id) })).errors).toBeDefined();
    expect((await gql(list, "TEACHER")).errors).toBeDefined();
    expect((await cash(DAY)).closing).toBe(-100);

    expect((await gql(undo, "OFFICE", { id: String(a._id) })).errors).toBeDefined();
    const done = await gql(undo, "PRINCIPAL", { id: String(a._id) });
    expect(done.errors).toBeUndefined();
    expect((done.data as { reverseQardIouEntry: { date: string } }).reverseQardIouEntry.date).toBe(date.toISOString());
    expect((await cash(DAY)).closing).toBe(0);
    expect(await overdueList(new Date("2026-12-20T00:00:00.000Z"))).toEqual([]);
    await expect(reverseEntry(String(a._id), { ...actor, role: "PRINCIPAL" })).rejects.toThrow(/ইতিমধ্যে/);

    const rows = ((await gql(list, "OFFICE")).data as unknown as Listed).qardIouDayEntriesPage;
    expect(rows.total).toBe(2);
    expect(rows.rows.find((r) => r.entry.id === String(a._id))).toMatchObject({ reversed: true, partyName: "Sample Borrower" });

    const b = await lend();
    const race = await Promise.allSettled([reverseEntry(String(b._id), { ...actor, role: "PRINCIPAL" }), reverseEntry(String(b._id), { ...actor, role: "PRINCIPAL" })]);
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await QardIouEntry.countDocuments({ reversesEntryId: b._id })).toBe(1);
  });

  it("refuses a hand-typed reversal and a bad id", async () => {
    await expect(
      recordEntry({ partyId: String(new Types.ObjectId()), type: "IOU", direction: "NEW_DISBURSEMENT", amount: 1, date, mode: "CASH", reversesEntryId: String(new Types.ObjectId()) }, actor),
    ).rejects.toThrow(FinanceError);
    await expect(reverseEntry("abc", { ...actor, role: "PRINCIPAL" })).rejects.toThrow(FinanceError);
  });
});

describe("a send repeated after a lost connection", () => {
  const send = (clientKey: string | undefined) =>
    recordPosting({ date, kind: "EXPENSE", mode: "CASH", expenseHead: "RENT", amount: 70, clientKey }, actor);

  it("saves once for the same key, also two at once; no key or another key saves again", async () => {
    const [a, b] = await Promise.all([send("k1"), send("k1")]);
    expect(String(a._id)).toBe(String(b._id));
    expect(String((await send("k1"))._id)).toBe(String(a._id));
    expect(await FinancePosting.countDocuments({})).toBe(1);
    await send("k2");
    await send(undefined);
    await send(undefined);
    expect(await FinancePosting.countDocuments({})).toBe(4);
  });

  it("an undone entry frees its key, so the same form sent again is saved", async () => {
    const a = await send("k3");
    await reversePosting(String(a._id), { ...actor, role: "PRINCIPAL" });
    expect(String((await send("k3"))._id)).not.toBe(String(a._id));
    expect((await cash(DAY)).closing).toBe(-70);
  });

  it("works through the mutation, and for Qard/IOU", async () => {
    const m = `mutation { recordFinancePosting(date: "${DAY}", kind: "EXPENSE", mode: "CASH", expenseHead: "RENT", amount: 5, clientKey: "m1") { id } }`;
    const one = (await gql(m, "OFFICE")).data;
    expect((await gql(m, "OFFICE")).data).toEqual(one);
    await QardIouEntry.init();
    await QardIouEntry.deleteMany({});
    const party = await FinanceParty.create({ name: "Sample Borrower", kind: "INDIVIDUAL", enteredByUserId: userId });
    const lend = () =>
      recordEntry({ partyId: String(party._id), type: "IOU", direction: "NEW_DISBURSEMENT", amount: 9, date, mode: "CASH", clientKey: "q1" }, actor);
    const [x, y] = await Promise.all([lend(), lend()]);
    expect(String(x._id)).toBe(String(y._id));
    expect(await QardIouEntry.countDocuments({})).toBe(1);
  });

  it("the form keeps its key until it changes or a save is confirmed", () => {
    const keys = form.makeKeyKeeper();
    const first = keys.keyFor({ amount: 5 });
    expect(keys.keyFor({ amount: 5 })).toBe(first);
    const changed = keys.keyFor({ amount: 6 });
    expect(changed).not.toBe(first);
    keys.saved();
    expect(keys.keyFor({ amount: 6 })).not.toBe(changed);
  });
});

describe("day in and out after an undo", () => {
  beforeEach(async () => {
    await QardIouEntry.deleteMany({});
  });

  it("500 undone then 600 entered reads In 600, Out 0", async () => {
    const wrong = await fee(studentId, 500);
    await reversePosting(String(wrong._id), { ...actor, role: "PRINCIPAL" });
    await fee(studentId, 600);
    expect(await cash(DAY)).toMatchObject({ in: 600, out: 0, closing: 600 });
  });

  it("an undone expense and transfer leave nothing on either side", async () => {
    await reversePosting(String((await rent(200))._id), { ...actor, role: "PRINCIPAL" });
    const t = await recordPosting({ date, kind: "TRANSFER", mode: "CASH", toLedger: "BANK", amount: 50 }, actor);
    await reversePosting(String(t._id), { ...actor, role: "PRINCIPAL" });
    const ledgers = (await dailySnapshot(DAY)).ledgers;
    for (const l of ledgers) expect(l).toMatchObject({ in: 0, out: 0, closing: 0 });
  });

  it("the same for Qard/IOU, a write-off included", async () => {
    const party = await FinanceParty.create({ name: "Sample Borrower", kind: "INDIVIDUAL", enteredByUserId: userId });
    const base = { partyId: String(party._id), type: "IOU", date, mode: "CASH" };
    await reverseEntry(String((await recordEntry({ ...base, direction: "NEW_DISBURSEMENT", amount: 100 }, { ...actor, role: "PRINCIPAL" }))._id), { ...actor, role: "PRINCIPAL" });
    await reverseEntry(String((await recordEntry({ ...base, direction: "ADJUSTMENT", amount: -40 }, { ...actor, role: "PRINCIPAL" }))._id), { ...actor, role: "PRINCIPAL" });
    for (const l of (await dailySnapshot(DAY)).ledgers) expect(l).toMatchObject({ in: 0, out: 0, closing: 0 });
  });
});

describe("no typed money is dropped", () => {
  it("a fee amount without a head is refused; an empty or unreadable one is never sent", () => {
    const line = (head: string | null, amount: string) => ({ head, amount, set: null, other: 0 });
    const read = (rows: ReturnType<typeof line>[]) => form.readFeeForm(rows, { supported: false, payer: null, coverage: [] });
    expect(read([line("TUITION", "৫০০"), line(null, "")])).toEqual({ lines: [{ head: "TUITION", amount: 500 }], total: 500, problem: null });
    expect(read([line(null, "500")]).problem).toBe("NO_HEAD");
    expect(read([line("TUITION", " ")]).problem).toBe("NOTHING");
    expect(read([line("TUITION", "5o")]).problem).toBe("BAD_AMOUNT");
  });

  it("a salary base that differs from the amount is refused", async () => {
    const salary = (amount?: number) =>
      recordPosting({ date, kind: "EXPENSE", mode: "BANK", expenseHead: "SALARY", salaryBaseAmount: 900, amount }, actor);
    await expect(salary(800)).rejects.toThrow(/দুই রকম/);
    expect(await FinancePosting.countDocuments({})).toBe(0);
    expect((await salary(900)).amount).toBe(900);
    expect((await salary()).amount).toBe(900);
  });
});

describe("before 6 a.m. in Dhaka", () => {
  it("today's entries are already in the balances and the outstanding", async () => {
    await QardIouEntry.deleteMany({});
    const party = await FinanceParty.create({ name: "Sample Borrower", kind: "INDIVIDUAL", enteredByUserId: userId });
    await rent(200);
    await recordEntry({ partyId: String(party._id), type: "IOU", direction: "NEW_DISBURSEMENT", amount: 100, date, mode: "CASH", dueDate: date }, actor);
    // 00:30 Dhaka on the 3rd is 18:30 UTC on the 2nd; only the clock is faked.
    jest.useFakeTimers({
      now: new Date("2026-12-02T18:30:00.000Z"),
      doNotFake: ["hrtime", "nextTick", "performance", "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame",
        "requestIdleCallback", "cancelIdleCallback", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
    });
    try {
      expect(endOfDhakaDay().toISOString()).toBe("2026-12-03T23:59:59.999Z");
      expect(await ledgerBalanceAsOf("CASH")).toBe(-300);
      expect(await partyOutstanding(String(party._id))).toMatchObject([{ type: "IOU", outstanding: 100 }]);
      expect(await overdueList()).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("student search and the undo question", () => {
  it("reads Bangla digits as 0-9", () => expect(form.latinDigits("T১১৮ Sample")).toBe("T118 Sample"));

  it("only the finance student picker folds digits, and the undo question names both buttons", () => {
    const read = (file: string) => readFileSync(path.join(__dirname, "../../../app/src", file), "utf8");
    expect(read("components/selects.tsx").match(/foldSearch=/g)).toHaveLength(1);
    for (const name of ["DayEntries.tsx", "QardDayEntries.tsx"]) {
      expect(screen(name)).toContain("cancelLabel: STR.finUndoKeep");
      expect(screen(name)).toContain("confirmLabel: STR.finUndoYes");
      expect(screen(name)).toMatch(/[mM]oney\(isReversal \? -/);
    }
  });
});
