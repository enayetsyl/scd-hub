/**
 * DayEntries — the chosen day's postings under Daily Entry (finance_ledger:view), paged, with the
 * undo (Principal only; others ask — UndoRowActions) behind a confirm. An undo appends a reversing entry on the SAME
 * day; the original is never edited. A reversed entry and a reversal are marked and have no undo.
 */
import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { useMutation, useQuery } from "urql";
import { REQUEST_FINANCE_UNDO, FINANCE_DAY_POSTINGS_QUERY, REVERSE_FINANCE_POSTING, type FinanceDayPostingT } from "../../graphql/finance";
import { latinDigits } from "../../lib/financeInput";
import SavedFeeLines from "./SavedFeeLines";
import { latinDate, latinMoney } from "./latin";
import UndoRowActions from "./UndoRowActions";
import { Card, Body, Muted, Button, Divider, Loader, Row } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { PAGE_SIZE, usePageState } from "../../lib/paging";
import {
  STR,
  financeExpenseHeadLabel,
  financeIncomeHeadLabel,
  financeModeLabel,
  financePostingKindLabel,
  ledgerKindLabel,
} from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme/tokens";
import { useAuth } from "../../auth/AuthContext";
import { useConfirm } from "../../state/ConfirmContext";
import { useToast } from "../../state/ToastContext";

function headText(e: FinanceDayPostingT): string {
  const p = e.posting;
  if (p.incomeHead) return financeIncomeHeadLabel(p.incomeHead);
  if (p.expenseHead) return financeExpenseHeadLabel(p.expenseHead);
  return "";
}

export default function DayEntries({ date, reloadKey }: { date: string; reloadKey: number }): React.ReactElement {
  const { can, role } = useAuth();
  const isPrincipal = role === "PRINCIPAL";
  const { confirmAction } = useConfirm();
  const toast = useToast();
  const day = date.trim();
  const [page, setPage] = usePageState(day);
  const [q, refetch] = useQuery({
    query: FINANCE_DAY_POSTINGS_QUERY,
    variables: { date: day, page, pageSize: PAGE_SIZE },
    pause: !day,
    requestPolicy: "cache-and-network",
  });
  const [, reverse] = useMutation(REVERSE_FINANCE_POSTING);
  const [, ask] = useMutation(REQUEST_FINANCE_UNDO);
  const [busyId, setBusyId] = useState<string | null>(null);
  const result = q.data?.financeDayPostingsPage;
  const rows = result?.rows ?? [];

  useEffect(() => {
    if (reloadKey > 0) refetch({ requestPolicy: "network-only" });
  }, [reloadKey, refetch]);

  async function onUndo(e: FinanceDayPostingT): Promise<void> {
    const p = e.posting;
    const what = `${latinDate(p.date)} · ${financePostingKindLabel(p.kind)} · ${latinMoney(p.amount)}`;
    const ok = await confirmAction({
      title: STR.finUndoTitle,
      message: [what, e.salaryLinked ? STR.finUndoSalaryNote : null, e.imported ? STR.finUndoImportedNote : null, STR.finUndoNote]
        .filter(Boolean)
        .join("\n"),
      confirmLabel: STR.finUndoYes,
      cancelLabel: STR.finUndoKeep,
    });
    if (!ok) return;
    setBusyId(p.id);
    const res = await reverse({ postingId: p.id });
    setBusyId(null);
    if (res.error) toast.show(friendlyError(res.error), "danger");
    else toast.show(STR.finUndone, "ok");
    // Also after a refusal: someone else may have undone it meanwhile.
    refetch({ requestPolicy: "network-only" });
  }

  async function onAsk(id: string, reason: string): Promise<boolean> {
    const res = await ask({ postingId: id, reason });
    if (res.error) toast.show(friendlyError(res.error), "danger");
    else toast.show(STR.finUndoAsked, "ok");
    refetch({ requestPolicy: "network-only" });
    return !res.error;
  }

  return (
    <Card>
      <Body style={{ fontWeight: "700" }}>{STR.finDayEntries}</Body>
      {day ? <Muted>{latinDate(day)}</Muted> : null}
      {q.fetching && rows.length === 0 ? (
        <Loader label={STR.loading} />
      ) : q.error ? (
        <Muted style={{ marginTop: space(2) }}>{friendlyError(q.error)}</Muted>
      ) : rows.length === 0 ? (
        <Muted style={{ marginTop: space(2) }}>{STR.finNone}</Muted>
      ) : (
        rows.map((e) => {
          const p = e.posting;
          const isReversal = !!p.reversesPostingId;
          const where = p.toLedger
            ? `${financeModeLabel(p.mode)} → ${ledgerKindLabel(p.toLedger)}`
            : financeModeLabel(p.mode);
          const head = headText(e);
          const student = [e.studentName, e.studentSchoolId].filter(Boolean).join(" · ");
          return (
            <View key={p.id} style={{ marginTop: space(2) }}>
              <Row label={`${financePostingKindLabel(p.kind)} · ${where}`} value={latinMoney(isReversal ? -p.amount : p.amount)} />
              {head ? <Body>{head}</Body> : null}
              {p.feeLines?.length ? <SavedFeeLines lines={p.feeLines} payer={p.payer} providerName={e.providerName} /> : null}
              {student ? <Body>{student}</Body> : null}
              {/* A reversal's stored note is only the original's database id. */}
              {p.note && !isReversal ? <Muted>{p.note}</Muted> : null}
              {e.enteredByName ? <Muted>{`${STR.finEnteredBy}: ${e.enteredByName}`}</Muted> : null}
              {e.imported ? <Muted>{STR.finImported}</Muted> : null}
              {isReversal ? <Muted>{STR.finIsReversal}</Muted> : null}
              {e.reversed ? <Muted>{STR.finReversedMark}</Muted> : null}
              {!isReversal && !e.reversed ? (
                <UndoRowActions
                  isPrincipal={isPrincipal}
                  canAsk={can("finance_ledger:request_undo")}
                  requestId={e.undoRequestId}
                  requestMine={e.undoRequestMine}
                  busy={busyId === p.id}
                  disabled={busyId !== null}
                  onUndo={() => void onUndo(e)}
                  onAsk={(reason) => onAsk(p.id, reason)}
                  onChanged={() => refetch({ requestPolicy: "network-only" })}
                />
              ) : null}
              <Divider />
            </View>
          );
        })
      )}
      <Pager page={page} pageSize={PAGE_SIZE} total={result?.total ?? 0} onPage={setPage} digits={latinDigits} />
    </Card>
  );
}
