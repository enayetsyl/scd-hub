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
  partyKeyInfo,
  stripPartyNoise,
  type EximusHeadRule,
} from "@scd/shared";
import type { ParsedEximus, EximusRow } from "./eximusParser";
import { headOf, sourceKey, type PlanItem } from "./eximusImportPlan";

export const UNASSIGNED_PARTY_KEY = "(unassigned)";
/** One opening pseudo-party PER LEDGER, so the Qard and IOU openings never share a party. */
export function openingPartyName(ledger: string): string {
  return ledger === "IOU_CONTROL" ? "(opening — not split by person — IOU)" : "(opening — not split by person — Qard)";
}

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
  /** The free text was only honorific words — the full text is the key (listed in the dry run). */
  honorificOnly: boolean;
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
  /** Party keys that more than one EXISTING party answers to — rows for them are AMBIGUOUS_PARTY, not posted. */
  ambiguousKeys?: ReadonlySet<string>;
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
): { key: string; name: string; honorificOnly: boolean } {
  const info = partyKeyInfo(freeText);
  if (!info.key) return { key: UNASSIGNED_PARTY_KEY, name: unassignedPartyName(ledger), honorificOnly: false };
  const key = aliasKeys.get(info.key) ?? info.key;
  const name = aliasDisplay.get(key) ?? stripPartyNoise(freeText).replace(/\s+/g, " ").trim();
  return { key, name: name.slice(0, 80), honorificOnly: info.honorificOnly && !aliasKeys.has(info.key) };
}

export function planQardIouImport(input: QardPlanInput): QardPlanItem[] {
  const { parsed, ledger, existingKeys, aliasKeys, aliasDisplay, rules, ambiguousKeys } = input;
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
    if (ambiguousKeys?.has(party.key)) {
      bad(row, "AMBIGUOUS_PARTY", `two existing parties answer to "${party.key}" — not posted; merge or rename one, or add an alias`);
      continue;
    }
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
        honorificOnly: party.honorificOnly,
      },
    });
  }
  return items;
}

/** One planned opening row (one per person, plus the unsplit rest). */
export interface PlannedOpening {
  partyKey: string;
  partyName: string;
  amount: number;
  lineNo: number;
}
/** An imported opening row in the register (standing, or undone). */
export interface StandingOpening {
  partyId: string;
  partyName: string;
  amount: number;
}
/** A correction typed by hand since the opening was imported (or dated up to the opening day). */
export interface HandCorrection extends StandingOpening {
  dateKey: string;
  /** Dated on/before the opening day: with the same person and amount it stands for a row never written. */
  onOpeningDay: boolean;
}
export interface OpeningComparison {
  there: StandingOpening[];
  /** Undone rows of this plan: a person's decision, never written again. */
  undone: StandingOpening[];
  /** Undone rows this (corrected) plan no longer has; the missing rows take their place. */
  replaced: StandingOpening[];
  missing: PlannedOpening[];
  conflicts: string[];
}

/**
 * Pair the planned opening rows with the register: the same person and the same amount is the same row.
 * Standing rows first, then undone ones (kept out), then hand rows of the opening day. A standing imported
 * row without a pair is a conflict; a planned row left over is missing. An undone row is never a conflict.
 * Missing rows are refused only when a hand correction may already stand for one of them.
 * Without a split CSV only the total is known, so rows that add up to it are complete.
 */
export function compareOpening(
  planned: readonly PlannedOpening[],
  register: { own: readonly StandingOpening[]; /** oldest first */ undone: readonly StandingOpening[]; byHand: readonly HandCorrection[] },
  partyIdOf: (o: PlannedOpening) => string | undefined,
  total: number,
  hasSplit: boolean,
): OpeningComparison {
  const same = (a: number, b: number): boolean => Math.abs(a - b) < 0.005;
  const sum = (rows: readonly StandingOpening[]): number => rows.reduce((a, r) => a + r.amount, 0);
  const { own, byHand } = register;
  const onDay = byHand.filter((h) => h.onOpeningDay);
  if (!hasSplit) {
    const complete = (there: readonly StandingOpening[], undone: StandingOpening[]): OpeningComparison => ({ there: [...there], undone, replaced: [], missing: [], conflicts: [] });
    let gap = total - sum(own);
    if (same(gap, 0)) return complete(own, []);
    // The newest undone row of each person without a standing one, until they explain the gap.
    const seen = new Set(own.map((r) => r.partyId));
    const undone: StandingOpening[] = [];
    for (const r of [...register.undone].reverse()) {
      if (seen.has(r.partyId)) continue;
      seen.add(r.partyId);
      undone.unshift(r);
      gap -= r.amount;
      if (same(gap, 0)) return complete(own, undone);
    }
    if (same(sum(own) + sum(onDay), total)) return complete([...own, ...onDay], []);
  }

  const missing = [...planned];
  const pair = <T extends StandingOpening>(rows: readonly T[]): { paired: T[]; left: T[] } => {
    const paired: T[] = [];
    const left: T[] = [];
    for (const r of rows) {
      const i = missing.findIndex((o) => partyIdOf(o) === r.partyId && same(o.amount, r.amount));
      if (i < 0) left.push(r);
      else { missing.splice(i, 1); paired.push(r); }
    }
    return { paired, left };
  };
  const standing = pair(own);
  const undone = pair(register.undone);
  const typed = pair(onDay);
  const there = [...standing.paired, ...typed.paired];
  // An older undone row of a person whose planned row is accounted for is only history.
  const settled = new Set([...there, ...undone.paired].map((r) => r.partyId));
  const replaced = undone.left.filter((r) => !settled.has(r.partyId));

  const conflicts = standing.left.map((r) => {
    const i = missing.findIndex((o) => partyIdOf(o) === r.partyId);
    if (i >= 0) missing.splice(i, 1);
    const plan = planned.find((o) => partyIdOf(o) === r.partyId);
    return plan ? `${r.partyName}: ${r.amount} is in the app, ${plan.amount} in this plan` : `${r.partyName}: ${r.amount} is in the app but not in this plan`;
  });
  if (conflicts.length && !hasSplit) conflicts.push("no opening split was sent — send the same split CSV as the first time");
  if (!conflicts.length && missing.length) {
    if (!hasSplit && replaced.length) {
      conflicts.push("opening rows were undone and they do not add up to this file's opening — send the same split CSV as the first time");
    } else {
      // A hand row of a person whose undone row is in this plan stands for that row, not for a missing one —
      // unless more was typed than was undone: then it may be the whole opening typed anew.
      const undoneParties = new Set(undone.paired.map((r) => r.partyId));
      const missingParties = new Set(missing.map(partyIdOf));
      const loose = byHand.filter((h) => !typed.paired.includes(h));
      const typedOver = undoneParties.size > 0 && sum(loose.filter((h) => h.amount > 0)) > sum(undone.paired) + 0.005;
      const unclear = loose.filter((h) => (typedOver && h.amount > 0) || (!undoneParties.has(h.partyId) &&
        (replaced.length > 0 || missingParties.has(h.partyId) || (h.onOpeningDay && !undoneParties.size))));
      conflicts.push(...unclear.map((h) => `${h.partyName}: ${h.amount} was typed by hand for ${h.dateKey} and may already stand for a row this import would add — undo the hand row first${replaced.length ? ", or send the split CSV of the earlier import (its undone rows stay out)" : ""}`));
    }
  }
  return { there, undone: undone.paired, replaced: missing.length ? replaced : [], missing, conflicts };
}
