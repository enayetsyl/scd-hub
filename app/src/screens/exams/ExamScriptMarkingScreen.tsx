/**
 * ExamScriptMarkingScreen (MK-3) — the teacher's marking page for one ACCEPTED first-check batch.
 *
 * One card per student of the batch (name, ID, saved total or "বাকি"). Opening a card shows every
 * question of the paper (৫(ক)…) with its maximum and an empty numeric box, the section subtotals
 * and the grand total live, an "অনুপস্থিত" toggle and "সংরক্ষণ করে পরের শিক্ষার্থী". When every card
 * is saved the teacher submits (marks lock), then records handing the scripts back to Office.
 *
 * A paper with no question list (Arabic, Quran, no usable question paper) keeps the one total box,
 * with a one-line reason. The server is the gate for every rule; this screen only avoids sending
 * what it will refuse (over the maximum, empty boxes, a mark that is not a whole or half number).
 */
import React, { useMemo, useState } from "react";
import { View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import { EXAM_PAPER_QUERY } from "../../graphql/operations";
import {
  ENTER_BATCH_MARK,
  EXAM_FINAL_MARKS_QUERY,
  EXAM_PAPER_QUESTIONS_QUERY,
  EXAM_QUESTIONS_BY_STUDENT_QUERY,
  MY_EXAM_SCRIPT_BATCHES_QUERY,
  RETURN_EXAM_SCRIPT_BATCH,
  SUBMIT_EXAM_SCRIPT_BATCH,
  type PaperQuestionT,
  type SavedMarkT,
  type StudentQuestionListT,
} from "../../graphql/examScriptBatches";
import { Badge, Body, Button, Card, Chip, Divider, Field, Loader, Muted, Notice, Screen } from "../../components/ui";
import { friendlyError } from "../../lib/errors";
import { cleanMarkText, isHalfMark, markNum } from "../../lib/markInput";
import { STR, bnNum, routineSubjectLabel } from "../../lib/labels";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";
import { scriptBatchStatusLabel } from "./ExamScriptBatchesScreen";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamScriptMarking">;

const roundLabel = (r: number): string => (r === 1 ? STR.sbtRound1 : r === 2 ? STR.sbtRound2 : STR.sbtRound3);

/** "৫(ক)" → "৫": the question number a sub-question belongs to. */
const sectionOf = (label: string): string => label.split("(")[0];


export default function ExamScriptMarkingScreen({ route, navigation }: Props): React.ReactElement {
  const { batchId } = route.params;

  const [batchesQ, refetchBatches] = useQuery({ query: MY_EXAM_SCRIPT_BATCHES_QUERY, requestPolicy: "cache-and-network" });
  const batch = (batchesQ.data?.myExamScriptBatches ?? []).find((b) => b.id === batchId) ?? null;
  const paperId = batch?.paperId ?? "";

  const [paperQ] = useQuery({ query: EXAM_PAPER_QUERY, variables: { paperId }, pause: !paperId });
  const [questionsQ] = useQuery({ query: EXAM_PAPER_QUESTIONS_QUERY, variables: { paperId }, pause: !paperId });
  const [marksQ, refetchMarks] = useQuery({
    query: EXAM_FINAL_MARKS_QUERY,
    variables: { paperId },
    pause: !paperId,
    requestPolicy: "cache-and-network",
  });
  const [, enterMark] = useMutation(ENTER_BATCH_MARK);
  const [, submitBatch] = useMutation(SUBMIT_EXAM_SCRIPT_BATCH);
  const [, returnBatch] = useMutation(RETURN_EXAM_SCRIPT_BATCH);

  const [openId, setOpenId] = useState<string | null>(null);
  // MK-6: an ARABIC paper has no paper-level list (reason PER_STUDENT) — each student has their Arabic group's own.
  const perStudent = questionsQ.data?.examPaperQuestions?.reason === "PER_STUDENT";
  const batchStudentIds = (batch?.students ?? []).map((s) => s.id);
  const [byStudentQ] = useQuery({
    query: EXAM_QUESTIONS_BY_STUDENT_QUERY,
    variables: { paperId, studentIds: batchStudentIds },
    pause: !paperId || !perStudent || batchStudentIds.length === 0,
  });
  const byStudentList = useMemo(() => {
    const m = new Map<string, StudentQuestionListT>();
    for (const l of byStudentQ.data?.examQuestionsByStudent ?? []) m.set(l.studentId, l);
    return m;
  }, [byStudentQ.data]);
  const paperQuestions: PaperQuestionT[] = questionsQ.data?.examPaperQuestions?.questions ?? [];
  /** The list a student is marked by: their own (Arabic) or the paper's. */
  const listOf = (studentId: string | null): { questions: PaperQuestionT[]; reason: string | null; bookLabel: string | null; listTotal?: number | null } => {
    if (!perStudent) return { questions: paperQuestions, reason: null, bookLabel: null };
    const l = studentId ? byStudentList.get(studentId) : undefined;
    return { questions: l?.questions ?? [], reason: l?.reason ?? null, bookLabel: l?.bookLabel ?? null, listTotal: l?.listTotal ?? null };
  };
  const current = listOf(openId);
  const questions: PaperQuestionT[] = current.questions;
  const hasQuestions = questions.length > 0;
  // Do not let a card open (and fall back to the total box) before the question list is known.
  const questionsReady = !!questionsQ.data && !questionsQ.error && (!perStudent || (!!byStudentQ.data && !byStudentQ.error));
  const fullMarks = paperQ.data?.examPaper?.paperFullMarks ?? 0;

  const markByStudent = useMemo(() => {
    const m = new Map<string, SavedMarkT>();
    for (const r of marksQ.data?.examMarks ?? []) if (r.component === "FINAL") m.set(r.studentId, r);
    return m;
  }, [marksQ.data]);

  const [draft, setDraft] = useState<Record<string, string>>({});
  const [total, setTotal] = useState("");
  const [absent, setAbsent] = useState(false);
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

  const students = batch.students;
  const editable = batch.status === "ACCEPTED" && batch.round === 1;
  const allSaved = batch.savedCount >= batch.count;

  function openStudent(studentId: string): void {
    if (!questionsReady) return;
    setError(null); setOk(null); setConfirmSubmit(false);
    const m = markByStudent.get(studentId);
    // Owner 30 Nov 2026: a student not yet marked opens with every question at its FULL marks — the teacher only
    // lowers the questions where marks were lost (fewer entries). Saved parts, an absent student or an old total-only
    // mark are shown as they are.
    const fresh = !m || (m.status !== "ABSENT" && m.rawMark === null && m.parts.length === 0);
    const d: Record<string, string> = {};
    const own = listOf(studentId).questions;
    for (const q of own) {
      const p = m?.parts.find((x) => x.key === q.key);
      d[q.key] = p ? String(p.mark) : fresh ? String(q.maxMarks) : "";
    }
    setDraft(d);
    setTotal(m && m.status !== "ABSENT" && m.rawMark !== null && own.length === 0 ? String(m.rawMark) : "");
    setAbsent(m?.status === "ABSENT");
    setOpenId(studentId);
  }

  /** The red message under one question's box. */
  function questionError(q: PaperQuestionT): string | undefined {
    const t = (draft[q.key] ?? "").trim();
    if (!t) return undefined;
    const n = markNum(t);
    if (!isHalfMark(n) || n < 0) return STR.mkWhole;
    if (n > q.maxMarks) return `${STR.mkOverMax} (${bnNum(q.maxMarks)})`;
    return undefined;
  }

  const sectionTotals = (() => {
    const out: Array<{ section: string; sum: number; max: number }> = [];
    for (const q of questions) {
      const sec = sectionOf(q.label);
      let row = out.find((r) => r.section === sec);
      if (!row) { row = { section: sec, sum: 0, max: 0 }; out.push(row); }
      row.max += q.maxMarks;
      const n = markNum(draft[q.key] ?? "");
      if (Number.isFinite(n)) row.sum += n;
    }
    return out;
  })();
  const grand = sectionTotals.reduce((s, r) => s + r.sum, 0);
  const grandMax = questions.reduce((s, q) => s + q.maxMarks, 0);

  const totalNum = markNum(total);
  const totalError =
    !hasQuestions && total.trim()
      ? Number.isNaN(totalNum) || totalNum < 0
        ? STR.errGeneric
        : !isHalfMark(totalNum)
          ? STR.mkWhole
        : fullMarks > 0 && totalNum > fullMarks
          ? `${STR.exOutOfRange} ${bnNum(fullMarks)}`
          : undefined
      : undefined;

  const canSave =
    absent ||
    (hasQuestions
      ? questions.every((q) => (draft[q.key] ?? "").trim() !== "" && !questionError(q))
      : total.trim() !== "" && !totalError);

  async function onSave(goNext: boolean): Promise<void> {
    if (!openId || !canSave) return;
    setError(null); setOk(null); setBusy(true);
    let res;
    if (absent) {
      res = await enterMark({ paperId, studentIds: [openId], statuses: ["ABSENT"] });
    } else if (hasQuestions) {
      const parts = questions.map((q) => ({ key: q.key, mark: markNum(draft[q.key] ?? "") }));
      res = await enterMark({ paperId, studentIds: [openId], statuses: ["PRESENT"], partsJson: [JSON.stringify(parts)] });
    } else {
      res = await enterMark({ paperId, studentIds: [openId], statuses: ["PRESENT"], rawMarks: [totalNum] });
    }
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setOk(STR.exSaved);
    refetchMarks({ requestPolicy: "network-only" });
    refetchBatches({ requestPolicy: "network-only" });
    const idx = students.findIndex((s) => s.id === openId);
    const next = goNext ? students[idx + 1] : undefined;
    if (next) openStudent(next.id);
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
          {roundLabel(batch.round)} · {bnNum(batch.savedCount)}/{bnNum(batch.count)} {STR.mkSaved}
        </Muted>
        {!perStudent && !hasQuestions && questionsReady ? <Muted>{STR.mkNoQuestions}</Muted> : null}
        {!editable && batch.status !== "ACCEPTED" ? <Muted>{STR.mkLocked}</Muted> : null}
      </Card>

      {questionsQ.error || byStudentQ.error ? <Notice message={STR.mkQuestionsFailed} tone="danger" /> : null}
      {!questionsReady && !questionsQ.error && !byStudentQ.error && editable ? <Muted>{STR.mkQuestionsLoading}</Muted> : null}
      {ok ? <Notice message={ok} tone="ok" /> : null}
      {error ? <Notice message={error} tone="danger" /> : null}

      {students.map((s) => {
        const m = markByStudent.get(s.id);
        // "Saved" is the server's rule for this batch (every question, or absent) — the same one submit uses.
        const saved = s.saved;
        const isOpen = editable && openId === s.id;
        return (
          <Card key={s.id}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
              <View style={{ flexShrink: 1 }}>
                <Body style={{ fontWeight: "700" }}>{s.name}</Body>
                <Muted>
                  {s.schoolId}
                  {perStudent && byStudentList.get(s.id)?.bookLabel ? " · " + byStudentList.get(s.id)?.bookLabel : ""}
                </Muted>
              </View>
              <Badge
                text={!saved ? STR.mkPending : m?.status === "ABSENT" ? STR.exAbsent : `${STR.mkTotal} ${bnNum(m?.rawMark ?? 0)}`}
                tone={!saved ? "warn" : m?.status === "ABSENT" ? "muted" : "ok"}
              />
            </View>

            {editable && !isOpen ? (
              <View style={{ marginTop: space(2) }}>
                <Button
                  title={saved ? STR.mkEditCard : STR.mkOpenCard}
                  variant="secondary"
                  onPress={() => openStudent(s.id)}
                  disabled={!questionsReady}
                />
              </View>
            ) : null}

            {isOpen ? (
              <View style={{ marginTop: space(2) }}>
                <Divider />
                {perStudent && current.bookLabel ? (
                  <Body style={{ fontWeight: "700", marginTop: space(2) }}>
                    {STR.mkBook}: {current.bookLabel}
                  </Body>
                ) : null}
                {perStudent && !hasQuestions && !absent ? (
                  <Muted>
                    {current.reason === "NO_ARABIC_GROUP"
                      ? STR.mkNoArabicGroup
                      : current.reason === "SUM_MISMATCH"
                        ? STR.mkSumMismatch.replace("{list}", bnNum(current.listTotal ?? 0)).replace("{paper}", bnNum(fullMarks))
                        : STR.mkNoQuestions}
                  </Muted>
                ) : null}
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                  <Chip label={STR.exPresent} selected={!absent} onPress={() => setAbsent(false)} />
                  <Chip label={STR.exAbsent} selected={absent} onPress={() => setAbsent(true)} />
                </View>

                {absent ? (
                  <View style={{ marginTop: space(2) }}>
                    <Muted>{STR.mkAbsentNote}</Muted>
                  </View>
                ) : hasQuestions ? (
                  <View style={{ marginTop: space(2) }}>
                    <Muted>{STR.mkPrefillHint}</Muted>
                    {sectionTotals.map((sec) => (
                      <View key={sec.section} style={{ marginTop: space(2) }}>
                        <Body style={{ fontWeight: "700" }}>
                          {STR.mkSubtotal} {sec.section} · {bnNum(sec.sum)}/{bnNum(sec.max)}
                        </Body>
                        {questions
                          .filter((q) => sectionOf(q.label) === sec.section)
                          .map((q) => (
                            <Field
                              key={q.key}
                              label={`${q.label} (${bnNum(q.maxMarks)})`}
                              value={draft[q.key] ?? ""}
                              onChangeText={(v) => setDraft((p) => ({ ...p, [q.key]: cleanMarkText(v) }))}
                              keyboardType="decimal-pad"
                              error={questionError(q)}
                            />
                          ))}
                      </View>
                    ))}
                    <View style={{ marginTop: space(2) }}>
                      <Body style={{ fontWeight: "700" }}>
                        {STR.mkTotal}: {bnNum(grand)}/{bnNum(grandMax)}
                      </Body>
                      {!canSave ? <Muted>{STR.mkFillAll}</Muted> : null}
                    </View>
                  </View>
                ) : (
                  <View style={{ marginTop: space(2) }}>
                    <Field
                      label={`${STR.mkTotalOutOf} ${bnNum(fullMarks)})`}
                      value={total}
                      onChangeText={(v) => setTotal(cleanMarkText(v))}
                      keyboardType="decimal-pad"
                      error={totalError}
                    />
                  </View>
                )}

                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(3) }}>
                  <Button
                    title={STR.mkSaveNext}
                    onPress={() => onSave(true)}
                    loading={busy}
                    disabled={busy || !canSave}
                  />
                  <Button title={STR.save} variant="secondary" onPress={() => onSave(false)} disabled={busy || !canSave} />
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
