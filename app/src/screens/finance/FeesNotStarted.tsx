/**
 * "Fees not started" (ফি এখনো শুরু হয়নি, owner 29 Dec 2026), shown on Set student fees: the switch for
 * the chosen student, and the list of students it is on for. The Principal turns it directly; anyone
 * else gives a reason and sends a request.
 */
import React, { useState } from "react";
import { View } from "react-native";
import { useMutation, useQuery } from "urql";
import {
  FEES_NOT_STARTED_PAGE_QUERY,
  FEES_NOT_STARTED_PENDING_QUERY,
  SET_FEES_NOT_STARTED,
} from "../../graphql/finance";
import { Card, Body, Muted, Button, Notice, Divider, Loader } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { usePageState } from "../../lib/paging";
import { STR } from "../../lib/labels";
import { latinDate } from "./latin";
import { latinDigits } from "../../lib/financeInput";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme/tokens";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../state/ToastContext";
import { useConfirm } from "../../state/ConfirmContext";
import { useApprovalAsk } from "./ApprovalAsk";

const PAGE_SIZE = 20;
/** The student picker is cached; turning the switch changes who is in it. */
const PICKER = { additionalTypenames: ["FinanceStudentOption"] };
const waitingText = (ask: "ON" | "OFF") => (ask === "ON" ? STR.finFnsWaitingOn : STR.finFnsWaitingOff);

function useSwitch(onSent: () => void) {
  const toast = useToast();
  const { confirmAction } = useConfirm();
  const ask = useApprovalAsk(onSent);
  const [, send] = useMutation(SET_FEES_NOT_STARTED);
  const [busy, setBusy] = useState(false);

  /** True once the switch is really turned (not when it was only asked for). */
  async function turn(studentId: string, on: boolean): Promise<boolean> {
    const ok = await confirmAction({
      title: STR.finFnsTitle,
      message: on ? STR.finFnsOnConfirm : STR.finFnsOffConfirm,
      confirmLabel: STR.finReplaceYes,
      cancelLabel: STR.finReplaceNo,
    });
    if (!ok) return false;
    setBusy(true);
    const res = await send({ studentId, on }, PICKER);
    setBusy(false);
    if (res.error) {
      if (!ask.intercept(res.error, "FEES_NOT_STARTED_CHANGE", { studentId, on })) toast.show(friendlyError(res.error), "danger");
      return false;
    }
    toast.show(on ? STR.finFnsTurnedOn : STR.finFnsTurnedOff, "ok");
    return true;
  }
  return { turn, busy, card: ask.card };
}

export function FeesNotStartedSwitch({ studentId, onSwitchedOn }: { studentId: string; onSwitchedOn: () => void }): React.ReactElement {
  const { role } = useAuth();
  const [pendingQ, reload] = useQuery({ query: FEES_NOT_STARTED_PENDING_QUERY, variables: { studentId }, requestPolicy: "network-only" });
  const waiting = pendingQ.data?.studentFeesNotStartedPending ?? null;
  const { turn, busy, card } = useSwitch(() => reload({ requestPolicy: "network-only" }));
  return (
    <Card>
      <Muted style={{ marginBottom: space(2) }}>{STR.finFnsHint}</Muted>
      {waiting ? <Notice message={waitingText(waiting)} tone="info" /> : null}
      {card}
      <Button
        title={STR.finFnsTurnOn}
        variant="secondary"
        onPress={() => void turn(studentId, true).then((done) => done && onSwitchedOn())}
        loading={busy}
        disabled={busy || (role !== "PRINCIPAL" && (!!waiting || pendingQ.fetching))}
      />
    </Card>
  );
}

export function FeesNotStartedList({ version }: { version: number }): React.ReactElement {
  const { can, role } = useAuth();
  const [page, setPage] = usePageState(version);
  const [q, reload] = useQuery({ query: FEES_NOT_STARTED_PAGE_QUERY, variables: { page, pageSize: PAGE_SIZE }, requestPolicy: "network-only" });
  const again = () => reload({ requestPolicy: "network-only" });
  const { turn, busy, card } = useSwitch(again);

  React.useEffect(() => {
    if (version > 0) again();
  }, [version]);

  const data = q.data?.financeFeesNotStartedPage;
  return (
    <Card>
      <Body style={{ fontWeight: "700" }}>{data ? `${STR.finFnsTitle} (${data.total})` : STR.finFnsTitle}</Body>
      {card}
      {q.error ? (
        <Muted style={{ marginTop: space(2) }}>{friendlyError(q.error)}</Muted>
      ) : !data ? (
        <Loader label={STR.loading} />
      ) : data.rows.length === 0 ? (
        <Muted style={{ marginTop: space(2) }}>{STR.finNone}</Muted>
      ) : (
        data.rows.map((s) => (
          <View key={s.id} style={{ marginTop: space(2), gap: space(1) }}>
            <Body>{[s.name, s.classNameBn, s.schoolId, s.active ? null : STR.finStudentInactive].filter(Boolean).join(" · ")}</Body>
            {s.since ? <Muted>{`${STR.finFnsSince}: ${latinDate(s.since)}`}</Muted> : null}
            {s.pending ? <Muted>{waitingText(s.pending)}</Muted> : null}
            {can("finance_ledger:fee_plan") ? (
              <Button
                title={STR.finFnsTurnOff}
                variant="secondary"
                onPress={() => void turn(s.id, false).then((done) => done && again())}
                disabled={busy || (role !== "PRINCIPAL" && !!s.pending)}
              />
            ) : null}
            <Divider />
          </View>
        ))
      )}
      <Pager page={page} pageSize={PAGE_SIZE} total={data?.total ?? 0} onPage={setPage} digits={latinDigits} />
    </Card>
  );
}
