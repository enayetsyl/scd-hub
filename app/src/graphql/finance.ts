/**
 * Typed GraphQL operations for the Finance / Accounting module (FIN-6B app surfaces
 * over the FIN-1..FIN-6A server resolvers — server/src/modules/finance/*).
 * Hand-authored to mirror the resolvers exactly; NO server change. Kept in its own
 * module to avoid bloating operations.ts (same pattern as observation.ts).
 *
 * The app build does NOT validate against the live schema, so ops are plain gql
 * strings — but field names match the server EXACTLY. The snapshot ledger field is
 * named `in` (a JS keyword); it is aliased to `moneyIn` in the query so the TS is clean.
 */
import { gql } from "urql";
import type { FinanceChangeKind } from "@scd/shared";

type NoVars = Record<string, never>;

// ---------------------------------------------------------------------------
// Shared sub-shapes
// ---------------------------------------------------------------------------

export interface FinanceAmountByHeadT {
  head: string;
  amount: number;
}
export interface FinanceLedgerVecT {
  CASH: number;
  BANK: number;
  ONLINE: number;
}
const AMOUNT_BY_HEAD = `head amount`;
const LEDGER_VEC = `CASH BANK ONLINE`;

// ---------------------------------------------------------------------------
// FIN-1 — ledgers + opening balances
// ---------------------------------------------------------------------------

export interface LedgerOpeningBalanceT {
  id: string;
  ledger: string;
  amount: number;
  effectiveDate: string;
  note: string | null;
  enteredByUserId: string;
  createdAt: string;
}
export interface FinanceLedgerBalanceT {
  ledger: string;
  amount: number;
}

const OPENING_BALANCE_FIELDS = `id ledger amount effectiveDate note enteredByUserId createdAt`;

export const SET_LEDGER_OPENING_BALANCE = gql<
  { setLedgerOpeningBalance: LedgerOpeningBalanceT },
  { ledger: string; amount: number; effectiveDate: string; note?: string | null }
>`
  mutation SetLedgerOpeningBalance($ledger: String!, $amount: Float!, $effectiveDate: String!, $note: String) {
    setLedgerOpeningBalance(ledger: $ledger, amount: $amount, effectiveDate: $effectiveDate, note: $note) {
      ${OPENING_BALANCE_FIELDS}
    }
  }
`;

export const LEDGER_OPENING_BALANCES_QUERY = gql<
  { ledgerOpeningBalances: FinanceLedgerBalanceT[] },
  { asOf?: string | null }
>`
  query LedgerOpeningBalances($asOf: String) {
    ledgerOpeningBalances(asOf: $asOf) { ledger amount }
  }
`;

export const LEDGER_BALANCE_AS_OF_QUERY = gql<
  { ledgerBalanceAsOf: FinanceLedgerBalanceT },
  { ledger: string; asOf?: string | null }
>`
  query LedgerBalanceAsOf($ledger: String!, $asOf: String) {
    ledgerBalanceAsOf(ledger: $ledger, asOf: $asOf) { ledger amount }
  }
`;

// ---------------------------------------------------------------------------
// FIN-2A — postings + daily snapshot + month-to-date + fee history
// ---------------------------------------------------------------------------

export interface FinanceFeeLineT {
  head: string;
  amount: number;
  /** The amount set in the student's fee plan when the entry was made; null = no plan then. */
  setAmount?: number | null;
}
export interface FinancePostingT {
  id: string;
  date: string;
  kind: string;
  mode: string | null;
  amount: number;
  note: string | null;
  studentId: string | null;
  feeLines: FinanceFeeLineT[] | null;
  incomeHead: string | null;
  expenseHead: string | null;
  movementHead: string | null;
  toLedger: string | null;
  salaryBaseAmount: number | null;
  reversesPostingId: string | null;
  /** GUARDIAN | FUND, for a student with fee support; null otherwise. */
  payer?: string | null;
  createdAt: string;
}

const POSTING_FIELDS = `id date kind mode amount note studentId feeLines { head amount setAmount } incomeHead expenseHead movementHead toLedger salaryBaseAmount reversesPostingId payer createdAt`;

export interface FeeLineInput {
  head: string;
  amount: number;
}
export interface SalaryAdjustmentInput {
  label: string;
  amount: number;
}

export const RECORD_FINANCE_POSTING = gql<
  { recordFinancePosting: FinancePostingT },
  {
    date: string;
    kind: string;
    mode: string;
    amount?: number | null;
    note?: string | null;
    studentId?: string | null;
    feeLines?: FeeLineInput[] | null;
    incomeHead?: string | null;
    expenseHead?: string | null;
    toLedger?: string | null;
    salaryBaseAmount?: number | null;
    salaryAdjustments?: SalaryAdjustmentInput[] | null;
    payer?: string | null;
    clientKey?: string | null;
  }
>`
  mutation RecordFinancePosting(
    $date: String!, $kind: String!, $mode: String!, $amount: Float, $note: String,
    $studentId: String, $feeLines: [FinanceFeeLineInput!], $incomeHead: String, $expenseHead: String,
    $toLedger: String, $salaryBaseAmount: Float, $salaryAdjustments: [FinanceSalaryAdjustmentInput!],
    $payer: String, $clientKey: String
  ) {
    recordFinancePosting(
      date: $date, kind: $kind, mode: $mode, amount: $amount, note: $note,
      studentId: $studentId, feeLines: $feeLines, incomeHead: $incomeHead, expenseHead: $expenseHead,
      toLedger: $toLedger, salaryBaseAmount: $salaryBaseAmount, salaryAdjustments: $salaryAdjustments, payer: $payer, clientKey: $clientKey
    ) { ${POSTING_FIELDS} }
  }
`;

export const REVERSE_FINANCE_POSTING = gql<
  { reverseFinancePosting: FinancePostingT },
  { postingId: string }
>`
  mutation ReverseFinancePosting($postingId: String!) {
    reverseFinancePosting(postingId: $postingId) { ${POSTING_FIELDS} }
  }
`;

export interface FinanceSnapshotLedgerT {
  ledger: string;
  opening: number;
  moneyIn: number;
  out: number;
  closing: number;
}
export interface FinanceDailySnapshotT {
  date: string;
  ledgers: FinanceSnapshotLedgerT[];
}

export const FINANCE_DAILY_SNAPSHOT_QUERY = gql<
  { financeDailySnapshot: FinanceDailySnapshotT },
  { date: string }
>`
  query FinanceDailySnapshot($date: String!) {
    financeDailySnapshot(date: $date) {
      date
      ledgers { ledger opening moneyIn: in out closing }
    }
  }
`;

export interface FinanceMonthToDateT {
  month: string;
  feeByHead: FinanceAmountByHeadT[];
  incomeByHead: FinanceAmountByHeadT[];
  expenseByHead: FinanceAmountByHeadT[];
  totalIn: number;
  totalOut: number;
}

export const FINANCE_MONTH_TO_DATE_QUERY = gql<
  { financeMonthToDate: FinanceMonthToDateT },
  { month: string }
>`
  query FinanceMonthToDate($month: String!) {
    financeMonthToDate(month: $month) {
      month
      feeByHead { ${AMOUNT_BY_HEAD} }
      incomeByHead { ${AMOUNT_BY_HEAD} }
      expenseByHead { ${AMOUNT_BY_HEAD} }
      totalIn totalOut
    }
  }
`;

export const STUDENT_FEE_HISTORY_QUERY = gql<
  { studentFeeHistory: FinancePostingT[] },
  { studentId: string }
>`
  query StudentFeeHistory($studentId: String!) {
    studentFeeHistory(studentId: $studentId) { ${POSTING_FIELDS} }
  }
`;

export interface HrPayrollNetPayableT {
  monthKey: string;
  total: number;
  found: boolean;
}

export const HR_PAYROLL_NET_PAYABLE_TOTAL_QUERY = gql<
  { hrPayrollNetPayableTotal: HrPayrollNetPayableT },
  { monthKey: string }
>`
  query HrPayrollNetPayableTotal($monthKey: String!) {
    hrPayrollNetPayableTotal(monthKey: $monthKey) { monthKey total found }
  }
`;

// ---------------------------------------------------------------------------
// FIN-2B — providers, fee-support allocations, receipts, fee-due chase
// ---------------------------------------------------------------------------

export interface FeeProviderT {
  id: string;
  name: string;
  nameBn: string | null;
  contact: string | null;
  note: string | null;
  active: boolean;
}

const PROVIDER_FIELDS = `id name nameBn contact note active`;

export const CREATE_FEE_PROVIDER = gql<
  { createFeeProvider: FeeProviderT },
  { name: string; nameBn?: string | null; contact?: string | null; note?: string | null }
>`
  mutation CreateFeeProvider($name: String!, $nameBn: String, $contact: String, $note: String) {
    createFeeProvider(name: $name, nameBn: $nameBn, contact: $contact, note: $note) { ${PROVIDER_FIELDS} }
  }
`;

export const FEE_PROVIDERS_QUERY = gql<{ feeProviders: FeeProviderT[] }, NoVars>`
  query FeeProviders { feeProviders { ${PROVIDER_FIELDS} } }
`;

export interface FeeCoverageT {
  head: string;
  type: string;
  amount: number | null;
}
export interface FeeSupportAllocationT {
  id: string;
  studentId: string;
  providerId: string;
  coverage: FeeCoverageT[];
  effectiveDate: string;
  endDate: string | null;
  status: string;
  note: string | null;
  createdAt: string;
}
export interface FeeCoverageInput {
  head: string;
  type: string;
  amount?: number | null;
}

const ALLOCATION_FIELDS = `id studentId providerId coverage { head type amount } effectiveDate endDate status note createdAt`;

export const SET_FEE_SUPPORT_ALLOCATION = gql<
  { setFeeSupportAllocation: FeeSupportAllocationT },
  {
    studentId: string;
    providerId: string;
    coverage: FeeCoverageInput[];
    effectiveDate: string;
    endDate?: string | null;
    status?: string | null;
    note?: string | null;
  }
>`
  mutation SetFeeSupportAllocation(
    $studentId: String!, $providerId: String!, $coverage: [FinanceCoverageItemInput!]!,
    $effectiveDate: String!, $endDate: String, $status: String, $note: String
  ) {
    setFeeSupportAllocation(
      studentId: $studentId, providerId: $providerId, coverage: $coverage,
      effectiveDate: $effectiveDate, endDate: $endDate, status: $status, note: $note
    ) { ${ALLOCATION_FIELDS} }
  }
`;

export interface ProviderReceiptT {
  id: string;
  providerId: string;
  amount: number;
  date: string;
  mode: string | null;
  note: string | null;
}

export const RECORD_PROVIDER_RECEIPT = gql<
  { recordProviderReceipt: ProviderReceiptT },
  { providerId: string; amount: number; date: string; mode: string; note?: string | null }
>`
  mutation RecordProviderReceipt($providerId: String!, $amount: Float!, $date: String!, $mode: String!, $note: String) {
    recordProviderReceipt(providerId: $providerId, amount: $amount, date: $date, mode: $mode, note: $note) {
      id providerId amount date mode note
    }
  }
`;

export interface FinanceFeeDueChaseOutcomeT {
  studentId: string;
  studentName: string;
  guardianDue: number;
  messageBn: string;
  waLink: string | null;
  unreachableByWa: boolean;
  notifiedGuardianIds: string[];
}

export const CHASE_FEE_DUE = gql<
  { chaseFeeDue: FinanceFeeDueChaseOutcomeT },
  { studentId: string; asOf?: string | null }
>`
  mutation ChaseFeeDue($studentId: String!, $asOf: String) {
    chaseFeeDue(studentId: $studentId, asOf: $asOf) {
      studentId studentName guardianDue messageBn waLink unreachableByWa notifiedGuardianIds
    }
  }
`;

export interface FinanceProviderStatementT {
  providerId: string;
  providerName: string;
  raised: number;
  received: number;
  outstanding: number;
}

export const FINANCE_PROVIDER_STATEMENT_QUERY = gql<
  { financeProviderStatement: FinanceProviderStatementT },
  { providerId: string }
>`
  query FinanceProviderStatement($providerId: String!) {
    financeProviderStatement(providerId: $providerId) {
      providerId providerName raised received outstanding
    }
  }
`;

// ---------------------------------------------------------------------------
// FIN-3 — Qard/IOU register: parties + entries + outstanding/overdue
// ---------------------------------------------------------------------------

export interface FinancePartyT {
  id: string;
  name: string;
  nameBn: string | null;
  kind: string;
  contact: string | null;
  note: string | null;
  active: boolean;
}

const PARTY_FIELDS = `id name nameBn kind contact note active`;

export const SET_FINANCE_PARTY = gql<
  { setFinanceParty: FinancePartyT },
  { name: string; nameBn?: string | null; kind: string; contact?: string | null; note?: string | null }
>`
  mutation SetFinanceParty($name: String!, $nameBn: String, $kind: String!, $contact: String, $note: String) {
    setFinanceParty(name: $name, nameBn: $nameBn, kind: $kind, contact: $contact, note: $note) { ${PARTY_FIELDS} }
  }
`;

export const FINANCE_PARTIES_QUERY = gql<{ financeParties: FinancePartyT[] }, NoVars>`
  query FinanceParties { financeParties { ${PARTY_FIELDS} } }
`;

export interface QardIouScheduleInput {
  dueDate: string;
  amount: number;
}
export interface QardIouEntryT {
  id: string;
  partyId: string;
  type: string;
  direction: string;
  amount: number;
  date: string;
  mode: string | null;
  dueDate: string | null;
  note: string | null;
  reversesEntryId: string | null;
  createdAt: string;
}

const QARD_IOU_ENTRY_FIELDS = `id partyId type direction amount date mode dueDate note reversesEntryId createdAt`;

export const RECORD_QARD_IOU_ENTRY = gql<
  { recordQardIouEntry: QardIouEntryT },
  {
    partyId: string;
    type: string;
    direction: string;
    amount: number;
    date: string;
    mode: string;
    dueDate?: string | null;
    schedule?: QardIouScheduleInput[] | null;
    note?: string | null;
    reversesEntryId?: string | null;
    clientKey?: string | null;
  }
>`
  mutation RecordQardIouEntry(
    $partyId: String!, $type: String!, $direction: String!, $amount: Float!, $date: String!,
    $mode: String!, $dueDate: String, $schedule: [QardIouScheduleInput!], $note: String, $reversesEntryId: String,
    $clientKey: String
  ) {
    recordQardIouEntry(
      partyId: $partyId, type: $type, direction: $direction, amount: $amount, date: $date,
      mode: $mode, dueDate: $dueDate, schedule: $schedule, note: $note, reversesEntryId: $reversesEntryId, clientKey: $clientKey
    ) { ${QARD_IOU_ENTRY_FIELDS} }
  }
`;

export interface QardIouOutstandingT {
  partyId: string;
  type: string;
  outstanding: number;
}

export const QARD_IOU_PARTY_OUTSTANDING_QUERY = gql<
  { qardIouPartyOutstanding: QardIouOutstandingT[] },
  { partyId: string; asOf?: string | null }
>`
  query QardIouPartyOutstanding($partyId: String!, $asOf: String) {
    qardIouPartyOutstanding(partyId: $partyId, asOf: $asOf) { partyId type outstanding }
  }
`;

export interface QardIouOverdueT {
  partyId: string;
  type: string;
  outstanding: number;
  oldestDueDate: string | null;
  daysLate: number;
}

export const QARD_IOU_OVERDUE_QUERY = gql<
  { qardIouOverdue: QardIouOverdueT[] },
  { asOf?: string | null }
>`
  query QardIouOverdue($asOf: String) {
    qardIouOverdue(asOf: $asOf) { partyId type outstanding oldestDueDate daysLate }
  }
`;

export const QARD_IOU_PARTY_ENTRIES_QUERY = gql<
  { qardIouPartyEntries: QardIouEntryT[] },
  { partyId: string }
>`
  query QardIouPartyEntries($partyId: String!) {
    qardIouPartyEntries(partyId: $partyId) { ${QARD_IOU_ENTRY_FIELDS} }
  }
`;

// ---------------------------------------------------------------------------
// FIN-4 — reconciliation
// ---------------------------------------------------------------------------

export interface ReconciliationEntryT {
  id: string;
  date: string;
  bankStatementBalance: number | null;
  /** STATEMENT (last line of that day) | STATEMENT_CARRIED (earlier day's last line) | MANUAL (typed). */
  bankBalanceSource: string | null;
  bankBalanceLineDate: string | null;
  appBankBalance: number;
  bankDiff: number | null;
  eximusClosing: FinanceLedgerVecT | null;
  appClosing: FinanceLedgerVecT;
  eximusDiff: FinanceLedgerVecT | null;
  note: string | null;
  createdAt: string;
}
export interface EximusClosingInput {
  CASH: number;
  BANK: number;
  ONLINE: number;
}

const RECON_FIELDS = `id date bankStatementBalance bankBalanceSource bankBalanceLineDate appBankBalance bankDiff eximusClosing { ${LEDGER_VEC} } appClosing { ${LEDGER_VEC} } eximusDiff { ${LEDGER_VEC} } note createdAt`;

export const RECORD_RECONCILIATION = gql<
  { recordReconciliation: ReconciliationEntryT },
  { date: string; bankStatementBalance?: number | null; eximusClosing?: EximusClosingInput | null; note?: string | null }
>`
  mutation RecordReconciliation($date: String!, $bankStatementBalance: Float, $eximusClosing: FinanceLedgerTripleInput, $note: String) {
    recordReconciliation(date: $date, bankStatementBalance: $bankStatementBalance, eximusClosing: $eximusClosing, note: $note) {
      ${RECON_FIELDS}
    }
  }
`;

export const LATEST_RECONCILIATION_QUERY = gql<
  { latestReconciliation: ReconciliationEntryT | null },
  { date?: string | null }
>`
  query LatestReconciliation($date: String!) {
    latestReconciliation(date: $date) { ${RECON_FIELDS} }
  }
`;

export const RECONCILIATION_HISTORY_QUERY = gql<
  { reconciliationHistory: ReconciliationEntryT[] },
  { from?: string | null; to?: string | null }
>`
  query ReconciliationHistory($from: String!, $to: String!) {
    reconciliationHistory(from: $from, to: $to) { ${RECON_FIELDS} }
  }
`;

// D-#761: the paged history the screen reads; the list query above stays for released bundles.
export const RECONCILIATION_HISTORY_PAGE_QUERY = gql<
  { reconciliationHistoryPage: { rows: ReconciliationEntryT[]; total: number; page: number; pageSize: number } },
  { from: string; to: string; page: number; pageSize: number }
>`
  query ReconciliationHistoryPage($from: String!, $to: String!, $page: Int, $pageSize: Int) {
    reconciliationHistoryPage(from: $from, to: $to, page: $page, pageSize: $pageSize) {
      rows { ${RECON_FIELDS} }
      total
      page
      pageSize
    }
  }
`;

export const UNRECONCILED_DAYS_QUERY = gql<
  { unreconciledDays: string[] },
  { from: string; to: string }
>`
  query UnreconciledDays($from: String!, $to: String!) {
    unreconciledDays(from: $from, to: $to)
  }
`;

// ---------------------------------------------------------------------------
// FIN-5 — budget lines + budget-vs-actual + surplus/deficit
// ---------------------------------------------------------------------------

export interface BudgetMonthlyOverrideT {
  monthKey: string;
  amount: number;
}
export interface BudgetLineT {
  id: string;
  academicYearId: string;
  head: string;
  kind: string;
  annualAmount: number;
  monthlyOverrides: BudgetMonthlyOverrideT[];
  note: string | null;
}
export interface BudgetMonthlyOverrideInput {
  monthKey: string;
  amount: number;
}

const BUDGET_LINE_FIELDS = `id academicYearId head kind annualAmount monthlyOverrides { monthKey amount } note`;

export const SET_BUDGET_LINE = gql<
  { setBudgetLine: BudgetLineT },
  {
    academicYearId: string;
    head: string;
    kind: string;
    annualAmount: number;
    monthlyOverrides?: BudgetMonthlyOverrideInput[] | null;
    note?: string | null;
  }
>`
  mutation SetBudgetLine(
    $academicYearId: String!, $head: String!, $kind: String!, $annualAmount: Float!,
    $monthlyOverrides: [BudgetMonthlyOverrideInput!], $note: String
  ) {
    setBudgetLine(
      academicYearId: $academicYearId, head: $head, kind: $kind, annualAmount: $annualAmount,
      monthlyOverrides: $monthlyOverrides, note: $note
    ) { ${BUDGET_LINE_FIELDS} }
  }
`;

export const BUDGET_LINES_QUERY = gql<
  { budgetLines: BudgetLineT[] },
  { academicYearId: string }
>`
  query BudgetLines($academicYearId: String!) {
    budgetLines(academicYearId: $academicYearId) { ${BUDGET_LINE_FIELDS} }
  }
`;

export interface BudgetVsActualMonthT {
  monthKey: string;
  target: number;
  actual: number;
  variance: number;
}
export interface BudgetVsActualLineT {
  head: string;
  kind: string;
  annualTarget: number;
  months: BudgetVsActualMonthT[];
  cumulativeTarget: number;
  cumulativeActual: number;
  cumulativeVariance: number;
}
export interface BudgetVsActualT {
  academicYearId: string;
  asOfMonth: string;
  lines: BudgetVsActualLineT[];
}

export const BUDGET_VS_ACTUAL_QUERY = gql<
  { budgetVsActual: BudgetVsActualT },
  { academicYearId: string; asOf?: string | null }
>`
  query BudgetVsActual($academicYearId: String!, $asOf: String) {
    budgetVsActual(academicYearId: $academicYearId, asOf: $asOf) {
      academicYearId asOfMonth
      lines {
        head kind annualTarget
        months { monthKey target actual variance }
        cumulativeTarget cumulativeActual cumulativeVariance
      }
    }
  }
`;

export interface BudgetSurplusMonthT {
  monthKey: string;
  income: number;
  expense: number;
  surplus: number;
}
export interface BudgetSurplusDeficitT {
  academicYearId: string;
  months: BudgetSurplusMonthT[];
  ytdIncome: number;
  ytdExpense: number;
  ytdSurplus: number;
}

export const BUDGET_SURPLUS_DEFICIT_QUERY = gql<
  { budgetSurplusDeficit: BudgetSurplusDeficitT },
  { academicYearId: string; asOf?: string | null }
>`
  query BudgetSurplusDeficit($academicYearId: String!, $asOf: String) {
    budgetSurplusDeficit(academicYearId: $academicYearId, asOf: $asOf) {
      academicYearId
      months { monthKey income expense surplus }
      ytdIncome ytdExpense ytdSurplus
    }
  }
`;

export interface BudgetSubsidyMonthT {
  monthKey: string;
  operatingIncome: number;
  expense: number;
  deficit: number;
  subsidyReceived: number;
  gap: number;
}
export interface BudgetSubsidyViewT {
  academicYearId: string;
  asOfMonth: string;
  months: BudgetSubsidyMonthT[];
  ytd: { operatingIncome: number; expense: number; surplusDeficit: number; deficit: number; subsidyReceived: number; gap: number };
  zakatMonths: Array<{ monthKey: string; received: number; passedOn: number; held: number }>;
  zakatYtd: { received: number; passedOn: number; held: number };
}

export const BUDGET_SUBSIDY_VIEW_QUERY = gql<
  { budgetSubsidyView: BudgetSubsidyViewT },
  { academicYearId: string; asOf?: string | null }
>`
  query BudgetSubsidyView($academicYearId: String!, $asOf: String) {
    budgetSubsidyView(academicYearId: $academicYearId, asOf: $asOf) {
      academicYearId
      asOfMonth
      months { monthKey operatingIncome expense deficit subsidyReceived gap }
      ytd { operatingIncome expense surplusDeficit deficit subsidyReceived gap }
      zakatMonths { monthKey received passedOn held }
      zakatYtd { received passedOn held }
    }
  }
`;

// ---------------------------------------------------------------------------
// Fee and deficit projection (Principal only)
// ---------------------------------------------------------------------------

export interface FinanceProjectionMonthT {
  monthKey: string;
  complete: boolean;
  completedAt: string | null;
  canComplete: boolean;
  fees: number;
  feesFromFund: number;
  feesReceived: number;
  otherIncome: number;
  income: number;
  expense: number;
  expenseEntered: number;
  salaryEntered: number;
  deficit: number;
  studentsWithoutPlan: number;
}
export interface FinanceProjectionEstimateLineT {
  head: string;
  amount: number;
  source: "BUDGET" | "PAYROLL" | "AVERAGE";
}
export interface FinanceFeeProjectionT {
  academicYearId: string;
  currentMonth: string;
  basisMonths: string[];
  months: FinanceProjectionMonthT[];
  totals: {
    income: number;
    expense: number;
    deficit: number;
    completeDeficit: number;
    openDeficit: number;
    completeCount: number;
  };
  estimate: { monthKey: string; total: number; lines: FinanceProjectionEstimateLineT[] } | null;
}

export const FINANCE_FEE_PROJECTION_QUERY = gql<
  { financeFeeProjection: FinanceFeeProjectionT | null },
  { academicYearId: string }
>`
  query FinanceFeeProjection($academicYearId: String!) {
    financeFeeProjection(academicYearId: $academicYearId) {
      academicYearId
      currentMonth
      basisMonths
      months {
        monthKey complete completedAt canComplete fees feesFromFund feesReceived otherIncome
        income expense expenseEntered salaryEntered deficit studentsWithoutPlan
      }
      totals { income expense deficit completeDeficit openDeficit completeCount }
      estimate { monthKey total lines { head amount source } }
    }
  }
`;

export const SET_FINANCE_MONTH_COMPLETE = gql<
  { setFinanceMonthComplete: boolean | null },
  { monthKey: string; complete: boolean }
>`
  mutation SetFinanceMonthComplete($monthKey: String!, $complete: Boolean!) {
    setFinanceMonthComplete(monthKey: $monthKey, complete: $complete)
  }
`;

// ---------------------------------------------------------------------------
// FIN-6A — monthly report + year overview + YTD income statement + trends
// ---------------------------------------------------------------------------

export interface FinanceLedgerSnapshotT {
  ledger: string;
  balance: number;
}
export interface FinanceMonthlyReportT {
  month: string;
  feeByHead: FinanceAmountByHeadT[];
  incomeByHead: FinanceAmountByHeadT[];
  expenseByHead: FinanceAmountByHeadT[];
  totalIn: number;
  totalOut: number;
  net: number;
  ledgerSnapshot: FinanceLedgerSnapshotT[];
}

export const FINANCE_MONTHLY_REPORT_QUERY = gql<
  { financeMonthlyReport: FinanceMonthlyReportT },
  { month: string }
>`
  query FinanceMonthlyReport($month: String!) {
    financeMonthlyReport(month: $month) {
      month
      feeByHead { ${AMOUNT_BY_HEAD} }
      incomeByHead { ${AMOUNT_BY_HEAD} }
      expenseByHead { ${AMOUNT_BY_HEAD} }
      totalIn totalOut net
      ledgerSnapshot { ledger balance }
    }
  }
`;

export interface FinanceReconSummaryT {
  date: string;
  bankDiff: number | null;
  eximusDiff: FinanceLedgerVecT | null;
}
export interface FinanceYearOverviewT {
  academicYearId: string;
  cashPosition: number;
  ytdIncome: number;
  ytdExpense: number;
  ytdSurplus: number;
  qardOutstanding: number;
  iouOutstanding: number;
  zakatApplied: number;
  providerReceivableOutstanding: number;
  onlineNotInBank: number;
  feesDueOutstanding: number;
  lastReconciliation: FinanceReconSummaryT | null;
}

export const FINANCE_YEAR_OVERVIEW_QUERY = gql<
  { financeYearOverview: FinanceYearOverviewT },
  { academicYearId: string; asOf?: string | null }
>`
  query FinanceYearOverview($academicYearId: String!, $asOf: String) {
    financeYearOverview(academicYearId: $academicYearId, asOf: $asOf) {
      academicYearId cashPosition ytdIncome ytdExpense ytdSurplus
      qardOutstanding iouOutstanding zakatApplied providerReceivableOutstanding onlineNotInBank feesDueOutstanding
      lastReconciliation { date bankDiff eximusDiff { ${LEDGER_VEC} } }
    }
  }
`;

export interface FinanceYtdIncomeStatementT {
  academicYearId: string;
  incomeLines: FinanceAmountByHeadT[];
  expenseLines: FinanceAmountByHeadT[];
  totalIncome: number;
  totalExpense: number;
  net: number;
}

export const FINANCE_YTD_INCOME_STATEMENT_QUERY = gql<
  { financeYtdIncomeStatement: FinanceYtdIncomeStatementT },
  { academicYearId: string; asOf?: string | null }
>`
  query FinanceYtdIncomeStatement($academicYearId: String!, $asOf: String) {
    financeYtdIncomeStatement(academicYearId: $academicYearId, asOf: $asOf) {
      academicYearId
      incomeLines { ${AMOUNT_BY_HEAD} }
      expenseLines { ${AMOUNT_BY_HEAD} }
      totalIncome totalExpense net
    }
  }
`;

export interface FinanceTrendPointT {
  monthKey: string;
  income: number;
  expense: number;
  net: number;
}

export const FINANCE_TRENDS_QUERY = gql<
  { financeTrends: FinanceTrendPointT[] },
  { academicYearId: string; asOf?: string | null }
>`
  query FinanceTrends($academicYearId: String!, $asOf: String) {
    financeTrends(academicYearId: $academicYearId, asOf: $asOf) { monthKey income expense net }
  }
`;

// --- Eximus parallel check (finance adoption S6) -----------------------------

export interface EximusCheckEximusItemT {
  rowNo: number;
  dateKey: string;
  voucherNo: string;
  particulars: string;
  amount: number;
  head: string | null;
  schoolId: string | null;
}
export interface EximusCheckAppItemT {
  refKind: "POSTING" | "QARD_IOU";
  refId: string;
  dateKey: string;
  amount: number;
  head: string;
  schoolId: string | null;
  label: string;
}
export interface EximusCheckDayT {
  dateKey: string;
  eximusNet: number;
  excludedNet: number;
  otherBranchesNet: number;
  eximusClosing: number;
  knownDifference: number;
  appNet: number;
  appClosing: number;
  netDifference: number;
  closingDifference: number;
  eximusRows: number;
  appRows: number;
  differs: boolean;
}
/** The parsed `resultJson` of the check (server EximusCheckResult). */
export interface EximusCheckResultT {
  ledger: string;
  branch: string;
  fileName: string;
  from: string;
  to: string;
  file: { rows: number; openingDate: string; openingBalance: number; closing: number | null; chainOk: boolean; breakCount: number; branches: string[] };
  openingDifference: number;
  days: EximusCheckDayT[];
  totals: { eximusNet: number; appNet: number; excludedNet: number; otherBranchesNet: number; netDifference: number; daysDiffering: number; activeDays: number };
  counts: { eximusItems: number; matched: number; matchedImported: number; matchedNextDay: number; eximusOnly: number; appOnly: number; ambiguous: number; possibleTypos: number; excludedRows: number; otherBranchRows: number; unmappedHeadRows: number };
  eximusOnly: EximusCheckEximusItemT[];
  appOnly: EximusCheckAppItemT[];
  ambiguous: Array<{ eximus: EximusCheckEximusItemT[]; app: EximusCheckAppItemT[]; moreEximus?: number; moreApp?: number }>;
  possibleTypos: Array<{ eximus: EximusCheckEximusItemT; app: EximusCheckAppItemT }>;
  truncated: boolean;
  canRecord: boolean;
}
export interface EximusCheckPayloadT {
  ledger: string;
  from: string;
  to: string;
  canRecord: boolean;
  resultJson: string;
  recorded: { batchId: string | null; written: number; unchanged: number; replaced: number } | null;
}
export interface EximusCheckVars {
  csv: string;
  fileName: string;
  ledger: string;
  sidecar?: string | null;
  from?: string | null;
  to?: string | null;
}

const EXIMUS_CHECK_FIELDS = `ledger from to canRecord resultJson recorded { batchId written unchanged replaced }`;

export const EXIMUS_CHECK = gql<{ financeEximusCheck: EximusCheckPayloadT }, EximusCheckVars>`
  mutation FinanceEximusCheck($csv: String!, $fileName: String!, $ledger: String!, $sidecar: String, $from: String, $to: String) {
    financeEximusCheck(csv: $csv, fileName: $fileName, ledger: $ledger, sidecar: $sidecar, from: $from, to: $to) {
      ${EXIMUS_CHECK_FIELDS}
    }
  }
`;

export const EXIMUS_RECORD_CLOSINGS = gql<{ financeEximusRecordClosings: EximusCheckPayloadT }, EximusCheckVars>`
  mutation FinanceEximusRecordClosings($csv: String!, $fileName: String!, $ledger: String!, $sidecar: String, $from: String, $to: String) {
    financeEximusRecordClosings(csv: $csv, fileName: $fileName, ledger: $ledger, sidecar: $sidecar, from: $from, to: $to) {
      ${EXIMUS_CHECK_FIELDS}
    }
  }
`;

// Eximus day figures from an uploaded ledger file (S6) — kept apart from the reconciliation history.
export interface EximusDayCheckT {
  id: string;
  dateKey: string;
  ledger: string;
  eximusClosing: number;
  knownDifference: number;
  adjustedClosing: number;
  appClosing: number;
  difference: number;
  fileName: string;
  recordedAt: string;
}
const EXIMUS_DAY_CHECK_FIELDS = "id dateKey ledger eximusClosing knownDifference adjustedClosing appClosing difference fileName recordedAt";

export const EXIMUS_DAY_CHECKS_PAGE_QUERY = gql<
  { financeEximusDayChecksPage: { rows: EximusDayCheckT[]; total: number; page: number; pageSize: number } },
  { from: string; to: string; page: number; pageSize: number }
>`
  query FinanceEximusDayChecksPage($from: String!, $to: String!, $page: Int, $pageSize: Int) {
    financeEximusDayChecksPage(from: $from, to: $to, page: $page, pageSize: $pageSize) {
      rows { ${EXIMUS_DAY_CHECK_FIELDS} }
      total
      page
      pageSize
    }
  }
`;

export const EXIMUS_LATEST_CHECKS_QUERY = gql<{ financeEximusLatestChecks: EximusDayCheckT[] }, Record<string, never>>`
  query FinanceEximusLatestChecks {
    financeEximusLatestChecks { ${EXIMUS_DAY_CHECK_FIELDS} }
  }
`;

// ---------------------------------------------------------------------------
// S5 (D-#1726) — SALARY postings ↔ HR payroll run (net total only; no per-staff amounts)
// ---------------------------------------------------------------------------

export interface SalaryPostingRowT {
  id: string;
  date: string;
  mode: string;
  amount: number;
  note: string | null;
  linkedRunId: string | null;
}
export interface SalaryMonthT {
  monthKey: string;
  run: { id: string; netTotal: number; payslipCount: number } | null;
  postingTotal: number;
  linkedTotal: number;
  difference: number | null;
  linked: SalaryPostingRowT[];
  unlinked: SalaryPostingRowT[];
}
const SALARY_POSTING_FIELDS = `id date mode amount note linkedRunId`;
export const FINANCE_SALARY_YEAR_QUERY = gql<{ financeSalaryYear: SalaryMonthT[] }, { year: number }>`
  query FinanceSalaryYear($year: Int!) {
    financeSalaryYear(year: $year) {
      monthKey
      run { id netTotal payslipCount }
      postingTotal
      linkedTotal
      difference
      linked { ${SALARY_POSTING_FIELDS} }
      unlinked { ${SALARY_POSTING_FIELDS} }
    }
  }
`;
export const LINK_SALARY_POSTINGS = gql<
  { linkSalaryPostings: number },
  { runId: string; postingIds: string[]; note?: string | null }
>`
  mutation LinkSalaryPostings($runId: String!, $postingIds: [String!]!, $note: String) {
    linkSalaryPostings(runId: $runId, postingIds: $postingIds, note: $note)
  }
`;
export const UNLINK_SALARY_POSTING = gql<{ unlinkSalaryPosting: boolean }, { postingId: string }>`
  mutation UnlinkSalaryPosting($postingId: String!) {
    unlinkSalaryPosting(postingId: $postingId)
  }
`;
export const POST_SALARY_FROM_RUN = gql<
  { postSalaryFromRun: string },
  { runId: string; mode: string; date: string; amount?: number | null; note?: string | null; clientKey?: string | null }
>`
  mutation PostSalaryFromRun($runId: String!, $mode: String!, $date: String!, $amount: Float, $note: String, $clientKey: String) {
    postSalaryFromRun(runId: $runId, mode: $mode, date: $date, amount: $amount, note: $note, clientKey: $clientKey)
  }
`;

// ---------------------------------------------------------------------------
// The student picker, one day's entries + undo, the guardian-reminder switch
// ---------------------------------------------------------------------------

export interface FinanceStudentT {
  id: string;
  schoolId: string;
  name: string;
  nameBn: string | null;
  classNameBn: string | null;
  active: boolean;
}

export const FINANCE_STUDENTS_QUERY = gql<{ financeStudents: FinanceStudentT[] }, { includeFeesNotStarted?: boolean }>`
  query FinanceStudents($includeFeesNotStarted: Boolean) {
    financeStudents(includeFeesNotStarted: $includeFeesNotStarted) { id schoolId name nameBn classNameBn active }
  }
`;

// Student fee plan (owner 27 Dec 2026): the heads and amounts set for one student, by effective date.
export interface FeePlanHeadT {
  head: string;
  active: boolean;
  amount: number;
}
export interface StudentFeePlanT {
  id: string;
  studentId: string;
  heads: FeePlanHeadT[];
  /** YYYY-MM-DD */
  effectiveDate: string;
  approvedAt: string;
}
export interface StudentFeeHeadT {
  head: string;
  amount: number;
  fundPart: number;
  guardianPart: number;
}
export interface StudentFeeHeadsT {
  planSet: boolean;
  /** The fund that supports the student on that date; null = no support. */
  fundName: string | null;
  heads: StudentFeeHeadT[];
  coverage: { head: string; type: string; amount: number | null }[];
  offHeads: string[];
  planStartsOn: string | null;
}

export const STUDENT_FEE_HEADS_QUERY = gql<{ studentFeeHeads: StudentFeeHeadsT }, { studentId: string; date?: string | null }>`
  query StudentFeeHeads($studentId: String!, $date: String) {
    studentFeeHeads(studentId: $studentId, date: $date) {
      planSet fundName
      heads { head amount fundPart guardianPart }
      coverage { head type amount }
      offHeads planStartsOn
    }
  }
`;

export const STUDENT_FEE_PAID_QUERY = gql<
  { studentFeePaidInMonth: { head: string; amount: number; date: string; payer: string | null }[] },
  { studentId: string; date: string }
>`
  query StudentFeePaidInMonth($studentId: String!, $date: String) {
    studentFeePaidInMonth(studentId: $studentId, date: $date) { head amount date payer }
  }
`;

export const STUDENT_FEE_PLAN_PENDING_QUERY = gql<{ studentFeePlanPending: boolean }, { studentId: string }>`
  query StudentFeePlanPending($studentId: String!) {
    studentFeePlanPending(studentId: $studentId)
  }
`;

// "Fees not started" (owner 29 Dec 2026).
export interface FeesNotStartedStudentT {
  id: string;
  schoolId: string;
  name: string;
  classNameBn: string | null;
  active: boolean;
  since: string | null;
  pending: "ON" | "OFF" | null;
}

export const FEES_NOT_STARTED_PAGE_QUERY = gql<
  { financeFeesNotStartedPage: { total: number; rows: FeesNotStartedStudentT[] } },
  { page?: number | null; pageSize?: number | null }
>`
  query FinanceFeesNotStartedPage($page: Int, $pageSize: Int) {
    financeFeesNotStartedPage(page: $page, pageSize: $pageSize) { total rows { id schoolId name classNameBn active since pending } }
  }
`;

export const FEES_NOT_STARTED_PENDING_QUERY = gql<{ studentFeesNotStartedPending: "ON" | "OFF" | null }, { studentId: string }>`
  query StudentFeesNotStartedPending($studentId: String!) {
    studentFeesNotStartedPending(studentId: $studentId)
  }
`;

export const SET_FEES_NOT_STARTED = gql<{ setStudentFeesNotStarted: boolean }, { studentId: string; on: boolean }>`
  mutation SetStudentFeesNotStarted($studentId: String!, $on: Boolean!) {
    setStudentFeesNotStarted(studentId: $studentId, on: $on)
  }
`;

const FEE_PLAN_FIELDS = `id studentId heads { head active amount } effectiveDate approvedAt`;

export const STUDENT_FEE_PLAN_PAGE_QUERY = gql<
  { studentFeePlanPage: { total: number; rows: StudentFeePlanT[] } },
  { studentId: string; page?: number | null; pageSize?: number | null }
>`
  query StudentFeePlanPage($studentId: String!, $page: Int, $pageSize: Int) {
    studentFeePlanPage(studentId: $studentId, page: $page, pageSize: $pageSize) { total rows { ${FEE_PLAN_FIELDS} } }
  }
`;

export const SET_STUDENT_FEE_PLAN = gql<
  { setStudentFeePlan: StudentFeePlanT },
  { studentId: string; heads: FeePlanHeadT[]; effectiveDate?: string | null }
>`
  mutation SetStudentFeePlan($studentId: String!, $heads: [FinanceFeePlanHeadInput!]!, $effectiveDate: String) {
    setStudentFeePlan(studentId: $studentId, heads: $heads, effectiveDate: $effectiveDate) { ${FEE_PLAN_FIELDS} }
  }
`;

export interface FinanceDayPostingT {
  posting: FinancePostingT;
  studentName: string | null;
  studentSchoolId: string | null;
  providerName: string | null;
  enteredByName: string | null;
  reversed: boolean;
  imported: boolean;
  salaryLinked: boolean;
  undoRequestId: string | null;
  undoRequestMine: boolean;
}

export const FINANCE_DAY_POSTINGS_QUERY = gql<
  { financeDayPostingsPage: { rows: FinanceDayPostingT[]; total: number; page: number; pageSize: number } },
  { date: string; page: number; pageSize: number }
>`
  query FinanceDayPostings($date: String!, $page: Int, $pageSize: Int) {
    financeDayPostingsPage(date: $date, page: $page, pageSize: $pageSize) {
      total page pageSize
      rows {
        posting { ${POSTING_FIELDS} }
        studentName studentSchoolId providerName enteredByName reversed imported salaryLinked undoRequestId undoRequestMine
      }
    }
  }
`;

export const FINANCE_FEE_REMINDER_ON_QUERY = gql<{ financeFeeReminderOn: boolean }, NoVars>`
  query FinanceFeeReminderOn {
    financeFeeReminderOn
  }
`;

export interface QardIouDayEntryT {
  entry: QardIouEntryT;
  partyName: string | null;
  enteredByName: string | null;
  reversed: boolean;
  imported: boolean;
  undoRequestId: string | null;
  undoRequestMine: boolean;
}

export const QARD_IOU_DAY_ENTRIES_QUERY = gql<
  { qardIouDayEntriesPage: { rows: QardIouDayEntryT[]; total: number; page: number; pageSize: number } },
  { date: string; page: number; pageSize: number }
>`
  query QardIouDayEntries($date: String!, $page: Int, $pageSize: Int) {
    qardIouDayEntriesPage(date: $date, page: $page, pageSize: $pageSize) {
      total page pageSize
      rows {
        entry { ${QARD_IOU_ENTRY_FIELDS} }
        partyName enteredByName reversed imported undoRequestId undoRequestMine
      }
    }
  }
`;

export const REVERSE_QARD_IOU_ENTRY = gql<{ reverseQardIouEntry: QardIouEntryT }, { entryId: string }>`
  mutation ReverseQardIouEntry($entryId: String!) {
    reverseQardIouEntry(entryId: $entryId) { ${QARD_IOU_ENTRY_FIELDS} }
  }
`;

// --- Undo requests (owner 27 Dec 2026): only the Principal reverses; others ask. -------------

export const REQUEST_FINANCE_UNDO = gql<{ requestFinanceUndo: { id: string } }, { postingId: string; reason: string }>`
  mutation RequestFinanceChange($postingId: String!, $reason: String!) {
    requestFinanceUndo(postingId: $postingId, reason: $reason) { id }
  }
`;

export const REQUEST_QARD_IOU_UNDO = gql<{ requestQardIouUndo: { id: string } }, { entryId: string; reason: string }>`
  mutation RequestQardIouUndo($entryId: String!, $reason: String!) {
    requestQardIouUndo(entryId: $entryId, reason: $reason) { id }
  }
`;

export const WITHDRAW_FINANCE_CHANGE = gql<{ withdrawFinanceChangeRequest: { id: string } }, { requestId: string }>`
  mutation WithdrawFinanceChange($requestId: String!) {
    withdrawFinanceChangeRequest(requestId: $requestId) { id }
  }
`;

export const APPROVE_FINANCE_CHANGE = gql<
  { approveFinanceChangeRequest: { id: string } },
  { requestId: string; note?: string | null; shownWarnings?: string[] | null }
>`
  mutation ApproveFinanceChange($requestId: String!, $note: String, $shownWarnings: [String!]) {
    approveFinanceChangeRequest(requestId: $requestId, note: $note, shownWarnings: $shownWarnings) { id }
  }
`;

export const REFUSE_FINANCE_CHANGE = gql<{ refuseFinanceChangeRequest: { id: string } }, { requestId: string; note?: string | null }>`
  mutation RefuseFinanceChange($requestId: String!, $note: String) {
    refuseFinanceChangeRequest(requestId: $requestId, note: $note) { id }
  }
`;

export interface FinanceChangeRowT {
  request: { id: string; targetKind: FinanceChangeKind; status: string; summary: string; details: string[]; decisionNote: string | null; unfinished: boolean; stillApplying: boolean; reason: string; createdAt: string };
  requestedByName: string | null;
  enteredByName: string | null;
  date: string | null;
  amount: number | null;
  rowKind: string | null;
  mode: string | null;
  toLedger: string | null;
  head: string | null;
  personName: string | null;
  note: string | null;
  payer: string | null;
  providerName: string | null;
  feeLines: FinanceFeeLineT[];
  reversed: boolean;
}

export const FINANCE_CHANGE_REQUESTS_QUERY = gql<
  { financeChangeRequestsPage: { rows: FinanceChangeRowT[]; total: number; page: number; pageSize: number } },
  { page: number; pageSize: number }
>`
  query FinanceChangeRequests($page: Int, $pageSize: Int) {
    financeChangeRequestsPage(page: $page, pageSize: $pageSize) {
      total page pageSize
      rows {
        request { id targetKind status unfinished stillApplying summary details decisionNote reason createdAt }
        requestedByName enteredByName date amount rowKind mode toLedger head personName note reversed payer providerName feeLines { head amount setAmount }
      }
    }
  }
`;

export const MY_FINANCE_CHANGE_REQUESTS_QUERY = gql<
  { financeMyChangeRequestsPage: { rows: FinanceChangeRowT[]; total: number; page: number; pageSize: number } },
  { page: number; pageSize: number }
>`
  query MyFinanceChangeRequests($page: Int, $pageSize: Int) {
    financeMyChangeRequestsPage(page: $page, pageSize: $pageSize) {
      total page pageSize
      rows {
        request { id targetKind status unfinished stillApplying summary details decisionNote reason createdAt }
        requestedByName enteredByName date amount rowKind mode toLedger head personName note reversed payer providerName feeLines { head amount setAmount }
      }
    }
  }
`;

export const ASK_FINANCE_CHANGE = gql<{ requestFinanceChange: { id: string } }, { kind: string; payload: string; reason: string }>`
  mutation AskFinanceChange($kind: String!, $payload: String!, $reason: String!) {
    requestFinanceChange(kind: $kind, payload: $payload, reason: $reason) { id }
  }
`;

export interface FinancePastDatedRowT {
  id: string;
  table: "POSTING" | "QARD";
  rowKind: string;
  date: string;
  amount: number;
  enteredByName: string | null;
  typedAt: string;
  daysLate: number;
}

export const FINANCE_PAST_DATED_QUERY = gql<
  { financePastDatedPage: { rows: FinancePastDatedRowT[]; total: number; page: number; pageSize: number } },
  { month?: string | null; page: number; pageSize: number }
>`
  query FinancePastDated($month: String, $page: Int, $pageSize: Int) {
    financePastDatedPage(month: $month, page: $page, pageSize: $pageSize) {
      total page pageSize
      rows { id table rowKind date amount enteredByName typedAt daysLate }
    }
  }
`;
