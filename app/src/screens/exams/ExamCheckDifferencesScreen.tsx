/**
 * ExamCheckDifferencesScreen (MK-4) — "চেকের পার্থক্য": Office / Principal decide every ✗ of the
 * 2nd / 3rd checks of one paper. Per difference: the student, the question, the first-check number
 * and each check's number; tap one to keep it, or type another (whole or half). The decided figure
 * replaces that question's mark and the total is re-added; nothing changes until someone decides.
 * An "absent" difference asks whether the student sat the exam (the checker's marks then count) or
 * stays absent. A paper cannot be tabulated while one is open.
 *
 * One student per page (owner 22 Dec 2026): only the current student's differences show; when the last one
 * is decided that student drops out of "শুধু বাকি" and the next student appears. "সব" pages through all students.
 *
 * Needs `exam_results:assign`; the server is the gate.
 */
import React, { useMemo, useState } from "react";
import { View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import {
  DECIDE_EXAM_CHECK_DIFFERENCE,
  EXAM_CHECK_DIFFERENCES_QUERY,
  type CheckDifferenceT,
} from "../../graphql/examScriptBatches";
import { Badge, Body, Button, Card, Chip, Field, Loader, Muted, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthContext";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum } from "../../lib/labels";
import { cleanMarkText, isHalfMark, markNum } from "../../lib/markInput";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamCheckDifferences">;

const roundLabel = (r: number): string => (r === 1 ? STR.sbtRound1 : r === 2 ? STR.sbtRound2 : STR.sbtRound3);
const dKey = (d: CheckDifferenceT): string => `${d.studentId}:${d.key}`;

export default function ExamCheckDifferencesScreen({ route }: Props): React.ReactElement {
  const { paperId } = route.params;
  const { can } = useAuth();
  const canAssign = can("exam_results:assign");
  const [q, refetch] = useQuery({
    query: EXAM_CHECK_DIFFERENCES_QUERY,
    variables: { paperId },
    pause: !canAssign,
    requestPolicy: "cache-and-network",
  });
  const [, decide] = useMutation(DECIDE_EXAM_CHECK_DIFFERENCE);

  const [openOnly, setOpenOnly] = useState(true);
  const [other, setOther] = useState<Record<string, string>>({});
  const [note, setNote] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pos, setPos] = useState(0);

  const all = q.data?.examCheckDifferences ?? [];
  // Group by student, keeping the server's order; one student is shown at a time.
  const students = useMemo(() => {
    const src = openOnly ? all.filter((d) => d.open) : all;
    const map = new Map<string, CheckDifferenceT[]>();
    for (const d of src) map.set(d.studentId, [...(map.get(d.studentId) ?? []), d]);
    return [...map.values()];
  }, [all, openOnly]);
  const at = Math.min(pos, Math.max(0, students.length - 1));
  const list = students[at] ?? [];
  const head = list[0];
  const openHere = list.filter((d) => d.open).length;

  async function onDecide(d: CheckDifferenceT, vars: { mark?: number; present?: boolean; dismiss?: boolean }): Promise<void> {
    setError(null); setOk(null);
    if (vars.mark !== undefined && (!isHalfMark(vars.mark) || vars.mark < 0)) return setError(STR.mkWhole);
    if (vars.mark !== undefined && d.maxMarks !== null && vars.mark > d.maxMarks) {
      return setError(`${STR.mkOverMax} (${bnNum(d.maxMarks)})`);
    }
    if (vars.dismiss && !(note[dKey(d)] ?? "").trim()) return setError(STR.dfDismissNote);
    setBusy(true);
    const res = await decide({
      paperId,
      studentId: d.studentId,
      key: d.key,
      mark: vars.mark ?? null,
      present: vars.present ?? null,
      dismiss: vars.dismiss ?? null,
      note: (note[dKey(d)] ?? "").trim() || null,
    });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setOk(STR.dfDecided);
    refetch({ requestPolicy: "network-only" });
  }

  if (!canAssign) {
    return (
      <Screen>
        <Notice message={STR.noPermission} tone="danger" />
      </Screen>
    );
  }
  if (q.fetching && !q.data) {
    return (
      <Screen>
        <Loader label={STR.loading} />
      </Screen>
    );
  }

  return (
    <Screen scroll>
      <Muted>{STR.dfIntro}</Muted>
      {ok ? <Notice message={ok} tone="ok" /> : null}
      {error ? <Notice message={error} tone="danger" /> : null}
      {q.error ? <Notice message={friendlyError(q.error)} tone="danger" /> : null}

      <View style={{ flexDirection: "row", gap: space(2) }}>
        <Chip label={STR.dfOpenOnly} selected={openOnly} onPress={() => { setOpenOnly(true); setPos(0); }} />
        <Chip label={STR.dfAll} selected={!openOnly} onPress={() => { setOpenOnly(false); setPos(0); }} />
      </View>

      {head ? (
        <Card>
          <Body style={{ fontWeight: "700" }}>{head.name}</Body>
          <Muted>
            {head.schoolId} · {STR.dfStudent} {bnNum(at + 1)} / {bnNum(students.length)} · {STR.dfOpenHere}: {bnNum(openHere)}
          </Muted>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
            <Button title={STR.dfPrevStudent} variant="secondary" onPress={() => { setOk(null); setPos(at - 1); }} disabled={busy || at === 0} />
            <Button
              title={STR.dfNextStudent}
              variant="secondary"
              onPress={() => { setOk(null); setPos(at + 1); }}
              disabled={busy || at >= students.length - 1}
            />
          </View>
        </Card>
      ) : null}

      {list.length === 0 ? (
        <Card>
          <Muted>{STR.dfNone}</Muted>
        </Card>
      ) : (
        list.map((d) => {
          const k = dKey(d);
          const absentQ = d.key === "__absent";
          return (
            <Card key={k}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
                <View style={{ flexShrink: 1 }}>
                  <Body style={{ fontWeight: "700" }}>
                    {d.key === "__total" ? STR.ckTotalBox : d.label}
                    {d.maxMarks !== null ? ` (${bnNum(d.maxMarks)})` : ""}
                  </Body>
                </View>
                <Badge text={d.open ? STR.dfOpen : STR.dfDecided} tone={d.open ? "warn" : "ok"} />
              </View>

              {absentQ ? (
                <Muted style={{ marginTop: space(1) }}>{STR.dfAbsentQ}</Muted>
              ) : (
                <View style={{ marginTop: space(1) }}>
                  <Muted>
                    {STR.dfFirst}: {d.firstMark === null ? "—" : bnNum(d.firstMark)}
                    {d.standingMark !== null && d.standingMark !== d.firstMark ? ` · ${STR.dfStanding}: ${bnNum(d.standingMark)}` : ""}
                    {d.checks.map((c) => ` · ${roundLabel(c.round)}: ✗ ${c.mark === null ? "—" : bnNum(c.mark)}`).join("")}
                    {d.agreeRounds.map((r) => ` · ${roundLabel(r)}: ✓ ${STR.dfAgree}`).join("")}
                  </Muted>
                  {!d.open && d.dismissed ? <Muted>{STR.dfDismissed}</Muted> : null}
                  {!d.open && !d.dismissed && d.decidedMark !== null ? (
                    <Muted>
                      {STR.dfDecided}: {bnNum(d.decidedMark)}
                    </Muted>
                  ) : null}
                </View>
              )}
              {!d.open && absentQ ? (
                <Muted>{d.dismissed ? STR.dfDismissed : d.keptAbsent ? STR.dfKeptAbsent : STR.dfCheckerMarks}</Muted>
              ) : null}

              {d.open ? (
                <View style={{ marginTop: space(2) }}>
                  {absentQ ? (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
                      <Button title={STR.dfSat} onPress={() => onDecide(d, { present: true })} loading={busy} disabled={busy} />
                      <Button title={STR.dfKeepAbsent} variant="secondary" onPress={() => onDecide(d, { present: false })} disabled={busy} />
                    </View>
                  ) : (
                    <>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
                        {d.standingMark !== null ? (
                          <Button
                            title={`${STR.dfPickThis}: ${bnNum(d.standingMark)} (${d.standingMark === d.firstMark ? STR.dfFirst : STR.dfStanding})`}
                            variant="secondary"
                            onPress={() => onDecide(d, { mark: d.standingMark as number })}
                            disabled={busy}
                          />
                        ) : null}
                        {d.checks.map((c) =>
                          c.mark === null ? null : (
                            <Button
                              key={c.round}
                              title={`${STR.dfPickThis}: ${bnNum(c.mark)} (${roundLabel(c.round)})`}
                              variant="secondary"
                              onPress={() => onDecide(d, { mark: c.mark as number })}
                              disabled={busy}
                            />
                          ),
                        )}
                      </View>
                      <Field
                        label={STR.dfOther}
                        value={other[k] ?? ""}
                        onChangeText={(v) => setOther((p) => ({ ...p, [k]: cleanMarkText(v) }))}
                        keyboardType="decimal-pad"
                      />
                      <Button
                        title={STR.dfDecideNow}
                        onPress={() => onDecide(d, { mark: markNum(other[k] ?? "") })}
                        disabled={busy || !(other[k] ?? "").trim()}
                      />
                    </>
                  )}
                  <Field
                    label={STR.dfNote}
                    value={note[k] ?? ""}
                    onChangeText={(v) => setNote((p) => ({ ...p, [k]: v }))}
                  />
                  <View style={{ marginTop: space(1), alignSelf: "flex-start" }}>
                    <Button title={STR.dfDismiss} variant="ghost" onPress={() => onDecide(d, { dismiss: true })} disabled={busy} />
                  </View>
                </View>
              ) : null}
            </Card>
          );
        })
      )}
    </Screen>
  );
}
