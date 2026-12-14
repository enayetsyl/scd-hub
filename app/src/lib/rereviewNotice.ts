/**
 * The "you already reviewed an earlier version of this plan" notice text (plan review screen).
 * Pure: the server decides WHAT changed (PlanEarlierReview); this only words it, in STR.
 */
import type { PlanEarlierReviewT } from "../graphql/reviewHub";
import { STR, bnNum, dhakaDateKey, fullDateLabel } from "./labels";

/** "১৫ ডিসেম্বর ২০২৬" — the app's Bangla date style, without the weekday. */
function plainDate(iso: string | null): string | null {
  if (!iso) return null;
  const key = dhakaDateKey(iso);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
  return fullDateLabel(key).replace(/^[^,]+, /, "");
}

/** The notice lines, in order: what she did, what changed, her own earlier comment. */
export function rereviewNoticeLines(r: PlanEarlierReviewT): string[] {
  const date = plainDate(r.submittedAt);
  const when = date ? STR.rrWhen.replace("{date}", date) : "";
  const lines = [(r.verdict === "CHANGES_REQUESTED" ? STR.rrChanges : STR.rrApproved).replace("{when}", when)];
  if (r.comparable) {
    if (r.identical) {
      lines.push(STR.rrSame);
    } else if (r.sections.length > 0) {
      const list = r.sections.join(", ") + (r.moreCount > 0 ? ` · ${STR.rrMore.replace("{n}", bnNum(r.moreCount))}` : "");
      lines.push(STR.rrChanged.replace("{list}", list));
    }
  }
  if (r.feedback) lines.push(STR.rrYourNote.replace("{text}", r.feedback));
  return lines;
}
