/**
 * The saved question sheet a homework edit form is filled from. Saving the homework returns only the HomeworkItem, so
 * a cached MasteryPaper stays as it was before the save: the sheet is always read from the server, never the cache.
 *
 * PURE module (no React / React Native import) so the server suite can unit-test it.
 */
import type { Client, CombinedError } from "urql";

export interface SheetAnswer<T> {
  /** Absent when the read failed: there is no fallback to an older copy. */
  detail?: T;
  error?: CombinedError | Error;
}

export async function readSheet<T>(client: Client, query: Parameters<Client["query"]>[0], paperId: string): Promise<SheetAnswer<T>> {
  const res = await client.query(query, { paperId }, { requestPolicy: "network-only" }).toPromise();
  const detail = (res.data as { masteryPaper?: (T & { paper?: unknown }) | null } | undefined)?.masteryPaper;
  if (res.error || !detail?.paper) return { error: res.error ?? new Error("sheet not found") };
  return { detail };
}

/** The server refused the caller (`FORBIDDEN`), as opposed to failing: by the error's code, never its text. */
export function isRefusal(error: CombinedError | Error | undefined): boolean {
  const e = error as Partial<CombinedError> | undefined;
  return !e?.networkError && (e?.graphQLErrors?.some((g) => g.extensions?.code === "FORBIDDEN") ?? false);
}

export type FormGate =
  | { show: "loader" }
  | { show: "error"; of: "setting" | "sheet"; error: CombinedError | Error }
  /** `picker: false` = the saved sheet is not the caller's to read: no question picker, and no sheet is sent. */
  | { show: "form"; picker: boolean };

/**
 * What the declare/edit form may draw. It waits for the school's switch setting (a form drawn without it would save
 * a description and leave the old printed line), then for the saved sheet. A refusal is not a failure: editing the
 * homework does not need the right to read either, so the form is drawn without what was refused.
 */
export function homeworkFormGate(
  setting: { data?: unknown; error?: CombinedError; fetching: boolean },
  needsSheet: boolean,
  sheet: SheetAnswer<unknown> | null,
): FormGate {
  // A server failure answers `data: null` or `{ masteryPolicy: null }`: neither says the switch is off.
  const policy = (setting.data as { masteryPolicy?: unknown } | null | undefined)?.masteryPolicy;
  if (!policy && !isRefusal(setting.error)) {
    return setting.error && !setting.fetching ? { show: "error", of: "setting", error: setting.error } : { show: "loader" };
  }
  if (!needsSheet || sheet?.detail) return { show: "form", picker: true };
  if (!sheet) return { show: "loader" };
  return isRefusal(sheet.error) ? { show: "form", picker: false } : { show: "error", of: "sheet", error: sheet.error! };
}
