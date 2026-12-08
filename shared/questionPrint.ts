/**
 * Print/preview layout for a `matching` question (payload `pairs: [{left, right}]`).
 *
 * The child must SEE both columns: left items numbered ১,২,৩… in stored order; right items
 * lettered ক,খ,গ… in a DETERMINISTIC shuffle seeded by the question id (same paper -> same
 * order on every print; a derangement when there are 2+ pairs, so no answer sits beside its own question). One helper so the PDF printers and the app agree.
 */

export interface MatchingPair {
  left?: string | null;
  right?: string | null;
}

export interface MatchingLayout {
  /** Left column, stored order, labelled ১, ২, ৩… */
  left: { label: string; text: string }[];
  /** Right column, shuffled, labelled ক, খ, গ… */
  right: { label: string; text: string }[];
  /** The answer key: left label -> right label (e.g. "১" -> "গ") plus both texts, in left order. */
  key: { left: string; right: string; leftText: string; rightText: string }[];
}

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
const BN_LETTERS = ["ক", "খ", "গ", "ঘ", "ঙ", "চ", "ছ", "জ", "ঝ", "ঞ", "ট", "ঠ", "ড", "ঢ", "ণ", "ত", "থ", "দ", "ধ", "ন"];

export function bnDigits(n: number): string {
  return String(n).replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)]);
}

function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic DERANGEMENT of 0..n-1 from `seed` (Sattolo: one n-cycle), so no item stays
 * at its own index — with n >= 2 no pair prints on the same row as its answer.
 */
export function seededPermutation(n: number, seed: string): number[] {
  const perm = Array.from({ length: n }, (_, i) => i);
  const rand = rng(hashSeed(seed));
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * i);
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  return perm;
}

export function matchingLayout(pairs: readonly MatchingPair[] | null | undefined, seed: string): MatchingLayout {
  const list = (pairs ?? []).map((p) => ({ left: String(p?.left ?? ""), right: String(p?.right ?? "") }));
  const n = list.length;
  const perm = seededPermutation(n, seed); // perm[k] = which pair's right text sits at right slot k
  const rightLabel = (k: number) => BN_LETTERS[k % BN_LETTERS.length].repeat(Math.floor(k / BN_LETTERS.length) + 1);
  const slotOfPair = new Array<number>(n);
  perm.forEach((pairIdx, k) => {
    slotOfPair[pairIdx] = k;
  });
  return {
    left: list.map((p, i) => ({ label: bnDigits(i + 1), text: p.left })),
    right: perm.map((pairIdx, k) => ({ label: rightLabel(k), text: list[pairIdx].right })),
    key: list.map((p, i) => ({ left: bnDigits(i + 1), right: rightLabel(slotOfPair[i]), leftText: p.left, rightText: p.right })),
  };
}
