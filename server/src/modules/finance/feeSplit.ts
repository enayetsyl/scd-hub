/**
 * feeSplit — PURE zakat/3rd-party fee-split math (FIN-2B, prd-finance-fin2.md §3.B,
 * D-#226). No DB, no clock — unit-tested directly. The single place that knows how a
 * gross fee divides into the provider's covered share and the guardian's remaining due,
 * per the PER-HEAD coverage model. The gross is counted ONCE upstream (the snapshot);
 * this split is the receivable/chase MEMO, never a second ledger movement (D-#248).
 *
 * Per fee line {head, amount}, against the active allocation's coverage:
 *   head not covered → guardian-due += amount
 *   FULL            → provider-due += amount
 *   AMOUNT v        → provider-due += min(v, amount); guardian-due += amount − min(v, amount)
 *   HALF            → provider-due += floor(amount / 2); guardian-due += the rest
 *
 * A receipt that names its payer is already one side's money: it is never split again.
 */

export interface CoverageItem {
  head: string;
  type: string; // FULL | AMOUNT | HALF
  amount?: number | null;
}
export interface FeeLine {
  head: string;
  amount: number;
}
export interface FeeSplit {
  gross: number;
  providerDue: number;
  guardianDue: number;
  perLine: Array<{ head: string; amount: number; providerDue: number; guardianDue: number }>;
}

/** The provider's part of one amount under one head's coverage (none ⇒ 0). */
export function providerShare(amount: number, cov: CoverageItem | undefined): number {
  if (cov?.type === "FULL") return amount;
  if (cov?.type === "HALF") return Math.floor(amount / 2);
  if (cov?.type === "AMOUNT") return Math.max(0, Math.min(cov.amount ?? 0, amount));
  return 0;
}

/** Split a fee's lines into provider-due / guardian-due against a coverage list. An empty
 *  / absent coverage ⇒ the whole gross is guardian-due (no active allocation). */
export function splitFee(feeLines: readonly FeeLine[], coverage: readonly CoverageItem[] = [], payer?: string | null): FeeSplit {
  const byHead = new Map<string, CoverageItem>();
  for (const c of coverage) byHead.set(c.head, c);

  let gross = 0;
  let providerDue = 0;
  let guardianDue = 0;
  const perLine: FeeSplit["perLine"] = [];

  for (const line of feeLines) {
    gross += line.amount;
    const p = payer === "FUND" ? line.amount : payer === "GUARDIAN" ? 0 : providerShare(line.amount, byHead.get(line.head));
    const g = line.amount - p;
    providerDue += p;
    guardianDue += g;
    perLine.push({ head: line.head, amount: line.amount, providerDue: p, guardianDue: g });
  }

  return { gross, providerDue, guardianDue, perLine };
}

/** The minimal allocation shape `activeAllocationFor` needs (pure-testable). */
export interface AllocationLike {
  studentId: string;
  providerId: string;
  coverage: CoverageItem[];
  effectiveDate: Date;
  endDate?: Date | null;
  status: string;
  createdAt: Date;
}

/**
 * PURE: the active allocation for a student on `asOf`. One row decides: among those with
 * `effectiveDate ≤ asOf` the latest effective day, between equal days the one written last (the same
 * rule as the fee plan). ENDED, or past its `endDate`, means no support; no other row comes back.
 */
export function activeAllocationFor<T extends AllocationLike>(
  allocations: readonly T[],
  studentId: string,
  asOf: Date,
): T | null {
  let best: T | null = null;
  for (const a of allocations) {
    if (a.studentId !== studentId) continue;
    if (a.effectiveDate.getTime() > asOf.getTime()) continue;
    const later = best === null ? 1 : a.effectiveDate.getTime() - best.effectiveDate.getTime() || a.createdAt.getTime() - best.createdAt.getTime();
    if (later > 0) best = a;
  }
  if (best === null || best.status !== "ACTIVE") return null;
  return best.endDate != null && best.endDate.getTime() < asOf.getTime() ? null : best;
}
