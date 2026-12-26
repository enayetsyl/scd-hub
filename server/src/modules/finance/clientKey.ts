/**
 * The client key: the app makes one per filled form and sends it with the create. A send repeated
 * after a lost connection carries the same key and gets the row already saved. Older apps send none.
 */
export function cleanClientKey(key: string | null | undefined): string | null {
  const k = (key ?? "").trim();
  return k && k.length <= 100 ? k : null;
}
