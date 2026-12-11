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
 *       Never edits or deletes a posting (D-#224).
 *   previewImport(file)  → the same report in memory: writes NOTHING (used by the CLI dry run).
 * Identity/operational plane; no corpus path (ADR-005). RBAC is the resolver's concern.
 */
import mongoose from "mongoose";
import { LEDGER_KINDS, EXIMUS_DEFAULT_BRANCH } from "@scd/shared";
import { FinancePosting } from "../models/FinancePosting";
import { FinanceImportBatch, type IFinanceImportBatch, type IImportCounts } from "../models/FinanceImportBatch";
import { LedgerOpeningBalance } from "../models/LedgerOpeningBalance";
import { Student } from "../../foundation/models/Student";
import { FinanceError, setOpeningBalance, ledgerBalanceAsOf, type FinanceActor } from "./FinanceLedgerService";
import { parseEximusCsv, type ParsedEximus } from "../eximusParser";
import { planEximusImport, parseSidecar, headOf, sourceKey, type PlanItem } from "../eximusImportPlan";
import { queryPage, type Page, type PageArgs } from "../../../lib/paging";
import { writeAudit } from "../../platform/services/AuditService";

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
    note: string;
  };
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
}

async function plan(input: EximusImportInput): Promise<Planned> {
  const parsed = parseEximusCsv(input.csvText, { branch: input.branch ?? EXIMUS_DEFAULT_BRANCH, from: input.from ?? null, to: input.to ?? null });
  const { map: sidecar, conflicts } = parseSidecar(input.sidecarText);

  const vouchers = [...new Set(parsed.selected.map((r) => r.voucherNo).filter(Boolean))];
  const existing = vouchers.length
    ? await FinancePosting.find({ "source.system": "EXIMUS", "source.ledger": input.ledger, "source.voucherNo": { $in: vouchers } })
        .select("source.voucherNo source.lineNo source.branch source.dateKey")
        .lean<Array<{ source: { voucherNo: string; lineNo: number; branch?: string | null; dateKey?: string | null } }>>()
    : [];
  const existingKeys = new Set(existing.map((e) => sourceKey(e.source.branch ?? "", e.source.dateKey ?? "", e.source.voucherNo, e.source.lineNo)));

  const schoolIds = [...new Set([...sidecar.values()].map((e) => e.schoolId))];
  const students = schoolIds.length
    ? await Student.find({ schoolId: { $in: schoolIds } }).select("_id schoolId").lean<Array<{ _id: mongoose.Types.ObjectId; schoolId: string }>>()
    : [];
  const studentBySchoolId = new Map(students.map((s) => [s.schoolId, s._id]));

  const items = parsed.fatal
    ? []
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
  if (parsed.opening && !parsed.fatal) {
    // When `from` cuts the file, the file's balance on (from − 1 day) is the Eximus running balance of the
    // last row (any branch — one shared running balance) dated before `from`, or the opening row if none.
    const cut = input.from && input.from > parsed.opening.dateKey ? input.from : null;
    const first = cut ? new Date(`${cut}T00:00:00+06:00`) : parsed.opening.date;
    checkDateKey = cut ?? parsed.opening.dateKey;
    fileBalanceDayBefore = parsed.opening.balance;
    if (cut) {
      const before = parsed.rows.filter((r) => r.dateKey < cut);
      if (before.length) fileBalanceDayBefore = before[before.length - 1].balance;
    }
    hasDeclaration = !!(await LedgerOpeningBalance.exists({ ledger: input.ledger }));
    postingBefore = !!(await FinancePosting.exists({ date: { $lt: first }, $or: [{ mode: input.ledger }, { toLedger: input.ledger }] }));
    appBalanceDayBefore = await ledgerBalanceAsOf(input.ledger, new Date(first.getTime() - 1));
  }
  return { parsed, items, studentBySchoolId, sidecarConflicts: conflicts, hasDeclaration, postingBefore, appBalanceDayBefore, fileBalanceDayBefore, checkDateKey };
}

/**
 * The file's opening is written ONLY when the ledger has no opening declaration at all and no posting
 * before the file's first day (balance = latest opening ≤ date + ALL postings ≤ date, so a second
 * opening would double-count everything before it). A mixed-branch file's opening is not ours either.
 */
function openingDecision(p: Planned, branchFilter: string): { write: boolean; reason: string } {
  if (!p.parsed.opening) return { write: false, reason: "no opening row in the file" };
  if (p.hasDeclaration) return { write: false, reason: "the ledger already has an opening balance — a later file does not write another (see openingCheck for any gap)" };
  if (p.postingBefore) return { write: false, reason: "the ledger already has postings dated before this file starts — an opening here would double-count them; set it by hand" };
  const others = p.parsed.branchesInFile.filter((b) => b.toLowerCase() !== branchFilter.toLowerCase());
  if (others.length) return { write: false, reason: `file mixes other branches (${others.join(", ")}) — the opening is not the ${branchFilter} figure; set it by hand` };
  return { write: true, reason: "the ledger has no opening and nothing before this file" };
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

  return {
    ledger: input.ledger,
    branch,
    fileName: input.fileName,
    rowsInFile: p.parsed.rows.length,
    rowsSelected: p.parsed.selected.length,
    new: count("NEW"),
    duplicate: count("DUPLICATE"),
    unmapped: count("UNMAPPED"),
    skipped: count("SKIPPED"),
    invalid: count("INVALID"),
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
      note: "fileClosing = Eximus running balance on the last row (all branches). Unmapped/skipped/invalid nets are the part of this branch's movement NOT turned into postings.",
    },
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
  return { rows: r.rowsSelected, new: r.new, duplicate: r.duplicate, unmapped: r.unmapped, skipped: r.skipped, studentNotFound: r.studentNotLinked, invalid: r.invalid };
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
    from: input.from ?? null,
    to: input.to ?? null,
    createdByUserId: actor.userId,
  });
  return { batch, report };
}

const LOCK_STALE_MS = 15 * 60 * 1000;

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
  if (!mongoose.isValidObjectId(batchId) || !batchId) throw new FinanceError("আমদানি ব্যাচ বৈধ নয়");
  const probe = await FinanceImportBatch.findById(batchId).select("ledger status");
  if (!probe) throw new FinanceError("আমদানি ব্যাচ পাওয়া যায়নি");
  if (probe.status === "APPLIED") throw new FinanceError("এই ব্যাচ আগেই প্রয়োগ করা হয়েছে");
  if (probe.ledger !== "CASH" && probe.ledger !== "BANK" && probe.ledger !== "ONLINE") {
    throw new FinanceError("Qard/IOU আমদানি পরবর্তী ধাপে (S4) আসছে");
  }
  let batch: (IFinanceImportBatch & { csvText?: string; sidecarText?: string | null }) | null;
  try {
    batch = await FinanceImportBatch.findOneAndUpdate(
      { _id: batchId, $or: [{ status: "DRY_RUN" }, { status: "APPLYING", applyingAt: { $lt: new Date(Date.now() - LOCK_STALE_MS) } }] },
      { $set: { status: "APPLYING", applyingAt: new Date() } },
      { new: true },
    ).select("+csvText +sidecarText");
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

async function applyLocked(
  batch: IFinanceImportBatch & { csvText?: string; sidecarText?: string | null },
  actor: FinanceActor,
): Promise<{ batch: IFinanceImportBatch; written: number; openingWritten: boolean; report: EximusReport }> {
  const input: EximusImportInput = {
    csvText: batch.csvText ?? "",
    fileName: batch.fileName,
    ledger: batch.ledger,
    branch: batch.branch,
    sidecarText: batch.sidecarText ?? null,
    from: batch.from ?? null,
    to: batch.to ?? null,
  };
  assertInput(input);
  const p = await plan(input);
  if (p.parsed.fatal) throw new FinanceError(`ফাইল পড়া যায়নি: ${p.parsed.fatal}`);
  const report = buildReport(input, p);

  const docs = p.items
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
  if (od.write && p.parsed.opening) {
    await setOpeningBalance(
      { ledger: input.ledger, amount: p.parsed.opening.balance, effectiveDate: p.parsed.opening.date, note: `Eximus opening (${input.fileName})` },
      actor,
    );
    openingWritten = true;
  }
  if (docs.length) await FinancePosting.insertMany(docs, { ordered: true });

  batch.status = "APPLIED";
  batch.applyingAt = null;
  batch.appliedByUserId = new mongoose.Types.ObjectId(actor.userId);
  batch.appliedAt = new Date();
  batch.appliedCounts = { postings: docs.length, opening: openingWritten };
  batch.counts = countsOf(report);
  batch.reportJson = JSON.stringify(report);
  await batch.save();

  await writeAudit({
    eventKind: "FINANCE_IMPORT_APPLIED",
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: batch._id,
    targetKind: "FinanceImportBatch",
    meta: { ledger: input.ledger, branch: batch.branch, postings: docs.length, opening: openingWritten, duplicate: report.duplicate, unmapped: report.unmapped },
  });
  return { batch, written: docs.length, openingWritten, report };
}

/** One page of import batches, newest first (D-#761). */
export async function batchesPage(args: PageArgs): Promise<Page<IFinanceImportBatch>> {
  return queryPage<IFinanceImportBatch, IFinanceImportBatch>(FinanceImportBatch, {}, { createdAt: -1 }, args, (docs) => docs);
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
