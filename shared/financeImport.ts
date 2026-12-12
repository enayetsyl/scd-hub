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
  /** SKIP = recognised but deliberately not imported from THIS ledger (see `reason`).
   *  EXCLUDE = owner ruling: never tracked in the app; reported with its net, never posted. */
  kind: FinancePostingKind | "SKIP" | "EXCLUDE";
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

const QARD_IOU_ONCE = "Qard/IOU register movement — imported ONCE as a QardIouEntry from the Qard/IOU ledger export (it carries both sides, D-#233)";
/** Why rows to/from the "Guardian Quran Study" ledger are never posted (owner ruling, 11 Dec 2026). */
export const EXCLUDED_LEDGER_REASON = "owner ruling: not tracked in the app";
const PAIRED = "mirror of a Cash-side transfer — imported once from the Cash export";

/**
 * THE HEAD MAP — built from the real Eximus head list (S0 data map, 2026-12-11; head TEXT only,
 * no names/amounts). Longest prefix wins within a direction. Anything not matched is UNMAPPED in
 * the dry run and is not posted. Owner rulings (11 Dec 2026): Zakat in/out = PASS-THROUGH heads
 * (own section, never income/expense); transfers to/from the "Guardian Quran Study" ledger are
 * EXCLUDED (reported with their net, never posted).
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
  { prefix: "zakat", direction: "IN", kind: "OTHER_INCOME", incomeHead: "ZAKAT_RECEIVED" },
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
  { prefix: "zakat", direction: "OUT", kind: "EXPENSE", expenseHead: "ZAKAT_PASSED_ON" },
  // --- Cash <-> Bank: one TRANSFER posting, from the Cash export; the Bank export's mirror rows are skipped
  { prefix: "transfer out to bank", direction: "OUT", kind: "TRANSFER", fromLedger: "CASH", toLedger: "BANK", movementHead: "BANK_DEPOSIT" },
  { prefix: "transfer in from bank", direction: "IN", kind: "TRANSFER", fromLedger: "BANK", toLedger: "CASH", movementHead: "BANK_WITHDRAWAL" },
  { prefix: "transfer in from cash", direction: "IN", kind: "SKIP", reason: PAIRED },
  { prefix: "transfer out to cash", direction: "OUT", kind: "SKIP", reason: PAIRED },
  // --- the "Guardian Quran Study" ledger is not tracked in the app (owner ruling)
  { prefix: "transfer in from guardian quran study", direction: "IN", kind: "EXCLUDE", reason: EXCLUDED_LEDGER_REASON },
  { prefix: "transfer out to guardian quran study", direction: "OUT", kind: "EXCLUDE", reason: EXCLUDED_LEDGER_REASON },
  // --- Qard / IOU movements (the cash side is imported with the Qard/IOU ledger export, step S4)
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

// ---------------------------------------------------------------------------
// Qard / IOU ledger exports (step S4)
// ---------------------------------------------------------------------------

/** A Qard/IOU ledger row is "Transfer In from <Cash|Bank|Online Payment> (Syl)<free text>" (money
 *  lent out: deposit into the control ledger) or "Transfer Out to <…>" (money repaid: withdrawal). */
export interface QardIouHead {
  /** "IN" = the head says "Transfer In from …" (deposit); "OUT" = "Transfer Out to …". */
  direction: EximusDirection;
  /** The cash-side ledger the money moved through. */
  mode: "CASH" | "BANK" | "ONLINE";
  /** The text after the head: the party, voucher notes, … (original case). */
  freeText: string;
}

const COUNTERPART_MODE: Record<string, "CASH" | "BANK" | "ONLINE"> = {
  cash: "CASH",
  bank: "BANK",
  "online payment": "ONLINE",
  online: "ONLINE",
};

/** Parse a Qard/IOU-ledger head; null when it is not a Cash/Bank/Online transfer. */
export function parseQardIouHead(particulars: string): QardIouHead | null {
  const text = String(particulars ?? "").replace(/\s+/g, " ").trim();
  const m = /^transfer (in from|out to) (cash|bank|online payment|online)\b\s*(?:\([^)]*\))?\s*/i.exec(text);
  if (!m) return null;
  return {
    direction: m[1].toLowerCase() === "in from" ? "IN" : "OUT",
    mode: COUNTERPART_MODE[m[2].toLowerCase()],
    freeText: text.slice(m[0].length).trim(),
  };
}

/** Honorific / kinship words dropped when matching a party (generic; no names). */
export const PARTY_HONORIFICS: readonly string[] = [
  "bhai", "bhaiya", "bhaia", "apa", "ustaz", "ustad", "ustaza", "ustadh", "ustadha", "khala", "khalu", "mama", "mami", "chacha", "chachi",
  "sir", "madam", "mr", "mrs", "ms", "dr", "janab", "hafez", "hafiz", "alhaj", "haji",
];
/** Leading words that say what the money was, not who it was with ("Returned from X", "To X"). */
const PARTY_NOISE_PREFIXES: readonly string[] = [
  "returned from", "return from", "refunded from", "refund from", "refunded to", "refund to", "received from", "paid to", "paid back by",
  "bill returned by", "bill returned", "from", "to", "by", "on", "for",
];

/**
 * CODE-CONTROLLED alias table for Qard/IOU parties: normalised spelling → the name to file it under.
 * Kept GENERIC in the repo (no real names). The real list is loaded at import time from a CSV
 * (`alias,canonical` per line) like the student sidecar — see `parseAliasCsv` in the server.
 */
export const EXIMUS_PARTY_ALIASES: Readonly<Record<string, string>> = {};

const lettersOnly = (t: string): string =>
  t.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim();

/** The text of a free-text field with its leading "from/to/returned from…" words removed. */
export function stripPartyNoise(text: string): string {
  // Parenthesised text is KEPT: "X (Dhaka)" and "X (Sylhet)" are different people.
  let t = String(text ?? "").replace(/\s+/g, " ").trim();
  for (let guard = 0; guard < 4; guard++) {
    const low = t.toLowerCase();
    const hit = PARTY_NOISE_PREFIXES.find((p) => low === p || low.startsWith(p + " "));
    if (!hit) break;
    t = t.slice(hit.length).trim();
  }
  return t;
}

export interface PartyKeyInfo {
  /** Matching key; "" = no party text at all. */
  key: string;
  /** The text was only honorific words ("Apu", "Hafez Mama"): the full text is the key, never "". */
  honorificOnly: boolean;
}

/**
 * The matching key of a party text: case, spaces and punctuation ignored; an honorific is stripped only as a
 * leading/trailing title and only when a name remains. Honorific-only text keeps its full text as the key.
 * Parenthesised words stay part of the key.
 */
export function partyKeyInfo(text: string): PartyKeyInfo {
  const tokens = lettersOnly(stripPartyNoise(text)).split(" ").filter(Boolean);
  const full = tokens.join(" ");
  // A bare voucher/reference ("V-1234") or digits only is not a person.
  if (!full || /^(v|vch|voucher)?\s*\d+$/.test(full)) return { key: "", honorificOnly: false };
  let l = 0;
  let r = tokens.length;
  while (l < r && PARTY_HONORIFICS.includes(tokens[l])) l++;
  while (r > l && PARTY_HONORIFICS.includes(tokens[r - 1])) r--;
  if (l === r) return { key: full, honorificOnly: true };
  return { key: tokens.slice(l, r).join(" "), honorificOnly: false };
}

export function normalisePartyKey(text: string): string {
  return partyKeyInfo(text).key;
}

/** Key → the alias target's key (the alias table is normalised the same way; chains of one hop). */
export function resolvePartyKey(text: string, aliases: ReadonlyMap<string, string>): string {
  const key = normalisePartyKey(text);
  return key && aliases.has(key) ? (aliases.get(key) as string) : key;
}

/** Build the alias lookup from `alias → canonical` pairs (both sides normalised; the canonical text is kept for display). */
export function buildAliasMap(
  pairs: ReadonlyArray<readonly [string, string]>,
): { keys: Map<string, string>; display: Map<string, string> } {
  const keys = new Map<string, string>();
  const display = new Map<string, string>();
  for (const [alias, canonical] of pairs) {
    const a = normalisePartyKey(alias);
    const c = normalisePartyKey(canonical);
    if (!a || !c || a === c) continue;
    keys.set(a, c);
    if (!display.has(c)) display.set(c, String(canonical).trim());
  }
  return { keys, display };
}
