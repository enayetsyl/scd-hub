/**
 * GuardianResultsCard (owner 23 Dec 2026) — the guardian's Today shortcut to the published
 * exam results. Shown only when the selected child has at least one published result; own
 * cheap query → mounted beside the home QueryGate.
 */
import React from "react";
import { Pressable } from "react-native";
import { useQuery } from "urql";
import { GUARDIAN_RESULTS_AVAILABLE_QUERY } from "../graphql/operations";
import { Body, Card, Muted } from "./ui";
import { STR } from "../lib/labels";

export function GuardianResultsCard({ studentId, onOpen }: { studentId: string | null; onOpen: () => void }): React.ReactElement | null {
  const [q] = useQuery({
    query: GUARDIAN_RESULTS_AVAILABLE_QUERY,
    variables: { studentId: studentId ?? "" },
    pause: !studentId,
  });
  if (!q.data?.guardianResultsAvailable) return null;
  return (
    <Pressable onPress={onOpen} accessibilityRole="button" accessibilityLabel={STR.gpResults}>
      <Card>
        <Body style={{ fontWeight: "700" }}>{STR.gpResults}</Body>
        <Muted>{STR.gpResultsSub}</Muted>
      </Card>
    </Pressable>
  );
}
