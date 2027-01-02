/** Pure distribution arithmetic. No database. */
import { SUBJECTS } from "./distributionRules2027";
import type { DistributionAmount, DistributionCell } from "./types";

type Numbers = Record<string, number>;
const own = (o: Numbers | null | undefined, k: string): boolean => !!o && Object.prototype.hasOwnProperty.call(o, k);

/** The child's exception, else the number of the child's current section, else 0. */
export function plannedOf(itemKey: string, numbers: Numbers | null | undefined, overrides: Numbers | null | undefined): number {
  if (own(overrides, itemKey)) return overrides![itemKey];
  return own(numbers, itemKey) ? numbers![itemKey] : 0;
}

export function cellOf(
  itemKey: string,
  numbers: Numbers | null | undefined,
  rec: { overrides?: Numbers | null; given?: Numbers | null } | null | undefined,
): DistributionCell {
  const planned = plannedOf(itemKey, numbers, rec?.overrides);
  const given = own(rec?.given, itemKey) ? rec!.given![itemKey] : 0;
  return { itemKey, planned, given, missing: Math.max(0, planned - given), exception: own(rec?.overrides, itemKey) };
}

/** School IDs in numeric order ("9" before "10"). */
export function compareSchoolId(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true });
}

const HELPER_BOOK_KEYS: ReadonlySet<string> = new Set(SUBJECTS.map(([s]) => `s${s}`));
const HELPER_BOOK_NAME = "সহায়ক বই".normalize("NFC");

/** The preset of "শিশুর হিসাবে ধরা হবে": the built-in সহায়ক books, and items named "সহায়ক বই...". */
export function countByDefault(itemKey: string, itemNameBn: string): boolean {
  return HELPER_BOOK_KEYS.has(itemKey) || itemNameBn.normalize("NFC").startsWith(HELPER_BOOK_NAME);
}

export interface AmountEntry { itemKey: string; qty: number; priceRowId?: unknown; price?: number | null }
export interface AmountRow {
  _id: unknown; classLevel: number; itemKey?: string; price: number | null; countForChild: boolean; active: boolean;
}

/**
 * One child's money, for information only. Given = the saved price of each unit still held (a correction
 * takes the newest units back); to get = what is missing at today's price. null = no ticked item concerns the child.
 */
export function amountOf(
  entries: readonly AmountEntry[],
  cells: readonly Pick<DistributionCell, "itemKey" | "missing">[],
  rows: readonly AmountRow[],
  classLevel: number,
): DistributionAmount | null {
  const rowOf = new Map(rows.map((r) => [String(r._id), r]));
  const ticked = new Map(
    rows.filter((r) => r.classLevel === classLevel && r.active && r.countForChild && r.itemKey).map((r) => [r.itemKey!, r]),
  );

  const held = new Map<string, AmountEntry[]>(); // one element per unit
  for (const e of entries) {
    const units = held.get(e.itemKey) ?? [];
    held.set(e.itemKey, units);
    for (let n = 0; n < e.qty; n++) units.push(e);
    if (e.qty < 0) units.splice(Math.max(0, units.length + e.qty));
  }

  const out: DistributionAmount = { givenCount: 0, givenTaka: 0, toGetCount: 0, toGetTaka: 0, noPriceCount: 0 };
  for (const [itemKey, units] of held) {
    for (const unit of units) {
      // No row saved (given before prices): today's tick decides, but never today's price.
      const counts = unit.priceRowId ? rowOf.get(String(unit.priceRowId))?.countForChild : ticked.has(itemKey);
      if (!counts) continue;
      out.givenCount++;
      if (unit.price == null) out.noPriceCount++;
      else out.givenTaka += unit.price;
    }
  }
  for (const cell of cells) {
    const row = ticked.get(cell.itemKey);
    if (!row || cell.missing <= 0) continue;
    out.toGetCount += cell.missing;
    if (row.price == null) out.noPriceCount += cell.missing;
    else out.toGetTaka += cell.missing * row.price;
  }
  return out.givenCount || out.toGetCount ? out : null;
}

/** null when no child has an amount. */
export function sumAmounts(amounts: readonly (DistributionAmount | null)[]): DistributionAmount | null {
  const some = amounts.filter((a): a is DistributionAmount => !!a);
  if (!some.length) return null;
  return some.reduce((a, b) => ({
    givenCount: a.givenCount + b.givenCount,
    givenTaka: a.givenTaka + b.givenTaka,
    toGetCount: a.toGetCount + b.toGetCount,
    toGetTaka: a.toGetTaka + b.toGetTaka,
    noPriceCount: a.noPriceCount + b.noPriceCount,
  }));
}
