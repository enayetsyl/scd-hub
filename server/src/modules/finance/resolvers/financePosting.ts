/**
 * Finance posting resolvers (FIN-2A, prd-finance-fin2.md §3.A/§6, J-FIN2-1..J-FIN2-4).
 *
 * Record/reverse postings (append-only) and read the derived daily snapshot, month-to-date
 * totals, per-child fee history, and the PII-free HR salary pre-fill. EVERY field is gated
 * `finance:manage` (Principal+Office); no field is guardian-readable (REQ §5).
 *
 * Identity/operational plane; no corpus path (ADR-005). Dates cross as ISO strings.
 */
import { builder } from "../../../schema";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { FinanceError, assertNotAfterToday, type FinanceActor } from "../services/FinanceLedgerService";
import {
  recordPosting,
  reversePosting,
  dailySnapshot,
  monthToDate,
  studentFeeHistory,
  type DailySnapshot,
  type MonthToDate,
} from "../services/FinanceSnapshotService";
import { financeStudentOptions, type FinanceStudentOption } from "../services/FinanceStudentService";
import { dayPostingsPage, type DayPostingRow } from "../services/DayPostingsService";
import { pageRef } from "../../../pageRef";
import { hrPayrollNetPayableTotal, type HrNetPayableTotal } from "../services/HrPayrollBridge";
import type { IFinancePosting } from "../models/FinancePosting";

function actorOf(ctx: AppContext): FinanceActor {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  return { userId: ctx.auth.userId, role: ctx.auth.role };
}

function parseDate(value: string): Date {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new FinanceError(`তারিখ বৈধ নয়: ${value}`);
  return d;
}

// --- Input types ------------------------------------------------------------

const FeeLineInputRef = builder.inputType("FinanceFeeLineInput", {
  description: "One per-head line of a student fee (head ∈ FINANCE_STUDENT_FEE_HEADS, amount > 0).",
  fields: (t) => ({
    head: t.string({ required: true }),
    amount: t.float({ required: true }),
  }),
});

const SalaryAdjustmentInputRef = builder.inputType("FinanceSalaryAdjustmentInput", {
  description: "A manual SALARY adjustment line over the HR base (signed amount, D-#228).",
  fields: (t) => ({
    label: t.string({ required: true }),
    amount: t.float({ required: true }),
  }),
});

// --- Output types -----------------------------------------------------------

const FeeLineRef = builder.objectRef<{ head: string; amount: number; setAmount?: number | null }>("FinanceFeeLine");
FeeLineRef.implement({
  fields: (t) => ({
    head: t.exposeString("head"),
    amount: t.exposeFloat("amount"),
    setAmount: t.float({ nullable: true, resolve: (l) => l.setAmount ?? null }),
  }),
});

const PostingRef = builder.objectRef<IFinancePosting>("FinancePosting");
PostingRef.implement({
  description: "One append-only money event (FIN-2A). A reversal references the original via reversesPostingId.",
  fields: (t) => ({
    id: t.id({ resolve: (p) => p._id.toString() }),
    date: t.string({ resolve: (p) => p.date.toISOString() }),
    kind: t.exposeString("kind"),
    mode: t.exposeString("mode"),
    amount: t.exposeFloat("amount"),
    note: t.string({ nullable: true, resolve: (p) => p.note ?? null }),
    studentId: t.string({ nullable: true, resolve: (p) => (p.studentId ? p.studentId.toString() : null) }),
    feeLines: t.field({
      type: [FeeLineRef],
      nullable: true,
      resolve: (p) => (p.feeLines && p.feeLines.length ? p.feeLines.map((l) => ({ head: l.head, amount: l.amount, setAmount: l.setAmount ?? null })) : null),
    }),
    payer: t.string({ nullable: true, resolve: (p) => p.payer ?? null }),
    providerId: t.string({ nullable: true, resolve: (p) => (p.providerId ? p.providerId.toString() : null) }),
    incomeHead: t.string({ nullable: true, resolve: (p) => p.incomeHead ?? null }),
    expenseHead: t.string({ nullable: true, resolve: (p) => p.expenseHead ?? null }),
    movementHead: t.string({ nullable: true, resolve: (p) => p.movementHead ?? null }),
    toLedger: t.string({ nullable: true, resolve: (p) => p.toLedger ?? null }),
    salaryBaseAmount: t.float({ nullable: true, resolve: (p) => p.salaryBaseAmount ?? null }),
    reversesPostingId: t.string({ nullable: true, resolve: (p) => (p.reversesPostingId ? p.reversesPostingId.toString() : null) }),
    createdAt: t.string({ resolve: (p) => p.createdAt.toISOString() }),
  }),
});

const DayPostingRef = builder.objectRef<DayPostingRow>("FinanceDayPosting");
DayPostingRef.implement({
  description: "A posting in a day's list, with who entered it and whether it has been reversed.",
  fields: (t) => ({
    posting: t.field({ type: PostingRef, resolve: (r) => r.posting }),
    studentName: t.string({ nullable: true, resolve: (r) => r.studentName }),
    studentSchoolId: t.string({ nullable: true, resolve: (r) => r.studentSchoolId }),
    providerName: t.string({ nullable: true, resolve: (r) => r.providerName }),
    enteredByName: t.string({ nullable: true, resolve: (r) => r.enteredByName }),
    reversed: t.exposeBoolean("reversed"),
    imported: t.exposeBoolean("imported"),
    salaryLinked: t.exposeBoolean("salaryLinked"),
    undoRequestId: t.string({ nullable: true, resolve: (r) => r.undoRequestId }),
    undoRequestMine: t.exposeBoolean("undoRequestMine"),
  }),
});
const DayPostingPageRef = pageRef("FinanceDayPostingPage", DayPostingRef);

const FinanceStudentRef = builder.objectRef<FinanceStudentOption>("FinanceStudentOption");
FinanceStudentRef.implement({
  description: "A student as the finance picker shows them: id, school ID, name, class. Nothing else.",
  fields: (t) => ({
    id: t.exposeString("id"),
    schoolId: t.exposeString("schoolId"),
    name: t.exposeString("name"),
    nameBn: t.string({ nullable: true, resolve: (s) => s.nameBn }),
    classNameBn: t.string({ nullable: true, resolve: (s) => s.classNameBn }),
    active: t.exposeBoolean("active"),
  }),
});

const LedgerDaySnapshotRef = builder.objectRef<DailySnapshot["ledgers"][number]>("LedgerDaySnapshot");
LedgerDaySnapshotRef.implement({
  fields: (t) => ({
    ledger: t.exposeString("ledger"),
    opening: t.exposeFloat("opening"),
    in: t.exposeFloat("in"),
    out: t.exposeFloat("out"),
    closing: t.exposeFloat("closing"),
  }),
});

const DailySnapshotRef = builder.objectRef<DailySnapshot>("FinanceDailySnapshot");
DailySnapshotRef.implement({
  description: "The day's per-ledger opening/in/out/closing for Cash/Bank/Online (derived; FIN-2A).",
  fields: (t) => ({
    date: t.exposeString("date"),
    ledgers: t.field({ type: [LedgerDaySnapshotRef], resolve: (s) => s.ledgers }),
  }),
});

const HeadTotalRef = builder.objectRef<{ head: string; amount: number }>("FinanceHeadTotal");
HeadTotalRef.implement({
  fields: (t) => ({
    head: t.exposeString("head"),
    amount: t.exposeFloat("amount"),
  }),
});

const MonthToDateRef = builder.objectRef<MonthToDate>("FinanceMonthToDate");
MonthToDateRef.implement({
  description: "Month-to-date totals by head (fee/income/expense) + totals in/out (derived; FIN-2A).",
  fields: (t) => ({
    month: t.exposeString("month"),
    feeByHead: t.field({ type: [HeadTotalRef], resolve: (m) => m.feeByHead }),
    incomeByHead: t.field({ type: [HeadTotalRef], resolve: (m) => m.incomeByHead }),
    expenseByHead: t.field({ type: [HeadTotalRef], resolve: (m) => m.expenseByHead }),
    totalIn: t.exposeFloat("totalIn"),
    totalOut: t.exposeFloat("totalOut"),
    zakatReceived: t.float({ resolve: (m) => m.passThrough.received, description: "Zakat received in the month (pass-through; NOT in totalIn)." }),
    zakatPassedOn: t.float({ resolve: (m) => m.passThrough.passedOn, description: "Zakat passed on in the month (pass-through; NOT in totalOut)." }),
  }),
});

const HrNetPayableRef = builder.objectRef<HrNetPayableTotal>("HrPayrollNetPayable");
HrNetPayableRef.implement({
  description: "The PII-free HR net-payable aggregate for a month (Σ netPay over the approved_locked run, D-#228).",
  fields: (t) => ({
    monthKey: t.exposeString("monthKey"),
    total: t.exposeFloat("total"),
    found: t.exposeBoolean("found"),
  }),
});

// --- Mutations (finance:manage) ---------------------------------------------

builder.mutationField("recordFinancePosting", (t) =>
  t.field({
    type: PostingRef,
    description:
      "Append a money event (FEE_COLLECTION/OTHER_INCOME/EXPENSE/TRANSFER). The kind dictates the " +
      "required block; for SALARY pass salaryBaseAmount (HR total) + salaryAdjustments. Requires " +
      "finance_ledger:create. Audited FINANCE_POSTING_RECORDED.",
    authScopes: { hasPermission: "finance_ledger:create" },
    args: {
      date: t.arg.string({ required: true }),
      kind: t.arg.string({ required: true }),
      mode: t.arg.string({ required: true }),
      amount: t.arg.float({ required: false }),
      note: t.arg.string({ required: false }),
      studentId: t.arg.string({ required: false }),
      feeLines: t.arg({ type: [FeeLineInputRef], required: false }),
      payer: t.arg.string({ required: false, description: "FEE_COLLECTION of a supported student: GUARDIAN or FUND (FINANCE_FEE_PAYERS); required while support is in force on the date." }),
      incomeHead: t.arg.string({ required: false }),
      expenseHead: t.arg.string({ required: false }),
      toLedger: t.arg.string({ required: false }),
      salaryBaseAmount: t.arg.float({ required: false }),
      salaryAdjustments: t.arg({ type: [SalaryAdjustmentInputRef], required: false }),
      salaryRunId: t.arg.string({ required: false, description: "SALARY only: link the new posting to this approved_locked payroll run at once (D-#1726)." }),
      clientKey: t.arg.string({ required: false, description: "One per filled form: a repeated send returns the row already saved (D-#1740)." }),
    },
    resolve: (_root, args, ctx) =>
      recordPosting(
        {
          date: assertNotAfterToday(parseDate(args.date)),
          kind: args.kind,
          mode: args.mode,
          amount: args.amount ?? undefined,
          note: args.note ?? null,
          studentId: args.studentId ?? null,
          feeLines: args.feeLines ?? undefined,
          payer: args.payer ?? null,
          incomeHead: args.incomeHead ?? null,
          expenseHead: args.expenseHead ?? null,
          toLedger: args.toLedger ?? null,
          salaryBaseAmount: args.salaryBaseAmount ?? null,
          salaryAdjustments: args.salaryAdjustments ?? undefined,
          clientKey: args.clientKey ?? null,
        },
        actorOf(ctx),
        { salaryRunId: args.salaryRunId ?? null },
      ),
  }),
);

builder.mutationField("reverseFinancePosting", (t) =>
  t.field({
    type: PostingRef,
    description:
      "Reverse a posting — appends a linked negating posting (the original is never edited/deleted). " +
      "PRINCIPAL only (others: requestFinanceUndo). Requires finance_ledger:reverse. Audited FINANCE_POSTING_REVERSED.",
    authScopes: { hasPermission: "finance_ledger:reverse" },
    args: { postingId: t.arg.string({ required: true }) },
    resolve: (_root, args, ctx) => reversePosting(args.postingId, actorOf(ctx)),
  }),
);

// --- Reads (finance:manage) -------------------------------------------------

builder.queryField("financeDailySnapshot", (t) =>
  t.field({
    type: DailySnapshotRef,
    description: "The day's per-ledger opening/in/out/closing (Cash/Bank/Online), derived. Requires finance_ledger:view.",
    authScopes: { hasAnyPermission: ["finance_ledger:view", "reports:daily_snapshot"] },
    args: { date: t.arg.string({ required: true }) },
    resolve: (_root, args) => dailySnapshot(args.date),
  }),
);

builder.queryField("financeMonthToDate", (t) =>
  t.field({
    type: MonthToDateRef,
    description: "Month-to-date totals by head + totals in/out (YYYY-MM), derived. Requires finance_ledger:view.",
    authScopes: { hasPermission: "finance_ledger:view" },
    args: { month: t.arg.string({ required: true }) },
    resolve: (_root, args) => monthToDate(args.month),
  }),
);

builder.queryField("studentFeeHistory", (t) =>
  t.field({
    type: [PostingRef],
    description: "A student's FEE_COLLECTION postings, newest first. Requires finance_ledger:view.",
    authScopes: { hasPermission: "finance_ledger:view" },
    args: { studentId: t.arg.string({ required: true }) },
    resolve: (_root, args) => studentFeeHistory(args.studentId),
  }),
);

builder.queryField("hrPayrollNetPayableTotal", (t) =>
  t.field({
    type: HrNetPayableRef,
    description:
      "The PII-free HR net-payable aggregate for a month — the SALARY posting pre-fill (D-#228). " +
      "No individual payslip crosses. Requires finance_ledger:view.",
    authScopes: { hasPermission: "finance_ledger:view" },
    args: { monthKey: t.arg.string({ required: true }) },
    resolve: (_root, args) => hrPayrollNetPayableTotal(args.monthKey),
  }),
);

builder.queryField("financeDayPostingsPage", (t) =>
  t.field({
    type: DayPostingPageRef,
    description: "One day's postings (YYYY-MM-DD), newest entry first, paged. Requires finance_ledger:view.",
    authScopes: { hasPermission: "finance_ledger:view" },
    args: { date: t.arg.string({ required: true }), page: t.arg.int({ required: false }), pageSize: t.arg.int({ required: false }) },
    resolve: (_root, args, ctx) => dayPostingsPage(args.date, { page: args.page, pageSize: args.pageSize }, actorOf(ctx).userId),
  }),
);

builder.queryField("financeStudents", (t) =>
  t.field({
    type: [FinanceStudentRef],
    description:
      "The finance student picker: every student (those who left included) as id, school ID, name, class. " +
      "Open to whoever records fees, reads the books, sets fee support or sends fee reminders. Children whose " +
      "fees have not started are left out unless includeFeesNotStarted (the read-only fee history).",
    args: { includeFeesNotStarted: t.arg.boolean({ required: false }) },
    authScopes: { hasAnyPermission: ["finance_ledger:create", "finance_ledger:view", "fee_support:edit", "finance_ledger:remind"] },
    resolve: (_root, args) => financeStudentOptions(args.includeFeesNotStarted === true),
  }),
);
