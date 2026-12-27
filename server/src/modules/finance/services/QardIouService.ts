/**
 * QardIouService (FIN-3, prd-finance-fin3.md §3/§6, J-FIN3-1..J-FIN3-5, D-#232/#234) —
 * the Qard-e-Hasana / IOU register: a saved party master + append-only entries, with the
 * per-party outstanding + overdue derived (pure `qardIouMath`). One entry carries both the
 * cash and control effects (folded into `ledgerBalanceAsOf` — no FinancePosting twin).
 *
 * Staff salary advances are NOT recordable here — HR owns them (D-#188); this service has
 * no staff-advance path. Identity/operational plane; NO corpus path (ADR-005).
 */
import { Types } from "mongoose";
import {
  FINANCE_PARTY_KINDS,
  QARD_IOU_TYPES,
  QARD_IOU_DIRECTIONS,
  FINANCE_PAYMENT_MODES,
} from "@scd/shared";
import { FinanceParty, type IFinanceParty } from "../models/FinanceParty";
import { QardIouEntry, type IQardIouEntry } from "../models/QardIouEntry";
import { FinanceError, type FinanceActor } from "./FinanceLedgerService";
import { endOfDhakaDay } from "../../../lib/dhakaDay";
import { cleanClientKey } from "../clientKey";
import { alreadyReversedError, assertPrincipal, assertPrincipalForChange } from "./undoGuard";
import { closeOpenUndoRequest } from "./undoRequestClose";
import { openUndoRequestsFor } from "./undoRequestLookup";
import {
  partyOutstanding as partyOutstandingPure,
  overdueList as overdueListPure,
  type QardEntryLike,
  type OverdueRow,
} from "../qardIouMath";
import { writeAudit } from "../../platform/services/AuditService";
import { User } from "../../foundation/models/User";
import { queryPage, type Page, type PageArgs } from "../../../lib/paging";

const PARTY_KIND_SET = new Set<string>(FINANCE_PARTY_KINDS);
const TYPE_SET = new Set<string>(QARD_IOU_TYPES);
const DIRECTION_SET = new Set<string>(QARD_IOU_DIRECTIONS);
const MODE_SET = new Set<string>(FINANCE_PAYMENT_MODES);

// --- Party master -----------------------------------------------------------

export interface PartyInput {
  name: string;
  nameBn?: string | null;
  kind: string;
  contact?: string | null;
  note?: string | null;
  active?: boolean;
}

export async function setParty(input: PartyInput, actor: FinanceActor): Promise<IFinanceParty> {
  if (!input.name || !input.name.trim()) throw new FinanceError("পক্ষের নাম প্রয়োজন");
  if (!PARTY_KIND_SET.has(input.kind)) throw new FinanceError(`অজানা পক্ষের ধরন: ${input.kind}`);
  const row = await FinanceParty.create({
    name: input.name.trim(),
    nameBn: input.nameBn ?? null,
    kind: input.kind,
    contact: input.contact ?? null,
    note: input.note ?? null,
    active: input.active ?? true,
    enteredByUserId: actor.userId,
  });
  await writeAudit({
    eventKind: "FINANCE_PARTY_SET",
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: row._id,
    targetKind: "FinanceParty",
    meta: { name: row.name, kind: row.kind },
  });
  return row;
}

export async function listParties(): Promise<IFinanceParty[]> {
  return FinanceParty.find().sort({ name: 1 });
}

// --- Register entries (append-only) -----------------------------------------

export interface ScheduleInput {
  dueDate: Date;
  amount: number;
}
export interface RecordEntryInput {
  partyId: string;
  type: string;
  direction: string;
  amount: number;
  date: Date;
  mode: string;
  dueDate?: Date | null;
  schedule?: ScheduleInput[];
  note?: string | null;
  reversesEntryId?: string | null;
  clientKey?: string | null;
}

export function assertValidEntry(input: RecordEntryInput): void {
  if (!TYPE_SET.has(input.type)) throw new FinanceError(`অজানা টাইপ: ${input.type}`);
  if (!DIRECTION_SET.has(input.direction)) throw new FinanceError(`অজানা দিকনির্দেশ: ${input.direction}`);
  if (!MODE_SET.has(input.mode)) throw new FinanceError(`অজানা মোড: ${input.mode}`);
  if (!(input.date instanceof Date) || Number.isNaN(input.date.getTime())) throw new FinanceError("তারিখ বৈধ নয়");
  if (!Number.isFinite(input.amount) || input.amount === 0) throw new FinanceError("পরিমাণ অবশ্যই অশূন্য সংখ্যা");
  if (input.direction !== "ADJUSTMENT" && input.amount <= 0) {
    throw new FinanceError("প্রদান/ফেরতের পরিমাণ অবশ্যই ধনাত্মক");
  }
}

/**
 * Append a register movement (J-FIN3-1/2/4). disburse/repay require amount > 0; an
 * ADJUSTMENT amount is SIGNED non-zero (opening = +, write-off = −). Audited
 * QARD_IOU_ENTRY_RECORDED. A reversal sets `reversesEntryId` (never an edit/delete).
 */
export async function recordEntry(
  input: RecordEntryInput,
  actor: FinanceActor,
  /** Set by an approval: the person who asked is the one who entered it. */
  approved: { enteredByUserId?: string; changeRequestId?: Types.ObjectId } = {},
): Promise<IQardIouEntry> {
  // A reversal copies the original exactly; only `reverseEntry` may write one.
  if (input.reversesEntryId) throw new FinanceError("উল্টো এন্ট্রি হাতে লেখা যায় না — তালিকা থেকে ‘বাতিল করুন’ চাপুন");
  assertValidEntry(input);
  // A minus adjustment takes money off a balance: that is a change, not a new entry.
  if (input.direction === "ADJUSTMENT" && input.amount < 0) assertPrincipalForChange(actor);
  const enteredByUserId = approved.enteredByUserId ?? actor.userId;
  const clientKey = cleanClientKey(input.clientKey);
  const saved = () => (clientKey ? QardIouEntry.findOne({ enteredByUserId, clientKey }) : null);
  const earlier = await saved();
  if (earlier) return earlier;
  const party = await FinanceParty.findById(input.partyId).lean();
  if (!party) throw new FinanceError("পক্ষ পাওয়া যায়নি");

  let row: IQardIouEntry;
  try {
    row = await QardIouEntry.create({
      ...(clientKey ? { clientKey } : {}),
      ...(approved.changeRequestId ? { changeRequestId: approved.changeRequestId } : {}),
      partyId: input.partyId,
      type: input.type,
      direction: input.direction,
      amount: input.amount,
      date: input.date,
      mode: input.mode,
      dueDate: input.dueDate ?? null,
      schedule: input.schedule && input.schedule.length ? input.schedule : undefined,
      note: input.note ?? null,
      enteredByUserId,
    });
  } catch (err) {
    // Two sends of one form at once: the index lets one in; the other gets that row.
    const other = (err as { code?: number }).code === 11000 ? await saved() : null;
    if (other) return other;
    throw err;
  }
  await writeAudit({
    eventKind: "QARD_IOU_ENTRY_RECORDED",
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: row._id,
    targetKind: "QardIouEntry",
    meta: { partyId: input.partyId, type: input.type, direction: input.direction, amount: input.amount, date: input.date.toISOString() },
  });
  return row;
}

// --- Derived reads ----------------------------------------------------------

async function loadEntries(filter: Record<string, unknown> = {}): Promise<QardEntryLike[]> {
  const rows = await QardIouEntry.find(filter).lean<
    Array<{ _id: Types.ObjectId; type: string; direction: string; amount: number; date: Date; mode: string; partyId: Types.ObjectId; dueDate?: Date | null; reversesEntryId?: unknown }>
  >();
  return rows.map((r) => ({
    id: String(r._id),
    type: r.type,
    direction: r.direction,
    amount: r.amount,
    date: new Date(r.date),
    mode: r.mode,
    partyId: r.partyId.toString(),
    dueDate: r.dueDate ? new Date(r.dueDate) : null,
    reversesEntryId: r.reversesEntryId ?? null,
  }));
}

export interface PartyOutstanding {
  partyId: string;
  type: string;
  outstanding: number;
}

/** Per-party outstanding by type as of `asOf` (J-FIN3-1/2). */
export async function partyOutstanding(partyId: string, asOf: Date = endOfDhakaDay()): Promise<PartyOutstanding[]> {
  const entries = await loadEntries({ partyId: new Types.ObjectId(partyId) });
  return QARD_IOU_TYPES.map((type) => ({
    partyId,
    type,
    outstanding: partyOutstandingPure(entries, partyId, asOf, type),
  })).filter((r) => r.outstanding !== 0);
}

/** Parties past-due unpaid as of `asOf`, ranked by lateness (J-FIN3-3). */
export async function overdueList(asOf: Date = endOfDhakaDay()): Promise<OverdueRow[]> {
  const entries = await loadEntries();
  return overdueListPure(entries, asOf);
}

/** A party's register log, newest first (J-FIN3-4 audit trail). */
export async function partyEntries(partyId: string): Promise<IQardIouEntry[]> {
  return QardIouEntry.find({ partyId }).sort({ date: -1, createdAt: -1 });
}

// --- Undo and one day's entries ----------------------------------------------

/**
 * Reverse an entry: append a copy on the SAME date that negates it (`reversesEntryId`). The
 * original stays. Refused for a reversal and for an entry already reversed; the unique index
 * `reverses_entry_once` holds the latter when two calls race. PRINCIPAL only (owner 27 Dec 2026).
 */
export async function reverseEntry(entryId: string, actor: FinanceActor): Promise<IQardIouEntry> {
  assertPrincipal(actor);
  if (!entryId || !Types.ObjectId.isValid(entryId)) throw new FinanceError("এন্ট্রি বৈধ নয়");
  const original = await QardIouEntry.findById(entryId);
  if (!original) throw new FinanceError("এন্ট্রি পাওয়া যায়নি");
  if (original.reversesEntryId != null) throw new FinanceError("একটি উল্টো এন্ট্রি আবার বাতিল করা যায় না");
  const done = "এই এন্ট্রি ইতিমধ্যে বাতিল করা হয়েছে";
  if (await QardIouEntry.findOne({ reversesEntryId: original._id }).lean()) throw alreadyReversedError(done);
  let row: IQardIouEntry;
  try {
    row = await QardIouEntry.create({
      partyId: original.partyId,
      type: original.type,
      direction: original.direction,
      amount: original.amount,
      date: original.date,
      mode: original.mode,
      note: `Reversal of ${original._id.toString()}`,
      // Imported: keep where it came from, NOT the line key (that stays with the original).
      source: original.source && original.source.system !== "APP"
        ? { system: original.source.system, ledger: original.source.ledger ?? null, branch: original.source.branch ?? null, batchId: original.source.batchId ?? null }
        : undefined,
      reversesEntryId: original._id,
      enteredByUserId: actor.userId,
    });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw alreadyReversedError(done);
    throw err;
  }
  // An undone entry gives its form key back, so sending the same form again saves a new entry.
  await QardIouEntry.updateOne({ _id: original._id }, { $unset: { clientKey: 1 } });
  await writeAudit({
    eventKind: "QARD_IOU_ENTRY_RECORDED",
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: row._id,
    targetKind: "QardIouEntry",
    meta: { reversesEntryId: original._id.toString(), partyId: String(original.partyId), type: row.type, direction: row.direction, amount: row.amount },
  });
  await closeOpenUndoRequest("QARD", entryId, String(row._id), actor);
  return row;
}

export interface DayQardRow {
  entry: IQardIouEntry;
  partyName: string | null;
  enteredByName: string | null;
  reversed: boolean;
  imported: boolean;
  /** An undo request waiting for the Principal, and whether the viewer sent it. */
  undoRequestId: string | null;
  undoRequestMine: boolean;
}

/** One day's register entries, newest first, paged (D-#761). */
export async function dayEntriesPage(dateKey: string, args: PageArgs, viewerId?: string): Promise<Page<DayQardRow>> {
  const from = new Date(`${dateKey}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || Number.isNaN(from.getTime())) throw new FinanceError(`তারিখ বৈধ নয়: ${dateKey}`);
  return queryPage<IQardIouEntry, DayQardRow>(
    QardIouEntry,
    { date: { $gte: from, $lte: new Date(`${dateKey}T23:59:59.999Z`) } },
    { createdAt: -1, _id: -1 },
    args,
    async (rows) => {
      const [reversals, parties, users, open] = await Promise.all([
        QardIouEntry.find({ reversesEntryId: { $in: rows.map((r) => r._id) } }).select("reversesEntryId").lean(),
        FinanceParty.find({ _id: { $in: rows.map((r) => r.partyId) } }).select("name nameBn").lean(),
        User.find({ _id: { $in: rows.map((r) => r.enteredByUserId) } }).select("name").lean(),
        openUndoRequestsFor("QARD", rows.map((r) => r._id)),
      ]);
      const reversed = new Set(reversals.map((r) => String(r.reversesEntryId)));
      const partyOf = new Map(parties.map((x) => [String(x._id), x.nameBn || x.name]));
      const userOf = new Map(users.map((x) => [String(x._id), x.name]));
      return rows.map((entry) => ({
        entry,
        partyName: partyOf.get(String(entry.partyId)) ?? null,
        enteredByName: userOf.get(String(entry.enteredByUserId)) ?? null,
        reversed: reversed.has(String(entry._id)),
        imported: !!entry.source && entry.source.system !== "APP",
        undoRequestId: open.get(String(entry._id))?.id ?? null,
        undoRequestMine: !!viewerId && open.get(String(entry._id))?.requestedBy === viewerId,
      }));
    },
  );
}
