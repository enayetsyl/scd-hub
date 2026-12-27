/**
 * "Ask the Principal" (owner 27 Dec 2026): when the server says a money change needs approval, this card
 * takes the reason and sends the same change as a request. Nothing changes until the Principal approves.
 */
import React, { useState } from "react";
import { useMutation } from "urql";
import { FINANCE_NEEDS_APPROVAL_BN } from "@scd/shared";
import { ASK_FINANCE_CHANGE } from "../../graphql/finance";
import { Card, Body, Button, Field, Notice } from "../../components/ui";
import { STR, financeChangeKindLabel } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme/tokens";
import { useToast } from "../../state/ToastContext";

interface Pending {
  kind: string;
  payload: object;
}

type ServerError = { graphQLErrors?: ReadonlyArray<{ message: string }> } | undefined;

export function useApprovalAsk(): {
  /** True when the error was "needs the Principal" and the card is now showing. */
  intercept: (error: ServerError, kind: string, payload: object) => boolean;
  card: React.ReactElement | null;
} {
  const toast = useToast();
  const [, send] = useMutation(ASK_FINANCE_CHANGE);
  const [pending, setPending] = useState<Pending | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close(): void {
    setPending(null);
    setReason("");
    setError(null);
  }

  async function onSend(): Promise<void> {
    if (!pending) return;
    if (!reason.trim()) return setError(STR.finUndoReasonNeeded);
    setBusy(true);
    const res = await send({ kind: pending.kind, payload: JSON.stringify(pending.payload), reason: reason.trim() });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    close();
    toast.show(STR.finUndoAsked, "ok");
  }

  function intercept(err: ServerError, kind: string, payload: object): boolean {
    if (!err?.graphQLErrors?.some((e) => e.message === FINANCE_NEEDS_APPROVAL_BN)) return false;
    setPending({ kind, payload });
    setError(null);
    return true;
  }

  const card = pending ? (
    <Card style={{ marginBottom: space(2), gap: space(2) }}>
      <Body style={{ fontWeight: "700" }}>{financeChangeKindLabel(pending.kind)}</Body>
      <Body>{STR.finChangeNeedsApproval}</Body>
      {error ? <Notice message={error} tone="danger" /> : null}
      <Field label={STR.finChangeReason} value={reason} onChangeText={setReason} />
      <Button title={STR.finUndoSend} onPress={() => void onSend()} loading={busy} disabled={busy} />
      <Button title={STR.finUndoKeep} variant="ghost" onPress={close} disabled={busy} />
    </Card>
  ) : null;

  return { intercept, card };
}
