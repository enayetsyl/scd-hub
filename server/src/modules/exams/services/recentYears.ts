/**
 * The guardian window on exam things: the current academic year and the one before it. Shared by the
 * results (GuardianResultsService) and the scanned papers (ExamScriptPublishService), so both close together.
 */
import { Types } from "mongoose";
import { AcademicYear } from "../../foundation/models/AcademicYear";

/** Current and previous academic year ids (newest first). Classes are per year, so a child
 *  promoted in January is in a new class while last year's result is still theirs to read. */
export async function recentYearIds(): Promise<Types.ObjectId[]> {
  const years = await AcademicYear.find({}).select("_id current startDate").sort({ startDate: -1 });
  const i = Math.max(0, years.findIndex((y) => y.current));
  return years.slice(i, i + 2).map((y) => y._id);
}
