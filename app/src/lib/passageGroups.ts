/**
 * The questions of one passage stay together in the basket, as they will on the printed set (server
 * assessment/services/SetPassages.ts): the group sits where its first question is, the teacher's order otherwise.
 * Pure: no React, so the server's jest can load it.
 */
export interface PassageItem {
  artifactId: string;
  stimulusRef?: string | null;
}

/** Add at the end — or, for a question whose passage is already here, right after the last question of that passage. */
export function addToGroups<T extends PassageItem>(items: T[], entry: T): T[] {
  if (items.some((i) => i.artifactId === entry.artifactId)) return items;
  const last = entry.stimulusRef ? items.map((i) => i.stimulusRef ?? null).lastIndexOf(entry.stimulusRef) : -1;
  return last < 0 ? [...items, entry] : [...items.slice(0, last + 1), entry, ...items.slice(last + 1)];
}

/** One step up / down: inside its passage a question swaps with its neighbour; at the edge the whole passage moves. */
export function moveInGroups<T extends PassageItem>(items: T[], artifactId: string, dir: -1 | 1): T[] {
  const from = items.findIndex((i) => i.artifactId === artifactId);
  const to = from + dir;
  if (from < 0 || to < 0 || to >= items.length) return items;
  const sameGroup = (a: T, b: T) => a === b || (!!a.stimulusRef && a.stimulusRef === b.stimulusRef);
  const next = [...items];
  if (sameGroup(items[from], items[to])) {
    [next[from], next[to]] = [next[to], next[from]];
    return next;
  }
  const group = items.filter((i) => sameGroup(i, items[from]));
  const neighbour = items.filter((i) => sameGroup(i, items[to]));
  const start = Math.min(items.indexOf(group[0]), items.indexOf(neighbour[0]));
  next.splice(start, group.length + neighbour.length, ...(dir === 1 ? [...neighbour, ...group] : [...group, ...neighbour]));
  return next;
}

/** True when the passage is shown above item `i`: it is the first question of that passage. */
export function startsPassage(items: readonly { stimulusRef?: string | null }[], i: number): boolean {
  const ref = items[i]?.stimulusRef ?? null;
  return ref !== null && ref !== (items[i - 1]?.stimulusRef ?? null);
}
