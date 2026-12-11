/**
 * qardIouImportPlan — PURE planner for an Eximus Qard / IOU ledger export (finance adoption S4).
 * Every real row is "Transfer In from <Cash|Bank|Online Payment> (Syl)<free text>" (deposit = the school
 * lent money out → NEW_DISBURSEMENT) or "Transfer Out to <…>" (withdrawal = money came back →
 * REPAYMENT_RECEIVED). ONE QardIouEntry carries both sides (D-#233), so the cash side of the movement is
 * written exactly once, here — the matching rows in the Cash/Bank/Online exports are SKIPPED there.
 * Rows to/from the "Guardian Quran Study" ledger are EXCLUDED (owner ruling). Party = the free text,
 * normalised (case, spaces, punctuation, honorifics) + the alias table. No DB, no clock.
 */
import {
  mapEximusHead,
  parseQardIouHead,
  normalisePartyKey,
  stripPartyNoise,
  type EximusHeadRule,
} from "@scd/shared";
import type { ParsedEximus, EximusRow } from "./eximusParser";
import { headOf, sourceKey, type PlanItem } from "./eximusImportPlan";

export const UNASSIGNED_PARTY_KEY = "(unassigned)";
export const OPENING_PARTY_NAME = "(opening — not split by person)";

export function unassignedPartyName(ledger: string): string {
  return ledger === "IOU_CONTROL" ? "(unassigned — IOU)" : "(unassigned — Qard)";
}

export interface PlannedQardEntry {
  date: Date;
  type: "QARD_E_HASANA" | "IOU";
  direction: "NEW_DISBURSEMENT" | "REPAYMENT_RECEIVED";
  mode: "CASH" | "BANK" | "ONLINE";
  amount: number;
  note: string;
  /** The party matching key ("" never reaches here: unassigned rows use UNASSIGNED_PARTY_KEY). */
  partyKey: string;
  /** How the party should be named if it has to be created. */
  partyName: string;
}

export interface QardPlanItem extends PlanItem {
  entry?: PlannedQardEntry;
}

export interface QardPlanInput {
  parsed: ParsedEximus;
  ledger: "QARD_CONTROL" | "IOU_CONTROL";
  existingKeys: ReadonlySet<string>;
  /** normalised alias key → normalised canonical key. */
  aliasKeys: ReadonlyMap<string, string>;
  /** canonical key → display name from the alias CSV. */
  aliasDisplay: ReadonlyMap<string, string>;
  rules?: readonly EximusHeadRule[];
}

export function qardTypeFor(ledger: string): "QARD_E_HASANA" | "IOU" {
  return ledger === "IOU_CONTROL" ? "IOU" : "QARD_E_HASANA";
}

/** Party key + display name from a row's free text (alias applied). */
export function partyOfFreeText(
  freeText: string,
  ledger: string,
  aliasKeys: ReadonlyMap<string, string>,
  aliasDisplay: ReadonlyMap<string, string>,
): { key: string; name: string } {
  const raw = normalisePartyKey(freeText);
  if (!raw) return { key: UNASSIGNED_PARTY_KEY, name: unassignedPartyName(ledger) };
  const key = aliasKeys.get(raw) ?? raw;
  const name = aliasDisplay.get(key) ?? stripPartyNoise(freeText).replace(/\s+/g, " ").trim();
  return { key, name: name.slice(0, 80) };
}

export function planQardIouImport(input: QardPlanInput): QardPlanItem[] {
  const { parsed, ledger, existingKeys, aliasKeys, aliasDisplay, rules } = input;
  const items: QardPlanItem[] = [];
  const bad = (row: EximusRow, action: QardPlanItem["action"], reason: string) => items.push({ row, action, reason });

  for (const row of parsed.selected) {
    if (row.deposit < 0 || row.withdrawal < 0) { bad(row, "INVALID", "negative deposit/withdrawal amount"); continue; }
    if (row.deposit > 0 && row.withdrawal > 0) { bad(row, "INVALID", "both deposit and withdrawal are filled"); continue; }
    if (row.deposit === 0 && row.withdrawal === 0) { bad(row, "SKIPPED", "zero amount"); continue; }
    if (!row.voucherNo) { bad(row, "INVALID", "no voucher number (cannot be de-duplicated)"); continue; }
    const direction = row.deposit > 0 ? "IN" : "OUT";
    const amount = direction === "IN" ? row.deposit : row.withdrawal;

    const rule = mapEximusHead(row.particulars, direction, rules);
    if (rule?.kind === "EXCLUDE") { bad(row, "EXCLUDED", rule.reason ?? "excluded"); continue; }

    const head = parseQardIouHead(row.particulars);
    if (!head) {
      bad(row, "UNMAPPED", `not a Cash/Bank/Online transfer head for ${direction}: "${headOf(row.particulars)}"`);
      continue;
    }
    if (head.direction !== direction) {
      bad(row, "INVALID", `head says "Transfer ${head.direction === "IN" ? "In from" : "Out to"}" but the money is in the ${direction === "IN" ? "deposit" : "withdrawal"} column`);
      continue;
    }
    if (existingKeys.has(sourceKey(row.branch, row.dateKey, row.voucherNo, row.lineNo))) {
      items.push({ row, action: "DUPLICATE" });
      continue;
    }
    const party = partyOfFreeText(head.freeText, ledger, aliasKeys, aliasDisplay);
    items.push({
      row,
      action: "NEW",
      entry: {
        date: row.date,
        type: qardTypeFor(ledger),
        direction: direction === "IN" ? "NEW_DISBURSEMENT" : "REPAYMENT_RECEIVED",
        mode: head.mode,
        amount,
        note: row.particulars,
        partyKey: party.key,
        partyName: party.name,
      },
    });
  }
  return items;
}
