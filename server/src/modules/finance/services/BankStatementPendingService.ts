/**
 * What the bank statement screen and the approval card read about requests that still wait
 * (owner 27 Dec 2026). Read only; the requests themselves live in FinanceChangeRequestService.
 */
import { isValidObjectId } from "mongoose";
import { FinanceChangeRequest, type IFinanceChangeRequest } from "../models/FinanceChangeRequest";
import { User } from "../../foundation/models/User";
import { queryPage, type Page, type PageArgs } from "../../../lib/paging";
import { FinanceError, type FinanceActor } from "./FinanceLedgerService";
import { reviewStatement, warningKey, REVIEW_PAGE_SIZE, type StatementWarning } from "./BankStatementService";
import { storedStatement } from "./changeHandlers";
import { assertPrincipal } from "./undoGuard";

export interface PendingBankChange {
  requestId: string;
  targetId: string;
  filename: string | null;
  requestedByName: string | null;
  createdAt: string;
}

/** Still waiting, or allowed and not finished. */
const OPEN = { $or: [{ status: "PENDING" }, { status: "APPROVED", resultId: null }] };

async function decorate(rows: IFinanceChangeRequest[]): Promise<PendingBankChange[]> {
  const users = await User.find({ _id: { $in: rows.map((r) => r.requestedByUserId) } }).select("name").lean();
  const nameOf = new Map(users.map((u) => [String(u._id), u.name]));
  return rows.map((r) => ({
    requestId: String(r._id),
    targetId: r.targetId,
    filename: r.targetKind === "BANK_STATEMENT_IMPORT" ? ((JSON.parse(r.payload) as { filename?: string }).filename ?? null) : null,
    requestedByName: nameOf.get(String(r.requestedByUserId)) ?? null,
    createdAt: r.createdAt.toISOString(),
  }));
}

export function pendingStatementUploadsPage(args: PageArgs): Promise<Page<PendingBankChange>> {
  return queryPage<IFinanceChangeRequest, PendingBankChange>(
    FinanceChangeRequest,
    { targetKind: "BANK_STATEMENT_IMPORT", ...OPEN },
    { createdAt: -1, _id: -1 },
    args,
    decorate,
  );
}

/** At most one open request per line (index), so this is bounded by the ids asked for. */
export async function pendingLineNotes(lineIds: string[]): Promise<PendingBankChange[]> {
  const ids = lineIds.filter((x) => isValidObjectId(x)).slice(0, 200);
  return decorate(await FinanceChangeRequest.find({ targetKind: "BANK_LINE_NOTES", targetId: { $in: ids }, status: "PENDING" }).limit(ids.length || 1));
}

export interface StatementRequestLines {
  total: number;
  page: number;
  pageSize: number;
  rows: Awaited<ReturnType<typeof reviewStatement>>["lines"];
  /** As they stand now, not as they were when the request was sent. */
  warnings: Array<StatementWarning & { key: string }>;
}

/** The stored file's lines, new ones first, one page; with the warnings as they stand now. */
export async function statementRequestLines(requestId: string, args: PageArgs, actor: FinanceActor): Promise<StatementRequestLines> {
  assertPrincipal(actor);
  const req = requestId && isValidObjectId(requestId) ? await FinanceChangeRequest.findById(requestId) : null;
  if (!req || req.targetKind !== "BANK_STATEMENT_IMPORT") throw new FinanceError("অনুরোধ পাওয়া যায়নি");
  const { sha256 } = JSON.parse(req.payload) as { sha256: string };
  const review = await reviewStatement(await storedStatement(sha256));
  const page = Math.max(1, Math.floor(args.page ?? 1));
  const pageSize = Math.min(REVIEW_PAGE_SIZE, Math.max(1, Math.floor(args.pageSize ?? REVIEW_PAGE_SIZE)));
  const ordered = [...review.lines].sort((a, b) => Number(b.isNew) - Number(a.isNew));
  return {
    total: ordered.length,
    page,
    pageSize,
    rows: ordered.slice((page - 1) * pageSize, page * pageSize),
    warnings: review.warnings.map((w) => ({ ...w, key: warningKey(w) })),
  };
}
