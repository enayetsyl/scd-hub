/**
 * ExamScriptCheckScreen (MK-4) — the 2nd / 3rd check of one ACCEPTED script batch.
 *
 * One card per student of the batch. Opening a card lists every question with the mark that stands
 * (and, in round 3, the round-2 tick / cross) and a ✓ (default — the entry is right) or ✗ + the
 * correct number. A ✗ never changes the mark: it becomes a difference Office decides. A student the
 * first check marked ABSENT is asked "is that right?"; a "no" asks for every question's marks.
 * Marks may be whole or half (0.5). When every card is saved the teacher submits, then records the
 * scripts going back to Office (same flow as the first check).
 *
 * The server is the gate for every rule; this screen only avoids sending what it will refuse.
 */
import React, { useState } from "react";
import { View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import {
  EXAM_SCRIPT_CHECK_SHEET_QUERY,
  MY_EXAM_SCRIPT_BATCHES_QUERY,
  RETURN_EXAM_SCRIPT_BATCH,
  SAVE_EXAM_SCRIPT_CHECK,
  SUBMIT_EXAM_SCRIPT_BATCH,
  type CheckStudentT,
  type CheckTargetT,
  type CheckT,
} from "../../graphql/examScriptBatches";
import { Badge, Body, Button, Card, Chip, Divider, Field, Loader, Muted, Notice, Screen } from "../../components/ui";
import { computeCheckTotals, signedDiff, type CheckTotals } from "../../lib/checkTotals";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum, routineSubjectLabel } from "../../lib/labels";
import { cleanMarkText, isHalfMark, markNum } from "../../lib/markInput";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";
import { scriptBatchStatusLabel } from "./ExamScriptBatchesScreen";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamScriptCheck">;

const roundLabel = (r: number): string => (r === 1 ? STR.sbtRound1 : r === 2 ? STR.sbtRound2 : STR.sbtRound3);

interface Row { ok: boolean; mark: string }

/** "✓" or "✗ ৩.৫" for one question of an earlier check. */
const earlierText = (c: CheckT, key: string): string => {
  const it = c.items.find((i) => i.key === key);
  if (!it) return "—";
  return it.ok ? "✓" : `✗ ${bnNum(it.mark ?? 0)}`;
};

/** The one-line totals summary, or null when nothing trustworthy can be shown. */
function totalsText(t: CheckTotals | null): string | null {
  if (!t) return null;
  if (t.kind === "absent") {
    return t.mine === null ? STR.ckTotAbsent : `${STR.ckTotAbsent} · ${STR.ckTotMine}: ${bnNum(t.mine)}`;
  }
  const first = `${STR.ckTotFirst}: ${bnNum(t.first ?? 0)}`;
  if (t.mine === null || t.diff === null) return first;
  return t.diff === 0
    ? `${first} · ${STR.ckTotMine}: ${bnNum(t.mine)} · ${STR.ckTotNoDiff}`
    : `${first} · ${STR.ckTotMine}: ${bnNum(t.mine)} (${signedDiff(t.diff, bnNum)})`;
}

export default function ExamScriptCheckScreen({ route, navigation }: Props): React.ReactElement {
  const { batchId } = route.params;

  const [batchesQ, refetchBatches] = useQuery({ query: MY_EXAM_SCRIPT_BATCHES_QUERY, requestPolicy: "cache-and-network" });
  const batch = (batchesQ.data?.myExamScriptBatches ?? []).find((b) => b.id === batchId) ?? null;
  const [sheetQ, refetchSheet] = useQuery({
    query: EXAM_SCRIPT_CHECK_SHEET_QUERY,
    variables: { batchId },
    pause: !batch || batch.status === "ISSUED",
    requestPolicy: "cache-and-network",
  });
  const [, saveCheck] = useMutation(SAVE_EXAM_SCRIPT_CHECK);
  const [, submitBatch] = useMutation(SUBMIT_EXAM_SCRIPT_BATCH);
  const [, returnBatch] = useMutation(RETURN_EXAM_SCRIPT_BATCH);

  const sheet = sheetQ.data?.examScriptCheckSheet ?? null;
  const sheetTargets = sheet?.targets ?? [];
  /** MK-6: an ARABIC student has their own questions (their Arabic group’s scheme); everyone else the sheet’s. */
  const targetsOf = (s: CheckStudentT): CheckTargetT[] => s.targets ?? sheetTargets;

  const [openId, setOpenId] = useState<string | null>(null);
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [absentOk, setAbsentOk] = useState<boolean | null>(null);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [returnCount, setReturnCount] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (batchesQ.fetching && !batchesQ.data) {
    return (
      <Screen>
        <Loader label={STR.loading} />
      </Screen>
    );
  }
  if (!batch) {
    return (
      <Screen>
        <Notice message={STR.sbtMyNone} tone="danger" />
      </Screen>
    );
  }

  const editable = batch.status === "ACCEPTED" && batch.round > 1;
  const allSaved = batch.savedCount >= batch.count;
  const byId = new Map((sheet?.students ?? []).map((s) => [s.studentId, s]));

  function figureOf(s: CheckStudentT, key: string): number | null {
    return s.figures.find((f) => f.key === key)?.mark ?? null;
  }

  /** Totals from the live card (open) or from the saved check (closed). */
  function totalsFor(s: CheckStudentT, live: boolean): CheckTotals | null {
    const keys = targetsOf(s).map((t) => t.key);
    const items = live
      ? keys.map((k) => ({ key: k, ok: rows[k]?.ok ?? true, mark: rows[k]?.mark ?? "" }))
      : (s.mine?.items ?? []);
    return computeCheckTotals({
      status: s.status,
      rawMark: s.rawMark,
      figures: s.figures,
      targetKeys: keys,
      items,
      absentOk: live ? absentOk : (s.mine?.absentOk ?? null),
    });
  }

  function openStudent(s: CheckStudentT): void {
    setError(null); setOk(null); setConfirmSubmit(false);
    const d: Record<string, Row> = {};
    const mine = s.mine;
    const sat = s.status === "ABSENT" && mine?.absentOk === false;
    for (const t of targetsOf(s)) {
      const it = mine?.items.find((i) => i.key === t.key);
      // A fresh PRESENT card opens with every question ticked — the checker only crosses what is wrong.
      d[t.key] = s.status === "ABSENT"
        ? { ok: false, mark: sat && it?.mark != null ? String(it.mark) : "" }
        : { ok: it ? it.ok : true, mark: it && !it.ok && it.mark != null ? String(it.mark) : "" };
    }
    setRows(d);
    setAbsentOk(s.status === "ABSENT" ? (mine ? mine.absentOk : null) : null);
    setOpenId(s.studentId);
  }

  /** The red message under one ✗ box (or the absent-sat marks). */
  function rowError(s: CheckStudentT, key: string, max: number): string | undefined {
    const r = rows[key];
    if (!r || r.ok) return undefined;
    const t = r.mark.trim();
    if (!t) return undefined;
    const n = markNum(t);
    if (!isHalfMark(n) || n < 0) return STR.mkWhole;
    if (n > max) return `${STR.mkOverMax} (${bnNum(max)})`;
    if (s.status === "PRESENT" && figureOf(s, key) === n) return STR.ckSame;
    return undefined;
  }

  function canSaveFor(s: CheckStudentT): boolean {
    if (s.status === "ABSENT") {
      if (absentOk === null) return false;
      if (absentOk) return true;
      return targetsOf(s).every((t) => (rows[t.key]?.mark ?? "").trim() !== "" && !rowError(s, t.key, t.maxMarks));
    }
    if (s.status !== "PRESENT") return false;
    return targetsOf(s).every((t) => {
      const r = rows[t.key];
      if (!r) return false;
      return r.ok || (r.mark.trim() !== "" && !rowError(s, t.key, t.maxMarks));
    });
  }

  async function onSave(s: CheckStudentT, goNext: boolean): Promise<void> {
    if (!canSaveFor(s)) return;
    setError(null); setOk(null); setBusy(true);
    const items =
      s.status === "ABSENT"
        ? absentOk
          ? []
          : targetsOf(s).map((t) => ({ key: t.key, ok: false, mark: markNum(rows[t.key].mark) }))
        : targetsOf(s).map((t) => (rows[t.key].ok ? { key: t.key, ok: true } : { key: t.key, ok: false, mark: markNum(rows[t.key].mark) }));
    const res = await saveCheck({
      batchId,
      studentId: s.studentId,
      absentOk: s.status === "ABSENT" ? absentOk : null,
      itemsJson: JSON.stringify(items),
    });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setOk(STR.exSaved);
    refetchSheet({ requestPolicy: "network-only" });
    refetchBatches({ requestPolicy: "network-only" });
    const list = batch?.students ?? [];
    const idx = list.findIndex((x) => x.id === s.studentId);
    const nextId = goNext ? list[idx + 1]?.id : undefined;
    const next = nextId ? byId.get(nextId) : undefined;
    if (next) openStudent(next);
    else setOpenId(null);
  }

  async function onSubmit(): Promise<void> {
    setError(null); setOk(null); setBusy(true);
    const res = await submitBatch({ batchId });
    setBusy(false);
    setConfirmSubmit(false);
    if (res.error) return setError(friendlyError(res.error));
    setOpenId(null);
    setOk(STR.mkSubmitted);
    refetchBatches({ requestPolicy: "network-only" });
  }

  async function onReturn(): Promise<void> {
    const raw = (returnCount ?? String(batch?.count ?? "")).trim();
    const n = Number(raw);
    if (!raw || !Number.isInteger(n) || n < 0) return setError(STR.mkReturnCount);
    setError(null); setOk(null); setBusy(true);
    const res = await returnBatch({ batchId, count: n });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setOk(STR.mkReturnedTold);
    refetchBatches({ requestPolicy: "network-only" });
  }

  return (
    <Screen scroll>
      <Card>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
          <Body style={{ flexShrink: 1, fontWeight: "700" }}>
            {batch.className ?? ""} · {routineSubjectLabel(batch.subject, batch.classLevel)}
          </Body>
          <Badge text={scriptBatchStatusLabel(batch.status)} tone={batch.status === "ACCEPTED" ? "ok" : "muted"} />
        </View>
        <Muted>
          {roundLabel(batch.round)} · {bnNum(batch.savedCount)}/{bnNum(batch.count)} {STR.ckSaved}
        </Muted>
        {editable ? <Muted>{STR.ckIntro}</Muted> : null}
        {!editable && batch.status !== "ACCEPTED" ? <Muted>{STR.mkLocked}</Muted> : null}
      </Card>

      {sheetQ.error ? <Notice message={friendlyError(sheetQ.error)} tone="danger" /> : null}
      {ok ? <Notice message={ok} tone="ok" /> : null}
      {error ? <Notice message={error} tone="danger" /> : null}

      {batch.students.map((bs) => {
        const s = byId.get(bs.id);
        const isOpen = editable && !!s && openId === bs.id;
        const tot = s && (isOpen || bs.saved) ? totalsFor(s, isOpen) : null;
        const sumText = totalsText(tot);
        const sumDiff = tot?.diff ?? 0;
        const crosses = s?.mine ? s.mine.items.filter((i) => !i.ok).length + (s.mine.absentOk === false ? 1 : 0) : 0;
        return (
          <Card key={bs.id}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
              <View style={{ flexShrink: 1 }}>
                <Body style={{ fontWeight: "700" }}>{bs.name}</Body>
                <Muted>{bs.schoolId}</Muted>
              </View>
              <Badge
                text={!bs.saved ? STR.mkPending : crosses > 0 ? `${bnNum(crosses)}${STR.ckCrosses}` : STR.ckAllTicks}
                tone={!bs.saved ? "warn" : crosses > 0 ? "danger" : "ok"}
              />
            </View>

            {sumText && !isOpen ? (
              sumDiff !== 0 ? (
                <View style={{ marginTop: space(1), flexDirection: "row", flexWrap: "wrap" }}>
                  <Badge text={sumText} tone="warn" />
                </View>
              ) : (
                <Muted>{sumText}</Muted>
              )
            ) : null}

            {editable && !isOpen && s ? (
              <View style={{ marginTop: space(2) }}>
                <Button
                  title={bs.saved ? STR.ckEditCheck : STR.ckOpenCheck}
                  variant="secondary"
                  onPress={() => openStudent(s)}
                />
              </View>
            ) : null}

            {isOpen && s ? (
              <View style={{ marginTop: space(2) }}>
                <Divider />
                {s.bookLabel ? (
                  <Body style={{ fontWeight: "700", marginTop: space(2) }}>
                    {STR.mkBook}: {s.bookLabel}
                  </Body>
                ) : null}
                {s.listReason ? (
                  <Muted>
                    {s.listReason === "NO_ARABIC_GROUP"
                      ? STR.mkNoArabicGroup
                      : s.listReason === "SUM_MISMATCH"
                        ? STR.mkSumMismatch.replace("{list}", bnNum(s.listTotal ?? 0)).replace("{paper}", bnNum(sheet?.fullMarks ?? 0))
                        : STR.mkNoQuestions}
                  </Muted>
                ) : null}
                {sumText ? <Body style={{ fontWeight: "700", marginTop: space(2) }}>{sumText}</Body> : null}
                {s.status === null ? (
                  <Muted>{STR.ckNoFirst}</Muted>
                ) : s.status === "ABSENT" ? (
                  <View style={{ marginTop: space(2) }}>
                    <Body style={{ fontWeight: "700" }}>{STR.ckAbsentQ}</Body>
                    {s.earlier.map((c) => (
                      <Muted key={c.round}>
                        {roundLabel(c.round)}: {c.absentOk === false ? STR.ckEarlierSat : STR.ckEarlierAbsentYes}
                        {c.absentOk === false
                          ? " — " + c.items.map((i) => `${targetsOf(s).find((t) => t.key === i.key)?.label ?? i.key} ${i.mark === null ? "—" : bnNum(i.mark)}`).join(", ")
                          : ""}
                      </Muted>
                    ))}
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                      <Chip label={STR.ckAbsentYes} selected={absentOk === true} onPress={() => setAbsentOk(true)} />
                      <Chip label={STR.ckAbsentNo} selected={absentOk === false} onPress={() => setAbsentOk(false)} />
                    </View>
                    {absentOk === false ? (
                      <View style={{ marginTop: space(2) }}>
                        <Muted>{STR.ckAbsentMarks}</Muted>
                        {targetsOf(s).map((t) => (
                          <Field
                            key={t.key}
                            label={`${t.label} (${bnNum(t.maxMarks)})`}
                            value={rows[t.key]?.mark ?? ""}
                            onChangeText={(v) => setRows((p) => ({ ...p, [t.key]: { ok: false, mark: cleanMarkText(v) } }))}
                            keyboardType="decimal-pad"
                            error={rowError(s, t.key, t.maxMarks)}
                          />
                        ))}
                      </View>
                    ) : null}
                  </View>
                ) : (
                  <View style={{ marginTop: space(2) }}>
                    {targetsOf(s).map((t) => {
                      const r = rows[t.key] ?? { ok: true, mark: "" };
                      const fig = figureOf(s, t.key);
                      return (
                        <View key={t.key} style={{ marginTop: space(2) }}>
                          <Body style={{ fontWeight: "700" }}>
                            {t.key === "__total" ? STR.ckTotalBox : t.label} ({bnNum(t.maxMarks)})
                          </Body>
                          <Muted>
                            {STR.ckFirstFigure}: {fig === null ? "—" : bnNum(fig)}
                            {s.earlier.map((c) => ` · ${roundLabel(c.round)}: ${earlierText(c, t.key)}`).join("")}
                          </Muted>
                          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(1) }}>
                            <Chip
                              label={STR.ckTick}
                              selected={r.ok}
                              onPress={() => setRows((p) => ({ ...p, [t.key]: { ok: true, mark: "" } }))}
                            />
                            <Chip
                              label={STR.ckCross}
                              selected={!r.ok}
                              onPress={() => setRows((p) => ({ ...p, [t.key]: { ok: false, mark: p[t.key]?.mark ?? "" } }))}
                            />
                          </View>
                          {!r.ok ? (
                            <Field
                              label={STR.ckCorrectMark}
                              value={r.mark}
                              onChangeText={(v) => setRows((p) => ({ ...p, [t.key]: { ok: false, mark: cleanMarkText(v) } }))}
                              keyboardType="decimal-pad"
                              error={rowError(s, t.key, t.maxMarks)}
                            />
                          ) : null}
                        </View>
                      );
                    })}
                    {!canSaveFor(s) ? <Muted style={{ marginTop: space(2) }}>{STR.ckNeedAll}</Muted> : null}
                  </View>
                )}

                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(3) }}>
                  <Button
                    title={STR.mkSaveNext}
                    onPress={() => onSave(s, true)}
                    loading={busy}
                    disabled={busy || !canSaveFor(s)}
                  />
                  <Button title={STR.save} variant="secondary" onPress={() => onSave(s, false)} disabled={busy || !canSaveFor(s)} />
                  <Button title={STR.mkBackToList} variant="ghost" onPress={() => setOpenId(null)} />
                </View>
              </View>
            ) : null}
          </Card>
        );
      })}

      {editable ? (
        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.mkSubmit}</Body>
          {!allSaved ? <Muted>{STR.mkSubmitNeed}</Muted> : null}
          {confirmSubmit ? (
            <View style={{ marginTop: space(2) }}>
              <Muted>{STR.mkSubmitConfirm}</Muted>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                <Button title={STR.mkSubmitYes} onPress={onSubmit} loading={busy} disabled={busy} />
                <Button title={STR.cancel} variant="ghost" onPress={() => setConfirmSubmit(false)} />
              </View>
            </View>
          ) : (
            <View style={{ marginTop: space(2) }}>
              <Button title={STR.mkSubmit} variant="secondary" onPress={() => setConfirmSubmit(true)} disabled={!allSaved || busy} />
            </View>
          )}
        </Card>
      ) : null}

      {batch.status === "SUBMITTED" ? (
        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.mkReturnTitle}</Body>
          {batch.returnCustodyStatus ? (
            <Muted>
              {STR.mkReturnWait} · {bnNum(batch.scriptsBackDeclared ?? 0)}
            </Muted>
          ) : (
            <View>
              <Muted>{STR.mkReturnHint}</Muted>
              <Field
                label={STR.mkReturnCount}
                value={returnCount ?? String(batch.count)}
                onChangeText={(v) => setReturnCount(v.replace(/[^0-9]/g, ""))}
                keyboardType="numeric"
              />
              <View style={{ marginTop: space(2) }}>
                <Button title={STR.mkReturnBtn} onPress={onReturn} loading={busy} disabled={busy} />
              </View>
            </View>
          )}
        </Card>
      ) : null}

      <View style={{ marginTop: space(2) }}>
        <Button title={STR.sbtMyTitle} variant="ghost" onPress={() => navigation.goBack()} />
      </View>
    </Screen>
  );
}
