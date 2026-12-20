/**
 * PaperPage — one paper of "খাতা দেখা ও নম্বর" (exam UX job B, research 4.7). Opened from a row of the Overview tab
 * (the `paperId` route param). Top to bottom:
 *
 *   timeline · bundles (remind / take back) · students (mark, 2nd-check state) · this paper's mismatches · actions
 *
 * Marks are results data: the Mark column shows only for the Principal / Office (the Results tab holders). Every
 * button that changes something needs `access.act`; a supervisor reads only. "Lock the marks" is the old Tabulate,
 * moved here — the old Recheck screen is no longer linked for a paper checked by bundles.
 */
import React, { useMemo, useState } from "react";
import { View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import { Badge, Body, Button, Card, Divider, Field, Loader, Muted, Notice } from "../../../components/ui";
import { useAuth } from "../../../auth/AuthContext";
import {
  EXAM_PAPERS_QUERY,
  EXAM_PAPER_ROSTER_QUERY,
  EXAM_MARKS_QUERY,
  EXAM_TABULATION_READINESS_QUERY,
  TABULATE_EXAM_PAPER,
} from "../../../graphql/operations";
import {
  CANCEL_EXAM_SCRIPT_BATCH,
  EXAM_CHECK_DIFFERENCES_QUERY,
  EXAM_SCRIPT_BATCHES_QUERY,
  EXAM_SCRIPT_BOARD_QUERY,
  REMIND_EXAM_SCRIPT_BATCH,
  type ScriptBoardBatchT,
} from "../../../graphql/examScriptBatches";
import { STR, bnNum, isoDateLabel, routineSubjectLabel } from "../../../lib/labels";
import { friendlyError } from "../../../lib/errors";
import { LATE_DAYS, leftLabel, phaseLabel, phaseTone, roundShort } from "../../../lib/examBoardView";
import { paperTitle, type CheckTab, type CheckingAccess } from "../../../lib/examChecking";
import { studentCheckState, timelineOf } from "../../../lib/examPaperPage";
import { space } from "../../../theme/tokens";
import type { ExamsStackParamList } from "../../../navigation/types";

export interface PaperPageProps {
  examId: string | null;
  paperId: string;
  access: CheckingAccess;
  onBack: () => void;
  goTab: (t: CheckTab, paper?: string) => void;
}

const dayLabel = (iso: string | null | undefined): string => (iso ? isoDateLabel(iso) : "");

export default function PaperPage({ examId, paperId, access, onBack }: PaperPageProps): React.ReactElement {
  const navigation = useNavigation<NativeStackNavigationProp<ExamsStackParamList>>();
  const { can } = useAuth();
  const showMarks = access.tabs.includes("results");
  const canCorrect = access.act && can("exam_results:edit_all");

  const [boardQ, refetchBoard] = useQuery({
    query: EXAM_SCRIPT_BOARD_QUERY,
    variables: { examId: examId ?? "" },
    pause: !examId,
    requestPolicy: "cache-and-network",
  });
  const row = (boardQ.data?.examScriptBoard ?? []).find((r) => r.paperId === paperId) ?? null;
  const [papersQ] = useQuery({ query: EXAM_PAPERS_QUERY, variables: { examId: examId ?? "" }, pause: !examId });
  const paper = (papersQ.data?.examPapers ?? []).find((p) => p.id === paperId) ?? null;
  const [batchesQ] = useQuery({ query: EXAM_SCRIPT_BATCHES_QUERY, variables: { paperId }, requestPolicy: "cache-and-network" });
  const batches = batchesQ.data?.examScriptBatches ?? [];
  const [rosterQ] = useQuery({ query: EXAM_PAPER_ROSTER_QUERY, variables: { paperId } });
  const roster = rosterQ.data?.examPaperRoster ?? [];
  const [diffsQ] = useQuery({ query: EXAM_CHECK_DIFFERENCES_QUERY, variables: { paperId }, requestPolicy: "cache-and-network" });
  const diffs = diffsQ.data?.examCheckDifferences ?? [];
  const [marksQ] = useQuery({ query: EXAM_MARKS_QUERY, variables: { paperId }, pause: !showMarks, requestPolicy: "cache-and-network" });
  const [readyQ, refetchReady] = useQuery({
    query: EXAM_TABULATION_READINESS_QUERY,
    variables: { paperId },
    pause: !access.act || !!row?.tabulated,
    requestPolicy: "cache-and-network",
  });

  const [, remind] = useMutation(REMIND_EXAM_SCRIPT_BATCH);
  const [, cancel] = useMutation(CANCEL_EXAM_SCRIPT_BATCH);
  const [, lock] = useMutation(TABULATE_EXAM_PAPER);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [takeBackId, setTakeBackId] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const timeline = useMemo(() => timelineOf(batches), [batches]);
  /** studentId → { FINAL, ORAL } marks. */
  const markOf = useMemo(() => {
    const m = new Map<string, { final?: { v: number | null; absent: boolean }; oral?: { v: number | null; absent: boolean } }>();
    for (const x of marksQ.data?.examMarks ?? []) {
      const cur = m.get(x.studentId) ?? {};
      const cell = { v: x.rawMark, absent: x.status === "ABSENT" };
      if (x.component === "FINAL") cur.final = cell;
      if (x.component === "ORAL") cur.oral = cell;
      m.set(x.studentId, cur);
    }
    return m;
  }, [marksQ.data]);

  if (boardQ.fetching && !boardQ.data) return <Loader label={STR.loading} />;
  if (!row) {
    return (
      <>
        <View style={{ alignSelf: "flex-start" }}>
          <Button title={`‹ ${STR.eppBack}`} variant="secondary" onPress={onBack} />
        </View>
        <Muted>{STR.eppNotFound}</Muted>
      </>
    );
  }

  const title = paperTitle(row.className, routineSubjectLabel(row.subject, row.classLevel));
  const hasOral = !!paper?.components.some((c) => c.component === "ORAL");
  const oralOnly = !!paper && paper.components.length > 0 && paper.components.every((c) => c.component === "ORAL");
  const readiness = readyQ.data?.examTabulationReadiness ?? null;
  const openDiffs = diffs.filter((d) => d.open);

  const blockers: string[] = [];
  if (readiness && !readiness.ready && !row.tabulated) {
    if (readiness.missingMarks > 0) blockers.push(`${bnNum(readiness.missingMarks)} ${STR.eppMissingMarks}`);
    if (readiness.unresolvedDivergences > 0) blockers.push(`${bnNum(readiness.unresolvedDivergences)} ${STR.eoOpenMis}`);
    if (!readiness.batched && readiness.notRechecked > 0) blockers.push(`${bnNum(readiness.notRechecked)} — ${STR.exRecheckTitle}`);
    blockers.push(...readiness.custodyBlockers, ...readiness.scriptCheckBlockers);
  }

  function refresh(): void {
    refetchBoard({ requestPolicy: "network-only" });
    refetchReady({ requestPolicy: "network-only" });
  }
  async function onRemind(batchId: string): Promise<void> {
    setError(null);
    setBusy(true);
    const res = await remind({ batchId });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setNotes((n) => ({ ...n, [batchId]: res.data?.remindExamScriptBatch ? STR.sbdReminded : STR.sbdRemindedToday }));
  }
  async function onTakeBack(batchId: string): Promise<void> {
    setError(null);
    setBusy(true);
    const res = await cancel({ batchId, reason });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setTakeBackId(null);
    setReason("");
    refresh();
  }
  async function onLock(): Promise<void> {
    setError(null);
    setOk(null);
    setBusy(true);
    const res = await lock({ paperId });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setOk(STR.eppLockedOk);
    refresh();
  }

  const bundleCard = (b: ScriptBoardBatchT): React.ReactElement => {
    const late = b.left !== null && b.left !== "RECEIVE" && b.daysHeld > LATE_DAYS;
    return (
      <View key={b.batchId} style={{ marginTop: space(3) }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) }}>
          <Body style={{ fontWeight: "600" }}>
            {roundShort(b.round)} · {b.teacherName ?? "—"}
          </Body>
          {late ? <Badge text={STR.sbdLateHold} tone="danger" /> : null}
        </View>
        <Muted>
          {bnNum(b.saved)}/{bnNum(b.students)} · {STR.eppGiven} {dayLabel(b.issuedAt)} ·{" "}
          {b.left ? `${leftLabel(b.left)} · ${bnNum(b.daysHeld)} ${STR.sbdDays}` : STR.sbdDoneBatches}
        </Muted>
        {access.act && b.left && !b.returnRecorded ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
            <Button title={STR.sbdRemind} variant="secondary" onPress={() => onRemind(b.batchId)} disabled={busy} />
            {b.status === "ISSUED" || b.status === "ACCEPTED" ? (
              <Button title={STR.sbtTakeBack} variant="ghost" onPress={() => setTakeBackId(takeBackId === b.batchId ? null : b.batchId)} disabled={busy} />
            ) : null}
          </View>
        ) : null}
        {notes[b.batchId] ? <Muted>{notes[b.batchId]}</Muted> : null}
        {access.act && takeBackId === b.batchId ? (
          <View style={{ marginTop: space(2) }}>
            <Field label={STR.sbtReason} value={reason} onChangeText={setReason} />
            <View style={{ alignSelf: "flex-start", marginTop: space(2) }}>
              <Button title={STR.sbtTakeBackNow} onPress={() => onTakeBack(b.batchId)} disabled={busy || reason.trim().length === 0} />
            </View>
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <>
      <View style={{ alignSelf: "flex-start" }}>
        <Button title={`‹ ${STR.eppBack}`} variant="secondary" onPress={onBack} />
      </View>
      {error ? <Notice message={error} tone="danger" /> : null}
      {ok ? <Notice message={ok} tone="ok" /> : null}

      <Card>
        <Body style={{ fontWeight: "700", fontSize: 18 }}>{title}</Body>
        <Muted>
          {bnNum(row.students)} {STR.sbdStudents}
          {paper ? ` · ${STR.eppOutOf} ${bnNum(paper.paperFullMarks)}` : ""}
        </Muted>
        <View style={{ flexDirection: "row", marginTop: space(2) }}>
          <Badge text={phaseLabel(row.phase)} tone={phaseTone(row.phase)} />
        </View>
        {row.phase === "BLOCKED" && row.blockedReason ? <Muted style={{ marginTop: space(1) }}>{row.blockedReason}</Muted> : null}

        <Divider />
        <Body style={{ fontWeight: "700", marginTop: space(2) }}>{STR.eppTimeline}</Body>
        {paper?.examDateKey ? (
          <Muted>
            {STR.eppHeld}: {dayLabel(paper.examDateKey)}
          </Muted>
        ) : null}
        {oralOnly ? null : timeline.length === 0 ? (
          <Muted>
            {STR.sbtRound1}: {STR.eppNotGiven}
          </Muted>
        ) : (
          timeline.map((t) => (
            <Muted key={t.round}>
              {roundShort(t.round)}: {t.teachers.join(", ") || "—"}, {STR.eppGiven} {dayLabel(t.givenAt)}, {bnNum(t.saved)}/{bnNum(t.students)}
              {t.handedInAt ? `, ${STR.eppHandedIn} ${dayLabel(t.handedInAt)}` : ""}
              {t.backAt ? `, ${STR.eppScriptsBack} ${dayLabel(t.backAt)}` : ""}
            </Muted>
          ))
        )}
        {oralOnly || row.nextRound != null ? (
          <Muted>
            {oralOnly ? `${STR.eoVerbTitle}: ${row.phase === "ORAL_PULLED" || row.tabulated ? STR.eoVerbIn : STR.eoVerbWaiting}` : `${row.nextRound === 2 ? STR.sbdR2 : STR.sbdR1}: ${STR.eppNotGiven}`}
          </Muted>
        ) : null}
        <Muted>
          {STR.eppMismatchesOpen}: {bnNum(row.openDifferences)}
        </Muted>
        <Muted>
          {STR.eppLocked}: {row.tabulated ? (paper?.tabulatedAt ? dayLabel(paper.tabulatedAt) : STR.eppLocked) : STR.eppNotYet}
        </Muted>
      </Card>

      {oralOnly ? null : (
        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.eppBundles}</Body>
          {row.batches.length === 0 ? <Muted style={{ marginTop: space(2) }}>{STR.eppNoBundle}</Muted> : [...row.batches].sort((a, b) => a.round - b.round).map(bundleCard)}
        </Card>
      )}

      <Card>
        <Body style={{ fontWeight: "700" }}>{STR.eppStudents}</Body>
        {!showMarks ? <Muted>{STR.eppResultsHidden}</Muted> : null}
        {roster.length === 0 ? (
          rosterQ.fetching ? <Loader label={STR.loading} /> : null
        ) : (
          roster.map((s) => {
            const m = markOf.get(s.id);
            const st = oralOnly ? null : studentCheckState(s.id, batches, diffs);
            const markText = !showMarks
              ? null
              : m?.final?.absent || m?.oral?.absent
                ? STR.eppAbsent
                : m?.final?.v != null
                  ? bnNum(m.final.v)
                  : m?.oral?.v != null && oralOnly
                    ? bnNum(m.oral.v)
                    : STR.eppMarkWaiting;
            return (
              <View key={s.id} style={{ marginTop: space(2) }}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) }}>
                  <Body style={{ flexShrink: 1, flexGrow: 1, flexBasis: 160 }}>
                    {s.name} <Muted>({s.schoolId})</Muted>
                  </Body>
                  {markText ? <Badge text={markText} tone={markText === STR.eppMarkWaiting ? "muted" : "info"} /> : null}
                  {showMarks && hasOral && !oralOnly && m?.oral?.v != null ? <Badge text={`${STR.eoVerbTitle} ${bnNum(m.oral.v)}`} tone="muted" /> : null}
                  {st ? (
                    <Badge
                      text={
                        st.state === "MISMATCH" ? `${bnNum(st.open)} ${STR.eppMismatchShort}`
                        : st.state === "SETTLED" ? STR.eppSettled
                        : st.state === "AGREED" ? `✓ ${STR.eppAgreed}`
                        : st.state === "CHECKING" ? STR.eppChecking
                        : STR.eppNotChecked
                      }
                      tone={st.state === "MISMATCH" ? "warn" : st.state === "AGREED" || st.state === "SETTLED" ? "ok" : "muted"}
                    />
                  ) : null}
                </View>
              </View>
            );
          })
        )}
      </Card>

      {diffs.length > 0 ? (
        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.eppMismatches}</Body>
          {diffs.map((d) => (
            <View key={`${d.studentId}|${d.key}`} style={{ marginTop: space(2) }}>
              <Body>
                {d.name} <Muted>({d.schoolId})</Muted> · {d.label}
              </Body>
              <Muted>
                {STR.eppMisCols1}: {d.firstMark == null ? "—" : bnNum(d.firstMark)} · {STR.eppMisCols2}: {d.standingMark == null ? "—" : bnNum(d.standingMark)}
                {d.open ? "" : ` · ${STR.eppSettled}`}
              </Muted>
            </View>
          ))}
        </Card>
      ) : null}

      <Card>
        <Body style={{ fontWeight: "700" }}>{STR.eppActions}</Body>
        {blockers.length > 0 ? (
          <Notice message={`${STR.eppCannotLock}: ${blockers.join(" · ")}`} tone="info" />
        ) : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
          {access.act && !oralOnly && row.nextRound != null && !row.tabulated ? (
            <Button
              title={STR.ecGiveOut}
              onPress={() => navigation.navigate("ExamScriptBatches", { examId: examId ?? undefined, paperId, round: row.nextRound ?? undefined })}
            />
          ) : null}
          {access.act && !row.tabulated ? (
            <Button title={STR.eppLock} onPress={onLock} disabled={busy || !(readiness?.ready ?? row.readyToTabulate)} />
          ) : null}
          {access.act && openDiffs.length > 0 ? (
            <Button title={STR.eppDecide} variant="secondary" onPress={() => navigation.navigate("ExamCheckDifferences", { paperId })} />
          ) : null}
          {examId ? (
            <Button title={STR.eppHandover} variant="ghost" onPress={() => navigation.navigate("ExamCustody", { examId, paperId, title })} />
          ) : null}
          {canCorrect && !row.tabulated ? (
            <Button title={STR.eppCorrect} variant="ghost" onPress={() => navigation.navigate("ExamMarkGrid", { paperId, title })} />
          ) : null}
        </View>
      </Card>
    </>
  );
}
