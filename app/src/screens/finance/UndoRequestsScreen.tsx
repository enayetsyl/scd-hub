/**
 * The Principal's open undo requests (owner 27 Dec 2026): what the row is, who entered it, who asks and
 * why; approve (a reversing entry is added) or refuse.
 */
import React, { useState } from "react";
import { ScrollView, View } from "react-native";
import { useMutation, useQuery } from "urql";
import { APPROVE_FINANCE_CHANGE, FINANCE_CHANGE_REQUESTS_QUERY, REFUSE_FINANCE_CHANGE, type FinanceChangeRowT } from "../../graphql/finance";
import { Screen, Card, Body, Muted, Button, Field, Loader, Row } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { PAGE_SIZE, usePageState } from "../../lib/paging";
import {
  STR,
  financeChangeKindLabel,
  financeExpenseHeadLabel,
  financeIncomeHeadLabel,
  financeModeLabel,
  financePostingKindLabel,
  isoDateLabel,
  ledgerKindLabel,
  money,
  qardIouDirectionLabel,
  qardIouTypeLabel,
} from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { StatementRequestLines, type ShownWarnings } from "./StatementRequestLines";
import { space } from "../../theme/tokens";
import { useConfirm } from "../../state/ConfirmContext";
import { useToast } from "../../state/ToastContext";
import SavedFeeLines from "./SavedFeeLines";

export const isUndo = (r: FinanceChangeRowT) => r.request.targetKind === "POSTING" || r.request.targetKind === "QARD";

export function kindText(r: FinanceChangeRowT): string {
  if (!isUndo(r)) return financeChangeKindLabel(r.request.targetKind);
  if (!r.rowKind) return "";
  return r.request.targetKind === "QARD" ? qardIouDirectionLabel(r.rowKind) : financePostingKindLabel(r.rowKind);
}

export function headText(r: FinanceChangeRowT): string {
  if (!r.head) return "";
  if (r.request.targetKind === "QARD") return qardIouTypeLabel(r.head);
  return r.rowKind === "OTHER_INCOME" ? financeIncomeHeadLabel(r.head) : financeExpenseHeadLabel(r.head);
}

export default function UndoRequestsScreen(): React.ReactElement {
  const { confirmAction } = useConfirm();
  const toast = useToast();
  const [page, setPage] = usePageState("undo");
  const [q, refetch] = useQuery({
    query: FINANCE_CHANGE_REQUESTS_QUERY,
    variables: { page, pageSize: PAGE_SIZE },
    requestPolicy: "cache-and-network",
  });
  const [, approve] = useMutation(APPROVE_FINANCE_CHANGE);
  const [, refuse] = useMutation(REFUSE_FINANCE_CHANGE);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  // Statement uploads: the warnings each card is showing, and a count that makes it read them again.
  const [shown, setShown] = useState<Record<string, ShownWarnings>>({});
  const [reloadKey, setReloadKey] = useState(0);
  const result = q.data?.financeChangeRequestsPage;
  const rows = result?.rows ?? [];

  async function decide(r: FinanceChangeRowT, yes: boolean): Promise<void> {
    const id = r.request.id;
    if (yes) {
      const ok = await confirmAction({
        title: isUndo(r) ? STR.finUndoTitle : STR.finChangeApproveTitle,
        message: isUndo(r) ? [`${kindText(r)} · ${money(r.amount ?? 0)}`, STR.finUndoNote].join("\n") : [r.request.summary, ...(shown[id]?.texts ?? []), ...r.request.details].join("\n"),
        confirmLabel: isUndo(r) ? STR.finUndoYes : STR.finUndoApprove,
        cancelLabel: STR.finUndoKeep,
      });
      if (!ok) return;
    }
    setBusyId(id);
    const input = { requestId: id, note: notes[id]?.trim() || null };
    const res = await (yes ? approve({ ...input, shownWarnings: shown[id]?.keys ?? null }) : refuse(input));
    setBusyId(null);
    if (res.error) toast.show(friendlyError(res.error), "danger");
    else toast.show(!yes ? STR.finUndoRefused : isUndo(r) ? STR.finUndone : STR.finChangeApproved, "ok");
    refetch({ requestPolicy: "network-only" });
    setReloadKey((n) => n + 1);
  }

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4), gap: space(3) }}>
        {q.fetching && rows.length === 0 ? (
          <Loader label={STR.loading} />
        ) : q.error ? (
          <Muted>{friendlyError(q.error)}</Muted>
        ) : rows.length === 0 ? (
          <Muted>{STR.finUndoNoRequests}</Muted>
        ) : (
          rows.map((r) => {
            const id = r.request.id;
            const where = r.mode
              ? r.toLedger
                ? `${financeModeLabel(r.mode)} → ${ledgerKindLabel(r.toLedger)}`
                : financeModeLabel(r.mode)
              : "";
            return (
              <Card key={id}>
                <Row label={[kindText(r), where].filter(Boolean).join(" · ")} value={r.amount === null ? "" : money(r.amount)} />
                {isUndo(r) ? null : <Body>{r.request.summary}</Body>}
                {r.request.details.map((d) => <Body key={d}>{d}</Body>)}
                {r.date ? <Muted>{isoDateLabel(r.date)}</Muted> : null}
                {headText(r) ? <Body>{headText(r)}</Body> : null}
                {r.personName ? <Body>{r.personName}</Body> : null}
                {r.feeLines.length ? <SavedFeeLines lines={r.feeLines} payer={r.payer} providerName={r.providerName} /> : null}
                {r.note ? <Muted>{r.note}</Muted> : null}
                {r.enteredByName ? <Muted>{`${STR.finEnteredBy}: ${r.enteredByName}`}</Muted> : null}
                {r.requestedByName ? <Body>{`${STR.finUndoAskedBy}: ${r.requestedByName}`}</Body> : null}
                <Body>{`${isUndo(r) ? STR.finUndoReason : STR.finChangeReason}: ${r.request.reason}`}</Body>
                {r.reversed ? <Muted>{STR.finReversedMark}</Muted> : null}
                {r.request.targetKind === "BANK_STATEMENT_IMPORT" ? <StatementRequestLines requestId={id} reloadKey={reloadKey} onShown={(s) => setShown((all) => ({ ...all, [id]: s }))} /> : null}
                <View style={{ marginTop: space(2), gap: space(2) }}>
                  <Field label={STR.finUndoDecisionNote} value={notes[id] ?? ""} onChangeText={(t) => setNotes((n) => ({ ...n, [id]: t }))} />
                  <Button title={STR.finUndoApprove} onPress={() => void decide(r, true)} loading={busyId === id} disabled={busyId !== null} />
                  {r.request.status === "PENDING" ? (
                    <Button title={STR.finUndoRefuse} variant="ghost" onPress={() => void decide(r, false)} disabled={busyId !== null} />
                  ) : (
                    <Muted>{r.request.stillApplying ? STR.finUndoRetrySoon : STR.finUndoUnfinished}</Muted>
                  )}
                </View>
              </Card>
            );
          })
        )}
        <Pager page={page} pageSize={PAGE_SIZE} total={result?.total ?? 0} onPage={setPage} />
      </ScrollView>
    </Screen>
  );
}
