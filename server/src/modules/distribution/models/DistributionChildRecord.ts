/** Everything about one child in one document: exceptions, totals given and the entries (never changed). */
import { Schema, model, Types } from "mongoose";
import { ARABIC_BOOKS } from "../types";

export interface IDistributionEntry {
  _id: Types.ObjectId;
  itemKey: string;
  kind: "GIVE" | "FIX";
  /** A FIX may be negative, never 0. */
  qty: number;
  totalAfter: number;
  sectionId: Types.ObjectId;
  byUserId: Types.ObjectId;
  at: Date;
  clientKey: string;
  arabicBook?: string;
  reasonBn?: string;
  /** The price row in force at hand-over; absent = none linked. */
  priceRowId?: Types.ObjectId;
  /** null = the row had no price then. Never 0 for "unknown", never changed later. */
  price?: number | null;
}

export interface IDistributionChildRecord {
  _id: Types.ObjectId;
  planId: Types.ObjectId;
  studentId: Types.ObjectId;
  /** 0 = not for this child. */
  overrides: Record<string, number>;
  arabicBook?: (typeof ARABIC_BOOKS)[number];
  /** Always the sum of entries[].qty. */
  given: Record<string, number>;
  /** Only ever pushed, at most MAX_ENTRIES. */
  entries: IDistributionEntry[];
  fillRunId?: string;
  createdAt: Date;
  updatedAt: Date;
}

const EntrySchema = new Schema<IDistributionEntry>({
  itemKey: { type: String, required: true },
  kind: { type: String, enum: ["GIVE", "FIX"], required: true },
  qty: { type: Number, required: true },
  totalAfter: { type: Number, required: true },
  sectionId: { type: Schema.Types.ObjectId, ref: "Section", required: true },
  byUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  at: { type: Date, required: true },
  clientKey: { type: String, required: true },
  arabicBook: { type: String },
  reasonBn: { type: String },
  priceRowId: { type: Schema.Types.ObjectId, ref: "DistributionPrice" },
  price: { type: Number },
});

const DistributionChildRecordSchema = new Schema<IDistributionChildRecord>(
  {
    planId: { type: Schema.Types.ObjectId, ref: "DistributionPlan", required: true },
    studentId: { type: Schema.Types.ObjectId, ref: "Student", required: true },
    overrides: { type: Schema.Types.Mixed, default: () => ({}) },
    arabicBook: { type: String, enum: [...ARABIC_BOOKS] },
    given: { type: Schema.Types.Mixed, default: () => ({}) },
    entries: { type: [EntrySchema], default: [] },
    fillRunId: { type: String },
  },
  { timestamps: true, minimize: false },
);
DistributionChildRecordSchema.index({ planId: 1, studentId: 1 }, { unique: true });
DistributionChildRecordSchema.index({ planId: 1, "entries.sectionId": 1 });

export const DistributionChildRecord = model<IDistributionChildRecord>("DistributionChildRecord", DistributionChildRecordSchema);
