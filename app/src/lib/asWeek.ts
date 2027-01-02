/**
 * AL-8 (docs/prd-academic-loop-2027.md §4.1, §4.5): small pure helpers for the weekly-assignment suggestion screens.
 * Kept free of React so a server-side jest suite can import them (the app workspace has no test runner).
 */

const pad = (n: number) => String(n).padStart(2, "0");
export const ymdOf = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * The hand-in day of the week a teacher is working on: the Sunday after its Thursday. Monday to Thursday → this week's
 * (the draft is built on Wednesday and delivered on Thursday); Friday to Sunday → the coming week's. The server finds a
 * week by its due day, and answers with the real one when a holiday moved it off this Sunday.
 */
export function reviewWeekDueDay(today: Date = new Date()): string {
  const dow = today.getDay(); // 0 = Sunday
  const toThursday = dow >= 1 && dow <= 4 ? 4 - dow : (4 - dow + 7) % 7;
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + toThursday + 3);
  return ymdOf(d);
}
