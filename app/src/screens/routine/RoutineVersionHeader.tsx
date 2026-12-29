/** The header of one routine version: number, title, state badge, start day, note. */
import React from "react";
import { View } from "react-native";
import { Body, Muted, Card, Badge } from "../../components/ui";
import { STR, bnNum, dhakaDateKey } from "../../lib/labels";
import { space } from "../../theme/tokens";
import type { RoutineVersionHeadT } from "../../graphql/routineVersions";

function stateBadge(v: RoutineVersionHeadT): React.ReactElement {
  if (v.state === "LIVE") return <Badge text={STR.rvLive} tone="ok" />;
  if (v.state === "UPCOMING") return <Badge text={STR.rvUpcoming} tone="info" />;
  if (v.state === "SUPERSEDED") return <Badge text={STR.rvSuperseded} tone="muted" />;
  return <Badge text={STR.rvDraft} tone="warn" />;
}

export function RoutineVersionHeader({
  version,
  onPress,
}: {
  version: RoutineVersionHeadT;
  onPress?: () => void;
}): React.ReactElement {
  return (
    <Card onPress={onPress}>
      <View style={{ gap: space(1) }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: space(2) }}>
          <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 }}>
            {version.number != null ? <Muted>{STR.rvNumber.replace("{n}", bnNum(version.number))}</Muted> : null}
            <Body style={{ fontWeight: "700" }}>{version.title}</Body>
          </View>
          {stateBadge(version)}
        </View>
        <Muted>{STR.rvFrom.replace("{d}", bnNum(dhakaDateKey(version.effectiveFrom)))}</Muted>
        {version.note ? <Body>{version.note}</Body> : null}
      </View>
    </Card>
  );
}
