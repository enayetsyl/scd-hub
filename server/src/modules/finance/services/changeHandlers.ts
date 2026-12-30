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
import { checkedFeesNotStarted, feesNotStartedState, setFeesNotStarted } from "./FeesNotStartedService";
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
import { apply as applyImport, importState, parseAliasCsv, LOCK_STALE_MS } from "./EximusImportService";
import { parseSidecar } from "../eximusImportPlan";
import { unlinkSalaryPosting } from "./SalaryLinkService";
import {
  onlineHoldState,
  unsettleOnline,
  undoOnlineMonthSettle,
  refreshOnlineAmbiguousLogged,
  assertHandSettleable,
  isBeforeStatements,
  settleOnlineManual,
  settleOnlineMonthManual,
  monthSettleScope,
} from "./OnlineSettlementService";
import {
  checkMatch,
  lineState,
  sameIds,
  setLineIgnored,
  setManualMatch,
  applyStatementImport,
  reviewStatement,
  warningKey,
  warningTextBn,
  noteChanges,
  notesNeedPrincipal,
  notesState,
  setLineNotes,
  type LineNotesInput,
} from "./BankStatementService";
import { BankStatementUpload } from "../models/BankStatementUpload";
import { withStatementImportLock } from "./statementImportLock";
import { BankStatementLine } from "../models/BankStatementLine";
import { isAlreadyReversed } from "./undoGuard";
import { taka, label, line, change, someNames } from "./changeLines";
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
  /** Run before an approval is taken: throws when something new must be read first. `shown` = the warning
   *  keys the approver's card showed (null: an app that sends none). */
  confirm?(payload: any, req: IFinanceChangeRequest, shown: string[] | null): Promise<string[] | void>;
  /** Runs a whole approval alone, so that nothing else writes between its check and its write. */
  exclusive?<T>(run: () => Promise<T>): Promise<T>;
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

/** "name · school ID" of each posting's student, by posting id; postings without one are left out. */
async function peopleOf(
  postings: Array<{ _id: unknown; studentId?: unknown; source?: { student?: { name?: string | null; schoolId?: string | null } | null } | null }>,
): Promise<Map<string, string>> {
  const students = await Student.find({ _id: { $in: postings.map((p) => p.studentId).filter(Boolean) } }).select("schoolId name nameBn").lean();
  const out = new Map<string, string>();
  for (const p of postings) {
    const s = students.find((x) => String(x._id) === String(p.studentId));
    const imported = p.source?.student;
    const who = (s ? [personName(s), s.schoolId] : [imported?.name, imported?.schoolId]).filter(Boolean).join(" · ");
    if (who) out.set(String(p._id), who);
  }
  return out;
}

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
      summary: `শুরুর ব্যালেন্স · ${label(LEDGER_KIND_LABELS_BN, input.ledger)} · ${dayText(input.effectiveDate)} থেকে${input.note ? ` · ${input.note}` : ""}`,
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
  const split = r.qard?.opening ?? null;
  const total = (rows: { amount: number }[]) => rows.reduce((a, o) => a + o.amount, 0);
  const names = (rows: { party: string; amount: number }[]) => rows.map((o) => `${o.party} ${taka(o.amount)}`).join(", ");
  // What came with the file and steers where the money is booked.
  const aliases = parseAliasCsv(s.upload.aliasText).pairs.length;
  const splits = r.qard?.opening?.parties ?? 0;
  const students = new Set([...parseSidecar(s.upload.sidecarText).map.values()].map((e) => e.schoolId)).size;
  const extras = [
    aliases ? `নামের বিকল্প ${aliases}টি` : "",
    splits ? `শুরুর বকেয়ার ভাগ ${splits}টি` : "",
    students ? `শিক্ষার্থী ${students}জন` : "",
  ].filter(Boolean).join(", ");
  return [
    line("ফাইল", s.fileName),
    ...(extras ? [line("সাথের তথ্য", extras)] : []),
    line("লেজার", label(LEDGER_KIND_LABELS_BN, s.ledger)),
    line("শাখা", s.branch),
    line("সারি", `নতুন ${r.new}টি, আগের ${r.duplicate}টি, অচেনা ${r.unmapped}টি, বাদ ${r.excluded + r.invalid}টি`),
    line("মোট জমা", taka(r.newMoney.in)),
    line("মোট খরচ", taka(r.newMoney.out)),
    line("নতুন সারির তারিখ", r.newMoney.firstDate ? `${r.newMoney.firstDate} থেকে ${r.newMoney.lastDate}` : null),
    line("বেছে নেওয়া সময়", s.upload.from || s.upload.to ? `${s.upload.from ?? "শুরু"} থেকে ${s.upload.to ?? "শেষ"}` : "পুরো ফাইল"),
    line("শুরুর ব্যালেন্স", opening?.willWrite ? `লেখা হবে · ${taka(split ? total(split.willAdd) : opening.amount)}` : "লেখা হবে না"),
    // Who gets an opening row, and the warnings about it: the same text as in the dry run.
    ...(split?.lines ?? []),
    // Part of the opening stands already (an import that stopped): say what this one adds.
    ...(split?.alreadyThere.length && split.willAdd.length
      ? [line("শুরুর বকেয়ার সারি", `আগে থেকে আছে ${split.alreadyThere.length}টি, যোগ হবে ${split.willAdd.length}টি · ${taka(total(split.willAdd))}`)]
      : []),
    ...(split?.replacesUndone.length ? [line("আগে বাতিল করা এই সারির বদলে নতুন ভাগ", names(split.replacesUndone))] : []),
    ...(split?.undoneEarlier.length
      ? [
          line("আগে বাতিল করা, ফেরত আনা হবে না", names(split.undoneEarlier)),
          line("শুরুর বকেয়ার প্রত্যাশিত মোট", `${taka(split.amount)} − বাতিল ${taka(total(split.undoneEarlier))} = ${taka(split.expectedTotal)} (হাতে লেখা সারি বাদে)`),
        ]
      : []),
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
      summary: `Eximus আমদানি · ${label(LEDGER_KIND_LABELS_BN, s.ledger)} · ${s.fileName} · নতুন ${s.report.new}টি, আগের ${s.report.duplicate}টি, অচেনা ${s.report.unmapped}টি`,
      amount: null,
    };
  },
  // The stored upload (hashed) and what it would write now: a change in either closes the request.
  async state(p) {
    const s = await importState(p.batchId);
    const r = s.report;
    // `lines` is text to read, not what is written: a new warning must not close the request.
    const qard = r.qard?.opening ? { ...r.qard, opening: { ...r.qard.opening, lines: undefined } } : r.qard ?? null;
    return JSON.stringify([uploadHash(s.upload), r.new, r.duplicate, r.unmapped, r.excluded, r.invalid, r.studentNotLinked, r.openingBalance, qard]);
  },
  // Half written, the counts no longer match; only the file must be the same. Apply compares the
  // rows again: what is there is skipped, and a row undone in between stays out (listed in the batch report).
  async unchangedForResume(p, snapshot) {
    return (JSON.parse(snapshot) as unknown[])[0] === uploadHash((await importState(p.batchId)).upload);
  },
  async partlyApplied(p) {
    // By the batch's own id, never by file name: another upload of the same file is not this one.
    const id = new Types.ObjectId(p.batchId as string);
    const found = await Promise.all([
      FinancePosting.exists({ "source.batchId": id }),
      QardIouEntry.exists({ "source.batchId": id }),
      LedgerOpeningBalance.exists({ importBatchId: id }),
      FinanceParty.exists({ importBatchId: id }),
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
    // A bank-settled receipt releases its WHOLE line: the card shows everything that goes with it.
    const held = await BankStatementLine.findOne({ onlineReceiptIds: new Types.ObjectId(postingId) });
    const receipts = held ? await FinancePosting.find({ _id: { $in: held.onlineReceiptIds ?? [] } }).sort({ date: 1, _id: 1 }).lean() : [];
    const names = [...new Set((await peopleOf(receipts)).values())];
    const total = Math.round(receipts.reduce((t, r) => t + r.amount, 0) * 100) / 100;
    return {
      payload: { postingId, note: opt(raw.note) },
      targetId: postingId,
      details: [
        change("অবস্থা", held ? `${receipts.length}টি রশিদ ব্যাংকে এসেছে বলে চিহ্নিত` : "ব্যাংকে এসেছে বলে চিহ্নিত", "আবার অপেক্ষায়"),
        ...(held ? [...bankLineLines(held), line("মোট পরিমাণ", taka(total)), line("শিক্ষার্থী", someNames(names))] : []),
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
      summary: `বাজেট বদল · ${label(input.kind === "EXPENSE" ? FINANCE_EXPENSE_HEAD_LABELS_BN : FINANCE_INCOME_HEAD_LABELS_BN, input.head)} · ${taka(current.annualAmount)} থেকে ${taka(input.annualAmount)}${input.note ? ` · ${input.note}` : ""}`,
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
    const covered = (list: Array<{ head: string; type: string; amount?: number | null }>) =>
      list
        .map((c) => `${label(FINANCE_STUDENT_FEE_HEAD_LABELS_BN, c.head)} ${c.type === "AMOUNT" ? taka(c.amount ?? 0) : label(FEE_COVERAGE_TYPE_LABELS_BN, c.type)}`)
        .join(", ");
    const parts = covered(input.coverage);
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

const feesNotStartedChange: ChangeHandler = {
  async prepare(raw) {
    const { student, on } = await checkedFeesNotStarted(raw.studentId, raw.on);
    const who = `${personName(student)} · ${student.schoolId}`;
    const word = (v: boolean) => (v ? "চালু" : "বন্ধ");
    return {
      payload: { studentId: String(student._id), on },
      targetId: String(student._id),
      details: [line("শিক্ষার্থী", who), change("ফি এখনো শুরু হয়নি", word(!on), word(on))],
      summary: `ফি এখনো শুরু হয়নি ${on ? "চালু" : "বন্ধ"} করা · ${who}`,
      amount: null,
    };
  },
  state: (p) => feesNotStartedState(p.studentId),
  async applied(req, p) {
    const row = await Student.exists({ _id: p.studentId, feesNotStartedRequestId: req._id });
    return row ? String(row._id) : null;
  },
  async apply(p, req, actor) {
    await setFeesNotStarted(p.studentId, p.on, actor, { requestedByUserId: String(req.requestedByUserId), changeRequestId: req._id });
    return p.studentId;
  },
};

// --- Bank actions no statement proves, or that take a proof away --------------

const onlineSettle: ChangeHandler = {
  async prepare(raw) {
    const postingId = id(raw.postingId, "পোস্টিং");
    const note = str(raw.note).slice(0, 300);
    if (!note) throw new FinanceError("টীকা লিখুন — a note is required");
    const r = await assertHandSettleable(postingId);
    const posting = await FinancePosting.findById(postingId).lean();
    const who = (posting ? await peopleOf([posting]) : new Map<string, string>()).get(postingId);
    const voucherNo = posting?.source?.voucherNo;
    const before = await isBeforeStatements(r.date);
    return {
      payload: { postingId, note },
      targetId: postingId,
      summary: [`অনলাইন রশিদ ব্যাংকে এসেছে (হাতে) · ${dayText(r.date)}`, who, voucherNo].filter(Boolean).join(" · "),
      amount: r.amount,
      details: [
        change("অবস্থা", before ? "স্টেটমেন্টের আগের সময়ের" : "অপেক্ষায়", "ব্যাংকে এসেছে বলে হাতে চিহ্ন দেওয়া"),
        line("শিক্ষার্থী", who),
        line("ভাউচার", voucherNo),
        line("রশিদের তারিখ", dayText(r.date)),
        line("পরিমাণ", taka(r.amount)),
        line("মাধ্যম", label(FINANCE_PAYMENT_MODE_LABELS_BN, r.mode)),
        line("টীকা", note),
      ],
    };
  },
  async state(p) {
    const reversed = await FinancePosting.exists({ reversesPostingId: p.postingId });
    return `${await onlineHoldState(p.postingId)}|${reversed ? "reversed" : "live"}`;
  },
  async applied(req) {
    const row = await OnlineManualSettlement.findOne({ changeRequestId: req._id }).select("_id");
    return row ? String(row._id) : null;
  },
  async apply(p, req, actor) {
    await settleOnlineManual(p.postingId, p.note, actor, { enteredByUserId: String(req.requestedByUserId), changeRequestId: req._id });
    return p.postingId;
  },
};

const onlineMonthSettle: ChangeHandler = {
  async prepare(raw) {
    const month = str(raw.month);
    const note = str(raw.note).slice(0, 300);
    if (!note) throw new FinanceError("টীকা লিখুন — a note is required");
    const sc = await monthSettleScope(month);
    if (sc.hasStatementLines) throw new FinanceError("এই মাসের ব্যাংক স্টেটমেন্ট আছে — মিলিয়ে নিন, হাতে একসাথে নয় — this month has statement lines; match them instead");
    if (sc.pendingCount > 0) throw new FinanceError(`এই মাসে ${sc.pendingCount}টি অপেক্ষমাণ রশিদ আছে — আগে সেগুলো মেলান`);
    if (sc.before.length === 0) throw new FinanceError("এই মাসে হাতে লেখার মতো কোনো রশিদ নেই");
    const days = sc.before.map((r) => dayText(r.date)).sort();
    const total = Math.round(sc.before.reduce((t, r) => t + r.amount, 0) * 100) / 100;
    return {
      // The receipts shown: approval settles exactly these.
      payload: { month, note, postingIds: sc.before.map((r) => r.postingId).sort() },
      targetId: month,
      summary: `পুরো মাস হাতে মেলানো · ${month} · ${sc.before.length}টি রশিদ`,
      amount: total,
      details: [
        line("মাস", month),
        change("অবস্থা", `${sc.before.length}টি রশিদ স্টেটমেন্টের আগের`, "ব্যাংকে এসেছে বলে হাতে চিহ্ন দেওয়া"),
        line("মোট পরিমাণ", taka(total)),
        line("প্রথম রশিদ", days[0]),
        line("শেষ রশিদ", days[days.length - 1]),
        line("মাধ্যম", label(FINANCE_PAYMENT_MODE_LABELS_BN, "ONLINE")),
        line("টীকা", note),
      ],
    };
  },
  async state(p) {
    const sc = await monthSettleScope(p.month);
    return JSON.stringify([sc.before.map((r) => r.postingId).sort(), sc.hasStatementLines, sc.pendingCount]);
  },
  // Half written, the month holds fewer receipts than were shown; apply takes only the shown ones.
  unchangedForResume: async () => true,
  async partlyApplied(_p, req) {
    return !!(await OnlineManualSettlement.exists({ batchId: req._id }));
  },
  async applied(req, p) {
    const written = await OnlineManualSettlement.countDocuments({ batchId: req._id });
    return written === (p.postingIds as string[]).length ? String(req._id) : null;
  },
  async apply(p, req, actor) {
    await settleOnlineMonthManual(p.month, p.note, actor, { enteredByUserId: String(req.requestedByUserId), batchId: req._id, only: p.postingIds });
    return String(req._id);
  },
};

async function bankLine(lineId: string) {
  const found = await BankStatementLine.findById(lineId);
  if (!found) throw new FinanceError("লাইন পাওয়া যায়নি — line not found");
  return found;
}

const bankLineLines = (l: Awaited<ReturnType<typeof bankLine>>) => [
  line("তারিখ", dayText(l.txnDate)),
  line("বিবরণ", l.particulars),
  line(l.credit > 0 ? "জমা" : "উত্তোলন", taka(l.credit > 0 ? l.credit : l.debit)),
];

/** The book entries of a match, for the card. */
async function matchText(ids: readonly unknown[]): Promise<string> {
  if (ids.length === 0) return "";
  const rows = await FinancePosting.find({ _id: { $in: ids.map(String) } }).sort({ date: 1, _id: 1 }).lean();
  const people = await peopleOf(rows);
  // Voucher, person and note tell apart two entries of one day and amount.
  return rows
    .map((r) =>
      [`${dayText(r.date)} ${taka(r.amount)} ${label(FINANCE_POSTING_KIND_LABELS_BN, r.kind)}`, r.source?.voucherNo, people.get(String(r._id)), r.note]
        .filter(Boolean)
        .join(" · "),
    )
    .join(", ");
}

const stateOfLine = async (p: { lineId: string }) => lineState(await bankLine(p.lineId));

const bankLineIgnore: ChangeHandler = {
  async prepare(raw) {
    const lineId = id(raw.lineId, "লাইন");
    const l = await bankLine(lineId);
    if (l.matchStatus === "IGNORED") throw new FinanceError("লাইনটি আগেই বাদ দেওয়া হয়েছে");
    if ((l.onlineReceiptIds?.length ?? 0) > 0) throw new FinanceError("এই লাইন অনলাইন পেমেন্ট মেলানো — আগে মিল তুলে নিন");
    return {
      payload: { lineId },
      targetId: lineId,
      summary: `ব্যাংক লাইন বাদ · ${dayText(l.txnDate)}`,
      amount: l.credit > 0 ? l.credit : l.debit,
      details: [
        ...bankLineLines(l),
        change("অবস্থা", l.matchedPostingIds.length ? "মেলানো" : "মেলেনি", "বাদ"),
        line("যে মিল মুছে যাবে", await matchText(l.matchedPostingIds)),
      ],
    };
  },
  state: stateOfLine,
  async applied(_req, p, resume) {
    return resume && (await bankLine(p.lineId)).matchStatus === "IGNORED" ? p.lineId : null;
  },
  async apply(p, req, actor) {
    await setLineIgnored(p.lineId, true, actor, req.snapshot);
    return p.lineId;
  },
};

const bankMatchChange: ChangeHandler = {
  async prepare(raw) {
    const lineId = id(raw.lineId, "লাইন");
    const postingIds = [...new Set((Array.isArray(raw.postingIds) ? raw.postingIds : []).map(str).filter(Boolean))].sort();
    const l = await bankLine(lineId);
    if (l.matchedPostingIds.length === 0) throw new FinanceError("লাইনটি এখনো মেলানো হয়নি — প্রথম মিল সরাসরি করুন");
    if (sameIds(l.matchedPostingIds, postingIds)) throw new FinanceError("মিলটি একই আছে");
    await checkMatch(l, postingIds);
    return {
      payload: { lineId, postingIds },
      targetId: lineId,
      summary: `ব্যাংক লাইনের মিল ${postingIds.length ? "বদল" : "মোছা"} · ${dayText(l.txnDate)}`,
      amount: l.credit > 0 ? l.credit : l.debit,
      details: [...bankLineLines(l), change("মিল", await matchText(l.matchedPostingIds), await matchText(postingIds))],
    };
  },
  state: stateOfLine,
  async applied(_req, p, resume) {
    return resume && sameIds((await bankLine(p.lineId)).matchedPostingIds, p.postingIds) ? p.lineId : null;
  },
  async apply(p, req, actor) {
    await setManualMatch(p.lineId, p.postingIds, actor, req.snapshot);
    return p.lineId;
  },
};

// --- Bank statement upload and line details ---------------------------------

/** The stored file of an upload request, as the statement reader takes it. */
export async function storedStatement(sha256: string): Promise<string> {
  const u = await BankStatementUpload.findOne({ sha256 }).select("+bytes");
  if (!u) throw new FinanceError("ফাইলটি পাওয়া যায়নি — the stored file was not found");
  return u.bytes.toString("base64");
}

/** Which lines the upload would add now; approval refuses when this differs from what was shown. */
const statementState = async (p: { sha256: string }) =>
  createHash("sha256").update((await reviewStatement(await storedStatement(p.sha256))).newKeys.join("\n")).digest("hex");

const bankStatementImport: ChangeHandler = {
  async prepare(raw) {
    const fileBase64 = str(raw.fileBase64);
    const filename = str(raw.filename).slice(0, 200) || "statement";
    const r = await reviewStatement(fileBase64);
    const bytes = Buffer.from(fileBase64, "base64");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    try {
      await BankStatementUpload.updateOne({ sha256 }, { $setOnInsert: { bytes } }, { upsert: true });
    } catch (err) {
      // The same file sent twice at once: the other send stored it.
      if ((err as { code?: number }).code !== 11000) throw err;
    }
    const warnings = r.warnings.map((w) => `সতর্কতা (পাঠানোর সময়): ${warningTextBn(w)}`);
    return {
      payload: { sha256, filename, warnings: r.warnings.map(warningKey) },
      targetId: sha256,
      summary: `ব্যাংক স্টেটমেন্ট আপলোড · ${filename} · ${r.fromDate} থেকে ${r.toDate} · নতুন ${r.newRows}টি`,
      amount: null,
      details: [
        ...warnings,
        line("ফাইল", filename),
        line("সময়", `${r.fromDate} থেকে ${r.toDate}`),
        line("সারি", `নতুন ${r.newRows}টি, আগের ${r.duplicateRows}টি`),
        line("মোট জমা", taka(r.totalCredit)),
        line("মোট উত্তোলন", taka(r.totalDebit)),
        line("শুরুর ব্যালেন্স", taka(r.openingBalance)),
        line("শেষ ব্যালেন্স", taka(r.closingBalance)),
      ],
    };
  },
  state: statementState,
  exclusive: withStatementImportLock,
  async confirm(p, req, shown) {
    // A changed set of new lines is for the stale check, not for a warning.
    if ((await statementState(p)) !== req.snapshot) return;
    const seen = new Set(shown ?? (p.warnings as string[] | undefined) ?? []);
    const { warnings } = await reviewStatement(await storedStatement(p.sha256));
    const added = warnings.filter((w) => !seen.has(warningKey(w)));
    if (added.length) {
      // An app that sends nothing cannot show the new warning: it has to be updated.
      const next = shown ? "দেখে নিন, তারপরও চাইলে আবার অনুমতি দিন।" : "সতর্কতা দেখে অনুমতি দিতে অ্যাপ আপডেট করুন।";
      throw new FinanceError(`নতুন সতর্কতা দেখা দিয়েছে: ${added.map(warningTextBn).join("; ")}। ${next}`);
    }
    return warnings.map(warningKey);
  },
  async applied(req, p) {
    return (await BankStatementUpload.exists({ sha256: p.sha256, appliedRequestIds: req._id })) ? String(req._id) : null;
  },
  // Lines are only ever added from the stored file, so finishing cannot write anything that was not shown.
  unchangedForResume: async () => true,
  async partlyApplied(_p, req) {
    return !!(await BankStatementLine.exists({ importBatch: String(req._id) }));
  },
  async apply(p, req, actor) {
    await applyStatementImport(await storedStatement(p.sha256), p.filename, actor, {
      batchId: String(req._id),
      enteredByUserId: String(req.requestedByUserId),
    });
    await BankStatementUpload.updateOne({ sha256: p.sha256 }, { $addToSet: { appliedRequestIds: req._id } });
    void refreshOnlineAmbiguousLogged("UPLOAD");
    return String(req._id);
  },
};

const notesInput = (raw: Record<string, unknown>): LineNotesInput => {
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  return { claimedBy: text(raw.claimedBy), eximusReceiptNo: text(raw.eximusReceiptNo), note: text(raw.note) };
};

const NOTE_FIELD_BN = { claimedBy: "কার জমা (দাবিদার)", eximusReceiptNo: "এক্সিমাস রশিদ নম্বর", note: "টীকা" } as const;

const bankLineNotes: ChangeHandler = {
  async prepare(raw) {
    const lineId = id(raw.lineId, "লাইন");
    const l = await bankLine(lineId);
    const changes = noteChanges(l, notesInput(raw));
    if (!notesNeedPrincipal(changes)) throw new FinanceError("এতে অনুমতি লাগে না — সরাসরি সংরক্ষণ করুন");
    const fields = Object.keys(changes) as Array<keyof typeof NOTE_FIELD_BN>;
    return {
      // Only what changes: "" clears a field.
      payload: { lineId, ...Object.fromEntries(fields.map((f) => [f, changes[f]!.to ?? ""])) },
      targetId: lineId,
      summary: `ব্যাংক লাইনের তথ্য বদল · ${dayText(l.txnDate)}`,
      amount: l.credit > 0 ? l.credit : l.debit,
      details: [...bankLineLines(l), ...fields.map((f) => change(NOTE_FIELD_BN[f], changes[f]!.from, changes[f]!.to))],
    };
  },
  async state(p) {
    return notesState(await bankLine(p.lineId), p);
  },
  async applied(_req, p, resume) {
    return resume && Object.keys(noteChanges(await bankLine(p.lineId), p)).length === 0 ? p.lineId : null;
  },
  async apply(p, req, actor) {
    await setLineNotes(p.lineId, notesInput(p), actor, req.snapshot);
    return p.lineId;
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
  ONLINE_SETTLE: onlineSettle,
  ONLINE_MONTH_SETTLE: onlineMonthSettle,
  BANK_LINE_IGNORE: bankLineIgnore,
  BANK_MATCH_CHANGE: bankMatchChange,
  BUDGET_CHANGE: budgetChange,
  FEE_SUPPORT_CHANGE: feeSupportChange,
  FEE_PLAN_CHANGE: feePlanChange,
  FEES_NOT_STARTED_CHANGE: feesNotStartedChange,
  BANK_STATEMENT_IMPORT: bankStatementImport,
  BANK_LINE_NOTES: bankLineNotes,
};
