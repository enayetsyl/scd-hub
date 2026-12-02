/**
 * ExamScriptGroupGiveScreen — "একসাথে খাতা বণ্টন": Office gives the scripts of ONE subject (e.g. every
 * Book 1 Arabic script of Classes 1–3) to ONE teacher in ONE handover. The server stores one batch per
 * class sharing a groupId; the teacher counts, submits and returns once, and Office receives once.
 *
 * Needs `exam_results:assign`. The eligibility rules mirror the server's (a student already given out
 * this round, a round-2+ student whose earlier round is not done, a teacher who already checked them).
 */
import React, { useMemo, useState } from "react";
import { View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import { CURRENT_EXAM_ID_QUERY, EXAM_PAPERS_QUERY } from "../../graphql/operations";
import { EXAM_DUTY_STAFF_CANDIDATES } from "../../graphql/examDutiesSetup";
import {
  CREATE_EXAM_SCRIPT_BATCH_GROUP,
  EXAM_SCRIPT_BATCH_GROUPS_QUERY,
  EXAM_SUBJECT_ROSTER_QUERY,
  RECEIVE_EXAM_SCRIPT_BATCH_GROUP,
  type ScriptBatchT,
} from "../../graphql/examScriptBatches";
import { Badge, Body, Button, Card, Chip, Divider, Field, Loader, Muted, Notice, Screen, Select } from "../../components/ui";
import { useAuth } from "../../auth/AuthContext";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum, isoDateTimeLabel, routineSubjectLabel } from "../../lib/labels";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";
import { scriptBatchStatusLabel } from "./ExamScriptBatchesScreen";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamScriptGroupGive">;

const roundLabel = (r: number): string => (r === 1 ? STR.sbtRound1 : r === 2 ? STR.sbtRound2 : STR.sbtRound3);

export default function ExamScriptGroupGiveScreen({ route }: Props): React.ReactElement {
  const { can } = useAuth();
  const canAssign = can("exam_results:assign");

  const [curQ] = useQuery({ query: CURRENT_EXAM_ID_QUERY });
  const examId = route.params?.examId ?? curQ.data?.currentExamId ?? null;

  const [papersQ] = useQuery({ query: EXAM_PAPERS_QUERY, variables: { examId: examId ?? "" }, pause: !examId || !canAssign });
  const subjects = useMemo(
    () =>
      [...new Set((papersQ.data?.examPapers ?? []).map((p) => p.subject))].map((s) => ({
        label: routineSubjectLabel(s, null),
        value: s,
      })),
    [papersQ.data],
  );

  const [subject, setSubject] = useState("ARABIC");
  const [round, setRound] = useState(1);
  const [teacherId, setTeacherId] = useState<string | null>(null);
  const [book, setBook] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());

  const [rosterQ, refetchRoster] = useQuery({
    query: EXAM_SUBJECT_ROSTER_QUERY,
    variables: { examId: examId ?? "", subject },
    pause: !examId || !canAssign,
    requestPolicy: "cache-and-network",
  });
  const roster = rosterQ.data?.examSubjectRoster ?? [];
  const [groupsQ, refetchGroups] = useQuery({
    query: EXAM_SCRIPT_BATCH_GROUPS_QUERY,
    variables: { examId: examId ?? "" },
    pause: !examId || !canAssign,
    requestPolicy: "cache-and-network",
  });
  const [staffQ] = useQuery({ query: EXAM_DUTY_STAFF_CANDIDATES, pause: !canAssign });
  const staff = (staffQ.data?.examDutyStaffCandidates ?? []).map((s) => ({ label: s.name, value: s.userId }));

  const [, createGroup] = useMutation(CREATE_EXAM_SCRIPT_BATCH_GROUP);
  const [, receiveGroup] = useMutation(RECEIVE_EXAM_SCRIPT_BATCH_GROUP);

  const [recvId, setRecvId] = useState<string | null>(null);
  const [recvCount, setRecvCount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const hasBooks = roster.some((r) => r.bookCode);
  const bookLabels = useMemo(() => [...new Set(roster.map((r) => r.bookLabel).filter((b): b is string => !!b))], [roster]);

  const visible = useMemo(
    () =>
      roster.filter((r) => {
        const free =
          round === 1
            ? !r.takenRounds.includes(1)
            : r.doneRounds.includes(round - 1) && !r.takenRounds.includes(round) && !(teacherId && r.checkerIds.includes(teacherId));
        return free && (!book || r.bookLabel === book);
      }),
    [roster, round, teacherId, book],
  );
  const visibleIds = new Set(visible.map((r) => r.id));
  const chosen = [...ticked].filter((id) => visibleIds.has(id));

  const byClass = useMemo(() => {
    const m = new Map<string, { className: string; level: number; rows: typeof visible }>();
    for (const r of visible) {
      const e = m.get(r.classId) ?? { className: r.className, level: r.classLevel, rows: [] };
      e.rows.push(r);
      m.set(r.classId, e);
    }
    return [...m.entries()].sort((a, b) => a[1].level - b[1].level);
  }, [visible]);

  const summary = useMemo(() => {
    const parts = byClass
      .map(([, e]) => ({ name: e.className, n: e.rows.filter((r) => ticked.has(r.id)).length }))
      .filter((p) => p.n > 0)
      .map((p) => `${p.name}: ${bnNum(p.n)}`);
    return `${STR.sbgTotal} ${bnNum(chosen.length)}${STR.sbgScripts}${parts.length ? ` — ${parts.join(", ")}` : ""}`;
  }, [byClass, ticked, chosen.length]);

  function toggle(id: string): void {
    setTicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function onGive(): Promise<void> {
    if (!examId || !teacherId || chosen.length === 0) return;
    setError(null); setOk(null); setBusy(true);
    const res = await createGroup({ examId, subject, round, teacherUserId: teacherId, studentIds: chosen });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setOk(`${STR.sbgGiven} · ${bnNum(chosen.length)}`);
    setTicked(new Set());
    refetchRoster({ requestPolicy: "network-only" });
    refetchGroups({ requestPolicy: "network-only" });
  }

  async function onReceive(groupId: string): Promise<void> {
    const n = Number(recvCount);
    if (!recvCount.trim() || !Number.isInteger(n) || n < 0) return setError(STR.sbgReceiveCount);
    setError(null); setOk(null); setBusy(true);
    const res = await receiveGroup({ groupId, countedCount: n });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setOk(STR.sbgReceived);
    setRecvId(null); setRecvCount("");
    refetchGroups({ requestPolicy: "network-only" });
  }

  const groups = useMemo(() => {
    const m = new Map<string, ScriptBatchT[]>();
    for (const b of groupsQ.data?.examScriptBatchGroups ?? []) {
      if (!b.groupId) continue;
      m.set(b.groupId, [...(m.get(b.groupId) ?? []), b]);
    }
    return [...m.entries()];
  }, [groupsQ.data]);

  if (!canAssign) {
    return (
      <Screen>
        <Notice message={STR.noPermission} tone="danger" />
      </Screen>
    );
  }
  if ((papersQ.fetching && !papersQ.data) || (curQ.fetching && !curQ.data)) {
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
      <Muted>{STR.sbgIntro}</Muted>

      <Card>
        <Select
          label={STR.sbgSubject}
          value={subject}
          options={subjects}
          onChange={(v) => { setSubject(v); setBook(null); setTicked(new Set()); }}
        />
        <Body style={{ fontWeight: "700", marginTop: space(3) }}>{STR.sbtRound}</Body>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
          {[1, 2, 3].map((r) => (
            <Chip key={r} label={roundLabel(r)} selected={round === r} onPress={() => { setRound(r); setTicked(new Set()); }} />
          ))}
        </View>
        <View style={{ marginTop: space(3) }}>
          <Select label={STR.sbtTeacher} value={teacherId} options={staff} placeholder={STR.sbtPickTeacher} searchable onChange={setTeacherId} />
        </View>

        {hasBooks ? (
          <View style={{ marginTop: space(3) }}>
            <Body style={{ fontWeight: "700" }}>{STR.sbgBook}</Body>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
              <Chip label={STR.sbgAll} selected={book === null} onPress={() => { setBook(null); setTicked(new Set()); }} />
              {bookLabels.map((b) => (
                <Chip key={b} label={b} selected={book === b} onPress={() => { setBook(b); setTicked(new Set()); }} />
              ))}
            </View>
          </View>
        ) : null}

        <View style={{ marginTop: space(3) }}>
          <Body style={{ fontWeight: "700" }}>{STR.sbtStudents}</Body>
          {rosterQ.fetching && !rosterQ.data ? (
            <Loader label={STR.loading} />
          ) : visible.length === 0 ? (
            <Muted>{STR.sbgNoFree}</Muted>
          ) : (
            <>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                <Button title={STR.sbgSelectAll} variant="secondary" onPress={() => setTicked(new Set(visible.map((r) => r.id)))} />
                <Button title={STR.sbgSelectNone} variant="ghost" onPress={() => setTicked(new Set())} disabled={chosen.length === 0} />
              </View>
              {byClass.map(([classId, e]) => (
                <View key={classId} style={{ marginTop: space(3) }}>
                  <Body style={{ fontWeight: "700" }}>
                    {e.className} ({bnNum(e.rows.length)})
                  </Body>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                    {e.rows.map((s) => (
                      <Chip key={s.id} label={`${s.schoolId} · ${s.name}`} selected={ticked.has(s.id)} onPress={() => toggle(s.id)} />
                    ))}
                  </View>
                </View>
              ))}
              <Body style={{ marginTop: space(3), fontWeight: "700" }}>{summary}</Body>
            </>
          )}
        </View>

        <View style={{ marginTop: space(3) }}>
          <Button title={STR.sbtGive} onPress={onGive} loading={busy} disabled={busy || !teacherId || chosen.length === 0} />
        </View>
      </Card>

      <Card>
        <Body style={{ fontWeight: "700" }}>{STR.sbgList}</Body>
        {groupsQ.fetching && !groupsQ.data ? (
          <Loader label={STR.loading} />
        ) : groups.length === 0 ? (
          <Muted>{STR.sbgNone}</Muted>
        ) : (
          groups.map(([gid, all], i) => {
            const live = all.filter((b) => b.status !== "CANCELLED");
            const total = live.reduce((s, b) => s + b.count, 0);
            const canReceive =
              live.length > 0 && live.every((b) => b.status === "SUBMITTED" && b.returnCustodyStatus === "PENDING_ACK");
            return (
              <View key={gid}>
                {i > 0 ? <Divider /> : null}
                <View style={{ marginTop: space(2) }}>
                  <Body style={{ fontWeight: "700" }}>
                    {all[0].teacherName ?? "—"} · {routineSubjectLabel(all[0].subject, null)} · {roundLabel(all[0].round)}
                  </Body>
                  <Muted>
                    {STR.sbgTotal} {bnNum(total)}{STR.sbgScripts} · {isoDateTimeLabel(all[0].issuedAt)}
                  </Muted>
                  {all.map((b) => (
                    <View
                      key={b.id}
                      style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2), marginTop: space(1) }}
                    >
                      <Muted style={{ flexShrink: 1 }}>
                        {b.className ?? ""}: {bnNum(b.count)}
                      </Muted>
                      <Badge
                        text={scriptBatchStatusLabel(b.status)}
                        tone={b.status === "CANCELLED" ? "muted" : b.status === "ISSUED" ? "warn" : "ok"}
                      />
                    </View>
                  ))}
                  {canReceive ? (
                    recvId === gid ? (
                      <View style={{ marginTop: space(2) }}>
                        <Field label={STR.sbgReceiveCount} value={recvCount} onChangeText={setRecvCount} keyboardType="numeric" />
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                          <Button title={STR.sbgReceive} onPress={() => onReceive(gid)} loading={busy} disabled={busy || !recvCount.trim()} />
                          <Button title={STR.cancel} variant="ghost" onPress={() => setRecvId(null)} />
                        </View>
                      </View>
                    ) : (
                      <View style={{ marginTop: space(2) }}>
                        <Button
                          title={STR.sbgReceive}
                          variant="secondary"
                          onPress={() => { setRecvId(gid); setRecvCount(""); setError(null); }}
                        />
                      </View>
                    )
                  ) : null}
                </View>
              </View>
            );
          })
        )}
      </Card>
    </Screen>
  );
}
