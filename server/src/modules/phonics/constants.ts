/**
 * The 42 phonics sounds (owner 24 Dec 2026): seven groups of six, in teaching order.
 * The recordings are NOT in the repo (it is public); `scripts/load-phonics-sounds.ts` loads them
 * from a folder of files named `NN-key.mp3`. English sounds are never written in Bangla letters:
 * a sound is its letter(s) and one English example word.
 */
export interface PhonicsSoundDef {
  order: number;
  group: number;
  key: string;
  label: string;
  word: string;
}

// "key word", or "key word|label" when the button shows something other than the key.
const GROUPS: readonly (readonly string[])[] = [
  ["s snake", "a ant", "t tennis", "i ink", "p puff", "n net"],
  ["ck cat|c k", "e egg", "h hop", "r rag", "m meal", "d drum"],
  ["g gurgle", "o on", "u umbrella", "l lollipop", "f fish", "b bat"],
  ["ai pain", "j jam", "oa goat", "ie tie", "ee bee", "or fork"],
  ["z buzz", "w wind", "ng strong", "v van", "oo-short book|oo", "oo-long moon|oo"],
  ["y yogurt", "x fox", "ch chicken", "sh hush", "th-voiced this|th", "th-unvoiced three|th"],
  ["qu quack", "ou ouch", "oi oil", "ue cue", "er mixer", "ar arm"],
];

export const PHONICS_SOUNDS: readonly PhonicsSoundDef[] = GROUPS.flatMap((g, i) =>
  g.map((entry, j) => {
    const [head, label] = entry.split("|");
    const [key, word] = head.split(" ");
    return { order: i * 6 + j + 1, group: i + 1, key, label: label ?? key, word };
  }),
);

/** The file name a recording must have, e.g. `07-ck.mp3`. */
export const phonicsFileName = (s: PhonicsSoundDef): string => `${String(s.order).padStart(2, "0")}-${s.key}.mp3`;
