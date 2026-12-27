/**
 * StatementImportLock (owner 27 Dec 2026) — one row while a bank statement is being checked and written,
 * so two uploads cannot both pass a check made against the same saved lines. `_id` is the lock's name;
 * `expiresAt` frees a lock left behind by a crash.
 */
import { Schema, model } from "mongoose";

export interface IStatementImportLock {
  _id: string;
  owner: string;
  expiresAt: Date;
}

const StatementImportLockSchema = new Schema<IStatementImportLock>({
  _id: { type: String, required: true },
  owner: { type: String, required: true },
  expiresAt: { type: Date, required: true },
});

export const StatementImportLock = model<IStatementImportLock>("StatementImportLock", StatementImportLockSchema);
