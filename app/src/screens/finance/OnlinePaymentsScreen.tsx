/**
 * OnlinePaymentsScreen (finance adoption S3) — "অনলাইন পেমেন্ট — ব্যাংকে এসেছে কি?".
 * Every Sylhet online receipt with its state (pending / reached the bank / settled by hand), the
 * "collected online, not yet in bank" total + oldest pending age, month + state filters, the bank
 * credits the app would not guess (pick the receipts yourself), and hand settle / take back with a
 * note. View = reconciliation:view; settle actions = reconciliation:create (re-gated server-side).
 */
import React, { useState } from "react";
import { ScrollView, View } from "react-native";
import { useQuery, useMutation } from "urql";
import {
  ONLINE_RECEIPTS_PAGE_QUERY,
  ONLINE_SETTLEMENT_TOTALS_QUERY,
  ONLINE_SETTLEMENT_AMBIGUOUS_QUERY,
  AUTO_SETTLE_ONLINE_PAYMENTS,
  SETTLE_ONLINE_RECEIPT_MANUAL,
  UNSETTLE_ONLINE_RECEIPT,
  SETTLE_ONLINE_RECEIPTS_TO_LINE,
  SETTLE_ONLINE_MONTH_MANUAL,
  ONLINE_MONTH_SETTLE_BATCHES_QUERY,
  UNDO_ONLINE_MONTH_SETTLE,
  type OnlineReceiptT,
  type OnlineStateT,
} from "../../graphql/onlineSettlement";
import { Screen, Card, Body, Muted, Button, Field, Row, Notice, Divider, Loader, ErrorBanner, Badge, Chip, ChipRow } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { usePageState, PAGE_SIZE } from "../../lib/paging";
import { dateKey } from "../../lib/dates";
import { STR, money } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme/tokens";
import { useAuth } from "../../auth/AuthContext";
import { useConfirm } from "../../state/ConfirmContext";
import { useApprovalAsk } from "./ApprovalAsk";

const STATE_LABEL: Record<OnlineStateT, () => string> = {
  PENDING: () => STR.finOnlPending,
  SETTLED: () => STR.finOnlSettled,
  SETTLED_MANUAL: () => STR.finOnlSettledManual,
  BEFORE_STATEMENTS: () => STR.finOnlBeforeStatements,
};
const STATE_TONE: Record<OnlineStateT, "danger" | "ok" | "info" | "muted"> = { PENDING: "danger", SETTLED: "ok", SETTLED_MANUAL: "info", BEFORE_STATEMENTS: "muted" };

export default function OnlinePaymentsScreen(): React.ReactElement {
  const ask = useApprovalAsk();
  const { can } = useAuth();
  const canWrite = can("reconciliation:create");

  const [month, setMonth] = useState("");
  const [state, setState] = useState<OnlineStateT | "">("");
  const [page, setPage] = usePageState(`${month}|${state}`);
  const monthOk = month === "" || /^\d{4}-(0[1-9]|1[0-2])$/.test(month);

  const [listQ, refetchList] = useQuery({
    query: ONLINE_RECEIPTS_PAGE_QUERY,
    variables: { month: month || null, state: state || null, page, pageSize: PAGE_SIZE },
    pause: !monthOk,
    requestPolicy: "cache-and-network",
  });
  const [totalsQ, refetchTotals] = useQuery({ query: ONLINE_SETTLEMENT_TOTALS_QUERY, variables: { month: null }, requestPolicy: "cache-and-network" });
  // The month's before-statements receipts (what "settle a month by hand" would mark) — count + total shown before the confirm.
  const [monthTotQ, refetchMonthTot] = useQuery({ query: ONLINE_SETTLEMENT_TOTALS_QUERY, variables: { month: month || null }, pause: !month || !monthOk, requestPolicy: "cache-and-network" });
  const [batchQ, refetchBatches] = useQuery({ query: ONLINE_MONTH_SETTLE_BATCHES_QUERY, variables: { month: month || null }, pause: !month || !monthOk, requestPolicy: "cache-and-network" });
  const [ambQ, refetchAmb] = useQuery({ query: ONLINE_SETTLEMENT_AMBIGUOUS_QUERY, variables: {}, requestPolicy: "cache-and-network" });
  const rows = listQ.data?.onlineReceiptsPage?.rows ?? [];
  const totals = totalsQ.data?.onlineSettlementTotals;
  const ambiguous = ambQ.data?.onlineSettlementAmbiguous ?? [];

  const [, runAuto] = useMutation(AUTO_SETTLE_ONLINE_PAYMENTS);
  const [, runToLine] = useMutation(SETTLE_ONLINE_RECEIPTS_TO_LINE);
  const [, runMonth] = useMutation(SETTLE_ONLINE_MONTH_MANUAL);
  const [, runUndoMonth] = useMutation(UNDO_ONLINE_MONTH_SETTLE);
  const { confirmAction } = useConfirm();
  const [monthNote, setMonthNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [lineId, setLineId] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);

  function reload(): void {
    refetchList({ requestPolicy: "network-only" });
    refetchTotals({ requestPolicy: "network-only" });
    refetchAmb({ requestPolicy: "network-only" });
    if (month && monthOk) {
      refetchMonthTot({ requestPolicy: "network-only" });
      refetchBatches({ requestPolicy: "network-only" });
    }
  }

  async function onAuto(): Promise<void> {
    setBusy(true);
    setError(null);
    const res = await runAuto({});
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    const r = res.data?.autoSettleOnlinePayments;
    setOk(`${STR.finOnlAutoDone} ${r?.settled ?? 0} · ${STR.finOnlAmbiguousTitle}: ${r?.ambiguous ?? 0}`);
    reload();
  }

  async function onSettleMonth(): Promise<void> {
    if (!month || !monthOk || monthNote.trim() === "") return;
    const mt = monthTotQ.data?.onlineSettlementTotals;
    if (!mt || mt.beforeStatementsCount === 0) return;
    if (!(await confirmAction({ title: STR.finOnlMonthSettleTitle, message: `${STR.finOnlMonthSettleConfirm} ${mt.beforeStatementsCount} · ${money(mt.beforeStatementsTotal)}`, confirmLabel: STR.finOnlMonthSettleBtn }))) return;
    setBusy(true);
    setError(null);
    const res = await runMonth({ month, note: monthNote });
    setBusy(false);
    if (res.error) {
      if (ask.intercept(res.error, "ONLINE_MONTH_SETTLE", { month, note: monthNote })) return;
      return setError(friendlyError(res.error));
    }
    setMonthNote("");
    setOk(`${STR.finOnlMonthSettleDone} ${res.data?.settleOnlineMonthManual ?? 0}`);
    reload();
  }

  async function onUndoMonth(batchId: string, count: number): Promise<void> {
    if (!(await confirmAction({ title: STR.finOnlMonthUndoBtn, message: `${STR.finOnlMonthUndoConfirm} ${count}`, confirmLabel: STR.finOnlMonthUndoBtn }))) return;
    setBusy(true);
    setError(null);
    const res = await runUndoMonth({ batchId });
    setBusy(false);
    if (res.error) {
      if (ask.intercept(res.error, "ONLINE_MONTH_UNDO", { batchId })) return;
      return setError(friendlyError(res.error));
    }
    setOk(`${STR.finOnlMonthUndoDone} ${res.data?.undoOnlineMonthSettle ?? 0}`);
    reload();
  }

  async function onSettleToLine(): Promise<void> {
    if (!lineId || picked.length === 0) return;
    setBusy(true);
    setError(null);
    const res = await runToLine({ lineId, postingIds: picked });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setLineId(null);
    setPicked([]);
    setOk(STR.finOnlSettledOk);
    reload();
  }

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4) }} keyboardShouldPersistTaps="handled">
        {ok ? <Notice message={ok} tone="ok" /> : null}
        {error ? <Notice message={error} tone="danger" /> : null}
        {ask.card}

        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.finOnlNotInBank}</Body>
          {totalsQ.fetching && !totals ? (
            <Loader label={STR.loading} />
          ) : totalsQ.error ? (
            <Muted>{friendlyError(totalsQ.error)}</Muted>
          ) : totals ? (
            <View>
              <Row label={STR.finOnlNotInBank} value={money(totals.pendingTotal)} />
              <Row label={STR.finOnlPendingCount} value={String(totals.pendingCount)} />
              {totals.oldestPendingAgeDays != null ? (
                <Row label={STR.finOnlOldest} value={`${totals.oldestPendingDate?.slice(0, 10) ?? ""} · ${totals.oldestPendingAgeDays} ${STR.finOnlDays}`} />
              ) : null}
              <Row label={STR.finOnlSettled} value={`${totals.settledCount} · ${money(totals.settledTotal)}`} />
              {totals.beforeStatementsCount > 0 ? (
                <Row label={STR.finOnlBeforeStatementsRow} value={`${totals.beforeStatementsCount} · ${money(totals.beforeStatementsTotal)}`} />
              ) : null}
            </View>
          ) : null}
          {canWrite ? <Button title={STR.finOnlAutoRun} variant="secondary" onPress={onAuto} loading={busy} disabled={busy} /> : null}
        </Card>

        {ambiguous.length > 0 ? (
          <Card>
            <Body style={{ fontWeight: "700" }}>{STR.finOnlAmbiguousTitle}</Body>
            <Muted>{STR.finOnlAmbiguousHint}</Muted>
            {ambiguous.map((a) => (
              <Card key={a.lineId} onPress={() => canWrite && setLineId(lineId === a.lineId ? null : a.lineId)}>
                <Body style={{ fontWeight: "700" }}>{`${a.bankDate.slice(0, 10)} · + ${money(a.credit)}`}</Body>
                <Muted>{`${STR.finOnlNearby}: ${a.candidateCount} · ${money(a.candidateTotal)}`}</Muted>
                {lineId === a.lineId ? <Badge text={STR.finOnlPickReceipts} tone="info" /> : null}
              </Card>
            ))}
            {lineId && picked.length > 0 ? <Button title={`${STR.finOnlSettleSelected} (${picked.length})`} onPress={onSettleToLine} loading={busy} disabled={busy} /> : null}
          </Card>
        ) : null}

        <Card>
          <Field label={STR.finOnlMonth} value={month} onChangeText={setMonth} autoCapitalize="none" />
          <ChipRow>
            <Chip label={STR.finBankStmtFilterAll} selected={state === ""} onPress={() => setState("")} />
            {(Object.keys(STATE_LABEL) as OnlineStateT[]).map((s) => (
              <Chip key={s} label={STATE_LABEL[s]()} selected={state === s} onPress={() => setState(s)} />
            ))}
          </ChipRow>
        </Card>

        {canWrite && month !== "" && monthOk ? (
          <Card>
            <Body style={{ fontWeight: "700" }}>{STR.finOnlMonthSettleTitle}</Body>
            <Muted>{STR.finOnlMonthSettleHint}</Muted>
            <Field label={STR.finNote} value={monthNote} onChangeText={setMonthNote} multiline />
            <Muted>{`${STR.finOnlMonthSettleWould} ${monthTotQ.data?.onlineSettlementTotals?.beforeStatementsCount ?? 0} · ${money(monthTotQ.data?.onlineSettlementTotals?.beforeStatementsTotal ?? 0)}`}</Muted>
            <Button
              title={STR.finOnlMonthSettleBtn}
              variant="secondary"
              onPress={onSettleMonth}
              loading={busy}
              disabled={busy || monthNote.trim() === "" || (monthTotQ.data?.onlineSettlementTotals?.beforeStatementsCount ?? 0) === 0}
            />
            {(batchQ.data?.onlineMonthSettleBatches ?? []).map((b) => (
              <View key={b.batchId} style={{ marginTop: space(2) }}>
                <Muted>{`${b.count} · ${b.note}`}</Muted>
                <Button title={STR.finOnlMonthUndoBtn} variant="danger" onPress={() => onUndoMonth(b.batchId, b.count)} disabled={busy} />
              </View>
            ))}
          </Card>
        ) : null}

        {listQ.fetching && rows.length === 0 ? (
          <Loader label={STR.loading} />
        ) : listQ.error ? (
          <ErrorBanner message={friendlyError(listQ.error)} onRetry={reload} />
        ) : rows.length === 0 ? (
          <Muted>{STR.finNone}</Muted>
        ) : (
          rows.map((r) => (
            <ReceiptCard
              key={r.postingId}
              row={r}
              canWrite={canWrite}
              selectable={lineId != null && r.state === "PENDING"}
              selected={picked.includes(r.postingId)}
              onToggleSelect={() => setPicked(picked.includes(r.postingId) ? picked.filter((x) => x !== r.postingId) : [...picked, r.postingId])}
              onChanged={() => {
                setOk(null);
                reload();
              }}
              onError={setError}
            />
          ))
        )}
        <Pager page={page} pageSize={PAGE_SIZE} total={listQ.data?.onlineReceiptsPage?.total ?? 0} onPage={setPage} />
      </ScrollView>
    </Screen>
  );
}

function ReceiptCard({
  row,
  canWrite,
  selectable,
  selected,
  onToggleSelect,
  onChanged,
  onError,
}: {
  row: OnlineReceiptT;
  canWrite: boolean;
  selectable: boolean;
  selected: boolean;
  onToggleSelect: () => void;
  onChanged: () => void;
  onError: (m: string | null) => void;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [, settle] = useMutation(SETTLE_ONLINE_RECEIPT_MANUAL);
  const [, unsettle] = useMutation(UNSETTLE_ONLINE_RECEIPT);
  const ask = useApprovalAsk();

  async function run<T extends { error?: unknown }>(p: Promise<T>, change: { kind: string; payload: object }): Promise<void> {
    setBusy(true);
    onError(null);
    const res = await p;
    setBusy(false);
    if (res.error) {
      if (ask.intercept(res.error as Parameters<typeof ask.intercept>[0], change.kind, change.payload)) return;
      return onError(friendlyError(res.error as Parameters<typeof friendlyError>[0]));
    }
    setOpen(false);
    setNote("");
    onChanged();
  }

  return (
    <>
      <Card onPress={() => (selectable ? onToggleSelect() : setOpen(!open))} style={row.state === "BEFORE_STATEMENTS" ? { opacity: 0.55 } : undefined}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), alignItems: "center" }}>
          <Badge text={STATE_LABEL[row.state]()} tone={STATE_TONE[row.state]} />
          <Body style={{ fontWeight: "700" }}>{money(row.amount)}</Body>
          <Muted>{row.date.slice(0, 10)}</Muted>
          {selectable ? <Badge text={selected ? "✓" : "○"} tone={selected ? "ok" : "muted"} /> : null}
        </View>
        <Body>{`${row.schoolId ?? "—"}${row.studentName ? ` · ${row.studentName}` : ""}`}</Body>
        <Muted>{row.head}</Muted>
        {row.state === "SETTLED" && row.bankDate ? (
          <Muted>{`${STR.finOnlBankDate}: ${row.bankDate.slice(0, 10)}${row.batchFee > 0 ? ` · ${STR.finOnlFee}: ${money(row.batchFee)}` : ""}${row.batchSize > 1 ? ` · ${row.batchSize}` : ""}`}</Muted>
        ) : null}
        {row.state === "SETTLED_MANUAL" ? <Muted>{row.note ?? ""}</Muted> : null}
        {row.state === "PENDING" && row.ageDays != null ? <Muted>{`${row.ageDays} ${STR.finOnlDays}`}</Muted> : null}

        {open && canWrite ? (
          <View style={{ marginTop: space(2) }}>
            <Divider />
            {row.state === "PENDING" || row.state === "BEFORE_STATEMENTS" ? (
              <>
                <Field label={STR.finNote} value={note} onChangeText={setNote} multiline />
                <Button title={STR.finOnlSettleManual} disabled={busy || note.trim() === ""} onPress={() => run(settle({ postingId: row.postingId, note }), { kind: "ONLINE_SETTLE", payload: { postingId: row.postingId, note } })} />
              </>
            ) : (
              <Button title={STR.finOnlUnsettle} variant="ghost" disabled={busy} onPress={() => run(unsettle({ postingId: row.postingId }), { kind: "ONLINE_UNSETTLE", payload: { postingId: row.postingId } })} />
            )}
          </View>
        ) : null}
      </Card>
      {/* Outside the card: a tap in the sheet must not open or close the receipt. */}
      {ask.card}
    </>
  );
}
