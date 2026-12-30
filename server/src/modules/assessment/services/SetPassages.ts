/**
 * The questions of a set as the paper shows them: the questions of one passage stand together where the first of them
 * was, everything else keeps the teacher's order, and each line has its printed number. Used by the set PDF and the
 * set screen, so both always agree. Numbering is the mastery sheets' own (`mastery/parts`): the questions of one
 * passage share a number, 2(ক) and 2(খ), so the marks grid of a set's weekly-assignment paper matches too.
 */
import { groupStimulusParts, printLabel, printPlan, stimulusRefOf } from "../../mastery/parts";
import { loadPassages, passageFor, passageProblemOf, type PassageProblem } from "../../content/services/StimulusLookup";

export interface SetLine<T> {
  item: T;
  /** The question's payload; null when the question no longer exists. */
  payload: Record<string, unknown> | null;
  /** The plain number (shared by the questions of one passage) and the number as printed, e.g. "2(ক)". */
  no: number;
  printNo: string;
  stimulusRef: string | null;
  /** The passage prints above this question: it is the first one that uses it. */
  startsPassage: boolean;
  passageTitle: string | null;
  passageText: string | null;
  passageProblem: PassageProblem | null;
}

/** Order that keeps the teacher's order inside a passage too (no `qid`, so parts are not re-sorted). */
export function groupByPassage<T>(items: T[], refOf: (item: T) => string | null): { item: T; stimulusRef: string | null }[] {
  return groupStimulusParts(items.map((item) => ({ item, stimulusRef: refOf(item) })));
}

/** One batched passage lookup for the whole set. */
export async function setLines<T extends { artifactId: unknown }>(
  items: T[],
  payloadById: Map<string, Record<string, unknown>>,
): Promise<SetLine<T>[]> {
  const payloadOf = (item: T) => payloadById.get(String(item.artifactId)) ?? null;
  const passages = await loadPassages([...payloadById.values()]);
  return printPlan(groupByPassage(items, (i) => stimulusRefOf(payloadOf(i)))).map((l) => {
    const payload = payloadOf(l.item.item);
    const passage = passageFor(payload ?? {}, passages);
    return {
      item: l.item.item,
      payload,
      no: l.no,
      printNo: printLabel(l.no, l.partLabel),
      stimulusRef: l.stimulusRef,
      startsPassage: l.stimulusRef !== null && l.startsGroup,
      passageTitle: passage.title,
      passageText: passage.text,
      passageProblem: passageProblemOf(payload ?? {}, passages),
    };
  });
}
