/**
 * onlineSettleMatch — PURE matcher: Sylhet online receipts ↔ bank CREDIT lines (finance adoption S3).
 * No DB, no clock.
 *
 * The gateway pays the school's bank account in batches: one credit line = ONE or SEVERAL online
 * receipts, minus a small gateway fee. A line settles a set of receipts when
 *   • every receipt is dated 0–5 days BEFORE the line (the money reaches the bank after the payment),
 *   • Σ receipts ≥ credit and Σ receipts − credit ≤ the fee tolerance (the difference is shown as "fee").
 * NEVER guess: when more than one set fits a line (or two lines fit the same receipts) the line is
 * AMBIGUOUS — it stays unsettled for the accountant. Answers are taken in rounds; a settled line's
 * receipts leave the pool and the rest is re-examined until nothing new is decided, so a re-run
 * over the same data changes nothing.
 */

export const SETTLE_WINDOW_DAYS = 5;
export const MAX_SETTLE_POOL = 22;
const DAY_MS = 86_400_000;

export interface SettleReceipt {
  id: string;
  date: Date;
  /** Paisa, > 0. */
  cents: number;
}
export interface SettleLine {
  id: string;
  date: Date;
  /** Credit in paisa, > 0. */
  cents: number;
}
export interface FeeTolerance {
  /** Percent of the bank credit, e.g. 2 = 2 %. */
  pct: number;
  /** Fixed extra in paisa. */
  absCents: number;
}

/** Defaults: up to 2 % of the credit (gateway fees are ~1–2 %), no fixed extra. Env-overridable by the service. */
export const DEFAULT_FEE_TOLERANCE: FeeTolerance = { pct: 2, absCents: 0 };

export const feeLimitCents = (creditCents: number, tol: FeeTolerance) =>
  Math.round((creditCents * Math.max(0, tol.pct)) / 100) + Math.max(0, Math.round(tol.absCents));

const utcDay = (d: Date) => Math.floor(d.getTime() / DAY_MS);

/** THE window rule: bank date 0–5 whole days after the receipt date. Shared by auto and manual. */
export const withinSettleWindow = (receiptDate: Date, lineDate: Date) => {
  const diff = utcDay(lineDate) - utcDay(receiptDate);
  return diff >= 0 && diff <= SETTLE_WINDOW_DAYS;
};

/** Does this receipt set settle the line? Returns the fee (paisa) or null. */
export function settleFee(line: Pick<SettleLine, "cents">, receipts: readonly Pick<SettleReceipt, "cents">[], tol: FeeTolerance): number | null {
  const sum = receipts.reduce((s, r) => s + r.cents, 0);
  const fee = sum - line.cents;
  return fee >= 0 && fee <= feeLimitCents(line.cents, tol) ? fee : null;
}

export type LineVerdict = "NONE" | "UNIQUE" | "AMBIGUOUS" | "TOO_MANY";

/** Up to two receipt sets (size ≥ 1) of `pool` whose sum is in [lo, hi]. */
function solutions(pool: SettleReceipt[], lo: number, hi: number): SettleReceipt[][] {
  const sorted = [...pool].sort((a, b) => b.cents - a.cents || a.id.localeCompare(b.id));
  const suffix: number[] = new Array(sorted.length + 1).fill(0);
  for (let i = sorted.length - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + sorted[i].cents;
  const found: SettleReceipt[][] = [];
  const chosen: SettleReceipt[] = [];
  const walk = (i: number, sum: number) => {
    if (found.length > 1) return;
    if (sum >= lo && sum <= hi && chosen.length >= 1) {
      found.push([...chosen]);
    }
    if (i >= sorted.length || sum > hi) return;
    if (sum + suffix[i] < lo) return;
    chosen.push(sorted[i]);
    walk(i + 1, sum + sorted[i].cents);
    chosen.pop();
    walk(i + 1, sum);
  };
  walk(0, 0);
  return found;
}

export interface SettleMatch {
  lineId: string;
  receiptIds: string[];
  /** Σ receipts − credit, paisa (≥ 0). */
  feeCents: number;
}
export interface SettleAmbiguous {
  lineId: string;
  reason: "SEVERAL_FIT" | "TOO_MANY_CANDIDATES" | "RIVAL_LINE";
}
export interface SettlePlan {
  matches: SettleMatch[];
  ambiguous: SettleAmbiguous[];
}

interface Round {
  line: SettleLine;
  verdict: LineVerdict;
  sets: SettleReceipt[][];
}

/**
 * `receipts` must be free (not settled, not reversed); `lines` must be free credit lines. Pure.
 */
export function planSettlement(
  lines: readonly SettleLine[],
  receipts: readonly SettleReceipt[],
  tol: FeeTolerance = DEFAULT_FEE_TOLERANCE,
): SettlePlan {
  let freeReceipts = [...receipts].filter((r) => r.cents > 0);
  let todo = [...lines].filter((l) => l.cents > 0);
  const matches: SettleMatch[] = [];
  let ambiguous = new Map<string, SettleAmbiguous["reason"]>();

  for (;;) {
    const rounds: Round[] = todo.map((line) => {
      const pool = freeReceipts.filter((r) => withinSettleWindow(r.date, line.date));
      if (pool.length === 0) return { line, verdict: "NONE" as const, sets: [] };
      if (pool.length > MAX_SETTLE_POOL) return { line, verdict: "TOO_MANY" as const, sets: [] };
      const sets = solutions(pool, line.cents, line.cents + feeLimitCents(line.cents, tol));
      return { line, verdict: sets.length === 0 ? ("NONE" as const) : sets.length === 1 ? ("UNIQUE" as const) : ("AMBIGUOUS" as const), sets };
    });

    const reasons = new Map<string, SettleAmbiguous["reason"]>();
    for (const r of rounds) {
      if (r.verdict === "AMBIGUOUS") reasons.set(r.line.id, "SEVERAL_FIT");
      if (r.verdict === "TOO_MANY") reasons.set(r.line.id, "TOO_MANY_CANDIDATES");
    }
    // A unique answer stands only if no OTHER line could equally take any of its receipts.
    const winners: Round[] = [];
    for (const r of rounds.filter((x) => x.verdict === "UNIQUE")) {
      const mine = new Set(r.sets[0].map((c) => c.id));
      const rival = rounds.some((o) => o !== r && o.sets.some((s) => s.some((c) => mine.has(c.id))));
      if (rival) reasons.set(r.line.id, "RIVAL_LINE");
      else winners.push(r);
    }
    ambiguous = reasons;
    if (winners.length === 0) break;
    const taken = new Set<string>();
    for (const w of winners) {
      const set = w.sets[0];
      matches.push({ lineId: w.line.id, receiptIds: set.map((c) => c.id), feeCents: settleFee(w.line, set, tol) ?? 0 });
      set.forEach((c) => taken.add(c.id));
    }
    const done = new Set(winners.map((w) => w.line.id));
    freeReceipts = freeReceipts.filter((r) => !taken.has(r.id));
    todo = todo.filter((l) => !done.has(l.id));
  }

  const order = new Map(lines.map((l, i) => [l.id, i]));
  return {
    matches,
    ambiguous: [...ambiguous.entries()]
      .map(([lineId, reason]) => ({ lineId, reason }))
      .sort((a, b) => (order.get(a.lineId) ?? 0) - (order.get(b.lineId) ?? 0)),
  };
}

/** The bridge: a transfer of online money into the bank ledger (ONLINE → BANK). */
export const isOnlineBridge = (p: { kind: string; mode: string; toLedger?: string | null }) =>
  p.kind === "TRANSFER" && p.mode === "ONLINE" && p.toLedger === "BANK";
