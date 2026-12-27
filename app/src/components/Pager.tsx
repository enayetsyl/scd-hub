/**
 * Pager — "‹ Previous · Page 2 / 7 · Next ›", the class-notes pager made reusable.
 * Renders nothing when everything fits on one page.
 */
import React from "react";
import { View } from "react-native";
import { Button, Muted } from "./ui";
import { STR, bnNum } from "../lib/labels";
import { space } from "../theme/tokens";

export function Pager({
  page,
  pageSize,
  total,
  onPage,
  digits = (s) => s,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  /** Rewrites the page numbers (the fee screens use Latin digits). */
  digits?: (text: string) => string;
}): React.ReactElement | null {
  const pageCount = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  // D-#761: rows can shrink under the current page (the last item on it was removed,
  // delivered or resolved), so step back to the last real page instead of stranding the
  // reader on an empty one. Only when `total > 0`: while a new page loads, callers pass
  // `total ?? 0`, and clamping on that 0 would bounce every page change back to page 1.
  React.useEffect(() => {
    if (total > 0 && page > pageCount) onPage(pageCount);
  }, [total, page, pageCount, onPage]);
  if (pageCount <= 1) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space(3), marginVertical: space(2) }}>
      <Button title={`‹ ${STR.cnPagePrev}`} variant="secondary" disabled={page <= 1} onPress={() => onPage(Math.max(1, page - 1))} />
      <Muted>
        {STR.cnPage} {digits(bnNum(page))} / {digits(bnNum(pageCount))}
      </Muted>
      <Button
        title={`${STR.cnPageNext} ›`}
        variant="secondary"
        disabled={page >= pageCount}
        onPress={() => onPage(Math.min(pageCount, page + 1))}
      />
    </View>
  );
}
