/**
 * One day's postings, newest entry first, paged (D-#761) — what was entered, by whom, and whether
 * it has been reversed. The read behind "see and undo entries" on Daily Entry.
 */
import { FinancePosting, type IFinancePosting } from "../models/FinancePosting";
import { SalaryPostingLink } from "../models/SalaryPostingLink";
import { FeeProvider } from "../models/FeeProvider";
import { Student } from "../../foundation/models/Student";
import { User } from "../../foundation/models/User";
import { queryPage, type Page, type PageArgs } from "../../../lib/paging";
import { personName } from "../../../lib/personName";
import { FinanceError } from "./FinanceLedgerService";
import { openUndoRequestsFor } from "./undoRequestLookup";

export interface DayPostingRow {
  posting: IFinancePosting;
  studentName: string | null;
  studentSchoolId: string | null;
  /** The fund of a FUND receipt. */
  providerName: string | null;
  enteredByName: string | null;
  reversed: boolean;
  imported: boolean;
  salaryLinked: boolean;
  /** An undo request waiting for the Principal, and whether the viewer sent it. */
  undoRequestId: string | null;
  undoRequestMine: boolean;
}

export async function dayPostingsPage(dateKey: string, args: PageArgs, viewerId?: string): Promise<Page<DayPostingRow>> {
  const from = new Date(`${dateKey}T00:00:00.000Z`);
  const to = new Date(`${dateKey}T23:59:59.999Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || Number.isNaN(from.getTime())) {
    throw new FinanceError(`তারিখ বৈধ নয়: ${dateKey}`);
  }
  return queryPage<IFinancePosting, DayPostingRow>(
    FinancePosting,
    { date: { $gte: from, $lte: to } },
    { createdAt: -1, _id: -1 },
    args,
    (rows) => decorate(rows, viewerId),
  );
}

/** Joins for just this page's rows. */
async function decorate(rows: IFinancePosting[], viewerId?: string): Promise<DayPostingRow[]> {
  const ids = rows.map((r) => r._id);
  const [reversals, links, students, users, open, providers] = await Promise.all([
    FinancePosting.find({ reversesPostingId: { $in: ids } }).select("reversesPostingId").lean(),
    SalaryPostingLink.find({ postingId: { $in: ids } }).select("postingId").lean(),
    Student.find({ _id: { $in: rows.map((r) => r.studentId).filter(Boolean) } }).select("schoolId name nameBn").lean(),
    User.find({ _id: { $in: rows.map((r) => r.enteredByUserId) } }).select("name").lean(),
    openUndoRequestsFor("POSTING", ids),
    FeeProvider.find({ _id: { $in: rows.map((r) => r.providerId).filter(Boolean) } }).select("name nameBn").lean(),
  ]);
  const reversed = new Set(reversals.map((r) => String(r.reversesPostingId)));
  const linked = new Set(links.map((l) => String(l.postingId)));
  const studentOf = new Map(students.map((s) => [String(s._id), s]));
  const userOf = new Map(users.map((u) => [String(u._id), u.name]));
  const providerOf = new Map(providers.map((x) => [String(x._id), x.nameBn || x.name]));
  return rows.map((posting) => {
    const s = posting.studentId ? studentOf.get(String(posting.studentId)) : undefined;
    return {
      posting,
      // An imported row with no linked student still says who the export named.
      studentName: s ? personName(s) : posting.source?.student?.name ?? null,
      studentSchoolId: s?.schoolId ?? posting.source?.student?.schoolId ?? null,
      providerName: posting.providerId ? providerOf.get(String(posting.providerId)) ?? null : null,
      enteredByName: userOf.get(String(posting.enteredByUserId)) ?? null,
      reversed: reversed.has(String(posting._id)),
      imported: !!posting.source && posting.source.system !== "APP",
      salaryLinked: linked.has(String(posting._id)),
      undoRequestId: open.get(String(posting._id))?.id ?? null,
      undoRequestMine: !!viewerId && open.get(String(posting._id))?.requestedBy === viewerId,
    };
  });
}
