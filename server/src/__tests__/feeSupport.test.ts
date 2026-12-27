/**
 * Finance FIN-2B tests (prd-finance-fin2.md §10.2, J-FIN2-5..J-FIN2-7 + §3.B math).
 *   A. Pure `splitFee` (FULL / AMOUNT cap / uncovered / mixed) + `activeAllocationFor`
 *      (latest-by-createdAt, effective-dating, status, endDate).
 *   B. The service — DB-free (models + Student + renderTemplate + emitFinanceFeeDue +
 *      writeAudit mocked): allocation append + audit, provider receipt, the derived
 *      provider statement (raised − received = outstanding, J-FIN2-6), and the guardian
 *      fee-due chase (wa.me + emit + audit; null when no due, J-FIN2-7).
 */
import { splitFee, activeAllocationFor, type AllocationLike } from "../modules/finance/feeSplit";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

interface Row { _id: { toString(): string }; [k: string]: unknown }
const mockProviders: Row[] = [];
const mockAllocs: Row[] = [];
const mockReceipts: Row[] = [];
const mockPostings: Row[] = [];
const mockStudents: Row[] = [];
let mockSeq = 0;
const mockAudits: Array<Record<string, unknown>> = [];
const mockEmits: Array<Record<string, unknown>> = [];

const idStr = (x: unknown): string | null => (x ? (x as { toString(): string }).toString() : null);
const matchVal = (rv: unknown, cond: unknown): boolean => {
  if (cond && typeof cond === "object" && !(cond instanceof Date)) {
    const c = cond as Record<string, unknown>;
    if ("$ne" in c) return idStr(rv) !== idStr(c.$ne);
    if ("$in" in c) return (c.$in as unknown[]).map(idStr).includes(idStr(rv));
    if ("$lte" in c) return (rv as Date).getTime() <= (c.$lte as Date).getTime();
    return true;
  }
  return idStr(rv) === idStr(cond) || rv === cond;
};
const matches = (r: Row, q: Record<string, unknown>): boolean =>
  Object.entries(q).every(([k, v]) => matchVal(r[k], v));

const query = (arr: Row[]) => ({ lean: () => Promise.resolve(arr), sort: () => Promise.resolve(arr) });
function makeModel(store: Row[], prefix: string) {
  return {
    create: (doc: Record<string, unknown>) => {
      const seq = ++mockSeq;
      const row: Row = { ...doc, _id: { toString: () => `${prefix}-${seq}` }, createdAt: new Date(Date.now() + seq) };
      store.push(row);
      return Promise.resolve(row);
    },
    find: (q: Record<string, unknown> = {}) => query(store.filter((r) => matches(r, q))),
    exists: (q: Record<string, unknown> = {}) => Promise.resolve(store.find((r) => matches(r, q)) ?? null),
    findById: (id: string) => ({ lean: () => Promise.resolve(store.find((r) => r._id.toString() === id) ?? null), then: (res: (v: unknown) => unknown) => Promise.resolve(store.find((r) => r._id.toString() === id) ?? null).then(res) }),
  };
}

jest.mock("../modules/finance/models/FeeProvider", () => ({ FeeProvider: makeModel(mockProviders, "prov") }));
jest.mock("../modules/finance/models/FeeSupportAllocation", () => ({ FeeSupportAllocation: makeModel(mockAllocs, "alloc") }));
jest.mock("../modules/finance/models/ProviderReceipt", () => ({ ProviderReceipt: makeModel(mockReceipts, "rcpt") }));
jest.mock("../modules/finance/models/FinancePosting", () => ({ FinancePosting: makeModel(mockPostings, "fp") }));
jest.mock("../modules/foundation/models/Student", () => ({ Student: makeModel(mockStudents, "stu") }));
jest.mock("../modules/templates/services/MessageTemplateService", () => ({
  renderTemplate: (key: string, params: Record<string, unknown> = {}) => Promise.resolve(`${key}|${JSON.stringify(params)}`),
}));
jest.mock("../modules/notifications/services/emitters", () => ({
  emitFinanceFeeDue: (ev: Record<string, unknown>) => {
    mockEmits.push(ev);
    return Promise.resolve(["g1"]);
  },
}));
jest.mock("../modules/platform/services/AuditService", () => ({
  writeAudit: (p: Record<string, unknown>) => { mockAudits.push(p); return Promise.resolve(); },
}));

import * as FS from "../modules/finance/services/FeeSupportService";
import { FinanceError } from "../modules/finance/services/FinanceLedgerService";

const ACTOR = { userId: "office-1", role: "OFFICE" };
const HEAD = { userId: "head-1", role: "PRINCIPAL" };
const d = (iso: string) => new Date(iso);
// valid 24-hex student ids (Types.ObjectId(...) is used in the service filters)
const STU1 = "0000000000000000000000a1";
const PROV1 = "0000000000000000000000b1";

// The reminder switch is off by default (its off state is in financeEntryFixes.test.ts).
beforeAll(() => { process.env.FINANCE_GUARDIAN_REMINDER_ENABLED = "1"; });
afterAll(() => { delete process.env.FINANCE_GUARDIAN_REMINDER_ENABLED; });

beforeEach(() => {
  [mockProviders, mockAllocs, mockReceipts, mockPostings, mockStudents].forEach((s) => (s.length = 0));
  mockAudits.length = 0;
  mockEmits.length = 0;
  mockSeq = 0;
});

// ===========================================================================
// A. Pure math
// ===========================================================================

describe("A. splitFee (the pure per-head fee-split)", () => {
  test("uncovered head ⇒ all guardian-due", () => {
    const s = splitFee([{ head: "TUITION", amount: 1000 }], []);
    expect(s).toMatchObject({ gross: 1000, providerDue: 0, guardianDue: 1000 });
  });

  test("FULL ⇒ all provider-due", () => {
    const s = splitFee([{ head: "TUITION", amount: 1000 }], [{ head: "TUITION", type: "FULL" }]);
    expect(s).toMatchObject({ providerDue: 1000, guardianDue: 0 });
  });

  test("J-FIN2-5 AMOUNT caps the provider share; the rest is guardian-due", () => {
    const s = splitFee([{ head: "TUITION", amount: 1000 }], [{ head: "TUITION", type: "AMOUNT", amount: 400 }]);
    expect(s).toMatchObject({ providerDue: 400, guardianDue: 600 });
  });

  test("AMOUNT cap above the posted amount never exceeds it", () => {
    const s = splitFee([{ head: "TUITION", amount: 300 }], [{ head: "TUITION", type: "AMOUNT", amount: 400 }]);
    expect(s).toMatchObject({ providerDue: 300, guardianDue: 0 });
  });

  test("mixed lines: FULL on one head, AMOUNT on another, uncovered on a third", () => {
    const s = splitFee(
      [{ head: "TUITION", amount: 1000 }, { head: "TRANSPORT", amount: 500 }, { head: "BOOKS_STATIONERIES", amount: 300 }],
      [{ head: "TUITION", type: "FULL" }, { head: "TRANSPORT", type: "AMOUNT", amount: 200 }],
    );
    expect(s.gross).toBe(1800);
    expect(s.providerDue).toBe(1200); // 1000 + 200
    expect(s.guardianDue).toBe(600); // 300 (transport remainder) + 300 (books)
  });
});

describe("A2. activeAllocationFor", () => {
  const a = (over: Partial<AllocationLike>): AllocationLike => ({
    studentId: STU1, providerId: PROV1, coverage: [], effectiveDate: d("2026-06-01"), endDate: null, status: "ACTIVE", createdAt: d("2026-06-01T10:00:00Z"), ...over,
  });

  test("latest by createdAt with effectiveDate ≤ asOf wins", () => {
    const list = [a({ createdAt: d("2026-06-01T10:00:00Z"), coverage: [{ head: "TUITION", type: "FULL" }] }), a({ createdAt: d("2026-06-05T10:00:00Z"), coverage: [{ head: "TUITION", type: "AMOUNT", amount: 100 }] })];
    expect(activeAllocationFor(list, STU1, d("2026-06-10"))?.coverage[0].type).toBe("AMOUNT");
  });

  test("effective-dating: an allocation not yet effective is ignored", () => {
    const list = [a({ effectiveDate: d("2026-06-10") })];
    expect(activeAllocationFor(list, STU1, d("2026-06-09"))).toBeNull();
  });

  test("ENDED status + a past endDate are excluded", () => {
    expect(activeAllocationFor([a({ status: "ENDED" })], STU1, d("2026-06-10"))).toBeNull();
    expect(activeAllocationFor([a({ endDate: d("2026-06-05") })], STU1, d("2026-06-10"))).toBeNull();
  });
});

describe("A3. an ENDED row ends the support", () => {
  const a = (over: Partial<AllocationLike>): AllocationLike => ({
    studentId: STU1, providerId: PROV1, coverage: [{ head: "TUITION", type: "FULL" }], effectiveDate: d("2026-06-01"), endDate: null, status: "ACTIVE", createdAt: d("2026-06-01T10:00:00Z"), ...over,
  });
  const ended = a({ status: "ENDED", effectiveDate: d("2026-08-01"), createdAt: d("2026-07-20T10:00:00Z") });

  test("from its effective date no older ACTIVE row counts; before it the old one still does", () => {
    expect(activeAllocationFor([a({}), ended], STU1, d("2026-08-01"))).toBeNull();
    expect(activeAllocationFor([ended, a({})], STU1, d("2026-09-10"))).toBeNull();
    expect(activeAllocationFor([a({}), ended], STU1, d("2026-07-31"))).not.toBeNull();
  });

  test("an ENDED row with its own past end date does not bring the old support back", () => {
    expect(activeAllocationFor([a({}), { ...ended, endDate: d("2026-08-31") }], STU1, d("2026-09-10"))).toBeNull();
  });

  test("a later ACTIVE row starts support again", () => {
    const again = a({ effectiveDate: d("2026-10-01"), createdAt: d("2026-09-25T10:00:00Z") });
    expect(activeAllocationFor([a({}), ended, again], STU1, d("2026-10-02"))).toBe(again);
  });
});

describe("A3b. a later row past its end date does not bring the older one back", () => {
  const row = (type: string, eff: string, end: string | null, made: string): AllocationLike => ({
    studentId: STU1, providerId: PROV1, coverage: [{ head: "TUITION", type }], effectiveDate: d(eff), endDate: end ? d(end) : null, status: "ACTIVE", createdAt: d(made),
  });
  const list = [row("FULL", "2026-01-01", null, "2026-01-01"), row("HALF", "2026-03-01", "2026-06-30", "2026-02-20")];

  test("FULL, then HALF for March to June: after June there is no support", () => {
    expect(activeAllocationFor(list, STU1, d("2026-02-28"))?.coverage[0].type).toBe("FULL");
    expect(activeAllocationFor(list, STU1, d("2026-06-30"))?.coverage[0].type).toBe("HALF");
    expect(activeAllocationFor(list, STU1, d("2026-07-01"))).toBeNull();
  });
});

describe("A3c. the effective date decides, the day a row was written only between equal dates", () => {
  const row = (type: string, eff: string, made: string, status = "ACTIVE"): AllocationLike => ({
    studentId: STU1, providerId: PROV1, coverage: [{ head: "TUITION", type }], effectiveDate: d(eff), endDate: null, status, createdAt: d(made),
  });

  test("an end from July stands, though a June change was written after it", () => {
    const list = [row("FULL", "2026-01-01", "2026-01-01"), row("FULL", "2026-07-01", "2026-06-20", "ENDED"), row("HALF", "2026-06-01", "2026-06-25")];
    expect(activeAllocationFor(list, STU1, d("2026-06-15"))?.coverage[0].type).toBe("HALF");
    expect(activeAllocationFor(list, STU1, d("2026-08-05"))).toBeNull();
  });

  test("a change scheduled for March rules in March, though January was corrected afterwards", () => {
    const list = [row("HALF", "2027-03-01", "2026-12-10"), row("FULL", "2027-01-01", "2027-01-05")];
    expect(activeAllocationFor(list, STU1, d("2027-01-10"))?.coverage[0].type).toBe("FULL");
    expect(activeAllocationFor(list, STU1, d("2027-03-05"))?.coverage[0].type).toBe("HALF");
  });
});

describe("A4. HALF and a named payer", () => {
  test.each([[1000, 500, 500], [3501, 1750, 1751], [1, 0, 1]])("HALF of %i: fund %i, guardian %i (the odd taka is the guardian's)", (amount, fund, guardian) => {
    expect(splitFee([{ head: "TUITION", amount }], [{ head: "TUITION", type: "HALF" }])).toMatchObject({ providerDue: fund, guardianDue: guardian });
  });

  test("a receipt with a payer is never split again", () => {
    const lines = [{ head: "TUITION", amount: 1750 }, { head: "EXAM_FEE", amount: 100 }];
    const cov = [{ head: "TUITION", type: "HALF" }];
    expect(splitFee(lines, cov, "GUARDIAN")).toMatchObject({ providerDue: 0, guardianDue: 1850 });
    expect(splitFee(lines, cov, "FUND")).toMatchObject({ providerDue: 1850, guardianDue: 0 });
    expect(splitFee(lines, cov, null)).toMatchObject({ providerDue: 875, guardianDue: 975 });
  });
});

// ===========================================================================
// B. The service
// ===========================================================================

describe("B. FeeSupportService", () => {
  const seedProvider = async () => {
    mockProviders.push({ _id: { toString: () => PROV1 }, name: "Zakat Fund", active: true } as Row);
  };
  const seedStudent = (over: Partial<Row> = {}) => {
    mockStudents.push({ _id: { toString: () => STU1 }, name: "Asila", phone: "01711000000", ...over } as Row);
  };
  const seedFee = (lines: Array<{ head: string; amount: number }>, date: string, reversed = false) => {
    mockPostings.push({ _id: { toString: () => `fp-${++mockSeq}` }, kind: "FEE_COLLECTION", studentId: { toString: () => STU1 }, date: d(date), feeLines: lines, reversesPostingId: reversed ? { toString: () => "x" } : null } as Row);
  };
  const seedAlloc = (coverage: Array<{ head: string; type: string; amount?: number }>, eff: string) => {
    mockAllocs.push({ _id: { toString: () => `alloc-${++mockSeq}` }, studentId: { toString: () => STU1 }, providerId: { toString: () => PROV1 }, coverage, effectiveDate: d(eff), endDate: null, status: "ACTIVE", createdAt: d(eff) } as Row);
  };

  test("setFeeSupportAllocation validates coverage, appends + audits", async () => {
    await seedProvider();
    seedStudent();
    const row = await FS.setFeeSupportAllocation(
      { studentId: STU1, providerId: PROV1, coverage: [{ head: "TUITION", type: "FULL" }], effectiveDate: d("2026-06-01") },
      HEAD,
    );
    expect(row.status).toBe("ACTIVE");
    expect(mockAllocs).toHaveLength(1);
    expect(mockAudits.some((x) => x.eventKind === "FEE_SUPPORT_ALLOCATION_SET")).toBe(true);
  });

  test("even the first support is refused to the Office", async () => {
    await seedProvider();
    seedStudent();
    await expect(
      FS.setFeeSupportAllocation({ studentId: STU1, providerId: PROV1, coverage: [{ head: "TUITION", type: "HALF" }], effectiveDate: d("2026-06-01") }, ACTOR),
    ).rejects.toThrow(/প্রধান শিক্ষকের অনুমতি/);
    expect(mockAllocs).toHaveLength(0);
  });

  test("setFeeSupportAllocation rejects an AMOUNT head with no amount + an unknown head", async () => {
    await seedProvider();
    seedStudent();
    await expect(FS.setFeeSupportAllocation({ studentId: STU1, providerId: PROV1, coverage: [{ head: "TUITION", type: "AMOUNT" }], effectiveDate: d("2026-06-01") }, ACTOR)).rejects.toThrow(FinanceError);
    await expect(FS.setFeeSupportAllocation({ studentId: STU1, providerId: PROV1, coverage: [{ head: "NOPE", type: "FULL" }], effectiveDate: d("2026-06-01") }, ACTOR)).rejects.toThrow(FinanceError);
  });

  test("J-FIN2-6 provider statement: raised (derived via splitFee) − received = outstanding", async () => {
    await seedProvider();
    seedAlloc([{ head: "TUITION", type: "AMOUNT", amount: 400 }], "2026-06-01");
    seedFee([{ head: "TUITION", amount: 1000 }], "2026-06-05"); // provider-due 400
    seedFee([{ head: "TUITION", amount: 1000 }], "2026-06-10"); // provider-due 400
    mockReceipts.push({ _id: { toString: () => "rcpt-1" }, providerId: { toString: () => PROV1 }, amount: 500 } as Row);

    const stmt = await FS.providerStatement(PROV1);
    expect(stmt.raised).toBe(800);
    expect(stmt.received).toBe(500);
    expect(stmt.outstanding).toBe(300);
  });

  test("provider statement: payer FUND counts whole, GUARDIAN nothing, none is split; a fund reversal subtracts", async () => {
    await seedProvider();
    seedAlloc([{ head: "TUITION", type: "HALF" }], "2026-06-01");
    const paid = (amount: number, date: string, payer: string | null, reversed = false) => {
      seedFee([{ head: "TUITION", amount }], date, reversed);
      if (payer) Object.assign(mockPostings[mockPostings.length - 1], { payer, providerId: payer === "FUND" ? { toString: () => PROV1 } : undefined });
    };
    paid(2000, "2026-06-05", "FUND");
    paid(1751, "2026-06-05", "GUARDIAN");
    paid(3501, "2026-06-06", null); // fund 1750
    paid(200, "2026-06-07", "FUND");
    paid(200, "2026-06-08", "FUND", true);
    const stmt = await FS.providerStatement(PROV1);
    expect(stmt.raised).toBe(3750); // 2000 + 1750 + (200 - 200); split again it would be 3625
    expect([stmt.received, stmt.outstanding]).toEqual([2000, 1750]); // FUND entries are money that arrived
    expect(await FS.guardianDueFor(STU1)).toBe(3502); // 1751 named + 1751 of the unnamed receipt
  });

  test("provider statement stops at an ENDED row, also one naming another provider", async () => {
    await seedProvider();
    seedAlloc([{ head: "TUITION", type: "FULL" }], "2026-06-01");
    seedAlloc([{ head: "TUITION", type: "FULL" }], "2026-07-01");
    Object.assign(mockAllocs[1], { status: "ENDED", providerId: { toString: () => "0000000000000000000000b2" } });
    seedFee([{ head: "TUITION", amount: 1000 }], "2026-06-05");
    seedFee([{ head: "TUITION", amount: 1000 }], "2026-07-05");
    expect((await FS.providerStatement(PROV1)).raised).toBe(1000);
  });

  test("a head listed twice in coverage, and an end date on an ENDED row, are refused", async () => {
    await seedProvider();
    seedStudent();
    const base = { studentId: STU1, providerId: PROV1, effectiveDate: d("2026-06-01") };
    const full = { head: "TUITION", type: "FULL" };
    await expect(FS.setFeeSupportAllocation({ ...base, coverage: [full, { head: "TUITION", type: "HALF" }] }, HEAD)).rejects.toThrow(/দুবার/);
    await expect(FS.setFeeSupportAllocation({ ...base, coverage: [full], status: "ENDED", endDate: d("2026-07-01") }, HEAD)).rejects.toThrow(/শেষ তারিখ/);
    expect(mockAllocs).toHaveLength(0);
  });

  test("two providers one after the other: each statement holds only its own months", async () => {
    const second = "0000000000000000000000b2";
    await seedProvider();
    mockProviders.push({ _id: { toString: () => second }, name: "Second Fund", active: true } as Row);
    seedAlloc([{ head: "TUITION", type: "FULL" }], "2026-06-01");
    seedAlloc([{ head: "TUITION", type: "HALF" }], "2026-08-01");
    Object.assign(mockAllocs[1], { providerId: { toString: () => second } });
    seedFee([{ head: "TUITION", amount: 1000 }], "2026-07-05");
    seedFee([{ head: "TUITION", amount: 1000 }], "2026-08-05");
    mockReceipts.push({ _id: { toString: () => "rcpt-1" }, providerId: { toString: () => PROV1 }, amount: 400 } as Row);
    expect(await FS.providerStatement(PROV1)).toMatchObject({ raised: 1000, received: 400, outstanding: 600 });
    expect(await FS.providerStatement(second)).toMatchObject({ raised: 500, received: 0, outstanding: 500 });
  });

  test("recordProviderReceipt appends + audits; rejects bad mode/amount", async () => {
    await seedProvider();
    const r = await FS.recordProviderReceipt({ providerId: PROV1, amount: 500, date: d("2026-06-12"), mode: "BANK" }, ACTOR);
    expect(r.amount).toBe(500);
    expect(mockAudits.some((x) => x.eventKind === "PROVIDER_RECEIPT_RECORDED")).toBe(true);
    await expect(FS.recordProviderReceipt({ providerId: PROV1, amount: 0, date: d("2026-06-12"), mode: "BANK" }, ACTOR)).rejects.toThrow(FinanceError);
    await expect(FS.recordProviderReceipt({ providerId: PROV1, amount: 50, date: d("2026-06-12"), mode: "WALLET" }, ACTOR)).rejects.toThrow(FinanceError);
  });

  test("J-FIN2-7 chaseFeeDue: derives guardian-due, builds wa.me, emits, audits", async () => {
    seedStudent();
    seedAlloc([{ head: "TUITION", type: "AMOUNT", amount: 400 }], "2026-06-01");
    seedFee([{ head: "TUITION", amount: 1000 }], "2026-06-05"); // guardian-due 600

    const out = await FS.chaseFeeDue(STU1, ACTOR, d("2026-06-15"));
    expect(out).not.toBeNull();
    expect(out!.guardianDue).toBe(600);
    expect(out!.waLink).toContain("wa.me/01711000000");
    expect(out!.notifiedGuardianIds).toEqual(["g1"]);
    expect(mockEmits).toHaveLength(1);
    expect(mockAudits.some((x) => x.eventKind === "FINANCE_FEE_DUE_CHASED")).toBe(true);
  });

  test("J-FIN2-7 chaseFeeDue returns null when there is no outstanding guardian-due (FULL coverage)", async () => {
    seedStudent();
    seedAlloc([{ head: "TUITION", type: "FULL" }], "2026-06-01");
    seedFee([{ head: "TUITION", amount: 1000 }], "2026-06-05"); // guardian-due 0

    const out = await FS.chaseFeeDue(STU1, ACTOR, d("2026-06-15"));
    expect(out).toBeNull();
    expect(mockEmits).toHaveLength(0);
  });

  test("chaseFeeDue: a phone-less family is unreachableByWa but still emits to login-enabled guardians", async () => {
    seedStudent({ phone: undefined });
    seedFee([{ head: "TUITION", amount: 1000 }], "2026-06-05"); // no allocation ⇒ all guardian-due

    const out = await FS.chaseFeeDue(STU1, ACTOR, d("2026-06-15"));
    expect(out!.guardianDue).toBe(1000);
    expect(out!.waLink).toBeNull();
    expect(out!.unreachableByWa).toBe(true);
    expect(out!.notifiedGuardianIds).toEqual(["g1"]);
  });
});
