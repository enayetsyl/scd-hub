/** Pure helpers for showing scanned exam papers to guardians (D-#1749). No RN imports: jest reads this file. */

export interface PublishCardInput {
  resultsPublished: boolean;
  published: boolean;
  /** Papers the families would have after publishing now (already released + new). */
  readyCount: number;
  newCount: number;
}

export interface PublishCardView {
  /** The publish button: the first publish, "n new papers", or none (nothing to add). */
  publish: { kind: "FIRST" } | { kind: "NEW"; count: number } | null;
  /** Why the publish button is off; null when it can be pressed or is not shown. */
  blocked: "RESULTS" | "NOTHING" | null;
  canUnpublish: boolean;
}

export function publishCardView(s: PublishCardInput): PublishCardView {
  const publish: PublishCardView["publish"] = !s.published
    ? { kind: "FIRST" }
    : s.newCount > 0
      ? { kind: "NEW", count: s.newCount }
      : null;
  const blocked = !publish ? null : !s.resultsPublished ? "RESULTS" : s.readyCount === 0 ? "NOTHING" : null;
  return { publish, blocked, canUnpublish: s.published };
}

/** Replace every `{key}` of a label with the already formatted number. */
export function fillCounts(template: string, values: Record<string, string>): string {
  return Object.entries(values).reduce((text, [key, value]) => text.split(`{${key}}`).join(value), template);
}

/** One button per file of a paper; the page number is shown only when there is more than one. */
export function paperPageButtons(pages: ReadonlyArray<{ fileId: string }>): Array<{ fileId: string; page: number | null }> {
  return pages.map((p, i) => ({ fileId: p.fileId, page: pages.length > 1 ? i + 1 : null }));
}
