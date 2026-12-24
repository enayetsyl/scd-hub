/**
 * Class-note auto-fill: what a session plan's header gives the class-note card. Pure.
 */
import { classToken } from "@scd/shared";

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
const latin = (s: string): string => s.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
// NFC: য় can be typed precomposed or as য + ়; both sides of every match are normalised.
const nfc = (s: string): string => s.normalize("NFC");
const re = (source: string, flags = "g"): RegExp => new RegExp(nfc(source), flags);

/** A number that is not the tail of a range ("১০–১৫") or of a longer number. */
const NUM = "(?<![0-9–—\\-.])([0-9]{1,3})";

/**
 * The homework's total minutes, only when the text clearly states a total; else null.
 *  - "মোট প্রায় ২৪ মিনিট" (one distinct total), or
 *  - "প্রায় ২৫ মিনিটের কাজ" when it is the only time the text mentions.
 */
export function parseHomeworkMinutes(text: string | null | undefined): number | null {
  if (!text) return null;
  const t = latin(nfc(text));
  const ok = (n: number): number | null => (n >= 1 && n <= 120 ? n : null);
  const totals = [...t.matchAll(re(`মোট\\s*(?:প্রায়\\s*)?([0-9]{1,3})\\s*মিনিট`))].map((m) => Number(m[1]));
  if (totals.length > 0) return new Set(totals).size === 1 ? ok(totals[0]) : null;
  if ([...t.matchAll(re("মিনিট|\\bmin(?:ute)?s?\\b", "gi"))].length !== 1) return null;
  const whole = re(`${NUM}\\s*মিনিটের\\s*কাজ`, "").exec(t);
  return whole ? ok(Number(whole[1])) : null;
}

/**
 * The homework topic for a plan, always a code from `catalog` (the active picker list) or null:
 * the footer tag as written → its number in the catalog's spelling (no tag: the chapter number)
 * → the class-subject's GEN topic.
 */
export function planTopicCode(input: {
  footerTag: string | null;
  chapter: string;
  subject: string;
  classLevel: number;
  catalog: ReadonlySet<string>;
}): string | null {
  const { footerTag, chapter, subject, classLevel, catalog } = input;
  const tag = footerTag ? /TOP-[A-Z0-9-]+/.exec(footerTag)?.[0] ?? null : null;
  if (tag && catalog.has(tag)) return tag;
  const raw = tag ? /-U?([0-9]+)$/.exec(tag)?.[1] : /^[0-9]+$/.exec(latin(chapter))?.[0];
  const token = classToken(classLevel);
  if (raw) {
    const code = `TOP-${subject}-${token}-${String(Number(raw)).padStart(2, "0")}`;
    if (catalog.has(code)) return code;
  }
  const gen = `TOP-${subject}-${token}-GEN`;
  return catalog.has(gen) ? gen : null;
}
