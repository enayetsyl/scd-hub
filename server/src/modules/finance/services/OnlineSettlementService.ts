/**
 * OnlineSettlementService (finance adoption S3) — "online payments → bank": which Sylhet online
 * receipts have reached the bank account. Replaces the Sheet's "Online Payment" tab.
 *
 * State per receipt (an ONLINE-ledger FEE_COLLECTION / OTHER_INCOME posting, Sylhet only):
 *   PENDING → SETTLED (a bank CREDIT line holds it: `BankStatementLine.onlineReceiptIds`)
 *           | SETTLED_MANUAL (`OnlineManualSettlement`, with a note).
 * Postings are never edited (D-#224). NOTHING here writes a posting, so ledger balances cannot be
 * counted twice: the money's move ONLINE → BANK in the books is the TRANSFER posting (S2 matches it to
 * the line; that is the bridge and the line may carry both). The pending figure is information only.
 *
 * One claim model with S2: a bank line is free for S3 only when it is UNMATCHED or matched solely to
 * ONLINE→BANK bridge transfers; a line S3 holds becomes status ONLINE, which S2's auto-match skips and
 * S2's manual match accepts only for the bridge. A receipt is settled by one line only (unique index).
 * Reversal of a receipt, or of the bridge transfer, releases the claim.
 *
 * Environment (all optional):
 *   ONLINE_FEE_PCT          gateway-fee tolerance, percent of the bank credit (default 0.5, capped at 3.5; the real files showed 0 %)
 *   ONLINE_FEE_ABS          fixed extra fee tolerance in taka (default 0)
 *   ONLINE_GATEWAY_PATTERN  case-insensitive regex; S3 auto-claims only credit lines whose particulars match
 *                           (default DEFAULT_GATEWAY_PATTERN: payment-gateway names, no bank names; an invalid regex falls back to it)
 *   ONLINE_SETTLE_FROM      YYYY-MM-DD; receipts dated before it (or before the first uploaded statement line − 5 days,
 *                           whichever is later) are BEFORE_STATEMENTS — not pending
 * Identity/operational plane; no corpus path (ADR-005).
 */
import { Types, isValidObjectId } from "mongoose";
import { EXIMUS_DEFAULT_BRANCH } from "@scd/shared";
import { BankStatementLine, BANK_MATCH_STATUS_RANK, type IBankStatementLine } from "../models/BankStatementLine";
import { FinancePosting } from "../models/FinancePosting";
import { OnlineManualSettlement } from "../models/OnlineManualSettlement";
import { OnlineSettleRun } from "../models/OnlineSettleRun";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { Student } from "../../foundation/models/Student";
import { FinanceError, type FinanceActor } from "./FinanceLedgerService";
import {
  planSettlement,
  settleFee,
  withinSettleWindow,
  isOnlineBridge,
  isBeforeCutoff,
  isGatewayLine,
  gatewayPattern,
  DEFAULT_GATEWAY_PATTERN,
  MAX_FEE_PCT,
  DEFAULT_FEE_TOLERANCE,
  SETTLE_WINDOW_DAYS,
  type FeeTolerance,
  type SettlePlan,
} from "../onlineSettleMatch";
import { monthRange } from "./BankStatementService";

export { gatewayPattern, DEFAULT_GATEWAY_PATTERN };
import { writeAudit } from "../../platform/services/AuditService";
import { pageOf, type Page, type PageArgs } from "../../../lib/paging";
import { assertPrincipalForChange } from "./undoGuard";

/** BEFORE_STATEMENTS: dated before the first uploaded statement line (− 5 days) or ONLINE_SETTLE_FROM — nothing to match against, so not "pending". */
export type OnlineState = "PENDING" | "SETTLED" | "SETTLED_MANUAL" | "BEFORE_STATEMENTS";
export const ONLINE_STATES: readonly OnlineState[] = ["PENDING", "SETTLED", "SETTLED_MANUAL", "BEFORE_STATEMENTS"];

const DAY_MS = 86_400_000;
const toCents = (n: number) => Math.round(n * 100);
const round2 = (n: number) => Math.round(n * 100) / 100;
const isDuplicateKey = (e: unknown) => (e as { code?: number } | null)?.code === 11000;
const oid = (id: string) => new Types.ObjectId(id);
/** A Dhaka calendar day as a Date at UTC midnight (how every posting/statement date in the app is stored). */
const dhakaDateAtUtcMidnight = (d: Date) => new Date(`${dhakaDayKey(d)}T00:00:00.000Z`);
const dayNumber = (d: Date) => Math.floor(dhakaDateAtUtcMidnight(d).getTime() / DAY_MS);
/** Whole Dhaka calendar days from `from` to `now`. */
const ageInDays = (from: Date, now: Date) => Math.max(0, dayNumber(now) - dayNumber(from));

/** ONLINE_SETTLE_FROM (YYYY-MM-DD) — receipts dated before it are out of scope. */
function settleFromEnv(): Date | null {
  const v = process.env.ONLINE_SETTLE_FROM?.trim();
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Receipts dated before this are BEFORE_STATEMENTS: the later of (earliest uploaded statement line − 5 days)
 * and ONLINE_SETTLE_FROM. null = no statement uploaded and no env → nothing is cut off.
 */
async function settleCutoff(): Promise<Date | null> {
  const first = await BankStatementLine.findOne().sort({ txnDate: 1 }).select("txnDate").lean<{ txnDate: Date }>();
  const fromStatement = first ? new Date(first.txnDate.getTime() - SETTLE_WINDOW_DAYS * DAY_MS) : null;
  const fromEnv = settleFromEnv();
  if (fromStatement && fromEnv) return fromStatement > fromEnv ? fromStatement : fromEnv;
  return fromStatement ?? fromEnv;
}

/** Is a receipt of this day older than the statements (nothing to match it against)? */
export async function isBeforeStatements(date: Date): Promise<boolean> {
  return isBeforeCutoff(date, await settleCutoff());
}

/** Gateway-fee tolerance: ONLINE_FEE_PCT (default 0.5, capped at 3.5) + ONLINE_FEE_ABS in taka (default 0). */
export function feeTolerance(): FeeTolerance {
  const num = (v: string | undefined, dflt: number) => (v != null && v.trim() !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : dflt);
  return {
    pct: Math.min(MAX_FEE_PCT, num(process.env.ONLINE_FEE_PCT, DEFAULT_FEE_TOLERANCE.pct)),
    absCents: Math.round(num(process.env.ONLINE_FEE_ABS, DEFAULT_FEE_TOLERANCE.absCents / 100) * 100),
  };
}

interface ReceiptDoc {
  _id: Types.ObjectId;
  date: Date;
  kind: string;
  amount: number;
  studentId?: Types.ObjectId | null;
  feeLines?: Array<{ head: string; amount: number }>;
  incomeHead?: string | null;
  note?: string | null;
  source?: { student?: { schoolId: string; name?: string | null } | null; voucherNo?: string | null } | null;
}

/** Every live Sylhet online receipt: ONLINE mode, income kinds, not a reversal, not reversed. */
async function liveReceipts(): Promise<ReceiptDoc[]> {
  const branch = new RegExp(`^\\s*${EXIMUS_DEFAULT_BRANCH.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i");
  const [rows, reversers] = await Promise.all([
    FinancePosting.find({
      mode: "ONLINE",
      kind: { $in: ["FEE_COLLECTION", "OTHER_INCOME"] },
      reversesPostingId: null,
      // Sylhet only: typed-in-app rows have no branch; imported rows carry the Eximus branch.
      $or: [{ "source.system": { $ne: "EXIMUS" } }, { "source.branch": branch }],
    })
      .sort({ date: 1, _id: 1 })
      .lean<ReceiptDoc[]>(),
    FinancePosting.find({ mode: "ONLINE", reversesPostingId: { $ne: null } }).select("reversesPostingId").lean<Array<{ reversesPostingId: Types.ObjectId }>>(),
  ]);
  const reversed = new Set(reversers.map((r) => String(r.reversesPostingId)));
  return rows.filter((r) => !reversed.has(String(r._id)));
}

interface LineHold {
  lineId: string;
  txnDate: Date;
  credit: number;
  fee: number;
  count: number;
  mode: "AUTO" | "MANUAL";
}

async function holdsByReceipt(): Promise<Map<string, LineHold>> {
  const lines = await BankStatementLine.find({ "onlineReceiptIds.0": { $exists: true } })
    .select("txnDate credit onlineReceiptIds onlineFee onlineMode")
    .lean<Array<Pick<IBankStatementLine, "txnDate" | "credit" | "onlineReceiptIds" | "onlineFee" | "onlineMode"> & { _id: Types.ObjectId }>>();
  const m = new Map<string, LineHold>();
  for (const l of lines) {
    for (const id of l.onlineReceiptIds ?? []) {
      m.set(String(id), { lineId: String(l._id), txnDate: l.txnDate, credit: l.credit, fee: l.onlineFee ?? 0, count: l.onlineReceiptIds!.length, mode: l.onlineMode ?? "AUTO" });
    }
  }
  return m;
}

/** How a receipt is settled now: by hand, by which bank line (with whom), or "none". */
export async function onlineHoldState(postingId: string): Promise<string> {
  const [hand, line] = await Promise.all([
    OnlineManualSettlement.findOne({ postingId: oid(postingId) }).select("_id"),
    BankStatementLine.findOne({ onlineReceiptIds: oid(postingId) }).select("_id onlineReceiptIds"),
  ]);
  if (!hand && !line) return "none";
  return [hand ? String(hand._id) : "", line ? String(line._id) : "", ...(line?.onlineReceiptIds ?? []).map(String).sort()].join("|");
}

export interface OnlineReceiptRow {
  postingId: string;
  date: Date;
  schoolId: string | null;
  studentName: string | null;
  head: string;
  amount: number;
  voucherNo: string | null;
  state: OnlineState;
  /** Bank line date (SETTLED) or the manual settle date (SETTLED_MANUAL). */
  bankDate: Date | null;
  bankLineId: string | null;
  /** The gateway fee of the whole bank credit this receipt was settled with (taka), 0 when none. */
  batchFee: number;
  batchSize: number;
  note: string | null;
  /** Whole days since the receipt date while PENDING. */
  ageDays: number | null;
}

export interface OnlineListArgs extends PageArgs {
  month?: string | null;
  state?: string | null;
}

export interface OnlineTotals {
  pendingCount: number;
  pendingTotal: number;
  oldestPendingDate: Date | null;
  oldestPendingAgeDays: number | null;
  settledCount: number;
  settledTotal: number;
  manualCount: number;
  /** Receipts older than the uploaded statements — shown greyed, NOT part of pendingTotal. */
  beforeStatementsCount: number;
  beforeStatementsTotal: number;
}

async function allRows(now: Date = new Date()): Promise<OnlineReceiptRow[]> {
  const [receipts, holds, manual, cutoff] = await Promise.all([
    liveReceipts(),
    holdsByReceipt(),
    OnlineManualSettlement.find().lean<Array<{ postingId: Types.ObjectId; note: string; settledAt: Date }>>(),
    settleCutoff(),
  ]);
  const manualBy = new Map(manual.map((m) => [String(m.postingId), m]));
  return receipts.map((r) => {
    const id = String(r._id);
    const hold = holds.get(id);
    const man = manualBy.get(id);
    const state: OnlineState = hold ? "SETTLED" : man ? "SETTLED_MANUAL" : isBeforeCutoff(r.date, cutoff) ? "BEFORE_STATEMENTS" : "PENDING";
    const head = r.kind === "FEE_COLLECTION" ? (r.feeLines ?? []).map((f) => f.head).join(", ") : (r.incomeHead ?? "");
    return {
      postingId: id,
      date: r.date,
      schoolId: r.source?.student?.schoolId ?? null,
      studentName: r.source?.student?.name ?? null,
      head,
      amount: r.amount,
      voucherNo: r.source?.voucherNo ?? null,
      state,
      bankDate: hold ? hold.txnDate : man ? man.settledAt : null,
      bankLineId: hold?.lineId ?? null,
      batchFee: hold?.fee ?? 0,
      batchSize: hold?.count ?? 0,
      note: man?.note ?? null,
      ageDays: state === "PENDING" ? ageInDays(r.date, now) : null,
      // studentId kept for the name join below
      ...(r.studentId ? { _studentId: r.studentId } : {}),
    } as OnlineReceiptRow;
  });
}

/** Names/ids for linked students (the Eximus name/id on the posting wins when present). */
async function withStudents(rows: Array<OnlineReceiptRow & { _studentId?: Types.ObjectId }>): Promise<OnlineReceiptRow[]> {
  const ids = [...new Set(rows.filter((r) => r._studentId && !r.schoolId).map((r) => String(r._studentId)))];
  const studs = ids.length
    ? await Student.find({ _id: { $in: ids } }).select("schoolId name").lean<Array<{ _id: Types.ObjectId; schoolId: string; name: string }>>()
    : [];
  const by = new Map(studs.map((s) => [String(s._id), s]));
  return rows.map(({ _studentId, ...r }) => {
    const s = _studentId ? by.get(String(_studentId)) : undefined;
    return s && !r.schoolId ? { ...r, schoolId: s.schoolId, studentName: s.name } : r;
  });
}

export async function onlineReceiptsPage(args: OnlineListArgs): Promise<Page<OnlineReceiptRow>> {
  let rows = await allRows();
  if (args.month) {
    const { from, to } = monthRange(args.month);
    rows = rows.filter((r) => r.date >= from && r.date <= to);
  }
  if (args.state) {
    if (!ONLINE_STATES.includes(args.state as OnlineState)) throw new FinanceError(`অবস্থা বৈধ নয়: ${args.state}`);
    rows = rows.filter((r) => r.state === args.state);
  }
  // Pending first (what needs action), oldest first; then newest of the rest.
  rows.sort((a, b) => (a.state === "PENDING" ? 0 : 1) - (b.state === "PENDING" ? 0 : 1) || (a.state === "PENDING" ? a.date.getTime() - b.date.getTime() : b.date.getTime() - a.date.getTime()));
  const page = pageOf(rows, args);
  return { ...page, rows: await withStudents(page.rows as Array<OnlineReceiptRow & { _studentId?: Types.ObjectId }>) };
}

export async function onlineTotals(month?: string | null, now: Date = new Date()): Promise<OnlineTotals> {
  let rows = await allRows(now);
  if (month) {
    const { from, to } = monthRange(month);
    rows = rows.filter((r) => r.date >= from && r.date <= to);
  }
  const pending = rows.filter((r) => r.state === "PENDING");
  const settled = rows.filter((r) => r.state === "SETTLED");
  const before = rows.filter((r) => r.state === "BEFORE_STATEMENTS");
  const oldest = pending.length ? pending.reduce((m, r) => (r.date < m ? r.date : m), pending[0].date) : null;
  return {
    pendingCount: pending.length,
    pendingTotal: round2(pending.reduce((s, r) => s + r.amount, 0)),
    oldestPendingDate: oldest,
    oldestPendingAgeDays: oldest ? ageInDays(oldest, now) : null,
    settledCount: settled.length,
    settledTotal: round2(settled.reduce((s, r) => s + r.amount, 0)),
    manualCount: rows.filter((r) => r.state === "SETTLED_MANUAL").length,
    beforeStatementsCount: before.length,
    beforeStatementsTotal: round2(before.reduce((s, r) => s + r.amount, 0)),
  };
}

/** The dashboard figure: "collected online, not yet in the bank" (all months). */
export async function onlineNotInBankTotal(): Promise<number> {
  return (await onlineTotals()).pendingTotal;
}

// --- bank lines that may settle receipts ------------------------------------------------------

type LineDoc = IBankStatementLine & { _id: Types.ObjectId };

/** One lookup for every line's matched postings: which of them are ONLINE→BANK bridge transfers. */
async function bridgeIdsOf(lines: readonly LineDoc[]): Promise<Set<string>> {
  const ids = [...new Set(lines.flatMap((l) => (l.matchedPostingIds ?? []).map(String)))];
  if (ids.length === 0) return new Set();
  const ps = await FinancePosting.find({ _id: { $in: ids } }).select("kind mode toLedger").lean<Array<{ _id: Types.ObjectId; kind: string; mode: string; toLedger?: string | null }>>();
  return new Set(ps.filter(isOnlineBridge).map((p) => String(p._id)));
}

/**
 * A credit line S3 may take: not already holding receipts, and either UNMATCHED or matched only to
 * ONLINE→BANK bridge transfers. `gatewayOnly` (the auto-matcher) additionally needs an UNMATCHED line's
 * particulars to match the gateway pattern — a cash deposit is never taken by S3; a bridged line is
 * online money by the books' own say-so, and a manual settle is the accountant's call.
 */
function lineIsFree(line: LineDoc, bridges: Set<string>, opts: { gatewayOnly: boolean }): boolean {
  if (!(line.credit > 0) || line.debit > 0) return false;
  if ((line.onlineReceiptIds?.length ?? 0) > 0) return false;
  if (line.matchStatus === "UNMATCHED") return !opts.gatewayOnly || isGatewayLine(line.particulars);
  if (line.matchStatus !== "AUTO" && line.matchStatus !== "MANUAL") return false;
  const ids = (line.matchedPostingIds ?? []).map(String);
  return ids.length > 0 && ids.every((id) => bridges.has(id));
}

async function freeLines(): Promise<LineDoc[]> {
  const cands = (await BankStatementLine.find({
    credit: { $gt: 0 },
    "onlineReceiptIds.0": { $exists: false },
    matchStatus: { $in: ["UNMATCHED", "AUTO", "MANUAL"] },
  }).sort({ txnDate: 1, rowNo: 1 })) as LineDoc[];
  const bridges = await bridgeIdsOf(cands);
  return cands.filter((l) => lineIsFree(l, bridges, { gatewayOnly: true }));
}

async function freeReceipts() {
  const [receipts, holds, manual] = await Promise.all([liveReceipts(), holdsByReceipt(), OnlineManualSettlement.find().select("postingId").lean<Array<{ postingId: Types.ObjectId }>>()]);
  const manualIds = new Set(manual.map((m) => String(m.postingId)));
  const cutoff = await settleCutoff();
  // Receipts older than the statements can never be matched to a line: out of the pool.
  return receipts.filter((r) => !holds.has(String(r._id)) && !manualIds.has(String(r._id)) && !isBeforeCutoff(r.date, cutoff));
}

export interface AmbiguousLine {
  lineId: string;
  bankDate: Date;
  credit: number;
  reason: string;
  /** Receipts inside the line's 0–5 day window that are still pending (taka total + count). */
  candidateCount: number;
  candidateTotal: number;
}

export interface OnlinePlan extends SettlePlan {
  lines: LineDoc[];
}

/** The decision, written nowhere. */
export async function planOnlineSettlement(): Promise<OnlinePlan> {
  const [lines, receipts] = await Promise.all([freeLines(), freeReceipts()]);
  const plan = planSettlement(
    lines.map((l) => ({ id: String(l._id), date: l.txnDate, cents: toCents(l.credit) })),
    receipts.map((r) => ({ id: String(r._id), date: r.date, cents: toCents(r.amount) })),
    feeTolerance(),
  );
  return { ...plan, lines };
}

/** Run the matcher and describe the lines it refused to decide (what was in reach). Does the full work. */
async function computeAmbiguous(): Promise<AmbiguousLine[]> {
  const [plan, receipts] = await Promise.all([planOnlineSettlement(), freeReceipts()]);
  return describeAmbiguous(plan, receipts);
}

function describeAmbiguous(plan: OnlinePlan, receipts: Array<{ date: Date; amount: number }>): AmbiguousLine[] {
  const byId = new Map(plan.lines.map((l) => [String(l._id), l]));
  return plan.ambiguous.map((a) => {
    const l = byId.get(a.lineId)!;
    const near = receipts.filter((r) => withinSettleWindow(r.date, l.txnDate));
    return {
      lineId: a.lineId,
      bankDate: l.txnDate,
      credit: l.credit,
      reason: a.reason,
      candidateCount: near.length,
      candidateTotal: round2(near.reduce((s, r) => s + r.amount, 0)),
    };
  });
}

async function storeAmbiguous(list: AmbiguousLine[], trigger: "UPLOAD" | "ON_DEMAND" | "CHANGE"): Promise<void> {
  await OnlineSettleRun.updateOne(
    { key: "last" },
    { $set: { ranAt: new Date(), trigger, ambiguous: list.map((a) => ({ ...a, lineId: oid(a.lineId) })) } },
    { upsert: true },
  );
}

/**
 * Re-run the matcher over everything free and store the undecided lines — called after a statement upload
 * (writes NO claim; only refreshes the list) and by the on-demand auto-settle.
 */
export async function refreshOnlineAmbiguous(trigger: "UPLOAD" | "ON_DEMAND" | "CHANGE" = "UPLOAD"): Promise<AmbiguousLine[]> {
  const list = await computeAmbiguous();
  await storeAmbiguous(list, trigger);
  return list;
}

/**
 * Lines the matcher refused to guess, with what was in reach (for the accountant to decide). Reads the
 * last stored run (upload / on demand) — it does NOT run the matcher on every screen load; lines settled
 * or ignored since are dropped. Never run yet → runs once.
 */
export async function ambiguousOnlineLines(): Promise<AmbiguousLine[]> {
  const run = await OnlineSettleRun.findOne({ key: "last" }).lean<{ ambiguous: Array<AmbiguousLine & { lineId: Types.ObjectId }> }>();
  if (!run) return refreshOnlineAmbiguous("ON_DEMAND");
  if (run.ambiguous.length === 0) return [];
  // Keep only lines that are STILL free for the matcher (one bridge lookup for all of them).
  const lines = (await BankStatementLine.find({ _id: { $in: run.ambiguous.map((a) => a.lineId) } })) as LineDoc[];
  const bridges = await bridgeIdsOf(lines);
  const still = new Set(lines.filter((l) => lineIsFree(l, bridges, { gatewayOnly: true })).map((l) => String(l._id)));
  return run.ambiguous.filter((a) => still.has(String(a.lineId))).map((a) => ({ ...a, lineId: String(a.lineId) }));
}

/**
 * Refresh the stored undecided list after something changed (receipt import, reversal, hand settle, month
 * settle). A failure is logged, never thrown — the change itself already stands.
 */
export async function refreshOnlineAmbiguousLogged(trigger: "UPLOAD" | "CHANGE" = "CHANGE"): Promise<void> {
  try {
    await refreshOnlineAmbiguous(trigger);
  } catch (err) {
    console.error("[OnlineSettlementService] refreshing the undecided online-payment list failed (the change stands):", err);
  }
}

const pendingRefreshes = new Set<Promise<void>>();
/** Fire-and-log refresh after a change: the caller does not wait for the matcher run (it never throws). */
function fireRefresh(): void {
  const p: Promise<void> = refreshOnlineAmbiguousLogged().finally(() => pendingRefreshes.delete(p));
  pendingRefreshes.add(p);
}
/** Tests only: wait for the refreshes fired so far. */
export async function flushOnlineRefreshesForTest(): Promise<void> {
  while (pendingRefreshes.size) await Promise.all([...pendingRefreshes]);
}

// --- claim / release --------------------------------------------------------------------------

/**
 * Atomic claim of `receiptIds` by one line. The unique partial index on onlineReceiptIds rejects a
 * receipt already held; the guard rejects a line that changed under us. Then a cross-check against
 * manual settlements (the other writer) — on conflict the claim is rolled back.
 */
async function claim(line: LineDoc, receiptIds: string[], feeCents: number, mode: "AUTO" | "MANUAL"): Promise<boolean> {
  const bridged = line.matchStatus === "AUTO" || line.matchStatus === "MANUAL";
  try {
    const res = await BankStatementLine.updateOne(
      {
        _id: line._id,
        matchStatus: line.matchStatus,
        // The posting match we looked at must still be exactly what is there (S2 may have claimed/changed it since).
        matchedPostingIds: [...(line.matchedPostingIds ?? [])],
        "onlineReceiptIds.0": { $exists: false },
      },
      {
        $set: {
          onlineReceiptIds: receiptIds.map(oid),
          onlineFee: feeCents / 100,
          onlineMode: mode,
          onlineSettledAt: new Date(),
          ...(bridged ? {} : { matchStatus: "ONLINE", statusRank: BANK_MATCH_STATUS_RANK.ONLINE }),
        },
      },
    );
    if (res.matchedCount !== 1) return false;
  } catch (e) {
    if (isDuplicateKey(e)) return false;
    throw e;
  }
  // The other writers: a hand settlement, or a reversal of one of these receipts that landed after we
  // chose them. Either way the claim is rolled back (a reversed receipt must never stay "settled").
  const [manual, reversed] = await Promise.all([
    OnlineManualSettlement.exists({ postingId: { $in: receiptIds.map(oid) } }),
    FinancePosting.exists({ reversesPostingId: { $in: receiptIds.map(oid) } }),
  ]);
  if (manual || reversed) {
    await releaseLine(String(line._id));
    return false;
  }
  return true;
}

/** @internal exported for the race tests only. */
export const claimForTest = claim;

/** Clear a line's online claim (its receipts go back to PENDING). A line with no BANK posting goes back to UNMATCHED. */
async function releaseLine(lineId: string): Promise<boolean> {
  const line = await BankStatementLine.findById(lineId);
  if (!line || (line.onlineReceiptIds?.length ?? 0) === 0) return false;
  line.onlineReceiptIds = [];
  line.onlineFee = 0;
  line.onlineMode = null;
  line.onlineSettledAt = null;
  if (line.matchStatus === "ONLINE") {
    line.matchStatus = "UNMATCHED";
    line.statusRank = BANK_MATCH_STATUS_RANK.UNMATCHED;
  }
  await line.save();
  return true;
}

export interface AutoSettleResult {
  settled: number;
  receiptsSettled: number;
  ambiguous: number;
}

/** Run the matcher and claim every decided line. Re-running changes nothing. */
export async function autoSettleOnline(actor: FinanceActor): Promise<AutoSettleResult> {
  const plan = await planOnlineSettlement();
  const byId = new Map(plan.lines.map((l) => [String(l._id), l]));
  let settled = 0;
  let receiptsSettled = 0;
  // Matches come in planning rounds; a later round's answer was reached only because the earlier rounds'
  // receipts left the pool. When a claim fails (guard, reversal rollback, race) the later rounds are NOT
  // claimed on that basis — they stay undecided and the list below is re-planned from fresh data.
  let failedRound = Infinity;
  for (const m of plan.matches) {
    if (m.round > failedRound) break;
    const ok = await claim(byId.get(m.lineId)!, m.receiptIds, m.feeCents, "AUTO");
    if (ok) { settled++; receiptsSettled += m.receiptIds.length; }
    else failedRound = Math.min(failedRound, m.round);
  }
  // The undecided list is what the screen shows: store this run's (minus the lines just settled).
  const receipts = await freeReceipts();
  const afterPlan = await planOnlineSettlement();
  await storeAmbiguous(describeAmbiguous(afterPlan, receipts), "ON_DEMAND");
  await writeAudit({
    eventKind: "BANK_STATEMENT_MATCHED",
    actorId: actor.userId,
    actorRole: actor.role,
    targetKind: "BankStatementLine",
    meta: { lines: settled, receipts: receiptsSettled, ambiguous: plan.ambiguous.length },
  });
  return { settled, receiptsSettled, ambiguous: plan.ambiguous.length };
}

async function loadReceipt(postingId: string): Promise<ReceiptDoc> {
  if (!postingId || !isValidObjectId(postingId)) throw new FinanceError("পোস্টিং বৈধ নয় — invalid posting id");
  const r = (await liveReceipts()).find((x) => String(x._id) === postingId);
  if (!r) throw new FinanceError("এটি চালু থাকা সিলেট অনলাইন রশিদ নয় — not a live Sylhet online receipt");
  return r;
}

/** A live receipt no bank line holds, or the refusal. */
export async function assertHandSettleable(postingId: string): Promise<{ date: Date; amount: number; mode: string }> {
  const receipt = await loadReceipt(postingId);
  if ((await holdsByReceipt()).has(postingId)) throw new FinanceError("এই রশিদ ইতিমধ্যে ব্যাংক লাইনে মেলানো — already settled by a bank line");
  if (await OnlineManualSettlement.exists({ postingId: oid(postingId) })) throw new FinanceError("এই রশিদ ইতিমধ্যে হাতে মেলানো — already settled by hand");
  return { date: receipt.date, amount: receipt.amount, mode: "ONLINE" };
}

/** Hand-settle ONE receipt ("reached the bank", with a note). No statement line proves it: the Principal's. */
export async function settleOnlineManual(
  postingId: string,
  note: string,
  actor: FinanceActor,
  approved: { enteredByUserId?: string; changeRequestId?: Types.ObjectId } = {},
): Promise<void> {
  assertPrincipalForChange(actor);
  const clean = (note ?? "").trim().slice(0, 300);
  if (!clean) throw new FinanceError("টীকা লিখুন — a note is required");
  await assertHandSettleable(postingId);
  try {
    await OnlineManualSettlement.create({
      postingId: oid(postingId),
      note: clean,
      settledAt: dhakaDateAtUtcMidnight(new Date()),
      settledByUserId: oid(approved.enteredByUserId ?? actor.userId),
      ...(approved.changeRequestId ? { changeRequestId: approved.changeRequestId } : {}),
    });
  } catch (e) {
    if (isDuplicateKey(e)) throw new FinanceError("এই রশিদ ইতিমধ্যে হাতে মেলানো — already settled by hand");
    throw e;
  }
  // The other writer (a bank-line claim) may have landed in between: the bank line wins, the manual row goes.
  if ((await holdsByReceipt()).has(postingId)) {
    await OnlineManualSettlement.deleteOne({ postingId: oid(postingId) });
    throw new FinanceError("এই রশিদ এইমাত্র ব্যাংক লাইনে মেলানো হয়েছে — just settled by a bank line");
  }
  await writeAudit({ eventKind: "BANK_STATEMENT_MATCHED", actorId: actor.userId, actorRole: actor.role, targetId: oid(postingId), targetKind: "FinancePosting", meta: { manual: true, settled: true } });
  fireRefresh();
}

/**
 * Take a receipt back to PENDING. A hand-settled one is just removed; a bank-settled one releases its
 * WHOLE bank line (the line's receipts stand or fall together — the credit no longer adds up otherwise).
 */
export async function unsettleOnline(postingId: string, note: string | null | undefined, actor: FinanceActor): Promise<number> {
  assertPrincipalForChange(actor);
  if (!postingId || !isValidObjectId(postingId)) throw new FinanceError("পোস্টিং বৈধ নয় — invalid posting id");
  let released = 0;
  const man = await OnlineManualSettlement.deleteOne({ postingId: oid(postingId) });
  released += man.deletedCount ?? 0;
  const line = await BankStatementLine.findOne({ onlineReceiptIds: oid(postingId) }).select("_id onlineReceiptIds");
  if (line) {
    const n = line.onlineReceiptIds?.length ?? 0;
    if (await releaseLine(String(line._id))) released += n;
  }
  if (released === 0) throw new FinanceError("এই রশিদ ব্যাংকে আসা হিসেবে চিহ্নিত নয় — it is not marked as settled");
  await writeAudit({ eventKind: "BANK_STATEMENT_MATCHED", actorId: actor.userId, actorRole: actor.role, targetId: oid(postingId), targetKind: "FinancePosting", meta: { settled: false, released, note: (note ?? "").trim().slice(0, 300) || null } });
  fireRefresh();
  return released;
}

/** Manual: settle chosen receipts against one bank credit line (resolves an ambiguous line). Same rules as auto. */
export async function settleOnlineToLine(lineId: string, postingIds: string[], actor: FinanceActor): Promise<IBankStatementLine> {
  if (!lineId || !isValidObjectId(lineId)) throw new FinanceError("লাইন বৈধ নয় — invalid line id");
  const ids = [...new Set(postingIds.filter((x) => x && x.trim()))];
  if (ids.length === 0) throw new FinanceError("অন্তত একটি রশিদ বাছুন — pick at least one receipt");
  for (const id of ids) if (!isValidObjectId(id)) throw new FinanceError("পোস্টিং বৈধ নয় — invalid posting id");
  const line = (await BankStatementLine.findById(lineId)) as LineDoc | null;
  if (!line) throw new FinanceError("লাইন পাওয়া যায়নি — line not found");
  if (!lineIsFree(line, await bridgeIdsOf([line]), { gatewayOnly: false })) {
    throw new FinanceError("এই লাইন অনলাইন পেমেন্টের জন্য ফাঁকা নয় (জমা লাইন, অন্য হিসাবে মেলানো নয়) — the line is not free for online settlement");
  }
  const free = new Map((await freeReceipts()).map((r) => [String(r._id), r]));
  const chosen = ids.map((id) => free.get(id));
  if (chosen.some((c) => !c)) throw new FinanceError("রশিদ ফাঁকা নেই (বাতিল, আগেই মেলানো বা সিলেটের নয়) — a receipt is not open");
  const rs = chosen as ReceiptDoc[];
  if (rs.some((r) => !withinSettleWindow(r.date, line.txnDate))) {
    throw new FinanceError(`রশিদের তারিখ ব্যাংক তারিখের ০–${SETTLE_WINDOW_DAYS} দিন আগে হতে হবে — receipt date must be 0–${SETTLE_WINDOW_DAYS} days before the bank date`);
  }
  const fee = settleFee({ cents: toCents(line.credit) }, rs.map((r) => ({ cents: toCents(r.amount) })), feeTolerance());
  if (fee === null) throw new FinanceError("অঙ্ক মেলে না — রশিদের যোগফল ব্যাংক জমার সমান বা সামান্য (ফি পরিমাণ) বেশি হতে হবে — the receipts must add up to the credit plus at most the gateway fee");
  if (!(await claim(line, ids, fee, "MANUAL"))) throw new FinanceError("এইমাত্র অন্যভাবে মেলানো হয়েছে — just claimed elsewhere");
  await writeAudit({ eventKind: "BANK_STATEMENT_MATCHED", actorId: actor.userId, actorRole: actor.role, targetId: line._id, targetKind: "BankStatementLine", meta: { receipts: ids.length, fee: fee / 100, manual: true } });
  fireRefresh();
  return (await BankStatementLine.findById(lineId))!;
}

/**
 * A receipt was reversed: whatever settled it is released — the whole bank line (its credit no longer
 * adds up), or the hand settlement. The released line is then offered to the matcher again: the receipts
 * that remain may now settle it some other way. Returns how many holds were removed.
 */
export async function releaseOnlineForReversedReceipt(postingId: string): Promise<number> {
  if (!isValidObjectId(postingId)) return 0;
  let n = (await OnlineManualSettlement.deleteOne({ postingId: oid(postingId) })).deletedCount ?? 0;
  const line = await BankStatementLine.findOne({ onlineReceiptIds: oid(postingId) }).select("_id");
  if (line && (await releaseLine(String(line._id)))) {
    n += 1;
    await BankStatementLine.updateOne({ _id: line._id }, [{ $set: { note: { $concat: [{ $ifNull: ["$note", ""] }, { $cond: [{ $gt: [{ $strLenCP: { $ifNull: ["$note", ""] } }, 0] }, " · ", ""] }, "settled receipt was reversed"] } } }]);
    await rematchLine(String(line._id));
  }
  // An online receipt leaving the pool (settled or not) changes what the matcher can decide.
  if (n > 0 || (await FinancePosting.exists({ _id: oid(postingId), mode: "ONLINE" }))) fireRefresh();
  return n;
}

/** Offer ONE (just released) line to the matcher again; claims it only when the whole plan is decided for it. */
async function rematchLine(lineId: string): Promise<boolean> {
  const plan = await planOnlineSettlement();
  const m = plan.matches.find((x) => x.lineId === lineId);
  const l = plan.lines.find((x) => String(x._id) === lineId);
  if (!m || !l) return false;
  return claim(l, m.receiptIds, m.feeCents, "AUTO");
}

export async function monthSettleScope(month: string) {
  const { from, to } = monthRange(month);
  const rows = (await allRows()).filter((r) => r.date >= from && r.date <= to);
  const before = rows.filter((r) => r.state === "BEFORE_STATEMENTS");
  return {
    before,
    pendingCount: rows.filter((r) => r.state === "PENDING").length,
    hasStatementLines: !!(await BankStatementLine.exists({ txnDate: { $gte: from, $lte: to } })),
  };
}
/**
 * "Settle a month by hand": the month's BEFORE_STATEMENTS receipts (those older than any uploaded statement
 * — nothing to match against) are marked reached-the-bank with ONE note and ONE batch id. REFUSED when the
 * month has a PENDING receipt or has statement lines: that money can be matched, so it must not be waved
 * through. One audit row. The batch can be undone as a whole (undoOnlineMonthSettle). Returns the count.
 */
export async function settleOnlineMonthManual(
  month: string,
  note: string,
  actor: FinanceActor,
  /** Set by an approval: who asked, the batch id (the request's) and the receipts that were shown. */
  approved: { enteredByUserId?: string; batchId?: Types.ObjectId; only?: string[] } = {},
): Promise<number> {
  assertPrincipalForChange(actor);
  const clean = (note ?? "").trim().slice(0, 300);
  if (!clean) throw new FinanceError("টীকা লিখুন — a note is required");
  const sc = await monthSettleScope(month);
  if (sc.hasStatementLines) throw new FinanceError("এই মাসের ব্যাংক স্টেটমেন্ট আছে — মিলিয়ে নিন, হাতে একসাথে নয় — this month has statement lines; match them instead");
  if (sc.pendingCount > 0) throw new FinanceError(`এই মাসে ${sc.pendingCount}টি অপেক্ষমাণ রশিদ আছে — আগে সেগুলো মেলান — this month still has ${sc.pendingCount} pending receipt(s)`);
  const batchId = approved.batchId ?? new Types.ObjectId();
  const only = approved.only ? new Set(approved.only) : null;
  const settledAt = dhakaDateAtUtcMidnight(new Date());
  const made: string[] = [];
  for (const r of sc.before) {
    if (only && !only.has(r.postingId)) continue;
    try {
      await OnlineManualSettlement.create({ postingId: oid(r.postingId), note: clean, settledAt, settledByUserId: oid(approved.enteredByUserId ?? actor.userId), batchId, month });
      made.push(r.postingId);
    } catch (e) {
      if (isDuplicateKey(e)) continue;
      throw e;
    }
  }
  // a bank-line claim that landed in between wins (same rule as the single hand settle) — ONE query for the month
  let marked = made.length;
  if (made.length) {
    const held = await BankStatementLine.find({ onlineReceiptIds: { $in: made.map(oid) } }).select("onlineReceiptIds").lean<Array<{ onlineReceiptIds: Types.ObjectId[] }>>();
    const heldIds = new Set(held.flatMap((l) => l.onlineReceiptIds.map(String)));
    const lost = made.filter((id) => heldIds.has(id));
    if (lost.length) {
      await OnlineManualSettlement.deleteMany({ postingId: { $in: lost.map(oid) }, batchId });
      marked -= lost.length;
    }
  }
  await writeAudit({ eventKind: "BANK_STATEMENT_MATCHED", actorId: actor.userId, actorRole: actor.role, targetId: batchId, targetKind: "OnlineManualSettlement", meta: { manual: true, settled: true, month, receipts: marked, batchId: String(batchId), note: clean } });
  fireRefresh();
  return marked;
}

export interface MonthSettleBatch {
  batchId: string;
  month: string;
  note: string;
  settledAt: Date;
  count: number;
}

/** Month settles that can still be undone (newest first). */
export async function monthSettleBatches(month?: string | null): Promise<MonthSettleBatch[]> {
  const rows = await OnlineManualSettlement.aggregate<{ _id: Types.ObjectId; note: string; settledAt: Date; count: number; first: Types.ObjectId; month?: string | null }>([
    { $match: month ? { batchId: { $ne: null }, month } : { batchId: { $ne: null } } },
    { $group: { _id: "$batchId", note: { $first: "$note" }, settledAt: { $first: "$settledAt" }, count: { $sum: 1 }, first: { $first: "$postingId" }, month: { $first: "$month" } } },
    { $sort: { settledAt: -1, _id: -1 } },
    { $limit: 100 },
  ]);
  const posts = await FinancePosting.find({ _id: { $in: rows.map((r) => r.first) } }).select("date").lean<Array<{ _id: Types.ObjectId; date: Date }>>();
  const dateOf = new Map(posts.map((p) => [String(p._id), p.date]));
  const out = rows.map((r) => ({ batchId: String(r._id), month: r.month ?? (dateOf.get(String(r.first)) ? dhakaDayKey(dateOf.get(String(r.first))!).slice(0, 7) : ""), note: r.note, settledAt: r.settledAt, count: r.count }));
  return out;
}

/** Undo a month settle as a whole: its receipts go back to BEFORE_STATEMENTS / PENDING. Audited. Returns how many. */
export async function undoOnlineMonthSettle(batchId: string, actor: FinanceActor): Promise<number> {
  assertPrincipalForChange(actor);
  if (!batchId || !isValidObjectId(batchId)) throw new FinanceError("ব্যাচ বৈধ নয় — invalid batch id");
  const res = await OnlineManualSettlement.deleteMany({ batchId: oid(batchId) });
  const n = res.deletedCount ?? 0;
  if (n === 0) throw new FinanceError("এই মাসিক নিষ্পত্তি পাওয়া যায়নি বা আগেই ফেরানো — that month settle was not found or is already undone");
  await writeAudit({ eventKind: "BANK_STATEMENT_MATCHED", actorId: actor.userId, actorRole: actor.role, targetId: oid(batchId), targetKind: "OnlineManualSettlement", meta: { manual: true, settled: false, undoMonthSettle: true, batchId, receipts: n } });
  fireRefresh();
  return n;
}
