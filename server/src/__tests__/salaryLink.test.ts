/**
 * Finance S5 (D-#1726) — SALARY postings ↔ HR payroll run. Real in-memory MongoDB, real services.
 * Synthetic data only. Acceptance: 4 months of runs; imported postings linked; one month posted in
 * two instalments (no staff-mistake); difference 0 when fully linked; a reversal reopens it;
 * per-staff lines stay behind payroll:view.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

const mockMistake = jest.fn().mockResolvedValue(true);
jest.mock("../modules/staff-mistakes/services/StaffMistakeNoteService", () => ({
  recordPlaceMistake: (...a: unknown[]) => mockMistake(...a),
  hasPlaceNote: jest.fn().mockResolvedValue(false),
}));

import { StaffMistake } from "../modules/staff-mistakes/models/StaffMistake";
import { StaffMistakeNote } from "../modules/staff-mistakes/models/StaffMistakeNote";
import { SalaryRunLock } from "../modules/finance/models/SalaryRunLock";
import { builder } from "../schema";
import "../modules/finance/resolvers/salaryLink";
import "../modules/hr/resolvers/payroll";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { SalaryPostingLink } from "../modules/finance/models/SalaryPostingLink";
import { PayrollRun } from "../modules/hr/models/PayrollRun";
import { Payslip } from "../modules/hr/models/Payslip";
import { recordPosting, reversePosting, postSalaryFromRun } from "../modules/finance/services/FinanceSnapshotService";
import { FinanceError } from "../modules/finance/services/FinanceLedgerService";
import { salaryMonth, salaryYear, linkSalaryPostings, unlinkSalaryPosting } from "../modules/finance/services/SalaryLinkService";

let mongo: MongoMemoryServer;
const actor = { userId: new Types.ObjectId().toString(), role: "OFFICE" } as { userId: string; role: "OFFICE" } as never as { userId: string; role: string };
// Changing money data is the Principal's (27 Dec 2026).
const head = { userId: actor.userId, role: "PRINCIPAL" };
const runIds: Record<string, string> = {};

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await SalaryPostingLink.init();
  await SalaryRunLock.init();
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
  await Promise.all([FinancePosting.deleteMany({}), SalaryPostingLink.deleteMany({}), SalaryRunLock.deleteMany({}), StaffMistake.deleteMany({}), StaffMistakeNote.deleteMany({}), PayrollRun.deleteMany({}), Payslip.deleteMany({})]);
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
    const a1 = await salary("2026-08-30T00:00:00Z", 2000);
    const a2 = await salary("2026-09-03T00:00:00Z", 1000, "CASH"); // paid early next month
    // Sep: one row
    const s1 = await salary("2026-09-28T00:00:00Z", 3000);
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
    const i1 = await postSalaryFromRun({ runId: runIds["2026-10"], mode: "BANK", amount: 1500, date: new Date("2026-10-29T00:00:00Z") }, actor);
    const i2 = await postSalaryFromRun({ runId: runIds["2026-10"], mode: "CASH", date: new Date("2026-10-30T00:00:00Z") }, actor);
    expect(i2.amount).toBe(2500); // the remainder
    expect(mockMistake).not.toHaveBeenCalled();
    const oct = await salaryMonth("2026-10");
    expect(oct.linkedTotal).toBe(4000);
    expect(oct.difference).toBe(0);
    // idempotent: nothing left to post
    await expect(postSalaryFromRun({ runId: runIds["2026-10"], mode: "BANK", date: new Date("2026-10-31T00:00:00Z") }, actor)).rejects.toThrow();
    expect(await FinancePosting.countDocuments({ expenseHead: "SALARY", date: { $gte: new Date("2026-10-01") } })).toBe(2);

    // A reversed posting drops out and reopens the difference.
    await reversePosting(String(i1._id), { ...actor, role: "PRINCIPAL" });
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
    await salary("2026-03-30T00:00:00Z", 900);
    const m = await salaryMonth("2026-03");
    expect(m.run).toBeNull();
    expect(m.postingTotal).toBe(900);
    expect(m.unlinked).toHaveLength(1);
  });

  it("hand posting linked at entry to the same run does not raise SALARY_ENTERED_TWICE; an unlinked duplicate still does", async () => {
    const first = await salary("2026-11-28T00:00:00Z", 1000);
    await linkSalaryPostings(runIds["2026-11"], [String(first._id)], null, actor);
    mockMistake.mockClear();
    await recordPosting(
      { date: new Date("2026-11-29T00:00:00Z"), kind: "EXPENSE", mode: "CASH", expenseHead: "SALARY", amount: 2000 },
      actor,
      { salaryRunId: runIds["2026-11"] },
    );
    expect(mockMistake).not.toHaveBeenCalled();
    expect((await salaryMonth("2026-11")).difference).toBe(0);
    // an unlinked third row is a duplicate → flagged
    await salary("2026-11-30T00:00:00Z", 50);
    expect(mockMistake).toHaveBeenCalledTimes(1);
  });

  it("link rules: one run per posting, locked runs only, live salary only, unlink + relink", async () => {
    const p = await salary("2026-09-02T00:00:00Z", 3000); // in both Aug (+10d) and Sep windows
    await linkSalaryPostings(runIds["2026-08"], [String(p._id)], null, actor);
    await expect(linkSalaryPostings(runIds["2026-09"], [String(p._id)], null, actor)).rejects.toThrow(/অন্য রান/);
    expect(await linkSalaryPostings(runIds["2026-08"], [String(p._id)], null, actor)).toBe(0); // already there
    const draft = await makeRun("2026-12", [100], "prepared");
    await expect(linkSalaryPostings(draft, [String(p._id)], null, actor)).rejects.toThrow();
    await expect(postSalaryFromRun({ runId: draft, mode: "BANK", date: new Date() }, actor)).rejects.toThrow();
    const other = await recordPosting({ date: new Date("2026-08-30T00:00:00Z"), kind: "EXPENSE", mode: "CASH", expenseHead: "RENT", amount: 5 }, actor);
    await expect(linkSalaryPostings(runIds["2026-08"], [String(other._id)], null, actor)).rejects.toThrow();
    await expect(linkSalaryPostings(runIds["2026-08"], ["not-an-id"], null, actor)).rejects.toThrow();

    expect(await unlinkSalaryPosting(String(p._id), head)).toBe(true);
    expect(await unlinkSalaryPosting(String(p._id), head)).toBe(false);
    expect(await linkSalaryPostings(runIds["2026-09"], [String(p._id)], null, actor)).toBe(1); // re-link elsewhere
    // a reversed posting cannot be linked
    const q = await salary("2026-10-02T00:00:00Z", 10);
    await reversePosting(String(q._id), { ...actor, role: "PRINCIPAL" });
    await expect(linkSalaryPostings(runIds["2026-10"], [String(q._id)], null, actor)).rejects.toThrow();
  });
});

describe("S5 fix round (D-#1726)", () => {
  it("1. salaryRunId posting cannot exceed the run's remainder (fully linked run refuses)", async () => {
    await postSalaryFromRun({ runId: runIds["2026-11"], mode: "BANK", date: new Date("2026-11-28T00:00:00Z") }, actor); // all 3000
    await expect(
      recordPosting({ date: new Date("2026-11-29T00:00:00Z"), kind: "EXPENSE", mode: "CASH", expenseHead: "SALARY", amount: 1 }, actor, { salaryRunId: runIds["2026-11"] }),
    ).rejects.toThrow(/বাকি|remainder/);
    await expect(
      recordPosting({ date: new Date("2026-10-29T00:00:00Z"), kind: "EXPENSE", mode: "CASH", expenseHead: "SALARY", amount: 4001 }, actor, { salaryRunId: runIds["2026-10"] }),
    ).rejects.toThrow(/বাকি|remainder/);
    expect(await FinancePosting.countDocuments({ expenseHead: "SALARY" })).toBe(1);
  });

  it("2. two concurrent postSalaryFromRun calls → exactly one posting", async () => {
    const call = () => postSalaryFromRun({ runId: runIds["2026-10"], mode: "BANK", date: new Date("2026-10-29T00:00:00Z") }, actor);
    const res = await Promise.allSettled([call(), call()]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(res.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await FinancePosting.countDocuments({ expenseHead: "SALARY" })).toBe(1);
    expect(await SalaryRunLock.countDocuments({})).toBe(0); // released
  });

  it("4. catch-up: the Aug run posted in December is posted and linked; dated before Aug is refused and writes nothing", async () => {
    const p = await postSalaryFromRun({ runId: runIds["2026-08"], mode: "BANK", date: new Date("2026-12-11T00:00:00Z") }, actor);
    expect(p.amount).toBe(3000);
    expect(await SalaryPostingLink.countDocuments({ postingId: p._id, payrollRunId: runIds["2026-08"] })).toBe(1);
    const before = await FinancePosting.countDocuments({});
    await expect(
      postSalaryFromRun({ runId: runIds["2026-09"], mode: "BANK", date: new Date("2026-08-31T00:00:00Z") }, actor),
    ).rejects.toThrow(/আগের|before/);
    await expect(
      recordPosting({ date: new Date("2026-08-31T00:00:00Z"), kind: "EXPENSE", mode: "CASH", expenseHead: "SALARY", amount: 10 }, actor, { salaryRunId: runIds["2026-09"] }),
    ).rejects.toThrow(/আগের|before/);
    expect(await FinancePosting.countDocuments({})).toBe(before);
    // the link mutation path still enforces the +10-day window for existing postings
    const late = await salary("2026-12-20T00:00:00Z", 10);
    await expect(linkSalaryPostings(runIds["2026-08"], [String(late._id)], null, actor)).rejects.toThrow();
  });

  it("5. a failure in the link step leaves no live unlinked posting (compensating reversal)", async () => {
    const spy = jest.spyOn(SalaryPostingLink, "create").mockRejectedValueOnce(new Error("boom") as never);
    await expect(postSalaryFromRun({ runId: runIds["2026-09"], mode: "BANK", date: new Date("2026-09-28T00:00:00Z") }, actor)).rejects.toThrow("boom");
    spy.mockRestore();
    const m = await salaryMonth("2026-09");
    expect(m.postingTotal).toBe(0); // original + reversal net out; nothing live
    expect(m.unlinked).toHaveLength(0);
    expect(await SalaryRunLock.countDocuments({})).toBe(0);
  });

  it("6. recordPosting(salaryRunId) and postSalaryFromRun share the lock: together they would overpay → exactly one succeeds", async () => {
    const res = await Promise.allSettled([
      recordPosting({ date: new Date("2026-10-29T00:00:00Z"), kind: "EXPENSE", mode: "CASH", expenseHead: "SALARY", amount: 3000 }, actor, { salaryRunId: runIds["2026-10"] }),
      postSalaryFromRun({ runId: runIds["2026-10"], mode: "BANK", amount: 3000, date: new Date("2026-10-29T00:00:00Z") }, actor),
    ]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await FinancePosting.countDocuments({ expenseHead: "SALARY" })).toBe(1);
    expect(await SalaryRunLock.countDocuments({})).toBe(0);
  });

  it("3. a posting linked to another run is not an 'other' for the next run's 2b posting; an unlinked duplicate still flags", async () => {
    const sep = await salary("2026-10-03T00:00:00Z", 3000); // Sep salary paid early Oct
    await linkSalaryPostings(runIds["2026-09"], [String(sep._id)], null, actor);
    mockMistake.mockClear();
    await postSalaryFromRun({ runId: runIds["2026-10"], mode: "BANK", date: new Date("2026-10-29T00:00:00Z") }, actor);
    expect(mockMistake).not.toHaveBeenCalled();
    await salary("2026-10-30T00:00:00Z", 10); // unlinked extra → flagged
    expect(mockMistake).toHaveBeenCalledTimes(1);
  });

  it("4. linking a hand posting to a run that already holds one closes its open SALARY_ENTERED_TWICE mistake", async () => {
    mockMistake.mockImplementation(async (ev: { refKey: string; kind: string }) => {
      const note = await StaffMistakeNote.create({ kind: ev.kind, refKey: ev.refKey, staffUserId: new Types.ObjectId(actor.userId), episode: 1, lines: [] });
      await StaffMistake.create({
        staffUserId: new Types.ObjectId(actor.userId), kind: ev.kind, tier: 2, sourceId: note._id, dateKey: "2026-11-29",
        status: "EXPLANATION_DUE", explainDueAt: new Date(Date.now() + 86_400_000), autoCounted: false,
      });
      return true;
    });
    try {
      const first = await salary("2026-11-28T00:00:00Z", 1000);
      await linkSalaryPostings(runIds["2026-11"], [String(first._id)], null, actor);
      const second = await salary("2026-11-29T00:00:00Z", 2000); // hand entry, no run → flagged
      expect(await StaffMistake.countDocuments({ status: "EXPLANATION_DUE" })).toBe(1);
      await linkSalaryPostings(runIds["2026-11"], [String(second._id)], null, actor);
      expect(await StaffMistake.countDocuments({ status: "EXPLANATION_DUE" })).toBe(0);
      const done = await StaffMistake.findOne({ kind: "SALARY_ENTERED_TWICE" }).lean();
      expect(done?.status).toBe("EXCUSED");
      const { Audit } = await import("../modules/platform/models/Audit");
      expect(await Audit.countDocuments({ eventKind: "SALARY_POSTING_LINKED", "meta.closedSecondSalaryMistakes": 1 })).toBe(1);
    } finally {
      mockMistake.mockReset().mockResolvedValue(true);
    }
  });

  it("5/6. month bounds are UTC; a posting outside run month + 10 days is refused", async () => {
    const edge = await salary("2026-12-10T00:00:00Z", 100); // Nov run: window ends before 2026-12-11
    await linkSalaryPostings(runIds["2026-11"], [String(edge._id)], null, actor);
    const late = await salary("2026-12-11T00:00:00Z", 100);
    await expect(linkSalaryPostings(runIds["2026-11"], [String(late._id)], null, actor)).rejects.toThrow(/বাইরে/);
    const early = await salary("2026-10-31T00:00:00Z", 100);
    await expect(linkSalaryPostings(runIds["2026-11"], [String(early._id)], null, actor)).rejects.toThrow(/বাইরে/);
    const m = await salaryMonth("2026-11");
    expect(m.unlinked.map((p) => p.id)).not.toContain(String(late._id));
    expect(m.linked.map((p) => p.id)).toContain(String(edge._id));
  });

  it("7. the same posting linked to two runs at once → FinanceError, never a raw E11000", async () => {
    const p = await salary("2026-10-02T00:00:00Z", 100); // inside both Sep(+10d) and Oct windows
    const res = await Promise.allSettled([
      linkSalaryPostings(runIds["2026-09"], [String(p._id)], null, actor),
      linkSalaryPostings(runIds["2026-10"], [String(p._id)], null, actor),
    ]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const bad = res.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(bad.reason).toBeInstanceOf(FinanceError);
    expect((bad.reason as { code?: number }).code).not.toBe(11000);
    expect(await SalaryPostingLink.countDocuments({ postingId: p._id })).toBe(1);
  });
});

describe("resolver level: finance never returns per-staff data; payslipsForRun needs payroll:view (ADR-005)", () => {
  builder.mutationField("_salaryTestNoop", (t) => t.boolean({ resolve: () => true }));
  const schema = builder.toSchema();
  const run = (source: string, role: string | null): Promise<ExecutionResult> =>
    graphql({ schema, source, contextValue: { auth: role ? { role, userId: new Types.ObjectId().toString() } : null } }) as Promise<ExecutionResult>;
  const denied = (r: ExecutionResult) => (r.errors?.length ?? 0) > 0;

  it("the finance salary view is gated by finance_ledger:view and carries only run totals", async () => {
    const q = `query { financeSalaryMonth(monthKey: "2026-08") { run { netTotal payslipCount } difference linked { amount } } }`;
    expect(denied(await run(q, null))).toBe(true);
    expect(denied(await run(q, "TEACHER"))).toBe(true);
    const ok = await run(q, "PRINCIPAL");
    expect(ok.errors).toBeUndefined();
    expect((ok.data as { financeSalaryMonth: { run: { netTotal: number } } }).financeSalaryMonth.run.netTotal).toBe(3000);
    // no per-staff field exists on the finance types
    const probe = await run(`query { financeSalaryMonth(monthKey: "2026-08") { run { staffProfileId } } }`, "PRINCIPAL");
    expect(denied(probe)).toBe(true);
  });

  it("link/unlink/post mutations need finance_ledger:create", async () => {
    const m = `mutation { unlinkSalaryPosting(postingId: "${new Types.ObjectId()}") }`;
    expect(denied(await run(m, "TEACHER"))).toBe(true);
    expect((await run(m, "PRINCIPAL")).errors).toBeUndefined();
  });

  it("payslipsForRun (the only per-staff read) is refused without payroll:view and served with it", async () => {
    const q = `query { payslipsForRun(runId: "${runIds["2026-08"]}") { snapshotName } }`;
    expect(denied(await run(q, "TEACHER"))).toBe(true);
    const ok = await run(q, "PRINCIPAL");
    expect(ok.errors).toBeUndefined();
    expect((ok.data as { payslipsForRun: unknown[] }).payslipsForRun).toHaveLength(2);
  });

  it("postSalaryFromRun accepts only YYYY-MM-DD and stores UTC midnight", async () => {
    const m = (d: string) => `mutation { postSalaryFromRun(runId: "${runIds["2026-10"]}", mode: "BANK", date: "${d}", amount: 100) }`;
    expect(denied(await run(m("2026-10-29T10:00:00+06:00"), "PRINCIPAL"))).toBe(true);
    expect(denied(await run(m("2026-02-31"), "PRINCIPAL"))).toBe(true);
    expect((await run(m("2026-10-29"), "PRINCIPAL")).errors).toBeUndefined();
    const row = await FinancePosting.findOne({ expenseHead: "SALARY" }).lean();
    expect(row?.date.toISOString()).toBe("2026-10-29T00:00:00.000Z");
  });
});
