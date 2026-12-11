/**
 * Finance S5 (D-#1726) — SALARY postings ↔ HR payroll run. Real in-memory MongoDB, real services.
 * Synthetic data only. Acceptance: 4 months of runs; imported postings linked; one month posted in
 * two instalments (no staff-mistake); difference 0 when fully linked; a reversal reopens it;
 * per-staff lines stay behind payroll:view.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { readFileSync } from "fs";
import path from "path";

const mockMistake = jest.fn().mockResolvedValue(true);
jest.mock("../modules/staff-mistakes/services/StaffMistakeNoteService", () => ({
  recordPlaceMistake: (...a: unknown[]) => mockMistake(...a),
  hasPlaceNote: jest.fn().mockResolvedValue(false),
}));

import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { SalaryPostingLink } from "../modules/finance/models/SalaryPostingLink";
import { PayrollRun } from "../modules/hr/models/PayrollRun";
import { Payslip } from "../modules/hr/models/Payslip";
import { recordPosting, reversePosting, postSalaryFromRun } from "../modules/finance/services/FinanceSnapshotService";
import { salaryMonth, salaryYear, linkSalaryPostings, unlinkSalaryPosting } from "../modules/finance/services/SalaryLinkService";

let mongo: MongoMemoryServer;
const actor = { userId: new Types.ObjectId().toString(), role: "OFFICE" } as never;
const runIds: Record<string, string> = {};

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await SalaryPostingLink.init();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

async function makeRun(monthKey: string, nets: number[], status = "approved_locked"): Promise<string> {
  const run = await PayrollRun.create({
    monthKey,
    status,
    workingDays: 26,
    preparedBy: new Types.ObjectId(),
    preparedAt: new Date(),
  });
  for (const [i, n] of nets.entries()) {
    await Payslip.create({
      payrollRunId: run._id,
      staffProfileId: new Types.ObjectId(),
      monthKey,
      snapshotName: `Staff ${i + 1}`,
      category: "teacher",
      grossSalary: n,
      dayRate: n / 26,
      netPay: n,
    });
  }
  return String(run._id);
}
const salary = (date: string, amount: number, mode = "BANK") =>
  recordPosting({ date: new Date(date), kind: "EXPENSE", mode, expenseHead: "SALARY", amount }, actor);

beforeEach(async () => {
  await Promise.all([FinancePosting.deleteMany({}), SalaryPostingLink.deleteMany({}), PayrollRun.deleteMany({}), Payslip.deleteMany({})]);
  mockMistake.mockClear();
  runIds["2026-08"] = await makeRun("2026-08", [1000, 2000]); // 3000
  runIds["2026-09"] = await makeRun("2026-09", [1500, 1500]); // 3000
  runIds["2026-10"] = await makeRun("2026-10", [4000]); // 4000
  runIds["2026-11"] = await makeRun("2026-11", [2500, 500]); // 3000
});

describe("salary ↔ payroll run", () => {
  it("end to end: link imported rows, post one month in two instalments, reverse reopens the difference", async () => {
    // Aug: two imported-style rows (bank + cash) linked → 0 difference. Linking afterwards is
    // not the instalment path for the second row, so the second row DOES flag (unlinked at entry).
    const a1 = await salary("2026-08-30T06:00:00Z", 2000);
    const a2 = await salary("2026-09-03T06:00:00Z", 1000, "CASH"); // paid early next month
    // Sep: one row
    const s1 = await salary("2026-09-28T06:00:00Z", 3000);
    // Oct: nothing yet; Nov: nothing yet
    mockMistake.mockClear();

    let aug = await salaryMonth("2026-08");
    expect(aug.run?.netTotal).toBe(3000);
    expect(aug.unlinked.map((p) => p.id)).toEqual(expect.arrayContaining([String(a1._id), String(a2._id), String(s1._id)].slice(0, 2)));
    expect(aug.difference).toBe(3000);

    expect(await linkSalaryPostings(runIds["2026-08"], [String(a1._id), String(a2._id)], "bank + cash", actor)).toBe(2);
    expect(await linkSalaryPostings(runIds["2026-09"], [String(s1._id)], null, actor)).toBe(1);
    aug = await salaryMonth("2026-08");
    expect(aug.linkedTotal).toBe(3000);
    expect(aug.difference).toBe(0);
    expect((await salaryMonth("2026-09")).difference).toBe(0);
    expect(aug.unlinked).toHaveLength(0);

    // Oct: posted from the run in two instalments — no staff-mistake.
    const i1 = await postSalaryFromRun({ runId: runIds["2026-10"], mode: "BANK", amount: 1500, date: new Date("2026-10-29T06:00:00Z") }, actor);
    const i2 = await postSalaryFromRun({ runId: runIds["2026-10"], mode: "CASH", date: new Date("2026-10-30T06:00:00Z") }, actor);
    expect(i2.amount).toBe(2500); // the remainder
    expect(mockMistake).not.toHaveBeenCalled();
    const oct = await salaryMonth("2026-10");
    expect(oct.linkedTotal).toBe(4000);
    expect(oct.difference).toBe(0);
    // idempotent: nothing left to post
    await expect(postSalaryFromRun({ runId: runIds["2026-10"], mode: "BANK", date: new Date("2026-10-31T06:00:00Z") }, actor)).rejects.toThrow();
    expect(await FinancePosting.countDocuments({ expenseHead: "SALARY", date: { $gte: new Date("2026-10-01") } })).toBe(2);

    // A reversed posting drops out and reopens the difference.
    await reversePosting(String(i1._id), actor);
    const oct2 = await salaryMonth("2026-10");
    expect(oct2.linkedTotal).toBe(2500);
    expect(oct2.difference).toBe(1500);
    // the reversal row is neither linked nor a candidate
    expect(oct2.unlinked).toHaveLength(0);

    // 12-month view: months without a run show postings only.
    const year = await salaryYear(2026);
    expect(year).toHaveLength(12);
    const jan = year[0];
    expect(jan.run).toBeNull();
    expect(jan.difference).toBeNull();
  });

  it("month before app payroll: posting total only", async () => {
    await salary("2026-03-30T06:00:00Z", 900);
    const m = await salaryMonth("2026-03");
    expect(m.run).toBeNull();
    expect(m.postingTotal).toBe(900);
    expect(m.unlinked).toHaveLength(1);
  });

  it("hand posting linked at entry to the same run does not raise SALARY_ENTERED_TWICE; an unlinked duplicate still does", async () => {
    const first = await salary("2026-11-28T06:00:00Z", 1000);
    await linkSalaryPostings(runIds["2026-11"], [String(first._id)], null, actor);
    mockMistake.mockClear();
    await recordPosting(
      { date: new Date("2026-11-29T06:00:00Z"), kind: "EXPENSE", mode: "CASH", expenseHead: "SALARY", amount: 2000 },
      actor,
      { salaryRunId: runIds["2026-11"] },
    );
    expect(mockMistake).not.toHaveBeenCalled();
    expect((await salaryMonth("2026-11")).difference).toBe(0);
    // an unlinked third row is a duplicate → flagged
    await salary("2026-11-30T06:00:00Z", 50);
    expect(mockMistake).toHaveBeenCalledTimes(1);
  });

  it("link rules: one run per posting, locked runs only, live salary only, unlink + relink", async () => {
    const p = await salary("2026-08-30T06:00:00Z", 3000);
    await linkSalaryPostings(runIds["2026-08"], [String(p._id)], null, actor);
    await expect(linkSalaryPostings(runIds["2026-09"], [String(p._id)], null, actor)).rejects.toThrow(/অন্য রান/);
    expect(await linkSalaryPostings(runIds["2026-08"], [String(p._id)], null, actor)).toBe(0); // already there
    const draft = await makeRun("2026-12", [100], "prepared");
    await expect(linkSalaryPostings(draft, [String(p._id)], null, actor)).rejects.toThrow();
    await expect(postSalaryFromRun({ runId: draft, mode: "BANK", date: new Date() }, actor)).rejects.toThrow();
    const other = await recordPosting({ date: new Date("2026-08-30T06:00:00Z"), kind: "EXPENSE", mode: "CASH", expenseHead: "RENT", amount: 5 }, actor);
    await expect(linkSalaryPostings(runIds["2026-08"], [String(other._id)], null, actor)).rejects.toThrow();
    await expect(linkSalaryPostings(runIds["2026-08"], ["not-an-id"], null, actor)).rejects.toThrow();

    expect(await unlinkSalaryPosting(String(p._id), actor)).toBe(true);
    expect(await unlinkSalaryPosting(String(p._id), actor)).toBe(false);
    expect(await linkSalaryPostings(runIds["2026-09"], [String(p._id)], null, actor)).toBe(1); // re-link elsewhere
    // a reversed posting cannot be linked
    const q = await salary("2026-10-02T06:00:00Z", 10);
    await reversePosting(String(q._id), actor);
    await expect(linkSalaryPostings(runIds["2026-10"], [String(q._id)], null, actor)).rejects.toThrow();
  });
});

describe("per-staff detail stays behind payroll:view (ADR-005)", () => {
  const res = readFileSync(path.join(__dirname, "..", "modules", "finance", "resolvers", "salaryLink.ts"), "utf8");
  it("finance exposes no per-staff field and every field is gated by finance_ledger", () => {
    expect(res).not.toMatch(/staffProfileId|snapshotName|Payslip\b/);
    const gates = res.match(/hasPermission: "([^"]+)"/g) ?? [];
    expect(gates.length).toBe(5);
    expect(gates.every((g) => g.includes("finance_ledger:"))).toBe(true);
  });
  it("the only per-staff read, payslipsForRun, requires payroll:view", () => {
    const hr = readFileSync(path.join(__dirname, "..", "modules", "hr", "resolvers", "payroll.ts"), "utf8");
    const i = hr.indexOf('queryField("payslipsForRun"');
    expect(hr.slice(i, i + 400)).toContain('hasPermission: "payroll:view"');
  });
});
