/**
 * Closes the open undo request of a row the Principal has just undone directly. Kept apart from
 * FinanceChangeRequestService so the two reversal services can call it without an import cycle.
 */
import { FinanceChangeRequest, type FinanceChangeTarget } from "../models/FinanceChangeRequest";
import { writeAudit } from "../../platform/services/AuditService";
import { emitFinanceChangeDecided } from "../../notifications/services/emitters";
import type { FinanceActor } from "./FinanceLedgerService";

/** Never throws: the reversal is already saved. */
export async function closeOpenUndoRequest(
  targetKind: FinanceChangeTarget,
  targetId: string,
  reversalId: string,
  actor: FinanceActor,
): Promise<void> {
  try {
    const req = await FinanceChangeRequest.findOneAndUpdate(
      { targetKind, targetId, status: "PENDING" },
      { $set: { status: "APPROVED", decidedByUserId: actor.userId, decidedAt: new Date(), resultId: reversalId } },
      { new: true },
    );
    if (!req) return;
    await writeAudit({
      eventKind: "FINANCE_CHANGE_APPROVED",
      actorId: actor.userId,
      actorRole: actor.role,
      targetId: req._id,
      targetKind: "FinanceChangeRequest",
      meta: { targetKind, targetId, reversalId, direct: true },
    });
    await emitFinanceChangeDecided({ requestId: String(req._id), requesterId: String(req.requestedByUserId), kind: req.targetKind, amount: req.amount ?? null, outcome: "APPROVED" });
  } catch (err) {
    console.error("[closeOpenUndoRequest] failed (the reversal stands):", err);
  }
}
