/**
 * The undo controls under one saved money row. The Principal undoes at once; everybody else writes a
 * reason and asks (owner 27 Dec 2026). The server enforces both.
 */
import React, { useState } from "react";
import { View } from "react-native";
import { useMutation } from "urql";
import { WITHDRAW_FINANCE_CHANGE } from "../../graphql/finance";
import { Muted, Button, Field, Notice } from "../../components/ui";
import { STR } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme/tokens";
import { useToast } from "../../state/ToastContext";

export default function UndoRowActions(props: {
  isPrincipal: boolean;
  /** May ask the Principal (finance_ledger:request_undo). */
  canAsk: boolean;
  requestId: string | null;
  requestMine: boolean;
  busy: boolean;
  disabled: boolean;
  onUndo: () => void;
  /** Sends the request; returns false when the server refused it. */
  onAsk: (reason: string) => Promise<boolean>;
  onChanged: () => void;
}): React.ReactElement | null {
  const toast = useToast();
  const [, withdraw] = useMutation(WITHDRAW_FINANCE_CHANGE);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);

  async function send(): Promise<void> {
    if (!reason.trim()) {
      toast.show(STR.finUndoReasonNeeded, "danger");
      return;
    }
    setSending(true);
    const ok = await props.onAsk(reason.trim());
    setSending(false);
    if (ok) {
      setOpen(false);
      setReason("");
    }
  }

  async function takeBack(): Promise<void> {
    if (!props.requestId) return;
    setSending(true);
    const res = await withdraw({ requestId: props.requestId });
    setSending(false);
    if (res.error) toast.show(friendlyError(res.error), "danger");
    else toast.show(STR.finUndoWithdrawn, "ok");
    props.onChanged();
  }

  const pending = !!props.requestId;
  return (
    <View style={{ gap: space(1) }}>
      {pending ? <Notice tone="warn" message={STR.finUndoWaiting} /> : null}
      {props.isPrincipal ? (
        <Button title={STR.finUndo} variant="ghost" onPress={props.onUndo} loading={props.busy} disabled={props.disabled} />
      ) : pending ? (
        props.requestMine && props.canAsk ? <Button title={STR.finUndoWithdraw} variant="ghost" onPress={() => void takeBack()} loading={sending} /> : null
      ) : props.canAsk ? (
        open ? (
          <>
            <Field label={STR.finUndoReason} value={reason} onChangeText={setReason} multiline />
            <Muted>{STR.finUndoAskNote}</Muted>
            <Button title={STR.finUndoSend} onPress={() => void send()} loading={sending} disabled={sending} />
            <Button title={STR.finUndoKeep} variant="ghost" onPress={() => setOpen(false)} disabled={sending} />
          </>
        ) : (
          <Button title={STR.finUndoAsk} variant="ghost" onPress={() => setOpen(true)} />
        )
      ) : null}
    </View>
  );
}
