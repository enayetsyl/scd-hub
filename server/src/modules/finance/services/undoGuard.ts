/**
 * Who may really reverse saved money (owner 27 Dec 2026): the Principal's own login, nobody else — a
 * permission switch does not change it. Everybody else asks (FinanceChangeRequestService).
 */
import { FINANCE_NEEDS_APPROVAL_BN } from "@scd/shared";
import { FinanceError, type FinanceActor } from "./FinanceLedgerService";

export const PRINCIPAL_ONLY_UNDO = "শুধু প্রধান শিক্ষক এন্ট্রি বাতিল করতে পারেন — অ্যাপ আপডেট করে বাতিলের অনুরোধ পাঠান, অথবা প্রধান শিক্ষককে জানান";

/** The thing a request was about moved before it could be applied. */
export const STALE_REQUEST = "অনুরোধের পরে হিসাবটি বদলে গেছে, তাই অনুরোধটি বন্ধ করা হলো। দরকার হলে আবার অনুরোধ করুন।";

export function assertPrincipal(actor: FinanceActor, message: string = PRINCIPAL_ONLY_UNDO): void {
  if (actor.role !== "PRINCIPAL") throw new FinanceError(message);
}

/** A change of saved money data: the Principal does it, everybody else asks (FinanceChangeRequestService). */
export function assertPrincipalForChange(actor: FinanceActor): void {
  assertPrincipal(actor, FINANCE_NEEDS_APPROVAL_BN);
}

/** "This row is already reversed": a plain FinanceError to the person, marked so approval can tell it apart. */
export function alreadyReversedError(message: string): FinanceError {
  return Object.assign(new FinanceError(message), { alreadyReversed: true });
}

export function isAlreadyReversed(err: unknown): boolean {
  return err instanceof FinanceError && (err as { alreadyReversed?: boolean }).alreadyReversed === true;
}
