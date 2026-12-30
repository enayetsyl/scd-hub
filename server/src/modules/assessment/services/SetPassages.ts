/**
 * The questions of a set as the paper shows them. Used by the set PDF and the set screen, so both always agree.
 *
 * Reading a set NEVER reorders or renumbers it: the questions print 1, 2, 3 … in the stored order, so an answer copy
 * opened today matches a paper printed long ago. The questions of one passage are put together only while a set is
 * being BUILT (`groupByPassage`, `placeInPassage`). Where a stored set has them apart, the passage prints above the
 * first and each later one points back to it (`passagePlace`, shared with the app).
 */
import { passagePlace } from "@scd/shared";
import { ContentArtifact } from "../../content/models/ContentArtifact";
import { groupStimulusParts, stimulusRefOf } from "../../mastery/parts";
import { loadPassages, passageFor, passageProblemOf, type PassageProblem } from "../../content/services/StimulusLookup";

export interface SetLine<T> {
  item: T;
  /** The question's payload; null when the question no longer exists. */
  payload: Record<string, unknown> | null;
  subject: string | null;
  /** The printed number: the place in the stored order. */
  no: number;
  stimulusRef: string | null;
  /** What stands above this question: its passage (`seeNo` null), a line back to question `seeNo`, or nothing. */
  place: { seeNo: number | null } | null;
  passageTitle: string | null;
  passageText: string | null;
  passageProblem: PassageProblem | null;
}

/** For a set being built: a passage's questions gather at the first one, the teacher's order kept otherwise. */
export function groupByPassage<T>(items: T[], refOf: (item: T) => string | null): T[] {
  return groupStimulusParts(items.map((item) => ({ item, stimulusRef: refOf(item) }))).map((g) => g.item);
}

/** For a draft set: where a new question goes — after the last question of its passage, else at the end. */
export async function placeInPassage(basket: { artifactId: unknown }[], payload: Record<string, unknown>): Promise<number> {
  const ref = stimulusRefOf(payload);
  if (!ref || basket.length === 0) return basket.length;
  const docs = await ContentArtifact.find({ _id: { $in: basket.map((b) => b.artifactId) } }).select("envelopeJson.payload.stimulus_ref").lean();
  const same = new Set(docs.filter((d) => stimulusRefOf((d.envelopeJson as { payload?: Record<string, unknown> } | undefined)?.payload) === ref).map((d) => String(d._id)));
  const last = basket.map((b) => same.has(String(b.artifactId))).lastIndexOf(true);
  return last < 0 ? basket.length : last + 1;
}

/** Two queries for the whole set: its questions, and their passages. */
export async function setLines<T extends { artifactId: unknown }>(items: T[]): Promise<SetLine<T>[]> {
  const docs = await ContentArtifact.find({ _id: { $in: items.map((i) => i.artifactId) } }).select("envelopeJson subject").lean();
  const byId = new Map(docs.map((d) => [String(d._id), { payload: ((d.envelopeJson as Record<string, unknown>).payload ?? {}) as Record<string, unknown>, subject: d.subject as string }]));
  const passages = await loadPassages([...byId.values()].map((q) => q.payload));
  const refs = items.map((i) => ({ stimulusRef: stimulusRefOf(byId.get(String(i.artifactId))?.payload) }));
  return items.map((item, i) => {
    const q = byId.get(String(item.artifactId));
    const payload = q?.payload ?? null;
    const passage = passageFor(payload ?? {}, passages);
    return {
      item,
      payload,
      subject: q?.subject ?? null,
      no: i + 1,
      stimulusRef: refs[i].stimulusRef,
      place: passagePlace(refs, i),
      passageTitle: passage.title,
      passageText: passage.text,
      passageProblem: passageProblemOf(payload ?? {}, passages),
    };
  });
}
