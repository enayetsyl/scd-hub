/** What each child gets in 2027: data only, used once by scripts/fill-distribution-2027.ts. */

export const FILL_YEAR = 2027;

/** Subjects that have a board book and a সহায়ক book of their own, in page order. */
export const SUBJECTS = [
  ["ban", "বাংলা"],
  ["eng", "ইংরেজি"],
  ["mat", "গণিত"],
  ["bgs", "বাংলাদেশ ও বিশ্বপরিচয়"],
  ["sci", "বিজ্ঞান"],
  ["isl", "ইসলাম শিক্ষা"],
  ["ban2", "বাংলা ২য় পত্র"],
  ["eng2", "ইংরেজি ২য় পত্র"],
] as const;
type Subject = (typeof SUBJECTS)[number][0];

/** Subjects of the school's own books (Nursery and KG). */
const OWN_SUBJECTS = [
  ["ban", "বাংলা"],
  ["eng", "ইংরেজি"],
  ["mth", "Math"],
  ["mat", "গণিত"],
] as const;

/** Item keys and names, in page order. */
export const ITEMS_2027: readonly { key: string; nameBn: string }[] = [
  ...SUBJECTS.map(([s, name]) => ({ key: `b${s}`, nameBn: `বোর্ড বই: ${name}` })),
  ...SUBJECTS.map(([s, name]) => ({ key: `s${s}`, nameBn: `সহায়ক বই: ${name}` })),
  ...OWN_SUBJECTS.map(([s, name]) => ({ key: `o${s}`, nameBn: `স্কুলের বই: ${name}` })),
  { key: "islam", nameBn: "ইসলাম শিক্ষা বই" },
  { key: "cw", nameBn: "খাতা: শ্রেণির কাজ" },
  { key: "hw", nameBn: "খাতা: বাড়ির কাজ" },
  { key: "bag", nameBn: "ব্যাগ" },
  { key: "pot", nameBn: "পানির পট" },
  { key: "arabic", nameBn: "আরবি বই" },
  { key: "qaida", nameBn: "কায়দা" },
];

type Numbers = Record<string, number>;

/** One board book and one সহায়ক book per subject. */
const books = (subjects: readonly Subject[]): Numbers =>
  Object.fromEntries(subjects.flatMap((s) => [[`b${s}`, 1], [`s${s}`, 1]]));

const C1_2: Subject[] = ["ban", "eng", "mat"];
const C3_5: Subject[] = [...C1_2, "bgs", "sci", "isl"];
const C6: Subject[] = [...C3_5, "ban2", "eng2"];

/** Every item, 0 unless given here. */
const row = (given: Numbers): Numbers => ({ ...Object.fromEntries(ITEMS_2027.map((i) => [i.key, 0])), ...given });

/** Number per child by class level (-1 = Nursery, 0 = KG). o* = the school's own books. */
export const NUMBERS_2027: Record<number, Numbers> = {
  [-1]: row({ oban: 1, oeng: 1, omth: 1, omat: 1, cw: 4, hw: 4, arabic: 1 }),
  0: row({ oban: 1, oeng: 1, omat: 1, cw: 4, hw: 4, arabic: 1, qaida: 1 }),
  1: row({ ...books(C1_2), islam: 2, cw: 5, hw: 5, arabic: 1 }),
  2: row({ ...books(C1_2), cw: 5, hw: 5, arabic: 1 }),
  3: row({ ...books(C3_5), cw: 7, hw: 7, arabic: 1 }),
  4: row({ ...books(C3_5), cw: 7, hw: 7, arabic: 1 }),
  5: row({ ...books(C3_5), cw: 7, hw: 7, arabic: 1 }),
  6: row({ ...books(C6), cw: 7, hw: 7, arabic: 1 }),
};

/** The exceptions of a child who is new in 2027. */
export function newChildOverrides(classLevel: number): Partial<Numbers> {
  return classLevel === 2 ? { bag: 1, pot: 1, islam: 2 } : { bag: 1, pot: 1 };
}
