/**
 * EximusImportService (finance adoption S1) — import an Eximus per-ledger CSV into the
 * finance ledgers. Two steps, both safe to repeat:
 *   dryRun(file, ledger) → stores a DRY_RUN FinanceImportBatch + returns the report
 *       {new, duplicate, unmapped, studentNotFound, openingBalance, closingCheck, …}; writes NO posting.
 *   apply(batchId)       → locks the batch (one APPLYING batch per ledger), re-plans against the live DB
 *       (so a re-run creates nothing new) and writes the NEW rows as APPEND-ONLY postings stamped
 *       source={EXIMUS, ledger, branch, dateKey, voucherNo, lineNo, batchId}. The ledger balance is
 *       "latest opening ≤ date + ALL postings ≤ date", so the file's opening figure is written ONLY
 *       when the ledger has no opening at all and no posting before the file's first day; a later
 *       file just gets a "app balance the day before vs the file's opening" check.
 *       The Qard/IOU opening is one row per person: when a write stopped part-way, the next run adds only
 *       the missing rows, or refuses when a standing row differs from the plan (compareOpening). An opening
 *       row that was undone is never written again; it is listed and the rest of the file goes on.
 *       Never edits or deletes a posting (D-#224).
 *   previewImport(file)  → the same report in memory: writes NOTHING (used by the CLI dry run).
 * Identity/operational plane; no corpus path (ADR-005). RBAC is the resolver's concern.
 */
import mongoose from "mongoose";
import { LEDGER_KINDS, EXIMUS_DEFAULT_BRANCH, EXIMUS_PARTY_ALIASES, buildAliasMap, normalisePartyKey } from "@scd/shared";
import { FinancePosting } from "../models/FinancePosting";
import { FinanceImportBatch, type IFinanceImportBatch, type IImportCounts } from "../models/FinanceImportBatch";
import { LedgerOpeningBalance } from "../models/LedgerOpeningBalance";
import { QardIouEntry, type IQardIouEntry } from "../models/QardIouEntry";
import { FinanceParty } from "../models/FinanceParty";
import { Student } from "../../foundation/models/Student";
import { FinanceError, setOpeningBalance, ledgerBalanceAsOf, type FinanceActor } from "./FinanceLedgerService";
import { parseEximusCsv, parseAmount, splitCsv, type ParsedEximus } from "../eximusParser";
import { planQardIouImport, partyOfFreeText, qardTypeFor, unassignedPartyName, openingPartyName, UNASSIGNED_PARTY_KEY, compareOpening, type OpeningComparison, type QardPlanItem, type PlannedQardEntry, type PlannedOpening, type StandingOpening, type HandCorrection } from "../qardIouImportPlan";
import { planEximusImport, parseSidecar, headOf, sourceKey, type PlanItem } from "../eximusImportPlan";
import { taka, line, someNames } from "./changeLines";
import { queryPage, type Page, type PageArgs } from "../../../lib/paging";
import { writeAudit } from "../../platform/services/AuditService";
import { assertPrincipalForChange } from "./undoGuard";

const MAX_TEXT_BYTES = 10 * 1024 * 1024;
const LIST_CAP = 200;

export interface EximusImportInput {
  csvText: string;
  fileName: string;
  ledger: string;
  /** Eximus branch to keep (default "Sylhet Branch"). */
  branch?: string | null;
  /** Optional `voucherNo,schoolId[,name]` lines so fee rows link to a student. */
  sidecarText?: string | null;
  /** Qard/IOU ledgers: the lead's `alias,canonical` CSV (merged over the shared code table). */
  aliasText?: string | null;
  /** Qard/IOU ledgers: optional `party,amount` CSV splitting the 1-Jan opening by person. */
  openingSplitText?: string | null;
  /** Inclusive YYYY-MM-DD window (history cut, e.g. to 2026-11-30). */
  from?: string | null;
  to?: string | null;
}

export interface UnmappedHead {
  head: string;
  direction: "IN" | "OUT";
  count: number;
  total: number;
  sampleRowNos: number[];
}

export interface EximusReport {
  ledger: string;
  branch: string;
  fileName: string;
  rowsInFile: number;
  rowsSelected: number;
  new: number;
  duplicate: number;
  unmapped: number;
  skipped: number;
  invalid: number;
  /** Rows never posted by owner ruling (e.g. the "Guardian Quran Study" ledger) — see excludedNet. */
  excluded: number;
  excludedReasons: Array<{ reason: string; count: number; net: number }>;
  studentNotLinked: number;
  outOfRange: number;
  unmappedHeads: UnmappedHead[];
  skippedReasons: Array<{ reason: string; count: number }>;
  invalidRows: Array<{ rowNo: number; message: string }>;
  studentNotLinkedRows: Array<{ rowNo: number; voucherNo: string; schoolId: string | null }>;
  parseErrors: Array<{ rowNo: number; message: string }>;
  sidecarConflicts: number;
  /** Set when the file cannot be planned at all (no Opening Balance row, unknown branch) — nothing is planned. */
  fatalError: string | null;
  /** What the NEW rows move, and their first and last day. */
  newMoney: { in: number; out: number; firstDate: string | null; lastDate: string | null };
  openingBalance: { date: string; amount: number; willWrite: boolean; reason: string } | null;
  /** The app's balance on the day before the file starts vs the file's opening figure (a gap = missing/extra money). */
  openingCheck: { date: string; fileOpening: number; appBalanceDayBefore: number; difference: number; matches: boolean } | null;
  closingCheck: {
    chainOk: boolean;
    breakCount: number;
    breaks: Array<{ rowNo: number; expected: number; actual: number }>;
    fileClosing: number | null;
    /** The file's own "Total / Closing Balance" footer vs the sums of its rows (null without a footer or with a date window). */
    footerCheck: { depositMatches: boolean; withdrawalMatches: boolean; closingMatches: boolean } | null;
    /** Σ(deposit − withdrawal) of the selected branch's rows not turned into postings. */
    unmappedNet: number;
    skippedNet: number;
    invalidNet: number;
    /** Σ(deposit − withdrawal) of the EXCLUDED rows — a KNOWN difference to the Eximus closing. */
    excludedNet: number;
    /** Net of the other branches' rows in a mixed file (Online). */
    otherBranchesNet: number;
    /** What the app's closing must equal once every ledger file is imported: fileClosing − excludedNet − otherBranchesNet. Null with a date window / no rows. */
    expectedAppClosing: number | null;
    /** The app's balance on the file's last day (filled after apply; compare after ALL ledger files are in). */
    appClosing: number | null;
    appMatchesExpected: boolean | null;
    note: string;
  };
  /** Qard/IOU ledgers only. */
  qard: QardReport | null;
}

/** The opening row by row: what stands already, what was undone, what this run adds, and what stops it. */
export interface OpeningRows {
  alreadyThere: Array<{ party: string; amount: number }>;
  willAdd: Array<{ party: string; amount: number }>;
  /** Undone earlier, not brought back: these rows of the plan are never written again. */
  undoneEarlier: Array<{ party: string; amount: number }>;
  /** Undone rows with another person or amount than this split: the added rows take their place. */
  replacesUndone: Array<{ party: string; amount: number }>;
  /** The file's opening minus `undoneEarlier` (rows typed by hand are not in it). */
  expectedTotal: number;
  conflicts: string[];
  /** Bangla lines for the dry run and the approval card: who gets a row, then the warnings (they never block). */
  lines: string[];
}

export interface QardReport {
  type: string;
  newParties: Array<{ name: string; rows: number; net: number }>;
  matchedParties: number;
  unassignedRows: number;
  disbursements: { count: number; total: number };
  repayments: { count: number; total: number };
  /** Cash-side effect of the NEW rows per ledger (CASH/BANK/ONLINE), + = in. */
  cashSide: Array<{ mode: string; net: number }>;
  opening: { amount: number; willWrite: boolean; parties: number; splitTotal: number; residual: number; reason: string } & OpeningRows | null;
  aliasRows: number;
  aliasProblems: string[];
  /** Existing parties that share one matching key (the rows for it are AMBIGUOUS_PARTY, not posted). */
  collisions: Array<{ key: string; parties: string[] }>;
  /** Rows not posted because their party key matches two existing parties. */
  ambiguousRows: Array<{ rowNo: number; voucherNo: string; message: string }>;
  /** Rows whose party text was only honorific words (the full text is the key) — check each one. */
  honorificOnlyRows: Array<{ rowNo: number; voucherNo: string; text: string }>;
  /** Blocking errors: dry run / apply refuse while any remain. */
  errors: string[];
}

const sum2 = (n: number): number => Math.round(n * 100) / 100;
const net = (it: PlanItem): number => it.row.deposit - it.row.withdrawal;

function assertInput(input: EximusImportInput): void {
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

function isDateKey(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

interface Planned {
  parsed: ParsedEximus;
  items: PlanItem[];
  studentBySchoolId: Map<string, mongoose.Types.ObjectId>;
  sidecarConflicts: number;
  /** The ledger already has ANY opening declaration. */
  hasDeclaration: boolean;
  /** A posting on this ledger is dated before the file's first day. */
  postingBefore: boolean;
  appBalanceDayBefore: number | null;
  /** The file's own balance on the same day (the day before the file's first imported day). */
  fileBalanceDayBefore: number | null;
  /** Last day the check covers: the file's opening day, or `from` when `from` cuts the file. */
  checkDateKey: string | null;
  /** Qard/IOU ledgers only. */
  qard: QardPlan | null;
}

interface QardPlan {
  aliasRows: number;
  aliasProblems: string[];
  /** partyKey → existing FinanceParty id; pseudo parties by exact name. */
  partyByKey: Map<string, mongoose.Types.ObjectId>;
  partyByName: Map<string, mongoose.Types.ObjectId>;
  /** Parties that apply would create (unknown to the app), with what they carry. */
  newParties: Array<{ key: string; name: string; rows: number; net: number }>;
  matchedParties: number;
  /** Keys that two or more existing parties answer to (rows for them are AMBIGUOUS_PARTY). */
  collisions: Array<{ key: string; parties: string[] }>;
  /** Hard errors: the dry run refuses (and apply with it) while any remain. */
  errors: string[];
  /** The 1-Jan opening as ADJUSTMENT entries (empty when it will not be written). */
  openingEntries: PlannedOpening[];
  opening: QardReport["opening"];
  /** Set when this file's opening is (partly) in the register: replaces the plain opening decision. */
  openingResume: { write: boolean; reason: string } | null;
  /** Rows of the plan that are not in the register, also when a conflict stops this run. */
  openingMissing: PlannedOpening[];
}

/** Opening rows an import wrote for one opening day (undone ones too). */
interface ImportedOpening {
  dateKey: string;
  standing: boolean;
  batchIds: mongoose.Types.ObjectId[];
}

/** The register around this file's opening. */
interface OpeningState {
  /** This file's own imported opening rows that stand. */
  own: StandingOpening[];
  /** This file's own imported opening rows that were undone, oldest first. */
  undone: StandingOpening[];
  /** Standing ADJUSTMENTs typed by hand since the opening was imported, or dated up to the opening day. */
  byHand: HandCorrection[];
  /** Line numbers taken in the unique source key, undone rows included. */
  usedLines: Set<number>;
  /** Something else also sets the balance before this file, so adding rows could count money twice. */
  blockedBy: string | null;
}

const isControlLedger = (ledger: string): boolean => ledger === "QARD_CONTROL" || ledger === "IOU_CONTROL";

/** `alias,canonical` lines (a header line is ignored). Problems are listed, never thrown. */
export function parseAliasCsv(text: string | null | undefined): { pairs: Array<[string, string]>; problems: string[] } {
  const pairs: Array<[string, string]> = [];
  const problems: string[] = [];
  if (!text) return { pairs, problems };
  splitCsv(text).forEach((r, i) => {
    const a = (r[0] ?? "").trim();
    const c = (r[1] ?? "").trim();
    if (i === 0 && /^alias/i.test(a)) return;
    if (!a || !c) { problems.push(`alias line ${i + 1}: needs "alias,canonical"`); return; }
    if (!normalisePartyKey(a) || !normalisePartyKey(c)) { problems.push(`alias line ${i + 1}: no usable name`); return; }
    pairs.push([a, c]);
  });
  return { pairs, problems };
}

interface PartyIndex {
  partyByKey: Map<string, mongoose.Types.ObjectId>;
  partyByName: Map<string, mongoose.Types.ObjectId>;
  /** key → names of the DIFFERENT existing parties that share it. */
  collisions: Map<string, string[]>;
}

async function loadPartyIndex(): Promise<PartyIndex> {
  const parties = await FinanceParty.find().select("name nameBn").lean<Array<{ _id: mongoose.Types.ObjectId; name: string; nameBn?: string | null }>>();
  const partyByKey = new Map<string, mongoose.Types.ObjectId>();
  const partyByName = new Map<string, mongoose.Types.ObjectId>();
  const owners = new Map<string, Map<string, string>>();
  for (const pt of parties) {
    partyByName.set(pt.name.trim(), pt._id);
    for (const nm of [pt.name, pt.nameBn ?? ""]) {
      const k = normalisePartyKey(nm);
      if (!k) continue;
      if (!partyByKey.has(k)) partyByKey.set(k, pt._id);
      const o = owners.get(k) ?? new Map<string, string>();
      o.set(String(pt._id), pt.name);
      owners.set(k, o);
    }
  }
  const collisions = new Map<string, string[]>();
  for (const [k, o] of owners) if (o.size > 1) collisions.set(k, [...o.values()].sort());
  return { partyByKey, partyByName, collisions };
}

async function planQardExtras(
  input: EximusImportInput,
  parsed: ParsedEximus,
  items: QardPlanItem[],
  aliasDisplay: ReadonlyMap<string, string>,
  aliasKeys: ReadonlyMap<string, string>,
  aliasRows: number,
  aliasProblems: string[],
  openingWrite: boolean,
  state: OpeningState | null,
  dayWarnings: string[],
  index: PartyIndex,
  windowError: string | null,
): Promise<QardPlan> {
  const errors: string[] = windowError ? [windowError] : [];
  const { partyByKey, partyByName, collisions } = index;
  const known = (key: string, name: string): boolean => (key === UNASSIGNED_PARTY_KEY || key === "(opening)" ? partyByName.has(name) : partyByKey.has(key));

  const seen = new Map<string, { key: string; name: string; rows: number; net: number }>();
  const matched = new Set<string>();
  const touch = (key: string, name: string, net: number, isRow: boolean): void => {
    if (known(key, name)) { matched.add(key); return; }
    const k = key === UNASSIGNED_PARTY_KEY ? `${key}|${name}` : key;
    const e = seen.get(k) ?? { key, name, rows: 0, net: 0 };
    if (isRow) e.rows++;
    e.net = sum2(e.net + net);
    seen.set(k, e);
  };
  for (const it of items) {
    const e = it.entry;
    if (it.action !== "NEW" || !e) continue;
    touch(e.partyKey, e.partyName, e.direction === "NEW_DISBURSEMENT" ? e.amount : -e.amount, true);
    if (known(e.partyKey, e.partyName)) matched.add(e.partyKey);
  }

  // The 1-Jan opening of the control ledger = an ADJUSTMENT (no cash effect), optionally split by person.
  let openingEntries: QardPlan["openingEntries"] = [];
  let opening: QardReport["opening"] = null;
  let openingResume: QardPlan["openingResume"] = null;
  let openingMissing: PlannedOpening[] = [];
  if (parsed.opening) {
    const total = parsed.opening.balance;
    const split = new Map<string, { name: string; amount: number }>();
    for (const [i, r] of splitCsv(input.openingSplitText ?? "").entries()) {
      const nm = (r[0] ?? "").trim();
      const amt = parseAmount(r[1] ?? "");
      if (i === 0 && /^(party|name)/i.test(nm)) continue;
      if (!nm || amt === null || amt === 0) { aliasProblems.push(`opening split line ${i + 1}: needs "party,amount"`); continue; }
      const party = partyOfFreeText(nm, input.ledger, aliasKeys, aliasDisplay);
      if (collisions.has(party.key)) { errors.push(`opening split line ${i + 1}: "${nm}" matches two existing parties (${(collisions.get(party.key) ?? []).join(" / ")}) — merge or rename one first`); continue; }
      const cur = split.get(party.key) ?? { name: party.name, amount: 0 };
      cur.amount = sum2(cur.amount + amt);
      split.set(party.key, cur);
    }
    const splitTotal = sum2([...split.values()].reduce((a, v) => a + v.amount, 0));
    const residual = sum2(total - splitTotal);
    if (splitTotal > total + 0.004) errors.push(`opening split totals ${splitTotal} but the file's opening is only ${total} — the split must not exceed the opening`);
    const list: QardPlan["openingEntries"] = [];
    if (residual !== 0) list.push({ partyKey: "(opening)", partyName: openingPartyName(input.ledger), amount: residual, lineNo: 1 });
    [...split.entries()].sort((a, b) => a[0].localeCompare(b[0])).forEach(([key, v], i) => list.push({ partyKey: key, partyName: v.name, amount: v.amount, lineNo: i + 2 }));
    const partyIdOf = (o: PlannedOpening): string | undefined => (o.partyKey === "(opening)" ? partyByName.get(o.partyName) : partyByKey.get(o.partyKey))?.toString();
    let rows: OpeningComparison = { there: [], undone: [], replaced: [], missing: openingWrite ? list : [], conflicts: [] };
    let expectedTotal = total;
    if (state && (state.own.length || state.undone.length)) {
      rows = compareOpening(list, state, partyIdOf, total, split.size > 0);
      if (rows.missing.length && state.blockedBy) rows.conflicts.push(state.blockedBy);
      const write = rows.missing.length > 0 && rows.conflicts.length === 0;
      const undoneTotal = sum2(rows.undone.reduce((a, u) => a + u.amount, 0));
      expectedTotal = sum2(total - undoneTotal);
      const undoneNote = rows.undone.length
        ? `undone earlier, not brought back: ${rows.undone.map((u) => `${u.partyName} ${u.amount}`).join(", ")}; expected opening total ${total} − ${undoneTotal} = ${expectedTotal}, rows typed by hand not counted`
        : null;
      openingResume = {
        write,
        reason: rows.conflicts.length
          ? "the opening in the app differs from this plan — nothing is written"
          : [
              write
                ? rows.replaced.length ? "rows of this split take the place of undone ones" : "an earlier import wrote only part of the opening — the missing rows are added"
                : undoneNote ? null : "the opening is already complete",
              undoneNote,
            ].filter(Boolean).join("; "),
      };
      if (rows.conflicts.length) {
        errors.push(`the opening in the app differs from this plan (already there: ${rows.there.length}, missing: ${rows.missing.length}, conflicts: ${rows.conflicts.length}): ${rows.conflicts.join("; ")} — undo the wrong rows or correct the split CSV, then run again`);
      }
    }
    openingMissing = rows.missing;
    const write = openingResume ? openingResume.write : openingWrite && list.length > 0;
    const shown = (r: { partyName: string; amount: number }) => ({ party: r.partyName, amount: r.amount });
    opening = {
      amount: total,
      willWrite: write,
      parties: split.size,
      splitTotal,
      residual,
      reason: openingResume?.reason ?? (openingWrite ? (list.length ? "written as ADJUSTMENT entries (no cash effect)" : "opening is zero — nothing to write") : "not written (see openingBalance.reason)"),
      alreadyThere: rows.there.map(shown),
      willAdd: write ? rows.missing.map(shown) : [],
      undoneEarlier: rows.undone.map(shown),
      replacesUndone: write ? rows.replaced.map(shown) : [],
      expectedTotal,
      conflicts: rows.conflicts,
      lines: [
        ...(write ? [line("শুরুর বকেয়া যোগ হবে", someNames(rows.missing.map((o) => `${o.partyName} ${taka(o.amount)}`), LISTED_ROWS))] : []),
        ...(write ? await handDisbursementWarning(rows.missing, partyIdOf, qardTypeFor(input.ledger), parsed.opening.date) : []),
        ...dayWarnings,
      ],
    };
    if (write) {
      // An undone row keeps its line number (unique key), so a row that takes its place gets the next free one.
      const used = new Set(state?.usedLines);
      let next = Math.max(0, ...used, ...list.map((o) => o.lineNo)) + 1;
      openingEntries = rows.missing.map((o) => (used.has(o.lineNo) ? { ...o, lineNo: next++ } : o));
      for (const o of openingEntries) touch(o.partyKey, o.partyName, o.amount, false);
    }
  }
  return {
    aliasRows,
    aliasProblems,
    partyByKey,
    partyByName,
    newParties: [...seen.values()].sort((a, b) => b.rows - a.rows),
    matchedParties: matched.size,
    openingEntries,
    opening,
    openingResume,
    openingMissing,
    collisions: [...collisions].map(([key, parties]) => ({ key, parties })),
    errors,
  };
}

/** Opening rows named on the card and in the dry run; the rest is counted. */
const LISTED_ROWS = 10;

/** People about to get an opening row who already have a standing hand-typed disbursement of that amount. */
async function handDisbursementWarning(
  rows: readonly PlannedOpening[],
  partyIdOf: (o: PlannedOpening) => string | undefined,
  type: string,
  openingDay: Date,
): Promise<string[]> {
  const typed = await QardIouEntry.find({
    type, direction: "NEW_DISBURSEMENT", reversesEntryId: null, "source.system": { $ne: "EXIMUS" },
    date: { $gte: openingDay }, partyId: { $in: rows.map(partyIdOf).filter(Boolean) },
  }).select("partyId amount date").sort({ date: 1, _id: 1 }).lean();
  if (!typed.length) return [];
  const undone = new Set((await QardIouEntry.find({ reversesEntryId: { $in: typed.map((e) => e._id) } }).select("reversesEntryId").lean()).map((e) => String(e.reversesEntryId)));
  const hits = rows.flatMap((o) => typed
    .filter((e) => !undone.has(String(e._id)) && String(e.partyId) === partyIdOf(o) && Math.abs(e.amount - o.amount) < 0.005)
    .map((e) => `${o.partyName} ${taka(o.amount)} (${e.date.toISOString().slice(0, 10)})`));
  return hits.length ? [line("সতর্কতা, হাতে লেখা আছে কি না দেখুন", hits.join(", "))] : [];
}

/** Warnings when an opening was imported for ANOTHER day than this file's. */
async function openingDayWarnings(fileDay: string, imported: readonly ImportedOpening[]): Promise<string[]> {
  const out: string[] = [];
  const later = imported.find((o) => o.standing && o.dateKey > fileDay) ?? imported.find((o) => o.dateKey > fileDay);
  if (later) {
    out.push(line("সতর্কতা, ফাইলের শুরুর দিন আগের", `এই ফাইল শুরু ${fileDay}, কিন্তু ${later.dateKey} তারিখের শুরুর বকেয়া আগেই আমদানি করা হয়েছে${later.standing ? "। একই টাকা দুবার গোনা হতে পারে" : " (পরে বাতিল করা)"}`));
  }
  for (const o of imported.filter((x) => x.dateKey < fileDay)) {
    const missing = await missingOfStopped(o.batchIds);
    if (missing.length) {
      out.push(line("সতর্কতা, আগের থেমে যাওয়া আমদানির শুরুর বকেয়া বাকি", `${someNames(missing.map((m) => `${m.partyName} ${taka(m.amount)}`), LISTED_ROWS)}। শুরু ${o.dateKey}; এই ফাইলের শুরু ${fileDay}, তাই এটি তা যোগ করবে না`));
    }
  }
  return out;
}

/** Rows still missing from an opening whose import stopped: its newest upload compared with the register again. */
async function missingOfStopped(batchIds: readonly mongoose.Types.ObjectId[]): Promise<PlannedOpening[]> {
  const batches = await FinanceImportBatch.find({ _id: { $in: batchIds } }).sort({ createdAt: -1, _id: -1 }).select("+csvText +sidecarText +aliasText +openingSplitText");
  // A run that finished and wrote opening rows wrote all that were missing.
  if (!batches.length || batches.some((b) => b.status === "APPLIED" && b.appliedCounts?.opening)) return [];
  return (await plan(inputOf(batches[0]), false)).qard?.openingMissing ?? [];
}

/** Read the register up to `first` (the file's first imported day) and sort out what is this file's opening. */
async function loadOpeningState(
  ledger: string,
  branch: string,
  opening: { date: Date; dateKey: string },
  first: Date,
  declared: boolean,
): Promise<{ state: OpeningState; hasOpening: boolean; entryBefore: boolean; imported: ImportedOpening[] }> {
  type Row = Pick<IQardIouEntry, "_id" | "partyId" | "direction" | "amount" | "date" | "reversesEntryId" | "source" | "createdAt">;
  // Corrections of any date: one typed after the import may be dated later. A reversal carries its
  // original's date and direction, so both halves of an undone pair are in this read.
  const all = await QardIouEntry.find({ type: qardTypeFor(ledger), $or: [{ date: { $lte: first } }, { direction: "ADJUSTMENT" }] })
    .select("partyId direction amount date reversesEntryId source createdAt")
    .sort({ _id: 1 })
    .lean<Row[]>();
  const undone = new Set(all.filter((e) => e.reversesEntryId).map((e) => String(e.reversesEntryId)));
  const isOwn = (e: Row): boolean =>
    e.source?.system === "EXIMUS" && e.source.ledger === ledger && e.source.voucherNo === "OPENING" &&
    e.source.dateKey === opening.dateKey && (e.source.branch ?? "").trim().toLowerCase() === branch.trim().toLowerCase();
  const ownAll = all.filter(isOwn);
  const live = all.filter((e) => !e.reversesEntryId && !undone.has(String(e._id)));
  const own = live.filter(isOwn);
  const others = live.filter((e) => !isOwn(e));
  const ownUndone = ownAll.filter((e) => undone.has(String(e._id)));
  const importedAt = Math.min(...ownAll.map((e) => e.createdAt?.getTime() ?? 0));
  const byHand = others.filter((e) => e.direction === "ADJUSTMENT" && e.source?.system !== "EXIMUS" && (e.date <= opening.date || (e.createdAt?.getTime() ?? Infinity) >= importedAt));
  const isOpening = (e: Row): boolean => e.source?.system === "EXIMUS" && e.source.voucherNo === "OPENING" && e.date <= first;
  const importedByDay = new Map<string, ImportedOpening>();
  for (const e of all) {
    if (e.reversesEntryId || e.source?.system !== "EXIMUS" || e.source.voucherNo !== "OPENING") continue;
    const dateKey = e.source.dateKey ?? e.date.toISOString().slice(0, 10);
    const o = importedByDay.get(dateKey) ?? { dateKey, standing: false, batchIds: [] };
    o.standing ||= !undone.has(String(e._id));
    if (e.source.batchId) o.batchIds.push(e.source.batchId);
    importedByDay.set(dateKey, o);
  }
  const parties = await FinanceParty.find({ _id: { $in: [...ownAll, ...byHand].map((e) => e.partyId) } }).select("name").lean<Array<{ _id: mongoose.Types.ObjectId; name: string }>>();
  const nameOf = new Map(parties.map((p) => [String(p._id), p.name]));
  const standing = (e: Row): StandingOpening => ({ partyId: String(e.partyId), partyName: nameOf.get(String(e.partyId)) ?? String(e.partyId), amount: e.amount });
  const blockedBy = declared || others.some(isOpening)
    ? "the ledger also has another opening balance"
    : others.some((e) => e.direction !== "ADJUSTMENT" && e.date < opening.date) ? "the ledger has entries dated before the opening day" : null;
  return {
    state: {
      own: own.map(standing),
      undone: ownUndone.map(standing),
      byHand: byHand.map((e) => ({ ...standing(e), dateKey: e.date.toISOString().slice(0, 10), onOpeningDay: e.date <= opening.date })),
      usedLines: new Set(ownAll.map((e) => e.source?.lineNo ?? 0)),
      blockedBy,
    },
    // An imported opening counts also when it was undone (any opening day): no later file brings it back.
    hasOpening: all.some(isOpening) || live.some((e) => e.direction === "ADJUSTMENT" && e.date <= first),
    entryBefore: others.some((e) => e.date < first),
    imported: [...importedByDay.values()].sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
  };
}

/** `warn` false: planned only to compare its rows, without the warnings about other opening days. */
async function plan(input: EximusImportInput, warn = true): Promise<Planned> {
  const parsed = parseEximusCsv(input.csvText, { branch: input.branch ?? EXIMUS_DEFAULT_BRANCH, from: input.from ?? null, to: input.to ?? null });
  const { map: sidecar, conflicts } = parseSidecar(input.sidecarText);

  const control = isControlLedger(input.ledger);
  const vouchers = [...new Set(parsed.selected.map((r) => r.voucherNo).filter(Boolean))];
  const existingModel = (control ? QardIouEntry : FinancePosting) as typeof FinancePosting;
  const existing = vouchers.length
    ? await existingModel.find({ "source.system": "EXIMUS", "source.ledger": input.ledger, "source.voucherNo": { $in: vouchers } })
        .select("source.voucherNo source.lineNo source.branch source.dateKey")
        .lean<Array<{ source: { voucherNo: string; lineNo: number; branch?: string | null; dateKey?: string | null } }>>()
    : [];
  const existingKeys = new Set(existing.map((e) => sourceKey(e.source.branch ?? "", e.source.dateKey ?? "", e.source.voucherNo, e.source.lineNo)));

  const schoolIds = [...new Set([...sidecar.values()].map((e) => e.schoolId))];
  const students = schoolIds.length
    ? await Student.find({ schoolId: { $in: schoolIds } }).select("_id schoolId").lean<Array<{ _id: mongoose.Types.ObjectId; schoolId: string }>>()
    : [];
  const studentBySchoolId = new Map(students.map((s) => [s.schoolId, s._id]));

  const { pairs: aliasPairs, problems: aliasProblems } = parseAliasCsv(input.aliasText);
  const alias = buildAliasMap([...Object.entries(EXIMUS_PARTY_ALIASES), ...aliasPairs]);
  const partyIndex = control ? await loadPartyIndex() : null;
  const items: PlanItem[] = parsed.fatal
    ? []
    : control
      ? planQardIouImport({ parsed, ledger: input.ledger as "QARD_CONTROL" | "IOU_CONTROL", existingKeys, aliasKeys: alias.keys, aliasDisplay: alias.display, ambiguousKeys: new Set(partyIndex?.collisions.keys() ?? []) })
      : planEximusImport({
          parsed,
          ledger: input.ledger,
          existingKeys,
          sidecar,
          knownSchoolIds: new Set(studentBySchoolId.keys()),
        });

  let hasDeclaration = false;
  let postingBefore = false;
  let appBalanceDayBefore: number | null = null;
  let fileBalanceDayBefore: number | null = null;
  let checkDateKey: string | null = null;
  let openingState: OpeningState | null = null;
  let dayWarnings: string[] = [];
  if (parsed.opening && !parsed.fatal) {
    // When `from` cuts the file, the file's balance on (from − 1 day) is the Eximus running balance of the
    // last row (any branch — one shared running balance) dated before `from`, or the opening row if none.
    const cut = input.from && input.from > parsed.opening.dateKey ? input.from : null;
    const first = cut ? new Date(`${cut}T00:00:00.000Z`) : parsed.opening.date;
    checkDateKey = cut ?? parsed.opening.dateKey;
    fileBalanceDayBefore = parsed.opening.balance;
    if (cut) {
      const before = parsed.rows.filter((r) => r.dateKey < cut);
      if (before.length) fileBalanceDayBefore = before[before.length - 1].balance;
    }
    hasDeclaration = !!(await LedgerOpeningBalance.exists({ ledger: input.ledger }));
    if (control) {
      // A control ledger's opening is an ADJUSTMENT entry: a standing one on/before the file's first day (this importer's own, or typed by hand) is the opening.
      const found = await loadOpeningState(input.ledger, parsed.branchFilter, parsed.opening, first, hasDeclaration);
      hasDeclaration = hasDeclaration || found.hasOpening;
      postingBefore = found.entryBefore;
      if (warn) dayWarnings = await openingDayWarnings(parsed.opening.dateKey, found.imported);
      // A mixed-branch file's opening is not this branch's figure, so it cannot be compared.
      if (!otherBranches(parsed).length) openingState = found.state;
    } else {
      postingBefore = !!(await FinancePosting.exists({ date: { $lt: first }, $or: [{ mode: input.ledger }, { toLedger: input.ledger }] }));
    }
    appBalanceDayBefore = await ledgerBalanceAsOf(input.ledger, new Date(first.getTime() - 1));
  }
  const base: Planned = { parsed, items, studentBySchoolId, sidecarConflicts: conflicts, hasDeclaration, postingBefore, appBalanceDayBefore, fileBalanceDayBefore, checkDateKey, qard: null };
  if (control && !parsed.fatal && partyIndex) {
    const od = openingDecision(base, parsed.branchFilter);
    base.qard = await planQardExtras(input, parsed, items as QardPlanItem[], alias.display, alias.keys, aliasPairs.length, aliasProblems, od.write, openingState, dayWarnings, partyIndex, await windowGuard(input));
  }
  return base;
}

/**
 * Window guard: a Qard/IOU file must be cut at the SAME `to` day as the latest applied Cash/Bank import,
 * otherwise the cash side of its rows and the Cash/Bank files describe different periods.
 * Returns the refusal message, or null when it is fine (or no Cash/Bank import exists yet).
 */
async function windowGuard(input: EximusImportInput): Promise<string | null> {
  const ref = await FinanceImportBatch.findOne({ system: "EXIMUS", status: "APPLIED", ledger: { $in: ["CASH", "BANK"] } })
    .sort({ appliedAt: -1 })
    .select("ledger to fileName")
    .lean<{ ledger: string; to?: string | null; fileName: string } | null>();
  if (!ref) return null;
  const want = ref.to ?? null;
  const got = input.to ?? null;
  if (want === got) return null;
  return want
    ? `the latest applied ${ref.ledger} import ended on ${want}; run this Qard/IOU import with the same end day (--to ${want}), not ${got ?? "no end day"}`
    : `the latest applied ${ref.ledger} import had no end day (whole file); run this Qard/IOU import without --to, not --to ${got}`;
}

const otherBranches = (parsed: ParsedEximus): string[] => parsed.branchesInFile.filter((b) => b.toLowerCase() !== parsed.branchFilter.toLowerCase());

/**
 * The file's opening is written ONLY when the ledger has no opening declaration at all and no posting
 * before the file's first day (balance = latest opening ≤ date + ALL postings ≤ date, so a second
 * opening would double-count everything before it). A mixed-branch file's opening is not ours either.
 */
function openingDecision(p: Planned, branchFilter: string): { write: boolean; reason: string } {
  if (!p.parsed.opening) return { write: false, reason: "no opening row in the file" };
  if (p.qard?.openingResume) return p.qard.openingResume;
  if (p.hasDeclaration) return { write: false, reason: "the ledger already has an opening balance (or an imported one that was undone) — a later file does not write another (see openingCheck for any gap)" };
  if (p.postingBefore) return { write: false, reason: "the ledger already has postings dated before this file starts — an opening here would double-count them; set it by hand" };
  const others = otherBranches(p.parsed);
  if (others.length) return { write: false, reason: `file mixes other branches (${others.join(", ")}) — the opening is not the ${branchFilter} figure; set it by hand` };
  return { write: true, reason: "the ledger has no opening and nothing before this file" };
}

function newMoneyOf(p: Planned): EximusReport["newMoney"] {
  const rows = p.items.filter((i) => i.action === "NEW").map((i) => i.row);
  const days = rows.map((r) => r.dateKey).sort();
  return {
    in: sum2(rows.reduce((t, r) => t + r.deposit, 0)),
    out: sum2(rows.reduce((t, r) => t + r.withdrawal, 0)),
    firstDate: days[0] ?? null,
    lastDate: days[days.length - 1] ?? null,
  };
}

function buildReport(input: EximusImportInput, p: Planned): EximusReport {
  const count = (a: string) => p.items.filter((i) => i.action === a).length;
  const unmappedMap = new Map<string, UnmappedHead>();
  for (const it of p.items) {
    if (it.action !== "UNMAPPED") continue;
    const dir = it.row.deposit > 0 ? "IN" : "OUT";
    const head = headOf(it.row.particulars);
    const k = `${dir}|${head.toLowerCase()}`;
    const e = unmappedMap.get(k) ?? { head, direction: dir as "IN" | "OUT", count: 0, total: 0, sampleRowNos: [] };
    e.count++;
    e.total = sum2(e.total + (dir === "IN" ? it.row.deposit : it.row.withdrawal));
    if (e.sampleRowNos.length < 5) e.sampleRowNos.push(it.row.rowNo);
    unmappedMap.set(k, e);
  }
  const reasons = new Map<string, number>();
  for (const it of p.items) if (it.action === "SKIPPED") reasons.set(it.reason ?? "", (reasons.get(it.reason ?? "") ?? 0) + 1);
  const nf = p.items.filter((i) => i.studentNotLinked);
  const sidecar = parseSidecar(input.sidecarText).map;
  const branch = p.parsed.branchFilter;
  const od = openingDecision(p, branch);
  const opening = p.parsed.opening;
  const netOf = (a: string) => sum2(p.items.filter((i) => i.action === a).reduce((s, i) => s + net(i), 0));
  const exMap = new Map<string, { count: number; net: number }>();
  for (const it of p.items) {
    if (it.action !== "EXCLUDED") continue;
    const e = exMap.get(it.reason ?? "") ?? { count: 0, net: 0 };
    e.count++;
    e.net = sum2(e.net + net(it));
    exMap.set(it.reason ?? "", e);
  }
  const excludedNet = netOf("EXCLUDED");
  const otherBranchesNet = sum2(p.parsed.rows.filter((r) => r.branch.trim().toLowerCase() !== branch.trim().toLowerCase()).reduce((a, r) => a + (r.deposit - r.withdrawal), 0));
  const windowed = !!(input.from || input.to);
  const expectedAppClosing = p.parsed.closingBalance !== null && !windowed ? sum2(p.parsed.closingBalance - excludedNet - otherBranchesNet) : null;

  return {
    ledger: input.ledger,
    branch,
    fileName: input.fileName,
    rowsInFile: p.parsed.rows.length,
    rowsSelected: p.parsed.selected.length,
    newMoney: newMoneyOf(p),
    new: count("NEW"),
    duplicate: count("DUPLICATE"),
    unmapped: count("UNMAPPED"),
    skipped: count("SKIPPED"),
    invalid: count("INVALID"),
    excluded: count("EXCLUDED"),
    excludedReasons: [...exMap].map(([reason, v]) => ({ reason, count: v.count, net: v.net })),
    studentNotLinked: nf.length,
    outOfRange: p.parsed.outOfRange,
    unmappedHeads: [...unmappedMap.values()].sort((a, b) => b.total - a.total),
    skippedReasons: [...reasons].map(([reason, c]) => ({ reason, count: c })),
    invalidRows: p.items.filter((i) => i.action === "INVALID").slice(0, LIST_CAP).map((i) => ({ rowNo: i.row.rowNo, message: i.reason ?? "" })),
    studentNotLinkedRows: nf.slice(0, LIST_CAP).map((i) => ({ rowNo: i.row.rowNo, voucherNo: i.row.voucherNo, schoolId: sidecar.get(i.row.voucherNo)?.schoolId ?? null })),
    parseErrors: p.parsed.errors.slice(0, LIST_CAP),
    sidecarConflicts: p.sidecarConflicts,
    fatalError: p.parsed.fatal,
    openingBalance: opening ? { date: opening.dateKey, amount: opening.balance, willWrite: od.write, reason: od.reason } : null,
    openingCheck:
      opening && p.appBalanceDayBefore !== null && p.fileBalanceDayBefore !== null && p.checkDateKey
        ? {
            date: p.checkDateKey,
            fileOpening: p.fileBalanceDayBefore,
            appBalanceDayBefore: sum2(p.appBalanceDayBefore),
            difference: sum2(p.fileBalanceDayBefore - p.appBalanceDayBefore),
            matches: Math.abs(p.fileBalanceDayBefore - p.appBalanceDayBefore) < 0.005,
          }
        : null,
    closingCheck: {
      chainOk: p.parsed.chainBreaks.length === 0 && p.parsed.errors.length === 0,
      breakCount: p.parsed.chainBreaks.length,
      breaks: p.parsed.chainBreaks.slice(0, 20),
      footerCheck: footerCheck(p, input),
      fileClosing: p.parsed.closingBalance,
      unmappedNet: netOf("UNMAPPED"),
      skippedNet: netOf("SKIPPED"),
      invalidNet: netOf("INVALID"),
      excludedNet,
      otherBranchesNet,
      expectedAppClosing,
      appClosing: null,
      appMatchesExpected: null,
      note: "fileClosing = Eximus running balance on the last row (all branches). Unmapped/skipped/invalid nets are the part of this branch's movement NOT turned into postings. excludedNet is a KNOWN difference (owner ruling): once every ledger file (Cash, Bank, Online, Qard, IOU) is imported the app's closing must equal expectedAppClosing = fileClosing − excludedNet (− other branches' rows in a mixed file).",
    },
    qard: p.qard ? qardReport(input, p) : null,
  };
}

function qardReport(input: EximusImportInput, p: Planned): QardReport {
  const q = p.qard as QardPlan;
  const entries = p.items.filter((i) => i.action === "NEW").map((i) => (i as QardPlanItem).entry as PlannedQardEntry);
  const dis = entries.filter((e) => e.direction === "NEW_DISBURSEMENT");
  const rep = entries.filter((e) => e.direction === "REPAYMENT_RECEIVED");
  const cash = new Map<string, number>();
  for (const e of entries) cash.set(e.mode, sum2((cash.get(e.mode) ?? 0) + (e.direction === "NEW_DISBURSEMENT" ? -e.amount : e.amount)));
  return {
    type: qardTypeFor(input.ledger),
    newParties: q.newParties.map((n) => ({ name: n.name, rows: n.rows, net: n.net })),
    matchedParties: q.matchedParties,
    unassignedRows: entries.filter((e) => e.partyKey === UNASSIGNED_PARTY_KEY).length,
    disbursements: { count: dis.length, total: sum2(dis.reduce((a, e) => a + e.amount, 0)) },
    repayments: { count: rep.length, total: sum2(rep.reduce((a, e) => a + e.amount, 0)) },
    cashSide: [...cash].map(([mode, n]) => ({ mode, net: n })),
    opening: q.opening,
    aliasRows: q.aliasRows,
    aliasProblems: q.aliasProblems.slice(0, LIST_CAP),
    collisions: q.collisions,
    ambiguousRows: p.items.filter((i) => i.action === "AMBIGUOUS_PARTY").slice(0, LIST_CAP).map((i) => ({ rowNo: i.row.rowNo, voucherNo: i.row.voucherNo, message: i.reason ?? "" })),
    honorificOnlyRows: (p.items as QardPlanItem[]).filter((i) => i.action === "NEW" && i.entry?.honorificOnly).slice(0, LIST_CAP).map((i) => ({ rowNo: i.row.rowNo, voucherNo: i.row.voucherNo, text: (i.entry as PlannedQardEntry).partyName })),
    errors: q.errors,
  };
}

function footerCheck(p: Planned, input: EximusImportInput): EximusReport["closingCheck"]["footerCheck"] {
  const t = p.parsed.declaredTotals;
  if (!t || input.from || input.to) return null;
  const dep = sum2(p.parsed.rows.reduce((a, r) => a + r.deposit, 0));
  const wd = sum2(p.parsed.rows.reduce((a, r) => a + r.withdrawal, 0));
  return {
    depositMatches: Math.abs(dep - t.deposit) < 0.005,
    withdrawalMatches: Math.abs(wd - t.withdrawal) < 0.005,
    closingMatches: p.parsed.closingBalance !== null && Math.abs(p.parsed.closingBalance - t.closing) < 0.005,
  };
}

function countsOf(r: EximusReport): IImportCounts {
  return { rows: r.rowsSelected, new: r.new, duplicate: r.duplicate, unmapped: r.unmapped, skipped: r.skipped, studentNotFound: r.studentNotLinked, invalid: r.invalid, excluded: r.excluded };
}

/** Parse + plan + report IN MEMORY: writes nothing at all (no batch, no stored CSV, no posting). */
export async function previewImport(input: EximusImportInput): Promise<EximusReport> {
  assertInput(input);
  return buildReport(input, await plan(input));
}

/** previewImport + store a DRY_RUN batch (with the upload) so `apply(batchId)` writes what was shown. Writes no posting. */
export async function dryRun(
  input: EximusImportInput,
  actor: FinanceActor,
): Promise<{ batch: IFinanceImportBatch; report: EximusReport }> {
  const report = await previewImport(input);
  if (report.fatalError) throw new FinanceError(`ফাইল পড়া যায়নি: ${report.fatalError}`);
  if (report.qard?.errors.length) throw new FinanceError(`Qard/IOU আমদানি বন্ধ: ${report.qard.errors.join("; ")}`);
  const p = { parsed: { branchFilter: report.branch } };
  const batch = await FinanceImportBatch.create({
    system: "EXIMUS",
    ledger: input.ledger,
    branch: p.parsed.branchFilter,
    fileName: input.fileName.trim(),
    status: "DRY_RUN",
    counts: countsOf(report),
    reportJson: JSON.stringify(report),
    csvText: input.csvText,
    sidecarText: input.sidecarText ?? null,
    aliasText: input.aliasText ?? null,
    openingSplitText: input.openingSplitText ?? null,
    from: input.from ?? null,
    to: input.to ?? null,
    createdByUserId: actor.userId,
  });
  return { batch, report };
}

/** An APPLYING batch older than this was cut off (restart) and may be applied again. */
export const LOCK_STALE_MS = 15 * 60 * 1000;

/**
 * Write the batch's NEW rows (append-only). Takes a per-ledger lock first (batch DRY_RUN → APPLYING;
 * a partial unique index allows one APPLYING batch per ledger), re-plans against the live DB so a
 * re-run adds nothing, and on any failure puts the batch back to DRY_RUN — what was already written
 * is simply skipped by the next plan, so a failed apply is safe to run again.
 */
export async function apply(
  batchId: string,
  actor: FinanceActor,
): Promise<{ batch: IFinanceImportBatch; written: number; openingWritten: boolean; report: EximusReport }> {
  // Writing imported money is the Principal's; the dry run stays open to whoever may upload.
  assertPrincipalForChange(actor);
  if (!mongoose.isValidObjectId(batchId) || !batchId) throw new FinanceError("আমদানি ব্যাচ বৈধ নয়");
  const probe = await FinanceImportBatch.findById(batchId).select("ledger status");
  if (!probe) throw new FinanceError("আমদানি ব্যাচ পাওয়া যায়নি");
  if (probe.status === "APPLIED") throw new FinanceError("এই ব্যাচ আগেই প্রয়োগ করা হয়েছে");
  let batch: (IFinanceImportBatch & { csvText?: string; sidecarText?: string | null }) | null;
  try {
    batch = await FinanceImportBatch.findOneAndUpdate(
      { _id: batchId, $or: [{ status: "DRY_RUN" }, { status: "APPLYING", applyingAt: { $lt: new Date(Date.now() - LOCK_STALE_MS) } }] },
      { $set: { status: "APPLYING", applyingAt: new Date() } },
      { new: true },
    ).select("+csvText +sidecarText +aliasText +openingSplitText");
  } catch (e) {
    if (/E11000|duplicate key/i.test(String((e as Error)?.message))) throw new FinanceError("এই লেজারে আরেকটি আমদানি এখন চলছে — একটু পরে আবার চেষ্টা করুন");
    throw e;
  }
  if (!batch) throw new FinanceError("এই ব্যাচ এখন অন্যজন প্রয়োগ করছেন বা আগেই প্রয়োগ হয়েছে");
  try {
    return await applyLocked(batch, actor);
  } catch (e) {
    await FinanceImportBatch.updateOne({ _id: batch._id, status: "APPLYING" }, { $set: { status: "DRY_RUN", applyingAt: null } });
    throw e;
  }
}

/** The stored upload of a batch. */
function inputOf(batch: IFinanceImportBatch & { csvText?: string; sidecarText?: string | null }): EximusImportInput {
  return {
    csvText: batch.csvText ?? "",
    fileName: batch.fileName,
    ledger: batch.ledger,
    branch: batch.branch,
    sidecarText: batch.sidecarText ?? null,
    aliasText: batch.aliasText ?? null,
    openingSplitText: batch.openingSplitText ?? null,
    from: batch.from ?? null,
    to: batch.to ?? null,
  };
}

/** A batch as it stands: its stored upload and what applying it would write now. Writes nothing. */
export async function importState(batchId: string) {
  const batch = await FinanceImportBatch.findById(batchId).select("+csvText +sidecarText +aliasText +openingSplitText");
  if (!batch) throw new FinanceError("আমদানি ব্যাচ পাওয়া যায়নি");
  const upload = inputOf(batch);
  return {
    status: batch.status,
    applyingAt: batch.applyingAt ?? null,
    ledger: batch.ledger,
    branch: batch.branch,
    fileName: batch.fileName,
    upload,
    report: await previewImport(upload),
  };
}

async function applyLocked(
  batch: IFinanceImportBatch & { csvText?: string; sidecarText?: string | null },
  actor: FinanceActor,
): Promise<{ batch: IFinanceImportBatch; written: number; openingWritten: boolean; report: EximusReport }> {
  const input = inputOf(batch);
  assertInput(input);
  const p = await plan(input);
  if (p.parsed.fatal) throw new FinanceError(`ফাইল পড়া যায়নি: ${p.parsed.fatal}`);
  const report = buildReport(input, p);
  if (report.qard?.errors.length) throw new FinanceError(`Qard/IOU আমদানি বন্ধ: ${report.qard.errors.join("; ")}`);

  const control = isControlLedger(input.ledger);
  const docs = (control ? [] : p.items)
    .filter((i) => i.action === "NEW" && i.posting)
    .map((i) => {
      const x = i.posting!;
      return {
        date: x.date,
        kind: x.kind,
        mode: x.mode,
        amount: x.amount,
        note: x.note,
        studentId: x.studentLinked && x.studentSchoolId ? (p.studentBySchoolId.get(x.studentSchoolId) ?? null) : null,
        feeLines: x.kind === "FEE_COLLECTION" ? [{ head: x.feeHead, amount: x.amount }] : undefined,
        incomeHead: x.incomeHead,
        expenseHead: x.expenseHead,
        movementHead: x.kind === "TRANSFER" ? x.movementHead : null,
        toLedger: x.toLedger,
        source: {
          system: "EXIMUS",
          ledger: input.ledger,
          voucherNo: i.row.voucherNo,
          lineNo: i.row.lineNo,
          dateKey: i.row.dateKey,
          branch: i.row.branch,
          batchId: batch._id,
          student: x.studentSchoolId ? { schoolId: x.studentSchoolId, name: x.studentName } : null,
        },
        enteredByUserId: actor.userId,
      };
    });

  // Opening first: if the postings then fail half-way the opening is already right and a re-run only adds the rest.
  const od = openingDecision(p, p.parsed.branchFilter);
  let openingWritten = false;
  let partiesCreated = 0;
  let entriesWritten = 0;
  if (control && p.qard) {
    const w = await writeQardEntries(input, p, batch, actor, od.write);
    partiesCreated = w.partiesCreated;
    entriesWritten = w.entries;
    openingWritten = w.openingWritten;
  } else if (od.write && p.parsed.opening) {
    await setOpeningBalance(
      { ledger: input.ledger, amount: p.parsed.opening.balance, effectiveDate: p.parsed.opening.date, note: `Eximus opening (${input.fileName})` },
      actor,
      { importBatchId: batch._id },
    );
    openingWritten = true;
  }
  if (docs.length) await FinancePosting.insertMany(docs, { ordered: true });
  const written = docs.length + entriesWritten;

  // After the write: the app's balance on the file's last day (compare with expectedAppClosing once every ledger file is in).
  const last = p.parsed.rows.length ? p.parsed.rows[p.parsed.rows.length - 1].dateKey : p.parsed.opening?.dateKey;
  if (last) {
    const appClosing = sum2(await ledgerBalanceAsOf(input.ledger, new Date(`${last}T23:59:59.999Z`)));
    report.closingCheck.appClosing = appClosing;
    report.closingCheck.appMatchesExpected = report.closingCheck.expectedAppClosing === null ? null : Math.abs(appClosing - report.closingCheck.expectedAppClosing) < 0.005;
  }

  batch.status = "APPLIED";
  batch.applyingAt = null;
  batch.appliedByUserId = new mongoose.Types.ObjectId(actor.userId);
  batch.appliedAt = new Date();
  batch.appliedCounts = { postings: written, opening: openingWritten, parties: partiesCreated };
  batch.counts = countsOf(report);
  batch.reportJson = JSON.stringify(report);
  await batch.save();

  await writeAudit({
    eventKind: "FINANCE_IMPORT_APPLIED",
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: batch._id,
    targetKind: "FinanceImportBatch",
    meta: { ledger: input.ledger, branch: batch.branch, postings: written, parties: partiesCreated, opening: openingWritten, duplicate: report.duplicate, unmapped: report.unmapped },
  });
  return { batch, written, openingWritten, report };
}

/**
 * Qard/IOU apply: create the parties the dry run listed as new (ONLY here), then the entries —
 * the 1-Jan opening ADJUSTMENT(s) first, then the movements, all stamped with source=EXIMUS so a
 * re-run adds nothing. One entry carries BOTH the cash side and the control side (D-#233): no
 * FinancePosting is written for it.
 */
async function writeQardEntries(
  input: EximusImportInput,
  p: Planned,
  batch: IFinanceImportBatch,
  actor: FinanceActor,
  openingOk: boolean,
): Promise<{ partiesCreated: number; entries: number; openingWritten: boolean }> {
  const q = p.qard as QardPlan;
  const type = qardTypeFor(input.ledger);
  const byKey = new Map(q.partyByKey);
  const byName = new Map(q.partyByName);
  let partiesCreated = 0;
  const idFor = (key: string, name: string): mongoose.Types.ObjectId | undefined =>
    key === UNASSIGNED_PARTY_KEY || key === "(opening)" ? byName.get(name) : byKey.get(key);
  for (const np of q.newParties) {
    if (idFor(np.key, np.name)) continue;
    const pseudo = np.key === UNASSIGNED_PARTY_KEY || np.key === "(opening)";
    const created = await FinanceParty.create({ name: np.name, kind: pseudo ? "ORG" : "INDIVIDUAL", note: `Created by Eximus import (${input.fileName})`, enteredByUserId: actor.userId, importBatchId: batch._id });
    partiesCreated++;
    byName.set(np.name, created._id);
    if (!pseudo) byKey.set(np.key, created._id);
  }
  const source = (voucherNo: string, lineNo: number, dateKey: string, branch: string) => ({ system: "EXIMUS", ledger: input.ledger, voucherNo, lineNo, dateKey, branch, batchId: batch._id });
  const docs: Array<Record<string, unknown>> = [];
  let openingWritten = false;
  if (openingOk && p.parsed.opening) {
    for (const o of q.openingEntries) {
      const partyId = idFor(o.partyKey, o.partyName);
      if (!partyId) throw new FinanceError(`পার্টি তৈরি হয়নি: ${o.partyName}`);
      docs.push({
        partyId, type, direction: "ADJUSTMENT", amount: o.amount, date: p.parsed.opening.date, mode: "CASH",
        note: `Eximus opening (${input.fileName})`,
        source: source("OPENING", o.lineNo, p.parsed.opening.dateKey, p.parsed.branchFilter),
        enteredByUserId: actor.userId,
      });
    }
    openingWritten = docs.length > 0;
  }
  for (const it of p.items as QardPlanItem[]) {
    if (it.action !== "NEW" || !it.entry) continue;
    const e = it.entry;
    const partyId = idFor(e.partyKey, e.partyName);
    if (!partyId) throw new FinanceError(`পার্টি তৈরি হয়নি: ${e.partyName}`);
    docs.push({
      partyId, type: e.type, direction: e.direction, amount: e.amount, date: e.date, mode: e.mode, note: e.note,
      source: source(it.row.voucherNo, it.row.lineNo, it.row.dateKey, it.row.branch),
      enteredByUserId: actor.userId,
    });
  }
  if (docs.length) await QardIouEntry.insertMany(docs, { ordered: true });
  return { partiesCreated, entries: docs.length, openingWritten };
}

/** One page of import batches, newest first (D-#761). */
export async function batchesPage(args: PageArgs): Promise<Page<IFinanceImportBatch>> {
  return queryPage<IFinanceImportBatch, IFinanceImportBatch>(FinanceImportBatch, { kind: { $ne: "CHECK" } }, { createdAt: -1 }, args, (docs) => docs);
}

/**
 * Link imported fee postings to their Student AFTER the import (no reversal): sets `studentId`
 * ONLY where it is still null and the posting's source.student.schoolId matches a roster student.
 * Optionally limited to one school id. Nothing else on the posting changes. Returns the count linked.
 */
export async function linkImportedStudents(schoolId: string | null, actor: FinanceActor): Promise<number> {
  const filter: Record<string, unknown> = { "source.system": "EXIMUS", kind: "FEE_COLLECTION", studentId: null, "source.student.schoolId": { $exists: true, $ne: null } };
  if (schoolId && schoolId.trim()) filter["source.student.schoolId"] = schoolId.trim();
  const ids = (await FinancePosting.distinct("source.student.schoolId", filter)) as string[];
  let linked = 0;
  const all = !schoolId || !schoolId.trim();
  if (!ids.length) return finish(all ? await linkReversalsOfLinked() : 0);
  const students = await Student.find({ schoolId: { $in: ids } }).select("_id schoolId").lean<Array<{ _id: mongoose.Types.ObjectId; schoolId: string }>>();
  for (const st of students) {
    const r = await FinancePosting.updateMany(
      { "source.system": "EXIMUS", kind: "FEE_COLLECTION", studentId: null, "source.student.schoolId": st.schoolId },
      { $set: { studentId: st._id } },
    );
    linked += r.modifiedCount;
  }
  if (all) linked += await linkReversalsOfLinked();
  return finish(linked);

  async function finish(n: number): Promise<number> {
    if (n > 0) {
      await writeAudit({
        eventKind: "FINANCE_IMPORT_STUDENTS_LINKED",
        actorId: actor.userId,
        actorRole: actor.role,
        targetKind: "FinancePosting",
        meta: { linked: n, schoolId: schoolId ?? null },
      });
    }
    return n;
  }
}

/** A reversal of an imported fee posting takes the student its original now has (older reversals carry no source.student). */
async function linkReversalsOfLinked(): Promise<number> {
  const revs = await FinancePosting.find({ kind: "FEE_COLLECTION", studentId: null, reversesPostingId: { $ne: null } })
    .select("_id reversesPostingId")
    .lean<Array<{ _id: mongoose.Types.ObjectId; reversesPostingId: mongoose.Types.ObjectId }>>();
  if (!revs.length) return 0;
  const originals = await FinancePosting.find({ _id: { $in: revs.map((r) => r.reversesPostingId) }, "source.system": "EXIMUS", studentId: { $ne: null } })
    .select("_id studentId")
    .lean<Array<{ _id: mongoose.Types.ObjectId; studentId: mongoose.Types.ObjectId }>>();
  const byId = new Map(originals.map((o) => [String(o._id), o.studentId]));
  let n = 0;
  for (const r of revs) {
    const sid = byId.get(String(r.reversesPostingId));
    if (!sid) continue;
    n += (await FinancePosting.updateOne({ _id: r._id, studentId: null }, { $set: { studentId: sid } })).modifiedCount;
  }
  return n;
}
