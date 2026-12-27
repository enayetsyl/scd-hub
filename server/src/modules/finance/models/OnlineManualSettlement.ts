/**
 * OnlineManualSettlement — an online receipt the accountant marked "reached the bank" BY HAND
 * (finance adoption S3, SETTLED_MANUAL): no statement line to point at (money seen on another
 * statement, paid in cash at the bank, …) — the note says why. One per receipt (unique).
 * Postings stay append-only (D-#224): the settlement state lives here / on the bank line, never on the posting.
 * Identity/operational plane; no corpus path (ADR-005).
 */
import { Schema, model, Document, Types } from "mongoose";

export interface IOnlineManualSettlement extends Document {
  _id: Types.ObjectId;
  postingId: Types.ObjectId;
  note: string;
  settledAt: Date;
  settledByUserId: Types.ObjectId;
  /** Set when the row came from "settle a month by hand": all rows of one such action share it (so it can be undone as a whole). */
  batchId?: Types.ObjectId | null;
  /** YYYY-MM of the month that was settled (month-settle rows only), so the batch list can filter before it limits. */
  month?: string | null;
  /** The approved change request that wrote a single hand settle. */
  changeRequestId?: Types.ObjectId;
}

const OnlineManualSettlementSchema = new Schema<IOnlineManualSettlement>(
  {
    postingId: { type: Schema.Types.ObjectId, ref: "FinancePosting", required: true, unique: true },
    note: { type: String, required: true, trim: true },
    settledAt: { type: Date, required: true },
    settledByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    batchId: { type: Schema.Types.ObjectId, default: null, index: true },
    month: { type: String, default: null },
    changeRequestId: { type: Schema.Types.ObjectId },
  },
  { timestamps: true },
);

export const OnlineManualSettlement = model<IOnlineManualSettlement>("OnlineManualSettlement", OnlineManualSettlementSchema);
