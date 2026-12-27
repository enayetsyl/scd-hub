/**
 * FinanceChangeRequestService (owner 27 Dec 2026) — ask / withdraw / approve / refuse a change of money
 * data. Approval runs the ordinary service (see changeHandlers). Only a PRINCIPAL decides.
 */
import { Types } from "mongoose";
import { FinanceChangeRequest, type IFinanceChangeRequest, type FinanceChangeTarget } from "../models/FinanceChangeRequest";
import { FeeProvider } from "../models/FeeProvider";
import { FinancePosting } from "../models/FinancePosting";
import { QardIouEntry } from "../models/QardIouEntry";
import { FinanceParty } from "../models/FinanceParty";
import { User } from "../../foundation/models/User";
import { Student } from "../../foundation/models/Student";
import { personName } from "../../../lib/personName";
import { queryPage, type Page, type PageArgs } from "../../../lib/paging";
import { writeAudit } from "../../platform/services/AuditService";
import { emitFinanceChangeRequested, emitFinanceChangeDecided } from "../../notifications/services/emitters";
import { FinanceError, type FinanceActor } from "./FinanceLedgerService";
import { CHANGE_HANDLERS } from "./changeHandlers";
import { LOCK_STALE_MS } from "./EximusImportService";
import { assertPrincipal, STALE_REQUEST } from "./undoGuard";

const REASON_MAX = 500;
/** How long a running approval keeps others out; an approval cut off by a restart can be resumed after it. */
/** How long a running approval keeps others out; one cut off by a restart can be resumed after it.
 *  An import waits until just past the Eximus batch lock, so that it can take the lock over. */
const leaseMs = (kind: FinanceChangeTarget) => (kind === "EXIMUS_IMPORT" ? LOCK_STALE_MS + 60 * 1000 : 5 * 60 * 1000);
const STILL_APPLYING = "অনুমতির কাজটি এখনো শেষ হয়নি — কয়েক মিনিট পরে আবার চেষ্টা করুন";

/** Approved, not recorded as made yet. */
export function isUnfinished(req: IFinanceChangeRequest): boolean {
  return req.status === "APPROVED" && !req.resultId;
}

/** Unfinished and still held by the approval that started it. */
export function isStillApplying(req: IFinanceChangeRequest): boolean {
  return isUnfinished(req) && !!req.applyingAt && req.applyingAt.getTime() >= Date.now() - leaseMs(req.targetKind);
}
const ALREADY_OPEN = "এটির একটি অনুরোধ আগেই প্রধান শিক্ষকের অপেক্ষায় আছে";
const ALREADY_DECIDED = "এই অনুরোধের সিদ্ধান্ত আগেই হয়ে গেছে";
export { STALE_REQUEST };
const OWN_REQUEST = "নিজের অনুরোধের সিদ্ধান্ত নিজে দেওয়া যায় না";

async function audit(
  eventKind: "FINANCE_CHANGE_REQUESTED" | "FINANCE_CHANGE_APPROVED" | "FINANCE_CHANGE_REFUSED" | "FINANCE_CHANGE_WITHDRAWN",
  req: IFinanceChangeRequest,
  actor: FinanceActor,
  extra: Record<string, unknown> = {},
): Promise<void> {
  await writeAudit({
    eventKind,
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: req._id,
    targetKind: "FinanceChangeRequest",
    meta: { targetKind: req.targetKind, targetId: req.targetId, ...extra },
  });
}

const notifyDecided = (req: IFinanceChangeRequest, outcome: "APPROVED" | "REFUSED" | "STALE") =>
  emitFinanceChangeDecided({
    requestId: String(req._id),
    requesterId: String(req.requestedByUserId),
    kind: req.targetKind,
    amount: req.amount ?? null,
    outcome,
  });

/** Ask the Principal for a change. Nothing is touched until the answer. */
export async function requestChange(
  input: { targetKind: FinanceChangeTarget; payload: Record<string, unknown>; reason: string },
  actor: FinanceActor,
): Promise<IFinanceChangeRequest> {
  if (actor.role === "PRINCIPAL") throw new FinanceError("প্রধান শিক্ষক অনুরোধ ছাড়াই সরাসরি করতে পারেন");
  const reason = (input.reason ?? "").trim();
  if (!reason) throw new FinanceError("কেন বদলাতে চান তা লিখুন");
  if (reason.length > REASON_MAX) throw new FinanceError("কারণটি আরও ছোট করে লিখুন");
  const handler = CHANGE_HANDLERS[input.targetKind];
  const asked = await handler.prepare(input.payload);
  const open = { targetKind: input.targetKind, targetId: asked.targetId, status: "PENDING" as const };
  if (await FinanceChangeRequest.exists(open)) throw new FinanceError(ALREADY_OPEN);
  const payload = JSON.stringify(asked.payload);
  const snapshot = await handler.state(JSON.parse(payload));

  let req: IFinanceChangeRequest;
  try {
    req = await FinanceChangeRequest.create({
      ...open,
      payload,
      snapshot,
      summary: asked.summary,
      amount: asked.amount,
      details: asked.details ?? [],
      reason,
      requestedByUserId: actor.userId,
    });
  } catch (err) {
    // Two sends raced past the check above: the partial unique index lets one in.
    if ((err as { code?: number }).code === 11000) throw new FinanceError(ALREADY_OPEN);
    throw err;
  }
  await audit("FINANCE_CHANGE_REQUESTED", req, actor, { reason, amount: asked.amount });

  const principals = await User.find({ role: "PRINCIPAL", active: true }).select("_id").lean();
  await emitFinanceChangeRequested({
    requestId: String(req._id),
    recipientIds: principals.map((u) => String(u._id)),
    kind: req.targetKind,
    amount: asked.amount,
  });
  return req;
}

/** Ask to undo a saved posting or Qard/IOU entry. */
export function requestUndo(
  input: { targetKind: "POSTING" | "QARD"; targetId: string; reason: string },
  actor: FinanceActor,
): Promise<IFinanceChangeRequest> {
  return requestChange({ targetKind: input.targetKind, payload: { targetId: input.targetId }, reason: input.reason }, actor);
}

async function loadRequest(id: string): Promise<IFinanceChangeRequest> {
  if (!id || !Types.ObjectId.isValid(id)) throw new FinanceError("অনুরোধ বৈধ নয়");
  const req = await FinanceChangeRequest.findById(id);
  if (!req) throw new FinanceError("অনুরোধ পাওয়া যায়নি");
  return req;
}

/** Move an open request to its end state; only one caller can. */
async function claim(id: string, set: Record<string, unknown>): Promise<IFinanceChangeRequest> {
  const claimed = await FinanceChangeRequest.findOneAndUpdate(
    { _id: id, status: "PENDING" },
    { $set: { decidedAt: new Date(), ...set } },
    { new: true },
  );
  if (!claimed) throw new FinanceError(ALREADY_DECIDED);
  return claimed;
}

export async function withdrawUndoRequest(id: string, actor: FinanceActor): Promise<IFinanceChangeRequest> {
  const req = await loadRequest(id);
  if (req.status !== "PENDING") throw new FinanceError(ALREADY_DECIDED);
  if (String(req.requestedByUserId) !== actor.userId) throw new FinanceError("শুধু যিনি অনুরোধ করেছেন তিনিই তুলে নিতে পারেন");
  const done = await claim(id, { status: "WITHDRAWN", decidedByUserId: actor.userId });
  await audit("FINANCE_CHANGE_WITHDRAWN", done, actor);
  return done;
}

export async function refuseUndoRequest(id: string, note: string | null, actor: FinanceActor): Promise<IFinanceChangeRequest> {
  assertPrincipal(actor);
  const req = await loadRequest(id);
  if (req.status !== "PENDING") throw new FinanceError(ALREADY_DECIDED);
  if (String(req.requestedByUserId) === actor.userId) throw new FinanceError(OWN_REQUEST);
  const decisionNote = note?.trim().slice(0, REASON_MAX) || null;
  const done = await claim(id, { status: "REFUSED", decidedByUserId: actor.userId, decisionNote });
  await audit("FINANCE_CHANGE_REFUSED", done, actor, { note: decisionNote });
  await notifyDecided(done, "REFUSED");
  return done;
}

/** Approved, but the change was not recorded as made: the Principal's approve finishes it. */
const UNFINISHED = { status: "APPROVED", resultId: null } as const;

/** Record what was changed; the one caller who records it audits and notifies. */
async function finishApproval(req: IFinanceChangeRequest, resultId: string, actor: FinanceActor): Promise<IFinanceChangeRequest> {
  const done = await FinanceChangeRequest.findOneAndUpdate(
    { _id: req._id, ...UNFINISHED },
    { $set: { resultId, applyingAt: null } },
    { new: true },
  );
  if (!done) return (await FinanceChangeRequest.findById(req._id))!;
  await audit("FINANCE_CHANGE_APPROVED", done, actor, {
    note: done.decisionNote ?? null,
    resultId,
    ...(done.acceptedWarnings?.length ? { acceptedWarnings: done.acceptedWarnings } : {}),
  });
  await notifyDecided(done, "APPROVED");
  return done;
}

/** Nothing was changed: the request waits again, unless a newer one is already waiting for the target. */
async function reopen(req: IFinanceChangeRequest, actor: FinanceActor): Promise<void> {
  const mine = { _id: req._id, ...UNFINISHED };
  try {
    await FinanceChangeRequest.updateOne(mine, {
      $set: { status: "PENDING", decidedByUserId: null, decidedAt: null, decisionNote: null, applyingAt: null },
    });
  } catch (err) {
    if ((err as { code?: number }).code !== 11000) throw err;
    await FinanceChangeRequest.updateOne(mine, { $set: { status: "REFUSED", decisionNote: ALREADY_OPEN, applyingAt: null } });
    await audit("FINANCE_CHANGE_REFUSED", req, actor, { note: ALREADY_OPEN });
  }
}

/** The target moved since it was asked for: close the request, never apply. */
async function closeStale(req: IFinanceChangeRequest, actor: FinanceActor): Promise<void> {
  const res = await FinanceChangeRequest.updateOne(
    { _id: req._id, ...UNFINISHED },
    { $set: { status: "REFUSED", decisionNote: STALE_REQUEST, applyingAt: null } },
  );
  if (res.modifiedCount === 0) return;
  await audit("FINANCE_CHANGE_REFUSED", req, actor, { note: STALE_REQUEST, stale: true });
  await notifyDecided(req, "STALE");
}

/** The kind's own check before an approval is taken; returns the warnings the approver accepted. */
async function confirmWarnings(
  req: IFinanceChangeRequest,
  resume: boolean,
  actor: FinanceActor,
  shown: string[] | null,
): Promise<string[] | void> {
  const handler = CHANGE_HANDLERS[req.targetKind];
  if (!handler.confirm) return;
  const payload = JSON.parse(req.payload);
  // A resumed approval skips the check only once something was written: that much was already accepted.
  if (resume && ((await handler.applied(req, payload, true)) || (await handler.partlyApplied?.(payload, req)))) return;
  try {
    return await handler.confirm(payload, req, shown);
  } catch (err) {
    // Nothing is written: the request waits again, to be approved (or refused) knowingly.
    if (resume) await reopen(req, actor);
    throw err;
  }
}

/**
 * Approve: claim the request, check the target is as it was, then make the change. An approval left
 * unfinished can be approved again; a change already made is recorded, not made twice.
 */
export async function approveUndoRequest(
  id: string,
  note: string | null,
  actor: FinanceActor,
  /** The warning keys the approver's card showed, where the kind has warnings. */
  shownWarnings: string[] | null = null,
): Promise<IFinanceChangeRequest> {
  assertPrincipal(actor);
  const { targetKind } = await loadRequest(id);
  const run = () => approveNow(id, note, actor, shownWarnings);
  const { exclusive } = CHANGE_HANDLERS[targetKind];
  return exclusive ? exclusive(run) : run();
}

async function approveNow(id: string, note: string | null, actor: FinanceActor, shownWarnings: string[] | null): Promise<IFinanceChangeRequest> {
  const req = await loadRequest(id);
  if (isStillApplying(req)) throw new FinanceError(STILL_APPLYING);
  const resume = isUnfinished(req);
  if (req.status !== "PENDING" && !resume) throw new FinanceError(ALREADY_DECIDED);
  if (String(req.requestedByUserId) === actor.userId) throw new FinanceError(OWN_REQUEST);
  const decisionNote = note?.trim().slice(0, REASON_MAX) || null;
  const accepted = await confirmWarnings(req, resume, actor, shownWarnings);
  const claimed = await FinanceChangeRequest.findOneAndUpdate(
    { _id: req._id, ...(resume ? { ...UNFINISHED, applyingAt: req.applyingAt ?? null } : { status: "PENDING" }) },
    {
      $set: {
        status: "APPROVED",
        decidedByUserId: actor.userId,
        decidedAt: new Date(),
        applyingAt: new Date(),
        ...(decisionNote ? { decisionNote } : {}),
        ...(accepted ? { acceptedWarnings: accepted } : {}),
      },
    },
    { new: true },
  );
  if (!claimed) throw new FinanceError(ALREADY_DECIDED);

  const handler = CHANGE_HANDLERS[claimed.targetKind];
  const payload = JSON.parse(claimed.payload);
  let resultId: string | null = null;
  let stale = false;
  try {
    resultId = await handler.applied(claimed, payload, resume);
    if (!resultId) {
      // Only a half-written apply may skip the full comparison (its own rows changed the counts).
      const half = resume && !!(await handler.partlyApplied?.(payload, claimed));
      const unchanged =
        half && handler.unchangedForResume
          ? await handler.unchangedForResume(payload, claimed.snapshot)
          : (await handler.state(payload)) === claimed.snapshot;
      stale = !unchanged;
      if (!stale) resultId = await handler.apply(payload, claimed, actor);
    }
  } catch (err) {
    // The service's conditional write lost a race: nothing was written by this approval.
    if ((err as Error).message === STALE_REQUEST) {
      await closeStale(claimed, actor);
      throw err;
    }
    // A failure after all or part of the change was made leaves the request unfinished, to be approved again.
    if ((await handler.applied(claimed, payload, true)) || (await handler.partlyApplied?.(payload, claimed))) {
      await FinanceChangeRequest.updateOne({ _id: claimed._id, ...UNFINISHED }, { $set: { applyingAt: null } });
    } else {
      await reopen(claimed, actor);
    }
    throw err;
  }
  if (stale || !resultId) {
    await closeStale(claimed, actor);
    throw new FinanceError(STALE_REQUEST);
  }
  return finishApproval(claimed, resultId, actor);
}

export interface FinanceChangeRequestRow {
  request: IFinanceChangeRequest;
  requestedByName: string | null;
  enteredByName: string | null;
  date: string | null;
  amount: number | null;
  /** POSTING: kind; QARD: direction. */
  rowKind: string | null;
  mode: string | null;
  toLedger: string | null;
  head: string | null;
  /** Student or party. */
  personName: string | null;
  note: string | null;
  /** Already undone (the request can then only be closed). */
  reversed: boolean;
  /** A fee receipt: who paid, the fund's name, and its lines. */
  payer: string | null;
  providerName: string | null;
  feeLines: { head: string; amount: number; setAmount: number | null }[];
}

/** The open requests (and unfinished approvals), newest first, paged (D-#761) — the Principal's list. */
export async function openUndoRequestsPage(args: PageArgs, actor: FinanceActor): Promise<Page<FinanceChangeRequestRow>> {
  assertPrincipal(actor);
  return queryPage<IFinanceChangeRequest, FinanceChangeRequestRow>(
    FinanceChangeRequest,
    { $or: [{ status: "PENDING" }, UNFINISHED] },
    { createdAt: -1, _id: -1 },
    args,
    decorate,
  );
}

/** One's own requests, every state, newest first, paged. */
export async function myChangeRequestsPage(args: PageArgs, actor: FinanceActor): Promise<Page<FinanceChangeRequestRow>> {
  return queryPage<IFinanceChangeRequest, FinanceChangeRequestRow>(
    FinanceChangeRequest,
    { requestedByUserId: new Types.ObjectId(actor.userId) },
    { createdAt: -1, _id: -1 },
    args,
    decorate,
  );
}

async function decorate(rows: IFinanceChangeRequest[]): Promise<FinanceChangeRequestRow[]> {
  const idsOf = (kind: FinanceChangeTarget) => rows.filter((r) => r.targetKind === kind).map((r) => r.targetId);
  const [postings, entries, postingReversals, entryReversals] = await Promise.all([
    FinancePosting.find({ _id: { $in: idsOf("POSTING") } }).lean(),
    QardIouEntry.find({ _id: { $in: idsOf("QARD") } }).lean(),
    FinancePosting.find({ reversesPostingId: { $in: idsOf("POSTING") } }).select("reversesPostingId").lean(),
    QardIouEntry.find({ reversesEntryId: { $in: idsOf("QARD") } }).select("reversesEntryId").lean(),
  ]);
  const [users, students, parties, providers] = await Promise.all([
    User.find({ _id: { $in: [...rows.map((r) => r.requestedByUserId), ...postings.map((p) => p.enteredByUserId), ...entries.map((e) => e.enteredByUserId)] } })
      .select("name")
      .lean(),
    Student.find({ _id: { $in: postings.map((p) => p.studentId).filter(Boolean) } }).select("schoolId name nameBn").lean(),
    FinanceParty.find({ _id: { $in: entries.map((e) => e.partyId) } }).select("name nameBn").lean(),
    FeeProvider.find({ _id: { $in: postings.map((p) => p.providerId).filter(Boolean) } }).select("name nameBn").lean(),
  ]);
  const providerOf = new Map(providers.map((x) => [String(x._id), x.nameBn || x.name]));
  const postingOf = new Map(postings.map((p) => [String(p._id), p]));
  const entryOf = new Map(entries.map((e) => [String(e._id), e]));
  const userOf = new Map(users.map((u) => [String(u._id), u.name]));
  const studentOf = new Map(students.map((s) => [String(s._id), s]));
  const partyOf = new Map(parties.map((x) => [String(x._id), x.nameBn || x.name]));
  const reversed = new Set([
    ...postingReversals.map((r) => String(r.reversesPostingId)),
    ...entryReversals.map((r) => String(r.reversesEntryId)),
  ]);
  return rows.map((request) => {
    const id = request.targetId;
    const p = request.targetKind === "POSTING" ? postingOf.get(id) : undefined;
    const e = request.targetKind === "QARD" ? entryOf.get(id) : undefined;
    const row = p ?? e;
    const s = p?.studentId ? studentOf.get(String(p.studentId)) : undefined;
    return {
      request,
      requestedByName: userOf.get(String(request.requestedByUserId)) ?? null,
      enteredByName: row ? userOf.get(String(row.enteredByUserId)) ?? null : null,
      date: row ? row.date.toISOString() : null,
      amount: row?.amount ?? request.amount ?? null,
      rowKind: p?.kind ?? e?.direction ?? null,
      mode: row?.mode ?? null,
      toLedger: p?.toLedger ?? null,
      head: p?.incomeHead ?? p?.expenseHead ?? e?.type ?? null,
      personName: s ? [personName(s), s.schoolId].join(" · ") : e ? partyOf.get(String(e.partyId)) ?? null : p?.source?.student?.name ?? null,
      note: row?.note ?? null,
      reversed: reversed.has(id),
      payer: p?.payer ?? null,
      providerName: p?.providerId ? providerOf.get(String(p.providerId)) ?? null : null,
      feeLines: (p?.feeLines ?? []).map((l) => ({ head: l.head, amount: l.amount, setAmount: l.setAmount ?? null })),
    };
  });
}
