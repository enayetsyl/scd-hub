/**
 * Mark-box input helpers (owner ruling 30 Nov 2026: a mark may be a whole or a HALF mark — any
 * multiple of 0.5, even when the question's maximum is a whole number).
 *
 * `cleanMarkText` keeps what a person may type into a mark box: Bangla or Latin digits and one
 * decimal point ("." or the Bangla "।"/"," typed by mistake), shown back in Latin digits so the
 * value can be parsed. `markNum` parses it (NaN when empty or not a number).
 */
const BN = "০১২৩৪৫৬৭৮৯";

/** Bangla digits → Latin, "," / "।" → ".", everything else but digits and ONE "." dropped. */
export function cleanMarkText(text: string): string {
  const latin = text
    .replace(/[০-৯]/g, (d) => String(BN.indexOf(d)))
    .replace(/[,।]/g, ".")
    .replace(/[^0-9.]/g, "");
  const i = latin.indexOf(".");
  return i < 0 ? latin : latin.slice(0, i + 1) + latin.slice(i + 1).replace(/\./g, "");
}

/** The number in a mark box; NaN when empty or not a number. */
export function markNum(text: string): number {
  const t = cleanMarkText(text.trim());
  if (!t || t === ".") return NaN;
  return Number(t);
}

/** A whole or half mark: a multiple of 0.5. */
export const isHalfMark = (n: number): boolean => Number.isFinite(n) && Number.isInteger(n * 2);
