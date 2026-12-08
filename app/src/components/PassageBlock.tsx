/**
 * PassageBlock — the passage (stimulus) a question is built on, shown above the question text
 * in the review screens so a reviewer can check a "depends on the passage" question.
 * Renders nothing when the question has no passage.
 */
import React from "react";
import { View } from "react-native";
import { Body, Muted } from "./ui";
import { STR } from "../lib/labels";
import { useColors } from "../theme";
import { radius, space } from "../theme/tokens";

export function PassageBlock({ title, text }: { title?: string | null; text?: string | null }) {
  const colors = useColors();
  if (!text) return null;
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
      <Body>{text}</Body>
    </View>
  );
}
