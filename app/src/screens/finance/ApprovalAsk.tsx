/**
 * "Ask the Principal" (owner 27 Dec 2026): when the server says a money change needs approval, this card
 * takes the reason and sends the same change as a request. Nothing changes until the Principal approves.
 * A bottom sheet (not a card in the page): the button that was pressed is often far below the top.
 */
import React, { useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMutation } from "urql";
import { FINANCE_NEEDS_APPROVAL_BN } from "@scd/shared";
import { ASK_FINANCE_CHANGE } from "../../graphql/finance";
import { Body, Button, Field, Notice } from "../../components/ui";
import { STR, financeChangeKindLabel } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { makeStyles, radius, space } from "../../theme";
import { useToast } from "../../state/ToastContext";

interface Pending {
  kind: string;
  payload: object;
}

type ServerError = { graphQLErrors?: ReadonlyArray<{ message: string }> } | undefined;

export function useApprovalAsk(onSent?: () => void): {
  /** True when the error was "needs the Principal" and the card is now showing. */
  intercept: (error: ServerError, kind: string, payload: object) => boolean;
  /** Show the card straight away, when the screen already knows this needs the Principal. */
  open: (kind: string, payload: object) => void;
  card: React.ReactElement | null;
} {
  const toast = useToast();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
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
    onSent?.();
  }

  function open(kind: string, payload: object): void {
    setPending({ kind, payload });
    setError(null);
  }

  function intercept(err: ServerError, kind: string, payload: object): boolean {
    if (!err?.graphQLErrors?.some((e) => e.message === FINANCE_NEEDS_APPROVAL_BN)) return false;
    open(kind, payload);
    return true;
  }

  // Back or a tap outside closes it, but never while the request is being sent.
  const dismiss = (): void => {
    if (!busy) close();
  };

  const card = pending ? (
    <Modal visible transparent animationType="fade" onRequestClose={dismiss}>
      <KeyboardAvoidingView style={styles.wrap} behavior={Platform.OS === "ios" ? "padding" : "height"} enabled={Platform.OS !== "web"}>
        <Pressable style={styles.backdrop} onPress={dismiss} accessibilityLabel={STR.finUndoKeep} />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + space(4) }]}>
          <Body style={{ fontWeight: "700" }}>{financeChangeKindLabel(pending.kind)}</Body>
          <Body>{STR.finChangeNeedsApproval}</Body>
          {error ? <Notice message={error} tone="danger" /> : null}
          <Field label={STR.finChangeReason} value={reason} onChangeText={setReason} />
          <Button title={STR.finUndoSend} onPress={() => void onSend()} loading={busy} disabled={busy} />
          <Button title={STR.finUndoKeep} variant="ghost" onPress={close} disabled={busy} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  ) : null;

  return { intercept, open, card };
}

const useStyles = makeStyles((colors) => ({
  wrap: { flex: 1, justifyContent: "flex-end" },
  backdrop: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.4)" },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.md,
    borderTopRightRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space(4),
    gap: space(2),
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
  },
}));
