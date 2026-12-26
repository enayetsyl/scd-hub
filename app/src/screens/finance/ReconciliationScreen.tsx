/**
 * ReconciliationScreen (FIN-4, finance:manage) — reconcile the app's DERIVED balance
 * against the bank statement + the entered Eximus per-ledger control figure. Records a
 * reconciliation, shows the bank/Eximus diffs, and lists recent history. Eximus stays a
 * manual parallel figure (no live link). Every action is re-gated server-side.
 */
import React, { useState } from "react";
import { ScrollView, View } from "react-native";
import { useQuery, useMutation } from "urql";
import { RECORD_RECONCILIATION, RECONCILIATION_HISTORY_PAGE_QUERY, EXIMUS_DAY_CHECKS_PAGE_QUERY } from "../../graphql/finance";
import { Screen, Card, Body, Muted, Button, Field, Row, Notice, Divider, Loader, ErrorBanner } from "../../components/ui";
import { DateField } from "../../components/DateField";
import { Pager } from "../../components/Pager";
import { usePageState, PAGE_SIZE } from "../../lib/paging";
import { dateKey, addDaysKey } from "../../lib/dates";
import { STR, money, reconSourceLabel } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { parseAmount } from "../../lib/financeInput";
import { space } from "../../theme/tokens";
import { useAuth } from "../../auth/AuthContext";

export default function ReconciliationScreen(): React.ReactElement {
  const { can } = useAuth();
  const [, record] = useMutation(RECORD_RECONCILIATION);

  const [date, setDate] = useState("");
  const [bankBal, setBankBal] = useState("");
  const [eximusCash, setEximusCash] = useState("");
  const [eximusBank, setEximusBank] = useState("");
  const [eximusOnline, setEximusOnline] = useState("");
  const [note, setNote] = useState("");

  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<{
    bankDiff: number | null;
    source: string | null;
    lineDate: string | null;
    eximus: { cash: number; bank: number; online: number } | null;
  } | null>(null);

  // D-#761: the history query REQUIRES from/to — it used to be sent `{}`, failed validation,
  // and the screen (no error shown) read "none". Default to the last 90 days and page it.
  const [histFrom, setHistFrom] = useState(() => addDaysKey(dateKey(), -89));
  const [histTo, setHistTo] = useState(() => dateKey());
  const [historyActive, setHistoryActive] = useState(false);
  const [histPage, setHistPage] = usePageState(`${histFrom}|${histTo}`);
  const [historyQ, refetchHistory] = useQuery({
    query: RECONCILIATION_HISTORY_PAGE_QUERY,
    variables: { from: histFrom, to: histTo, page: histPage, pageSize: PAGE_SIZE },
    pause: !historyActive || !histFrom || !histTo,
  });
  const historyPage = historyQ.data?.reconciliationHistoryPage;
  const history = historyPage?.rows ?? [];

  // The Eximus day figures read from uploaded files — a separate list shown beside the history for the same dates.
  const [checksPage, setChecksPage] = usePageState(`${histFrom}|${histTo}|eximus`);
  const [checksQ] = useQuery({
    query: EXIMUS_DAY_CHECKS_PAGE_QUERY,
    variables: { from: histFrom, to: histTo, page: checksPage, pageSize: PAGE_SIZE },
    pause: !historyActive || !histFrom || !histTo || !can("reconciliation:view"),
  });
  const checks = checksQ.data?.financeEximusDayChecksPage?.rows ?? [];

  async function onRecord(): Promise<void> {
    setError(null);
    setOk(null);
    if (!date.trim()) return setError(STR.errGeneric);
    // Eximus: all three blank → NOT sent (null), never 0/0/0; some blank → ask for all three.
    const ex = [eximusCash, eximusBank, eximusOnline].map((v) => v.trim());
    const filled = ex.filter(Boolean).length;
    if (filled > 0 && filled < 3) return setError(STR.finEximusAllThree);
    // A balance may be negative (an overdrawn account).
    const exNums = ex.map((v) => parseAmount(v, { signed: true }) as number);
    const bank = parseAmount(bankBal, { signed: true });
    if ((filled === 3 && exNums.some((n) => Number.isNaN(n))) || Number.isNaN(bank)) return setError(STR.finBadAmount);
    setBusy(true);
    const res = await record({
      date: date.trim(),
      bankStatementBalance: bank, // blank → the server takes the uploaded statement's balance
      eximusClosing: filled === 3 ? { CASH: exNums[0], BANK: exNums[1], ONLINE: exNums[2] } : null,
      note: note.trim() || null,
    });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    if (res.data) {
      const r = res.data.recordReconciliation;
      setOk(STR.finReconRecorded);
      const xd = r.eximusDiff;
      setLast({
        bankDiff: r.bankDiff ?? null,
        source: r.bankBalanceSource ?? null,
        lineDate: r.bankBalanceLineDate ?? null,
        eximus: xd ? { cash: xd.CASH, bank: xd.BANK, online: xd.ONLINE } : null,
      });
    }
  }

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4) }} keyboardShouldPersistTaps="handled">
        {ok ? <Notice message={ok} tone="ok" /> : null}
        {error ? <Notice message={error} tone="danger" /> : null}

        <Card>
          <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.finReconTitle}</Body>
          <DateField label={STR.finDate} value={date} onChange={setDate} />
          <Field label={STR.finBankStatement} value={bankBal} onChangeText={setBankBal} keyboardType="number-pad" />
          <Muted style={{ marginBottom: space(2) }}>{STR.finBankBlankHint}</Muted>
          <Field label={STR.finEximusCash} value={eximusCash} onChangeText={setEximusCash} keyboardType="number-pad" />
          <Field label={STR.finEximusBank} value={eximusBank} onChangeText={setEximusBank} keyboardType="number-pad" />
          <Field label={STR.finEximusOnline} value={eximusOnline} onChangeText={setEximusOnline} keyboardType="number-pad" />
          <Field label={STR.finNote} value={note} onChangeText={setNote} multiline />
          {can("reconciliation:create") ? (
            <Button title={STR.finSubmit} onPress={onRecord} loading={busy} disabled={busy} />
          ) : null}
          {last ? (
            <View style={{ marginTop: space(2) }}>
              <Divider />
              {last.bankDiff != null ? <Row label={STR.finBankDiff} value={money(last.bankDiff)} /> : null}
              {last.source ? <Row label={STR.finBankBalanceSource} value={`${reconSourceLabel(last.source)}${last.lineDate ? ` · ${last.lineDate}` : ""}`} /> : null}
              {last.eximus ? (
                <>
                  <Row label={`${STR.finEximusDiff} · ${STR.finEximusCash}`} value={money(last.eximus.cash)} />
                  <Row label={`${STR.finEximusDiff} · ${STR.finEximusBank}`} value={money(last.eximus.bank)} />
                  <Row label={`${STR.finEximusDiff} · ${STR.finEximusOnline}`} value={money(last.eximus.online)} />
                </>
              ) : null}
            </View>
          ) : null}
        </Card>

        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.finReconHistory}</Body>
          <DateField label={STR.finReconHistoryFrom} value={histFrom} onChange={setHistFrom} max={histTo || undefined} />
          <DateField label={STR.finReconHistoryTo} value={histTo} onChange={setHistTo} min={histFrom || undefined} />
          <Button title={STR.finLoad} variant="secondary" onPress={() => setHistoryActive(true)} />
          {historyActive && historyQ.fetching ? (
            <Loader label={STR.loading} />
          ) : historyActive && historyQ.error ? (
            <ErrorBanner message={friendlyError(historyQ.error)} onRetry={() => refetchHistory({ requestPolicy: "network-only" })} />
          ) : historyActive && history.length === 0 ? (
            <Muted style={{ marginTop: space(2) }}>{STR.finNone}</Muted>
          ) : (
            history.map((r) => (
              <Row
                key={r.id}
                label={r.date}
                value={`${STR.finBankDiff}: ${r.bankDiff != null ? money(r.bankDiff) : "—"}${r.bankBalanceSource ? ` · ${reconSourceLabel(r.bankBalanceSource)}${r.bankBalanceLineDate ? ` · ${r.bankBalanceLineDate}` : ""}` : ""}`}
              />
            ))
          )}
          {historyActive ? (
            <Pager page={histPage} pageSize={PAGE_SIZE} total={historyPage?.total ?? 0} onPage={setHistPage} />
          ) : null}
          {historyActive && checks.length > 0 ? (
            <View style={{ marginTop: space(3) }}>
              <Divider />
              <Body style={{ fontWeight: "700", marginTop: space(2) }}>{STR.finEximusChecksTitle}</Body>
              {checks.map((c) => (
                <Row
                  key={c.id}
                  label={`${c.dateKey} · ${c.ledger}`}
                  value={`${STR.finEximusEximusClose}: ${money(c.eximusClosing)} · ${STR.finEximusKnownDiff}: ${money(c.knownDifference)} · ${STR.finEximusAppClose}: ${money(c.appClosing)} · ${STR.finEximusDiff}: ${money(c.difference)}`}
                />
              ))}
              <Pager page={checksPage} pageSize={PAGE_SIZE} total={checksQ.data?.financeEximusDayChecksPage?.total ?? 0} onPage={setChecksPage} />
            </View>
          ) : null}
        </Card>
      </ScrollView>
    </Screen>
  );
}
