/**
 * The day's homework of one subject, as the list and the Declare form both see it.
 * PURE module (no React / React Native import) so the server suite can unit-test it.
 */

/** Just the day-tally fields read here — any `homeworkDayTally.items` row fits. */
export interface DayHomeworkLike {
  subject: string;
  status: string;
  declaredBy?: string | null;
}

export const dayHomeworkFor = <T extends DayHomeworkLike>(items: readonly T[] | null | undefined, subject: string | null): T | null =>
  (subject ? items?.find((i) => i.subject === subject) : null) ?? null;

/** The notice for a day that already has homework; "add questions to it" only when it can be opened. */
export const dayNoticeKey = (it: DayHomeworkLike, canOpen: boolean): "hwDayIssued" | "hwDayExists" | "hwDayExistsLocked" =>
  it.status !== "declared" ? "hwDayIssued" : canOpen ? "hwDayExists" : "hwDayExistsLocked";

/** The `editItem` route param DeclareHomework's edit mode prefills from (D-#336). */
export function editItemParam(it: {
  itemId: string;
  hwId: string;
  subject: string;
  status: string;
  description: string | null;
  topTags?: string[] | null;
  timeDecl: number;
  qCount: number | null;
  poolRef?: string | null;
  revItem: boolean;
  attachmentIds?: string[] | null;
  paperId?: string | null;
  paperCode?: string | null;
  freeLines?: { kind: string; textBn: string; estMinutes: number }[] | null;
}) {
  return {
    itemId: it.itemId,
    hwId: it.hwId,
    subject: it.subject,
    status: it.status,
    description: it.description,
    topTags: it.topTags ?? [],
    timeDecl: it.timeDecl,
    qCount: it.qCount,
    poolRef: it.poolRef ?? null,
    revItem: it.revItem,
    attachmentIds: it.attachmentIds ?? [],
    paperId: it.paperId ?? null,
    paperCode: it.paperCode ?? null,
    freeLines: it.freeLines ?? [],
  };
}

/**
 * Who is offered "edit" on a day item: own item under `homework:declare`, others' under `homework:edit_all` or as
 * homework supervisor; a declared item only while the day is not closed.
 */
export function mayEditDayHomework(
  it: DayHomeworkLike,
  dayState: string | undefined,
  who: { userId?: string; declare: boolean; editAll: boolean; supervisor: boolean },
): boolean {
  const mine = who.declare && (who.editAll || who.supervisor || (!!who.userId && it.declaredBy === who.userId));
  return mine && (it.status !== "declared" || dayState !== "reconciled");
}
