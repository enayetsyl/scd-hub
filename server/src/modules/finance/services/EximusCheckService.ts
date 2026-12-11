/**
 * EximusCheckService (finance adoption S6) — the Eximus PARALLEL CHECK. The accountant types every
 * entry in the app AND in Eximus; this compares the two so he can fix the missing / wrong entry.
 *
 *   checkEximus(file, window)  → per ledger, per day: Eximus day net + closing vs the app's; known
 *       differences (excluded rows, other branches' rows) shown separately; item match (matched /
 *       in Eximus not in the app / in the app not in Eximus / ambiguous / possible typos).
 *       Reuses the S1 parser + head rules. Writes NOTHING.
 *   recordEximusClosings(...)  → the same check, then each active day's Eximus closing is written
 *       onto that day's ReconciliationEntry (CASH/BANK/ONLINE only). A re-upload for the same
 *       day/ledger REPLACES the figure (a new entry that carries the rest forward — the history stays
 *       append-only, the latest by createdAt is current); an unchanged figure writes nothing.
 *
 * Postings are never written. Identity/operational plane; NO corpus path (ADR-005). RBAC is the resolver's.
 */
import mongoose from "mongoose";
import { LEDGER_KINDS, EXIMUS_DEFAULT_BRANCH, mapEximusHead } from "@scd/shared";
import { FinancePosting } from "../models/FinancePosting";
import { QardIouEntry } from "../models/QardIouEntry";
import { FinanceImportBatch } from "../models/FinanceImportBatch";
import { ReconciliationEntry, type IReconciliationEntry, type IEximusLedgerCheck, type ILedgerTriple } from "../models/ReconciliationEntry";
import { Student } from "../../foundation/models/Student";
import { FinanceError, loadDeclarations, openingFor, type FinanceActor } from "./FinanceLedgerService";
import { parseEximusCsv, type EximusRow } from "../eximusParser";
import { parseSidecar, sourceKey } from "../eximusImportPlan";
import { postingEffects } from "../postingMath";
import { qardEntryEffects } from "../qardIouMath";
import { matchItems, eximusDays, dayFigure, round2, type AppItem, type EximusItem, type DayFigure, type MatchResult } from "../eximusCheckMath";
import { writeAudit } from "../../platform/services/AuditService";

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
  /** The gap carried INTO the first day of the window (closingDifference − netDifference of that day). */
  openingDifference: number;
  days: DayFigure[];
  totals: { eximusNet: number; appNet: number; excludedNet: number; otherBranchesNet: number; netDifference: number; daysDiffering: number; activeDays: number };
  counts: { eximusItems: number; matched: number; matchedImported: number; matchedNextDay: number; eximusOnly: number; appOnly: number; ambiguous: number; possibleTypos: number; excludedRows: number; otherBranchRows: number; unmappedHeadRows: number };
  eximusOnly: CheckEximusItemOut[];
  appOnly: CheckAppItemOut[];
  ambiguous: Array<{ eximus: CheckEximusItemOut[]; app: CheckAppItemOut[] }>;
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
      return { excluded: false, compare: true, key: `INC:${rule.incomeHead ?? "OTHER"}` };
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

/** Closing of one ledger at the end of a day, in memory (same maths as the ledgerBalanceAsOf seam). */
function balanceAt(app: AppData, ledger: string, asOf: Date): number {
  let sum = openingFor(app.declarations, ledger, asOf);
  const cut = asOf.getTime();
  for (const p of app.postings) {
    if (p.date.getTime() > cut) continue;
    for (const e of postingEffects({ date: p.date, kind: p.kind, mode: p.mode, amount: p.amount, toLedger: p.toLedger ?? null, reversesPostingId: p.reversesPostingId ?? null })) if (e.ledger === ledger) sum += e.delta;
  }
  for (const q of app.qard) {
    if (q.date.getTime() > cut) continue;
    for (const e of qardEntryEffects({ type: q.type, direction: q.direction, amount: q.amount, date: q.date, mode: q.mode, reversesEntryId: q.reversesEntryId ?? null })) if (e.ledger === ledger) sum += e.delta;
  }
  return sum;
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
        const key = p.kind === "OTHER_INCOME" ? `INC:${p.incomeHead ?? "OTHER"}` : p.kind === "EXPENSE" ? `EXP:${p.expenseHead ?? "OTHER"}` : "XFER";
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

  const toEnd = new Date(`${addDays(to, 1)}T23:59:59.999Z`); // ±1 day matching reaches one day past the window
  const app = await loadApp(toEnd);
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
  const m: MatchResult = matchItems(eximusItems, appInUniverse);
  const inWin = (k: string): boolean => k >= from && k <= to;
  const eximusOnly = m.eximusOnly.filter((e) => inWin(e.dateKey));
  const appOnly = m.appOnly.filter((a) => inWin(a.dateKey));
  const ambiguous = m.ambiguous.filter((g) => g.eximus.some((e) => inWin(e.dateKey)) || g.app.some((a) => inWin(a.dateKey)));
  const typos = m.possibleTypos.filter((t) => inWin(t.eximus.dateKey) || inWin(t.app.dateKey));
  const matched = m.matched.filter((p) => inWin(p.eximus.dateKey));

  const closingFigure = new Map<string, DayFigure>();
  const days: DayFigure[] = exDays.map((e) => {
    const closing = balanceAt(app, input.ledger, new Date(`${e.dateKey}T23:59:59.999Z`));
    const f = dayFigure(e, netByDay.get(e.dateKey) ?? 0, closing, rowsByDay.get(e.dateKey) ?? 0);
    closingFigure.set(f.dateKey, f);
    return f;
  });
  const first = days[0];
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
    openingDifference: first ? round2(first.closingDifference - first.netDifference) : 0,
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
    ambiguous: cap(ambiguous).map((g) => ({ eximus: g.eximus.map(outE), app: g.app.map(outA) })),
    possibleTypos: cap(typos).map((t) => ({ eximus: outE(t.eximus), app: outA(t.app) })),
    truncated,
    canRecord: (RECON_LEDGERS as readonly string[]).includes(input.ledger),
  };
  return { result, app, closingFigure };
}

/** The dry check: reads the file + the app, writes NOTHING. */
export async function checkEximus(input: EximusCheckInput): Promise<EximusCheckResult> {
  return (await compute(input)).result;
}

// --- recording --------------------------------------------------------------

const sameFigure = (a: IEximusLedgerCheck | null | undefined, c: { closing: number; knownDifference: number; appClosing: number }): boolean =>
  !!a && Math.abs(a.closing - c.closing) < 0.005 && Math.abs(a.knownDifference - c.knownDifference) < 0.005 && Math.abs(a.appClosing - c.appClosing) < 0.005;

/**
 * Run the check and write each active day's Eximus closing onto its reconciliation entry. Only for
 * CASH / BANK / ONLINE. Re-recording a day/ledger replaces the figure (a new entry carrying the
 * rest forward; audited with the previous figure). A day whose figure is unchanged is left alone,
 * so running the same file twice writes nothing.
 */
export async function recordEximusClosings(
  input: EximusCheckInput,
  actor: FinanceActor,
): Promise<{ result: EximusCheckResult; recorded: RecordedSummary }> {
  const { result, app, closingFigure } = await compute(input);
  if (!result.canRecord) throw new FinanceError("Qard/IOU লেজারের জন্য শুধু তুলনা করা যায়, ব্যালেন্স মিলকরণে লেখা যায় না");
  const ledger = input.ledger as ReconLedger;
  const plan: Array<{ day: DayFigure; latest: IReconciliationEntry | null }> = [];
  let unchanged = 0;
  for (const d of result.days) {
    const f = closingFigure.get(d.dateKey) as DayFigure;
    const latest = await ReconciliationEntry.findOne({ date: { $gte: new Date(`${d.dateKey}T00:00:00.000Z`), $lte: new Date(`${d.dateKey}T23:59:59.999Z`) } }).sort({ createdAt: -1 });
    const fig = { closing: f.eximusClosing, knownDifference: f.knownDifference, appClosing: f.appClosing };
    if (sameFigure(latest?.eximusCheck?.[ledger], fig)) {
      unchanged++;
      continue;
    }
    plan.push({ day: f, latest });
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
  for (const { day, latest } of plan) {
    const dayEnd = new Date(`${day.dateKey}T23:59:59.999Z`);
    const [cash, bank, online] = [balanceAt(app, "CASH", dayEnd), balanceAt(app, "BANK", dayEnd), balanceAt(app, "ONLINE", dayEnd)];
    const appClosing: ILedgerTriple = { CASH: cash, BANK: bank, ONLINE: online };
    const check: IEximusLedgerCheck = {
      closing: day.eximusClosing,
      knownDifference: day.knownDifference,
      appClosing: appClosing[ledger],
      difference: day.closingDifference,
      batchId: batch._id,
      fileName: result.fileName,
      recordedAt: now,
      recordedByUserId: new mongoose.Types.ObjectId(actor.userId),
    };
    const prevCheck = latest?.eximusCheck ?? null;
    const previous = prevCheck?.[ledger] ?? null;
    if (previous) replaced++;
    const merged = { CASH: prevCheck?.CASH ?? null, BANK: prevCheck?.BANK ?? null, ONLINE: prevCheck?.ONLINE ?? null, [ledger]: check };
    // the Eximus balance triple: keep a manual one (this ledger's value replaced); else build it once all three ledgers are known
    let eximusClosing: ILedgerTriple | null = null;
    if (latest?.eximusClosing) eximusClosing = { CASH: latest.eximusClosing.CASH, BANK: latest.eximusClosing.BANK, ONLINE: latest.eximusClosing.ONLINE };
    if (eximusClosing) eximusClosing[ledger] = day.eximusClosing;
    else if (merged.CASH && merged.BANK && merged.ONLINE) eximusClosing = { CASH: merged.CASH.closing, BANK: merged.BANK.closing, ONLINE: merged.ONLINE.closing };
    const eximusDiff: ILedgerTriple | null = eximusClosing ? { CASH: cash - eximusClosing.CASH, BANK: bank - eximusClosing.BANK, ONLINE: online - eximusClosing.ONLINE } : null;
    const statement = latest?.bankStatementBalance ?? null;
    const row = await ReconciliationEntry.create({
      date: dayEnd,
      bankStatementBalance: statement,
      appBankBalance: bank,
      bankDiff: statement != null ? bank - statement : null,
      eximusClosing,
      appClosing,
      eximusDiff,
      eximusCheck: merged,
      note: latest?.note ?? null,
      enteredByUserId: actor.userId,
    });
    await writeAudit({
      eventKind: "FINANCE_EXIMUS_CHECK_RECORDED",
      actorId: actor.userId,
      actorRole: actor.role,
      targetId: row._id,
      targetKind: "ReconciliationEntry",
      meta: { date: day.dateKey, ledger, closing: day.eximusClosing, previousClosing: previous ? previous.closing : null, replaced: !!previous, batchId: String(batch._id) },
    });
  }
  return { result, recorded: { batchId: String(batch._id), written: plan.length, unchanged, replaced } };
}
