/** A matching question as the child sees it: left items ১,২,৩ beside shuffled right items ক,খ,গ. */
import React from "react";
import { View } from "react-native";
import { matchingLayout } from "@scd/shared";
import { Body, Card } from "./ui";
import { space } from "../theme/tokens";
import type { QuestionPayload } from "../lib/question";

export function MatchingColumns({ payload, bare }: { payload: QuestionPayload; bare?: boolean }): React.ReactElement | null {
  if (payload.question_type !== "matching") return null;
  const layout = matchingLayout(payload.pairs, String(payload.qid ?? payload.question_text ?? ""));
  const rows = layout.left.map((l, i) => (
    <View key={i} style={{ flexDirection: "row", marginTop: 4 }}>
      <View style={{ flex: 1, paddingRight: space(2) }}>
        <Body>{l.label}. {l.text}</Body>
      </View>
      <View style={{ flex: 1 }}>
        <Body>{layout.right[i].label}. {layout.right[i].text}</Body>
      </View>
    </View>
  ));
  return bare ? <View>{rows}</View> : <Card>{rows}</Card>;
}

/** The answer key lines: "১ → গ (left text → right text)". */
export function matchingKeyLines(payload: QuestionPayload): string[] {
  return matchingLayout(payload.pairs, String(payload.qid ?? payload.question_text ?? "")).key.map(
    (k) => k.left + " → " + k.right + " (" + k.leftText + " → " + k.rightText + ")",
  );
}
