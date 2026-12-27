import { FinanceChangeRequest, type FinanceChangeTarget } from "../models/FinanceChangeRequest";

/** The open request (if any) on each of these rows — for the day lists. */
export async function openUndoRequestsFor(
  targetKind: FinanceChangeTarget,
  targetIds: unknown[],
): Promise<Map<string, { id: string; requestedBy: string }>> {
  const open = await FinanceChangeRequest.find({ targetKind, targetId: { $in: targetIds }, status: "PENDING" })
    .select("targetId requestedByUserId")
    .lean();
  return new Map(open.map((r) => [String(r.targetId), { id: String(r._id), requestedBy: String(r.requestedByUserId) }]));
}
