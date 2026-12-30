/**
 * FinanceMonthClose — marks a calendar month as "expense complete" for fee projection.
 * The Principal closes a month when all its expense postings are written; the projection
 * then uses actuals (not estimates) for that month's expense.
 * monthKey format: "YYYY-MM" (required, unique).
 */
import { Schema, model, Document, Types } from "mongoose";

export interface IFinanceMonthClose extends Document {
  _id: Types.ObjectId;
  monthKey: string;          // "YYYY-MM", required, unique
  completedByUserId: Types.ObjectId; // ref User, required
  completedAt: Date;         // required
  createdAt: Date;
  updatedAt: Date;
}

const FinanceMonthCloseSchema = new Schema<IFinanceMonthClose>(
  {
    monthKey: { type: String, required: true, unique: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    completedByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    completedAt: { type: Date, required: true },
  },
  { timestamps: true },
);

export const FinanceMonthClose = model<IFinanceMonthClose>("FinanceMonthClose", FinanceMonthCloseSchema);