/**
 * PassageBlock — the passage (stimulus) a question is built on, shown above the question text
 * in the review screens so a reviewer can check a "depends on the passage" question, and in the question
 * sets above the first question that uses it. Line breaks are kept; a "| a | b |" table shows as a table.
 * Renders nothing when the question has no passage. With `problem` (question sets, bank) it says so when the
 * passage cannot be found, or when it has pictures the app cannot show.
 */
import React from "react";
import { View } from "react-native";
import { splitPassageText } from "@scd/shared";
import { Body, Muted, Notice } from "./ui";
import Markdown from "./Markdown";
import { STR, bnNum } from "../lib/labels";
import { useColors } from "../theme";
import { radius, space } from "../theme/tokens";

/** The table as the Markdown component reads it (first row as the header). */
function tableSource(rows: string[][]): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(rows[0] ?? []), line((rows[0] ?? []).map(() => "---")), ...rows.slice(1).map(line)].join("\n");
}

export function PassageBlock({ title, text, problem, place }: {
  title?: string | null;
  text?: string | null;
  problem?: string | null;
  /** Question sets only (`passagePlace`): null = nothing here; `seeNo` = a line back to the passage above that question. */
  place?: { seeNo: number | null } | null;
}) {
  const colors = useColors();
  if (place === null) return null;
  if (place?.seeNo && text) return <Muted>{STR.qPassageSee.replace("{n}", bnNum(place.seeNo))}</Muted>;
  if (!text && problem !== "PICTURES") return problem ? <Notice tone="danger" message={STR.qPassageMissing} /> : null;
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius.sm,
        padding: space(1.5),
        marginVertical: space(1),
        alignSelf: "stretch",
      }}
    >
      <Muted>{STR.qPassageLabel}</Muted>
      {title ? <Body style={{ fontWeight: "700" }}>{title}</Body> : null}
      {splitPassageText(text ?? "").map((seg, i) =>
        seg.kind === "table" ? <Markdown key={i} source={tableSource(seg.rows)} /> : <Body key={i}>{seg.text}</Body>,
      )}
      {problem ? <Notice tone="warn" message={STR.qPassagePictures} /> : null}
    </View>
  );
}
