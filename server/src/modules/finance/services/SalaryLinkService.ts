/**
 * SalaryLinkService (finance adoption S5, D-#1726) — connects the SALARY expense postings to the
 * HR payroll run they paid. Per month: run net total (Σ payslip netPay, a single number), linked
 * postings total, the difference, and the SALARY postings not linked yet. Per-staff lines are NOT
 * served here (the app reads them through HR's own payroll:view-gated query) — finance never
 * stores or returns a per-staff amount (ADR-005).
 *
 * Only an `approved_locked` run is linkable. A reversed posting drops out of every total.
 */
import { Types } from "mongoose";
import { FinancePosting, type IFinancePosting } from "../models/FinancePosting";
import { SalaryPostingLink } from "../models/SalaryPostingLink";
import { StaffMistake } from "../../staff-mistakes/models/StaffMistake";
import { StaffMistakeNote } from "../../staff-mistakes/models/StaffMistakeNote";
import { PayrollRun } from "../../hr/models/PayrollRun";
import { Payslip } from "../../hr/models/Payslip";
import { FinanceError, type FinanceActor } from "./FinanceLedgerService";
import { writeAudit } from "../../platform/services/AuditService";
import { assertPrincipalForChange } from "./undoGuard";

/** Salaries are often paid early in the next month. */
export const SALARY_LINK_WINDOW_DAYS = 10;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface SalaryPostingRow {
  id: string;
  date: string;
  mode: string;
  amount: number;
  note: string | null;
  linkedRunId: string | null;
}

export interface SalaryMonthRow {
  monthKey: string;
  /** The approved_locked run, or null (a month before app payroll: postings only). */
  run: { id: string; netTotal: number; payslipCount: number } | null;
  /** All live SALARY postings dated within the calendar month (linked or not). */
  postingTotal: number;
  linkedTotal: number;
  linked: SalaryPostingRow[];
  /** run.netTotal − linkedTotal; null when there is no run. */
  difference: number | null;
  /** Live SALARY postings not linked: in the run's window when a run exists, else in the month. */
  unlinked: SalaryPostingRow[];
}

export function monthStart(monthKey: string): Date {
  return new Date(`${monthKey}-01T00:00:00Z`);
}
function nextMonthStart(monthKey: string): Date {
  const [y, m] = monthKey.split("-").map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return new Date(`${ny}-${String(nm).padStart(2, "0")}-01T00:00:00Z`);
}
function assertMonth(monthKey: string): void {
  if (!MONTH_RE.test(monthKey)) throw new FinanceError("মাস বৈধ নয় (YYYY-MM)");
}
function assertId(id: string, label: string): Types.ObjectId {
  if (!id || !Types.ObjectId.isValid(id)) throw new FinanceError(`${label} বৈধ নয়`);
  return new Types.ObjectId(id);
}

/** Live (not itself a reversal, not reversed) SALARY expense postings in [from, to). */
async function liveSalaryPostings(from: Date, to: Date): Promise<IFinancePosting[]> {
  const rows = await FinancePosting.find({
    kind: "EXPENSE",
    expenseHead: "SALARY",
    reversesPostingId: null,
    date: { $gte: from, $lt: to },
  })
    .sort({ date: 1 })
    .lean<IFinancePosting[]>();
  if (rows.length === 0) return [];
  const reversed = new Set(
    (await FinancePosting.find({ reversesPostingId: { $in: rows.map((r) => r._id) } }).lean<IFinancePosting[]>()).map(
      (r) => String(r.reversesPostingId),
    ),
  );
  return rows.filter((r) => !reversed.has(String(r._id)));
}

async function isLive(posting: IFinancePosting): Promise<boolean> {
  if (posting.kind !== "EXPENSE" || posting.expenseHead !== "SALARY" || posting.reversesPostingId) return false;
  return !(await FinancePosting.exists({ reversesPostingId: posting._id }));
}

function toRow(p: IFinancePosting, linkedRunId: string | null): SalaryPostingRow {
  return {
    id: String(p._id),
    date: p.date.toISOString(),
    mode: p.mode,
    amount: p.amount,
    note: p.note ?? null,
    linkedRunId,
  };
}

async function runNetTotal(runId: Types.ObjectId): Promise<{ netTotal: number; payslipCount: number }> {
  const slips = await Payslip.find({ payrollRunId: runId }).lean<Array<{ netPay: number }>>();
  return { netTotal: slips.reduce((s, x) => s + (x.netPay ?? 0), 0), payslipCount: slips.length };
}

/** Postings (live only) currently linked to a run. */
async function livePostingsOfRun(runId: Types.ObjectId): Promise<IFinancePosting[]> {
  const links = await SalaryPostingLink.find({ payrollRunId: runId }).lean();
  if (links.length === 0) return [];
  const rows = await FinancePosting.find({ _id: { $in: links.map((l) => l.postingId) } })
    .sort({ date: 1 })
    .lean<IFinancePosting[]>();
  const reversed = new Set(
    (await FinancePosting.find({ reversesPostingId: { $in: rows.map((r) => r._id) } }).lean<IFinancePosting[]>()).map(
      (r) => String(r.reversesPostingId),
    ),
  );
  return rows.filter((r) => !reversed.has(String(r._id)));
}

export async function salaryMonth(monthKey: string): Promise<SalaryMonthRow> {
  assertMonth(monthKey);
  const from = monthStart(monthKey);
  const to = nextMonthStart(monthKey);
  const run = await PayrollRun.findOne({ monthKey, status: "approved_locked" }).lean<{ _id: Types.ObjectId }>();

  const inMonth = await liveSalaryPostings(from, to);
  const postingTotal = inMonth.reduce((s, p) => s + p.amount, 0);

  if (!run) {
    const links = await SalaryPostingLink.find({ postingId: { $in: inMonth.map((p) => p._id) } }).lean();
    const linkedIds = new Map(links.map((l) => [String(l.postingId), String(l.payrollRunId)]));
    return {
      monthKey,
      run: null,
      postingTotal,
      linkedTotal: 0,
      linked: [],
      difference: null,
      unlinked: inMonth.filter((p) => !linkedIds.has(String(p._id))).map((p) => toRow(p, null)),
    };
  }

  const { netTotal, payslipCount } = await runNetTotal(run._id);
  const linkedPostings = await livePostingsOfRun(run._id);
  const linkedTotal = linkedPostings.reduce((s, p) => s + p.amount, 0);
  const windowEnd = new Date(to.getTime() + SALARY_LINK_WINDOW_DAYS * 86_400_000);
  const candidates = await liveSalaryPostings(from, windowEnd);
  const cLinks = await SalaryPostingLink.find({ postingId: { $in: candidates.map((p) => p._id) } }).lean();
  const taken = new Set(cLinks.map((l) => String(l.postingId)));
  return {
    monthKey,
    run: { id: String(run._id), netTotal, payslipCount },
    postingTotal,
    linkedTotal,
    linked: linkedPostings.map((p) => toRow(p, String(run._id))),
    difference: netTotal - linkedTotal,
    unlinked: candidates.filter((p) => !taken.has(String(p._id))).map((p) => toRow(p, null)),
  };
}

/** The 12 months of a calendar year (bounded; not a growing list). */
export async function salaryYear(year: number): Promise<SalaryMonthRow[]> {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new FinanceError("বছর বৈধ নয়");
  const out: SalaryMonthRow[] = [];
  for (let m = 1; m <= 12; m++) out.push(await salaryMonth(`${year}-${String(m).padStart(2, "0")}`));
  return out;
}

/** Link live SALARY postings to a locked run. Idempotent per posting when already on this run. */
export async function linkSalaryPostings(
  runId: string,
  postingIds: string[],
  note: string | null,
  actor: FinanceActor,
  /** Internal only (never set by the GraphQL link mutation): a posting just created FOR this run skips the
   *  +10-day window (catch-up is normal); its date >= run month start is checked before it is created. */
  opts: { skipWindowEnd?: boolean } = {},
): Promise<number> {
  const rid = assertId(runId, "রান");
  const run = await PayrollRun.findById(rid).lean<{ _id: Types.ObjectId; monthKey: string; status: string }>();
  if (!run) throw new FinanceError("পেরোল রান পাওয়া যায়নি");
  if (run.status !== "approved_locked") throw new FinanceError("শুধু অনুমোদিত (লক) রানের সাথে যুক্ত করা যায়");
  if (postingIds.length === 0) throw new FinanceError("কোনো পোস্টিং বাছাই করা হয়নি");
  const ids = [...new Set(postingIds)].map((i) => assertId(i, "পোস্টিং"));

  const postings = await FinancePosting.find({ _id: { $in: ids } }).lean<IFinancePosting[]>();
  if (postings.length !== ids.length) throw new FinanceError("পোস্টিং পাওয়া যায়নি");
  for (const p of postings) {
    if (!(await isLive(p))) throw new FinanceError("শুধু চালু (রিভার্স না হওয়া) বেতন-ব্যয় যুক্ত করা যায়");
  }
  const winFrom = monthStart(run.monthKey);
  const winTo = new Date(nextMonthStart(run.monthKey).getTime() + SALARY_LINK_WINDOW_DAYS * 86_400_000);
  if (postings.some((p) => p.date < winFrom || (!opts.skipWindowEnd && p.date >= winTo))) {
    throw new FinanceError(`এন্ট্রির তারিখ ${run.monthKey} মাস ও পরের ${SALARY_LINK_WINDOW_DAYS} দিনের বাইরে — এই রানের সাথে যুক্ত করা যায় না`);
  }
  const existing = await SalaryPostingLink.find({ postingId: { $in: ids } }).lean();
  if (existing.some((l) => String(l.payrollRunId) !== String(rid))) {
    throw new FinanceError("একটি পোস্টিং আগেই অন্য রানের সাথে যুক্ত — আগে বিচ্ছিন্ন করুন");
  }
  const already = new Set(existing.map((l) => String(l.postingId)));
  const fresh = ids.filter((i) => !already.has(String(i)));
  const created: Types.ObjectId[] = [];
  for (const pid of fresh) {
    try {
      await SalaryPostingLink.create({ payrollRunId: rid, postingId: pid, linkedBy: actor.userId, linkedAt: new Date(), note });
      created.push(pid);
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      // Lost a race: someone linked this posting a moment ago.
      const now = await SalaryPostingLink.findOne({ postingId: pid }).lean();
      if (now && String(now.payrollRunId) === String(rid)) continue;
      throw new FinanceError("একটি পোস্টিং এইমাত্র অন্য রানের সাথে যুক্ত হয়েছে — আবার দেখে চেষ্টা করুন");
    }
  }
  if (created.length > 0) {
    await writeAudit({
      eventKind: "SALARY_POSTING_LINKED",
      actorId: actor.userId,
      actorRole: actor.role,
      targetId: rid,
      targetKind: "PayrollRun",
      meta: { monthKey: run.monthKey, postingIds: created.map(String) },
    });
    await closeSecondSalaryMistakes(rid, created, actor);
  }
  return created.length;
}

/**
 * D-#1726 fix 4: a hand SALARY posting is flagged "entered twice" before it can be linked. Once it
 * is linked to a run that already holds another live posting, it is a sanctioned instalment, so
 * the still-open (unexplained) SALARY_ENTERED_TWICE mistake for it is closed (EXCUSED, by the
 * system). Never throws. Returns the number of mistakes closed.
 */
async function closeSecondSalaryMistakes(runId: Types.ObjectId, linked: Types.ObjectId[], actor: FinanceActor): Promise<number> {
  try {
    const live = await livePostingsOfRun(runId);
    const liveIds = new Set(live.map((p) => String(p._id)));
    const eligible = linked.filter((id) => liveIds.has(String(id)) && live.length > 1);
    if (eligible.length === 0) return 0;
    const notes = await StaffMistakeNote.find({ kind: "SALARY_ENTERED_TWICE", refKey: { $in: eligible.map(String) } })
      .select("_id")
      .lean();
    if (notes.length === 0) return 0;
    const res = await StaffMistake.updateMany(
      { kind: "SALARY_ENTERED_TWICE", sourceId: { $in: notes.map((n) => n._id) }, status: "EXPLANATION_DUE" },
      {
        $set: {
          status: "EXCUSED",
          decidedAt: new Date(),
          decisionNote: "পেরোল রানের সাথে যুক্ত হয়েছে — কিস্তির বেতন, দুইবার এন্ট্রি নয় (অ্যাপ মিলিয়েছে)",
        },
      },
    );
    if (res.modifiedCount > 0) {
      await writeAudit({
        eventKind: "SALARY_POSTING_LINKED",
        actorId: actor.userId,
        actorRole: actor.role,
        targetId: runId,
        targetKind: "PayrollRun",
        meta: { closedSecondSalaryMistakes: res.modifiedCount, postingIds: eligible.map(String) },
      });
    }
    return res.modifiedCount;
  } catch (err) {
    console.error("[SalaryLinkService] closing the second-salary mistake failed (the link stands):", err);
    return 0;
  }
}

export async function unlinkSalaryPosting(postingId: string, actor: FinanceActor): Promise<boolean> {
  assertPrincipalForChange(actor);
  const pid = assertId(postingId, "পোস্টিং");
  const link = await SalaryPostingLink.findOneAndDelete({ postingId: pid }).lean();
  if (!link) return false;
  await writeAudit({
    eventKind: "SALARY_POSTING_UNLINKED",
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: link.payrollRunId,
    targetKind: "PayrollRun",
    meta: { postingId: String(pid) },
  });
  return true;
}

/** Remainder of a locked run still unlinked (net − live linked). */
export async function salaryRemainder(runId: string): Promise<{ run: { _id: Types.ObjectId; monthKey: string; status: string }; remainder: number }> {
  const rid = assertId(runId, "রান");
  const run = await PayrollRun.findById(rid).lean<{ _id: Types.ObjectId; monthKey: string; status: string }>();
  if (!run) throw new FinanceError("পেরোল রান পাওয়া যায়নি");
  if (run.status !== "approved_locked") throw new FinanceError("শুধু অনুমোদিত (লক) রান থেকে বেতন পোস্ট করা যায়");
  const { netTotal } = await runNetTotal(rid);
  const linked = (await livePostingsOfRun(rid)).reduce((s, p) => s + p.amount, 0);
  return { run, remainder: netTotal - linked };
}
