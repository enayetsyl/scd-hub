/**
 * SalaryRunLock (finance S5 fix round, D-#1726) — a short-lived per-run lock so two "Post salary
 * from run" calls cannot both read the same remainder and double-post. One row per payroll run
 * (unique `payrollRunId`); inserted before the remainder is computed, deleted in `finally`, and a
 * ~60 s TTL clears one left behind by a crash.
 */
import { Schema, model, Document, Types } from "mongoose";

export interface ISalaryRunLock extends Document {
  payrollRunId: Types.ObjectId;
  createdAt: Date;
}

const SalaryRunLockSchema = new Schema<ISalaryRunLock>({
  payrollRunId: { type: Schema.Types.ObjectId, required: true, unique: true },
  createdAt: { type: Date, required: true, default: () => new Date(), expires: 60 },
});

export const SalaryRunLock = model<ISalaryRunLock>("SalaryRunLock", SalaryRunLockSchema);
