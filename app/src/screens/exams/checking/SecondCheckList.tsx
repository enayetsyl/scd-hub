/**
 * The 2nd-check queue: papers whose 1st check is back and whose 2nd check is not (all) given, with the planned
 * 1st / 2nd checker names. Tap "Give 2nd check" → Give out, round 2, paper filled in. Not given first, then longest held.
 */
import React, { useMemo, useState } from "react";
import { View } from "react-native";
import { useQuery } from "urql";
import type { ScriptBoardRowT } from "../../../graphql/examScriptBatches";
import { EXAM_ASSIGNMENTS_QUERY } from "../../../graphql/operations";
import { Badge, Body, Button, Card, Chip, Muted, Notice } from "../../../components/ui";
import { STR, bnNum } from "../../../lib/labels";
import { paperTitle } from "../../../lib/examChecking";
import {
  firstCheckers,
  plannedNames,
  sameCheckerClash,
  secondQueue,
  type SecondCounts,
  type SecondFilter,
  type SecondKind,
  type SecondRow,
} from "../../../lib/examChecksTab";
import { space } from "../../../theme/tokens";

const FILTERS: SecondFilter[] = ["open", "ng", "with", "wait1", "done", "all"];
const filterLabel = (f: SecondFilter): string => STR[`cktF_${f}` as keyof typeof STR] as string;

function statusText(x: SecondRow): string {
  const r2 = x.row.rounds.find((r) => r.round === 2);
  const k: SecondKind = x.kind;
  if (k === "part") return STR.cktSt_part.replace("{n}", bnNum(x.left));
  if (k === "with") {
    return STR.cktSt_with
      .replace("{done}", bnNum(r2?.saved ?? 0))
      .replace("{all}", bnNum(r2?.assigned ?? 0))
      .replace("{d}", bnNum(x.held));
  }
  return STR[`cktSt_${k}` as keyof typeof STR] as string;
}

const tone = (k: SecondKind): "ok" | "info" | "warn" | "muted" => (k === "done" ? "ok" : k === "ng" || k === "part" ? "info" : k === "with" ? "warn" : "muted");

export function SecondCheckList({
  examId,
  rows,
  counts,
  act,
  onGive,
}: {
  examId: string;
  rows: ScriptBoardRowT[];
  counts: SecondCounts;
  act: boolean;
  onGive: (paperId: string) => void;
}): React.ReactElement {
  const [filter, setFilter] = useState<SecondFilter>("open");
  const [dutiesQ] = useQuery({ query: EXAM_ASSIGNMENTS_QUERY, variables: { examId, paperId: null }, requestPolicy: "cache-and-network" });
  const duties = dutiesQ.data?.examAssignments ?? [];
  const queue = useMemo(() => secondQueue(rows, filter), [rows, filter]);

  return (
    <View style={{ gap: space(3) }}>
      <Muted>
        {STR.cktTopLine
          .replace("{done}", bnNum(counts.done))
          .replace("{all}", bnNum(counts.scripts))
          .replace("{with}", bnNum(counts.withTeachers))
          .replace("{ng}", bnNum(counts.notGiven))
          .replace("{off}", bnNum(counts.waitingOffice))
          .replace("{still}", bnNum(counts.still1st))}
      </Muted>
      <Muted>{STR.cktRule}</Muted>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
        {FILTERS.map((f) => (
          <Chip key={f} label={filterLabel(f)} selected={f === filter} onPress={() => setFilter(f)} />
        ))}
      </View>
      {queue.length === 0 ? (
        <Card>
          <Muted>{STR.cktNoRows}</Muted>
        </Card>
      ) : (
        queue.map((x) => {
          const pid = x.row.paperId;
          const first = firstCheckers(x.row);
          const planned2 = plannedNames(duties, pid, "RECHECKER");
          const clash = sameCheckerClash(duties, pid);
          const canGive = act && (x.kind === "ng" || x.kind === "part");
          return (
            <Card key={pid}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
                <View style={{ flexShrink: 1 }}>
                  <Body style={{ fontWeight: "700" }}>{paperTitle(x.row.className, x.row.subject)}</Body>
                  <Muted>{STR.cktScriptsN.replace("{n}", bnNum(x.row.students))}</Muted>
                </View>
                <Badge text={statusText(x)} tone={tone(x.kind)} />
              </View>
              <View style={{ marginTop: space(1) }}>
                <Muted>
                  {STR.cktCol1st}: {first.length ? first.join(", ") : "—"}
                </Muted>
                <Muted>
                  {STR.cktCol2nd}: {planned2.length ? planned2.join(", ") : STR.cktNobody}
                </Muted>
                {clash.length ? <Notice message={STR.cktSameClash.replace("{names}", clash.join(", "))} tone="danger" /> : null}
              </View>
              {canGive ? (
                <View style={{ marginTop: space(2), alignSelf: "flex-start" }}>
                  <Button title={STR.cktGive2nd} onPress={() => onGive(pid)} />
                </View>
              ) : null}
            </Card>
          );
        })
      )}
    </View>
  );
}
