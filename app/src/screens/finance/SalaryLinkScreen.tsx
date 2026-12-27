/**
 * SalaryLinkScreen (finance adoption S5, D-#1726) — per month: the HR payroll run's NET TOTAL against
 * the SALARY postings linked to it, the difference (red when not zero), the postings not linked yet,
 * and link / unlink / "post salary to finance" actions. Per-staff lines are NOT here: the button goes
 * to the payroll run screen and shows only to someone holding payroll:view (finance stores no
 * per-staff amount — ADR-005). Months before app payroll show the SALARY posting total only.
 * Seeing needs finance_ledger:view; linking and posting need finance_ledger:create (re-gated server-side).
 */
import React, { useState } from "react";
import { ScrollView, View } from "react-native";
import { useQuery, useMutation } from "urql";
import { useNavigation } from "@react-navigation/native";
import {
  FINANCE_SALARY_YEAR_QUERY,
  LINK_SALARY_POSTINGS,
  UNLINK_SALARY_POSTING,
  POST_SALARY_FROM_RUN,
  type SalaryMonthT,
  type SalaryPostingRowT,
} from "../../graphql/finance";
import { Screen, Card, Body, Muted, Button, Field, Row, Notice, Badge, Loader, ErrorBanner } from "../../components/ui";
import { DateField } from "../../components/DateField";
import { STR, money, bnNum, dhakaDateKey } from "../../lib/labels";
import { isAfterToday, makeKeyKeeper, makeSubmitLock, parseAmount } from "../../lib/financeInput";
import { dateKey } from "../../lib/dates";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme/tokens";
import { useAuth } from "../../auth/AuthContext";
import { useConfirm } from "../../state/ConfirmContext";
import { useApprovalAsk } from "./ApprovalAsk";

const MODES = ["BANK", "CASH"] as const;

function PostingLine(props: {
  p: SalaryPostingRowT;
  actionTitle: string;
  onAction: (() => void) | null;
  busy: boolean;
}): React.ReactElement {
  const { p } = props;
  return (
    <View style={{ marginTop: space(2) }}>
      <Row label={`${p.date.slice(0, 10)} · ${p.mode}`} value={money(p.amount)} />
      {p.note ? <Muted>{p.note}</Muted> : null}
      {props.onAction ? (
        <Button title={props.actionTitle} variant="secondary" onPress={props.onAction} disabled={props.busy} />
      ) : null}
    </View>
  );
}

export default function SalaryLinkScreen(): React.ReactElement {
  const ask = useApprovalAsk();
  const { can } = useAuth();
  const nav = useNavigation();
  const [year, setYear] = useState(() => Number(dateKey().slice(0, 4)));
  const [q, refetch] = useQuery({ query: FINANCE_SALARY_YEAR_QUERY, variables: { year }, requestPolicy: "cache-and-network" });
  const [, link] = useMutation(LINK_SALARY_POSTINGS);
  const [, unlink] = useMutation(UNLINK_SALARY_POSTING);
  const [, post] = useMutation(POST_SALARY_FROM_RUN);

  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lock] = useState(makeSubmitLock);
  const [keys] = useState(makeKeyKeeper);
  const { confirmAction } = useConfirm();
  const [mode, setMode] = useState<(typeof MODES)[number]>("BANK");
  const [amount, setAmount] = useState("");
  // The day the salary money left (default today).
  const [postDate, setPostDate] = useState(() => dhakaDateKey());

  const months = q.data?.financeSalaryYear ?? [];
  const canWrite = can("finance_ledger:create");

  async function run(fn: () => Promise<{ error?: unknown; asked?: boolean }>, message: string, lostMessage?: string): Promise<void> {
    setError(null);
    setOk(null);
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (res.asked) return; // the ask card has taken over
    if (res.error) {
      const error = res.error as NonNullable<Parameters<typeof friendlyError>[0]>;
      return setError(lostMessage && error.networkError ? lostMessage : friendlyError(error));
    }
    setOk(message);
    setAmount("");
    refetch({ requestPolicy: "network-only" });
  }

  /** Post to finance. A blank amount means the whole remainder, confirmed with the figure shown. */
  async function onPost(m: SalaryMonthT, remainder: number): Promise<void> {
    setError(null);
    setOk(null);
    const parsed = parseAmount(amount);
    if (Number.isNaN(parsed)) return setError(STR.finBadAmount);
    if (isAfterToday(postDate, dhakaDateKey())) return setError(STR.finFutureDate);
    if (parsed === null) {
      const yes = await confirmAction({
        title: STR.finSalWholeTitle,
        message: `${STR.finSalWholeNote}\n${m.monthKey} · ${mode} · ${money(remainder)}`,
        confirmLabel: STR.finSalPost,
      });
      if (!yes) return;
    }
    const variables = { runId: m.run!.id, mode, date: postDate, amount: parsed ?? remainder };
    await run(async () => {
      const res = await post({ ...variables, clientKey: keys.keyFor(variables) });
      if (!res.error) keys.saved();
      else if (res.error.networkError) refetch({ requestPolicy: "network-only" });
      return res;
    }, STR.finSalPosted, STR.finSalLost);
  }

  function openStaffLines(m: SalaryMonthT): void {
    if (!m.run) return;
    // The payroll run screen lives in the HR tab; payslipsForRun is payroll:view-gated on the server.
    const root = (nav.getParent() ?? nav) as unknown as { navigate: (name: string, params: object) => void };
    root.navigate("HrTab", {
      screen: "PayrollRunDetail",
      initial: false,
      params: { runId: m.run.id, monthKey: m.monthKey, status: "approved_locked" },
    });
  }

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4) }} keyboardShouldPersistTaps="handled">
        {ok ? <Notice message={ok} tone="ok" /> : null}
        {error ? <Notice message={error} tone="danger" /> : null}
        {ask.card}

        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.finSalTitle}</Body>
          <View style={{ flexDirection: "row", gap: space(2), marginTop: space(2) }}>
            <Button title={STR.finSalPrevYear} variant="secondary" onPress={() => setYear(year - 1)} />
            <Body style={{ alignSelf: "center" }}>{bnNum(year)}</Body>
            <Button title={STR.finSalNextYear} variant="secondary" onPress={() => setYear(year + 1)} />
          </View>
        </Card>

        {q.fetching && months.length === 0 ? <Loader label={STR.loading} /> : null}
        {q.error ? <ErrorBanner message={friendlyError(q.error)} onRetry={() => refetch({ requestPolicy: "network-only" })} /> : null}

        {months.map((m) => {
          const hasData = m.run != null || m.postingTotal > 0 || m.unlinked.length > 0;
          if (!hasData) return null;
          const diff = m.difference;
          return (
            <Card key={m.monthKey}>
              <Body style={{ fontWeight: "700" }}>{m.monthKey}</Body>
              {m.run ? (
                <>
                  <Row label={STR.finSalRunNet} value={money(m.run.netTotal)} />
                  <Row label={STR.finSalLinked} value={money(m.linkedTotal)} />
                  <Row
                    label={STR.finSalDiff}
                    value={<Badge text={money(diff ?? 0)} tone={diff === 0 ? "ok" : "danger"} />}
                  />
                  {can("payroll:view") ? (
                    <Button title={STR.finSalStaffLines} variant="ghost" onPress={() => openStaffLines(m)} />
                  ) : null}
                </>
              ) : (
                <>
                  <Muted>{STR.finSalNoRun}</Muted>
                  <Row label={STR.finSalPostings} value={money(m.postingTotal)} />
                </>
              )}

              {m.linked.length > 0 ? (
                <View style={{ marginTop: space(2) }}>
                  <Body style={{ fontWeight: "700" }}>{STR.finSalLinkedList}</Body>
                  {m.linked.map((p) => (
                    <PostingLine
                      key={p.id}
                      p={p}
                      busy={busy}
                      actionTitle={STR.finSalUnlink}
                      onAction={canWrite ? () => run(async () => {
                        const res = await unlink({ postingId: p.id });
                        return ask.intercept(res.error, "SALARY_UNLINK", { postingId: p.id }) ? { error: undefined, asked: true } : res;
                      }, STR.finSalUnlinkedOk) : null}
                    />
                  ))}
                </View>
              ) : null}

              {m.unlinked.length > 0 ? (
                <View style={{ marginTop: space(2) }}>
                  <Body style={{ fontWeight: "700" }}>{STR.finSalUnlinked}</Body>
                  {m.unlinked.map((p) => (
                    <PostingLine
                      key={p.id}
                      p={p}
                      busy={busy}
                      actionTitle={STR.finSalLink}
                      onAction={
                        canWrite && m.run
                          ? () => run(() => link({ runId: m.run!.id, postingIds: [p.id] }), STR.finSalLinkedOk)
                          : null
                      }
                    />
                  ))}
                </View>
              ) : null}

              {canWrite && m.run && diff != null && diff > 0 ? (
                <View style={{ marginTop: space(3), gap: space(2) }}>
                  {m.unlinked.length > 0 ? <Notice tone="warn" message={STR.finSalLinkFirst} /> : null}
                  <View style={{ flexDirection: "row", gap: space(2) }}>
                    {MODES.map((x) => (
                      <Button key={x} title={x} variant={mode === x ? "primary" : "secondary"} onPress={() => setMode(x)} />
                    ))}
                  </View>
                  <DateField label={STR.finDate} value={postDate} onChange={setPostDate} max={dhakaDateKey()} />
                  <Field label={STR.finSalPostAmount} value={amount} onChangeText={setAmount} keyboardType="number-pad" />
                  <Button
                    title={STR.finSalPost}
                    loading={busy}
                    disabled={busy}
                    onPress={() => void lock(() => onPost(m, diff))}
                  />
                </View>
              ) : null}
            </Card>
          );
        })}
        {!q.fetching && !q.error && months.every((m) => !m.run && m.postingTotal === 0) ? <Muted>{STR.finSalNoPostings}</Muted> : null}
      </ScrollView>
    </Screen>
  );
}
