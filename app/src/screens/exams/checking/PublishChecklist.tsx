/**
 * Publish checklist (research 5.6) on the Results tab: every line is a count and, where it helps, a link to where
 * the work is done. Buttons: "Lock the ready papers" (one confirm, then one lock per paper with a result per paper),
 * "Send for approval" (off until every paper is locked) and "Approve & publish". Each button is hidden for a person
 * who lacks that action; the server stays the gate and re-checks every lock.
 */
import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { useMutation } from "urql";
import { Badge, Body, Button, Card, Muted, Notice } from "../../../components/ui";
import { TABULATE_EXAM_PAPER, SUBMIT_EXAM_RESULTS, APPROVE_EXAM_RESULTS } from "../../../graphql/operations";
import { useConfirm } from "../../../state/ConfirmContext";
import { friendlyError } from "../../../lib/errors";
import { STR, bnNum } from "../../../lib/labels";
import { lockPapers, type Checklist, type ChecklistKey, type LockOutcome } from "../../../lib/examResults";
import { space, useColors } from "../../../theme";

export interface PublishChecklistProps {
  examId: string;
  checklist: Checklist;
  /** Paper id → "Class 3 · Maths", for the per-paper lock result. */
  paperName: (paperId: string) => string;
  canLock: boolean;
  canSend: boolean;
  canApprove: boolean;
  /** Refetch everything on the tab after something changed. */
  onChanged: () => void;
  /** Open a related tab (marks → this tab's missing filter, mismatches → Checks, scripts → Scripts). */
  onGo: (key: ChecklistKey) => void;
}

const LABEL: Record<ChecklistKey, () => string> = {
  marks: () => STR.erzCkMarks,
  second: () => STR.erzCkSecond,
  mismatch: () => STR.erzCkMismatch,
  back: () => STR.erzCkBack,
  verbal: () => STR.erzCkVerbal,
  locked: () => STR.erzCkLocked,
  sent: () => STR.erzCkSent,
  published: () => STR.erzCkPublished,
};
const UNIT: Partial<Record<ChecklistKey, () => string>> = {
  second: () => STR.erzScripts,
  back: () => STR.erzBundles,
};
const LINKED: ChecklistKey[] = ["marks", "second", "mismatch", "back"];

export function PublishChecklist(p: PublishChecklistProps): React.ReactElement {
  const c = useColors();
  const { confirmAction } = useConfirm();
  const [, tabulate] = useMutation(TABULATE_EXAM_PAPER);
  const [, submit] = useMutation(SUBMIT_EXAM_RESULTS);
  const [, approve] = useMutation(APPROVE_EXAM_RESULTS);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<LockOutcome[] | null>(null);
  const [msg, setMsg] = useState<{ text: string; tone: "ok" | "danger" } | null>(null);
  const ready = p.checklist.readyPaperIds;
  const published = !!p.checklist.items.find((i) => i.key === "published")?.ok;
  // Sent back or unpublished since: "published" / "sent" would no longer be true.
  useEffect(() => {
    if (!published) setMsg((m) => (m?.tone === "ok" ? null : m));
  }, [published]);

  async function onLock(): Promise<void> {
    if (!ready.length) return;
    const ok = await confirmAction({
      title: STR.erzLockTitle,
      message: `${STR.erzLockMsg} (${bnNum(ready.length)})`,
      confirmLabel: STR.erzLockReady,
      tone: "primary",
    });
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    const res = await lockPapers(ready, async (paperId) => {
      const r = await tabulate({ paperId });
      return r.error ? { ok: false, message: friendlyError(r.error) } : { ok: true };
    });
    setBusy(false);
    setOutcome(res);
    p.onChanged();
  }

  async function onSend(): Promise<void> {
    setBusy(true);
    setMsg(null);
    const r = await submit({ examId: p.examId });
    setBusy(false);
    setMsg(r.error ? { text: friendlyError(r.error), tone: "danger" } : { text: STR.erzSentOk, tone: "ok" });
    p.onChanged();
  }

  async function onApprove(): Promise<void> {
    const ok = await confirmAction({ title: STR.erzApprove, confirmLabel: STR.erzApprove, tone: "primary" });
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    const r = await approve({ examId: p.examId });
    setBusy(false);
    setMsg(r.error ? { text: friendlyError(r.error), tone: "danger" } : { text: STR.erzApprovedOk, tone: "ok" });
    p.onChanged();
  }

  const sendOff = !p.checklist.canSend;
  return (
    <Card>
      <Body style={{ fontWeight: "700" }}>{STR.erzChecklist}</Body>
      {p.checklist.items.map((it) => (
        <View key={it.key} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2), marginTop: space(2) }}>
          <Body style={{ width: 22, fontWeight: "700", color: it.ok ? c.primary : c.error }}>{it.ok ? "✓" : "✗"}</Body>
          <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200 }}>
            <Body>
              {LABEL[it.key]()}
              {!it.ok && it.key !== "sent" && it.key !== "published" ? `: ${bnNum(it.left)} ${UNIT[it.key]?.() ?? STR.erzLeft}` : ""}
              {it.key === "locked" ? ` — ${bnNum(p.checklist.papersLocked)}/${bnNum(p.checklist.papersTotal)} ${STR.erzPapersOf}, ${bnNum(ready.length)} ${STR.erzReady}` : ""}
            </Body>
          </View>
          {!it.ok && LINKED.includes(it.key) ? <Button title={STR.erzOpenSetup} variant="ghost" onPress={() => p.onGo(it.key)} /> : null}
        </View>
      ))}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(3) }}>
        {p.canLock ? (
          <Button
            title={ready.length ? `${STR.erzLockReady} (${bnNum(ready.length)})` : STR.erzNoReady}
            onPress={onLock}
            disabled={busy || ready.length === 0}
            loading={busy}
          />
        ) : null}
        {p.canSend ? <Button title={STR.erzSend} variant="secondary" onPress={onSend} disabled={busy || sendOff} /> : null}
        {p.canApprove ? <Button title={STR.erzApprove} onPress={onApprove} disabled={busy || !p.checklist.canApprove} /> : null}
      </View>
      {p.canSend && sendOff && !p.checklist.items.find((i) => i.key === "sent")?.ok ? <Muted style={{ marginTop: space(2) }}>{STR.erzSendOff}</Muted> : null}
      {msg ? <Notice message={msg.text} tone={msg.tone} /> : null}

      {outcome ? (
        <View style={{ marginTop: space(3) }}>
          <Body style={{ fontWeight: "700" }}>{STR.erzLockResult}</Body>
          {outcome.map((o) => (
            <View key={o.paperId} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2), marginTop: space(1) }}>
              <Badge text={o.ok ? STR.erzLockOk : STR.erzLockFail} tone={o.ok ? "ok" : "danger"} />
              <Body style={{ flexShrink: 1 }}>
                {p.paperName(o.paperId)}
                {o.message ? ` — ${o.message}` : ""}
              </Body>
            </View>
          ))}
        </View>
      ) : null}
    </Card>
  );
}
