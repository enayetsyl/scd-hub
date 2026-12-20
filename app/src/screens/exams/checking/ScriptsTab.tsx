/**
 * ScriptsTab — "খাতা কার কাছে" (Scripts), tab 2 of "খাতা দেখা ও নম্বর" (exam UX job C, research 4.3).
 *
 * Three views over one exam: By teacher (default) / By paper / Not given out. Bundles are sorted by days held
 * (most first) and a bundle held more than LATE_DAYS is flagged "দেরি". Filters: class, check (1st / 2nd), state.
 * Row buttons (only when `access.act`; a supervisor sees none): Remind, Take back (reason + confirm), Receive
 * (the Office count), Hand in for the teacher (reason). "Give out scripts" opens the Give-out form (job A's
 * class → subject chips); from a Not-given-out row or a paper block it opens pre-filled (paper + check).
 *
 * Data: `examScriptBoard` (one query; bundles carry teacher, days held, stage, what is left). The board
 * bundle has no accepted-on / handed-in-on dates and no planned teacher — those need a server add and are
 * not shown here. "Given on" is the bundle's issue date.
 *
 * Counting, sorting and the button rules live in lib/examScriptsTab.ts (unit-tested).
 */
import React, { useMemo, useState } from "react";
import { ScrollView, View, useWindowDimensions } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import {
  CANCEL_EXAM_SCRIPT_BATCH,
  EXAM_SCRIPT_BOARD_QUERY,
  FORCE_SUBMIT_EXAM_SCRIPT_BATCH,
  RECEIVE_EXAM_SCRIPT_BATCH,
  REMIND_EXAM_SCRIPT_BATCH,
} from "../../../graphql/examScriptBatches";
import { Badge, Body, Button, Card, Chip, Divider, Field, Loader, Muted, Notice } from "../../../components/ui";
import { friendlyError } from "../../../lib/errors";
import { STR, bnNum, isoDateLabel, routineSubjectLabel } from "../../../lib/labels";
import { leftLabel, roundShort } from "../../../lib/examBoardView";
import { paperTitle, type CheckingAccess } from "../../../lib/examChecking";
import {
  NO_FILTERS,
  applyFilters,
  classOptions,
  flattenBundles,
  groupByPaper,
  groupByTeacher,
  notGivenRows,
  rowActions,
  summarize,
  type ScriptFilters,
  type ScriptRow,
  type ScriptState,
  type ScriptsView,
  type RoundFilter,
} from "../../../lib/examScriptsTab";
import { space } from "../../../theme/tokens";
import type { ExamsStackParamList } from "../../../navigation/types";

const fill = (s: string, vars: Record<string, string | number>): string =>
  Object.entries(vars).reduce((acc, [k, v]) => acc.replace(`{${k}}`, typeof v === "number" ? bnNum(v) : v), s);

/** Which row panel is open, and for which bundle. */
type Panel = { kind: "takeBack" | "receive" | "handIn"; batchId: string } | null;

const STATES: Array<[ScriptState, () => string]> = [
  ["all", () => STR.sctStateAll],
  ["teacher", () => STR.sctStateTeacher],
  ["handedIn", () => STR.sctStateHandedIn],
  ["office", () => STR.sctStateOffice],
  ["late", () => STR.sctStateLate],
];

export interface ScriptsTabProps {
  examId: string | null;
  access: CheckingAccess;
  /** A paper opened from another tab: show its bundles only, until "show all". */
  paperId?: string | null;
}

export function ScriptsTab({ examId, access, paperId }: ScriptsTabProps): React.ReactElement {
  const navigation = useNavigation<NativeStackNavigationProp<ExamsStackParamList>>();
  const wide = useWindowDimensions().width >= 900;

  const [boardQ, refetch] = useQuery({
    query: EXAM_SCRIPT_BOARD_QUERY,
    variables: { examId: examId ?? "" },
    pause: !examId || !access.area,
    requestPolicy: "cache-and-network",
  });
  const board = useMemo(() => boardQ.data?.examScriptBoard ?? [], [boardQ.data]);
  const all = useMemo(() => flattenBundles(board), [board]);

  const [view, setView] = useState<ScriptsView>("teacher");
  const [filters, setFilters] = useState<ScriptFilters>(NO_FILTERS);
  const [onlyPaper, setOnlyPaper] = useState<string | null>(paperId ?? null);
  React.useEffect(() => setOnlyPaper(paperId ?? null), [paperId, examId]);
  const set = (p: Partial<ScriptFilters>): void => setFilters((f) => ({ ...f, ...p }));

  const [, remind] = useMutation(REMIND_EXAM_SCRIPT_BATCH);
  const [, cancel] = useMutation(CANCEL_EXAM_SCRIPT_BATCH);
  const [, receive] = useMutation(RECEIVE_EXAM_SCRIPT_BATCH);
  const [, force] = useMutation(FORCE_SUBMIT_EXAM_SCRIPT_BATCH);

  const [panel, setPanel] = useState<Panel>(null);
  const [text, setText] = useState("");
  const [count, setCount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, { text: string; ok: boolean }>>({});

  const rows = useMemo(
    () => applyFilters(onlyPaper ? all.filter((r) => r.paperId === onlyPaper) : all, filters),
    [all, filters, onlyPaper],
  );
  const summary = useMemo(() => summarize(all), [all]);
  const classes = useMemo(() => classOptions(all, board), [all, board]);
  const teacherGroups = useMemo(() => groupByTeacher(rows), [rows]);
  const paperGroups = useMemo(() => groupByPaper(rows), [rows]);
  const waiting = useMemo(
    () => notGivenRows(onlyPaper ? board.filter((b) => b.paperId === onlyPaper) : board, filters),
    [board, filters, onlyPaper],
  );

  const giveOut = (p?: { paperId: string; round: number }): void =>
    navigation.navigate("ExamScriptBatches", { examId: examId ?? undefined, paperId: p?.paperId, round: p?.round });

  const open = (kind: "takeBack" | "receive" | "handIn", r: ScriptRow): void => {
    setPanel({ kind, batchId: r.batchId });
    setText("");
    setCount("");
    setError(null);
  };
  const close = (): void => { setPanel(null); setText(""); setCount(""); setError(null); };

  async function run(batchId: string, fn: () => Promise<{ error?: Parameters<typeof friendlyError>[0] }>): Promise<void> {
    setError(null);
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    close();
    setNotes((n) => ({ ...n, [batchId]: { text: STR.saved, ok: true } }));
    refetch({ requestPolicy: "network-only" });
  }

  async function onRemind(batchId: string): Promise<void> {
    setBusy(true);
    const res = await remind({ batchId });
    setBusy(false);
    setNotes((n) => ({
      ...n,
      [batchId]: res.error
        ? { text: friendlyError(res.error), ok: false }
        : { text: res.data?.remindExamScriptBatch ? STR.sbdReminded : STR.sbdRemindedToday, ok: true },
    }));
  }

  if (!access.area) return <Notice message={STR.noPermission} tone="danger" />;
  if (!examId) return <Muted>{STR.exNoExams}</Muted>;
  if (boardQ.fetching && !boardQ.data) return <Loader label={STR.loading} />;

  const lateBadge = <Badge text={`⚠ ${STR.sctLate}`} tone="danger" />;

  /** The panel under a row: reason / count field and the confirm button. */
  const panelFor = (r: ScriptRow): React.ReactElement | null => {
    if (!panel || panel.batchId !== r.batchId) return null;
    const who = r.teacherName ?? "—";
    if (panel.kind === "receive") {
      const n = Number(count);
      const valid = count.trim() !== "" && Number.isInteger(n) && n >= 0;
      return (
        <View style={{ marginTop: space(2) }}>
          <Field label={STR.sctReceiveAsk} value={count} onChangeText={setCount} keyboardType="numeric" />
          {valid && n !== r.students ? <Field label={STR.exDisputeNote} value={text} onChangeText={setText} /> : null}
          <PanelButtons
            ok={STR.mkReceive}
            busy={busy}
            disabled={!valid}
            onOk={() => run(r.batchId, () => receive({ batchId: r.batchId, countedCount: n, note: n !== r.students ? text : null }))}
            onCancel={close}
          />
        </View>
      );
    }
    const isTake = panel.kind === "takeBack";
    // Hand in: marks not yet saved are only left out when the person says so (never silently).
    const unsaved = isTake ? 0 : Math.max(0, r.students - r.saved);
    return (
      <View style={{ marginTop: space(2) }}>
        <Muted>{isTake ? fill(STR.sctTakeBackAsk, { n: r.students, who }) : STR.sctHandInAsk}</Muted>
        {unsaved > 0 ? <Notice message={fill(STR.sctUnsavedWarn, { n: bnNum(unsaved) })} tone="danger" /> : null}
        <Field label={STR.sbtReason} value={text} onChangeText={setText} />
        <PanelButtons
          ok={isTake ? STR.sbtTakeBackNow : unsaved > 0 ? fill(STR.sctHandInLeave, { n: bnNum(unsaved) }) : STR.sbtForceNow}
          busy={busy}
          disabled={!text.trim()}
          onOk={() =>
            run(r.batchId, () =>
              isTake
                ? cancel({ batchId: r.batchId, reason: text })
                : force({ batchId: r.batchId, reason: text, leaveUnsaved: unsaved > 0 }),
            )
          }
          onCancel={close}
        />
      </View>
    );
  };

  const buttons = (r: ScriptRow): React.ReactElement | null => {
    const a = rowActions(r, access.act);
    if (!a.remind && !a.takeBack && !a.receive && !a.handIn) return null;
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
        {a.receive ? <Button title={STR.mkReceive} onPress={() => open("receive", r)} disabled={busy} /> : null}
        {a.remind ? <Button title={STR.sbdRemind} variant="secondary" onPress={() => onRemind(r.batchId)} disabled={busy} /> : null}
        {a.handIn ? <Button title={STR.sbtForce} variant="ghost" onPress={() => open("handIn", r)} disabled={busy} /> : null}
        {a.takeBack ? <Button title={STR.sbtTakeBack} variant="ghost" onPress={() => open("takeBack", r)} disabled={busy} /> : null}
      </View>
    );
  };

  /** One bundle. Phone: a card line stack. Web: the same facts in one row of columns. */
  const bundle = (r: ScriptRow, withTeacherName: boolean): React.ReactElement => {
    const title = paperTitle(r.className, routineSubjectLabel(r.subject, r.classLevel));
    const cols: Array<[string, string]> = [
      [STR.sctScripts, bnNum(r.students)],
      [STR.sctDone, `${bnNum(r.saved)}/${bnNum(r.students)}`],
      [STR.sctGivenOn, isoDateLabel(r.issuedAt)],
      [STR.sctDaysHeld, r.left === "RECEIVE" ? "–" : bnNum(r.daysHeld)],
    ];
    return (
      <View key={r.batchId} style={{ marginTop: space(3) }}>
        <Divider />
        {wide ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: space(3), marginTop: space(2), flexWrap: "wrap" }}>
            <View style={{ flex: 3, minWidth: 180 }}>
              <Body style={{ fontWeight: "600" }}>{withTeacherName ? `${r.teacherName ?? "—"} · ${title}` : title}</Body>
            </View>
            <View style={{ flex: 1, minWidth: 50 }}>
              <Muted style={{ fontSize: 11 }}>{STR.sctCheck}</Muted>
              <Body>{roundShort(r.round)}</Body>
            </View>
            {cols.map(([k, v]) => (
              <View key={k} style={{ flex: 1, minWidth: 70 }}>
                <Muted style={{ fontSize: 11 }}>{k}</Muted>
                <Body>{v}</Body>
              </View>
            ))}
            <View style={{ flex: 2, minWidth: 140 }}>
              <Muted style={{ fontSize: 11 }}>{STR.sctLeft}</Muted>
              <View style={{ flexDirection: "row", gap: space(2), alignItems: "center", flexWrap: "wrap" }}>
                <Body>{leftLabel(r.left)}</Body>
                {r.late ? lateBadge : null}
              </View>
            </View>
          </View>
        ) : (
          <View style={{ marginTop: space(2) }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
              <Body style={{ flexShrink: 1, fontWeight: "600" }}>{withTeacherName ? `${r.teacherName ?? "—"} · ${title}` : title}</Body>
              {r.late ? lateBadge : null}
            </View>
            <Muted>
              {roundShort(r.round)} · {bnNum(r.saved)}/{bnNum(r.students)} · {isoDateLabel(r.issuedAt)}
              {r.left === "RECEIVE" ? "" : ` · ${bnNum(r.daysHeld)} ${STR.sbdDays}`}
            </Muted>
            <Muted>{leftLabel(r.left)}</Muted>
          </View>
        )}
        {buttons(r)}
        {panelFor(r)}
        {notes[r.batchId] ? <Notice message={notes[r.batchId].text} tone={notes[r.batchId].ok ? "ok" : "danger"} /> : null}
      </View>
    );
  };

  const filterRow = (children: React.ReactNode): React.ReactElement => (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space(2) }}>
      {children}
    </ScrollView>
  );

  return (
    <>
      <Card>
        <Body style={{ fontWeight: "700" }}>{fill(STR.sctSummary, { scripts: summary.scripts, teachers: summary.teachers })}</Body>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
          {summary.late > 0 ? <Badge text={`⚠ ${fill(STR.sctLateN, { n: summary.late })}`} tone="danger" /> : null}
          {summary.notAccepted > 0 ? <Badge text={fill(STR.sctNotAcceptedN, { n: summary.notAccepted })} tone="warn" /> : null}
          {summary.forOffice > 0 ? <Badge text={fill(STR.sctOfficeN, { n: summary.forOffice })} tone="warn" /> : null}
        </View>
        {access.act ? (
          <View style={{ alignSelf: "flex-start", marginTop: space(3) }}>
            <Button title={STR.ecGiveOut} onPress={() => giveOut()} />
          </View>
        ) : null}
      </Card>

      {filterRow(
        <>
          <Chip label={STR.sctByTeacher} selected={view === "teacher"} onPress={() => setView("teacher")} />
          <Chip label={STR.sctByPaper} selected={view === "paper"} onPress={() => setView("paper")} />
          <Chip label={STR.sctNotGiven} selected={view === "notGiven"} onPress={() => setView("notGiven")} />
        </>,
      )}

      {filterRow(
        <>
          <Chip label={STR.sctAllClasses} selected={!filters.classId} onPress={() => set({ classId: null })} />
          {classes.map((c) => (
            <Chip key={c.classId} label={c.label} selected={filters.classId === c.classId} onPress={() => set({ classId: c.classId })} />
          ))}
        </>,
      )}
      {filterRow(
        <>
          {(["all", 1, 2] as RoundFilter[]).map((rd) => (
            <Chip
              key={String(rd)}
              label={rd === "all" ? STR.sctAllRounds : fill(STR.sctCheckN, { r: roundShort(rd) })}
              selected={filters.round === rd}
              onPress={() => set({ round: rd })}
            />
          ))}
          {view !== "notGiven"
            ? STATES.map(([s, label]) => <Chip key={s} label={label()} selected={filters.state === s} onPress={() => set({ state: s })} />)
            : null}
        </>,
      )}

      {onlyPaper ? (
        <View style={{ alignSelf: "flex-start" }}>
          <Chip label={STR.sbdShowAll} onPress={() => setOnlyPaper(null)} />
        </View>
      ) : null}
      {boardQ.error ? <Notice message={friendlyError(boardQ.error)} tone="danger" /> : null}
      {error ? <Notice message={error} tone="danger" /> : null}

      {view === "teacher" ? (
        teacherGroups.length === 0 ? (
          <Muted>{all.some((r) => r.left !== null) ? STR.sctNoBundlesFilter : STR.sctNoBundles}</Muted>
        ) : (
          teacherGroups.map((g) => (
            <Card key={g.teacherUserId}>
              <Body style={{ fontWeight: "700" }}>
                {g.teacherName ?? "—"} <Muted>· {bnNum(g.open.length)} · {bnNum(g.scripts)} {STR.sctScripts}</Muted>
              </Body>
              {g.open.map((r) => bundle(r, false))}
              {g.done.length > 0 ? (
                <Muted style={{ marginTop: space(3) }}>
                  {fill(STR.sctDoneN, { n: g.done.length })}:{" "}
                  {g.done.map((r) => `${paperTitle(r.className, routineSubjectLabel(r.subject, r.classLevel))} (${roundShort(r.round)})`).join(" · ")}
                </Muted>
              ) : null}
            </Card>
          ))
        )
      ) : view === "paper" ? (
        paperGroups.length === 0 ? (
          <Muted>{all.some((r) => r.left !== null) ? STR.sctNoBundlesFilter : STR.sctNoBundles}</Muted>
        ) : (
          paperGroups.map((g) => (
            <Card key={g.paperId}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
                <Body style={{ flexShrink: 1, fontWeight: "700" }}>{paperTitle(g.className, routineSubjectLabel(g.subject, g.classLevel))}</Body>
                {access.act ? (
                  <Button
                    title={STR.sctGiveOutRow}
                    variant="secondary"
                    onPress={() => giveOut({ paperId: g.paperId, round: board.find((b) => b.paperId === g.paperId)?.nextRound ?? 1 })}
                  />
                ) : null}
              </View>
              {g.open.map((r) => bundle(r, true))}
            </Card>
          ))
        )
      ) : waiting.length === 0 ? (
        <Muted>{STR.sctNoneWaiting}</Muted>
      ) : (
        waiting.map((w) => (
          <Card key={`${w.paperId}-${w.round}`}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
              <View style={{ flexShrink: 1 }}>
                <Body style={{ fontWeight: "600" }}>{paperTitle(w.className, routineSubjectLabel(w.subject, w.classLevel))}</Body>
                <Muted>
                  {roundShort(w.round)} · {fill(STR.sctWaitingN, { n: w.waiting })}
                </Muted>
              </View>
              {access.act ? <Button title={STR.sctGiveOutRow} onPress={() => giveOut({ paperId: w.paperId, round: w.round })} /> : null}
            </View>
          </Card>
        ))
      )}
    </>
  );
}

function PanelButtons(props: { ok: string; busy: boolean; disabled: boolean; onOk: () => void; onCancel: () => void }): React.ReactElement {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
      <Button title={props.ok} variant="secondary" onPress={props.onOk} loading={props.busy} disabled={props.busy || props.disabled} />
      <Button title={STR.cancel} variant="ghost" onPress={props.onCancel} />
    </View>
  );
}
