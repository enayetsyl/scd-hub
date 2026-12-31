/**
 * The mark an exam carries while one of its papers is being re-opened (`Exam.paperReopen`).
 *
 * The paper and the exam are two documents, so a re-open cannot unlock the one and check the other in a single
 * write. Instead the re-open first marks the exam (only if it is unpublished and carries no mark), then unlocks
 * the paper, then takes the mark away. Submit and approve refuse a marked exam, so results are never published
 * with a paper that is just being opened. The mark's identity is the `paperReopenSeq` that was raised with it.
 */
import { Exam, type IExam } from "../models/Exam";
import { ExamPaper } from "../models/ExamPaper";
import { ExamError } from "./ExamService";

/** A re-open takes milliseconds; a mark this old belongs to a process that died. */
export const PAPER_REOPEN_DEAD_MS = 30_000;

export const PAPER_REOPEN_BUSY = "এই মুহূর্তে একটি বিষয়পত্র খোলা হচ্ছে। একটু পরে আবার চেষ্টা করুন";

/** The exam without a re-open in progress. A fresh mark: refused, try again. A dead one is cleared, after fencing
 *  the paper so that a process that was only slow can no longer unlock it. The exam comes back freshly read. */
export async function settlePaperReopen(exam: IExam): Promise<IExam> {
  const mark = exam.paperReopen;
  if (!mark) return exam;
  if (Date.now() - mark.at.getTime() < PAPER_REOPEN_DEAD_MS) throw new ExamError(PAPER_REOPEN_BUSY);
  await ExamPaper.updateOne({ _id: mark.paperId }, { $max: { reopenFence: exam.paperReopenSeq } });
  await clearPaperReopen(exam);
  const fresh = await Exam.findById(exam._id);
  if (!fresh) throw new ExamError("পরীক্ষা পাওয়া যায়নি");
  if (fresh.paperReopen) throw new ExamError(PAPER_REOPEN_BUSY);
  return fresh;
}

/** Take away this re-open's own mark, never a later one. */
export async function clearPaperReopen(marked: Pick<IExam, "_id" | "paperReopenSeq">): Promise<void> {
  await Exam.updateOne({ _id: marked._id, paperReopenSeq: marked.paperReopenSeq }, { $unset: { paperReopen: 1 } });
}
