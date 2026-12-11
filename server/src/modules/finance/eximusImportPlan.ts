/**
 * eximusImportPlan — PURE planner for an Eximus import (finance adoption S1). Takes the
 * parsed CSV plus the lookups the service loaded (already-imported keys, school-id → student
 * map, voucher → school-id sidecar) and decides, row by row: NEW / DUPLICATE / UNMAPPED /
 * SKIPPED / INVALID. No DB, no clock — unit-tested directly. Nothing is dropped silently:
 * every selected row lands in exactly one bucket and the report counts add up.
 */
import { mapEximusHead, type EximusHeadRule } from "@scd/shared";
import { splitCsv, type EximusRow, type ParsedEximus } from "./eximusParser";

export type PlanAction = "NEW" | "DUPLICATE" | "UNMAPPED" | "SKIPPED" | "INVALID" | "EXCLUDED" | "AMBIGUOUS_PARTY";

/** The posting a NEW row becomes (the service adds enteredBy + batch). */
export interface PlannedPosting {
  date: Date;
  kind: "FEE_COLLECTION" | "OTHER_INCOME" | "EXPENSE" | "TRANSFER";
  mode: string;
  amount: number;
  note: string | null;
  /** From the sidecar (any row whose voucher is listed); kept in source.student. */
  studentSchoolId: string | null;
  studentName: string | null;
  /** True when this FEE_COLLECTION row's school id is in the roster (the service links studentId). */
  studentLinked: boolean;
  feeHead: string | null;
  movementHead: string | null;
  incomeHead: string | null;
  expenseHead: string | null;
  toLedger: string | null;
}

export interface PlanItem {
  row: EximusRow;
  action: PlanAction;
  reason?: string;
  posting?: PlannedPosting;
  /** FEE_COLLECTION rows posted without a studentId (roster miss / no id) — listed as studentNotLinked. */
  studentNotLinked?: boolean;
}

export interface PlanInput {
  parsed: ParsedEximus;
  ledger: string;
  /** `sourceKey(branch, dateKey, voucherNo, lineNo)` keys already imported from EXIMUS for this ledger. */
  existingKeys: ReadonlySet<string>;
  /** voucherNo → {school id, name} (the optional sidecar). */
  sidecar: ReadonlyMap<string, SidecarEntry>;
  /** school ids that exist in the roster. */
  knownSchoolIds: ReadonlySet<string>;
  rules?: readonly EximusHeadRule[];
}

export interface SidecarEntry {
  schoolId: string;
  name: string | null;
}

export const sourceKey = (branch: string, dateKey: string, voucherNo: string, lineNo: number): string =>
  `${branch.trim().toLowerCase()}|${dateKey}|${voucherNo}|${lineNo}`;

/** Head grouping key for the unmapped report: the text before the first " - ", ":" or "/". */
export function headOf(particulars: string): string {
  const t = particulars.replace(/\s+/g, " ").trim();
  const cut = t.split(/\s[-–]\s|:|\//)[0].trim();
  return (cut || t).slice(0, 30); // Eximus glues the free text onto the head, so show the first 30 characters
}

/** Parse the optional sidecar: lines `voucherNo,schoolId[,name]` (a header line is ignored). */
export function parseSidecar(text: string | null | undefined): { map: Map<string, SidecarEntry>; conflicts: number } {
  const map = new Map<string, SidecarEntry>();
  let conflicts = 0;
  if (!text) return { map, conflicts };
  for (const r of splitCsv(text)) {
    const v = (r[0] ?? "").trim();
    const id = (r[1] ?? "").trim();
    if (!v || !id) continue;
    if (/^voucher/i.test(v)) continue;
    const prev = map.get(v);
    if (prev !== undefined && prev.schoolId !== id) conflicts++;
    else if (prev === undefined) map.set(v, { schoolId: id, name: (r[2] ?? "").trim() || null });
  }
  return { map, conflicts };
}

export function planEximusImport(input: PlanInput): PlanItem[] {
  const { parsed, ledger, existingKeys, sidecar, knownSchoolIds, rules } = input;
  const cashLike = ledger === "CASH" || ledger === "BANK" || ledger === "ONLINE";
  const items: PlanItem[] = [];

  for (const row of parsed.selected) {
    if (row.deposit < 0 || row.withdrawal < 0) {
      items.push({ row, action: "INVALID", reason: "negative deposit/withdrawal amount" });
      continue;
    }
    const money = row.deposit > 0 && row.withdrawal > 0;
    if (money) {
      items.push({ row, action: "INVALID", reason: "both deposit and withdrawal are filled" });
      continue;
    }
    if (row.deposit === 0 && row.withdrawal === 0) {
      items.push({ row, action: "SKIPPED", reason: "zero amount" });
      continue;
    }
    if (!cashLike) {
      // Qard/IOU ledger files are planned by planQardIouImport (qardIouImportPlan.ts).
      items.push({ row, action: "SKIPPED", reason: "Qard/IOU ledger rows are planned by the Qard/IOU planner" });
      continue;
    }
    if (!row.voucherNo) {
      items.push({ row, action: "INVALID", reason: "no voucher number (cannot be de-duplicated)" });
      continue;
    }
    const direction = row.deposit > 0 ? "IN" : "OUT";
    const amount = direction === "IN" ? row.deposit : row.withdrawal;
    const rule = mapEximusHead(row.particulars, direction, rules);
    if (!rule) {
      items.push({ row, action: "UNMAPPED", reason: `no head rule for ${direction}: "${headOf(row.particulars)}"` });
      continue;
    }
    if (rule.kind === "EXCLUDE") {
      items.push({ row, action: "EXCLUDED", reason: rule.reason ?? "excluded" });
      continue;
    }
    if (rule.kind === "SKIP") {
      items.push({ row, action: "SKIPPED", reason: rule.reason ?? "deliberately not imported" });
      continue;
    }
    // A transfer rule is only valid for the ledger whose side of the move this row is: money OUT of
    // `fromLedger`, money IN to `toLedger`. Anything else (e.g. a "to bank" row in the Online export,
    // or a BANK_WITHDRAWAL / BANK_DEPOSIT head on the wrong ledger) is reported, never posted.
    if (rule.kind === "TRANSFER") {
      const own = direction === "OUT" ? rule.fromLedger : rule.toLedger;
      if (own !== ledger) {
        items.push({ row, action: "UNMAPPED", reason: `transfer rule belongs to the ${own ?? "?"} ledger, not ${ledger}: "${headOf(row.particulars)}"` });
        continue;
      }
    }
    if (existingKeys.has(sourceKey(row.branch, row.dateKey, row.voucherNo, row.lineNo))) {
      items.push({ row, action: "DUPLICATE" });
      continue;
    }
    const side = sidecar.get(row.voucherNo);
    const base = {
      date: row.date,
      mode: ledger,
      amount,
      note: row.particulars || null,
      studentSchoolId: side?.schoolId ?? null,
      studentName: side?.name ?? null,
      studentLinked: false,
      feeHead: null as string | null,
      movementHead: null as string | null,
      incomeHead: null as string | null,
      expenseHead: null as string | null,
      toLedger: null as string | null,
    };
    if (rule.kind === "FEE_COLLECTION") {
      // Always a real fee posting with its fee head; the student link is best-effort (linkable later).
      const linked = side !== undefined && knownSchoolIds.has(side.schoolId);
      items.push({
        row,
        action: "NEW",
        studentNotLinked: !linked,
        posting: { ...base, kind: "FEE_COLLECTION", feeHead: rule.feeHead ?? "OTHER", studentLinked: linked },
      });
    } else if (rule.kind === "OTHER_INCOME") {
      items.push({ row, action: "NEW", posting: { ...base, kind: "OTHER_INCOME", incomeHead: rule.incomeHead ?? "OTHER" } });
    } else if (rule.kind === "EXPENSE") {
      items.push({ row, action: "NEW", posting: { ...base, kind: "EXPENSE", expenseHead: rule.expenseHead ?? "OTHER" } });
    } else if (rule.kind === "TRANSFER") {
      if (!rule.fromLedger || !rule.toLedger || rule.fromLedger === rule.toLedger) {
        items.push({ row, action: "INVALID", reason: "transfer rule without two different ledgers" });
      } else {
        items.push({
          row,
          action: "NEW",
          posting: { ...base, kind: "TRANSFER", mode: rule.fromLedger, toLedger: rule.toLedger, movementHead: rule.movementHead ?? null },
        });
      }
    }
  }
  return items;
}
