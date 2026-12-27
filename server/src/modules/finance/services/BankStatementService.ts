/**
 * BankStatementService (finance adoption S2) — the bank's own statement inside the app:
 * upload (dry run → apply), auto-match to BANK postings, manual match / claimed-by /
 * Eximus receipt no / ignore, and the statement's closing balance for a date (which the
 * daily reconciliation takes automatically).
 *
 * Statement lines are never edited or deleted — only their match fields move. Identity/
 * operational plane; NO corpus path (ADR-005).
 */
import { Types, isValidObjectId } from "mongoose";
import {
  BankStatementLine,
  BANK_MATCH_STATUS_RANK,
  type IBankStatementLine,
  type BankMatchStatus,
} from "../models/BankStatementLine";
import { FinancePosting } from "../models/FinancePosting";
import { FinanceError, type FinanceActor } from "./FinanceLedgerService";
import { parseStatementFile, StatementParseError, statementLineKey, type ParsedStatementLine } from "../bankStatementParse";
import {
  autoMatch,
  bankCandidates,
  canMatchLine,
  lineCents,
  MATCH_WINDOW_DAYS,
  type BankCandidate,
  type MatchPosting,
} from "../bankStatementMatch";
import { isOnlineBridge, isGatewayLine } from "../onlineSettleMatch";
import { assertPrincipalForChange, STALE_REQUEST } from "./undoGuard";
import { writeAudit } from "../../platform/services/AuditService";
import { queryPage, type Page, type PageArgs } from "../../../lib/paging";

const DAY_MS = 86_400_000;
const MAX_FILE_BYTES = 8 * 1024 * 1024;

const dateKeyOf = (d: Date) => d.toISOString().slice(0, 10);

export interface StatementPreview {
  filename: string;
  totalRows: number;
  newRows: number;
  duplicateRows: number;
  skippedRows: number;
  fromDate: string | null;
  toDate: string | null;
  /** The statement's B/F opening balance (null if the file has none). */
  openingBalance: number | null;
  totalDebit: number;
  totalCredit: number;
  /** How many of the NEW lines the auto-matcher would pair right now. */
  wouldAutoMatch: number;
}

export interface StatementImportResult extends StatementPreview {
  batchId: string;
  inserted: number;
  autoMatched: number;
}

async function readFile(fileBase64: string): Promise<ParsedStatementLine[] & { skipped?: number; openingBalance?: number | null }> {
  const buf = Buffer.from(fileBase64, "base64");
  if (buf.length === 0) throw new FinanceError("ফাইল খালি — the file is empty");
  if (buf.length > MAX_FILE_BYTES) throw new FinanceError("ফাইল অনেক বড় — the file is too large");
  try {
    const parsed = await parseStatementFile(buf);
    if (parsed.lines.length === 0) throw new FinanceError("ফাইলে কোনো লেনদেন পাওয়া যায়নি — no transactions found in the file");
    return Object.assign(parsed.lines, { skipped: parsed.skipped.length, openingBalance: parsed.openingBalance });
  } catch (e) {
    if (e instanceof StatementParseError) throw new FinanceError(e.message);
    if (e instanceof FinanceError) throw e;
    throw new FinanceError("ফাইল পড়া যায়নি — the file could not be read (.xlsx or .csv expected)");
  }
}

/** Existing lines' keys among the file's dates, so new vs duplicate can be told apart. */
async function splitNewAndDuplicate(lines: ParsedStatementLine[]) {
  const seen = new Set<string>();
  const fresh: ParsedStatementLine[] = [];
  let dup = 0;
  const dates = lines.map((l) => l.txnDate.getTime());
  const existing = await BankStatementLine.find({
    txnDate: { $gte: new Date(Math.min(...dates)), $lte: new Date(Math.max(...dates)) },
  })
    .select("txnDate instrumentNo debit credit balance occurrence")
    .lean<Array<Pick<IBankStatementLine, "txnDate" | "instrumentNo" | "debit" | "credit" | "balance" | "occurrence">>>();
  // Occurrence-based: the 2nd identical line of a day is a genuine repeat, not a duplicate;
  // a re-upload of the same / an overlapping period maps every line onto its stored twin.
  const have = new Set(existing.map((e) => statementLineKey({ ...e, occurrence: e.occurrence ?? 0 })));
  for (const l of lines) {
    const k = statementLineKey(l);
    if (have.has(k) || seen.has(k)) { dup++; continue; }
    seen.add(k);
    fresh.push(l);
  }
  return { fresh, dup };
}

type PostingRow = MatchPosting & { _id: Types.ObjectId };

/**
 * BANK-moving postings near [from, to] that are still free: not claimed by any statement line
 * (looked up by posting id — NO date filter, a claim never expires), not a reversal, and not
 * reversed by another posting.
 */
async function openCandidates(from: Date, to: Date, excludeLineIds: string[] = []): Promise<BankCandidate[]> {
  const lo = new Date(from.getTime() - (MATCH_WINDOW_DAYS + 1) * DAY_MS);
  const hi = new Date(to.getTime() + (MATCH_WINDOW_DAYS + 2) * DAY_MS);
  const rows = await FinancePosting.find({ date: { $gte: lo, $lte: hi } }).lean<Array<Record<string, unknown>>>();
  const postings: PostingRow[] = rows
    .filter((r) => !r.reversesPostingId) // a reversal itself never matches a bank line
    .map((r) => ({
      ...(r as unknown as PostingRow),
      id: String(r._id),
      voucherNo: ((r.source as { voucherNo?: string } | undefined)?.voucherNo ?? null),
    }));
  const cands = bankCandidates(postings);
  if (cands.length === 0) return [];
  const ids = cands.map((c) => c.id);
  const [reversers, claimed] = await Promise.all([
    FinancePosting.find({ reversesPostingId: { $in: ids } }).select("reversesPostingId").lean<Array<{ reversesPostingId: Types.ObjectId }>>(),
    BankStatementLine.find({ matchedPostingIds: { $in: ids } })
      .select("matchedPostingIds")
      .lean<Array<{ _id: Types.ObjectId; matchedPostingIds: Types.ObjectId[] }>>(),
  ]);
  const gone = new Set<string>(reversers.map((r) => String(r.reversesPostingId)));
  for (const c of claimed) {
    if (excludeLineIds.includes(String(c._id))) continue;
    c.matchedPostingIds.forEach((id) => gone.add(String(id)));
  }
  return cands.filter((c) => !gone.has(c.id));
}

/** Dry run: what the upload would do. Writes nothing. */
export async function previewStatementImport(fileBase64: string, filename: string): Promise<StatementPreview> {
  const lines = await readFile(fileBase64);
  const { fresh, dup } = await splitNewAndDuplicate(lines);
  const times = lines.map((l) => l.txnDate.getTime());
  let wouldAutoMatch = 0;
  if (fresh.length > 0) {
    const cands = await openCandidates(new Date(Math.min(...times)), new Date(Math.max(...times)));
    wouldAutoMatch = autoMatch(
      fresh.map((l, i) => ({ id: String(i), txnDate: l.txnDate, debit: l.debit, credit: l.credit, particulars: l.particulars, instrumentNo: l.instrumentNo })),
      cands,
    ).length;
  }
  return {
    filename,
    totalRows: lines.length,
    newRows: fresh.length,
    duplicateRows: dup,
    skippedRows: lines.skipped ?? 0,
    fromDate: dateKeyOf(new Date(Math.min(...times))),
    toDate: dateKeyOf(new Date(Math.max(...times))),
    openingBalance: lines.openingBalance ?? null,
    totalDebit: Math.round(lines.reduce((s, l) => s + l.debit, 0) * 100) / 100,
    totalCredit: Math.round(lines.reduce((s, l) => s + l.credit, 0) * 100) / 100,
    wouldAutoMatch,
  };
}

/** Apply: insert the new lines (a re-upload adds nothing twice), then auto-match them. */
export async function applyStatementImport(
  fileBase64: string,
  filename: string,
  actor: FinanceActor,
): Promise<StatementImportResult> {
  const preview = await previewStatementImport(fileBase64, filename);
  const lines = await readFile(fileBase64);
  const { fresh } = await splitNewAndDuplicate(lines);
  const batchId = new Types.ObjectId().toHexString();
  const importedAt = new Date();
  let inserted = 0;
  if (fresh.length > 0) {
    try {
      const res = await BankStatementLine.insertMany(
        fresh.map((l) => ({
          ...l,
          importBatch: batchId,
          importedAt,
          matchStatus: "UNMATCHED",
          statusRank: BANK_MATCH_STATUS_RANK.UNMATCHED,
          enteredByUserId: actor.userId,
        })),
        { ordered: false },
      );
      inserted = res.length;
    } catch (e) {
      // A concurrent upload may have won some rows (unique index): count what landed.
      const err = e as { insertedDocs?: unknown[]; writeErrors?: unknown[] };
      if (!err.writeErrors) throw e;
      inserted = err.insertedDocs?.length ?? 0;
    }
  }
  const times = lines.map((l) => l.txnDate.getTime());
  const autoMatched = await autoMatchRange(new Date(Math.min(...times)), new Date(Math.max(...times)));
  await writeAudit({
    eventKind: "BANK_STATEMENT_IMPORTED",
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: new Types.ObjectId(batchId),
    targetKind: "BankStatementLine",
    meta: { filename, inserted, duplicates: preview.duplicateRows, autoMatched },
  });
  return { ...preview, batchId, inserted, autoMatched };
}

/** S3's lines: already settling online receipts, or gateway money by their particulars — only the bridge transfer may take them. */
const isBridgeOnlyLine = (l: { matchStatus: string; particulars?: string | null; onlineReceiptIds?: unknown[] | null; credit?: number; debit?: number }) =>
  l.matchStatus === "ONLINE" ||
  (l.onlineReceiptIds?.length ?? 0) > 0 ||
  // the gateway pattern marks CREDIT lines only — a debit (e.g. paying a gateway's SMS bill) is ordinary S2 business
  ((l.credit ?? 0) > 0 && !((l.debit ?? 0) > 0) && isGatewayLine(l.particulars));

/**
 * Auto-match the UNMATCHED lines dated in [from, to]; returns how many were paired.
 * Unmatched lines up to 3 days either side are loaded too — as RIVALS only: a line just past the
 * edge could take the same posting, so the ambiguity check must see it. Matches are written only
 * for lines inside [from, to].
 */
export async function autoMatchRange(from: Date, to: Date): Promise<number> {
  const pad = MATCH_WINDOW_DAYS * DAY_MS;
  // S3: lines that settle online receipts (ONLINE) and gateway-money lines (particulars match the gateway
  // pattern) are loaded/treated as bridge-only — as rivals, and writable ONLY for the ONLINE→BANK bridge
  // transfer; a plain deposit posting never takes them (S3 settles those receipts).
  const all = await BankStatementLine.find({
    matchStatus: { $in: ["UNMATCHED", "ONLINE"] },
    txnDate: { $gte: new Date(from.getTime() - pad), $lte: new Date(to.getTime() + pad) },
  }).sort({ txnDate: 1, rowNo: 1 });
  const inRange = (l: { txnDate: Date }) => l.txnDate >= from && l.txnDate <= to;
  if (!all.some(inRange)) return 0;
  const cands = await openCandidates(new Date(from.getTime() - pad), new Date(to.getTime() + pad));
  const results = autoMatch(
    all.map((l) => ({
      id: String(l._id),
      txnDate: l.txnDate,
      debit: l.debit,
      credit: l.credit,
      particulars: l.particulars,
      instrumentNo: l.instrumentNo,
      eximusReceiptNo: l.eximusReceiptNo,
      bridgeOnly: isBridgeOnlyLine(l),
    })),
    cands,
  );
  const statusOf = new Map(all.map((l) => [String(l._id), l.matchStatus]));
  const bridgeOnlyIds = new Set(all.filter(isBridgeOnlyLine).map((l) => String(l._id)));
  const writable = new Set(all.filter(inRange).map((l) => String(l._id)));
  let n = 0;
  for (const r of results) {
    if (!writable.has(r.lineId)) continue; // a rival outside the range: seen, never written
    const res = await claimLine(r.lineId, r.postingIds, "AUTO", { matchStatus: statusOf.get(r.lineId) ?? "UNMATCHED" }, bridgeOnlyIds.has(r.lineId));
    if (res) n++;
  }
  return n;
}

/**
 * A matched posting was reversed: the line(s) holding it go back to UNMATCHED (every posting is
 * released — the line no longer adds up) with a note, so the accountant re-matches them.
 * IGNORED lines hold no postings and are untouched. Returns how many lines were released.
 */
export async function releaseLinesForReversedPosting(postingId: string): Promise<number> {
  const lines = await BankStatementLine.find({ matchedPostingIds: new Types.ObjectId(postingId), matchStatus: { $in: ["AUTO", "MANUAL"] } });
  for (const l of lines) {
    l.matchedPostingIds = [];
    // S3: the bridge transfer fell, but the money is still on the statement — a line that settles online
    // receipts keeps them and goes back to ONLINE; any other line goes back to UNMATCHED.
    l.matchStatus = (l.onlineReceiptIds?.length ?? 0) > 0 ? "ONLINE" : "UNMATCHED";
    l.statusRank = BANK_MATCH_STATUS_RANK[l.matchStatus];
    l.note = [l.note, REVERSED_NOTE].filter(Boolean).join(" · ");
    await l.save();
  }
  return lines.length;
}

export const REVERSED_NOTE = "matched entry was reversed";

const isDuplicateKey = (e: unknown) => (e as { code?: number } | null)?.code === 11000;

/**
 * Atomic claim: the unique partial index on `matchedPostingIds` means a posting can sit on one
 * line only — the write fails (returns false) if another line got there first. `guard` makes the
 * write conditional on the line's own state.
 */
async function claimLine(
  lineId: string,
  postingIds: string[],
  status: "AUTO" | "MANUAL",
  guard: Record<string, unknown>,
  /** Every posting is the ONLINE→BANK bridge: only then may a line that settles online receipts be claimed. */
  bridgeOnly = false,
): Promise<boolean> {
  try {
    const res = await BankStatementLine.updateOne(
      // A plain (non-bridge) posting never lands on a line S3 holds — even if S3 claimed it after we read it.
      { _id: lineId, ...guard, ...(bridgeOnly ? {} : { "onlineReceiptIds.0": { $exists: false } }) },
      { $set: { matchedPostingIds: postingIds.map((id) => new Types.ObjectId(id)), matchStatus: status, statusRank: BANK_MATCH_STATUS_RANK[status] } },
    );
    return res.matchedCount === 1;
  } catch (e) {
    if (isDuplicateKey(e)) return false;
    throw e;
  }
}

/** Re-run the auto-match over a month (postings are entered after the upload, day by day). */
export async function autoMatchMonth(month: string, actor: FinanceActor): Promise<number> {
  const { from, to } = monthRange(month);
  const n = await autoMatchRange(from, to);
  await writeAudit({
    eventKind: "BANK_STATEMENT_MATCHED",
    actorId: actor.userId,
    actorRole: actor.role,
    targetKind: "BankStatementLine",
    meta: { month, autoMatched: n },
  });
  return n;
}

export function monthRange(month: string): { from: Date; to: Date } {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m || +m[2] < 1 || +m[2] > 12) throw new FinanceError(`মাস বৈধ নয়: ${month}`);
  const from = new Date(Date.UTC(+m[1], +m[2] - 1, 1));
  const to = new Date(Date.UTC(+m[1], +m[2], 0, 23, 59, 59, 999));
  return { from, to };
}

export interface StatementListArgs extends PageArgs {
  month?: string | null;
  status?: string | null;
}

export async function statementLinesPage(args: StatementListArgs): Promise<Page<IBankStatementLine>> {
  const filter: Record<string, unknown> = {};
  if (args.month) {
    const { from, to } = monthRange(args.month);
    filter.txnDate = { $gte: from, $lte: to };
  }
  if (args.status) {
    if (!(args.status in BANK_MATCH_STATUS_RANK)) throw new FinanceError(`অবস্থা বৈধ নয়: ${args.status}`);
    filter.matchStatus = args.status;
  }
  // Unmatched first (what needs the accountant), then newest day first, bank order inside a day.
  return queryPage(BankStatementLine, filter, { statusRank: 1, txnDate: -1, rowNo: -1, _id: -1 }, args, (d) => d as IBankStatementLine[]);
}

export interface StatementSummary {
  month: string;
  total: number;
  unmatched: number;
  auto: number;
  manual: number;
  ignored: number;
  /** S3: lines that settled online receipts (no BANK posting). */
  online: number;
  totalDebit: number;
  totalCredit: number;
}

export async function statementSummary(month: string): Promise<StatementSummary> {
  const { from, to } = monthRange(month);
  const rows = await BankStatementLine.find({ txnDate: { $gte: from, $lte: to } })
    .select("matchStatus debit credit")
    .lean<Array<{ matchStatus: BankMatchStatus; debit: number; credit: number }>>();
  const count = (s: BankMatchStatus) => rows.filter((r) => r.matchStatus === s).length;
  const sum = (k: "debit" | "credit") => Math.round(rows.reduce((a, r) => a + r[k], 0) * 100) / 100;
  return {
    month,
    total: rows.length,
    unmatched: count("UNMATCHED"),
    auto: count("AUTO"),
    manual: count("MANUAL"),
    ignored: count("IGNORED"),
    online: count("ONLINE"),
    totalDebit: sum("debit"),
    totalCredit: sum("credit"),
  };
}

export interface PostingCandidateRow {
  id: string;
  date: Date;
  kind: string;
  /** Signed effect on the BANK ledger. */
  amount: number;
  note: string | null;
  voucherNo: string | null;
}

/** Open BANK postings near a line — what the accountant picks from for a manual match. */
export async function candidatePostingsForLine(lineId: string): Promise<PostingCandidateRow[]> {
  const line = await loadLine(lineId);
  const cands = (await openCandidates(line.txnDate, line.txnDate, [lineId])).filter((c) => canMatchLine(c, line));
  if (cands.length === 0) return [];
  const rows = await FinancePosting.find({ _id: { $in: cands.map((c) => c.id) } }).lean<Array<Record<string, unknown>>>();
  const byId = new Map(rows.map((r) => [String(r._id), r]));
  return cands.map((c) => {
    const r = byId.get(c.id) ?? {};
    return {
      id: c.id,
      date: c.date,
      kind: String(r.kind ?? ""),
      amount: c.cents / 100,
      note: (r.note as string | null | undefined) ?? null,
      voucherNo: c.voucherNo || null,
    };
  });
}

async function loadLine(lineId: string) {
  if (!lineId || !isValidObjectId(lineId)) throw new FinanceError("লাইন বৈধ নয় — invalid line id");
  const line = await BankStatementLine.findById(lineId);
  if (!line) throw new FinanceError("লাইন পাওয়া যায়নি — line not found");
  return line;
}

/** What a line holds (compared when a change to it is approved). */
export function lineState(line: Pick<IBankStatementLine, "matchStatus" | "matchedPostingIds" | "onlineReceiptIds">): string {
  return JSON.stringify([line.matchStatus, (line.matchedPostingIds ?? []).map(String).sort(), (line.onlineReceiptIds ?? []).map(String).sort()]);
}

/** Write filter: the line's match fields are still the ones that were read (old lines may lack the arrays). */
function unchanged(line: Pick<IBankStatementLine, "matchStatus" | "matchedPostingIds" | "onlineReceiptIds">): Record<string, unknown> {
  const held = (key: string, ids: readonly Types.ObjectId[] | undefined) =>
    ids?.length ? { [key]: [...ids] } : { [`${key}.0`]: { $exists: false } };
  return { matchStatus: line.matchStatus, ...held("matchedPostingIds", line.matchedPostingIds), ...held("onlineReceiptIds", line.onlineReceiptIds) };
}

/** Save the match fields only if nobody moved the line since `filter` was taken. */
async function writeMatch(filter: Record<string, unknown>, line: IBankStatementLine & { _id: unknown }): Promise<void> {
  const res = await BankStatementLine.updateOne(
    { _id: line._id, ...filter },
    { $set: { matchedPostingIds: [...line.matchedPostingIds], matchStatus: line.matchStatus, statusRank: line.statusRank } },
  );
  if (res.matchedCount !== 1) throw new FinanceError(STALE_REQUEST);
}

export const sameIds = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.map(String).sort().join() === b.map(String).sort().join();

/** May these postings be matched to this line? Returns whether they are all the ONLINE→BANK bridge. */
export async function checkMatch(line: IBankStatementLine, ids: string[]): Promise<boolean> {
  for (const id of ids) if (!isValidObjectId(id)) throw new FinanceError("পোস্টিং বৈধ নয় — invalid posting id");
  if (ids.length === 0) return false;
  const lineId = String(line._id);
  const cands = await openCandidates(line.txnDate, line.txnDate, [lineId]);
  const open = new Map(cands.map((c) => [c.id, c]));
  if (ids.some((id) => !open.has(id))) {
    throw new FinanceError("এই পোস্টিং ব্যাংক লেজারে নেই, অন্য লাইনে মেলানো বা বাতিল — a posting is not an open BANK posting");
  }
  // Direction (deposit ↔ money IN, withdrawal ↔ money OUT) and date (±3 days, same rule as the auto-match).
  const rows = await FinancePosting.find({ _id: { $in: ids } }).select("kind mode toLedger").lean<Array<{ kind: string; mode: string; toLedger?: string | null }>>();
  const allBridge = rows.length === ids.length && rows.every(isOnlineBridge);
  // S3: a line that settles online receipts (or is gateway money) takes a BANK posting only as the ONLINE→BANK bridge.
  if (isBridgeOnlyLine(line) && !allBridge) {
    throw new FinanceError("এই লাইন অনলাইন পেমেন্টের (গেটওয়ে) টাকা — শুধু অনলাইন→ব্যাংক ট্রান্সফার মেলানো যায়; রশিদ মেলাতে ‘অনলাইন পেমেন্ট’ পর্দা ব্যবহার করুন — this line is online-gateway money (or settles online receipts); only an ONLINE→BANK transfer can be matched to it");
  }
  if (ids.some((id) => !canMatchLine(open.get(id)!, line))) {
    throw new FinanceError(
      "দিক বা তারিখ মেলে না (জমা ↔ ব্যাংকে ঢোকা, উত্তোলন ↔ বের হওয়া; তারিখ ±৩ দিন) — direction or date does not fit this line (±3 days)",
    );
  }
  return allBridge;
}

/** Manual match: the chosen BANK postings (empty list = clear the match → UNMATCHED). A first match is
 *  free; removing or replacing one is the Principal's. */
export async function setManualMatch(
  lineId: string,
  postingIds: string[],
  actor: FinanceActor,
  /** `lineState` of the line as the approval request saw it. */
  expected?: string,
): Promise<IBankStatementLine> {
  const line = await loadLine(lineId);
  if (expected !== undefined && lineState(line) !== expected) throw new FinanceError(STALE_REQUEST);
  const read = unchanged(line);
  const ids = [...new Set(postingIds.filter((x) => x && x.trim()))];
  const held = (line.matchedPostingIds ?? []).map(String);
  // The same set again (or clearing nothing) changes nothing.
  if (sameIds(held, ids)) return line;
  if (held.length > 0) assertPrincipalForChange(actor);
  const allBridge = await checkMatch(line, ids);
  if (ids.length > 0) {
    // Atomic: the unique index on matchedPostingIds rejects the write if another line already holds
    // one of these postings (two accountants clicking at once, or an upload landing in between).
    // The line must still be as it was read (two sent at once would replace one another).
    const won = await claimLine(lineId, ids, "MANUAL", read, allBridge);
    if (!won && held.length > 0 && lineState(await loadLine(lineId)) !== lineState(line)) throw new FinanceError(STALE_REQUEST);
    if (!won) throw new FinanceError("এই পোস্টিং এইমাত্র অন্য লাইনে মেলানো হয়েছে — a posting was just claimed by another line");
    line.matchedPostingIds = ids.map((id) => new Types.ObjectId(id));
    line.matchStatus = "MANUAL";
    line.statusRank = BANK_MATCH_STATUS_RANK.MANUAL;
  } else {
    line.matchedPostingIds = [];
    line.matchStatus = (line.onlineReceiptIds?.length ?? 0) > 0 ? "ONLINE" : "UNMATCHED";
    line.statusRank = BANK_MATCH_STATUS_RANK[line.matchStatus];
    await writeMatch(read, line);
  }
  await writeAudit({
    eventKind: "BANK_STATEMENT_MATCHED",
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: line._id,
    targetKind: "BankStatementLine",
    meta: { postings: ids.length, status: line.matchStatus },
  });
  return line;
}

export interface LineNotesInput {
  claimedBy?: string | null;
  eximusReceiptNo?: string | null;
  note?: string | null;
}

/** Set the free-text fields (undefined = leave, "" = clear). */
export async function setLineNotes(lineId: string, input: LineNotesInput, actor: FinanceActor): Promise<IBankStatementLine> {
  const line = await loadLine(lineId);
  const clean = (v: string) => v.trim().slice(0, 300) || null;
  if (input.claimedBy !== undefined && input.claimedBy !== null) line.claimedBy = clean(input.claimedBy);
  if (input.eximusReceiptNo !== undefined && input.eximusReceiptNo !== null) line.eximusReceiptNo = clean(input.eximusReceiptNo);
  if (input.note !== undefined && input.note !== null) line.note = clean(input.note);
  await line.save();
  await writeAudit({
    eventKind: "BANK_STATEMENT_MATCHED",
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: line._id,
    targetKind: "BankStatementLine",
    meta: { notes: true },
  });
  return line;
}

/** Ignore a line (e.g. bank charges the books don't carry) or bring it back. */
export async function setLineIgnored(
  lineId: string,
  ignored: boolean,
  actor: FinanceActor,
  expected?: string,
): Promise<IBankStatementLine> {
  const line = await loadLine(lineId);
  if (expected !== undefined && lineState(line) !== expected) throw new FinanceError(STALE_REQUEST);
  const read = unchanged(line);
  if (ignored) {
    if ((line.onlineReceiptIds?.length ?? 0) > 0) {
      throw new FinanceError("এই লাইন অনলাইন পেমেন্ট মেলানো — আগে মিল তুলে নিন — it settles online receipts; release them first");
    }
    if (line.matchStatus !== "IGNORED") assertPrincipalForChange(actor);
    line.matchedPostingIds = [];
    line.matchStatus = "IGNORED";
  } else if (line.matchStatus === "IGNORED") {
    line.matchStatus = "UNMATCHED";
  }
  line.statusRank = BANK_MATCH_STATUS_RANK[line.matchStatus];
  await writeMatch(read, line);
  await writeAudit({
    eventKind: "BANK_STATEMENT_MATCHED",
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: line._id,
    targetKind: "BankStatementLine",
    meta: { status: line.matchStatus },
  });
  return line;
}

export interface StatementBalance {
  balance: number;
  /** STATEMENT = a line dated that very day; STATEMENT_CARRIED = last line of an EARLIER day. */
  source: "STATEMENT" | "STATEMENT_CARRIED";
  /** YYYY-MM-DD of the line the figure was read from. */
  lineDate: string;
}

/**
 * The statement's balance at the end of a day = the printed balance of the LAST line on or
 * before that day. A day with no line of its own carries the previous line's closing forward
 * ONLY when an upload covers the day — a LATER-dated line exists (the statement ran past it;
 * the file's to-date is its last line's date, so that is the whole of "inside an uploaded
 * period"). A day after the newest line is NOT covered → null, so the "upload the statement"
 * message fires instead of a stale figure. Within a day the latest upload / highest row wins.
 * null = no line on or before the date, or the day is past the uploaded periods.
 */
export async function statementBalanceForDate(dateKey: string): Promise<StatementBalance | null> {
  const end = new Date(`${dateKey}T23:59:59.999Z`);
  if (Number.isNaN(end.getTime())) throw new FinanceError(`তারিখ বৈধ নয়: ${dateKey}`);
  const last = await BankStatementLine.findOne({ txnDate: { $lte: end } }).sort({ txnDate: -1, importedAt: -1, rowNo: -1 });
  if (!last) return null;
  const lineDate = dateKeyOf(last.txnDate);
  if (lineDate === dateKey) return { balance: last.balance, source: "STATEMENT", lineDate };
  const covered = await BankStatementLine.exists({ txnDate: { $gt: end } });
  if (!covered) return null;
  return { balance: last.balance, source: "STATEMENT_CARRIED", lineDate };
}
