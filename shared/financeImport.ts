/**
 * Finance import vocabulary (finance adoption S1). App-native, NO wire/envelope twin —
 * the Eximus export is an operational feed into the finance module, not curriculum content.
 *
 * Holds (1) the `source.system` enum stamped on every imported/entered money row and
 * (2) the CODE-CONTROLLED head map: Eximus "particulars" head text → posting kind + app head.
 * An Eximus head that is not in the table is NEVER silently dropped — the dry-run report
 * lists it as `unmapped` and the apply skips it until the lead adds a row here.
 */
import type {
  FinanceExpenseHead,
  FinanceIncomeHead,
  FinanceStudentFeeHead,
  FinancePostingKind,
  FinanceLedgerMovementHead,
} from "./vocab";

/** Where a money row came from. APP = typed in the app (default); EXIMUS = imported from an
 *  Eximus export; BANK = created from a bank statement line (S2). */
export const FINANCE_SOURCE_SYSTEMS = ["EXIMUS", "APP", "BANK"] as const;
export type FinanceSourceSystem = (typeof FINANCE_SOURCE_SYSTEMS)[number];

/** Default Eximus branch the app imports (owner decision 2: Sylhet only). */
export const EXIMUS_DEFAULT_BRANCH = "Sylhet Branch";

/** The ledgers an Eximus CSV can be exported from. */
export const EXIMUS_LEDGERS = ["CASH", "BANK", "ONLINE", "QARD_CONTROL", "IOU_CONTROL"] as const;

export type EximusDirection = "IN" | "OUT";

export interface EximusHeadRule {
  /** Lower-case text the Eximus particulars must START with (after trim + space-collapse).
   *  Eximus glues the free text straight after the head ("SadakaSadaqah from …"). */
  prefix: string;
  /** Which column the money is in: IN = deposit, OUT = withdrawal. */
  direction: EximusDirection;
  /** SKIP = recognised but deliberately not imported in this step (see `reason`). */
  kind: FinancePostingKind | "SKIP";
  feeHead?: FinanceStudentFeeHead;
  incomeHead?: FinanceIncomeHead;
  expenseHead?: FinanceExpenseHead;
  /** TRANSFER only: money leaves `fromLedger` and lands in `toLedger` (import ONCE, from the
   *  Cash-side row; the Bank-side mirror is a SKIP). */
  fromLedger?: "CASH" | "BANK" | "ONLINE";
  toLedger?: "CASH" | "BANK" | "ONLINE";
  movementHead?: FinanceLedgerMovementHead;
  reason?: string;
}

const QARD_IOU_ONCE = "Qard/IOU register movement — imported ONCE as a QardIouEntry in step S4 (it carries both sides, D-#233)";
const PAIRED = "mirror of a Cash-side transfer — imported once from the Cash export";

/**
 * THE HEAD MAP — built from the real Eximus head list (S0 data map, 2026-12-11; head TEXT only,
 * no names/amounts). Longest prefix wins within a direction. Anything not matched is UNMAPPED in
 * the dry run and is not posted. Deliberately left unmapped until the owner decides:
 *   • Zakat received / paid out;  • transfers to/from the "Guardian Quran Study" ledger.
 */
export const EXIMUS_HEAD_RULES: readonly EximusHeadRule[] = [
  // --- money IN: student fees (FEE_COLLECTION; linked to a student through the id sidecar)
  { prefix: "admission fee", direction: "IN", kind: "FEE_COLLECTION", feeHead: "ADMISSION" },
  { prefix: "session fee", direction: "IN", kind: "FEE_COLLECTION", feeHead: "SESSION" },
  { prefix: "tuition fee", direction: "IN", kind: "FEE_COLLECTION", feeHead: "TUITION" },
  { prefix: "transport fee", direction: "IN", kind: "FEE_COLLECTION", feeHead: "TRANSPORT" },
  { prefix: "revision fee", direction: "IN", kind: "FEE_COLLECTION", feeHead: "REVISION" },
  { prefix: "books & stationery (fees)", direction: "IN", kind: "FEE_COLLECTION", feeHead: "BOOKS_STATIONERIES" },
  { prefix: "books", direction: "IN", kind: "FEE_COLLECTION", feeHead: "BOOKS_STATIONERIES" },
  { prefix: "application form & prospectus", direction: "IN", kind: "FEE_COLLECTION", feeHead: "APPLICATION_FORM_PROSPECTUS" },
  { prefix: "others fee", direction: "IN", kind: "FEE_COLLECTION", feeHead: "OTHER" },
  // --- money IN: other income (a longer "books & stationeries" beats the fee "books")
  { prefix: "books & stationeries", direction: "IN", kind: "OTHER_INCOME", incomeHead: "BOOKS_STATIONERIES" },
  { prefix: "sadaka", direction: "IN", kind: "OTHER_INCOME", incomeHead: "SADAKA" },
  { prefix: "subsidy", direction: "IN", kind: "OTHER_INCOME", incomeHead: "SUBSIDY" },
  { prefix: "exam fee", direction: "IN", kind: "OTHER_INCOME", incomeHead: "EXAM_FEE" },
  { prefix: "syllabus fee", direction: "IN", kind: "OTHER_INCOME", incomeHead: "EXAM_FEE" },
  { prefix: "education board reg", direction: "IN", kind: "OTHER_INCOME", incomeHead: "EXAM_FEE" },
  { prefix: "id card fee", direction: "IN", kind: "OTHER_INCOME", incomeHead: "ID_CARD_FEE" },
  { prefix: "others", direction: "IN", kind: "OTHER_INCOME", incomeHead: "OTHER" },
  // --- money OUT: expenses
  { prefix: "salary", direction: "OUT", kind: "EXPENSE", expenseHead: "SALARY" },
  { prefix: "rent", direction: "OUT", kind: "EXPENSE", expenseHead: "RENT" },
  { prefix: "house rent", direction: "OUT", kind: "EXPENSE", expenseHead: "RENT" },
  { prefix: "utilities", direction: "OUT", kind: "EXPENSE", expenseHead: "UTILITIES" },
  { prefix: "gas bill", direction: "OUT", kind: "EXPENSE", expenseHead: "GAS_BILL" },
  { prefix: "mobile bills", direction: "OUT", kind: "EXPENSE", expenseHead: "MOBILE_BILLS" },
  { prefix: "repairing & maintenance", direction: "OUT", kind: "EXPENSE", expenseHead: "REPAIRING_MAINTENANCE" },
  { prefix: "transport", direction: "OUT", kind: "EXPENSE", expenseHead: "TRANSPORT" },
  { prefix: "conveyance", direction: "OUT", kind: "EXPENSE", expenseHead: "CONVEYANCE" },
  { prefix: "class material", direction: "OUT", kind: "EXPENSE", expenseHead: "CLASS_MATERIAL" },
  { prefix: "office stationary", direction: "OUT", kind: "EXPENSE", expenseHead: "OFFICE_STATIONARY" },
  { prefix: "student stationary", direction: "OUT", kind: "EXPENSE", expenseHead: "STUDENT_STATIONARY" },
  { prefix: "kitchen materials", direction: "OUT", kind: "EXPENSE", expenseHead: "KITCHEN_MATERIALS" },
  { prefix: "cleaning", direction: "OUT", kind: "EXPENSE", expenseHead: "CLEANING" },
  { prefix: "breakfast", direction: "OUT", kind: "EXPENSE", expenseHead: "BREAKFAST" },
  { prefix: "lunch", direction: "OUT", kind: "EXPENSE", expenseHead: "LUNCH" },
  { prefix: "afternoon meal", direction: "OUT", kind: "EXPENSE", expenseHead: "AFTERNOON_MEAL" },
  { prefix: "food reward", direction: "OUT", kind: "EXPENSE", expenseHead: "FOOD_REWARD" },
  { prefix: "halaqa", direction: "OUT", kind: "EXPENSE", expenseHead: "HALAQA" },
  { prefix: "picnic", direction: "OUT", kind: "EXPENSE", expenseHead: "PICNIC" },
  { prefix: "community", direction: "OUT", kind: "EXPENSE", expenseHead: "COMMUNITY" },
  { prefix: "training", direction: "OUT", kind: "EXPENSE", expenseHead: "TRAINING" },
  { prefix: "assets", direction: "OUT", kind: "EXPENSE", expenseHead: "ASSETS" },
  { prefix: "electric equipment", direction: "OUT", kind: "EXPENSE", expenseHead: "ELECTRIC_EQUIPMENT" },
  { prefix: "others", direction: "OUT", kind: "EXPENSE", expenseHead: "OTHER" },
  // --- Cash <-> Bank: one TRANSFER posting, from the Cash export; the Bank export's mirror rows are skipped
  { prefix: "transfer out to bank", direction: "OUT", kind: "TRANSFER", fromLedger: "CASH", toLedger: "BANK", movementHead: "BANK_DEPOSIT" },
  { prefix: "transfer in from bank", direction: "IN", kind: "TRANSFER", fromLedger: "BANK", toLedger: "CASH", movementHead: "BANK_WITHDRAWAL" },
  { prefix: "transfer in from cash", direction: "IN", kind: "SKIP", reason: PAIRED },
  { prefix: "transfer out to cash", direction: "OUT", kind: "SKIP", reason: PAIRED },
  // --- Qard / IOU movements (step S4)
  { prefix: "transfer out to qard", direction: "OUT", kind: "SKIP", reason: QARD_IOU_ONCE },
  { prefix: "transfer in from qard", direction: "IN", kind: "SKIP", reason: QARD_IOU_ONCE },
  { prefix: "transfer out to iou", direction: "OUT", kind: "SKIP", reason: QARD_IOU_ONCE },
  { prefix: "transfer in from iou", direction: "IN", kind: "SKIP", reason: QARD_IOU_ONCE },
];

/** Normalise Eximus particulars for matching: trim, collapse spaces, lower-case. */
export function normaliseParticulars(text: string): string {
  return String(text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** The rule for a particulars text + money direction (longest matching prefix wins), or null. */
export function mapEximusHead(
  particulars: string,
  direction: EximusDirection,
  rules: readonly EximusHeadRule[] = EXIMUS_HEAD_RULES,
): EximusHeadRule | null {
  const text = normaliseParticulars(particulars);
  let best: EximusHeadRule | null = null;
  for (const r of rules) {
    if (r.direction !== direction) continue;
    if (!text.startsWith(r.prefix)) continue;
    if (best === null || r.prefix.length > best.prefix.length) best = r;
  }
  return best;
}
