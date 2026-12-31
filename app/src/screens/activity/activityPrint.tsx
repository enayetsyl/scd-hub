/**
 * Print-size choice shared by the activity corner and the morning batch: A5 (two sheets a
 * page) or full A4, and the print run's PDF path for that choice.
 */
import React from "react";
import { Chip, ChipRow } from "../../components/ui";
import { STR } from "../../lib/labels";

export type ActivityPrintSize = "a5" | "a4";

export const activityPrintPath = (runId: string, size: ActivityPrintSize): string =>
  `/files/activity-print?runId=${encodeURIComponent(runId)}&size=${size}`;

export function ActivitySizeChips({ size, onChange }: { size: ActivityPrintSize; onChange: (s: ActivityPrintSize) => void }): React.ReactElement {
  return (
    <ChipRow>
      <Chip label={STR.actSizeA5} selected={size === "a5"} onPress={() => onChange("a5")} />
      <Chip label={STR.actSizeA4} selected={size === "a4"} onPress={() => onChange("a4")} />
    </ChipRow>
  );
}
