/**
 * Past-dated entries (owner 27 Dec 2026): rows typed by hand whose entry date is earlier than the Dhaka
 * day they were typed in. Read only, for the Principal; these entries need no approval. Imported rows
 * (nobody typed them) and reversals (they copy the original's date) are left out.
 */
import { FinancePosting } from "../models/FinancePosting";
import { QardIouEntry } from "../models/QardIouEntry";
import { User } from "../../foundation/models/User";
import { normalizePage, type Page, type PageArgs } from "../../../lib/paging";
import { FinanceError, type FinanceActor } from "./FinanceLedgerService";
import { assertPrincipal } from "./undoGuard";

export interface PastDatedRow {
  id: string;
  /** POSTING or QARD. */
  table: string;
  /** Posting kind or Qard/IOU direction. */
  rowKind: string;
  date: string;
  amount: number;
  enteredByName: string | null;
  typedAt: string;
  daysLate: number;
}

interface Raw {
  _id: unknown;
  table: string;
  rowKind: string;
  date: Date;
  amount: number;
  enteredByUserId: unknown;
  createdAt: Date;
  daysLate: number;
}

function monthFilter(month?: string | null): Record<string, unknown> {
  if (!month) return {};
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) throw new FinanceError("মাস বৈধ নয় (যেমন 2026-12)");
  const [y, mm] = [Number(m[1]), Number(m[2])];
  return { date: { $gte: new Date(Date.UTC(y, mm - 1, 1)), $lt: new Date(Date.UTC(y, mm, 1)) } };
}

/** Newest typed first, paged; `month` (YYYY-MM) is the month of the entry date. */
export async function pastDatedPage(args: PageArgs & { month?: string | null }, actor: FinanceActor): Promise<Page<PastDatedRow>> {
  assertPrincipal(actor, "শুধু প্রধান শিক্ষক এই তালিকা দেখতে পারেন");
  const { page, pageSize, skip } = normalizePage(args);
  const when = monthFilter(args.month);
  const fields = (table: string, kind: string) => ({
    $project: { table: { $literal: table }, rowKind: kind, date: 1, amount: 1, enteredByUserId: 1, createdAt: 1 },
  });
  const [out] = await FinancePosting.aggregate<{ rows: Raw[]; total: Array<{ n: number }> }>([
    { $match: { ...when, "source.system": { $ne: "EXIMUS" }, reversesPostingId: null } },
    fields("POSTING", "$kind"),
    {
      $unionWith: {
        coll: QardIouEntry.collection.name,
        pipeline: [{ $match: { ...when, "source.system": { $ne: "EXIMUS" }, reversesEntryId: null } }, fields("QARD", "$direction")],
      },
    },
    { $addFields: { daysLate: { $dateDiff: { startDate: "$date", endDate: "$createdAt", unit: "day", timezone: "Asia/Dhaka" } } } },
    { $match: { daysLate: { $gt: 0 } } },
    { $sort: { createdAt: -1, _id: -1 } },
    { $facet: { rows: [{ $skip: skip }, { $limit: pageSize }], total: [{ $count: "n" }] } },
  ]);
  const users = await User.find({ _id: { $in: out.rows.map((r) => r.enteredByUserId) } }).select("name").lean();
  const nameOf = new Map(users.map((u) => [String(u._id), u.name]));
  return {
    rows: out.rows.map((r) => ({
      id: String(r._id),
      table: r.table,
      rowKind: r.rowKind,
      date: r.date.toISOString(),
      amount: r.amount,
      enteredByName: nameOf.get(String(r.enteredByUserId)) ?? null,
      typedAt: r.createdAt.toISOString(),
      daysLate: r.daysLate,
    })),
    total: out.total[0]?.n ?? 0,
    page,
    pageSize,
  };
}
