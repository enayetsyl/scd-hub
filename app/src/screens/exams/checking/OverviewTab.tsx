/**
 * OverviewTab — the "সারসংক্ষেপ" tab of "খাতা দেখা ও নম্বর" (exam UX job B, research 4.2).
 *
 *   A. Needs attention — a short list, each row a count and a tap to the right tab (a zero row is not shown)
 *   B. Progress — scripts given out / back at the Office, 2nd checks, papers locked
 *   C. Verbal (মৌখিক) marks in / waiting per class (owner 10.6)
 *   D. All papers — class · subject, phase, since, who holds it, why it is stuck; sorted by what needs action
 *
 * A paper opens the PaperPage (the `paperId` route param on this same tab). Everything is read from `examScriptBoard`
 * and summed here; no server change. A supervisor sees the same lists (read-only); the rows that point at the
 * Results tab are plain text for anyone who has no Results tab.
 */
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, View, useWindowDimensions } from "react-native";
import { useClient, useQuery } from "urql";
import { Badge, Body, Card, Chip, Field, Loader, Muted, Notice } from "../../../components/ui";
import { EXAM_ASSIGNMENTS_QUERY, EXAM_MARKS_QUERY, EXAM_PAPERS_QUERY } from "../../../graphql/operations";
import { EXAM_SCRIPT_BOARD_QUERY, type ScriptBoardRowT } from "../../../graphql/examScriptBatches";
import { STR, bnNum, routineSubjectLabel } from "../../../lib/labels";
import { friendlyError } from "../../../lib/errors";
import { matchesSearch, phaseLabel, phaseTone } from "../../../lib/examBoardView";
import type { CheckTab, CheckingAccess } from "../../../lib/examChecking";
import { paperTitle } from "../../../lib/examChecking";
import {
  attentionRows,
  daysSince,
  holderNames,
  oralPaperSets,
  progressOf,
  sortPapers,
  verbalPerClass,
  type AttentionKind,
} from "../../../lib/examOverview";
import { space } from "../../../theme/tokens";
import PaperPage from "./PaperPage";

export interface OverviewTabProps {
  examId: string | null;
  /** Set → show that paper's page instead of the lists. */
  paperId: string | null;
  access: CheckingAccess;
  /** Open a tab, or (with a paper id) the paper page on the Overview tab. */
  goTab: (t: CheckTab, paper?: string) => void;
}

const ATTN_LABEL: Record<AttentionKind, () => string> = {
  LATE: () => STR.eoLate,
  NOT_ACCEPTED: () => STR.eoNotAccepted,
  OFFICE_RECEIVE: () => STR.eoOfficeReceive,
  NOT_GIVEN: () => STR.eoNotGiven,
  SECOND_WAITING: () => STR.eoSecondWaiting,
  MISMATCH: () => STR.eoMismatch,
  READY_TO_LOCK: () => STR.eoReadyLock,
  VERBAL_WAITING: () => STR.eoVerbalWaiting,
};

const toneOf = (k: AttentionKind): "warn" | "danger" | "info" | "ok" =>
  k === "LATE" || k === "MISMATCH" ? "danger" : k === "READY_TO_LOCK" ? "ok" : "warn";

export default function OverviewTab({ examId, paperId, access, goTab }: OverviewTabProps): React.ReactElement {
  if (paperId) return <PaperPage examId={examId} paperId={paperId} access={access} onBack={() => goTab("overview")} goTab={goTab} />;
  return <OverviewLists examId={examId} access={access} goTab={goTab} />;
}

function OverviewLists({ examId, access, goTab }: Omit<OverviewTabProps, "paperId">): React.ReactElement {
  const results = access.tabs.includes("results");
  const { width } = useWindowDimensions();
  const wide = width >= 900;
  const client = useClient();

  const [boardQ] = useQuery({
    query: EXAM_SCRIPT_BOARD_QUERY,
    variables: { examId: examId ?? "" },
    pause: !examId || !access.area,
    requestPolicy: "cache-and-network",
  });
  const rows = boardQ.data?.examScriptBoard ?? [];
  const [papersQ] = useQuery({ query: EXAM_PAPERS_QUERY, variables: { examId: examId ?? "" }, pause: !examId || !access.area });
  const [dutiesQ] = useQuery({ query: EXAM_ASSIGNMENTS_QUERY, variables: { examId: examId ?? "" }, pause: !examId || !access.area });

  const now = useMemo(() => new Date(), [boardQ.data]);
  const oral = useMemo(() => oralPaperSets(papersQ.data?.examPapers ?? []), [papersQ.data]);

  // Verbal marks of papers that ALSO have a written part: read the ORAL marks (Principal / Office only — they are marks).
  const mixedIds = useMemo(() => [...oral.any].filter((id) => !oral.only.has(id)), [oral]);
  const [verbalIn, setVerbalIn] = useState<Map<string, boolean>>(new Map());
  useEffect(() => {
    if (!results || mixedIds.length === 0) return;
    let live = true;
    const size = new Map(rows.map((r) => [r.paperId, r.students]));
    void Promise.all(
      mixedIds.map(async (id) => {
        const res = await client.query(EXAM_MARKS_QUERY, { paperId: id }, { requestPolicy: "cache-and-network" }).toPromise();
        const have = new Set(
          (res.data?.examMarks ?? []).filter((m) => m.component === "ORAL" && (m.status === "PRESENT" || m.status === "ABSENT")).map((m) => m.studentId),
        );
        return [id, !res.error && have.size >= (size.get(id) ?? 0) && have.size > 0] as const;
      }),
    ).then((pairs) => {
      if (live) setVerbalIn(new Map(pairs));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results, mixedIds.join(","), rows.length]);

  const attention = useMemo(() => attentionRows(rows, { results }), [rows, results]);
  const progress = useMemo(() => progressOf(rows, oral.only), [rows, oral]);
  const verbal = useMemo(() => verbalPerClass(rows, oral.any, verbalIn), [rows, oral, verbalIn]);

  /** paperId → planned names (CHECKER = 1st check, RECHECKER = 2nd check). */
  const planned = useMemo(() => {
    const m = new Map<string, { first: string | null; second: string | null }>();
    for (const a of dutiesQ.data?.examAssignments ?? []) {
      if (!a.paperId || !a.userName) continue;
      const cur = m.get(a.paperId) ?? { first: null, second: null };
      if (a.role === "CHECKER") cur.first = a.userName;
      else if (a.role === "RECHECKER") cur.second = a.userName;
      m.set(a.paperId, cur);
    }
    return m;
  }, [dutiesQ.data]);

  const [cls, setCls] = useState<string | null>(null);
  const [workOnly, setWorkOnly] = useState(false);
  const [search, setSearch] = useState("");
  const subjectName = (r: ScriptBoardRowT): string => routineSubjectLabel(r.subject, r.classLevel);
  const classChips = useMemo(() => {
    const by = new Map<string, { label: string; level: number }>();
    for (const r of rows) by.set(r.classId, { label: r.className ?? "—", level: r.classLevel ?? 999 });
    return [...by.entries()].sort((a, b) => a[1].level - b[1].level).map(([id, v]) => ({ id, label: v.label }));
  }, [rows]);
  const papers = useMemo(
    () =>
      sortPapers(
        rows.filter(
          (r) => (!cls || r.classId === cls) && (!workOnly || r.workLeft) && matchesSearch(r, search, subjectName),
        ),
        now,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, cls, workOnly, search, now],
  );

  if (!examId) return <Muted>{STR.eoNoExam}</Muted>;
  if (boardQ.fetching && !boardQ.data) return <Loader label={STR.loading} />;
  if (boardQ.error) return <Notice message={friendlyError(boardQ.error)} tone="danger" />;

  const step = (label: string, big: string, sub?: string): React.ReactElement => (
    <View key={label} style={{ flexGrow: 1, flexBasis: 140, minWidth: 130 }}>
      <Muted style={{ fontSize: 12 }}>{label}</Muted>
      <Body style={{ fontWeight: "700", fontSize: 18 }}>{big}</Body>
      {sub ? <Muted style={{ fontSize: 12 }}>{sub}</Muted> : null}
    </View>
  );
  const of = (a: number, b: number): string => `${bnNum(a)} / ${bnNum(b)}`;

  return (
    <>
      <View style={{ flexDirection: wide ? "row" : "column", gap: space(3), alignItems: "stretch" }}>
        <Card style={{ flex: wide ? 1 : undefined }}>
          <Body style={{ fontWeight: "700" }}>{STR.eoAttnTitle}</Body>
          {attention.length === 0 ? (
            <Muted style={{ marginTop: space(2) }}>{STR.eoAttnEmpty}</Muted>
          ) : (
            attention.map((a) => {
              const canOpen = access.tabs.includes(a.tab) && a.tab !== "overview";
              const inner = (
                <View style={{ flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: space(2) }}>
                  <Badge text={bnNum(a.count)} tone={toneOf(a.kind)} />
                  <View style={{ flexShrink: 1, flexGrow: 1 }}>
                    <Body>
                      {ATTN_LABEL[a.kind]()}
                      {a.scripts > 0 ? ` (${bnNum(a.scripts)} ${STR.eoScripts})` : ""}
                    </Body>
                  </View>
                  {canOpen ? <Muted>›</Muted> : null}
                </View>
              );
              return canOpen ? (
                <Pressable key={a.kind} accessibilityRole="button" onPress={() => goTab(a.tab)}>
                  {inner}
                </Pressable>
              ) : (
                <View key={a.kind}>{inner}</View>
              );
            })
          )}
        </Card>

        <Card style={{ flex: wide ? 1 : undefined }}>
          <Body style={{ fontWeight: "700" }}>{STR.eoProgTitle}</Body>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(3), marginTop: space(2) }}>
            {step(STR.eoPGiven, of(progress.givenOut, progress.scripts), STR.eoScripts)}
            {step(STR.eoPBack, of(progress.back, progress.scripts), STR.eoScripts)}
            {step(STR.eoP2nd, of(progress.secondDone, progress.scripts), STR.eoScripts)}
            {step(STR.eoPLocked, of(progress.locked, progress.papers), progress.ready > 0 ? `${bnNum(progress.ready)} ${STR.eoReadyShort}` : undefined)}
          </View>
        </Card>
      </View>

      <Card>
        <Body style={{ fontWeight: "700" }}>{STR.eoVerbTitle}</Body>
        <Muted style={{ marginTop: space(1) }}>{STR.eoVerbHint}</Muted>
        {verbal.length === 0 ? (
          <Muted style={{ marginTop: space(2) }}>{STR.eoVerbNone}</Muted>
        ) : (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
            {verbal.map((v) => (
              <Badge
                key={v.classId}
                text={`${v.className}: ${bnNum(v.inCount)}/${bnNum(v.papers)} ${v.inCount === v.papers ? STR.eoVerbIn : STR.eoVerbWaiting}`}
                tone={v.inCount === v.papers ? "ok" : "warn"}
              />
            ))}
          </View>
        )}
      </Card>

      <Card>
        <Body style={{ fontWeight: "700" }}>{STR.eoPapersTitle}</Body>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
          <Chip label={STR.eoAllClasses} selected={cls === null} onPress={() => setCls(null)} />
          {classChips.map((c) => (
            <Chip key={c.id} label={c.label} selected={cls === c.id} onPress={() => setCls(c.id)} />
          ))}
          <Chip label={STR.sbdWorkLeftOnly} selected={workOnly} onPress={() => setWorkOnly((v) => !v)} />
        </View>
        <View style={{ marginTop: space(2) }}>
          <Field label={STR.eoSearch} value={search} onChangeText={setSearch} />
        </View>
      </Card>

      {rows.length === 0 ? (
        <Muted>{STR.sbdNone}</Muted>
      ) : papers.length === 0 ? (
        <Muted>{STR.sbdNoMatch}</Muted>
      ) : (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(3) }}>
          {papers.map((r) => {
            const who = holderNames(r);
            const since = daysSince(r.phaseSince, now);
            const plan = planned.get(r.paperId);
            const notGiven = r.nextRound != null && !r.tabulated && r.batches.every((b) => b.round !== r.nextRound);
            const planName = r.nextRound === 2 ? plan?.second : plan?.first;
            return (
              <Card key={r.paperId} onPress={() => goTab("overview", r.paperId)} style={{ flexGrow: 1, flexBasis: 300, minWidth: 260 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
                  <Body style={{ flexShrink: 1, fontWeight: "700" }}>{paperTitle(r.className, subjectName(r))}</Body>
                  <Badge text={phaseLabel(r.phase)} tone={phaseTone(r.phase)} />
                </View>
                <Muted>
                  {bnNum(r.students)} {STR.sbdStudents}
                  {since != null && !r.tabulated ? ` · ${STR.eoColSince}: ${bnNum(since)} ${STR.sbdDays}` : ""}
                </Muted>
                {!r.tabulated ? (
                  <Muted>
                    {STR.eoWith}: {who.length ? who.join(", ") : STR.eoAtOffice}
                    {notGiven && planName ? ` · ${STR.eoPlanned}: ${planName}` : ""}
                  </Muted>
                ) : null}
                {r.openDifferences > 0 ? <Muted>{bnNum(r.openDifferences)} {STR.eoOpenMis}</Muted> : null}
                {r.phase === "BLOCKED" && r.blockedReason ? (
                  <Muted>
                    {STR.sbpBlocked}: {r.blockedReason}
                  </Muted>
                ) : null}
              </Card>
            );
          })}
        </View>
      )}
    </>
  );
}
