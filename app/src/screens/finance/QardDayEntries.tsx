/**
 * QardDayEntries — the chosen day's Qard/IOU entries under the register form (qard:view), paged,
 * with the same undo / ask-for-undo as Daily Entry.
 */
import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { useMutation, useQuery } from "urql";
import { REQUEST_QARD_IOU_UNDO, QARD_IOU_DAY_ENTRIES_QUERY, REVERSE_QARD_IOU_ENTRY, type QardIouDayEntryT } from "../../graphql/finance";
import UndoRowActions from "./UndoRowActions";
import { Card, Body, Muted, Button, Divider, Loader, Row } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { PAGE_SIZE, usePageState } from "../../lib/paging";
import { STR, financeModeLabel, isoDateLabel, money, qardIouDirectionLabel, qardIouTypeLabel } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme/tokens";
import { useAuth } from "../../auth/AuthContext";
import { useConfirm } from "../../state/ConfirmContext";
import { useToast } from "../../state/ToastContext";

export default function QardDayEntries({ date, reloadKey }: { date: string; reloadKey: number }): React.ReactElement {
  const { can, role } = useAuth();
  const isPrincipal = role === "PRINCIPAL";
  const { confirmAction } = useConfirm();
  const toast = useToast();
  const day = date.trim();
  const [page, setPage] = usePageState(day);
  const [q, refetch] = useQuery({
    query: QARD_IOU_DAY_ENTRIES_QUERY,
    variables: { date: day, page, pageSize: PAGE_SIZE },
    pause: !day,
    requestPolicy: "cache-and-network",
  });
  const [, reverse] = useMutation(REVERSE_QARD_IOU_ENTRY);
  const [, ask] = useMutation(REQUEST_QARD_IOU_UNDO);
  const [busyId, setBusyId] = useState<string | null>(null);
  const result = q.data?.qardIouDayEntriesPage;
  const rows = result?.rows ?? [];

  useEffect(() => {
    if (reloadKey > 0) refetch({ requestPolicy: "network-only" });
  }, [reloadKey, refetch]);

  async function onUndo(row: QardIouDayEntryT): Promise<void> {
    const e = row.entry;
    const what = `${isoDateLabel(e.date)} · ${qardIouDirectionLabel(e.direction)} · ${money(e.amount)}`;
    const ok = await confirmAction({
      title: STR.finUndoTitle,
      message: [what, row.partyName, row.imported ? STR.finUndoImportedNote : null, STR.finUndoNote].filter(Boolean).join("\n"),
      confirmLabel: STR.finUndoYes,
      cancelLabel: STR.finUndoKeep,
    });
    if (!ok) return;
    setBusyId(e.id);
    const res = await reverse({ entryId: e.id });
    setBusyId(null);
    if (res.error) toast.show(friendlyError(res.error), "danger");
    else toast.show(STR.finUndone, "ok");
    refetch({ requestPolicy: "network-only" });
  }

  async function onAsk(id: string, reason: string): Promise<boolean> {
    const res = await ask({ entryId: id, reason });
    if (res.error) toast.show(friendlyError(res.error), "danger");
    else toast.show(STR.finUndoAsked, "ok");
    refetch({ requestPolicy: "network-only" });
    return !res.error;
  }

  return (
    <Card>
      <Body style={{ fontWeight: "700" }}>{STR.finDayEntries}</Body>
      {day ? <Muted>{isoDateLabel(day)}</Muted> : null}
      {q.fetching && rows.length === 0 ? (
        <Loader label={STR.loading} />
      ) : q.error ? (
        <Muted style={{ marginTop: space(2) }}>{friendlyError(q.error)}</Muted>
      ) : rows.length === 0 ? (
        <Muted style={{ marginTop: space(2) }}>{STR.finNone}</Muted>
      ) : (
        rows.map((row) => {
          const e = row.entry;
          const isReversal = !!e.reversesEntryId;
          return (
            <View key={e.id} style={{ marginTop: space(2) }}>
              <Row label={`${qardIouDirectionLabel(e.direction)} · ${financeModeLabel(e.mode)}`} value={money(isReversal ? -e.amount : e.amount)} />
              <Body>{[qardIouTypeLabel(e.type), row.partyName].filter(Boolean).join(" · ")}</Body>
              {e.note && !isReversal ? <Muted>{e.note}</Muted> : null}
              {row.enteredByName ? <Muted>{`${STR.finEnteredBy}: ${row.enteredByName}`}</Muted> : null}
              {row.imported ? <Muted>{STR.finImported}</Muted> : null}
              {isReversal ? <Muted>{STR.finIsReversal}</Muted> : null}
              {row.reversed ? <Muted>{STR.finReversedMark}</Muted> : null}
              {!isReversal && !row.reversed ? (
                <UndoRowActions
                  isPrincipal={isPrincipal}
                  canAsk={can("finance_ledger:request_undo")}
                  requestId={row.undoRequestId}
                  requestMine={row.undoRequestMine}
                  busy={busyId === e.id}
                  disabled={busyId !== null}
                  onUndo={() => void onUndo(row)}
                  onAsk={(reason) => onAsk(e.id, reason)}
                  onChanged={() => refetch({ requestPolicy: "network-only" })}
                />
              ) : null}
              <Divider />
            </View>
          );
        })
      )}
      <Pager page={page} pageSize={PAGE_SIZE} total={result?.total ?? 0} onPage={setPage} />
    </Card>
  );
}
