/**
 * A student's fee plan (owner 27 Dec 2026): set it (Principal; others ask) and read what Daily Entry
 * fills in, with the fee-support fund's part and the guardian's part of each head.
 * Amounts are private: finance permissions only, never a guardian or teacher read.
 */
import { FINANCE_STUDENT_FEE_HEADS, FINANCE_STUDENT_FEE_HEAD_LABELS_BN, FINANCE_STUDENT_FEE_HEAD_LABELS_EN } from "@scd/shared";
import { StudentFeePlan, type FeePlanHead, type IStudentFeePlan } from "../models/StudentFeePlan";
import { FeeProvider } from "../models/FeeProvider";
import { FinancePosting } from "../models/FinancePosting";
import { FinanceChangeRequest } from "../models/FinanceChangeRequest";
import { providerShare, type CoverageItem } from "../feeSplit";
import { FinanceError, type FinanceActor } from "./FinanceLedgerService";
import { requireFeeStudent, requireFinanceStudent } from "./FinanceStudentService";
import { activeSupportFor } from "./FeeSupportService";
import { assertPrincipalForChange } from "./undoGuard";
import { writeAudit } from "../../platform/services/AuditService";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { queryPage, type Page, type PageArgs } from "../../../lib/paging";

const MAX_AMOUNT = 1_000_000;

export interface FeePlanInput {
  studentId: string;
  heads: FeePlanHead[];
  /** YYYY-MM-DD; absent = today in Dhaka. May be in the future. */
  effectiveDate?: string;
}

/** The asked day, checked, or today in Dhaka. */
function effectiveDay(value: unknown): string {
  if (value === undefined || value === null || value === "") return dhakaDayKey(new Date());
  const text = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
  const d = new Date(`${text}T00:00:00.000Z`);
  // 30 February and the like roll over, so the day must read back as it was written.
  if (!text || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== text) throw new FinanceError("কার্যকর তারিখ বৈধ নয়");
  return text;
}

/** Validate what was asked and put the heads in the standard order. */
export async function checkedFeePlan(raw: { studentId?: unknown; heads?: unknown; effectiveDate?: unknown }): Promise<Required<FeePlanInput>> {
  const studentId = typeof raw.studentId === "string" ? raw.studentId.trim() : "";
  await requireFeeStudent(studentId);
  if (!Array.isArray(raw.heads) || raw.heads.length === 0) throw new FinanceError("অন্তত একটি ফি খাত প্রয়োজন");
  const byHead = new Map<string, FeePlanHead>();
  for (const h of raw.heads as Array<Partial<FeePlanHead> | null>) {
    const head = String(h?.head ?? "");
    const amount = h?.amount;
    if (!(FINANCE_STUDENT_FEE_HEADS as readonly string[]).includes(head)) throw new FinanceError(`অজানা ফি খাত: ${head}`);
    if (byHead.has(head)) throw new FinanceError(`একই ফি খাত দুবার: ${head}`);
    if (typeof h?.active !== "boolean") throw new FinanceError("খাতটি চালু না বন্ধ, তা লিখুন");
    if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 0 || amount > MAX_AMOUNT || (h.active && amount === 0)) {
      throw new FinanceError("পরিমাণ পূর্ণ টাকায় লিখুন (চালু খাতে শূন্যের বেশি)");
    }
    byHead.set(head, { head, active: h.active, amount });
  }
  return { studentId, heads: FINANCE_STUDENT_FEE_HEADS.flatMap((head) => byHead.get(head) ?? []), effectiveDate: effectiveDay(raw.effectiveDate) };
}

/** The version that counts on a date, or null. */
export function feePlanOn(studentId: string, date: Date): Promise<IStudentFeePlan | null> {
  return StudentFeePlan.findOne({ studentId, effectiveDate: { $lte: date } }).sort({ effectiveDate: -1, createdAt: -1, _id: -1 }).exec();
}

/** The first version that takes over after a date, or null. */
export function nextFeePlanAfter(studentId: string, date: Date): Promise<IStudentFeePlan | null> {
  return StudentFeePlan.findOne({ studentId, effectiveDate: { $gt: date } }).sort({ effectiveDate: 1 }).exec();
}

/** The version written last, whatever its day: any new one makes an open request stale. */
export function newestFeePlan(studentId: string): Promise<IStudentFeePlan | null> {
  return StudentFeePlan.findOne({ studentId }).sort({ createdAt: -1, _id: -1 }).exec();
}

/** Every version of a student's plan, the last written first, paged (D-#761). */
export async function studentFeePlanPage(studentId: string, args: PageArgs): Promise<Page<IStudentFeePlan>> {
  await requireFinanceStudent(studentId);
  return queryPage<IStudentFeePlan, IStudentFeePlan>(StudentFeePlan, { studentId: studentId.trim() }, { createdAt: -1, _id: -1 }, args, (rows) => rows);
}

/** Append a new version. PRINCIPAL only, the first one too; others ask with FEE_PLAN_CHANGE. */
export async function setStudentFeePlan(
  input: FeePlanInput,
  actor: FinanceActor,
  approved: { enteredByUserId?: string; changeRequestId?: unknown } = {},
): Promise<IStudentFeePlan> {
  const plan = await checkedFeePlan(input);
  assertPrincipalForChange(actor);
  const row = await StudentFeePlan.create({
    ...plan,
    effectiveDate: new Date(`${plan.effectiveDate}T00:00:00.000Z`),
    enteredByUserId: approved.enteredByUserId ?? actor.userId,
    approvedByUserId: actor.userId,
    approvedAt: new Date(),
    ...(approved.changeRequestId ? { changeRequestId: approved.changeRequestId } : {}),
  });
  await writeAudit({
    eventKind: "STUDENT_FEE_PLAN_SET",
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: row._id,
    targetKind: "StudentFeePlan",
    meta: { studentId: plan.studentId, effectiveDate: plan.effectiveDate, activeHeads: plan.heads.filter((h) => h.active).length },
  });
  return row;
}

export interface StudentFeeHead {
  head: string;
  labelBn: string;
  labelEn: string;
  amount: number;
  fundPart: number;
  guardianPart: number;
}
export interface StudentFeeHeads {
  planSet: boolean;
  fundName: string | null;
  heads: StudentFeeHead[];
  /** The support's whole coverage on that date, so a head added by hand can be split too. */
  coverage: CoverageItem[];
  /** Heads the plan in force lists as off (e.g. no transport). Empty without a plan. */
  offHeads: string[];
  /** YYYY-MM-DD: no plan on the date yet, but one counts from this later day. */
  planStartsOn: string | null;
}

/** What Daily Entry fills in for a student on a date: the active heads of the plan in force then. */
export async function studentFeeHeads(studentId: string, date: Date): Promise<StudentFeeHeads> {
  await requireFeeStudent(studentId);
  const id = studentId.trim();
  const [plan, support] = await Promise.all([feePlanOn(id, date), activeSupportFor(id, date)]);
  const provider = support ? await FeeProvider.findById(support.providerId).lean() : null;
  const coverage = support?.coverage ?? [];
  const heads = (plan?.heads ?? [])
    .filter((h) => h.active)
    .map((h) => {
      const fundPart = providerShare(h.amount, coverage.find((c) => c.head === h.head));
      const head = h.head as keyof typeof FINANCE_STUDENT_FEE_HEAD_LABELS_BN;
      return {
        head: h.head,
        labelBn: FINANCE_STUDENT_FEE_HEAD_LABELS_BN[head],
        labelEn: FINANCE_STUDENT_FEE_HEAD_LABELS_EN[head],
        amount: h.amount,
        fundPart,
        guardianPart: h.amount - fundPart,
      };
    });
  const offHeads = (plan?.heads ?? []).filter((h) => !h.active).map((h) => h.head);
  const later = plan ? null : await nextFeePlanAfter(id, date);
  return {
    planSet: plan !== null,
    fundName: provider ? provider.nameBn || provider.name : null,
    heads,
    coverage,
    offHeads,
    planStartsOn: later ? later.effectiveDate.toISOString().slice(0, 10) : null,
  };
}

export interface StudentFeePaid {
  head: string;
  amount: number;
  /** YYYY-MM-DD */
  date: string;
  payer: string | null;
}

/**
 * The fee money already saved for a student in the month of `date`, head by head; undone entries and
 * their reversals do not count. Only these four fields: it warns Daily Entry before a second payment.
 */
export async function studentFeePaidInMonth(studentId: string, date: Date): Promise<StudentFeePaid[]> {
  await requireFinanceStudent(studentId);
  const from = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  const to = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
  const rows = await FinancePosting.find({ studentId: studentId.trim(), kind: "FEE_COLLECTION", date: { $gte: from, $lt: to } })
    .sort({ date: 1, createdAt: 1 })
    .lean();
  // A reversal carries the original's date, so both are in the same month.
  const undone = new Set(rows.map((r) => String(r.reversesPostingId)));
  return rows
    .filter((r) => !r.reversesPostingId && !undone.has(String(r._id)))
    .flatMap((r) =>
      (r.feeLines ?? []).map((l) => ({ head: l.head, amount: l.amount, date: r.date.toISOString().slice(0, 10), payer: r.payer ?? null })),
    );
}

/** Is a fee plan change for this student waiting for the Principal (whoever asked)? */
export async function studentFeePlanPending(studentId: string): Promise<boolean> {
  await requireFinanceStudent(studentId);
  return !!(await FinanceChangeRequest.exists({ targetKind: "FEE_PLAN_CHANGE", targetId: studentId.trim(), status: "PENDING" }));
}
