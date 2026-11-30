/**
 * MyExamDutyScreen (D-#1660) — "আমার পরীক্ষার ডিউটি": the caller's own upcoming exam duties,
 * grouped by day (date, time, class, room). Opened from the sidebar, the Today card and
 * the notification a teacher gets when a duty is given, changed or taken off.
 */
import React from "react";
import { RefreshControl, View } from "react-native";
import { useQuery } from "urql";
import { MY_EXAM_DUTIES, type MyExamDutyT } from "../../graphql/examDuty";
import { MY_EXAM_ENVELOPE_STATUS, MY_EXAM_SEAT_DUTIES } from "../../graphql/examSeatPlan";
import { EnvelopeRoomTeacher } from "../exams/ExamEnvelopeParts";
import { useTodayKey } from "../../lib/useTodayKey";
import { Body, Card, EmptyState, Muted, Screen } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { usePullRefresh } from "../../lib/useRefresh";
import { STR, bnNum, fullDateLabel, routineSubjectLabel } from "../../lib/labels";
import { qxRange } from "../../lib/quranExam";
import { space, typeScale } from "../../theme/tokens";

export function dutyWhen(d: Pick<MyExamDutyT, "kind" | "start" | "end">): string {
  const kind = d.kind === "ORAL" ? STR.exrOral : STR.exrWritten;
  return `${kind} · ${d.start && d.end ? qxRange(d.start, d.end) : STR.exrClassTime}`;
}

export function dutyWhere(d: Pick<MyExamDutyT, "classLabelBn" | "room">): string {
  return d.room ? `${d.classLabelBn} · ${STR.edRoomPrefix.replace("{room}", d.room)}` : d.classLabelBn;
}

export default function MyExamDutyScreen(): React.ReactElement {
  const [q, reexec] = useQuery({ query: MY_EXAM_DUTIES });
  const refresh = usePullRefresh(q.fetching, () => {
    reexec({ requestPolicy: "network-only" });
    sreexec({ requestPolicy: "network-only" });
    eexec({ requestPolicy: "network-only" });
  });
  // EF-1: rooms I invigilate and support days, from PUBLISHED seat plans only.
  const [sq, sreexec] = useQuery({ query: MY_EXAM_SEAT_DUTIES });
  // "খাম দিন": the envelope of each room I invigilate (accept it, then hand the scripts in).
  // The Office gives the envelope from its own phone: always revalidate, and re-read every 30 s while open.
  const [eq, eexec] = useQuery({ query: MY_EXAM_ENVELOPE_STATUS, requestPolicy: "cache-and-network" });
  React.useEffect(() => {
    const t = setInterval(() => eexec({ requestPolicy: "network-only" }), 30000);
    return () => clearInterval(t);
  }, [eexec]);
  const today = useTodayKey();
  const envelopes = eq.data?.myExamEnvelopeStatus ?? [];
  const rows = q.data?.mySittingDuties ?? [];
  const seatRows = sq.data?.myExamSeatDuties ?? [];
  const days = [...new Set([...rows.map((r) => r.dateKey), ...seatRows.map((r) => r.dateKey)])].sort();

  return (
    <Screen scroll refreshControl={<RefreshControl refreshing={refresh.refreshing} onRefresh={refresh.onRefresh} />}>
      <QueryGate result={q} onRetry={() => reexec({ requestPolicy: "network-only" })}>
        {rows.length === 0 && seatRows.length === 0 ? (
          <EmptyState message={STR.edMyEmpty} />
        ) : (
          <View style={{ gap: space(3) }}>
            <Muted>{STR.edHint}</Muted>
            {days.map((day) => (
              <Card key={day}>
                <Body style={{ ...typeScale.bodyStrong }}>{fullDateLabel(day)}</Body>
                <View style={{ gap: space(2), marginTop: space(2) }}>
                  {rows
                    .filter((r) => r.dateKey === day)
                    .map((r) => (
                      <View key={r.id} style={{ gap: 2 }}>
                        <Body style={{ ...typeScale.bodyStrong }}>{routineSubjectLabel(r.subject)}</Body>
                        <Muted>{dutyWhen(r)}</Muted>
                        <Muted>{dutyWhere(r)}</Muted>
                      </View>
                    ))}
                  {seatRows.some((r) => r.dateKey === day) ? (
                    <View style={{ gap: 2 }}>
                      <Body style={{ ...typeScale.bodyStrong }}>{STR.espMyRoomsTitle}</Body>
                      {seatRows
                        .filter((r) => r.dateKey === day)
                        .map((r) => {
                          const env = r.kind === "ROOM" ? envelopes.find((e) => e.planId === r.planId && e.roomNo === r.roomNo) : undefined;
                          return (
                            <View key={`${r.planId}|${r.kind}|${r.roomNo}`} style={{ gap: 2 }}>
                              <Muted>
                                {r.kind === "ROOM"
                                  ? `${STR.espMyRoomLine.replace("{no}", bnNum(r.roomNo)).replace("{n}", bnNum(r.studentCount))}${r.roomTitle ? ` — ${r.roomTitle}` : ""}`
                                  : r.kind === "SUPPORT_BOYS"
                                    ? STR.espMySupportBoys
                                    : STR.espMySupportGirls}
                              </Muted>
                              {env && (env.envelope || env.dateKey <= today) ? (
                                <EnvelopeRoomTeacher room={env} onChanged={() => eexec({ requestPolicy: "network-only" })} />
                              ) : null}
                            </View>
                          );
                        })}
                    </View>
                  ) : null}
                </View>
              </Card>
            ))}
          </View>
        )}
      </QueryGate>
    </Screen>
  );
}
