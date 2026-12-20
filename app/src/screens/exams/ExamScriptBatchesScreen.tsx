/**
 * ExamScriptBatchesScreen (MK-2) — "খাতা বণ্টন": Office/Principal give a teacher a batch of one
 * paper's scripts. Exam UX job A: it is the Give out form opened from the Scripts tab of "খাতা দেখা ও নম্বর"
 * (no sidebar entry any more; opened with no params — the old sidebar route — it redirects to that tab).
 * The paper is picked with CLASS chips (only classes with scripts waiting, each with its count), then that
 * class's SUBJECT chips; opened from a paper both are already picked. No dropdowns for class or subject.
 * Paper (tick the students, or "next 10" by ID), see every batch with its state, and
 * take one back while no marks are saved for it.
 *
 * Needs `exam_results:assign`. The server is the gate; this screen just does not offer what the
 * rules will refuse (a student already given out this round, a round-2 student whose first check
 * is not submitted yet, a student the chosen teacher already checked in an earlier round).
 */
import React, { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import {
  CURRENT_EXAM_ID_QUERY,
  EXAMS_QUERY,
  EXAM_ASSIGNMENTS_QUERY,
  EXAM_PAPERS_QUERY,
  EXAM_PAPER_ROSTER_QUERY,
} from "../../graphql/operations";
import { EXAM_DUTY_STAFF_CANDIDATES } from "../../graphql/examDutiesSetup";
import { classChipsOf, subjectRowsOf, waitingScripts } from "../../lib/examChecking";
import {
  CANCEL_EXAM_SCRIPT_BATCH,
  CREATE_EXAM_SCRIPT_BATCH,
  FORCE_SUBMIT_EXAM_SCRIPT_BATCH,
  EXAM_SCRIPT_BATCHES_QUERY,
  EXAM_SCRIPT_BOARD_QUERY,
  RECEIVE_EXAM_SCRIPT_BATCH,
  REFRESH_EXAM_PAPER_SCALES,
  type ScriptBatchT,
} from "../../graphql/examScriptBatches";
import { Badge, Body, Button, Card, Chip, Divider, Field, Loader, Muted, Notice, Screen, Select } from "../../components/ui";
import { useAuth } from "../../auth/AuthContext";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum, examTermLabel, isoDateTimeLabel, routineSubjectLabel } from "../../lib/labels";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamScriptBatches">;

const NEXT_N = 10;

const roundLabel = (r: number): string => (r === 1 ? STR.sbtRound1 : r === 2 ? STR.sbtRound2 : STR.sbtRound3);

export function scriptBatchStatusLabel(status: string): string {
  switch (status) {
    case "ISSUED": return STR.sbtStIssued;
    case "ACCEPTED": return STR.sbtStAccepted;
    case "SUBMITTED": return STR.sbtStSubmitted;
    case "RETURNED": return STR.sbtStReturned;
    case "CANCELLED": return STR.sbtStCancelled;
    default: return status;
  }
}

export default function ExamScriptBatchesScreen({ route, navigation }: Props): React.ReactElement {
  // The old sidebar entry opened this screen with no params: send it to the Scripts tab instead.
  const bare = !route.params;
  useEffect(() => {
    if (bare) navigation.replace("ExamChecking", { tab: "scripts" });
  }, [bare, navigation]);
  if (bare) {
    return (
      <Screen>
        <Loader label={STR.loading} />
      </Screen>
    );
  }
  return <GiveOutForm route={route} navigation={navigation} />;
}

function GiveOutForm({ route, navigation }: Props): React.ReactElement {
  const { can } = useAuth();
  const canAssign = can("exam_results:assign");
  const canSettings = can("exam_results:settings");

  const [examsQ] = useQuery({ query: EXAMS_QUERY, variables: { academicYearId: null } });
  const exams = examsQ.data?.exams ?? [];
  const [curQ] = useQuery({ query: CURRENT_EXAM_ID_QUERY });
  const [selectedExam, setSelectedExam] = useState<string | null>(null);
  const examId = selectedExam ?? route.params?.examId ?? curQ.data?.currentExamId ?? exams[0]?.id ?? null;
  const exam = exams.find((e) => e.id === examId) ?? null;

  const [papersQ] = useQuery({ query: EXAM_PAPERS_QUERY, variables: { examId: examId ?? "" }, pause: !examId || !canAssign });
  const papers = papersQ.data?.examPapers ?? [];
  // The Office board says which classes and papers still have scripts at the Office (the chips' source).
  const [boardQ, refetchBoard] = useQuery({
    query: EXAM_SCRIPT_BOARD_QUERY,
    variables: { examId: examId ?? "" },
    pause: !examId || !canAssign,
    requestPolicy: "cache-and-network",
  });
  const boardRows = boardQ.data?.examScriptBoard ?? [];

  // MK-5: the Office board opens a paper straight on (and on the round that still has students to give out).
  const [paperId, setPaperId] = useState<string | null>(route.params?.paperId ?? null);
  const paper = papers.find((p) => p.id === paperId) ?? null;
  const [pickedClass, setPickedClass] = useState<string | null>(null);
  const paperRow = boardRows.find((r) => r.paperId === paperId) ?? null;
  const classId = pickedClass ?? paperRow?.classId ?? null;
  const classChips = useMemo(() => classChipsOf(boardRows, paperRow?.classId), [boardRows, paperRow?.classId]);
  const subjectRows = useMemo(() => subjectRowsOf(boardRows, classId, paperId), [boardRows, classId, paperId]);

  const [batchesQ, refetchBatches] = useQuery({
    query: EXAM_SCRIPT_BATCHES_QUERY,
    variables: { paperId: paperId ?? "" },
    pause: !paperId,
    requestPolicy: "cache-and-network",
  });
  const batches = batchesQ.data?.examScriptBatches ?? [];
  const [rosterQ] = useQuery({ query: EXAM_PAPER_ROSTER_QUERY, variables: { paperId: paperId ?? "" }, pause: !paperId });
  const roster = rosterQ.data?.examPaperRoster ?? [];
  const [staffQ] = useQuery({ query: EXAM_DUTY_STAFF_CANDIDATES, pause: !canAssign });
  const staff = (staffQ.data?.examDutyStaffCandidates ?? []).map((s) => ({ label: s.name, value: s.userId }));

  const [, createBatch] = useMutation(CREATE_EXAM_SCRIPT_BATCH);
  const [, cancelBatch] = useMutation(CANCEL_EXAM_SCRIPT_BATCH);
  const [, refreshScales] = useMutation(REFRESH_EXAM_PAPER_SCALES);
  const [, receiveBatch] = useMutation(RECEIVE_EXAM_SCRIPT_BATCH);
  const [, forceBatch] = useMutation(FORCE_SUBMIT_EXAM_SCRIPT_BATCH);
  const [forceId, setForceId] = useState<string | null>(null);
  const [forceReason, setForceReason] = useState("");

  const [round, setRound] = useState(route.params?.round ?? 1);
  const [teacherId, setTeacherId] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  // The board navigates here with params; when this screen is already in the stack React Navigation reuses it
  // and only merges params — follow them so a board row never leaves the previously picked paper on screen.
  const paramPaperId = route.params?.paperId ?? null;
  const paramRound = route.params?.round ?? null;
  useEffect(() => {
    if (paramPaperId) { setPaperId(paramPaperId); setPickedClass(null); }
    if (paramRound) setRound(paramRound);
    if (paramPaperId || paramRound) setTicked(new Set());
  }, [paramPaperId, paramRound]);
  // The paper's planned checkers (খাতা চেককারী / রিচেককারী, set on বিষয়পত্রের দায়িত্ব): round 1 is
  // given to the CHECKER, rounds 2–3 to a RECHECKER. When exactly one person is planned, the
  // teacher picker starts on them each time the paper or round changes; the Office can still pick
  // someone else. Arabic papers carry several (book-wise), so nobody is pre-picked there.
  const [dutiesQ] = useQuery({
    query: EXAM_ASSIGNMENTS_QUERY,
    variables: { examId: examId ?? "", paperId: paperId ?? null },
    pause: !examId || !paperId || !canAssign,
    requestPolicy: "cache-and-network",
  });
  const planned = useMemo(() => {
    const role = round === 1 ? "CHECKER" : "RECHECKER";
    const seen = new Map<string, string>();
    for (const a of dutiesQ.data?.examAssignments ?? []) {
      if (a.paperId === paperId && a.role === role) seen.set(a.userId, a.userName ?? "—");
    }
    return [...seen.entries()].map(([userId, name]) => ({ userId, name }));
  }, [dutiesQ.data, paperId, round]);
  const [prefilledFor, setPrefilledFor] = useState<string | null>(null);
  useEffect(() => {
    if (!paperId || !dutiesQ.data || dutiesQ.fetching) return;
    const key = `${paperId}|${round}`;
    if (prefilledFor === key) return;
    setPrefilledFor(key);
    if (planned.length === 1) setTeacherId(planned[0].userId);
  }, [paperId, round, planned, dutiesQ.data, dutiesQ.fetching, prefilledFor]);

  const [cancelId, setCancelId] = useState<string | null>(null);
  const [receiveId, setReceiveId] = useState<string | null>(null);
  const [recvCount, setRecvCount] = useState("");
  const [recvNote, setRecvNote] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** Students who can be given out in the chosen round: not already in an open batch of this
   *  round, and (round 2/3) their previous round is submitted. Mirrors the server rules. */
  const eligible = useMemo(() => {
    const open = (b: ScriptBatchT): boolean => b.status !== "CANCELLED";
    const taken = new Set(batches.filter((b) => open(b) && b.round === round).flatMap((b) => b.students.map((s) => s.id)));
    const prevDone = new Set(
      batches
        .filter((b) => open(b) && b.round === round - 1 && (b.status === "SUBMITTED" || b.status === "RETURNED"))
        .flatMap((b) => b.students.map((s) => s.id)),
    );
    const earlierTeachers = new Map<string, Set<string>>();
    for (const b of batches) {
      if (!open(b) || b.round >= round) continue;
      for (const s of b.students) {
        const set = earlierTeachers.get(s.id) ?? new Set<string>();
        set.add(b.teacherUserId);
        earlierTeachers.set(s.id, set);
      }
    }
    return roster.filter(
      (s) =>
        !taken.has(s.id) &&
        (round === 1 || prevDone.has(s.id)) &&
        !(teacherId && earlierTeachers.get(s.id)?.has(teacherId)),
    );
  }, [roster, batches, round, teacherId]);

  const eligibleIds = new Set(eligible.map((s) => s.id));
  // A tick that stopped being eligible (round / teacher changed) must not be sent.
  const chosen = [...ticked].filter((id) => eligibleIds.has(id));

  function toggle(id: string): void {
    setTicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function nextTen(): void {
    setTicked((prev) => {
      const next = new Set([...prev].filter((id) => eligibleIds.has(id)));
      let added = 0;
      for (const s of eligible) {
        if (added >= NEXT_N) break;
        if (!next.has(s.id)) { next.add(s.id); added++; }
      }
      return next;
    });
  }

  async function onGive(): Promise<void> {
    if (!paperId || !teacherId || chosen.length === 0) return;
    setError(null); setOk(null); setBusy(true);
    const res = await createBatch({ paperId, round, teacherUserId: teacherId, studentIds: chosen });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setOk(`${STR.sbtGiven} · ${bnNum(chosen.length)}`);
    setTicked(new Set());
    refetchBatches({ requestPolicy: "network-only" });
    refetchBoard({ requestPolicy: "network-only" });
  }

  async function onTakeBack(batchId: string): Promise<void> {
    setError(null); setOk(null); setBusy(true);
    const res = await cancelBatch({ batchId, reason });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setCancelId(null); setReason("");
    refetchBatches({ requestPolicy: "network-only" });
  }

  async function onReceive(b: ScriptBatchT): Promise<void> {
    const n = Number(recvCount);
    if (!recvCount.trim() || !Number.isInteger(n) || n < 0) return setError(STR.sbtMyCount);
    setError(null); setOk(null); setBusy(true);
    const res = await receiveBatch({ batchId: b.id, countedCount: n, note: n !== (b.scriptsBackDeclared ?? n) ? recvNote : null });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setOk(STR.mkReceived);
    setReceiveId(null); setRecvCount(""); setRecvNote("");
    refetchBatches({ requestPolicy: "network-only" });
  }

  async function onForce(b: ScriptBatchT): Promise<void> {
    setError(null); setOk(null); setBusy(true);
    const res = await forceBatch({ batchId: b.id, reason: forceReason, leaveUnsaved: b.savedCount < b.count });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setForceId(null); setForceReason("");
    setOk(STR.mkSubmitted);
    refetchBatches({ requestPolicy: "network-only" });
  }

  async function onRefreshScales(): Promise<void> {
    if (!examId) return;
    setError(null); setOk(null); setBusy(true);
    const res = await refreshScales({ examId });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setOk(`${bnNum(res.data?.refreshExamPaperScales?.updated ?? 0)} ${STR.sbtRefreshDone}`);
  }

  if (!canAssign) {
    return (
      <Screen>
        <Notice message={STR.noPermission} tone="danger" />
      </Screen>
    );
  }
  if ((examsQ.fetching && !examsQ.data) || (papersQ.fetching && !papersQ.data) || (boardQ.fetching && !boardQ.data)) {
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
      <Muted>{STR.sbtIntro}</Muted>
      <View style={{ alignSelf: "flex-start" }}>
        <Button
          title={STR.sbgOpen}
          variant="secondary"
          onPress={() => navigation.navigate("ExamScriptGroupGive", { examId: examId ?? undefined })}
        />
      </View>

      {exams.length > 1 ? (
        <Card>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
            {exams.map((e) => (
              <Chip
                key={e.id}
                label={`${e.name} · ${examTermLabel(e.term)}`}
                selected={e.id === examId}
                onPress={() => { setSelectedExam(e.id); setPaperId(null); setPickedClass(null); setTicked(new Set()); }}
              />
            ))}
          </View>
        </Card>
      ) : null}

      <Card>
        <Body style={{ fontWeight: "700" }}>{STR.gfClass}</Body>
        {classChips.length === 0 ? (
          <Muted style={{ marginTop: space(2) }}>{STR.gfNone}</Muted>
        ) : (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
            {classChips.map((c) => (
              <Chip
                key={c.classId}
                label={`${c.label} (${bnNum(c.count)})`}
                selected={c.classId === classId}
                onPress={() => { setPickedClass(c.classId); setPaperId(null); setTicked(new Set()); }}
              />
            ))}
          </View>
        )}
        {classId ? (
          <View style={{ marginTop: space(3) }}>
            <Body style={{ fontWeight: "700" }}>{STR.gfSubject}</Body>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
              {subjectRows.map((r) => (
                <Chip
                  key={r.paperId}
                  label={`${routineSubjectLabel(r.subject, r.classLevel)} (${bnNum(waitingScripts(r))})`}
                  selected={r.paperId === paperId}
                  onPress={() => {
                    setPaperId(r.paperId);
                    if (r.nextRound) setRound(r.nextRound);
                    setTicked(new Set());
                  }}
                />
              ))}
            </View>
            {!paperId ? <Muted style={{ marginTop: space(2) }}>{STR.gfPickSubject}</Muted> : null}
          </View>
        ) : (
          <Muted style={{ marginTop: space(2) }}>{STR.gfPickClass}</Muted>
        )}
        {canSettings ? (
          <View style={{ marginTop: space(2) }}>
            <Button title={STR.sbtRefreshScale} variant="ghost" onPress={onRefreshScales} disabled={busy} />
          </View>
        ) : null}
      </Card>

      {paper ? (
        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.sbtRound}</Body>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
            {[1, 2, 3].map((r) => (
              <Chip key={r} label={roundLabel(r)} selected={round === r} onPress={() => { setRound(r); setTicked(new Set()); }} />
            ))}
          </View>

          {round === 3 ? <Muted style={{ marginTop: space(2) }}>{STR.sbtRound3Note}</Muted> : null}

          <View style={{ marginTop: space(3) }}>
            <Select
              label={STR.sbtTeacher}
              value={teacherId}
              options={staff}
              placeholder={STR.sbtPickTeacher}
              searchable
              onChange={setTeacherId}
            />
            {planned.length ? (
              <Muted style={{ marginTop: space(1) }}>
                {STR.sbtPlanned}: {planned.map((p) => p.name).join(", ")}
              </Muted>
            ) : null}
          </View>

          <View style={{ marginTop: space(3) }}>
            <Body style={{ fontWeight: "700" }}>{STR.sbtStudents}</Body>
            {rosterQ.fetching && !rosterQ.data ? (
              <Loader label={STR.loading} />
            ) : eligible.length === 0 ? (
              <Muted>{STR.sbtNoFree}</Muted>
            ) : (
              <>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                  <Button
                    title={STR.sbtSelectAll}
                    variant="secondary"
                    onPress={() => setTicked(new Set(eligible.map((s) => s.id)))}
                    disabled={chosen.length === eligible.length}
                  />
                  <Button title={STR.sbtNext10} variant="secondary" onPress={nextTen} />
                  <Button title={STR.sbtSelectNone} variant="ghost" onPress={() => setTicked(new Set())} disabled={chosen.length === 0} />
                </View>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                  {eligible.map((s) => (
                    <Chip
                      key={s.id}
                      label={`${s.schoolId} · ${s.name}`}
                      selected={ticked.has(s.id)}
                      onPress={() => toggle(s.id)}
                    />
                  ))}
                </View>
                <Muted style={{ marginTop: space(2) }}>
                  {bnNum(chosen.length)} {STR.sbtSelectedN}
                </Muted>
              </>
            )}
          </View>

          <View style={{ marginTop: space(3) }}>
            <Button
              title={STR.sbtGive}
              onPress={onGive}
              loading={busy}
              disabled={busy || !teacherId || chosen.length === 0}
            />
          </View>
        </Card>
      ) : null}

      {paper ? (
        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.sbtList}</Body>
          <View style={{ marginTop: space(2), alignSelf: "flex-start" }}>
            <Button
              title={STR.sbtDiffs}
              variant="secondary"
              onPress={() => navigation.navigate("ExamCheckDifferences", { paperId: paper.id })}
            />
          </View>
          {batchesQ.fetching && !batchesQ.data ? (
            <Loader label={STR.loading} />
          ) : batches.length === 0 ? (
            <Muted>{STR.sbtNone}</Muted>
          ) : (
            batches.map((b, i) => (
              <View key={b.id}>
                {i > 0 ? <Divider /> : null}
                <View style={{ marginTop: space(2) }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
                    <Body style={{ flexShrink: 1, fontWeight: "700" }}>
                      {b.teacherName ?? "—"} · {roundLabel(b.round)}
                    </Body>
                    <Badge
                      text={scriptBatchStatusLabel(b.status)}
                      tone={b.status === "CANCELLED" ? "muted" : b.status === "ISSUED" ? "warn" : "ok"}
                    />
                  </View>
                  <Muted>
                    {bnNum(b.count)} · {isoDateTimeLabel(b.issuedAt)}
                  </Muted>
                  {b.custodyStatus === "DISPUTED" ? (
                    <Badge
                      text={`${STR.sbtMismatch}: ${bnNum(b.count)} → ${bnNum(b.custodyCounted ?? 0)}${b.custodyNote ? ` (${b.custodyNote})` : ""}`}
                      tone="danger"
                    />
                  ) : null}
                  <Muted>{b.students.map((s) => s.schoolId).join(", ")}</Muted>
                  {b.status === "ACCEPTED" || b.status === "SUBMITTED" || b.status === "RETURNED" ? (
                    <Muted>
                      {bnNum(b.savedCount)}/{bnNum(b.count)} {STR.mkSaved}
                    </Muted>
                  ) : null}
                  {b.status === "ACCEPTED" ? (
                    forceId === b.id ? (
                      <View style={{ marginTop: space(2) }}>
                        <Field label={STR.sbtForceReason} value={forceReason} onChangeText={setForceReason} />
                        {b.savedCount < b.count ? <Muted>{STR.sbtForceLeave}</Muted> : null}
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                          <Button
                            title={STR.sbtForceNow}
                            variant="secondary"
                            onPress={() => onForce(b)}
                            loading={busy}
                            disabled={busy || !forceReason.trim() || b.savedCount === 0}
                          />
                          <Button title={STR.cancel} variant="ghost" onPress={() => { setForceId(null); setForceReason(""); }} />
                        </View>
                      </View>
                    ) : (
                      <View style={{ marginTop: space(2) }}>
                        <Button title={STR.sbtForce} variant="ghost" onPress={() => { setForceId(b.id); setForceReason(""); setError(null); }} />
                      </View>
                    )
                  ) : null}
                  {b.status === "SUBMITTED" ? (
                    !b.returnCustodyStatus ? (
                      <Muted>{STR.mkReturnNotYet}</Muted>
                    ) : b.returnCustodyStatus === "PENDING_ACK" ? (
                      receiveId === b.id ? (
                        <View style={{ marginTop: space(2) }}>
                          <Muted>
                            {STR.mkTeacherSaid}: {bnNum(b.scriptsBackDeclared ?? 0)}. {STR.sbtAcceptHint}
                          </Muted>
                          <Field label={STR.sbtMyCount} value={recvCount} onChangeText={setRecvCount} keyboardType="numeric" />
                          {recvCount.trim() && Number(recvCount) !== (b.scriptsBackDeclared ?? 0) ? (
                            <Field label={STR.exDisputeNote} value={recvNote} onChangeText={setRecvNote} />
                          ) : null}
                          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                            <Button
                              title={STR.mkReceive}
                              onPress={() => onReceive(b)}
                              loading={busy}
                              disabled={busy || !recvCount.trim() || (Number(recvCount) !== (b.scriptsBackDeclared ?? 0) && !recvNote.trim())}
                            />
                            <Button title={STR.cancel} variant="ghost" onPress={() => setReceiveId(null)} />
                          </View>
                        </View>
                      ) : (
                        <View style={{ marginTop: space(2) }}>
                          <Button
                            title={STR.mkReceive}
                            variant="secondary"
                            onPress={() => { setReceiveId(b.id); setRecvCount(""); setRecvNote(""); setError(null); }}
                          />
                        </View>
                      )
                    ) : null
                  ) : null}
                  {b.status === "CANCELLED" && b.returnCustodyStatus === "PENDING_ACK" ? (
                    <Badge text={STR.mkTakenBackWait} tone="warn" />
                  ) : null}
                  {b.cancelReason ? <Muted>{STR.sbtReason}: {b.cancelReason}</Muted> : null}

                  {b.status === "ISSUED" || b.status === "ACCEPTED" ? (
                    cancelId === b.id ? (
                      <View style={{ marginTop: space(2) }}>
                        <Field label={STR.sbtReason} value={reason} onChangeText={setReason} />
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                          <Button
                            title={STR.sbtTakeBackNow}
                            variant="secondary"
                            onPress={() => onTakeBack(b.id)}
                            loading={busy}
                            disabled={busy || !reason.trim()}
                          />
                          <Button title={STR.cancel} variant="ghost" onPress={() => { setCancelId(null); setReason(""); }} />
                        </View>
                      </View>
                    ) : (
                      <View style={{ marginTop: space(2) }}>
                        <Button title={STR.sbtTakeBack} variant="ghost" onPress={() => { setCancelId(b.id); setReason(""); }} />
                      </View>
                    )
                  ) : null}
                </View>
              </View>
            ))
          )}
        </Card>
      ) : null}
    </Screen>
  );
}
