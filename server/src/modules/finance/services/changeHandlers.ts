/**
 * What each kind of change request does (owner 27 Dec 2026: any change of money data needs the
 * Principal's approval). `prepare` validates what was asked, `state` is what the target looks like
 * (compared at approval, so nothing is applied to a row that moved), `applied` finds an already made
 * change, `apply` runs the ordinary service with the Principal as actor.
 */
import { createHash } from "crypto";
import { Types } from "mongoose";
import {
  BUDGET_LINE_KIND_LABELS_BN,
  FEE_COVERAGE_TYPE_LABELS_BN,
  FEE_SUPPORT_ALLOCATION_STATUS_LABELS_BN,
  FINANCE_EXPENSE_HEAD_LABELS_BN,
  FINANCE_INCOME_HEAD_LABELS_BN,
  FINANCE_PAYMENT_MODE_LABELS_BN,
  FINANCE_POSTING_KIND_LABELS_BN,
  FINANCE_STUDENT_FEE_HEADS,
  FINANCE_STUDENT_FEE_HEAD_LABELS_BN,
  LEDGER_KIND_LABELS_BN,
  QARD_IOU_DIRECTION_LABELS_BN,
  QARD_IOU_TYPE_LABELS_BN,
  type FinancePostingKind,
  type QardIouDirection,
} from "@scd/shared";
import type { IFinanceChangeRequest, FinanceChangeTarget } from "../models/FinanceChangeRequest";
import { FinancePosting } from "../models/FinancePosting";
import { QardIouEntry } from "../models/QardIouEntry";
import { FinanceParty } from "../models/FinanceParty";
import { LedgerOpeningBalance } from "../models/LedgerOpeningBalance";
import { BudgetLine } from "../models/BudgetLine";
import { FeeSupportAllocation } from "../models/FeeSupportAllocation";
import { StudentFeePlan, type FeePlanHead } from "../models/StudentFeePlan";
import { checkedFeePlan, feePlanOn, newestFeePlan, nextFeePlanAfter, setStudentFeePlan } from "./StudentFeePlanService";
import { FinanceImportBatch } from "../models/FinanceImportBatch";
import { SalaryPostingLink } from "../models/SalaryPostingLink";
import { OnlineManualSettlement } from "../models/OnlineManualSettlement";
import { Student } from "../../foundation/models/Student";
import { personName } from "../../../lib/personName";
import { PayrollRun } from "../../hr/models/PayrollRun";
import { FinanceError, assertNotAfterToday, assertValidOpening, openingBalances, setOpeningBalance, type FinanceActor } from "./FinanceLedgerService";
import { reversePosting } from "./FinanceSnapshotService";
import { assertValidEntry, partyOutstanding, recordEntry, reverseEntry } from "./QardIouService";
import { assertValidBudget, budgetState, setBudgetLine, type SetBudgetLineInput } from "./BudgetService";
import { setFeeSupportAllocation, assertValidAllocation } from "./FeeSupportService";
import { apply as applyImport, importState, LOCK_STALE_MS } from "./EximusImportService";
import { unlinkSalaryPosting } from "./SalaryLinkService";
import { onlineHoldState, unsettleOnline, undoOnlineMonthSettle, refreshOnlineAmbiguousLogged } from "./OnlineSettlementService";
import { isAlreadyReversed } from "./undoGuard";
import { taka, label, line, change } from "./changeLines";
import { FeeProvider } from "../models/FeeProvider";
import { AcademicYear } from "../../foundation/models/AcademicYear";

export interface PreparedChange {
  payload: unknown;
  targetId: string;
  /** Bangla line the Principal reads. */
  summary: string;
  amount: number | null;
  /** Everything that will change, one line each (see changeLines). */
  details?: string[];
}

export interface ChangeHandler {
  prepare(raw: Record<string, unknown>): Promise<PreparedChange>;
  state(payload: any): Promise<string>;
  /** `resume`: the request was already approved once, so a target that is gone counts as done. */
  applied(req: IFinanceChangeRequest, payload: any, resume: boolean): Promise<string | null>;
  /** For an apply that can stop half-way: replaces the `state` comparison when it is run again. */
  unchangedForResume?(payload: any, snapshot: string): Promise<boolean>;
  /** True when an apply of this request left rows behind (it must then be finished, not reopened). */
  partlyApplied?(payload: any, req: IFinanceChangeRequest): Promise<boolean>;
  apply(payload: any, req: IFinanceChangeRequest, actor: FinanceActor): Promise<string>;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const opt = (v: unknown): string | null => str(v) || null;
const num = (v: unknown): number => (typeof v === "number" ? v : NaN);

function id(v: unknown, what: string): string {
  const s = str(v);
  if (!s || !Types.ObjectId.isValid(s)) throw new FinanceError(`${what} বৈধ নয়`);
  return s;
}

function day(v: unknown): Date {
  const d = new Date(str(v));
  if (Number.isNaN(d.getTime())) throw new FinanceError("তারিখ বৈধ নয়");
  return d;
}

const dayText = (d: Date) => d.toISOString().slice(0, 10);

// --- Undo of a saved row ----------------------------------------------------

function undoHandler(kind: "POSTING" | "QARD"): ChangeHandler {
  const reversalOf = async (targetId: string): Promise<string | null> => {
    const hit = kind === "POSTING"
      ? await FinancePosting.exists({ reversesPostingId: targetId })
      : await QardIouEntry.exists({ reversesEntryId: targetId });
    return hit ? String(hit._id) : null;
  };
  return {
    async prepare(raw) {
      const targetId = id(raw.targetId, "এন্ট্রি");
      let amount: number;
      let what: string;
      let original: unknown;
      if (kind === "POSTING") {
        const p = await FinancePosting.findById(targetId).lean();
        if (!p) throw new FinanceError("এন্ট্রি পাওয়া যায়নি");
        [amount, what, original] = [p.amount, FINANCE_POSTING_KIND_LABELS_BN[p.kind as FinancePostingKind] ?? p.kind, p.reversesPostingId];
      } else {
        const e = await QardIouEntry.findById(targetId).lean();
        if (!e) throw new FinanceError("এন্ট্রি পাওয়া যায়নি");
        [amount, what, original] = [e.amount, QARD_IOU_DIRECTION_LABELS_BN[e.direction as QardIouDirection] ?? e.direction, e.reversesEntryId];
      }
      if (original != null) throw new FinanceError("একটি উল্টো এন্ট্রি আবার বাতিল করা যায় না");
      if (await reversalOf(targetId)) throw new FinanceError("এন্ট্রিটি আগেই বাতিল করা হয়েছে");
      return { payload: { targetId }, targetId, summary: `${what} — এন্ট্রি বাতিল`, amount };
    },
    // A row never changes; whether it is already reversed is what `applied` answers.
    state: async () => "",
    applied: (_req, payload) => reversalOf(payload.targetId),
    async apply(payload, _req, actor) {
      try {
        const rev = kind === "POSTING" ? await reversePosting(payload.targetId, actor) : await reverseEntry(payload.targetId, actor);
        return String(rev._id);
      } catch (err) {
        // Reversed by someone else at the same moment: that row is the reversal.
        const done = isAlreadyReversed(err) ? await reversalOf(payload.targetId) : null;
        if (done) return done;
        throw err;
      }
    },
  };
}

// --- The six other changes --------------------------------------------------

const qardAdjustment: ChangeHandler = {
  async prepare(raw) {
    const input = {
      partyId: id(raw.partyId, "পক্ষ"),
      type: str(raw.type),
      direction: str(raw.direction),
      amount: num(raw.amount),
      date: assertNotAfterToday(day(raw.date)),
      mode: str(raw.mode),
      dueDate: raw.dueDate ? day(raw.dueDate) : null,
      note: opt(raw.note),
    };
    assertValidEntry(input);
    if (input.direction !== "ADJUSTMENT" || input.amount >= 0) throw new FinanceError("শুধু বিয়োগ সমন্বয়ের জন্য অনুমতি লাগে — বাকিগুলো সরাসরি লিখুন");
    const party = await FinanceParty.findById(input.partyId).lean();
    if (!party) throw new FinanceError("পক্ষ পাওয়া যায়নি");
    return {
      payload: input,
      targetId: [input.partyId, input.type, dayText(input.date), input.mode, input.amount].join("|"),
      details: await (async () => {
        const now = (await partyOutstanding(input.partyId)).find((r) => r.type === input.type)?.outstanding ?? 0;
        return [
          line("পক্ষ", party.nameBn || party.name),
          line("ধরন", label(QARD_IOU_TYPE_LABELS_BN, input.type)),
          line("দিক", label(QARD_IOU_DIRECTION_LABELS_BN, input.direction)),
          change("বকেয়া", taka(now), taka(Math.round((now + input.amount) * 100) / 100)),
          line("পরিমাণ", taka(input.amount)),
          line("তারিখ", dayText(input.date)),
          line("মাধ্যম", label(FINANCE_PAYMENT_MODE_LABELS_BN, input.mode)),
          line("ফেরতের তারিখ", input.dueDate ? dayText(input.dueDate) : null),
          line("নোট", input.note),
        ];
      })(),
      summary: `ধার/IOU বিয়োগ সমন্বয় · ${party.nameBn || party.name} · ${dayText(input.date)}${input.note ? ` · ${input.note}` : ""}`,
      amount: input.amount,
    };
  },
  async state(p) {
    const rows = await partyOutstanding(p.partyId);
    return JSON.stringify(rows.map((r) => [r.type, r.outstanding]).sort());
  },
  async applied(req) {
    const row = await QardIouEntry.findOne({ changeRequestId: req._id }).select("_id");
    return row ? String(row._id) : null;
  },
  async apply(p, req, actor) {
    const row = await recordEntry(
      { ...p, date: new Date(p.date), dueDate: p.dueDate ? new Date(p.dueDate) : null },
      actor,
      { enteredByUserId: String(req.requestedByUserId), changeRequestId: req._id },
    );
    return String(row._id);
  },
};

const openingBalance: ChangeHandler = {
  async prepare(raw) {
    const input = { ledger: str(raw.ledger), amount: num(raw.amount), effectiveDate: day(raw.effectiveDate), note: opt(raw.note) };
    assertValidOpening(input);
    return {
      payload: input,
      targetId: input.ledger,
      details: await (async () => {
        const declared = await LedgerOpeningBalance.exists({ ledger: input.ledger, effectiveDate: { $lte: input.effectiveDate } });
        const now = (await openingBalances(input.effectiveDate)).find((r) => r.ledger === input.ledger)?.amount ?? 0;
        return [
          line("লেজার", label(LEDGER_KIND_LABELS_BN, input.ledger)),
          change("শুরুর ব্যালেন্স", declared ? taka(now) : null, taka(input.amount)),
          line("কার্যকর তারিখ", dayText(input.effectiveDate)),
          line("নোট", input.note),
        ];
      })(),
      summary: `শুরুর ব্যালেন্স · ${input.ledger} · ${dayText(input.effectiveDate)} থেকে${input.note ? ` · ${input.note}` : ""}`,
      amount: input.amount,
    };
  },
  async state(p) {
    const latest = await LedgerOpeningBalance.findOne({ ledger: p.ledger }).sort({ createdAt: -1, _id: -1 }).select("_id");
    return latest ? String(latest._id) : "none";
  },
  async applied(req) {
    const row = await LedgerOpeningBalance.findOne({ changeRequestId: req._id }).select("_id");
    return row ? String(row._id) : null;
  },
  async apply(p, req, actor) {
    const row = await setOpeningBalance({ ...p, effectiveDate: new Date(p.effectiveDate) }, actor, {
      enteredByUserId: String(req.requestedByUserId),
      changeRequestId: req._id,
    });
    return String(row._id);
  },
};

function eximusLines(s: Awaited<ReturnType<typeof importState>>): string[] {
  const r = s.report;
  const opening = r.qard ? r.qard.opening : r.openingBalance;
  return [
    line("ফাইল", s.fileName),
    line("লেজার", label(LEDGER_KIND_LABELS_BN, s.ledger)),
    line("শাখা", s.branch),
    line("সারি", `নতুন ${r.new}টি, আগের ${r.duplicate}টি, অচেনা ${r.unmapped}টি, বাদ ${r.excluded + r.invalid}টি`),
    line("মোট জমা", taka(r.newMoney.in)),
    line("মোট খরচ", taka(r.newMoney.out)),
    line("নতুন সারির তারিখ", r.newMoney.firstDate ? `${r.newMoney.firstDate} থেকে ${r.newMoney.lastDate}` : null),
    line("বেছে নেওয়া সময়", s.upload.from || s.upload.to ? `${s.upload.from ?? "শুরু"} থেকে ${s.upload.to ?? "শেষ"}` : "পুরো ফাইল"),
    line("শুরুর ব্যালেন্স", opening?.willWrite ? `লেখা হবে · ${taka(opening.amount)}` : "লেখা হবে না"),
    ...(r.qard ? [line("নতুন পক্ষ", `${r.qard.newParties.length}টি`)] : []),
  ];
}

const uploadHash = (upload: unknown) => createHash("sha256").update(JSON.stringify(upload)).digest("hex");

const eximusImport: ChangeHandler = {
  async prepare(raw) {
    const batchId = id(raw.batchId, "আমদানি ব্যাচ");
    const s = await importState(batchId);
    const cutOff = s.status === "APPLYING" && (!s.applyingAt || s.applyingAt.getTime() < Date.now() - LOCK_STALE_MS);
    if (s.status !== "DRY_RUN" && !cutOff) throw new FinanceError("এই ব্যাচ আগেই প্রয়োগ করা হয়েছে বা এখন চলছে");
    return {
      payload: { batchId },
      targetId: batchId,
      details: eximusLines(s),
      summary: `Eximus আমদানি · ${s.ledger} · ${s.fileName} · নতুন ${s.report.new}টি, আগের ${s.report.duplicate}টি, অচেনা ${s.report.unmapped}টি`,
      amount: null,
    };
  },
  // The stored upload (hashed) and what it would write now: a change in either closes the request.
  async state(p) {
    const s = await importState(p.batchId);
    const r = s.report;
    return JSON.stringify([uploadHash(s.upload), r.new, r.duplicate, r.unmapped, r.excluded, r.invalid, r.studentNotLinked, r.openingBalance, r.qard ?? null]);
  },
  // Half written, the counts no longer match; only the file must be the same, and apply skips what is there.
  async unchangedForResume(p, snapshot) {
    return (JSON.parse(snapshot) as unknown[])[0] === uploadHash((await importState(p.batchId)).upload);
  },
  async partlyApplied(p, req) {
    const batch = await FinanceImportBatch.findById(p.batchId).select("ledger fileName").lean();
    if (!batch) return false;
    const since = { createdAt: { $gte: req.createdAt } };
    const found = await Promise.all([
      FinancePosting.exists({ "source.batchId": batch._id }),
      QardIouEntry.exists({ "source.batchId": batch._id }),
      LedgerOpeningBalance.exists({ ledger: batch.ledger, note: `Eximus opening (${batch.fileName})`, ...since }),
      FinanceParty.exists({ note: `Created by Eximus import (${batch.fileName})`, ...since }),
    ]);
    return found.some(Boolean);
  },
  async applied(_req, p) {
    const b = await FinanceImportBatch.findById(p.batchId).select("status");
    return b?.status === "APPLIED" ? p.batchId : null;
  },
  async apply(p, _req, actor) {
    const res = await applyImport(p.batchId, actor);
    if (res.written > 0) void refreshOnlineAmbiguousLogged("CHANGE");
    return p.batchId;
  },
};

const salaryUnlink: ChangeHandler = {
  async prepare(raw) {
    const postingId = id(raw.postingId, "পোস্টিং");
    const link = await SalaryPostingLink.findOne({ postingId }).lean();
    if (!link) throw new FinanceError("এই এন্ট্রি কোনো পেরোল রানের সাথে যুক্ত নেই");
    const [run, posting] = await Promise.all([
      PayrollRun.findById(link.payrollRunId).select("monthKey").lean<{ monthKey: string }>(),
      FinancePosting.findById(postingId).lean(),
    ]);
    return {
      payload: { postingId },
      targetId: postingId,
      details: [
        change("পেরোল রান", run?.monthKey, "যুক্ত থাকবে না"),
        line("তারিখ", posting ? dayText(posting.date) : null),
        line("পরিমাণ", posting ? taka(posting.amount) : null),
        line("মাধ্যম", posting ? label(FINANCE_PAYMENT_MODE_LABELS_BN, posting.mode) : null),
      ],
      summary: `বেতনের এন্ট্রি পেরোল রান থেকে আলাদা করা · ${run?.monthKey ?? ""}${posting ? ` · ${dayText(posting.date)}` : ""}`,
      amount: posting?.amount ?? null,
    };
  },
  async state(p) {
    const link = await SalaryPostingLink.findOne({ postingId: p.postingId }).lean();
    return link ? `${String(link._id)}|${String(link.payrollRunId)}` : "none";
  },
  async applied(_req, p, resume) {
    return resume && !(await SalaryPostingLink.exists({ postingId: p.postingId })) ? p.postingId : null;
  },
  async apply(p, _req, actor) {
    await unlinkSalaryPosting(p.postingId, actor);
    return p.postingId;
  },
};

const onlineUnsettle: ChangeHandler = {
  async prepare(raw) {
    const postingId = id(raw.postingId, "পোস্টিং");
    if ((await onlineHoldState(postingId)) === "none") throw new FinanceError("এই রশিদ ব্যাংকে আসা হিসেবে চিহ্নিত নয়");
    const posting = await FinancePosting.findById(postingId).lean();
    return {
      payload: { postingId, note: opt(raw.note) },
      targetId: postingId,
      details: [
        change("অবস্থা", "ব্যাংকে এসেছে বলে চিহ্নিত", "আবার অপেক্ষায়"),
        line("রশিদের তারিখ", posting ? dayText(posting.date) : null),
        line("পরিমাণ", posting ? taka(posting.amount) : null),
        line("নোট", opt(raw.note)),
      ],
      summary: `অনলাইন রশিদের ব্যাংক-মিল তুলে নেওয়া${posting ? ` · ${dayText(posting.date)}` : ""}`,
      amount: posting?.amount ?? null,
    };
  },
  state: (p) => onlineHoldState(p.postingId),
  async applied(_req, p, resume) {
    return resume && (await onlineHoldState(p.postingId)) === "none" ? p.postingId : null;
  },
  async apply(p, _req, actor) {
    await unsettleOnline(p.postingId, p.note, actor);
    return p.postingId;
  },
};

const onlineMonthUndo: ChangeHandler = {
  async prepare(raw) {
    const batchId = id(raw.batchId, "ব্যাচ");
    const rows = await OnlineManualSettlement.find({ batchId }).select("month postingId").lean();
    if (rows.length === 0) throw new FinanceError("এই মাসিক নিষ্পত্তি পাওয়া যায়নি বা আগেই ফেরানো");
    return {
      payload: { batchId },
      targetId: batchId,
      details: await (async () => {
        const receipts = await FinancePosting.find({ _id: { $in: rows.map((r) => r.postingId) } }).select("amount").lean();
        return [
          line("মাস", rows[0].month),
          change("অবস্থা", `${rows.length}টি রশিদ ব্যাংকে এসেছে বলে চিহ্নিত`, "আবার অপেক্ষায়"),
          line("মোট পরিমাণ", taka(receipts.reduce((t, r) => t + r.amount, 0))),
        ];
      })(),
      summary: `পুরো মাস হাতে মেলানো ফেরানো · ${rows[0].month ?? ""} · ${rows.length}টি রশিদ`,
      amount: null,
    };
  },
  async state(p) {
    const rows = await OnlineManualSettlement.find({ batchId: p.batchId }).select("postingId").lean();
    return rows.map((r) => String(r.postingId)).sort().join(",");
  },
  async applied(_req, p, resume) {
    return resume && !(await OnlineManualSettlement.exists({ batchId: p.batchId })) ? p.batchId : null;
  },
  async apply(p, _req, actor) {
    await undoOnlineMonthSettle(p.batchId, actor);
    return p.batchId;
  },
};

const budgetChange: ChangeHandler = {
  async prepare(raw) {
    // Accepted as { month: amount } or as the mutation's [{ monthKey, amount }] list.
    const sent = raw.monthlyOverrides;
    const overrides = Array.isArray(sent)
      ? Object.fromEntries((sent as Array<Record<string, unknown>>).map((o) => [str(o?.monthKey), o?.amount]))
      : sent && typeof sent === "object"
        ? (sent as Record<string, unknown>)
        : null;
    const input: SetBudgetLineInput = {
      academicYearId: id(raw.academicYearId, "শিক্ষাবর্ষ"),
      head: str(raw.head),
      kind: str(raw.kind),
      annualAmount: num(raw.annualAmount),
      monthlyOverrides: overrides ? Object.fromEntries(Object.entries(overrides).map(([k, v]) => [k, num(v)])) : null,
      note: opt(raw.note),
    };
    assertValidBudget(input);
    const current = await BudgetLine.findOne({ academicYearId: input.academicYearId, head: input.head });
    if (!current) throw new FinanceError("এই খাতে এখনো বাজেট নেই — নতুনটি সরাসরি সংরক্ষণ করুন");
    return {
      payload: input,
      targetId: `${input.academicYearId}|${input.head}`,
      details: await (async () => {
        const year = await AcademicYear.findById(input.academicYearId).select("label").lean();
        const heads = input.kind === "EXPENSE" ? FINANCE_EXPENSE_HEAD_LABELS_BN : FINANCE_INCOME_HEAD_LABELS_BN;
        const months = (o: Record<string, number>) =>
          Object.entries(o).sort().map(([k, v]) => `${k} ${taka(v)}`).join(", ");
        const held = current.monthlyOverrides;
        const now = months(held instanceof Map ? Object.fromEntries(held) : (held ?? {}));
        const after = input.monthlyOverrides;
        const monthly = !after
          ? line("মাসভিত্তিক পরিমাণ", now ? `${now} (আগেরটাই থাকবে)` : null)
          : change("মাসভিত্তিক পরিমাণ", now, months(after) || (now ? "সব মুছে যাবে" : null));
        return [
          line("শিক্ষাবর্ষ", year?.label),
          line("খাত", label(heads, input.head)),
          change("ধরন", label(BUDGET_LINE_KIND_LABELS_BN, current.kind), label(BUDGET_LINE_KIND_LABELS_BN, input.kind)),
          change("বার্ষিক পরিমাণ", taka(current.annualAmount), taka(input.annualAmount)),
          monthly,
          change("নোট", current.note, input.note),
        ];
      })(),
      summary: `বাজেট বদল · ${input.head} · ${current.annualAmount} থেকে ${input.annualAmount}${input.note ? ` · ${input.note}` : ""}`,
      amount: input.annualAmount,
    };
  },
  state: (p) => budgetState(p.academicYearId, p.head),
  async applied(req, p) {
    const line = await BudgetLine.findOne({ academicYearId: p.academicYearId, head: p.head, changeRequestId: req._id }).select("_id");
    return line ? String(line._id) : null;
  },
  async apply(p, req, actor) {
    const line = await setBudgetLine(p, actor, { changeRequestId: req._id });
    return String(line._id);
  },
};

const feeSupportChange: ChangeHandler = {
  async prepare(raw) {
    const coverage = Array.isArray(raw.coverage) ? (raw.coverage as Array<Record<string, unknown>>) : [];
    const input = {
      studentId: id(raw.studentId, "শিক্ষার্থী"),
      providerId: id(raw.providerId, "প্রদানকারী"),
      coverage: coverage.map((c) => ({ head: str(c?.head), type: str(c?.type), amount: c?.amount == null ? null : num(c.amount) })),
      effectiveDate: day(raw.effectiveDate),
      endDate: raw.endDate ? day(raw.endDate) : null,
      status: str(raw.status) || "ACTIVE",
      note: opt(raw.note),
    };
    await assertValidAllocation(input);
    const s = await Student.findById(input.studentId).select("schoolId name nameBn").lean();
    const parts = input.coverage.map((c) => `${c.head} ${c.type === "AMOUNT" ? c.amount : c.type}`).join(", ");
    return {
      payload: input,
      targetId: input.studentId,
      details: await (async () => {
        // The row in force on the asked day, chosen as activeAllocationFor chooses it.
        const now = await FeeSupportAllocation.findOne({ studentId: input.studentId, effectiveDate: { $lte: input.effectiveDate } })
          .sort({ effectiveDate: -1, createdAt: -1, _id: -1 })
          .lean();
        const providers = await FeeProvider.find({ _id: { $in: [now?.providerId, input.providerId].filter(Boolean) } }).lean();
        const provider = (pid: unknown) => {
          const hit = providers.find((x) => String(x._id) === String(pid));
          return hit ? hit.nameBn || hit.name : null;
        };
        const covered = (list: Array<{ head: string; type: string; amount?: number | null }>) =>
          list
            .map((c) => `${label(FINANCE_STUDENT_FEE_HEAD_LABELS_BN, c.head)} ${c.type === "AMOUNT" ? taka(c.amount ?? 0) : label(FEE_COVERAGE_TYPE_LABELS_BN, c.type)}`)
            .join(", ");
        const status = (v: string) => label(FEE_SUPPORT_ALLOCATION_STATUS_LABELS_BN, v);
        return [
          line("শিক্ষার্থী", s ? `${personName(s)} · ${s.schoolId}` : null),
          change("প্রদানকারী", provider(now?.providerId), provider(input.providerId)),
          change("খাত", now ? covered(now.coverage) : null, covered(input.coverage)),
          change("কার্যকর তারিখ", now ? dayText(now.effectiveDate) : null, dayText(input.effectiveDate)),
          change("শেষ তারিখ", now?.endDate ? dayText(now.endDate) : null, input.endDate ? dayText(input.endDate) : null),
          change("অবস্থা", now ? status(now.status) : null, status(input.status === "ENDED" ? "ENDED" : "ACTIVE")),
          change("নোট", now?.note, input.note),
        ];
      })(),
      summary: `ফি সহায়তা বদল · ${s ? `${personName(s)} · ${s.schoolId}` : ""} · ${parts} · ${dayText(input.effectiveDate)} থেকে${input.status === "ENDED" ? " (শেষ)" : ""}`,
      amount: null,
    };
  },
  async state(p) {
    const latest = await FeeSupportAllocation.findOne({ studentId: p.studentId }).sort({ createdAt: -1, _id: -1 }).select("_id");
    return latest ? String(latest._id) : "none";
  },
  async applied(req) {
    const row = await FeeSupportAllocation.findOne({ changeRequestId: req._id }).select("_id");
    return row ? String(row._id) : null;
  },
  async apply(p, req, actor) {
    const row = await setFeeSupportAllocation(
      { ...p, effectiveDate: new Date(p.effectiveDate), endDate: p.endDate ? new Date(p.endDate) : null },
      actor,
      { enteredByUserId: String(req.requestedByUserId), changeRequestId: req._id },
    );
    return String(row._id);
  },
};

const planText = (h: FeePlanHead | undefined): string | null => (h ? `${taka(h.amount)}${h.active ? "" : " (বন্ধ)"}` : null);

const feePlanChange: ChangeHandler = {
  async prepare(raw) {
    const input = await checkedFeePlan(raw);
    const day = new Date(`${input.effectiveDate}T00:00:00.000Z`);
    const [s, now, next] = await Promise.all([
      Student.findById(input.studentId).select("schoolId name nameBn").lean(),
      feePlanOn(input.studentId, day),
      nextFeePlanAfter(input.studentId, day),
    ]);
    const who = s ? `${personName(s)} · ${s.schoolId}` : "";
    const lines = FINANCE_STUDENT_FEE_HEADS.flatMap((head) => {
      const before = now?.heads.find((h) => h.head === head);
      const after = input.heads.find((h) => h.head === head);
      return before || after ? [change(label(FINANCE_STUDENT_FEE_HEAD_LABELS_BN, head), planText(before), planText(after))] : [];
    });
    return {
      payload: input,
      targetId: input.studentId,
      details: [
        line("শিক্ষার্থী", who),
        line("কার্যকর তারিখ", input.effectiveDate),
        ...lines,
        // It takes over from its own day, whatever is approved here.
        ...(next ? [`${dayText(next.effectiveDate)} থেকে অন্য একটি হিসাব আগে থেকেই ঠিক করা আছে`] : []),
      ],
      summary: `শিক্ষার্থীর ফি খাত ও পরিমাণ · ${who} · ${input.effectiveDate} থেকে`,
      amount: null,
    };
  },
  async state(p) {
    const latest = await newestFeePlan(p.studentId);
    return latest ? String(latest._id) : "none";
  },
  async applied(req) {
    const row = await StudentFeePlan.findOne({ changeRequestId: req._id }).select("_id");
    return row ? String(row._id) : null;
  },
  async apply(p, req, actor) {
    const row = await setStudentFeePlan(p, actor, { enteredByUserId: String(req.requestedByUserId), changeRequestId: req._id });
    return String(row._id);
  },
};

export const CHANGE_HANDLERS: Record<FinanceChangeTarget, ChangeHandler> = {
  POSTING: undoHandler("POSTING"),
  QARD: undoHandler("QARD"),
  QARD_ADJUSTMENT: qardAdjustment,
  OPENING_BALANCE: openingBalance,
  EXIMUS_IMPORT: eximusImport,
  SALARY_UNLINK: salaryUnlink,
  ONLINE_UNSETTLE: onlineUnsettle,
  ONLINE_MONTH_UNDO: onlineMonthUndo,
  BUDGET_CHANGE: budgetChange,
  FEE_SUPPORT_CHANGE: feeSupportChange,
  FEE_PLAN_CHANGE: feePlanChange,
};
