/**
 * MyExamScriptBatchesScreen (MK-2) — "আমার খাতা": the teacher's own bundles of scripts. A bundle that
 * was just given shows how many were handed over and asks the teacher to COUNT and accept (the second
 * signature of the custody chain; a different count is kept beside the issued one and Office is told).
 * An accepted first-check bundle opens the per-question marking screen (MK-3), a 2nd/3rd-check
 * bundle the tick/cross screen (MK-4); a submitted one shows where the scripts return stands.
 *
 * Needs `exam_custody:acknowledge`; the list is the caller's own — the server forces the user id.
 */
import React, { useState } from "react";
import { View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import {
  ACCEPT_EXAM_SCRIPT_BATCH,
  MY_EXAM_SCRIPT_BATCHES_QUERY,
  type ScriptBatchT,
} from "../../graphql/examScriptBatches";
import { Badge, Body, Button, Card, Field, Loader, Muted, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthContext";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum, isoDateTimeLabel, routineSubjectLabel } from "../../lib/labels";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";
import { scriptBatchStatusLabel } from "./ExamScriptBatchesScreen";

type Props = NativeStackScreenProps<ExamsStackParamList, "MyExamScriptBatches">;

const roundLabel = (r: number): string => (r === 1 ? STR.sbtRound1 : r === 2 ? STR.sbtRound2 : STR.sbtRound3);

export default function MyExamScriptBatchesScreen({ navigation }: Props): React.ReactElement {
  const { can } = useAuth();
  const canAccept = can("exam_custody:acknowledge");
  const [q, refetch] = useQuery({
    query: MY_EXAM_SCRIPT_BATCHES_QUERY,
    pause: !canAccept,
    requestPolicy: "cache-and-network",
  });
  const [, accept] = useMutation(ACCEPT_EXAM_SCRIPT_BATCH);

  const [openId, setOpenId] = useState<string | null>(null);
  const [count, setCount] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const batches = q.data?.myExamScriptBatches ?? [];

  async function onAccept(b: ScriptBatchT): Promise<void> {
    const n = Number(count);
    if (!count.trim() || !Number.isInteger(n) || n < 0) return setError(STR.sbtMyCount);
    setError(null); setOk(null); setBusy(true);
    const res = await accept({ batchId: b.id, countedCount: n, note: n !== b.count ? note : null });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setOk(STR.sbtAccepted);
    setOpenId(null); setCount(""); setNote("");
    refetch({ requestPolicy: "network-only" });
  }

  if (!canAccept) {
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
      {ok ? <Notice message={ok} tone="ok" /> : null}
      {error ? <Notice message={error} tone="danger" /> : null}
      {batches.length === 0 ? (
        <Card>
          <Muted>{STR.sbtMyNone}</Muted>
        </Card>
      ) : (
        batches.map((b) => (
          <Card key={b.id}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
              <Body style={{ flexShrink: 1, fontWeight: "700" }}>
                {b.className ?? ""} · {routineSubjectLabel(b.subject, b.classLevel)}
              </Body>
              <Badge text={scriptBatchStatusLabel(b.status)} tone={b.status === "ISSUED" ? "warn" : "ok"} />
            </View>
            <Muted>
              {roundLabel(b.round)} · {bnNum(b.count)} · {isoDateTimeLabel(b.issuedAt)}
            </Muted>
            <Muted>{b.students.map((s) => s.schoolId).join(", ")}</Muted>

            {b.status === "ISSUED" ? (
              openId === b.id ? (
                <View style={{ marginTop: space(2) }}>
                  <Muted>
                    {STR.sbtGivenCount}: {bnNum(b.count)}. {STR.sbtAcceptHint}
                  </Muted>
                  <Field label={STR.sbtMyCount} value={count} onChangeText={setCount} keyboardType="numeric" />
                  {count.trim() && Number(count) !== b.count ? (
                    <Field label={STR.exDisputeNote} value={note} onChangeText={setNote} />
                  ) : null}
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                    <Button
                      title={STR.sbtAccept}
                      onPress={() => onAccept(b)}
                      loading={busy}
                      disabled={busy || !count.trim() || (Number(count) !== b.count && !note.trim())}
                    />
                    <Button title={STR.cancel} variant="ghost" onPress={() => setOpenId(null)} />
                  </View>
                </View>
              ) : (
                <View style={{ marginTop: space(2) }}>
                  <Button
                    title={STR.sbtAccept}
                    variant="secondary"
                    onPress={() => { setOpenId(b.id); setCount(""); setNote(""); setError(null); }}
                  />
                </View>
              )
            ) : null}

            {b.status === "ACCEPTED" ? (
              <View style={{ marginTop: space(2) }}>
                {b.round === 1 ? (
                  <>
                    <Muted>
                      {bnNum(b.savedCount)}/{bnNum(b.count)} {STR.mkSaved}
                    </Muted>
                    <View style={{ marginTop: space(2) }}>
                      <Button
                        title={STR.mkOpenMarking}
                        variant="secondary"
                        onPress={() => navigation.navigate("ExamScriptMarking", { batchId: b.id })}
                      />
                    </View>
                  </>
                ) : (
                  <>
                    <Muted>
                      {bnNum(b.savedCount)}/{bnNum(b.count)} {STR.ckSaved}
                    </Muted>
                    <View style={{ marginTop: space(2) }}>
                      <Button
                        title={STR.ckOpenCheck}
                        variant="secondary"
                        onPress={() => navigation.navigate("ExamScriptCheck", { batchId: b.id })}
                      />
                    </View>
                  </>
                )}
              </View>
            ) : null}

            {b.status === "CANCELLED" ? (
              <View style={{ marginTop: space(2) }}>
                <Muted>{STR.mkTakenBackHandBack}</Muted>
              </View>
            ) : null}

            {b.status === "SUBMITTED" ? (
              <View style={{ marginTop: space(2) }}>
                <Muted>{b.returnCustodyStatus ? STR.mkReturnWait : STR.mkReturnTitle}</Muted>
                {b.returnCustodyStatus ? null : (
                  <View style={{ marginTop: space(2) }}>
                    <Button
                      title={STR.mkReturnTitle}
                      variant="secondary"
                      onPress={() => navigation.navigate(b.round === 1 ? "ExamScriptMarking" : "ExamScriptCheck", { batchId: b.id })}
                    />
                  </View>
                )}
              </View>
            ) : null}
          </Card>
        ))
      )}
    </Screen>
  );
}
