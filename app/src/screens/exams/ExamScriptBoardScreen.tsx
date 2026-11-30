/**
 * ExamScriptBoardScreen (MK-5) — "খাতা দেখার অবস্থা": the Office board of an exam. One row per
 * class-subject paper with, per check round, how many students' scripts are given / accepted /
 * saved / handed in / back, who is not yet given out, the open differences, the script-count
 * balance and whether the paper can be tabulated. One query (`examScriptBoard`) fills the page.
 *
 * Needs `exam_results:assign` or `exam_results:settings` (the server is the gate). A row opens the
 * paper's খাতা বণ্টন screen (batch list, "খাতা দিন", the differences list).
 */
import React, { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useQuery } from "urql";
import { CURRENT_EXAM_ID_QUERY, EXAMS_QUERY } from "../../graphql/operations";
import { EXAM_SCRIPT_BOARD_QUERY, type ScriptBoardRowT } from "../../graphql/examScriptBatches";
import { Badge, Body, Button, Card, Chip, Divider, Loader, Muted, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthContext";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum, examTermLabel, routineSubjectLabel } from "../../lib/labels";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamScriptBoard">;

const roundLabel = (r: number): string => (r === 1 ? STR.sbtRound1 : r === 2 ? STR.sbtRound2 : STR.sbtRound3);

export default function ExamScriptBoardScreen({ route, navigation }: Props): React.ReactElement {
  const { can } = useAuth();
  const allowed = can("exam_results:assign") || can("exam_results:settings");

  const [examsQ] = useQuery({ query: EXAMS_QUERY, variables: { academicYearId: null } });
  const exams = examsQ.data?.exams ?? [];
  const [curQ] = useQuery({ query: CURRENT_EXAM_ID_QUERY });
  const [selectedExam, setSelectedExam] = useState<string | null>(null);
  const examId = selectedExam ?? route.params?.examId ?? curQ.data?.currentExamId ?? exams[0]?.id ?? null;

  const [boardQ] = useQuery({
    query: EXAM_SCRIPT_BOARD_QUERY,
    variables: { examId: examId ?? "" },
    pause: !examId || !allowed,
    requestPolicy: "cache-and-network",
  });
  const rows = boardQ.data?.examScriptBoard ?? [];

  const [classFilter, setClassFilter] = useState<string | null>(null);
  const [subjectFilter, setSubjectFilter] = useState<string | null>(null);
  const [workLeftOnly, setWorkLeftOnly] = useState(false);

  const classes = useMemo(() => {
    const m = new Map<string, { id: string; name: string; level: number }>();
    for (const r of rows) if (!m.has(r.classId)) m.set(r.classId, { id: r.classId, name: r.className ?? "—", level: r.classLevel ?? 99 });
    return [...m.values()].sort((a, b) => a.level - b.level);
  }, [rows]);
  const subjects = useMemo(() => [...new Set(rows.map((r) => r.subject))].sort(), [rows]);

  const shown = rows.filter(
    (r) => (!classFilter || r.classId === classFilter) && (!subjectFilter || r.subject === subjectFilter) && (!workLeftOnly || r.workLeft),
  );

  if (!allowed) {
    return (
      <Screen>
        <Notice message={STR.noPermission} tone="danger" />
      </Screen>
    );
  }
  if ((examsQ.fetching && !examsQ.data) || (boardQ.fetching && !boardQ.data)) {
    return (
      <Screen>
        <Loader label={STR.loading} />
      </Screen>
    );
  }

  return (
    <Screen scroll>
      {boardQ.error ? <Notice message={friendlyError(boardQ.error)} tone="danger" /> : null}
      <Muted>{STR.sbdIntro}</Muted>

      {exams.length > 1 ? (
        <Card>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
            {exams.map((e) => (
              <Chip
                key={e.id}
                label={`${e.name} · ${examTermLabel(e.term)}`}
                selected={e.id === examId}
                onPress={() => { setSelectedExam(e.id); setClassFilter(null); setSubjectFilter(null); }}
              />
            ))}
          </View>
        </Card>
      ) : null}

      <Card>
        <Body style={{ fontWeight: "700" }}>{STR.sbdFilterClass}</Body>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
          <Chip label={STR.sbdAll} selected={classFilter === null} onPress={() => setClassFilter(null)} />
          {classes.map((c) => (
            <Chip key={c.id} label={c.name} selected={classFilter === c.id} onPress={() => setClassFilter(c.id)} />
          ))}
        </View>
        <Body style={{ fontWeight: "700", marginTop: space(3) }}>{STR.sbdFilterSubject}</Body>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
          <Chip label={STR.sbdAll} selected={subjectFilter === null} onPress={() => setSubjectFilter(null)} />
          {subjects.map((s) => (
            <Chip key={s} label={routineSubjectLabel(s)} selected={subjectFilter === s} onPress={() => setSubjectFilter(s)} />
          ))}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(3) }}>
          <Chip label={STR.sbdWorkLeft} selected={workLeftOnly} onPress={() => setWorkLeftOnly((v) => !v)} />
        </View>
      </Card>

      {rows.length === 0 ? (
        <Muted>{STR.sbdNone}</Muted>
      ) : shown.length === 0 ? (
        <Muted>{STR.sbdNoMatch}</Muted>
      ) : (
        <>
          <Muted>{bnNum(shown.length)}{STR.sbdCount}</Muted>
          {shown.map((r) => (
            <BoardCard
              key={r.paperId}
              row={r}
              onOpen={() =>
                navigation.navigate("ExamScriptBatches", { examId: examId ?? undefined, paperId: r.paperId, round: r.nextRound ?? undefined })
              }
            />
          ))}
        </>
      )}
    </Screen>
  );
}

function BoardCard({ row, onOpen }: { row: ScriptBoardRowT; onOpen: () => void }): React.ReactElement {
  const title = `${row.className ?? "—"} · ${routineSubjectLabel(row.subject, row.classLevel)}`;
  // Round 3 is "on request": show it only once Office has opened it.
  const rounds = row.rounds.filter((r) => r.round < 3 || r.assigned > 0);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onOpen}>
      <Card>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
          <Body style={{ flexShrink: 1, fontWeight: "700" }}>{title}</Body>
          {row.tabulated ? (
            <Badge text={STR.sbdTabulated} tone="muted" />
          ) : row.readyToTabulate ? (
            <Badge text={STR.sbdReady} tone="ok" />
          ) : null}
        </View>
        <Muted>{bnNum(row.students)} {STR.sbdStudents}</Muted>

        {rounds.map((r, i) => (
          <View key={r.round}>
            {i > 0 ? <Divider /> : null}
            <View style={{ marginTop: space(2) }}>
              <Body style={{ fontWeight: "600" }}>{roundLabel(r.round)}</Body>
              <Muted>
                {STR.sbdAssigned} {bnNum(r.assigned)} · {STR.sbdAccepted} {bnNum(r.accepted)} · {STR.sbdSaved} {bnNum(r.saved)} ·{" "}
                {STR.sbdHandedIn} {bnNum(r.handedIn)} · {STR.sbdBack} {bnNum(r.scriptsBack)}
              </Muted>
              {r.notGivenOut > 0 && !row.tabulated ? (
                <Muted>{STR.sbdNotGiven}: {bnNum(r.notGivenOut)}</Muted>
              ) : null}
            </View>
          </View>
        ))}

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(3) }}>
          {row.openDifferences > 0 ? <Badge text={`${bnNum(row.openDifferences)} ${STR.sbdDiffs}`} tone="warn" /> : null}
          <Badge text={row.custodyOk ? STR.sbdCustodyOk : STR.sbdCustodyBad} tone={row.custodyOk ? "ok" : "danger"} />
        </View>

        <View style={{ marginTop: space(3), alignSelf: "flex-start" }}>
          <Button title={row.nextRound ? STR.sbdGive : STR.sbdOpen} variant="secondary" onPress={onOpen} />
        </View>
      </Card>
    </Pressable>
  );
}
