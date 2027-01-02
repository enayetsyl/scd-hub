/** What each child gets in 2027: data only, used once by scripts/fill-distribution-2027.ts. */

export const FILL_YEAR = 2027;

/** Item keys and names, in page order. */
export const ITEMS_2027 = [
  { key: "book", nameBn: "বোর্ড বই" },
  { key: "support", nameBn: "সহায়ক বই" },
  { key: "own", nameBn: "স্কুলের বই" },
  { key: "islam", nameBn: "ইসলাম শিক্ষা বই" },
  { key: "cw", nameBn: "খাতা: শ্রেণির কাজ" },
  { key: "hw", nameBn: "খাতা: বাড়ির কাজ" },
  { key: "bag", nameBn: "ব্যাগ" },
  { key: "pot", nameBn: "পানির পট" },
  { key: "arabic", nameBn: "আরবি বই" },
  { key: "qaida", nameBn: "কায়দা" },
] as const;

export type ItemKey2027 = (typeof ITEMS_2027)[number]["key"];
type Numbers = Record<ItemKey2027, number>;

const row = (
  book: number, support: number, islam: number, cw: number, hw: number,
  bag: number, pot: number, arabic: number, qaida: number,
): Numbers => ({ book, support, own: 0, islam, cw, hw, bag, pot, arabic, qaida });

/** Nursery and KG get the school's own books: their book number counts as "own", not as a board book. */
const OWN_BOOK_LEVELS = [-1, 0];

/** Number per child by class level (-1 = Nursery, 0 = KG). */
export const NUMBERS_2027: Record<number, Numbers> = {
  [-1]: row(4, 0, 0, 4, 4, 0, 0, 1, 0),
  0: row(3, 0, 0, 4, 4, 0, 0, 1, 1),
  1: row(3, 3, 2, 5, 5, 0, 0, 1, 0),
  2: row(3, 3, 0, 5, 5, 0, 0, 1, 0),
  3: row(6, 6, 0, 7, 7, 0, 0, 1, 0),
  4: row(6, 6, 0, 7, 7, 0, 0, 1, 0),
  5: row(6, 6, 0, 7, 7, 0, 0, 1, 0),
  6: row(8, 8, 0, 7, 7, 0, 0, 1, 0),
};

for (const level of OWN_BOOK_LEVELS) {
  const numbers = NUMBERS_2027[level];
  Object.assign(numbers, { own: numbers.book, book: 0 });
}

/** The exceptions of a child who is new in 2027. */
export function newChildOverrides(classLevel: number): Partial<Numbers> {
  return classLevel === 2 ? { bag: 1, pot: 1, islam: 2 } : { bag: 1, pot: 1 };
}
