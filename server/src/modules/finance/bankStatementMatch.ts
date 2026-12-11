/**
 * bankStatementMatch — PURE auto-matcher: bank statement lines ↔ BANK-ledger postings
 * (finance adoption S2). No DB, no clock.
 *
 * A statement line's signed amount = credit − debit (money into the bank is +). A posting's
 * signed BANK effect comes from `postingEffects` (fee/income IN, expense OUT, a transfer
 * out of / into BANK). A line matches postings when
 *   • same sign and the posting dates are within ±3 days of the line's transaction date,
 *   • the amounts are equal — one posting, or several (one deposit = many receipts) whose
 *     sum equals the line.
 * A voucher / receipt number present in the line's text narrows the candidates first.
 * NEVER auto-match an ambiguous case: more than one possible answer ⇒ the line stays
 * UNMATCHED for the accountant to decide.
 */
import { postingEffects, type PostingLike } from "./postingMath";

export const MATCH_WINDOW_DAYS = 3;
const MAX_SUBSET_POOL = 14;
const DAY_MS = 86_400_000;

export interface MatchLine {
  id: string;
  txnDate: Date;
  debit: number;
  credit: number;
  particulars: string;
  instrumentNo?: string;
  eximusReceiptNo?: string | null;
  /**
   * S3: the line already settles online receipts (status ONLINE). It is still a RIVAL for matching, but
   * only the ONLINE→BANK bridge transfer may take it — never a plain deposit posting.
   */
  bridgeOnly?: boolean;
}

export interface MatchPosting extends PostingLike {
  id: string;
  voucherNo?: string | null;
}

export interface BankCandidate {
  id: string;
  date: Date;
  /** Signed effect on the BANK ledger, in paisa. */
  cents: number;
  voucherNo: string;
  /** The posting is an ONLINE→BANK transfer (the S3 bridge). */
  bridge?: boolean;
}

const toCents = (n: number) => Math.round(n * 100);

/** Postings that move the BANK ledger, as signed candidates. */
export function bankCandidates(postings: readonly MatchPosting[]): BankCandidate[] {
  const out: BankCandidate[] = [];
  for (const p of postings) {
    const delta = postingEffects(p)
      .filter((e) => e.ledger === "BANK")
      .reduce((s, e) => s + e.delta, 0);
    const cents = toCents(delta);
    if (cents !== 0) out.push({ id: p.id, date: p.date, cents, voucherNo: (p.voucherNo ?? "").trim(), bridge: p.kind === "TRANSFER" && p.mode === "ONLINE" && p.toLedger === "BANK" });
  }
  return out;
}

export const lineCents = (l: Pick<MatchLine, "debit" | "credit">) => toCents(l.credit) - toCents(l.debit);

/** Whole calendar days (UTC) between two instants — a posting at 15:00 and a line at 00:00 the same day are 0 apart. */
export const dayDiff = (a: Date, b: Date) => Math.abs(Math.floor(a.getTime() / DAY_MS) - Math.floor(b.getTime() / DAY_MS));

/** THE window rule, shared by the auto-matcher, the candidate list and manual-match validation. */
export const withinMatchWindow = (postingDate: Date, lineDate: Date) => dayDiff(postingDate, lineDate) <= MATCH_WINDOW_DAYS;

/** Same direction (money in ↔ deposit, money out ↔ withdrawal) AND within the window. */
export const canMatchLine = (
  c: Pick<BankCandidate, "cents" | "date"> & { bridge?: boolean },
  line: Pick<MatchLine, "txnDate" | "debit" | "credit"> & { bridgeOnly?: boolean },
): boolean =>
  Math.sign(c.cents) === Math.sign(lineCents(line)) && withinMatchWindow(c.date, line.txnDate) && (!line.bridgeOnly || c.bridge === true);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Does `voucher` appear in the text as a whole token (not inside a longer number)? */
function mentions(text: string, voucher: string): boolean {
  if (voucher.length < 3) return false;
  return new RegExp(`(^|[^A-Za-z0-9])${escapeRe(voucher)}($|[^A-Za-z0-9])`, "i").test(text);
}

/** All subsets (size ≥ 2) of `pool` summing to `target`; stops once 2 are found (ambiguity). */
function subsetsSumming(pool: BankCandidate[], target: number): BankCandidate[][] {
  const found: BankCandidate[][] = [];
  const walk = (i: number, sum: number, chosen: BankCandidate[]) => {
    if (found.length > 1) return;
    if (sum === target && chosen.length >= 2) { found.push([...chosen]); return; }
    if (i >= pool.length) return;
    chosen.push(pool[i]);
    walk(i + 1, sum + pool[i].cents, chosen);
    chosen.pop();
    walk(i + 1, sum, chosen);
  };
  walk(0, 0, []);
  return found;
}

/** The unique answer for one line over `pool`, or null (none / ambiguous). */
function resolveOne(line: MatchLine, pool: BankCandidate[], target: number): string[] | null {
  const exact = pool.filter((c) => c.cents === target);
  if (exact.length === 1) return [exact[0].id];
  if (exact.length > 1) return null; // several postings of the same amount: ambiguous
  if (pool.length < 2 || pool.length > MAX_SUBSET_POOL) return null;
  const subsets = subsetsSumming(pool, target);
  return subsets.length === 1 ? subsets[0].map((c) => c.id) : null;
}

export interface AutoMatchResult {
  lineId: string;
  postingIds: string[];
}

/**
 * Match every line it safely can. `candidates` must NOT include postings already claimed by
 * a line outside `lines`, nor reversed/reversing postings (the caller filters those).
 * Postings are used at most once.
 *
 * Every line's answer is worked out on its own first; then a line is dropped when another
 * line could equally take the same postings (same amount, postings inside its window — a
 * single posting or a whole subset), or when two answers overlap. Both stay UNMATCHED.
 * A voucher named in the line text is decisive and exempt from the rival check.
 */
export function autoMatch(lines: readonly MatchLine[], candidates: readonly BankCandidate[]): AutoMatchResult[] {
  const todo = lines.filter((l) => lineCents(l) !== 0);
  const byId = new Map(candidates.map((c) => [c.id, c]));

  interface Tentative { line: MatchLine; target: number; pool: BankCandidate[]; pick: string[]; named: boolean }
  const tentative: Tentative[] = [];
  const pools = new Map<MatchLine, BankCandidate[]>();
  for (const line of todo) {
    pools.set(line, candidates.filter((c) => canMatchLine(c, line)));
  }
  for (const line of todo) {
    const target = lineCents(line);
    const pool = pools.get(line)!;
    if (pool.length === 0) continue;
    const text = `${line.particulars} ${line.instrumentNo ?? ""} ${line.eximusReceiptNo ?? ""}`;
    // Voucher first: if the line names vouchers, the postings carrying them are the answer.
    const named = pool.filter((c) => c.voucherNo && mentions(text, c.voucherNo));
    let pick: string[] | null = null;
    let isNamed = false;
    if (named.length > 0 && named.reduce((s, c) => s + c.cents, 0) === target) {
      pick = named.map((c) => c.id);
      isNamed = true;
    }
    if (!pick) pick = resolveOne(line, pool, target);
    if (!pick) continue;
    tentative.push({ line, target, pool, pick, named: isNamed });
  }

  // Rival check (single posting AND multi-posting picks).
  const survivors = tentative.filter((t) => {
    if (t.named) return true;
    return !tentative.some((o) => {
      if (o === t) return false;
      if (o.pick.some((id) => t.pick.includes(id))) return !o.named; // overlap: a named answer outranks, two plain ones cancel
      if (o.target !== t.target) return false;
      // same amount: o could take t's postings too → a coin toss
      return t.pick.every((id) => {
        const c = byId.get(id)!;
        return canMatchLine(c, o.line);
      });
    });
  });

  // Postings are used once: named answers first, then the rest; an overlap loses.
  const used = new Set<string>();
  const results: AutoMatchResult[] = [];
  for (const t of [...survivors.filter((x) => x.named), ...survivors.filter((x) => !x.named)]) {
    if (t.pick.some((id) => used.has(id))) continue;
    t.pick.forEach((id) => used.add(id));
    results.push({ lineId: t.line.id, postingIds: t.pick });
  }
  const order = new Map(todo.map((l, i) => [l.id, i]));
  return results.sort((a, b) => order.get(a.lineId)! - order.get(b.lineId)!);
}
