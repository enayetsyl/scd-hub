/**
 * MissedClassCard (D-#1758) — one class period an absent child missed: the day, period and subject, the chapter and
 * session with its বিষয়বস্তু and objectives, or why no session was taught / that no class note was recorded. The
 * "no lesson chosen" line needs a reason, i.e. a teacher who was asked; a guardian sees the reason alone, and never a
 * teacher (D-#69). `children` goes under it (the guardian's homework and home guide).
 */
import React from "react";
import { View } from "react-native";
import type { MissedClassT } from "../graphql/operations";
import { Body, Muted, Card, Badge } from "./ui";
import { STR, bnNum, routineSubjectLabel, lessonNoneReasonLabel } from "../lib/labels";
import { space } from "../theme/tokens";
import { dayMonth } from "../screens/lessonprogress/lessonProgressUi";

export function MissedClassCard({
  row,
  audience,
  children,
}: {
  row: MissedClassT;
  audience: "staff" | "guardian";
  children?: React.ReactNode;
}): React.ReactElement {
  const head = [
    dayMonth(row.dateKey),
    row.periodNumber != null ? `${STR.gpPeriod} ${bnNum(row.periodNumber)}` : null,
    `${routineSubjectLabel(row.subject)}${row.groupNameBn ? ` (${row.groupNameBn})` : ""}`,
  ];
  return (
    <Card>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: space(2) }}>
        <Body style={{ fontWeight: "700", flex: 1 }}>{head.filter(Boolean).join(" · ")}</Body>
        {row.onLeave ? <Badge text={STR.mcOnLeave} tone="muted" /> : null}
      </View>
      {audience === "staff" && row.teacherName ? (
        <Muted>
          {STR.lpTeacher}: {row.teacherName}
        </Muted>
      ) : null}
      {row.state === "NO_NOTE" ? <Muted style={{ marginTop: space(1) }}>{STR.mcNoNote}</Muted> : null}
      {row.state === "NO_LESSON" && row.noneReason ? (
        <Muted style={{ marginTop: space(1) }}>
          {audience === "staff" ? `${STR.mcNoLesson} · ` : ""}
          {lessonNoneReasonLabel(row.noneReason)}
        </Muted>
      ) : null}
      {(row.sessions ?? []).map((s) => (
        <View key={`${s.chapter}.${s.sessionIndex}`} style={{ marginTop: space(2), gap: 2 }}>
          <Body style={{ fontWeight: "700" }}>
            {s.anchorWord} {bnNum(s.chapter ?? "")}
            {s.chapterTitle ? ` · ${s.chapterTitle}` : ""}
          </Body>
          <Body>
            {STR.lpSession} {bnNum(s.sessionIndex ?? 0)}/{bnNum(s.sessionOf ?? 0)} · {s.titleBn}
          </Body>
          {(
            [
              [STR.mcTopics, s.topics ?? []],
              [STR.mcObjectives, s.objectives ?? []],
            ] as const
          ).map(([label, lines]) =>
            lines.length > 0 ? (
              <View key={label}>
                <Muted>{label}:</Muted>
                {lines.map((line, i) => (
                  <Body key={i}>• {line}</Body>
                ))}
              </View>
            ) : null,
          )}
          {s.presentOtherDay ? <Badge text={STR.mcPresentOtherDay} tone="info" /> : null}
        </View>
      ))}
      {row.noteBn ? (
        <View style={{ marginTop: space(2) }}>
          <Muted>{STR.gpMissedTaught}:</Muted>
          <Body>{row.noteBn}</Body>
        </View>
      ) : null}
      {children}
    </Card>
  );
}
