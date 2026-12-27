/**
 * One's own change requests (owner 27 Dec 2026), every kind: what was asked, where it stands, the
 * Principal's note; an open one can be taken back.
 */
import React, { useState } from "react";
import { ScrollView } from "react-native";
import { useMutation, useQuery } from "urql";
import { MY_FINANCE_CHANGE_REQUESTS_QUERY, WITHDRAW_FINANCE_CHANGE, type FinanceChangeRowT } from "../../graphql/finance";
import { Screen, Card, Body, Muted, Button, Loader, Row } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { PAGE_SIZE, usePageState } from "../../lib/paging";
import { STR, isoDateLabel, money } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme/tokens";
import { useToast } from "../../state/ToastContext";
import SavedFeeLines from "./SavedFeeLines";
import { headText, isUndo, kindText } from "./UndoRequestsScreen";

function statusText(r: FinanceChangeRowT): string {
  switch (r.request.status) {
    case "APPROVED":
      return r.request.unfinished ? STR.finReqUnfinished : STR.finReqApproved;
    case "REFUSED":
      return STR.finReqRefused;
    case "WITHDRAWN":
      return STR.finReqWithdrawn;
    default:
      return STR.finUndoWaiting;
  }
}

export default function MyRequestsScreen(): React.ReactElement {
  const toast = useToast();
  const [page, setPage] = usePageState("myreq");
  const [q, refetch] = useQuery({
    query: MY_FINANCE_CHANGE_REQUESTS_QUERY,
    variables: { page, pageSize: PAGE_SIZE },
    requestPolicy: "cache-and-network",
  });
  const [, withdraw] = useMutation(WITHDRAW_FINANCE_CHANGE);
  const [busyId, setBusyId] = useState<string | null>(null);
  const result = q.data?.financeMyChangeRequestsPage;
  const rows = result?.rows ?? [];

  async function takeBack(id: string): Promise<void> {
    setBusyId(id);
    const res = await withdraw({ requestId: id });
    setBusyId(null);
    if (res.error) toast.show(friendlyError(res.error), "danger");
    else toast.show(STR.finUndoWithdrawn, "ok");
    refetch({ requestPolicy: "network-only" });
  }

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4), gap: space(3) }}>
        {q.fetching && rows.length === 0 ? (
          <Loader label={STR.loading} />
        ) : q.error ? (
          <Muted>{friendlyError(q.error)}</Muted>
        ) : rows.length === 0 ? (
          <Muted>{STR.finReqNone}</Muted>
        ) : (
          rows.map((r) => (
            <Card key={r.request.id}>
              <Row label={kindText(r)} value={r.amount === null ? "" : money(r.amount)} />
              {isUndo(r) ? null : <Body>{r.request.summary}</Body>}
              {r.request.details.map((d) => <Body key={d}>{d}</Body>)}
              {r.date ? <Muted>{isoDateLabel(r.date)}</Muted> : null}
              {headText(r) ? <Body>{headText(r)}</Body> : null}
              {r.personName ? <Body>{r.personName}</Body> : null}
              {r.feeLines.length ? <SavedFeeLines lines={r.feeLines} payer={r.payer} providerName={r.providerName} /> : null}
              <Body>{`${isUndo(r) ? STR.finUndoReason : STR.finChangeReason}: ${r.request.reason}`}</Body>
              <Body style={{ fontWeight: "700" }}>{statusText(r)}</Body>
              {r.request.decisionNote ? <Muted>{r.request.decisionNote}</Muted> : null}
              {r.request.status === "PENDING" ? (
                <Button title={STR.finUndoWithdraw} variant="ghost" onPress={() => void takeBack(r.request.id)} loading={busyId === r.request.id} disabled={busyId !== null} />
              ) : null}
            </Card>
          ))
        )}
        <Pager page={page} pageSize={PAGE_SIZE} total={result?.total ?? 0} onPage={setPage} />
      </ScrollView>
    </Screen>
  );
}
