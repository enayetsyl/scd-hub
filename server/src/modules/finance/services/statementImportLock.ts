/** ONE lock for every statement import, approved or direct by the Principal. */
import { Types } from "mongoose";
import { StatementImportLock } from "../models/StatementImportLock";
import { FinanceError } from "./FinanceLedgerService";

const KEY = "statement-import";
/** A crashed holder blocks others no longer than this; a live one keeps renewing it. */
const EXPIRY_MS = 60_000;
const WAIT_MS = 20_000;
const RETRY_MS = 100;

async function acquire(owner: string): Promise<boolean> {
  try {
    await StatementImportLock.updateOne(
      { _id: KEY, expiresAt: { $lt: new Date() } },
      { $set: { owner, expiresAt: new Date(Date.now() + EXPIRY_MS) } },
      { upsert: true },
    );
    return true;
  } catch (err) {
    // Held and not expired: the upsert meets the existing row.
    if ((err as { code?: number }).code === 11000) return false;
    throw err;
  }
}

export async function withStatementImportLock<T>(run: () => Promise<T>): Promise<T> {
  const owner = new Types.ObjectId().toHexString();
  const giveUp = Date.now() + WAIT_MS;
  while (!(await acquire(owner))) {
    if (Date.now() > giveUp) throw new FinanceError("আরেকটি স্টেটমেন্ট আপলোড এখন চলছে — একটু পরে আবার চেষ্টা করুন");
    await new Promise((r) => setTimeout(r, RETRY_MS));
  }
  const renew = setInterval(() => {
    void StatementImportLock.updateOne({ _id: KEY, owner }, { $set: { expiresAt: new Date(Date.now() + EXPIRY_MS) } }).catch(() => undefined);
  }, EXPIRY_MS / 3);
  try {
    return await run();
  } finally {
    clearInterval(renew);
    await StatementImportLock.deleteOne({ _id: KEY, owner });
  }
}
