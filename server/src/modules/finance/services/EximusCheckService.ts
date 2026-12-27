/**
 * EximusCheckService (finance adoption S6) — the Eximus PARALLEL CHECK. The accountant types every
 * entry in the app AND in Eximus; this compares the two so he can fix the missing / wrong entry.
 *
 *   checkEximus(file, window)  → per ledger, per day: Eximus day net + closing vs the app's; known
 *       differences (excluded rows, other branches' rows) shown separately; item match (matched /
 *       in Eximus not in the app / in the app not in Eximus / ambiguous / possible typos).
 *       Reuses the S1 parser + head rules. Writes NOTHING.
 *   recordEximusClosings(...)  → the same check, then each active day's Eximus figures are written to the
 *       EximusDayCheck collection (CASH/BANK/ONLINE only), one row per day + ledger, latest upload wins.
 *       It NEVER creates or edits a ReconciliationEntry — that history is the manual/bank flow only.
 *
 * Known differences: difference = app − (Eximus closing − known difference + the opening gap), where the known difference is the
 * excluded rows (Guardian Quran Study) + the other branches' rows. A file's opening balance is one figure for
 * all branches and cannot be split, so any gap between it and the app's opening is shown ONCE as
 * `openingDifference` (worked out at the file's own opening row, whatever the window) and stored on every day row as `openingGap`.
 *
 * "In the app, not in Eximus" is limited by the window: only app items within [from − 1, to + 1] days are
 * compared with the file's rows, so an app item outside the file's period is never listed.
 * Postings are never written. Identity/operational plane; NO corpus path (ADR-005). RBAC is the resolver's.
 */
import mongoose from "mongoose";
import { LEDGER_KINDS, EXIMUS_DEFAULT_BRANCH, mapEximusHead } from "@scd/shared";
import { FinancePosting } from "../models/FinancePosting";
import { QardIouEntry } from "../models/QardIouEntry";
import { FinanceImportBatch } from "../models/FinanceImportBatch";
import { EximusDayCheck } from "../models/EximusDayCheck";
import { Student } from "../../foundation/models/Student";
import { FinanceError, loadDeclarations, openingFor, type FinanceActor } from "./FinanceLedgerService";
import { parseEximusCsv, type EximusRow } from "../eximusParser";
import { parseSidecar, sourceKey } from "../eximusImportPlan";
import { postingEffects } from "../postingMath";
import { qardEntryEffects } from "../qardIouMath";
import { matchItems, eximusDays, dayFigure, round2, type AppItem, type EximusItem, type DayFigure, type MatchResult } from "../eximusCheckMath";
import { writeAudit } from "../../platform/services/AuditService";
import { queryPage, type Page, type PageArgs } from "../../../lib/paging";

const MAX_TEXT_BYTES = 10 * 1024 * 1024;
const MAX_DAYS = 400;
const LIST_CAP = 300;
const RECON_LEDGERS = ["CASH", "BANK", "ONLINE"] as const;
type ReconLedger = (typeof RECON_LEDGERS)[number];

export interface EximusCheckInput {
  csvText: string;
  fileName: string;
  ledger: string;
  branch?: string | null;
  sidecarText?: string | null;
  from?: string | null;
  to?: string | null;
}

export interface CheckEximusItemOut {
  rowNo: number;
  dateKey: string;
  voucherNo: string;
  particulars: string;
  /** Signed: + deposit, − withdrawal. */
  amount: number;
  head: string | null;
  schoolId: string | null;
}
export interface CheckAppItemOut {
  refKind: "POSTING" | "QARD_IOU";
  refId: string;
  dateKey: string;
  /** Signed effect on this ledger. */
  amount: number;
  head: string;
  schoolId: string | null;
  label: string;
}

export interface EximusCheckResult {
  ledger: string;
  branch: string;
  fileName: string;
  from: string;
  to: string;
  file: { rows: number; openingDate: string; openingBalance: number; closing: number | null; chainOk: boolean; breakCount: number; branches: string[] };
  /** The gap at the file's opening row (app balance then − the file's opening figure); shown once, already folded into every day's adjustedClosing / closingDifference. */
  openingDifference: number;
  days: DayFigure[];
  totals: { eximusNet: number; appNet: number; excludedNet: number; otherBranchesNet: number; netDifference: number; daysDiffering: number; activeDays: number };
  counts: { eximusItems: number; matched: number; matchedImported: number; matchedNextDay: number; eximusOnly: number; appOnly: number; ambiguous: number; possibleTypos: number; excludedRows: number; otherBranchRows: number; unmappedHeadRows: number };
  eximusOnly: CheckEximusItemOut[];
  appOnly: CheckAppItemOut[];
  /** A group lists at most 20 rows a side; moreEximus / moreApp count the rest. */
  ambiguous: Array<{ eximus: CheckEximusItemOut[]; app: CheckAppItemOut[]; moreEximus: number; moreApp: number }>;
  possibleTypos: Array<{ eximus: CheckEximusItemOut; app: CheckAppItemOut }>;
  /** True when a list was cut at LIST_CAP (the counts are always complete). */
  truncated: boolean;
  /** CASH/BANK/ONLINE can have their Eximus closing recorded on reconciliation; the Qard/IOU ledgers are compare-only. */
  canRecord: boolean;
}

export interface RecordedSummary {
  batchId: string | null;
  written: number;
  unchanged: number;
  replaced: number;
}

// --- helpers ----------------------------------------------------------------

const isDateKey = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const dayKeyOf = (d: Date): string => new Date(d).toISOString().slice(0, 10);
const addDays = (k: string, n: number): string => new Date(new Date(`${k}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const isControl = (ledger: string): boolean => ledger === "QARD_CONTROL" || ledger === "IOU_CONTROL";

function assertCheckInput(input: EximusCheckInput): void {
  if (!(LEDGER_KINDS as readonly string[]).includes(input.ledger)) throw new FinanceError(`অজানা লেজার: ${input.ledger}`);
  if (!input.csvText || !input.csvText.trim()) throw new FinanceError("CSV ফাইল খালি");
  if (Buffer.byteLength(input.csvText, "utf8") > MAX_TEXT_BYTES) throw new FinanceError("CSV ফাইল ১০ MB-এর বেশি");
  if (input.sidecarText && Buffer.byteLength(input.sidecarText, "utf8") > MAX_TEXT_BYTES) throw new FinanceError("আইডি ফাইল ১০ MB-এর বেশি");
  if (!input.fileName || !input.fileName.trim()) throw new FinanceError("ফাইলের নাম দিন");
  for (const [label, v] of [["from", input.from], ["to", input.to]] as const) {
    if (v && !isDateKey(v)) throw new FinanceError(`${label} must be a real date as YYYY-MM-DD (got "${v}")`);
  }
  if (input.from && input.to && input.from > input.to) throw new FinanceError("from is after to");
}

/** Exam fee is one head, whether it was typed as a student's fee or as other income. */
const sameHead = (key: string): string => (key === "INC:EXAM_FEE" ? "FEE:EXAM_FEE" : key);

/** The comparable head key of an Eximus row; `excluded` rows are a known difference, never compared. */
function eximusKey(row: EximusRow, ledger: string): { excluded: boolean; compare: boolean; key: string | null } {
  if (isControl(ledger)) return { excluded: false, compare: row.deposit !== row.withdrawal, key: "QARD" };
  if ((row.deposit > 0 && row.withdrawal > 0) || (row.deposit === 0 && row.withdrawal === 0) || row.deposit < 0 || row.withdrawal < 0) return { excluded: false, compare: false, key: null };
  const rule = mapEximusHead(row.particulars, row.deposit > 0 ? "IN" : "OUT");
  if (!rule) return { excluded: false, compare: true, key: null };
  switch (rule.kind) {
    case "EXCLUDE":
      return { excluded: true, compare: false, key: null };
    case "SKIP":
      return { excluded: false, compare: true, key: /qard|iou/i.test(rule.prefix) ? "QARD" : "XFER" };
    case "FEE_COLLECTION":
      return { excluded: false, compare: true, key: `FEE:${rule.feeHead ?? "OTHER"}` };
    case "OTHER_INCOME":
      return { excluded: false, compare: true, key: sameHead(`INC:${rule.incomeHead ?? "OTHER"}`) };
    case "EXPENSE":
      return { excluded: false, compare: true, key: `EXP:${rule.expenseHead ?? "OTHER"}` };
    case "TRANSFER":
      return { excluded: false, compare: true, key: "XFER" };
    default:
      return { excluded: false, compare: true, key: null };
  }
}

interface PostingDoc {
  _id: mongoose.Types.ObjectId;
  date: Date;
  kind: string;
  mode: string;
  amount: number;
  note?: string | null;
  studentId?: mongoose.Types.ObjectId | null;
  feeLines?: Array<{ head: string; amount: number }>;
  incomeHead?: string | null;
  expenseHead?: string | null;
  toLedger?: string | null;
  reversesPostingId?: mongoose.Types.ObjectId | null;
  source?: { system?: string; ledger?: string | null; voucherNo?: string | null; lineNo?: number | null; dateKey?: string | null; branch?: string | null; student?: { schoolId: string } | null };
}
interface QardDoc {
  _id: mongoose.Types.ObjectId;
  type: string;
  direction: string;
  amount: number;
  date: Date;
  mode: string;
  note?: string | null;
  reversesEntryId?: mongoose.Types.ObjectId | null;
  source?: PostingDoc["source"];
}

const importedKey = (s: PostingDoc["source"], ledger: string): string | null =>
  s && s.system === "EXIMUS" && s.ledger === ledger && s.voucherNo ? sourceKey(s.branch ?? "", s.dateKey ?? "", s.voucherNo, s.lineNo ?? 0) : null;

interface AppData {
  postings: PostingDoc[];
  qard: QardDoc[];
  declarations: Awaited<ReturnType<typeof loadDeclarations>>;
  schoolIdOf: Map<string, string>;
}

async function loadApp(toEnd: Date): Promise<AppData> {
  const [postings, qard, declarations] = await Promise.all([
    FinancePosting.find({ date: { $lte: toEnd } }).lean<PostingDoc[]>(),
    QardIouEntry.find({ date: { $lte: toEnd } }).lean<QardDoc[]>(),
    loadDeclarations(),
  ]);
  const ids = [...new Set(postings.map((p) => (p.studentId ? String(p.studentId) : "")).filter(Boolean))];
  const students = ids.length ? await Student.find({ _id: { $in: ids } }).select("_id schoolId").lean<Array<{ _id: mongoose.Types.ObjectId; schoolId?: string }>>() : [];
  const schoolIdOf = new Map<string, string>();
  for (const s of students) if (s.schoolId) schoolIdOf.set(String(s._id), s.schoolId);
  return { postings, qard, declarations, schoolIdOf };
}

/** One ledger's movements as a time-sorted running sum (built once per ledger; same maths as the ledgerBalanceAsOf seam). */
interface Series {
  times: number[];
  cum: number[];
}
const seriesCache = new WeakMap<AppData, Map<string, Series>>();

function seriesOf(app: AppData, ledger: string): Series {
  const cache = seriesCache.get(app) ?? new Map<string, Series>();
  seriesCache.set(app, cache);
  const hit = cache.get(ledger);
  if (hit) return hit;
  const moves: Array<[number, number]> = [];
  for (const p of app.postings)
    for (const e of postingEffects({ date: p.date, kind: p.kind, mode: p.mode, amount: p.amount, toLedger: p.toLedger ?? null, reversesPostingId: p.reversesPostingId ?? null })) if (e.ledger === ledger) moves.push([p.date.getTime(), e.delta]);
  for (const q of app.qard)
    for (const e of qardEntryEffects({ type: q.type, direction: q.direction, amount: q.amount, date: q.date, mode: q.mode, reversesEntryId: q.reversesEntryId ?? null })) if (e.ledger === ledger) moves.push([q.date.getTime(), e.delta]);
  moves.sort((x, y) => x[0] - y[0]);
  const times: number[] = [];
  const cum: number[] = [];
  let run = 0;
  for (const [t, d] of moves) {
    run += d;
    times.push(t);
    cum.push(run);
  }
  const out = { times, cum };
  cache.set(ledger, out);
  return out;
}

/** Closing of one ledger at the end of a day: the opening in force + the running sum up to then (binary search). */
function balanceAt(app: AppData, ledger: string, asOf: Date): number {
  const { times, cum } = seriesOf(app, ledger);
  const cut = asOf.getTime();
  let lo = 0;
  let hi = times.length; // first index with time > cut
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] > cut) hi = mid;
    else lo = mid + 1;
  }
  return openingFor(app.declarations, ledger, asOf) + (lo > 0 ? cum[lo - 1] : 0);
}

/** The app's effects on `ledger` as comparable items + the per-day net. Opening ADJUSTMENTs (≤ openingKey) are the opening, not movements. */
function appItems(app: AppData, ledger: string, openingKey: string): { items: AppItem[]; netByDay: Map<string, number>; rowsByDay: Map<string, number> } {
  const items: AppItem[] = [];
  const netByDay = new Map<string, number>();
  const rowsByDay = new Map<string, number>();
  const bump = (k: string, d: number): void => {
    netByDay.set(k, round2((netByDay.get(k) ?? 0) + d));
    rowsByDay.set(k, (rowsByDay.get(k) ?? 0) + 1);
  };
  // an original and the reversal that cancels it leave the item list together (both still count in the nets)
  const reversedIds = new Set(app.postings.filter((p) => p.reversesPostingId).map((p) => String(p.reversesPostingId)));
  const inSet = new Set(app.postings.map((p) => String(p._id)));
  for (const p of app.postings) {
    const k = dayKeyOf(p.date);
    const eff = postingEffects({ date: p.date, kind: p.kind, mode: p.mode, amount: p.amount, toLedger: p.toLedger ?? null, reversesPostingId: p.reversesPostingId ?? null }).filter((e) => e.ledger === ledger);
    if (!eff.length) continue;
    const cancelled = reversedIds.has(String(p._id)) || (p.reversesPostingId != null && inSet.has(String(p.reversesPostingId)));
    const schoolId = (p.studentId ? app.schoolIdOf.get(String(p.studentId)) : null) ?? p.source?.student?.schoolId ?? null;
    const src = importedKey(p.source, ledger);
    eff.forEach((e, i) => {
      bump(k, e.delta);
      if (cancelled) return;
      const sgn = Math.sign(e.delta) || 1;
      const base = { refId: String(p._id), refKind: "POSTING" as const, dateKey: k, studentSchoolId: schoolId, srcKey: src };
      if (p.kind === "FEE_COLLECTION") {
        const lines = p.feeLines && p.feeLines.length ? p.feeLines : [{ head: "OTHER", amount: p.amount }];
        lines.forEach((l, j) => items.push({ ...base, id: `${p._id}:${i}:${j}`, delta: round2(sgn * l.amount), key: `FEE:${l.head}`, label: `${p.kind} ${l.head}${p.note ? ` — ${p.note}` : ""}` }));
      } else {
        const key = p.kind === "OTHER_INCOME" ? sameHead(`INC:${p.incomeHead ?? "OTHER"}`) : p.kind === "EXPENSE" ? `EXP:${p.expenseHead ?? "OTHER"}` : "XFER";
        items.push({ ...base, id: `${p._id}:${i}`, delta: round2(e.delta), key, label: `${p.kind} ${key.split(":")[1] ?? ""}${p.note ? ` — ${p.note}` : ""}`.trim() });
      }
    });
  }
  const qReversed = new Set(app.qard.filter((q) => q.reversesEntryId).map((q) => String(q.reversesEntryId)));
  const qIn = new Set(app.qard.map((q) => String(q._id)));
  for (const q of app.qard) {
    const k = dayKeyOf(q.date);
    if (q.direction === "ADJUSTMENT" && k <= openingKey) continue; // the opening of the control ledger
    const eff = qardEntryEffects({ type: q.type, direction: q.direction, amount: q.amount, date: q.date, mode: q.mode, reversesEntryId: q.reversesEntryId ?? null }).filter((e) => e.ledger === ledger);
    const cancelled = qReversed.has(String(q._id)) || (q.reversesEntryId != null && qIn.has(String(q.reversesEntryId)));
    const src = importedKey(q.source, ledger);
    eff.forEach((e, i) => {
      bump(k, e.delta);
      if (cancelled) return;
      items.push({ id: `${q._id}:${i}`, refId: String(q._id), refKind: "QARD_IOU", dateKey: k, delta: round2(e.delta), key: "QARD", studentSchoolId: null, srcKey: src, label: `${q.type} ${q.direction}${q.note ? ` — ${q.note}` : ""}` });
    });
  }
  return { items, netByDay, rowsByDay };
}

const outE = (e: EximusItem): CheckEximusItemOut => ({ rowNo: e.rowNo, dateKey: e.dateKey, voucherNo: e.voucherNo, particulars: e.particulars, amount: e.delta, head: e.key, schoolId: e.studentSchoolId });
const outA = (a: AppItem): CheckAppItemOut => ({ refKind: a.refKind, refId: a.refId, dateKey: a.dateKey, amount: a.delta, head: a.key, schoolId: a.studentSchoolId, label: a.label });

// --- the check ----------------------------------------------------------------

interface Computed {
  result: EximusCheckResult;
  app: AppData;
  closingFigure: Map<string, DayFigure>;
  gapKey: string;
}

async function compute(input: EximusCheckInput): Promise<Computed> {
  assertCheckInput(input);
  const branch = (input.branch ?? EXIMUS_DEFAULT_BRANCH).trim() || EXIMUS_DEFAULT_BRANCH;
  const parsed = parseEximusCsv(input.csvText, { branch });
  if (parsed.fatal || !parsed.opening) throw new FinanceError(`ফাইল পড়া যায়নি: ${parsed.fatal ?? "no opening row"}`);
  const { map: sidecar } = parseSidecar(input.sidecarText);
  const lastRowKey = parsed.rows.length ? parsed.rows.reduce((m, r) => (r.dateKey > m ? r.dateKey : m), parsed.opening.dateKey) : parsed.opening.dateKey;
  const from = input.from ?? parsed.opening.dateKey;
  const to = input.to ?? (lastRowKey > from ? lastRowKey : from);
  if (from > to) throw new FinanceError("from is after to");
  const span = Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000) + 1;
  if (span > MAX_DAYS) throw new FinanceError(`একবারে সর্বোচ্চ ${MAX_DAYS} দিন তুলনা করা যায় — from/to ছোট করুন`);

  const want = branch.toLowerCase();
  const rowsIn = parsed.rows.map((r) => {
    const own = r.branch.trim().toLowerCase() === want;
    const k = eximusKey(r, input.ledger);
    return { r, own, ...k };
  });
  const dayRows = rowsIn.map((x) => ({ dateKey: x.r.dateKey, branchNet: round2(x.r.deposit - x.r.withdrawal), excluded: x.own && x.excluded, other: !x.own, balance: x.r.balance }));
  const exDays = eximusDays(dayRows, parsed.opening.balance, from, to);

  // Load declarations first to determine gapKey, then load app postings up to max(to+1, gapKey)
  // so the gap is independent of the requested window.
  const declarations = await loadDeclarations();
  const declared = declarations.filter((x) => x.ledger === input.ledger).map((x) => dayKeyOf(x.effectiveDate));
  const appStartKey = declared.length ? declared.reduce((m, k) => (k < m ? k : m)) : parsed.opening.dateKey;
  const gapKey = appStartKey > parsed.opening.dateKey ? appStartKey : parsed.opening.dateKey;
  const toEnd = new Date(`${addDays(to, 1)}T23:59:59.999Z`);
  const gapKeyEnd = new Date(`${addDays(gapKey, 0)}T23:59:59.999Z`);
  const loadEnd = toEnd > gapKeyEnd ? toEnd : gapKeyEnd;
  const app = await loadApp(loadEnd);
  app.declarations = declarations; // replace with the same declarations we already loaded
  const { items: allApp, netByDay, rowsByDay } = appItems(app, input.ledger, parsed.opening.dateKey);

  // comparison universe = window ±1 day
  const lo = addDays(from, -1);
  const hi = addDays(to, 1);
  const eximusItems: EximusItem[] = rowsIn
    .filter((x) => x.own && x.compare && x.r.dateKey >= lo && x.r.dateKey <= hi)
    .map((x) => ({
      rowNo: x.r.rowNo,
      dateKey: x.r.dateKey,
      delta: round2(x.r.deposit - x.r.withdrawal),
      key: x.key,
      studentSchoolId: sidecar.get(x.r.voucherNo)?.schoolId ?? null,
      voucherNo: x.r.voucherNo,
      particulars: x.r.particulars,
      srcKey: x.r.voucherNo ? sourceKey(x.r.branch, x.r.dateKey, x.r.voucherNo, x.r.lineNo) : null,
    }));
  const appInUniverse = allApp.filter((a) => a.dateKey >= lo && a.dateKey <= hi);
  const inWin = (k: string): boolean => k >= from && k <= to;
  const m: MatchResult = matchItems(eximusItems, appInUniverse, inWin);
  const eximusOnly = m.eximusOnly.filter((e) => inWin(e.dateKey));
  const appOnly = m.appOnly.filter((a) => inWin(a.dateKey));
  const ambiguous = m.ambiguous.filter((g) => g.eximus.some((e) => inWin(e.dateKey)) || g.app.some((a) => inWin(a.dateKey)));
  const typos = m.possibleTypos.filter((t) => inWin(t.eximus.dateKey) || inWin(t.app.dateKey));
  const matched = m.matched.filter((p) => inWin(p.eximus.dateKey));

  // Compute raw day figures (without openingGap adjustment)
  const rawDays = exDays.map((e) => dayFigure(e, netByDay.get(e.dateKey) ?? 0, balanceAt(app, input.ledger, new Date(`${e.dateKey}T23:59:59.999Z`)), rowsByDay.get(e.dateKey) ?? 0));

  // The gap before the first day measured (the other branches' share, or what the app lacks before it started):
  // worked out once at gapKey (the later of the file's opening date and the app's opening declaration date),
  // so a narrower re-upload never turns a real difference into 0. The gap is the closingDifference − netDifference
  // at gapKey, taken at the START of that day (the file's opening figure is the balance BEFORE that day's rows),
  // so the day's own rows are never absorbed. Before gapKey the app has no books to compare, so closing differences
  // there are not comparable — they show only in the day's movement difference (netDifference), not in the closing.
  const [gapDay] = eximusDays(dayRows, parsed.opening.balance, gapKey, gapKey);
  const gapFig = dayFigure(gapDay, netByDay.get(gapKey) ?? 0, balanceAt(app, input.ledger, new Date(`${gapKey}T23:59:59.999Z`)), rowsByDay.get(gapKey) ?? 0);
  const openingGap = round2(gapFig.closingDifference - gapFig.netDifference);

  // Apply openingGap adjustment only for days on/after gapKey. For days before gapKey, keep raw figures
  // (netDifference is meaningful; closingDifference is not comparable and will not be recorded).
  const closingFigure = new Map<string, DayFigure>();
  const days: DayFigure[] = rawDays.map((f) => {
    if (f.dateKey < gapKey) {
      closingFigure.set(f.dateKey, f);
      return f;
    }
    const adj: DayFigure = { ...f, adjustedClosing: round2(f.adjustedClosing + openingGap), closingDifference: round2(f.closingDifference - openingGap) };
    closingFigure.set(adj.dateKey, adj);
    return adj;
  });
  const sumOf = (f: (d: DayFigure) => number): number => round2(days.reduce((a, d) => a + f(d), 0));
  const cap = <T>(l: T[]): T[] => l.slice(0, LIST_CAP);
  const truncated = [eximusOnly, appOnly, ambiguous, typos].some((l) => l.length > LIST_CAP);

  const result: EximusCheckResult = {
    ledger: input.ledger,
    branch,
    fileName: input.fileName.trim(),
    from,
    to,
    file: {
      rows: parsed.rows.length,
      openingDate: parsed.opening.dateKey,
      openingBalance: parsed.opening.balance,
      closing: parsed.closingBalance,
      chainOk: parsed.chainBreaks.length === 0 && parsed.errors.length === 0,
      breakCount: parsed.chainBreaks.length,
      branches: parsed.branchesInFile,
    },
    openingDifference: openingGap,
    days: days.filter((d) => d.active),
    totals: {
      eximusNet: sumOf((d) => d.eximusNet),
      appNet: sumOf((d) => d.appNet),
      excludedNet: sumOf((d) => d.excludedNet),
      otherBranchesNet: sumOf((d) => d.otherBranchesNet),
      netDifference: sumOf((d) => d.netDifference),
      daysDiffering: days.filter((d) => d.differs).length,
      activeDays: days.filter((d) => d.active).length,
    },
    counts: {
      eximusItems: eximusItems.filter((e) => inWin(e.dateKey)).length,
      matched: matched.length,
      matchedImported: matched.filter((p) => p.how === "IMPORTED").length,
      matchedNextDay: matched.filter((p) => p.how === "NEXT_DAY").length,
      eximusOnly: eximusOnly.length,
      appOnly: appOnly.length,
      ambiguous: ambiguous.length,
      possibleTypos: typos.length,
      excludedRows: rowsIn.filter((x) => x.own && x.excluded && inWin(x.r.dateKey)).length,
      otherBranchRows: rowsIn.filter((x) => !x.own && inWin(x.r.dateKey)).length,
      unmappedHeadRows: eximusItems.filter((e) => e.key === null && inWin(e.dateKey)).length,
    },
    eximusOnly: cap(eximusOnly).map(outE),
    appOnly: cap(appOnly).map(outA),
    ambiguous: cap(ambiguous).map((g) => ({ eximus: g.eximus.map(outE), app: g.app.map(outA), moreEximus: g.moreEximus, moreApp: g.moreApp })),
    possibleTypos: cap(typos).map((t) => ({ eximus: outE(t.eximus), app: outA(t.app) })),
    truncated,
    canRecord: (RECON_LEDGERS as readonly string[]).includes(input.ledger),
  };
  return { result, app, closingFigure, gapKey };
}

/** The dry check: reads the file + the app, writes NOTHING. */
export async function checkEximus(input: EximusCheckInput): Promise<EximusCheckResult> {
  return (await compute(input)).result;
}

// --- recording --------------------------------------------------------------

const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.005;

/**
 * Run the check and write each active day's Eximus figures to EximusDayCheck (one row per day + ledger, latest
 * wins). Only for CASH / BANK / ONLINE. Days before the gapKey (the later of the file's opening date and the
 * app's opening declaration date) have non-comparable closing differences and are not recorded — their
 * movement difference (netDifference) still appears in the check result. A day whose stored figures (closing,
 * known difference, app closing, adjusted closing) are all unchanged is left alone, so running the same file
 * twice writes nothing. Audited per row; `replaced` is true only when the Eximus figure itself (closing or
 * known difference) changed.
 */
export async function recordEximusClosings(
  input: EximusCheckInput,
  actor: FinanceActor,
): Promise<{ result: EximusCheckResult; recorded: RecordedSummary }> {
  const { result, closingFigure, gapKey } = await compute(input);
  if (!result.canRecord) throw new FinanceError("Qard/IOU লেজারের জন্য শুধু তুলনা করা যায়, Eximus ব্যালেন্স সংরক্ষণ করা যায় না");
  const ledger = input.ledger as ReconLedger;
  // Only record days on/after gapKey; days before gapKey have non-comparable closing differences.
  const keys = result.days.filter((d) => d.dateKey >= gapKey).map((d) => d.dateKey);
  const existing = new Map((await EximusDayCheck.find({ ledger, dateKey: { $in: keys } }).lean()).map((r) => [r.dateKey, r]));
  const plan: Array<{ day: DayFigure; previous: ReturnType<typeof existing.get> | null }> = [];
  let unchanged = 0;
  for (const d of result.days) {
    if (d.dateKey < gapKey) continue; // closing not comparable before gapKey
    const f = closingFigure.get(d.dateKey) as DayFigure;
    const prev = existing.get(d.dateKey) ?? null;
    if (prev && near(prev.eximusClosing, f.eximusClosing) && near(prev.knownDifference, f.knownDifference) && near(prev.appClosing, f.appClosing) && near(prev.adjustedClosing, f.adjustedClosing) && near(prev.openingGap ?? 0, result.openingDifference)) {
      unchanged++;
      continue;
    }
    plan.push({ day: f, previous: prev });
  }
  if (!plan.length) return { result, recorded: { batchId: null, written: 0, unchanged, replaced: 0 } };

  const batch = await FinanceImportBatch.create({
    system: "EXIMUS",
    kind: "CHECK",
    ledger: input.ledger,
    branch: result.branch,
    fileName: result.fileName,
    status: "CHECKED",
    counts: { rows: result.file.rows, new: 0, duplicate: result.counts.matched, unmapped: result.counts.unmappedHeadRows, skipped: 0, studentNotFound: 0, invalid: 0, excluded: result.counts.excludedRows },
    reportJson: JSON.stringify({ from: result.from, to: result.to, counts: result.counts, totals: result.totals, openingDifference: result.openingDifference }),
    from: result.from,
    to: result.to,
    createdByUserId: actor.userId,
  });

  let replaced = 0;
  const now = new Date();
  for (const { day, previous } of plan) {
    const figureChanged = !!previous && !(near(previous.eximusClosing, day.eximusClosing) && near(previous.knownDifference, day.knownDifference));
    if (figureChanged) replaced++;
    const row = await EximusDayCheck.findOneAndUpdate(
      { dateKey: day.dateKey, ledger },
      {
        $set: {
          eximusClosing: day.eximusClosing,
          knownDifference: day.knownDifference,
          adjustedClosing: day.adjustedClosing,
          openingGap: result.openingDifference,
          appClosing: day.appClosing,
          difference: day.closingDifference,
          batchId: batch._id,
          fileName: result.fileName,
          recordedByUserId: new mongoose.Types.ObjectId(actor.userId),
          recordedAt: now,
        },
      },
      { upsert: true, new: true },
    );
    await writeAudit({
      eventKind: "FINANCE_EXIMUS_CHECK_RECORDED",
      actorId: actor.userId,
      actorRole: actor.role,
      targetId: row._id,
      targetKind: "EximusDayCheck",
      meta: { date: day.dateKey, ledger, closing: day.eximusClosing, previousClosing: previous ? previous.eximusClosing : null, replaced: figureChanged, batchId: String(batch._id) },
    });
  }
  return { result, recorded: { batchId: String(batch._id), written: plan.length, unchanged, replaced } };
}

// --- reads --------------------------------------------------------------------

export interface EximusDayCheckRow {
  id: string;
  dateKey: string;
  ledger: string;
  eximusClosing: number;
  knownDifference: number;
  adjustedClosing: number;
  appClosing: number;
  difference: number;
  fileName: string;
  recordedAt: string;
}
const rowOut = (r: { _id: mongoose.Types.ObjectId; dateKey: string; ledger: string; eximusClosing: number; knownDifference: number; adjustedClosing: number; appClosing: number; difference: number; fileName: string; recordedAt: Date }): EximusDayCheckRow => ({
  id: String(r._id),
  dateKey: r.dateKey,
  ledger: r.ledger,
  eximusClosing: r.eximusClosing,
  knownDifference: r.knownDifference,
  adjustedClosing: r.adjustedClosing,
  appClosing: r.appClosing,
  difference: r.difference,
  fileName: r.fileName,
  recordedAt: r.recordedAt.toISOString(),
});

/** D-#761: one page of the recorded Eximus day figures over [from, to], newest day first. */
export async function eximusDayChecksPage(fromKey: string, toKey: string, args: PageArgs): Promise<Page<EximusDayCheckRow>> {
  if (!isDateKey(fromKey) || !isDateKey(toKey)) throw new FinanceError("তারিখ পরিসীমা বৈধ নয়");
  return queryPage(EximusDayCheck, { dateKey: { $gte: fromKey, $lte: toKey } }, { dateKey: -1, ledger: 1 }, args, (docs) => docs.map((d) => rowOut(d as never)));
}

/** The latest recorded figure per ledger (dashboard): at most CASH / BANK / ONLINE. */
export async function eximusLatestChecks(): Promise<EximusDayCheckRow[]> {
  const out: EximusDayCheckRow[] = [];
  for (const ledger of RECON_LEDGERS) {
    const r = await EximusDayCheck.findOne({ ledger }).sort({ dateKey: -1 }).lean();
    if (r) out.push(rowOut(r as never));
  }
  return out;
}
