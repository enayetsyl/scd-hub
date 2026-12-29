/**
 * "Fees not started" (ফি এখনো শুরু হয়নি, owner 29 Dec 2026): a child who is at school but pays nothing
 * until the Principal decides they stay. It hides the child only from places that ask for money; it can
 * only be switched on while no money and no active fee plan is saved, so no total ever changes.
 * Who is left out / refused: financeStudentOptions and requireFeeStudent (FinanceStudentService),
 * childFeeDue (GuardianPortalService). Ledgers and reports are built from postings and ignore the flag.
 */
import { Types } from "mongoose";
import { Student, type IStudent } from "../../foundation/models/Student";
import { Class } from "../../foundation/models/Class";
import { StudentFeePlan } from "../models/StudentFeePlan";
import { FinancePosting } from "../models/FinancePosting";
import { FinanceChangeRequest } from "../models/FinanceChangeRequest";
import { FinanceError, type FinanceActor } from "./FinanceLedgerService";
import { requireFinanceStudent } from "./FinanceStudentService";
import { assertPrincipalForChange } from "./undoGuard";
import { writeAudit } from "../../platform/services/AuditService";
import { personName } from "../../../lib/personName";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { queryPage, type Page, type PageArgs } from "../../../lib/paging";

export const FEES_NOT_STARTED_HAS_MONEY =
  "এই শিক্ষার্থীর নামে আগে থেকেই টাকা লেখা আছে, তাই ‘ফি এখনো শুরু হয়নি’ চালু করা যাবে না";
export const FEES_NOT_STARTED_HAS_PLAN =
  "এই শিক্ষার্থীর ফি নির্ধারণ চালু আছে, তাই ‘ফি এখনো শুরু হয়নি’ চালু করা যাবে না";
const ALREADY_ON = "এই শিক্ষার্থীর ‘ফি এখনো শুরু হয়নি’ আগে থেকেই চালু আছে";
const ALREADY_OFF = "এই শিক্ষার্থীর ‘ফি এখনো শুরু হয়নি’ চালু নেই";

/** Any posting, a reversed one included, and an imported receipt not yet linked to the student. */
async function hasMoney(student: IStudent): Promise<boolean> {
  return !!(await FinancePosting.exists({
    $or: [{ studentId: student._id }, { studentId: null, "source.student.schoolId": student.schoolId }],
  }));
}

/** A head is on in the plan in force today, or in one that takes over later. */
async function hasActivePlan(studentId: Types.ObjectId): Promise<boolean> {
  const today = new Date(`${dhakaDayKey(new Date())}T00:00:00.000Z`);
  const versions = await StudentFeePlan.find({ studentId }).sort({ effectiveDate: -1, createdAt: -1, _id: -1 }).lean();
  const seen = new Set<number>();
  for (const v of versions) {
    const day = v.effectiveDate.getTime();
    if (seen.has(day)) continue; // replaced by a later version for the same day
    seen.add(day);
    if (v.heads.some((h) => h.active)) return true;
    if (day <= today.getTime()) break; // the one in force today; older ones no longer count
  }
  return false;
}

/** Everything that must hold before the switch is turned; used by the direct change, the request and the script. */
export async function checkedFeesNotStarted(rawId: unknown, rawOn: unknown): Promise<{ student: IStudent; on: boolean }> {
  const id = typeof rawId === "string" ? rawId.trim() : "";
  await requireFinanceStudent(id);
  if (typeof rawOn !== "boolean") throw new FinanceError("চালু না বন্ধ, তা লিখুন");
  const student = (await Student.findById(id))!;
  if (rawOn) {
    if (student.feesNotStarted) throw new FinanceError(ALREADY_ON);
    if (await hasMoney(student)) throw new FinanceError(FEES_NOT_STARTED_HAS_MONEY);
    if (await hasActivePlan(student._id)) throw new FinanceError(FEES_NOT_STARTED_HAS_PLAN);
  } else if (!student.feesNotStarted) {
    throw new FinanceError(ALREADY_OFF);
  }
  return { student, on: rawOn };
}

/** What a waiting request was about; it changes whenever the switch is turned. */
export async function feesNotStartedState(studentId: string): Promise<string> {
  const s = await Student.findById(studentId).select("feesNotStarted feesNotStartedSince").lean();
  return s?.feesNotStarted ? `on:${s.feesNotStartedSince?.toISOString() ?? ""}` : "off";
}

/**
 * Switch it on or off. PRINCIPAL only; others ask with FEES_NOT_STARTED_CHANGE. Inactive students (admitted
 * for next year) can have it too. Audited STUDENT_FEES_NOT_STARTED_SET.
 */
export async function setFeesNotStarted(
  studentId: string,
  on: boolean,
  actor: FinanceActor,
  approved: { requestedByUserId?: string; changeRequestId?: Types.ObjectId } = {},
): Promise<void> {
  const { student } = await checkedFeesNotStarted(studentId, on);
  assertPrincipalForChange(actor);
  const request = approved.changeRequestId ? { feesNotStartedRequestId: approved.changeRequestId } : {};
  const changed = await Student.updateOne(
    { _id: student._id, feesNotStarted: on ? { $ne: true } : true },
    on
      ? { $set: { feesNotStarted: true, feesNotStartedSince: new Date(), feesNotStartedBy: actor.userId, ...request } }
      : { $set: { feesNotStarted: false, ...request }, $unset: { feesNotStartedSince: 1, feesNotStartedBy: 1 } },
  );
  if (changed.modifiedCount === 0) throw new FinanceError(on ? ALREADY_ON : ALREADY_OFF);
  await writeAudit({
    eventKind: "STUDENT_FEES_NOT_STARTED_SET",
    actorId: actor.userId,
    actorRole: actor.role,
    targetId: student._id,
    targetKind: "Student",
    meta: { on, ...(approved.requestedByUserId ? { requestedByUserId: approved.requestedByUserId } : {}) },
  });
}

export async function feesNotStartedPending(studentId: string): Promise<boolean> {
  await requireFinanceStudent(studentId);
  return !!(await FinanceChangeRequest.exists({ targetKind: "FEES_NOT_STARTED_CHANGE", targetId: studentId.trim(), status: "PENDING" }));
}

export interface FeesNotStartedRow {
  id: string;
  schoolId: string;
  name: string;
  classNameBn: string | null;
  active: boolean;
  since: string | null;
  offPending: boolean;
}

/** The students it is on for, by name, paged (D-#761). */
export function feesNotStartedPage(args: PageArgs): Promise<Page<FeesNotStartedRow>> {
  return queryPage<IStudent, FeesNotStartedRow>(Student, { feesNotStarted: true }, { name: 1, _id: 1 }, args, async (students) => {
    const [classes, pending] = await Promise.all([
      Class.find({ _id: { $in: students.map((s) => s.classId) } }).select("nameBn").lean(),
      FinanceChangeRequest.find({ targetKind: "FEES_NOT_STARTED_CHANGE", status: "PENDING", targetId: { $in: students.map((s) => String(s._id)) } })
        .select("targetId")
        .lean(),
    ]);
    const classNames = new Map(classes.map((c) => [String(c._id), c.nameBn]));
    const waiting = new Set(pending.map((r) => String(r.targetId)));
    return students.map((s) => ({
      id: String(s._id),
      schoolId: s.schoolId,
      name: personName(s),
      classNameBn: classNames.get(String(s.classId)) ?? null,
      active: s.active !== false,
      since: s.feesNotStartedSince ? dhakaDayKey(s.feesNotStartedSince) : null,
      offPending: waiting.has(String(s._id)),
    }));
  });
}

export interface FeesNotStartedPlanRow {
  schoolId: string;
  studentId: string | null;
  /** READY = can be switched on; ALREADY = on already; REFUSED / NOT_FOUND = left alone. */
  outcome: "READY" | "ALREADY" | "REFUSED" | "NOT_FOUND";
  reason: string | null;
}

/** The script's dry run: what would happen for each school ID. Writes nothing. */
export async function feesNotStartedPlan(schoolIds: string[]): Promise<FeesNotStartedPlanRow[]> {
  const out: FeesNotStartedPlanRow[] = [];
  for (const schoolId of [...new Set(schoolIds.map((s) => s.trim()).filter(Boolean))]) {
    const s = await Student.findOne({ schoolId }).select("feesNotStarted").lean();
    const studentId = s ? String(s._id) : null;
    if (!studentId) out.push({ schoolId, studentId, outcome: "NOT_FOUND", reason: null });
    else if (s!.feesNotStarted) out.push({ schoolId, studentId, outcome: "ALREADY", reason: null });
    else {
      try {
        await checkedFeesNotStarted(studentId, true);
        out.push({ schoolId, studentId, outcome: "READY", reason: null });
      } catch (err) {
        if (!(err instanceof FinanceError)) throw err;
        out.push({ schoolId, studentId, outcome: "REFUSED", reason: err.message });
      }
    }
  }
  return out;
}
