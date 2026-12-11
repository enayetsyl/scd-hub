/**
 * OnlineSettleRun — the last run of the online-receipt ↔ bank-credit matcher (finance adoption S3).
 * One row (key "last"): the lines the matcher refused to decide, with what was in reach, so the screen
 * does not run the full matcher on every load. Refreshed on a statement upload and on demand (the
 * "match now" button); the screen read drops lines that have been settled since.
 * Identity/operational plane; no corpus path (ADR-005).
 */
import { Schema, model, Document, Types } from "mongoose";

export interface IOnlineSettleRunLine {
  lineId: Types.ObjectId;
  bankDate: Date;
  credit: number;
  reason: string;
  candidateCount: number;
  candidateTotal: number;
}

export interface IOnlineSettleRun extends Document {
  key: string;
  ranAt: Date;
  trigger: "UPLOAD" | "ON_DEMAND" | "CHANGE";
  ambiguous: IOnlineSettleRunLine[];
}

const OnlineSettleRunSchema = new Schema<IOnlineSettleRun>(
  {
    key: { type: String, required: true, unique: true, default: "last" },
    ranAt: { type: Date, required: true },
    trigger: { type: String, enum: ["UPLOAD", "ON_DEMAND", "CHANGE"], required: true },
    ambiguous: {
      type: [
        new Schema(
          {
            lineId: { type: Schema.Types.ObjectId, ref: "BankStatementLine", required: true },
            bankDate: { type: Date, required: true },
            credit: { type: Number, required: true },
            reason: { type: String, required: true },
            candidateCount: { type: Number, default: 0 },
            candidateTotal: { type: Number, default: 0 },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
  },
  { timestamps: true },
);

export const OnlineSettleRun = model<IOnlineSettleRun>("OnlineSettleRun", OnlineSettleRunSchema);
