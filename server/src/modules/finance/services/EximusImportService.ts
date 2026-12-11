/**
 * EximusImportService (finance adoption S1) — import an Eximus per-ledger CSV into the
 * finance ledgers. Two steps, both safe to repeat:
 *   dryRun(file, ledger) → stores a DRY_RUN FinanceImportBatch + returns the report
 *       {new, duplicate, unmapped, studentNotFound, openingBalance, closingCheck, …}; writes NO posting.
 *   apply(batchId)       → re-plans against the live DB (so a re-run creates nothing new) and
 *       writes the NEW rows as APPEND-ONLY postings stamped source={EXIMUS, voucherNo, lineNo,
 *       branch, batchId}, plus the LedgerOpeningBalance from the first row when none exists
 *       for that date. Never edits or deletes a posting (D-#224).
 * Identity/operational plane; no corpus path (ADR-005). RBAC is the resolver's concern.
 */
import mongoose from "mongoose";
import { LEDGER_KINDS, EXIMUS_DEFAULT_BRANCH } from "@scd/shared";
import { FinancePosting } from "../models/FinancePosting";
import { FinanceImportBatch, type IFinanceImportBatch, type IImportCounts } from "../models/FinanceImportBatch";
import { LedgerOpeningBalance } from "../models/LedgerOpeningBalance";
import { Student } from "../../foundation/models/Student";
import { FinanceError, setOpeningBalance, type FinanceActor } from "./FinanceLedgerService";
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
  openingBalance: { date: string; amount: number; willWrite: boolean; reason: string } | null;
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
}

interface Planned {
  parsed: ParsedEximus;
  items: PlanItem[];
  studentBySchoolId: Map<string, mongoose.Types.ObjectId>;
  sidecarConflicts: number;
  openingExists: boolean;
}

async function plan(input: EximusImportInput): Promise<Planned> {
  const parsed = parseEximusCsv(input.csvText, { branch: input.branch ?? EXIMUS_DEFAULT_BRANCH, from: input.from ?? null, to: input.to ?? null });
  const { map: sidecar, conflicts } = parseSidecar(input.sidecarText);

  const vouchers = [...new Set(parsed.selected.map((r) => r.voucherNo).filter(Boolean))];
  const existing = vouchers.length
    ? await FinancePosting.find({ "source.system": "EXIMUS", "source.ledger": input.ledger, "source.voucherNo": { $in: vouchers } })
        .select("source.voucherNo source.lineNo")
        .lean<Array<{ source: { voucherNo: string; lineNo: number } }>>()
    : [];
  const existingKeys = new Set(existing.map((e) => sourceKey(e.source.voucherNo, e.source.lineNo)));

  const schoolIds = [...new Set([...sidecar.values()].map((e) => e.schoolId))];
  const students = schoolIds.length
    ? await Student.find({ schoolId: { $in: schoolIds } }).select("_id schoolId").lean<Array<{ _id: mongoose.Types.ObjectId; schoolId: string }>>()
    : [];
  const studentBySchoolId = new Map(students.map((s) => [s.schoolId, s._id]));

  const items = planEximusImport({
    parsed,
    ledger: input.ledger,
    existingKeys,
    sidecar,
    knownSchoolIds: new Set(studentBySchoolId.keys()),
  });

  const openingExists = parsed.opening
    ? !!(await LedgerOpeningBalance.findOne({ ledger: input.ledger, effectiveDate: parsed.opening.date }).lean())
    : false;
  return { parsed, items, studentBySchoolId, sidecarConflicts: conflicts, openingExists };
}

/** Opening is written only for a single-branch file (a mixed ledger's opening is not ours). */
function openingDecision(p: Planned, branchFilter: string): { write: boolean; reason: string } {
  if (!p.parsed.opening) return { write: false, reason: "no opening row in the file" };
  if (p.openingExists) return { write: false, reason: "an opening already exists for that date" };
  const others = p.parsed.branchesInFile.filter((b) => b.toLowerCase() !== branchFilter.toLowerCase());
  if (others.length) return { write: false, reason: `file mixes other branches (${others.join(", ")}) — the opening is not the ${branchFilter} figure; set it by hand` };
  return { write: true, reason: "no opening exists for that date" };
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
    openingBalance: opening ? { date: opening.dateKey, amount: opening.balance, willWrite: od.write, reason: od.reason } : null,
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

/** Parse + plan + report; stores a DRY_RUN batch. Writes no posting. */
export async function dryRun(
  input: EximusImportInput,
  actor: FinanceActor,
): Promise<{ batch: IFinanceImportBatch; report: EximusReport }> {
  assertInput(input);
  const p = await plan(input);
  if (!p.parsed.opening && p.parsed.errors.length) throw new FinanceError(`ফাইল পড়া যায়নি: ${p.parsed.errors[0].message}`);
  const report = buildReport(input, p);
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

/** Write the batch's NEW rows (append-only). Re-plans against the live DB: re-running adds nothing. */
export async function apply(
  batchId: string,
  actor: FinanceActor,
): Promise<{ batch: IFinanceImportBatch; written: number; openingWritten: boolean; report: EximusReport }> {
  if (!mongoose.isValidObjectId(batchId) || !batchId) throw new FinanceError("আমদানি ব্যাচ বৈধ নয়");
  const batch = await FinanceImportBatch.findById(batchId).select("+csvText +sidecarText");
  if (!batch) throw new FinanceError("আমদানি ব্যাচ পাওয়া যায়নি");
  if (batch.status === "APPLIED") throw new FinanceError("এই ব্যাচ আগেই প্রয়োগ করা হয়েছে");
  if (batch.ledger !== "CASH" && batch.ledger !== "BANK" && batch.ledger !== "ONLINE") {
    throw new FinanceError("Qard/IOU আমদানি পরবর্তী ধাপে (S4) আসছে");
  }
  const input: EximusImportInput = {
    csvText: batch.csvText ?? "",
    fileName: batch.fileName,
    ledger: batch.ledger,
    branch: batch.branch,
    sidecarText: batch.sidecarText ?? null,
    from: batch.from ?? null,
    to: batch.to ?? null,
  };
  const p = await plan(input);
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
          branch: i.row.branch,
          batchId: batch._id,
          student: x.studentSchoolId ? { schoolId: x.studentSchoolId, name: x.studentName } : null,
        },
        enteredByUserId: actor.userId,
      };
    });
  if (docs.length) await FinancePosting.insertMany(docs, { ordered: true });

  const od = openingDecision(p, p.parsed.branchFilter);
  let openingWritten = false;
  if (od.write && p.parsed.opening) {
    await setOpeningBalance(
      { ledger: input.ledger, amount: p.parsed.opening.balance, effectiveDate: p.parsed.opening.date, note: `Eximus opening (${input.fileName})` },
      actor,
    );
    openingWritten = true;
  }

  batch.status = "APPLIED";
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
  if (!ids.length) return 0;
  const students = await Student.find({ schoolId: { $in: ids } }).select("_id schoolId").lean<Array<{ _id: mongoose.Types.ObjectId; schoolId: string }>>();
  let linked = 0;
  for (const st of students) {
    const r = await FinancePosting.updateMany(
      { "source.system": "EXIMUS", kind: "FEE_COLLECTION", studentId: null, "source.student.schoolId": st.schoolId },
      { $set: { studentId: st._id } },
    );
    linked += r.modifiedCount;
  }
  if (linked > 0) {
    await writeAudit({
      eventKind: "FINANCE_IMPORT_STUDENTS_LINKED",
      actorId: actor.userId,
      actorRole: actor.role,
      targetKind: "FinancePosting",
      meta: { linked, schoolId: schoolId ?? null },
    });
  }
  return linked;
}
