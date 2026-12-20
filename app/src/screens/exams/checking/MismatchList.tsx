/**
 * One mismatch list for the whole exam (research 4.4): grouped by paper, filters class + Open / Decided.
 * Decide in the row (Keep 1st · Take 2nd · Other mark; an absent case asks "did the student sit the exam?")
 * — only when `act`. A mark changes only when someone decides. Phone and web share one wrapping layout.
 */
import React, { useMemo, useState } from "react";
import { View } from "react-native";
import { useMutation } from "urql";
import { DECIDE_EXAM_CHECK_DIFFERENCE } from "../../../graphql/examScriptBatches";
import { Badge, Body, Button, Card, Chip, Field, Muted, Notice } from "../../../components/ui";
import { friendlyError } from "../../../lib/errors";
import { STR, bnNum, isoDateLabel } from "../../../lib/labels";
import { cleanMarkText, isHalfMark, markNum } from "../../../lib/markInput";
import { paperTitle } from "../../../lib/examChecking";
import {
  ABSENT_KEY,
  filterMismatches,
  groupByPaper,
  markGap,
  mismatchClassChips,
  mismatchCounts,
  type MismatchRow,
  type MismatchState,
} from "../../../lib/examChecksTab";
import { space } from "../../../theme/tokens";

const nth = (r: number): string => (r === 1 ? STR.sbdR1 : r === 2 ? STR.sbdR2 : STR.sbdR3);
const rk = (d: MismatchRow["difference"]): string => `${d.studentId}:${d.key}`;
const sign = (n: number): string => `${n > 0 ? "+" : n < 0 ? "−" : ""}${bnNum(Math.abs(n))}`;

function decidedText(d: MismatchRow["difference"]): string {
  if (d.dismissed) return STR.dfDismissed;
  if (d.key === ABSENT_KEY) return d.keptAbsent ? STR.cktStayedAbsent : STR.cktSatDone;
  if (d.decidedMark === null) return STR.cktDecidedOk;
  const hit = d.checks.find((c) => c.mark === d.decidedMark);
  const mark = bnNum(d.decidedMark);
  if (hit) return `${STR.cktTookNth.replace("{n}", nth(hit.round))} (${mark})`;
  if (d.decidedMark === d.firstMark) return `${STR.cktKept1st} (${mark})`;
  return `${STR.cktOtherDone} (${mark})`;
}

export function MismatchList({
  rows,
  act,
  onChanged,
  onMore,
}: {
  rows: MismatchRow[];
  act: boolean;
  onChanged: () => void;
  onMore: (paperId: string) => void;
}): React.ReactElement {
  const [state, setState] = useState<MismatchState>("open");
  const [classId, setClassId] = useState<string | null>(null);
  const [other, setOther] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [, decide] = useMutation(DECIDE_EXAM_CHECK_DIFFERENCE);

  const counts = useMemo(() => mismatchCounts(rows), [rows]);
  const chips = useMemo(() => mismatchClassChips(rows, state), [rows, state]);
  const picked = classId && chips.some((c) => c.classId === classId) ? classId : null;
  const groups = useMemo(() => groupByPaper(filterMismatches(rows, state, picked)), [rows, state, picked]);

  async function onDecide(r: MismatchRow, vars: { mark?: number; present?: boolean }): Promise<void> {
    if (!act) return;
    const d = r.difference;
    setError(null);
    if (vars.mark !== undefined) {
      if (!isHalfMark(vars.mark) || vars.mark < 0) return setError(STR.mkWhole);
      if (d.maxMarks !== null && vars.mark > d.maxMarks) return setError(`${STR.mkOverMax} (${bnNum(d.maxMarks)})`);
    }
    setBusy(true);
    const res = await decide({
      paperId: r.paperId,
      studentId: d.studentId,
      key: d.key,
      mark: vars.mark ?? null,
      present: vars.present ?? null,
      dismiss: null,
      note: null,
    });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    onChanged();
  }

  return (
    <View style={{ gap: space(3) }}>
      <Muted>{STR.cktMmCount.replace("{found}", bnNum(rows.length)).replace("{done}", bnNum(counts.decided)).replace("{open}", bnNum(counts.open))}</Muted>
      <Muted>{STR.cktMmNote}</Muted>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
        <Chip label={STR.cktOpenN.replace("{n}", bnNum(counts.open))} selected={state === "open"} onPress={() => setState("open")} />
        <Chip label={STR.cktDecidedN.replace("{n}", bnNum(counts.decided))} selected={state === "decided"} onPress={() => setState("decided")} />
      </View>
      {chips.length > 1 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
          <Chip label={STR.cktAllClasses} selected={!picked} onPress={() => setClassId(null)} />
          {chips.map((c) => (
            <Chip key={c.classId} label={`${c.label} (${bnNum(c.count)})`} selected={picked === c.classId} onPress={() => setClassId(c.classId)} />
          ))}
        </View>
      ) : null}
      {error ? <Notice message={error} tone="danger" /> : null}

      {groups.length === 0 ? (
        <Card>
          <Muted>{state === "open" ? STR.cktMmNoneOpen : STR.cktMmNoneDecided}</Muted>
        </Card>
      ) : (
        groups.map((g) => (
          <Card key={g.paperId}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
              <Body style={{ fontWeight: "700" }}>
                {paperTitle(g.className, g.subject)} ({bnNum(g.rows.length)})
              </Body>
              {act ? <Button title={STR.cktMoreOptions} variant="ghost" onPress={() => onMore(g.paperId)} /> : null}
            </View>
            {g.rows.map((r) => {
              const d = r.difference;
              const k = rk(d);
              const absent = d.key === ABSENT_KEY;
              const gap = markGap(d);
              const checks = [...d.checks].sort((a, b) => a.round - b.round);
              return (
                <View key={k} style={{ marginTop: space(3), gap: space(1) }}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: space(2) }}>
                    <View style={{ flexShrink: 1 }}>
                      <Body style={{ fontWeight: "700" }}>
                        {d.name} <Muted>{d.schoolId}</Muted>
                      </Body>
                      <Muted>
                        {absent ? STR.cktAbsent : `${STR.cktQuestion} ${d.key === "__total" ? STR.ckTotalBox : d.label}`}
                        {d.maxMarks !== null && !absent ? ` · ${STR.cktOutOf} ${bnNum(d.maxMarks)}` : ""}
                      </Muted>
                    </View>
                    <Badge text={d.open ? STR.dfOpen : STR.dfDecided} tone={d.open ? "warn" : "ok"} />
                  </View>

                  {/* The marks side by side: each check's number and the teacher's name. */}
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(4) }}>
                    <View>
                      <Muted>
                        {STR.cktCol1stCheck}
                        {d.firstByName ? ` (${d.firstByName})` : ""}
                      </Muted>
                      <Body style={{ fontWeight: "700" }}>{absent ? STR.cktAbsent : d.firstMark === null ? "—" : bnNum(d.firstMark)}</Body>
                    </View>
                    {checks.map((c) => (
                      <View key={c.round}>
                        <Muted>
                          {STR.cktColNthCheck.replace("{n}", nth(c.round))}
                          {c.byName ? ` (${c.byName})` : ""}
                        </Muted>
                        <Body style={{ fontWeight: "700" }}>{absent ? STR.cktSatShort : c.mark === null ? "—" : bnNum(c.mark)}</Body>
                      </View>
                    ))}
                    {gap !== null ? (
                      <View>
                        <Muted>{STR.cktColGap}</Muted>
                        <Body style={{ fontWeight: "700" }}>{sign(gap)}</Body>
                      </View>
                    ) : null}
                  </View>

                  {!d.open ? (
                    <Muted>
                      ✓ {decidedText(d)}
                      {d.decidedByName || d.decidedAt
                        ? ` · ${STR.cktDecidedBy.replace("{who}", d.decidedByName ?? "—").replace("{when}", d.decidedAt ? isoDateLabel(d.decidedAt) : "")}`
                        : ""}
                    </Muted>
                  ) : act ? (
                    absent ? (
                      <View style={{ gap: space(2) }}>
                        <Muted>{STR.cktAbsentAsk}</Muted>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
                          <Button title={STR.cktYesSat} onPress={() => onDecide(r, { present: true })} disabled={busy} />
                          <Button title={STR.cktNoAbsent} variant="secondary" onPress={() => onDecide(r, { present: false })} disabled={busy} />
                        </View>
                      </View>
                    ) : (
                      <View style={{ gap: space(2) }}>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
                          {(d.standingMark ?? d.firstMark) !== null ? (
                            <Button
                              title={STR.cktKeepFirst}
                              variant="secondary"
                              onPress={() => onDecide(r, { mark: (d.standingMark ?? d.firstMark) as number })}
                              disabled={busy}
                            />
                          ) : null}
                          {checks.map((c) =>
                            c.mark === null ? null : (
                              <Button
                                key={c.round}
                                title={STR.cktTakeNth.replace("{n}", nth(c.round))}
                                onPress={() => onDecide(r, { mark: c.mark as number })}
                                disabled={busy}
                              />
                            ),
                          )}
                        </View>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", gap: space(2) }}>
                          <View style={{ minWidth: 140, flexShrink: 1 }}>
                            <Field
                              label={STR.cktOtherMark}
                              value={other[k] ?? ""}
                              placeholder={STR.cktOtherPh}
                              onChangeText={(v) => setOther((p) => ({ ...p, [k]: cleanMarkText(v) }))}
                              keyboardType="decimal-pad"
                            />
                          </View>
                          <Button
                            title={STR.cktSetMark}
                            variant="secondary"
                            onPress={() => onDecide(r, { mark: markNum(other[k] ?? "") })}
                            disabled={busy || !(other[k] ?? "").trim()}
                          />
                        </View>
                      </View>
                    )
                  ) : null}
                </View>
              );
            })}
          </Card>
        ))
      )}
    </View>
  );
}
