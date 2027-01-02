/** One hand-over between the office and a section's teacher. OUT office->teacher, BACK teacher->office. */
import { Schema, model, Types } from "mongoose";

export interface IDistributionHandover {
  _id: Types.ObjectId;
  planId: Types.ObjectId;
  sectionId: Types.ObjectId;
  kind: "OUT" | "BACK";
  status: "SENT" | "CONFIRMED" | "CANCELLED";
  lines: { itemKey: string; qty: number; confirmedQty?: number }[];
  sentById: Types.ObjectId;
  sentAt: Date;
  noteBn?: string;
  clientKey: string;
  confirmedById?: Types.ObjectId;
  confirmedAt?: Date;
  cancelledById?: Types.ObjectId;
  cancelledAt?: Date;
  cancelReasonBn?: string;
  createdAt: Date;
  updatedAt: Date;
}

const LineSchema = new Schema(
  {
    itemKey: { type: String, required: true },
    qty: { type: Number, required: true },
    confirmedQty: { type: Number },
  },
  { _id: false },
);

const DistributionHandoverSchema = new Schema<IDistributionHandover>(
  {
    planId: { type: Schema.Types.ObjectId, ref: "DistributionPlan", required: true },
    sectionId: { type: Schema.Types.ObjectId, ref: "Section", required: true },
    kind: { type: String, enum: ["OUT", "BACK"], required: true },
    status: { type: String, enum: ["SENT", "CONFIRMED", "CANCELLED"], default: "SENT" },
    lines: { type: [LineSchema], default: [] },
    sentById: { type: Schema.Types.ObjectId, ref: "User", required: true },
    sentAt: { type: Date, required: true },
    noteBn: { type: String },
    clientKey: { type: String, required: true },
    confirmedById: { type: Schema.Types.ObjectId, ref: "User" },
    confirmedAt: { type: Date },
    cancelledById: { type: Schema.Types.ObjectId, ref: "User" },
    cancelledAt: { type: Date },
    cancelReasonBn: { type: String },
  },
  { timestamps: true, minimize: false },
);
DistributionHandoverSchema.index({ planId: 1, sectionId: 1, sentAt: -1 });
DistributionHandoverSchema.index({ sentById: 1, clientKey: 1 }, { unique: true });

export const DistributionHandover = model<IDistributionHandover>("DistributionHandover", DistributionHandoverSchema);
