/**
 * Pieces shared by the tabs of the Exam centre: the room heading and the two status badges.
 */
import React from "react";
import { View } from "react-native";
import { Badge, Body, Muted } from "../../../components/ui";
import type { CentreRoomT } from "../../../graphql/examCentre";
import { papersState, scriptsState, timeSpan } from "../../../lib/examCentre";
import { STR, bnNum } from "../../../lib/labels";
import { space } from "../../../theme/tokens";

export const fill = (s: string, vars: Record<string, string | number>): string =>
  Object.entries(vars).reduce((acc, [k, v]) => acc.replace(`{${k}}`, String(v)), s);

/** "কক্ষ ৩ · হলরুম" with the time and the papers sat in it. */
export function RoomHead({ room }: { room: CentreRoomT }): React.ReactElement {
  const time = timeSpan(room);
  return (
    <View style={{ gap: 2 }}>
      <Body style={{ fontWeight: "700" }}>
        {fill(STR.xcRoom, { n: bnNum(room.roomNo) })}
        {room.roomTitle ? ` · ${room.roomTitle}` : ""}
      </Body>
      <Muted>{[time ? bnNum(time) : "", room.papers.map((p) => `${p.label} ×${bnNum(p.count)}`).join(" · ")].filter(Boolean).join(" · ")}</Muted>
    </View>
  );
}

export function PapersBadge({ room }: { room: CentreRoomT }): React.ReactElement {
  const st = papersState(room);
  if (st.kind === "none") return <Badge text={STR.xcQpNone} tone="muted" />;
  if (st.kind === "ok") return <Badge text={STR.xcQpOk} tone="ok" />;
  return <Badge text={fill(st.kind === "extra" ? STR.xcQpExtra : STR.xcQpShort, { n: bnNum(st.n) })} tone="warn" />;
}

export function ScriptsBadge({ room }: { room: CentreRoomT }): React.ReactElement {
  const st = scriptsState(room);
  switch (st.kind) {
    case "none":
      return <Badge text={STR.xcScNone} tone="muted" />;
    case "waiting":
      return <Badge text={st.n === 0 ? STR.xcScWaiting : fill(st.n < 0 ? STR.xcScShort : STR.xcScExtra, { n: bnNum(Math.abs(st.n)) })} tone={st.n === 0 ? "info" : "warn"} />;
    case "done":
      return <Badge text={STR.xcScDone} tone="ok" />;
    case "short":
      return <Badge text={fill(STR.xcScShort, { n: bnNum(st.n) })} tone="warn" />;
    case "extra":
      return <Badge text={fill(STR.xcScExtra, { n: bnNum(st.n) })} tone="warn" />;
    default:
      return <Badge text={STR.xcScDisputed} tone="danger" />;
  }
}

export function BadgeRow({ children }: { children: React.ReactNode }): React.ReactElement {
  return <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(1) }}>{children}</View>;
}
