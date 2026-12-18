/**
 * ExamScriptBoardScreen — "খাতা দেখার অবস্থা", the exam paper tracker (owner ask 18 Dec 2026: "কার কাছে কোন
 * খাতা"). Three tabs over the same exam: by subject (every paper with ONE phase chip and who holds it),
 * by teacher (what each teacher holds and what is left for them), and problems (open differences, script
 * counts that do not match, batches held more than 3 days). Tapping a paper opens its detail with every
 * live batch and the actions: give out (the paper's খাতা বণ্টন), take back, remind the holder.
 *
 * Needs `exam_results:assign` or `exam_results:settings` (the server is the gate; remind is `assign`).
 * Two queries fill it: `examScriptBoard` (subject + problems tabs) and `examScriptsByTeacher` (teacher tab).
 */
import React, { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import { CURRENT_EXAM_ID_QUERY, EXAMS_QUERY } from "../../graphql/operations";
import {
  CANCEL_EXAM_SCRIPT_BATCH,
  EXAM_SCRIPTS_BY_TEACHER_QUERY,
  EXAM_SCRIPT_BOARD_QUERY,
  REMIND_EXAM_SCRIPT_BATCH,
  type ScriptBoardBatchT,
  type ScriptBoardRowT,
} from "../../graphql/examScriptBatches";
import { Badge, Body, Button, Card, Chip, Divider, Field, Loader, Muted, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthContext";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum, examTermLabel, routineSubjectLabel } from "../../lib/labels";
import { heldBatches, holderText, leftLabel, matchesSearch, phaseLabel, phaseTone, problemsOf, roundShort, type ProblemKind } from "../../lib/examBoardView";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamScriptBoard">;

type Tab = "SUBJECT" | "TEACHER" | "PROBLEMS";

export default function ExamScriptBoardScreen({ route, navigation }: Props): React.ReactElement {
  const { can } = useAuth();
  const allowed = can("exam_results:assign") || can("exam_results:settings");
  /** Give out / take back / remind are `exam_results:assign` actions (the server checks too). */
  const canAct = can("exam_results:assign");

  const [examsQ] = useQuery({ query: EXAMS_QUERY, variables: { academicYearId: null } });
  const exams = examsQ.data?.exams ?? [];
  const [curQ] = useQuery({ query: CURRENT_EXAM_ID_QUERY });
  const [selectedExam, setSelectedExam] = useState<string | null>(null);
  const examId = selectedExam ?? route.params?.examId ?? curQ.data?.currentExamId ?? exams[0]?.id ?? null;

  const [tab, setTab] = useState<Tab>("SUBJECT");
  const [boardQ, refetchBoard] = useQuery({
    query: EXAM_SCRIPT_BOARD_QUERY,
    variables: { examId: examId ?? "" },
    pause: !examId || !allowed,
    requestPolicy: "cache-and-network",
  });
  const rows = boardQ.data?.examScriptBoard ?? [];
  const [teacherQ, refetchTeacher] = useQuery({
    query: EXAM_SCRIPTS_BY_TEACHER_QUERY,
    variables: { examId: examId ?? "" },
    pause: !examId || !allowed || tab !== "TEACHER",
    requestPolicy: "cache-and-network",
  });
  const teachers = teacherQ.data?.examScriptsByTeacher ?? [];

  const [, cancelBatch] = useMutation(CANCEL_EXAM_SCRIPT_BATCH);
  const [, remindBatch] = useMutation(REMIND_EXAM_SCRIPT_BATCH);

  const [search, setSearch] = useState("");
  const [workLeftOnly, setWorkLeftOnly] = useState(false);
  const [openPaperId, setOpenPaperId] = useState<string | null>(route.params?.paperId ?? null);
  /** Arriving from a paper card on the Exam home: show just that paper (expanded) until "show all". */
  const [onlyPaperId, setOnlyPaperId] = useState<string | null>(route.params?.paperId ?? null);
  /** Remind feedback, shown next to the batch it is about. */
  const [notes, setNotes] = useState<Record<string, { text: string; ok: boolean }>>({});
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const subjectName = (r: ScriptBoardRowT): string => routineSubjectLabel(r.subject, r.classLevel);
  const shown = useMemo(
    () =>
      rows.filter(
        (r) =>
          (!onlyPaperId || r.paperId === onlyPaperId) &&
          matchesSearch(r, search, subjectName) &&
          (tab !== "SUBJECT" || !workLeftOnly || r.workLeft) &&
          (tab !== "PROBLEMS" || problemsOf(r).length > 0),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, search, workLeftOnly, tab, onlyPaperId],
  );

  function refresh(): void {
    refetchBoard({ requestPolicy: "network-only" });
    if (tab === "TEACHER") refetchTeacher({ requestPolicy: "network-only" });
  }

  async function onRemind(batchId: string): Promise<void> {
    setError(null); setOk(null); setBusy(true);
    const res = await remindBatch({ batchId });
    setBusy(false);
    if (res.error) return setNotes((n) => ({ ...n, [batchId]: { text: friendlyError(res.error!), ok: false } }));
    setNotes((n) => ({ ...n, [batchId]: { text: res.data?.remindExamScriptBatch ? STR.sbdReminded : STR.sbdRemindedToday, ok: true } }));
  }

  async function onTakeBack(batchId: string): Promise<void> {
    setError(null); setOk(null); setBusy(true);
    const res = await cancelBatch({ batchId, reason });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setCancelId(null); setReason("");
    refresh();
  }

  const openBatches = (r: ScriptBoardRowT): void =>
    navigation.navigate("ExamScriptBatches", { examId: examId ?? undefined, paperId: r.paperId, round: r.nextRound ?? undefined });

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

  const takeBackBox = (b: ScriptBoardBatchT): React.ReactElement =>
    cancelId === b.batchId ? (
      <View style={{ marginTop: space(2) }}>
        <Field label={STR.sbtReason} value={reason} onChangeText={setReason} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
          <Button title={STR.sbtTakeBackNow} variant="secondary" onPress={() => onTakeBack(b.batchId)} loading={busy} disabled={busy || !reason.trim()} />
          <Button title={STR.cancel} variant="ghost" onPress={() => { setCancelId(null); setReason(""); }} />
        </View>
      </View>
    ) : (
      <View style={{ marginTop: space(2) }}>
        <Button title={STR.sbtTakeBack} variant="ghost" onPress={() => { setCancelId(b.batchId); setReason(""); }} />
      </View>
    );

  return (
    <Screen scroll>
      {boardQ.error ? <Notice message={friendlyError(boardQ.error)} tone="danger" /> : null}
      {error ? <Notice message={error} tone="danger" /> : null}
      {ok ? <Notice message={ok} tone="ok" /> : null}
      <Muted>{STR.sbdIntro}</Muted>

      {exams.length > 1 ? (
        <Card>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
            {exams.map((e) => (
              <Chip
                key={e.id}
                label={`${e.name} · ${examTermLabel(e.term)}`}
                selected={e.id === examId}
                onPress={() => { setSelectedExam(e.id); setOpenPaperId(null); setOnlyPaperId(null); }}
              />
            ))}
          </View>
        </Card>
      ) : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
        <Chip label={STR.sbdTabSubject} selected={tab === "SUBJECT"} onPress={() => setTab("SUBJECT")} />
        <Chip label={STR.sbdTabTeacher} selected={tab === "TEACHER"} onPress={() => setTab("TEACHER")} />
        <Chip label={`${STR.sbdTabProblems}${rows.some((r) => problemsOf(r).length) ? ` (${bnNum(rows.filter((r) => problemsOf(r).length).length)})` : ""}`} selected={tab === "PROBLEMS"} onPress={() => setTab("PROBLEMS")} />
      </View>

      {tab !== "TEACHER" ? (
        <Card>
          <Field label={STR.sbdSearch} value={search} onChangeText={setSearch} placeholder={STR.sbdSearch} />
          {tab === "SUBJECT" ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(3) }}>
              <Chip label={STR.sbdWorkLeftOnly} selected={workLeftOnly} onPress={() => setWorkLeftOnly((v) => !v)} />
            </View>
          ) : null}
        </Card>
      ) : null}

      {tab === "TEACHER" ? (
        teacherQ.fetching && !teacherQ.data ? (
          <Loader label={STR.loading} />
        ) : teacherQ.error ? (
          <Notice message={friendlyError(teacherQ.error)} tone="danger" />
        ) : teachers.length === 0 ? (
          <Muted>{STR.sbdNoTeachers}</Muted>
        ) : (
          teachers.map((t) => (
            <Card key={t.teacherUserId}>
              <Body style={{ fontWeight: "700" }}>{t.teacherName ?? "—"}</Body>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                {t.leftCounts.map((c) => (
                  <Badge key={c.left} text={`${leftLabel(c.left)}: ${bnNum(c.count)}`} tone="warn" />
                ))}
                {t.open.length === 0 ? <Badge text={STR.sbdDoneBatches} tone="ok" /> : null}
              </View>
              {t.open.map((b) => (
                <View key={b.batchId} style={{ marginTop: space(3) }}>
                  <Divider />
                  <Body style={{ fontWeight: "600", marginTop: space(2) }}>
                    {b.className ?? "—"} · {routineSubjectLabel(b.subject, b.classLevel)} · {roundShort(b.round)}
                  </Body>
                  <Muted>
                    {leftLabel(b.left)} · {bnNum(b.saved)}/{bnNum(b.students)} · {bnNum(b.daysHeld)} {STR.sbdDays} {STR.sbdHeldFor}
                  </Muted>
                  {canAct ? (
                    <View style={{ marginTop: space(2), alignSelf: "flex-start" }}>
                      <Button title={STR.sbdRemind} variant="secondary" onPress={() => onRemind(b.batchId)} disabled={busy} />
                    </View>
                  ) : null}
                  {notes[b.batchId] ? <Notice message={notes[b.batchId].text} tone={notes[b.batchId].ok ? "ok" : "danger"} /> : null}
                </View>
              ))}
              {t.atOffice.length > 0 ? (
                <Muted style={{ marginTop: space(3) }}>
                  {STR.sbdAtOffice}: {t.atOffice.map((b) => `${b.className ?? "—"} ${routineSubjectLabel(b.subject, b.classLevel)}`).join(", ")}
                </Muted>
              ) : null}
              {t.done.length > 0 ? (
                <Muted style={{ marginTop: space(3) }}>
                  {STR.sbdDoneBatches}: {t.done.map((b) => `${b.className ?? "—"} ${routineSubjectLabel(b.subject, b.classLevel)}`).join(", ")}
                </Muted>
              ) : null}
            </Card>
          ))
        )
      ) : rows.length === 0 ? (
        <Muted>{STR.sbdNone}</Muted>
      ) : shown.length === 0 ? (
        <Muted>{tab === "PROBLEMS" ? STR.sbdNoProblems : STR.sbdNoMatch}</Muted>
      ) : (
        <>
          {onlyPaperId ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
              <Chip label={STR.sbdShowAll} onPress={() => setOnlyPaperId(null)} />
            </View>
          ) : null}
          <Muted>{bnNum(shown.length)}{STR.sbdCount}</Muted>
          {shown.map((r) => (
            <PaperCard
              key={r.paperId}
              row={r}
              expanded={openPaperId === r.paperId}
              showProblems={tab === "PROBLEMS"}
              canAct={canAct}
              busy={busy}
              onToggle={() => setOpenPaperId((cur) => (cur === r.paperId ? null : r.paperId))}
              onOpenBatches={() => openBatches(r)}
              onRemind={onRemind}
              notes={notes}
              takeBackBox={takeBackBox}
            />
          ))}
        </>
      )}
    </Screen>
  );
}

function problemText(kind: ProblemKind, row: ScriptBoardRowT): string {
  if (kind === "DIFFERENCES") return `${bnNum(row.openDifferences)} ${STR.sbdDiffs}`;
  if (kind === "CUSTODY") return STR.sbdCustodyBad;
  if (kind === "BLOCKED") return row.blockedReason ? `${STR.sbpBlocked}: ${row.blockedReason}` : STR.sbpBlocked;
  if (kind === "RECEIVE") return STR.sblReceive;
  return STR.sbdLateHold;
}

interface PaperCardProps {
  row: ScriptBoardRowT;
  expanded: boolean;
  showProblems: boolean;
  canAct: boolean;
  busy: boolean;
  onToggle: () => void;
  onOpenBatches: () => void;
  onRemind: (batchId: string) => void;
  notes: Record<string, { text: string; ok: boolean }>;
  takeBackBox: (b: ScriptBoardBatchT) => React.ReactElement;
}

function PaperCard({ row, expanded, showProblems, canAct, busy, onToggle, onOpenBatches, onRemind, notes, takeBackBox }: PaperCardProps): React.ReactElement {
  const title = `${row.className ?? "—"} · ${routineSubjectLabel(row.subject, row.classLevel)}`;
  const held = heldBatches(row);
  const problems = problemsOf(row);
  return (
    <Card>
      <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onToggle}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
          <Body style={{ flexShrink: 1, fontWeight: "700" }}>{title}</Body>
          <Badge text={phaseLabel(row.phase)} tone={phaseTone(row.phase)} />
        </View>
        <Muted>{bnNum(row.students)} {STR.sbdStudents}</Muted>
        {!row.tabulated
          ? row.rounds
              .filter((r) => r.notGivenOut > 0 && (r.round < 3 || r.assigned > 0))
              .map((r) => (
                <Muted key={r.round}>{roundShort(r.round)}: {STR.sbdNotGiven}: {bnNum(r.notGivenOut)}</Muted>
              ))
          : null}
        {(held.length ? held : row.batches).map((b) => (
          <Muted key={b.batchId}>{holderText(b)}</Muted>
        ))}
        {showProblems || problems.length > 0 ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
            {problems.map((k) => (
              <Badge key={k} text={problemText(k, row)} tone={k === "LATE" ? "warn" : "danger"} />
            ))}
          </View>
        ) : null}
      </Pressable>

      {expanded ? (
        <View style={{ marginTop: space(3) }}>
          <Divider />
          {row.batches.length === 0 ? <Muted style={{ marginTop: space(2) }}>{STR.sbpNotGiven}</Muted> : null}
          {row.batches.map((b) => (
            <View key={b.batchId} style={{ marginTop: space(3) }}>
              <Body style={{ fontWeight: "600" }}>{roundShort(b.round)} · {b.teacherName ?? "—"}</Body>
              <Muted>
                {bnNum(b.saved)}/{bnNum(b.students)} · {b.left ? leftLabel(b.left) : STR.sbdDoneBatches} · {bnNum(b.daysHeld)} {STR.sbdDays}
              </Muted>
              {canAct && b.left && !b.returnRecorded ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                  <Button title={STR.sbdRemind} variant="secondary" onPress={() => onRemind(b.batchId)} disabled={busy} />
                </View>
              ) : null}
              {notes[b.batchId] ? <Notice message={notes[b.batchId].text} tone={notes[b.batchId].ok ? "ok" : "danger"} /> : null}
              {canAct && (b.status === "ISSUED" || b.status === "ACCEPTED") ? takeBackBox(b) : null}
            </View>
          ))}
          <View style={{ marginTop: space(3), alignSelf: "flex-start" }}>
            <Button title={row.nextRound ? STR.sbdGive : STR.sbdOpenPaper} variant="secondary" onPress={onOpenBatches} />
          </View>
        </View>
      ) : null}
    </Card>
  );
}
