import { FinanceError } from "./services/FinanceLedgerService";

/**
 * The client key: the app makes one per filled form and sends it with the create. A send repeated
 * after a lost connection carries the same key and gets the row already saved. Older apps send none.
 */
export function cleanClientKey(key: string | null | undefined): string | null {
  const k = (key ?? "").trim();
  // "chg:" is the server's own; a client never sends it.
  if (k.startsWith("chg:")) throw new FinanceError("ফর্মের চিহ্নটি বৈধ নয় — ফর্মটি আবার খুলুন");
  return k && k.length <= 100 ? k : null;
}
