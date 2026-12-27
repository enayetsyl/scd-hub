/**
 * Past-dated entries (owner 27 Dec 2026): hand-typed money rows dated before the day they were typed.
 * For the Principal, read only.
 */
import React, { useState } from "react";
import { ScrollView } from "react-native";
import { useQuery } from "urql";
import { FINANCE_PAST_DATED_QUERY } from "../../graphql/finance";
import { Screen, Card, Body, Muted, Field, Loader, Row } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { PAGE_SIZE, usePageState } from "../../lib/paging";
import { STR, financePostingKindLabel, isoDateLabel, money, qardIouDirectionLabel } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme/tokens";

export default function PastDatedScreen(): React.ReactElement {
  const [month, setMonth] = useState("");
  const [page, setPage] = usePageState("pastDated");
  const wanted = /^\d{4}-(0[1-9]|1[0-2])$/.test(month.trim()) ? month.trim() : null;
  const [q] = useQuery({
    query: FINANCE_PAST_DATED_QUERY,
    variables: { month: wanted, page, pageSize: PAGE_SIZE },
    requestPolicy: "cache-and-network",
  });
  const result = q.data?.financePastDatedPage;
  const rows = result?.rows ?? [];

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4), gap: space(3) }} keyboardShouldPersistTaps="handled">
        <Field
          label={STR.finPastDatedMonth}
          value={month}
          onChangeText={(t) => {
            setMonth(t);
            setPage(1);
          }}
        />
        {q.fetching && rows.length === 0 ? (
          <Loader label={STR.loading} />
        ) : q.error ? (
          <Muted>{friendlyError(q.error)}</Muted>
        ) : rows.length === 0 ? (
          <Muted>{STR.finPastDatedNone}</Muted>
        ) : (
          rows.map((r) => (
            <Card key={r.id}>
              <Row
                label={r.table === "QARD" ? qardIouDirectionLabel(r.rowKind) : financePostingKindLabel(r.rowKind)}
                value={money(r.amount)}
              />
              <Body>{`${isoDateLabel(r.date)} · ${r.daysLate} ${STR.finPastDatedLate}`}</Body>
              <Muted>{`${STR.finPastDatedTyped}: ${isoDateLabel(r.typedAt)}`}</Muted>
              {r.enteredByName ? <Muted>{`${STR.finEnteredBy}: ${r.enteredByName}`}</Muted> : null}
            </Card>
          ))
        )}
        <Pager page={page} pageSize={PAGE_SIZE} total={result?.total ?? 0} onPage={setPage} />
      </ScrollView>
    </Screen>
  );
}
