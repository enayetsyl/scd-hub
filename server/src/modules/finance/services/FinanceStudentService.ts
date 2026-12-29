/**
 * The student side of finance: the ONE check every finance write/read runs on a student id, and
 * the lookup the finance student picker reads (name, class, school ID — nothing else, so finance
 * staff need no student-directory permission).
 */
import { Types } from "mongoose";
import { Student } from "../../foundation/models/Student";
import { Class } from "../../foundation/models/Class";
import { personName } from "../../../lib/personName";
import { FinanceError } from "./FinanceLedgerService";

/** Refuse a bad or unknown student id with a clear message (never a cast error). A child who has
 *  left (active: false) passes: fees can still be collected from them. */
export async function requireFinanceStudent(studentId: string | null | undefined): Promise<void> {
  const id = (studentId ?? "").trim();
  if (!Types.ObjectId.isValid(id)) {
    throw new FinanceError("শিক্ষার্থী চেনা যায়নি — তালিকা থেকে নাম বা স্কুল আইডি দিয়ে খুঁজে বেছে নিন");
  }
  if (!(await Student.findById(id).lean())) throw new FinanceError("শিক্ষার্থী পাওয়া যায়নি");
}

export const FEES_NOT_STARTED_BLOCK =
  "এই শিক্ষার্থীর ‘ফি এখনো শুরু হয়নি’ চালু আছে — ফি লিখতে বা ঠিক করতে হলে আগে ‘শিক্ষার্থীর ফি নির্ধারণ’ পাতায় এটি বন্ধ করুন";

/** For anything that asks for money or starts a fee arrangement: also refuses a child whose fees have not
 *  started. Reading money already saved keeps using requireFinanceStudent. */
export async function requireFeeStudent(studentId: string | null | undefined): Promise<void> {
  await requireFinanceStudent(studentId);
  if (await Student.exists({ _id: (studentId ?? "").trim(), feesNotStarted: true })) throw new FinanceError(FEES_NOT_STARTED_BLOCK);
}

export interface FinanceStudentOption {
  id: string;
  schoolId: string;
  name: string;
  nameBn: string | null;
  classNameBn: string | null;
  active: boolean;
}

/** Every student whose fees have started, active first then by name (roster-sized; the picker searches it on
 *  the device). "Fees not started" children are listed by feesNotStartedPage instead; only the read-only fee
 *  history asks for them too, so money saved for them (an imported receipt) can still be opened. */
export async function financeStudentOptions(includeFeesNotStarted = false): Promise<FinanceStudentOption[]> {
  const [students, classes] = await Promise.all([
    Student.find(includeFeesNotStarted ? {} : { feesNotStarted: { $ne: true } }).select("schoolId name nameBn classId active").sort({ active: -1, name: 1 }).lean(),
    Class.find({}).select("nameBn").lean(),
  ]);
  const classNames = new Map(classes.map((c) => [String(c._id), c.nameBn]));
  return students.map((s) => ({
    id: String(s._id),
    schoolId: s.schoolId,
    name: personName(s),
    nameBn: s.nameBn ?? null,
    classNameBn: classNames.get(String(s.classId)) ?? null,
    active: s.active !== false,
  }));
}
