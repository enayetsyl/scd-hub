/**
 * FinanceSnapshotService (FIN-2A, prd-finance-fin2.md §3.A, D-#224/#225/#228) — record &
 * reverse postings (append-only) and DERIVE the daily snapshot / month-to-date / per-child
 * fee history off the FIN-1 `ledgerBalanceAsOf` seam. Nothing is stored but the postings
 * themselves; balances are always computed (D-#85).
 *
 * Identity/operational plane; NO corpus path (ADR-005).
 */
import { releaseLinesForReversedPosting } from "./BankStatementService";
import { releaseOnlineForReversedReceipt } from "./OnlineSettlementService";
import {
  FINANCE_PAYMENT_MODES,
  FINANCE_STUDENT_FEE_HEADS,
  FINANCE_FEE_PAYERS,
  FINANCE_STUDENT_FEE_HEAD_LABELS_BN,
  FINANCE_STUDENT_FEE_HEAD_LABELS_EN,
  FINANCE_INCOME_HEADS,
  FINANCE_EXPENSE_HEADS,
  LEDGER_KINDS,
  FINANCE_POSTING_KIND_LABELS_BN,
  type FinancePostingKind,
  isPassThroughHead,
} from "@scd/shared";
import { FinancePosting, type IFinancePosting } from "../models/FinancePosting";
import {
  FinanceError,
  type FinanceActor,
  openingFor,
  loadDeclarations,
  loadPostingsAsOf,
  loadQardEntriesAsOf,
} from "./FinanceLedgerService";
import { sumLedgerDelta, dayInOut, type PostingLike } from "../postingMath";
import { sumQardDelta, qardDayInOut } from "../qardIouMath";
import { writeAudit } from "../../platform/services/AuditService";
import { hasPlaceNote, recordPlaceMistake } from "../../staff-mistakes/services/StaffMistakeNoteService";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { linkSalaryPostings, monthStart, salaryRemainder } from "./SalaryLinkService";
import { SalaryRunLock } from "../models/SalaryRunLock";
import { SalaryPostingLink } from "../models/SalaryPostingLink";
import { requireFeeStudent, requireFinanceStudent } from "./FinanceStudentService";
import { activeSupportFor } from "./FeeSupportService";
import { feePlanOn } from "./StudentFeePlanService";
import { providerShare } from "../feeSplit";
import { cleanClientKey } from "../clientKey";
import { alreadyReversedError, assertPrincipal } from "./undoGuard";
import { closeOpenUndoRequest } from "./undoRequestClose";
import { Types } from "mongoose";

const MODE_SET = new Set<string>(FINANCE_PAYMENT_MODES);
const FEE_HEAD_SET = new Set<string>(FINANCE_STUDENT_FEE_HEADS);
const PAYER_SET = new Set<string>(FINANCE_FEE_PAYERS);
const INCOME_HEAD_SET = new Set<string>(FINANCE_INCOME_HEADS);
const EXPENSE_HEAD_SET = new Set<string>(FINANCE_EXPENSE_HEADS);
/** All 5 ledgers flow into the snapshot — Cash/Bank/Online (FIN-2A) + the Qard/IOU
 *  control ledgers (FIN-3, D-#233 — control balances flow into the same daily snapshot). */
const SNAPSHOT_LEDGERS = LEDGER_KINDS;

export interface FeeLineInput {
  head: string;
  amount: number;
}
export interface SalaryAdjustmentInput {
  label: string;
  amount: number;
}

export interface RecordPostingInput {
  date: Date;
  kind: string;
  mode: string;
  amount?: number;
  note?: string | null;
  studentId?: string | null;
  feeLines?: FeeLineInput[];
  /** FEE_COLLECTION of a supported student: GUARDIAN or FUND. */
  payer?: string | null;
  incomeHead?: string | null;
  expenseHead?: string | null;
  toLedger?: string | null;
  /** SALARY pre-fill base (HR net-payable total, D-#228). */
  salaryBaseAmount?: number | null;
  salaryAdjustments?: SalaryAdjustmentInput[];
  clientKey?: string | null;
}

function assertPositive(amount: number, label = "পরিমাণ"): void {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    throw new FinanceError(`${label} অবশ্যই ধনাত্মক সংখ্যা হতে হবে`);
  }
}

/**
 * Validate + normalise a posting by kind, returning the doc to persist. Pure-ish (no DB);
 * the discriminated block is enforced here (J-FIN2-1/3/4).
 */
function buildPostingDoc(input: RecordPostingInput, actor: FinanceActor): Record<string, unknown> {
  if (!(input.date instanceof Date) || Number.isNaN(input.date.getTime())) {
    throw new FinanceError("তারিখ বৈধ নয়");
  }
  if (!MODE_SET.has(input.mode)) throw new FinanceError(`অজানা মোড: ${input.mode}`);

  const base: Record<string, unknown> = {
    date: input.date,
    kind: input.kind,
    mode: input.mode,
    note: input.note ?? null,
    enteredByUserId: actor.userId,
  };
  const clientKey = cleanClientKey(input.clientKey);
  if (clientKey) base.clientKey = clientKey;

  if (input.payer && input.kind !== "FEE_COLLECTION") throw new FinanceError("‘কে দিচ্ছেন’ শুধু ফি আদায়ে লাগে");

  switch (input.kind) {
    case "FEE_COLLECTION": {
      if (!input.studentId) throw new FinanceError("ফি আদায়ে শিক্ষার্থী প্রয়োজন");
      const lines = input.feeLines ?? [];
      if (lines.length === 0) throw new FinanceError("ফি লাইন প্রয়োজন");
      for (const l of lines) {
        if (!FEE_HEAD_SET.has(l.head)) throw new FinanceError(`অজানা ফি খাত: ${l.head}`);
        assertPositive(l.amount, "ফি লাইন পরিমাণ");
      }
      const amount = lines.reduce((s, l) => s + l.amount, 0);
      if (input.payer && !PAYER_SET.has(input.payer)) throw new FinanceError(`অজানা পরিশোধকারী: ${input.payer}`);
      // Only what was typed: setAmount and providerId are the server's (stampFee).
      return {
        ...base,
        studentId: input.studentId,
        feeLines: lines.map((l) => ({ head: l.head, amount: l.amount })),
        amount,
        ...(input.payer ? { payer: input.payer } : {}),
      };
    }
    case "OTHER_INCOME": {
      if (!input.incomeHead || !INCOME_HEAD_SET.has(input.incomeHead)) {
        throw new FinanceError(`অজানা আয় খাত: ${input.incomeHead}`);
      }
      assertPositive(input.amount as number);
      return { ...base, incomeHead: input.incomeHead, amount: input.amount };
    }
    case "EXPENSE": {
      if (!input.expenseHead || !EXPENSE_HEAD_SET.has(input.expenseHead)) {
        throw new FinanceError(`অজানা ব্যয় খাত: ${input.expenseHead}`);
      }
      // SALARY pre-fill (D-#228): amount = HR base + Σ adjustments; store both.
      if (input.expenseHead === "SALARY" && input.salaryBaseAmount != null) {
        const adj = input.salaryAdjustments ?? [];
        for (const a of adj) {
          if (typeof a.amount !== "number" || !Number.isFinite(a.amount)) {
            throw new FinanceError("সমন্বয় পরিমাণ বৈধ নয়");
          }
          if (!a.label || !a.label.trim()) throw new FinanceError("সমন্বয় লেবেল প্রয়োজন");
        }
        const amount = input.salaryBaseAmount + adj.reduce((s, a) => s + a.amount, 0);
        assertPositive(amount, "বেতন পরিমাণ");
        // A typed amount that the base would silently replace is refused.
        if (adj.length === 0 && input.amount != null && input.amount !== amount) {
          throw new FinanceError("‘পরিমাণ’ আর ‘বেতন ভিত্তি’ দুই রকম — যেকোনো একটি লিখুন, বা দুটো একই করুন");
        }
        return {
          ...base,
          expenseHead: "SALARY",
          salaryBaseAmount: input.salaryBaseAmount,
          salaryAdjustments: adj,
          amount,
        };
      }
      assertPositive(input.amount as number);
      return { ...base, expenseHead: input.expenseHead, amount: input.amount };
    }
    case "TRANSFER": {
      // Money moves between Cash/Bank/Online only. The Qard/IOU control ledgers carry a person on
      // every line, so they move through the register, never through a transfer (`mode` is already
      // limited to the three above).
      if (!input.toLedger || !MODE_SET.has(input.toLedger)) {
        throw new FinanceError("স্থানান্তর শুধু নগদ, ব্যাংক ও অনলাইনের মধ্যে হয়; কর্জ বা IOU লিখুন ‘কর্জ ও IOU’ পাতায়");
      }
      if (input.toLedger === input.mode) {
        throw new FinanceError("উৎস ও গন্তব্য লেজার একই হতে পারে না");
      }
      assertPositive(input.amount as number);
      return { ...base, toLedger: input.toLedger, movementHead: "BANK_DEPOSIT", amount: input.amount };
    }
    default:
      throw new FinanceError(`অজানা পোস্টিং কাইন্ড: ${input.kind}`);
  }
}

/**
 * What the server itself writes on a fee receipt. Each line's `setAmount` is what was expected of this
 * receipt: the plan amount in force on its date, or with a payer only that payer's part of it. A FUND
 * receipt also gets the provider, and may hold only heads the fund covers on that date. While support
 * is in force the payer must be named (an app too old to send it is refused).
 */
async function stampFee(doc: Record<string, unknown>, studentId: string): Promise<void> {
  const date = doc.date as Date;
  const payer = doc.payer as string | undefined;
  const lines = doc.feeLines as FeeLineInput[];
  const [plan, support] = await Promise.all([feePlanOn(studentId, date), activeSupportFor(studentId, date)]);
  if (support && !payer) {
    throw new FinanceError("এই শিক্ষার্থীর ফি সহায়তা আছে, তাই ‘কে দিচ্ছেন’ (অভিভাবক / ফান্ড) বলতে হবে — অ্যাপটি আপডেট করে আবার লিখুন");
  }
  const covered = new Map((support?.coverage ?? []).map((c) => [c.head, c]));
  if (payer === "FUND") {
    if (!support) throw new FinanceError("এই তারিখে শিক্ষার্থীর কোনো ফি সহায়তা নেই — ‘অভিভাবক’ বেছে নিন");
    const other = lines.find((l) => !covered.has(l.head));
    if (other) {
      const head = other.head as keyof typeof FINANCE_STUDENT_FEE_HEAD_LABELS_BN;
      throw new FinanceError(
        `ফান্ড “${FINANCE_STUDENT_FEE_HEAD_LABELS_BN[head]}” খাত দেয় না — অভিভাবকের রশিদে লিখুন / the fund does not cover ${FINANCE_STUDENT_FEE_HEAD_LABELS_EN[head]}`,
      );
    }
    doc.providerId = support.providerId;
  }
  const set = new Map((plan?.heads ?? []).filter((h) => h.active).map((h) => [h.head, h.amount]));
  doc.feeLines = lines.map((l) => {
    const amount = set.get(l.head);
    if (amount === undefined) return l;
    const fund = providerShare(amount, covered.get(l.head));
    return { ...l, setAmount: payer === "FUND" ? fund : payer === "GUARDIAN" ? amount - fund : amount };
  });
}

/** Per-run lock shared by every path that posts a SALARY for a run (D-#1726). */
async function withRunLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
  const lockKey = new Types.ObjectId(runId);
  try {
    await SalaryRunLock.create({ payrollRunId: lockKey });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw new FinanceError("এই রানের বেতন এখন পোস্ট হচ্ছে — একটু অপেক্ষা করুন / already posting, wait");
    }
    throw err;
  }
  try {
    return await fn();
  } finally {
    await SalaryRunLock.deleteOne({ payrollRunId: lockKey }).catch(() => undefined);
  }
}

/** Append a money event (J-FIN2-1/3/4). Audited FINANCE_POSTING_RECORDED. */
export async function recordPosting(
  input: RecordPostingInput,
  actor: FinanceActor,
  opts: { salaryRunId?: string | null } = {},
): Promise<IFinancePosting> {
  const saved = await savedByClientKey(input.clientKey, actor);
  if (saved) return saved;
  const doc = buildPostingDoc(input, actor);
  if (input.kind === "FEE_COLLECTION") {
    await requireFeeStudent(input.studentId);
    await stampFee(doc, input.studentId!);
  }
  const runId = opts.salaryRunId || null;
  if (!runId) return writePosting(doc, actor, null);
  // S5: a SALARY posting entered for a payroll run is linked to it at once (the sanctioned
  // instalment path). Every check runs BEFORE the create, under the run lock, so a refusal writes nothing.
  if (!Types.ObjectId.isValid(runId)) throw new FinanceError("রান বৈধ নয়");
  if (input.kind !== "EXPENSE" || input.expenseHead !== "SALARY") throw new FinanceError("পেরোল রানের সাথে শুধু বেতন-ব্যয় যুক্ত হয়");
  return withRunLock(runId, async () => {
    const { run, remainder } = await salaryRemainder(runId); // also requires approved_locked
    if (Number(doc.amount) > remainder) {
      throw new FinanceError(`এই রানের বাকি ৳${remainder} — তার বেশি (৳${doc.amount}) পোস্ট করা যাবে না / exceeds the run's unpaid remainder`);
    }
    // Catch-up is normal: any day from the run month's first day onward; earlier is refused.
    if ((doc.date as Date) < monthStart(run.monthKey)) {
      throw new FinanceError(`তারিখ ${run.monthKey} মাসের আগের হতে পারে না / date is before the run's month`);
    }
    return writePosting(doc, actor, runId);
  });
}

/** The posting this person already saved with this form key, if any. */
async function savedByClientKey(key: string | null | undefined, actor: FinanceActor): Promise<IFinancePosting | null> {
  const clientKey = cleanClientKey(key);
  return clientKey ? FinancePosting.findOne({ enteredByUserId: actor.userId, clientKey }) : null;
}

async function writePosting(doc: ReturnType<typeof buildPostingDoc>, actor: FinanceActor, runId: string | null): Promise<IFinancePosting> {
  let row: IFinancePosting;
  try {
    row = await FinancePosting.create(doc);
  } catch (err) {
    // Two sends of one form at once: the index lets one in; the other gets that row.
    const saved = (err as { code?: number }).code === 11000 ? await savedByClientKey(doc.clientKey as string | undefined, actor) : null;
    if (saved) return saved;
    throw err;
  }
  await writeAudit({
    eventKind: "FINANCE_POSTING_RECORDED",
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: row._id,
    targetKind: "FinancePosting",
    meta: { kind: row.kind, mode: row.mode, amount: row.amount, date: row.date.toISOString() },
  });
  if (runId) {
    // No multi-document transaction (standalone deployments): create, then link; if the link fails,
    // compensate with an append-only reversal so no unlinked salary posting is left behind.
    try {
      await linkSalaryPostings(runId, [String(row._id)], null, actor, { skipWindowEnd: true });
    } catch (err) {
      await appendReversal(String(row._id), actor).catch((e) => console.error("[recordPosting] compensating reversal failed:", e));
      throw err;
    }
  }
  if (row.kind === "EXPENSE" && row.expenseHead === "SALARY") await flagSecondSalary(row, actor.userId, runId);
  return row;
}

export interface PostSalaryFromRunInput {
  runId: string;
  mode: string;
  /** Default = the whole unpaid remainder; may be less (an instalment). */
  amount?: number | null;
  /** UTC midnight of the chosen YYYY-MM-DD day (D-#1724). */
  date: Date;
  note?: string | null;
  clientKey?: string | null;
}

/**
 * S5 (D-#1726) "Post salary to finance" from an approved_locked run: appends the SALARY expense
 * for (part of) the unpaid remainder (run net − live linked total) and links it. Refuses when the
 * remainder is 0 (idempotent) or the amount exceeds it. No per-staff figure is read. A per-run
 * lock (SalaryRunLock) makes two concurrent calls post at most once.
 */
export async function postSalaryFromRun(input: PostSalaryFromRunInput, actor: FinanceActor): Promise<IFinancePosting> {
  if (!input.runId || !Types.ObjectId.isValid(input.runId)) throw new FinanceError("রান বৈধ নয়");
  // Before the remainder check: a repeated send of a posted salary must not read as "nothing left".
  const saved = await savedByClientKey(input.clientKey, actor);
  if (saved) return saved;
  {
    const { run, remainder } = await salaryRemainder(input.runId);
    if (remainder <= 0) throw new FinanceError("এই রানের বেতন ইতিমধ্যে পুরো পোস্ট করা হয়েছে — বাকি নেই");
    const amount = input.amount ?? remainder;
    assertPositive(amount);
    if (amount > remainder) throw new FinanceError(`বাকি আছে ৳${remainder}-এর বেশি পোস্ট করা যাবে না`);
    return await recordPosting(
      {
        date: input.date,
        kind: "EXPENSE",
        mode: input.mode,
        expenseHead: "SALARY",
        amount,
        note: input.note ?? `${run.monthKey}-এর বেতন (পেরোল রান)`,
        clientKey: input.clientKey,
      },
      actor,
      { salaryRunId: input.runId },
    );
  }
}

/**
 * D-#1004: a second live SALARY posting in the same month is very likely the same salary
 * entered twice — the entrant explains it (tier 2, caught by the app). Paying in two instalments
 * is a button that is accepted at once. The posting itself is never blocked. Never throws.
 */
async function flagSecondSalary(row: IFinancePosting, actorId: string, runId: string | null = null): Promise<void> {
  try {
    const ym = dhakaDayKey(row.date).slice(0, 7);
    const from = new Date(`${ym}-01T00:00:00+06:00`);
    const to = new Date(from);
    to.setUTCMonth(to.getUTCMonth() + 1);
    const others = await FinancePosting.find({
      _id: { $ne: row._id },
      kind: "EXPENSE",
      expenseHead: "SALARY",
      reversesPostingId: null,
      date: { $gte: from, $lt: to },
    }).lean();
    if (others.length === 0) return;
    const reversed = new Set(
      (await FinancePosting.find({ reversesPostingId: { $in: others.map((o) => o._id) } }).lean()).map((r) =>
        String(r.reversesPostingId),
      ),
    );
    // S5 (D-#1726): when the new posting belongs to a payroll run, postings already linked to ANY
    // run (this one = instalments; another one = e.g. last month's salary paid early) are not "others".
    const taken = runId
      ? new Set((await SalaryPostingLink.find({ postingId: { $in: others.map((o) => o._id) } }).lean()).map((l) => String(l.postingId)))
      : new Set<string>();
    const live = others.filter((o) => !reversed.has(String(o._id)) && !taken.has(String(o._id)));
    if (live.length === 0) return;
    await recordPlaceMistake({
      kind: "SALARY_ENTERED_TWICE",
      tier: 2,
      refKey: String(row._id),
      ownerId: actorId,
      correctedBy: "system",
      at: new Date(),
      line: `${ym}-এর বেতন আবার এন্ট্রি হয়েছে — ৳${row.amount} (এই মাসে আগের এন্ট্রি: ${live.map((o) => `৳${o.amount}`).join(", ")})`,
    });
  } catch (err) {
    console.error("[FinanceSnapshotService] the second-salary check failed (the posting stands):", err);
  }
}

/**
 * Reverse a posting (J-FIN2-2): append a NEW posting that copies the original's shape +
 * date and negates its effect (`reversesPostingId`). The original is never edited/deleted.
 * Guards: the target must exist, not itself be a reversal, and not already be reversed (the unique
 * index `reverses_posting_once` holds that last one when two calls race).
 * The reversal carries the ORIGINAL's date, so that day's in/out/closing come right.
 * Audited FINANCE_POSTING_REVERSED. PRINCIPAL only (owner 27 Dec 2026).
 */
export async function reversePosting(postingId: string, actor: FinanceActor): Promise<IFinancePosting> {
  assertPrincipal(actor);
  const reversal = await appendReversal(postingId, actor);
  await closeOpenUndoRequest("POSTING", postingId, String(reversal._id), actor);
  return reversal;
}

/** The reversal itself. Not exported: besides reversePosting only writePosting's compensation calls it. */
async function appendReversal(postingId: string, actor: FinanceActor): Promise<IFinancePosting> {
  if (!postingId || !Types.ObjectId.isValid(postingId)) throw new FinanceError("পোস্টিং বৈধ নয়");
  const original = await FinancePosting.findById(postingId);
  if (!original) throw new FinanceError("পোস্টিং পাওয়া যায়নি");
  if (original.reversesPostingId != null) {
    throw new FinanceError("একটি রিভার্সাল পোস্টিং আবার রিভার্স করা যায় না");
  }
  const already = await FinancePosting.findOne({ reversesPostingId: original._id }).lean();
  if (already) throw alreadyReversedError("এই পোস্টিং ইতিমধ্যে রিভার্স করা হয়েছে");

  const reversalDoc = {
    date: original.date,
    kind: original.kind,
    mode: original.mode,
    amount: original.amount,
    note: `Reversal of ${original._id.toString()}`,
    studentId: original.studentId ?? null,
    feeLines: original.feeLines,
    payer: original.payer,
    providerId: original.providerId,
    incomeHead: original.incomeHead ?? null,
    expenseHead: original.expenseHead ?? null,
    movementHead: original.movementHead ?? null,
    toLedger: original.toLedger ?? null,
    salaryBaseAmount: original.salaryBaseAmount ?? null,
    salaryAdjustments: original.salaryAdjustments,
    // An imported posting's reversal keeps its provenance (system/ledger/branch/batch/student) but NOT the
    // line key (voucherNo/lineNo/dateKey) — the unique key stays with the original row.
    source: original.source && original.source.system !== "APP"
      ? { system: original.source.system, ledger: original.source.ledger ?? null, branch: original.source.branch ?? null, batchId: original.source.batchId ?? null, student: original.source.student ?? null }
      : undefined,
    reversesPostingId: original._id,
    enteredByUserId: actor.userId,
  };
  let reversal: IFinancePosting;
  try {
    reversal = await FinancePosting.create(reversalDoc);
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw alreadyReversedError("এই পোস্টিং ইতিমধ্যে রিভার্স করা হয়েছে");
    throw err;
  }
  // An undone entry gives its form key back, so sending the same form again saves a new entry.
  await FinancePosting.updateOne({ _id: original._id }, { $unset: { clientKey: 1 } });
  // S2: a bank-statement line that was matched to this posting goes back to UNMATCHED (with a note).
  await releaseLinesForReversedPosting(original._id.toString());
  // S3: an online receipt that was settled (bank line or by hand) is released too.
  await releaseOnlineForReversedReceipt(original._id.toString());

  await writeAudit({
    eventKind: "FINANCE_POSTING_REVERSED",
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: reversal._id,
    targetKind: "FinancePosting",
    meta: { reversesPostingId: original._id.toString(), kind: original.kind, amount: original.amount },
  });
  // D-#954: whoever entered it explains why it had to be reversed — unless the app already
  // asked them about this very posting as a second salary (D-#1004): one mistake, one entry.
  const askedAsSecondSalary = await hasPlaceNote("SALARY_ENTERED_TWICE", String(original._id));
  if (!askedAsSecondSalary) await recordPlaceMistake({
    kind: "FINANCE_REVERSAL",
    refKey: String(original._id),
    ownerId: original.enteredByUserId,
    correctedBy: actor.userId,
    at: new Date(),
    line: `${FINANCE_POSTING_KIND_LABELS_BN[original.kind as FinancePostingKind] ?? original.kind} ৳${original.amount} — এন্ট্রি উল্টানো হয়েছে`,
  });
  return reversal;
}

// --- Derived reads ----------------------------------------------------------

export interface LedgerDaySnapshot {
  ledger: string;
  opening: number;
  in: number;
  out: number;
  closing: number;
}
export interface DailySnapshot {
  date: string;
  ledgers: LedgerDaySnapshot[];
}

function dayBounds(dateKey: string): { dayStart: Date; dayEnd: Date; priorEnd: Date } {
  const dayStart = new Date(`${dateKey}T00:00:00.000Z`);
  if (Number.isNaN(dayStart.getTime())) throw new FinanceError(`তারিখ বৈধ নয়: ${dateKey}`);
  const dayEnd = new Date(`${dateKey}T23:59:59.999Z`);
  const priorEnd = new Date(dayStart.getTime() - 1);
  return { dayStart, dayEnd, priorEnd };
}

/**
 * The day's per-ledger opening (close of date-1) / in / out / closing for Cash/Bank/Online
 * (J-FIN2-1). Derived off the seam — no manual carry-forward.
 */
export async function dailySnapshot(dateKey: string): Promise<DailySnapshot> {
  const { dayStart, dayEnd, priorEnd } = dayBounds(dateKey);
  const [declarations, postings, qard] = await Promise.all([
    loadDeclarations(),
    loadPostingsAsOf(dayEnd),
    loadQardEntriesAsOf(dayEnd),
  ]);

  const ledgers = SNAPSHOT_LEDGERS.map((ledger) => {
    const opening =
      openingFor(declarations, ledger, priorEnd) + sumLedgerDelta(postings, ledger, priorEnd) + sumQardDelta(qard, ledger, priorEnd);
    const closing =
      openingFor(declarations, ledger, dayEnd) + sumLedgerDelta(postings, ledger, dayEnd) + sumQardDelta(qard, ledger, dayEnd);
    const p = dayInOut(postings, ledger, dayStart, dayEnd);
    const q = qardDayInOut(qard, ledger, dayStart, dayEnd);
    return { ledger, opening, in: p.in + q.in, out: p.out + q.out, closing };
  });
  return { date: dateKey, ledgers };
}

export interface HeadTotal {
  head: string;
  amount: number;
}
export interface MonthToDate {
  month: string;
  feeByHead: HeadTotal[];
  incomeByHead: HeadTotal[];
  expenseByHead: HeadTotal[];
  /** Operating money in/out: EXCLUDES the Zakat pass-through heads. */
  totalIn: number;
  totalOut: number;
  /** Zakat received / passed on in the month — its own section, outside income, expense and surplus. */
  passThrough: { received: number; passedOn: number; held: number };
}

/** Month-to-date totals by head (the Daily-tab + month-report feed). YYYY-MM. */
export async function monthToDate(month: string): Promise<MonthToDate> {
  const monthStart = new Date(`${month}-01T00:00:00.000Z`);
  if (Number.isNaN(monthStart.getTime())) throw new FinanceError(`মাস বৈধ নয়: ${month}`);
  const monthEnd = new Date(monthStart);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1);

  const rows = await FinancePosting.find({ date: { $gte: monthStart, $lt: monthEnd } }).lean<
    Array<PostingLike & {
      feeLines?: FeeLineInput[];
      incomeHead?: string | null;
      expenseHead?: string | null;
    }>
  >();

  const fee = new Map<string, number>();
  const income = new Map<string, number>();
  const expense = new Map<string, number>();
  let totalIn = 0;
  let totalOut = 0;
  let zakatIn = 0;
  let zakatOut = 0;
  const bump = (m: Map<string, number>, head: string, amt: number) => m.set(head, (m.get(head) ?? 0) + amt);
  const sign = (p: PostingLike) => (p.reversesPostingId != null ? -1 : 1);

  for (const p of rows) {
    const s = sign(p);
    if (p.kind === "FEE_COLLECTION") {
      for (const l of p.feeLines ?? []) bump(fee, l.head, l.amount * s);
      totalIn += p.amount * s;
    } else if (p.kind === "OTHER_INCOME") {
      if (isPassThroughHead(p.incomeHead)) zakatIn += p.amount * s;
      else {
        if (p.incomeHead) bump(income, p.incomeHead, p.amount * s);
        totalIn += p.amount * s;
      }
    } else if (p.kind === "EXPENSE") {
      if (isPassThroughHead(p.expenseHead)) zakatOut += p.amount * s;
      else {
        if (p.expenseHead) bump(expense, p.expenseHead, p.amount * s);
        totalOut += p.amount * s;
      }
    }
    // TRANSFER moves between ledgers — neither income nor expense (excluded, §3.A).
  }

  const toArr = (m: Map<string, number>): HeadTotal[] =>
    [...m.entries()].map(([head, amount]) => ({ head, amount })).sort((a, b) => a.head.localeCompare(b.head));

  return {
    month,
    feeByHead: toArr(fee),
    incomeByHead: toArr(income),
    expenseByHead: toArr(expense),
    totalIn,
    totalOut,
    passThrough: { received: zakatIn, passedOn: zakatOut, held: zakatIn - zakatOut },
  };
}

/** That child's FEE_COLLECTION postings, newest first (per-head history, J-FIN2-1). */
export async function studentFeeHistory(studentId: string): Promise<IFinancePosting[]> {
  await requireFinanceStudent(studentId);
  return FinancePosting.find({ studentId, kind: "FEE_COLLECTION" }).sort({ date: -1, createdAt: -1 });
}
