/**
 * The lines of a statement file that waits for approval (owner 27 Dec 2026): opened on the Principal's
 * approval card, first 50, new ones first.
 */
import React, { useState } from "react";
import { View } from "react-native";
import { useQuery } from "urql";
import { BANK_STATEMENT_REQUEST_LINES_QUERY } from "../../graphql/bankStatement";
import { Body, Muted, Button, Divider, Loader } from "../../components/ui";
import { STR, isoDateLabel, money } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme/tokens";

export function StatementRequestLines({ requestId }: { requestId: string }): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [q] = useQuery({ query: BANK_STATEMENT_REQUEST_LINES_QUERY, variables: { requestId }, pause: !open });
  const rows = q.data?.bankStatementRequestLines?.rows ?? [];
  const total = q.data?.bankStatementRequestLines?.total ?? 0;

  return (
    <View style={{ gap: space(2) }}>
      <Button title={open ? STR.finBankStmtHideLines : STR.finBankStmtViewLines} variant="secondary" onPress={() => setOpen(!open)} />
      {!open ? null : q.fetching ? (
        <Loader label={STR.loading} />
      ) : q.error ? (
        <Muted>{friendlyError(q.error)}</Muted>
      ) : (
        <>
          <Muted>{STR.finBankStmtShownOf.replace("{shown}", String(rows.length)).replace("{total}", String(total))}</Muted>
          {rows.map((l, i) => (
            <View key={i}>
              <Divider />
              <Body style={{ fontWeight: "700" }}>{`${l.credit > 0 ? `+ ${money(l.credit)}` : `− ${money(l.debit)}`} · ${isoDateLabel(l.txnDate)}`}</Body>
              <Body>{[l.particulars, l.instrumentNo].filter(Boolean).join(" · ")}</Body>
              <Muted>{`${STR.finBankStmtBalance}: ${money(l.balance)} · ${l.isNew ? STR.finBankStmtLineNew : STR.finBankStmtLineSaved}`}</Muted>
            </View>
          ))}
        </>
      )}
    </View>
  );
}
