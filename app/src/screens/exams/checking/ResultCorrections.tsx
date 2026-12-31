/**
 * "ফলাফল সংশোধন" on the Results tab (owner 30 Dec 2026, Q2 A): send the results back with a reason, unpublish
 * them, or re-open one locked paper. Each opens its own small form or a confirm that says what families will see.
 * A person sees only what the server allows them (`correctionsOf`); the server stays the gate and its refusal is
 * shown as it is written.
 */
import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { useMutation } from "urql";
import { Body, Button, Card, Chip, Field, Muted, Notice } from "../../../components/ui";
import { REOPEN_EXAM_PAPER, SEND_BACK_EXAM_RESULTS, UNPUBLISH_EXAM_RESULTS } from "../../../graphql/operations";
import { useConfirm } from "../../../state/ConfirmContext";
import { friendlyError } from "../../../lib/errors";
import { STR } from "../../../lib/labels";
import type { Corrections } from "../../../lib/examResults";
import { space } from "../../../theme";

export interface ResultCorrectionsProps {
  examId: string;
  allowed: Corrections;
  published: boolean;
  lockedPapers: Array<{ paperId: string; name: string }>;
  /** Refetch everything on the tab (also after a refusal: the screen may be out of date). */
  onChanged: () => void;
}

export function ResultCorrections(p: ResultCorrectionsProps): React.ReactElement | null {
  const { confirmAction } = useConfirm();
  const [, sendBack] = useMutation(SEND_BACK_EXAM_RESULTS);
  const [, unpublish] = useMutation(UNPUBLISH_EXAM_RESULTS);
  const [, reopen] = useMutation(REOPEN_EXAM_PAPER);
  const [form, setForm] = useState<"sendBack" | "reopen" | null>(null);
  const [reason, setReason] = useState("");
  const [paperId, setPaperId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; tone: "ok" | "danger" } | null>(null);

  // Published again: "families do not see it" would no longer be true.
  useEffect(() => {
    if (p.published) setMsg((m) => (m?.tone === "ok" ? null : m));
  }, [p.published]);

  const families = p.published ? STR.erzFamHidden : STR.erzFamNotSeen;
  const showSendBack = form === "sendBack" && p.allowed.sendBack;
  const showReopen = form === "reopen" && p.allowed.reopen === "yes";
  const paper = p.lockedPapers.find((x) => x.paperId === paperId) ?? null;

  if (!p.allowed.any && !msg) return null;

  function toggle(next: "sendBack" | "reopen"): void {
    setForm(form === next ? null : next);
    setReason("");
    setPaperId(null);
    setMsg(null);
  }

  /** Confirm, run once, say the outcome. `busy` also covers the open confirm, so a double tap does nothing. */
  async function run(ask: { title: string; message: string; label: string }, action: () => Promise<{ error?: Parameters<typeof friendlyError>[0] }>, okText: string): Promise<void> {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      if (!(await confirmAction({ title: ask.title, message: ask.message, confirmLabel: ask.label, tone: "danger" }))) return;
      const r = await action();
      setMsg(r.error ? { text: friendlyError(r.error), tone: "danger" } : { text: okText, tone: "ok" });
      if (!r.error) {
        setForm(null);
        setReason("");
        setPaperId(null);
      }
      p.onChanged();
    } finally {
      setBusy(false);
    }
  }

  const onSendBack = (): Promise<void> =>
    run({ title: STR.erzSendBackAsk, message: families, label: STR.erzSendBack }, () => sendBack({ examId: p.examId, reason: reason.trim() }), STR.erzSendBackOk);
  const onUnpublish = (): Promise<void> =>
    run({ title: STR.erzUnpublishAsk, message: `${STR.erzFamHidden} ${STR.erzUnpublishNext}`, label: STR.erzUnpublish }, () => unpublish({ examId: p.examId }), STR.erzUnpublishOk);
  const onReopen = async (): Promise<void> => {
    if (!paper) return;
    await run(
      { title: STR.erzReopenAsk, message: `${paper.name}। ${STR.erzReopenNext} ${STR.erzFamNotSeen}`, label: STR.erzReopen },
      () => reopen({ paperId: paper.paperId, reason: reason.trim() }),
      STR.erzReopenOk,
    );
  };

  return (
    <View style={{ marginTop: space(3) }}>
      <Card>
        <Body style={{ fontWeight: "700" }}>{STR.erzFixTitle}</Body>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
          {p.allowed.sendBack ? <Button title={STR.erzSendBack} variant="secondary" onPress={() => toggle("sendBack")} disabled={busy} /> : null}
          {p.allowed.unpublish ? <Button title={STR.erzUnpublish} variant="secondary" onPress={onUnpublish} disabled={busy} /> : null}
          {p.allowed.reopen === "yes" ? <Button title={STR.erzReopen} variant="secondary" onPress={() => toggle("reopen")} disabled={busy} /> : null}
        </View>
        {p.allowed.reopen === "blocked" ? <Muted style={{ marginTop: space(2) }}>{STR.erzReopenBlocked}</Muted> : null}

        {showSendBack ? (
          <View style={{ marginTop: space(3) }}>
            <Field label={STR.erzSendBackReason} value={reason} onChangeText={setReason} />
            <View style={{ alignSelf: "flex-start", marginTop: space(2) }}>
              <Button title={STR.erzSendBack} variant="danger" onPress={onSendBack} loading={busy} disabled={busy || !reason.trim()} />
            </View>
          </View>
        ) : null}

        {showReopen ? (
          <View style={{ marginTop: space(3) }}>
            <Muted>{STR.erzReopenPick}</Muted>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginVertical: space(2) }}>
              {p.lockedPapers.map((x) => (
                <Chip key={x.paperId} label={x.name} selected={x.paperId === paperId} onPress={() => setPaperId(x.paperId)} />
              ))}
            </View>
            <Field label={STR.erzReopenReason} value={reason} onChangeText={setReason} />
            <View style={{ alignSelf: "flex-start", marginTop: space(2) }}>
              <Button title={STR.erzReopen} variant="danger" onPress={onReopen} loading={busy} disabled={busy || !paper || !reason.trim()} />
            </View>
          </View>
        ) : null}

        {msg ? <Notice message={msg.text} tone={msg.tone} /> : null}
      </Card>
    </View>
  );
}
