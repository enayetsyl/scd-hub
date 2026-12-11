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
 * Identity/operational plane; no corpus path (ADR-005).
 */
import { Types, isValidObjectId } from "mongoose";
import { EXIMUS_DEFAULT_BRANCH } from "@scd/shared";
import { BankStatementLine, BANK_MATCH_STATUS_RANK, type IBankStatementLine } from "../models/BankStatementLine";
import { FinancePosting } from "../models/FinancePosting";
import { OnlineManualSettlement } from "../models/OnlineManualSettlement";
import { Student } from "../../foundation/models/Student";
import { FinanceError, type FinanceActor } from "./FinanceLedgerService";
import {
  planSettlement,
  settleFee,
  withinSettleWindow,
  isOnlineBridge,
  DEFAULT_FEE_TOLERANCE,
  SETTLE_WINDOW_DAYS,
  type FeeTolerance,
  type SettlePlan,
} from "../onlineSettleMatch";
import { monthRange } from "./BankStatementService";
import { writeAudit } from "../../platform/services/AuditService";
import { pageOf, type Page, type PageArgs } from "../../../lib/paging";

export type OnlineState = "PENDING" | "SETTLED" | "SETTLED_MANUAL";
export const ONLINE_STATES: readonly OnlineState[] = ["PENDING", "SETTLED", "SETTLED_MANUAL"];

const DAY_MS = 86_400_000;
const toCents = (n: number) => Math.round(n * 100);
const round2 = (n: number) => Math.round(n * 100) / 100;
const isDuplicateKey = (e: unknown) => (e as { code?: number } | null)?.code === 11000;
const oid = (id: string) => new Types.ObjectId(id);

/** Gateway-fee tolerance: ONLINE_FEE_PCT (default 2) + ONLINE_FEE_ABS in taka (default 0). */
export function feeTolerance(): FeeTolerance {
  const num = (v: string | undefined, dflt: number) => (v != null && v.trim() !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : dflt);
  return {
    pct: num(process.env.ONLINE_FEE_PCT, DEFAULT_FEE_TOLERANCE.pct),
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
}

async function allRows(now: Date = new Date()): Promise<OnlineReceiptRow[]> {
  const [receipts, holds, manual] = await Promise.all([
    liveReceipts(),
    holdsByReceipt(),
    OnlineManualSettlement.find().lean<Array<{ postingId: Types.ObjectId; note: string; settledAt: Date }>>(),
  ]);
  const manualBy = new Map(manual.map((m) => [String(m.postingId), m]));
  return receipts.map((r) => {
    const id = String(r._id);
    const hold = holds.get(id);
    const man = manualBy.get(id);
    const state: OnlineState = hold ? "SETTLED" : man ? "SETTLED_MANUAL" : "PENDING";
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
      ageDays: state === "PENDING" ? Math.max(0, Math.floor((now.getTime() - r.date.getTime()) / DAY_MS)) : null,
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
  // Pending first (what needs action), oldest first; then newest settled.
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
  const oldest = pending.length ? pending.reduce((m, r) => (r.date < m ? r.date : m), pending[0].date) : null;
  return {
    pendingCount: pending.length,
    pendingTotal: round2(pending.reduce((s, r) => s + r.amount, 0)),
    oldestPendingDate: oldest,
    oldestPendingAgeDays: oldest ? Math.max(0, Math.floor((now.getTime() - oldest.getTime()) / DAY_MS)) : null,
    settledCount: settled.length,
    settledTotal: round2(settled.reduce((s, r) => s + r.amount, 0)),
    manualCount: rows.filter((r) => r.state === "SETTLED_MANUAL").length,
  };
}

/** The dashboard figure: "collected online, not yet in the bank" (all months). */
export async function onlineNotInBankTotal(): Promise<number> {
  return (await onlineTotals()).pendingTotal;
}

// --- bank lines that may settle receipts ------------------------------------------------------

type LineDoc = IBankStatementLine & { _id: Types.ObjectId };

/** UNMATCHED, or matched only to ONLINE→BANK bridge transfers; credit line; not already holding receipts. */
async function lineIsFree(line: LineDoc): Promise<boolean> {
  if (!(line.credit > 0) || line.debit > 0) return false;
  if ((line.onlineReceiptIds?.length ?? 0) > 0) return false;
  if (line.matchStatus === "UNMATCHED") return true;
  if (line.matchStatus !== "AUTO" && line.matchStatus !== "MANUAL") return false;
  const ps = await FinancePosting.find({ _id: { $in: line.matchedPostingIds } }).select("kind mode toLedger").lean<Array<{ kind: string; mode: string; toLedger?: string | null }>>();
  return ps.length > 0 && ps.every(isOnlineBridge);
}

async function freeLines(): Promise<LineDoc[]> {
  const cands = await BankStatementLine.find({
    credit: { $gt: 0 },
    "onlineReceiptIds.0": { $exists: false },
    matchStatus: { $in: ["UNMATCHED", "AUTO", "MANUAL"] },
  }).sort({ txnDate: 1, rowNo: 1 });
  const out: LineDoc[] = [];
  for (const l of cands) if (await lineIsFree(l as LineDoc)) out.push(l as LineDoc);
  return out;
}

async function freeReceipts() {
  const [receipts, holds, manual] = await Promise.all([liveReceipts(), holdsByReceipt(), OnlineManualSettlement.find().select("postingId").lean<Array<{ postingId: Types.ObjectId }>>()]);
  const manualIds = new Set(manual.map((m) => String(m.postingId)));
  return receipts.filter((r) => !holds.has(String(r._id)) && !manualIds.has(String(r._id)));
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

/** Lines the matcher refused to guess, with what was in reach (for the accountant to decide). */
export async function ambiguousOnlineLines(): Promise<AmbiguousLine[]> {
  const [plan, receipts] = await Promise.all([planOnlineSettlement(), freeReceipts()]);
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
      { _id: line._id, matchStatus: line.matchStatus, "onlineReceiptIds.0": { $exists: false } },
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
  if (await OnlineManualSettlement.exists({ postingId: { $in: receiptIds.map(oid) } })) {
    await releaseLine(String(line._id));
    return false;
  }
  return true;
}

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
  for (const m of plan.matches) {
    const ok = await claim(byId.get(m.lineId)!, m.receiptIds, m.feeCents, "AUTO");
    if (ok) { settled++; receiptsSettled += m.receiptIds.length; }
  }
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

/** Hand-settle ONE receipt ("reached the bank", with a note). */
export async function settleOnlineManual(postingId: string, note: string, actor: FinanceActor): Promise<void> {
  const clean = (note ?? "").trim().slice(0, 300);
  if (!clean) throw new FinanceError("টীকা লিখুন — a note is required");
  await loadReceipt(postingId);
  if ((await holdsByReceipt()).has(postingId)) throw new FinanceError("এই রশিদ ইতিমধ্যে ব্যাংক লাইনে মেলানো — already settled by a bank line");
  try {
    await OnlineManualSettlement.create({ postingId: oid(postingId), note: clean, settledAt: new Date(), settledByUserId: oid(actor.userId) });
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
}

/**
 * Take a receipt back to PENDING. A hand-settled one is just removed; a bank-settled one releases its
 * WHOLE bank line (the line's receipts stand or fall together — the credit no longer adds up otherwise).
 */
export async function unsettleOnline(postingId: string, note: string | null | undefined, actor: FinanceActor): Promise<number> {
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
  if (!(await lineIsFree(line))) {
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
  return (await BankStatementLine.findById(lineId))!;
}

/**
 * A receipt was reversed: whatever settled it is released — the whole bank line (its credit no longer
 * adds up), or the hand settlement. Returns how many holds were removed.
 */
export async function releaseOnlineForReversedReceipt(postingId: string): Promise<number> {
  if (!isValidObjectId(postingId)) return 0;
  let n = (await OnlineManualSettlement.deleteOne({ postingId: oid(postingId) })).deletedCount ?? 0;
  const line = await BankStatementLine.findOne({ onlineReceiptIds: oid(postingId) }).select("_id");
  if (line && (await releaseLine(String(line._id)))) {
    n += 1;
    await BankStatementLine.updateOne({ _id: line._id }, [{ $set: { note: { $concat: [{ $ifNull: ["$note", ""] }, { $cond: [{ $gt: [{ $strLenCP: { $ifNull: ["$note", ""] } }, 0] }, " · ", ""] }, "settled receipt was reversed"] } } }]);
  }
  return n;
}
