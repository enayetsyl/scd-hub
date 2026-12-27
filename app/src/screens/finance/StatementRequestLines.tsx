/**
 * The stored file of a statement upload that waits for approval (owner 27 Dec 2026), on the Principal's
 * approval card: the warnings as they stand now, and every line, 50 a page, new ones first.
 */
import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { useQuery } from "urql";
import { BANK_STATEMENT_REQUEST_LINES_QUERY, type BankStatementWarningT } from "../../graphql/bankStatement";
import { Body, Muted, Button, Divider, Loader, Notice } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { STR, isoDateLabel, money } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme/tokens";

const PAGE = 50;

const WARNING_TEXT: Record<BankStatementWarningT["code"], () => string> = {
  CHAIN: () => STR.finBankStmtWarnChain,
  BEFORE: () => STR.finBankStmtWarnBefore,
  AFTER: () => STR.finBankStmtWarnAfter,
  INSIDE: () => STR.finBankStmtWarnInside,
  BACKWARDS: () => STR.finBankStmtWarnBackwards,
  FUTURE: () => STR.finBankStmtWarnFuture,
  BOTH: () => STR.finBankStmtWarnBoth,
  NOTHING: () => STR.finBankStmtWarnNothing,
  SKIPPED: () => STR.finBankStmtWarnSkipped,
};

function warningText(w: BankStatementWarningT): string {
  if (w.code === "SKIPPED") return WARNING_TEXT.SKIPPED().replace("{n}", w.from ?? "");
  const dates = !w.from ? "" : w.from === w.to || !w.to ? isoDateLabel(w.from) : `${isoDateLabel(w.from)} – ${isoDateLabel(w.to)}`;
  return [WARNING_TEXT[w.code](), dates].filter(Boolean).join(" · ");
}

/** Money in and money out; a row that carries both shows both. */
export const bankLineAmounts = (l: { debit: number; credit: number }): string =>
  [l.credit ? `+ ${money(l.credit)}` : "", l.debit ? `− ${money(l.debit)}` : ""].filter(Boolean).join(" · ");

/** What the card is showing, sent back with the approval. */
export interface ShownWarnings {
  keys: string[];
  texts: string[];
}

export function StatementRequestLines({
  requestId,
  reloadKey,
  onShown,
}: {
  requestId: string;
  /** Changes after an answer from the server: the warnings are read again. */
  reloadKey: number;
  onShown: (shown: ShownWarnings) => void;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [q, refetch] = useQuery({
    query: BANK_STATEMENT_REQUEST_LINES_QUERY,
    variables: { requestId, page, pageSize: PAGE },
    requestPolicy: "cache-and-network",
  });
  const data = q.data?.bankStatementRequestLines;
  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const warnings = data?.warnings ?? [];
  const keys = warnings.map((w) => w.key).join("|");

  useEffect(() => {
    if (reloadKey > 0) refetch({ requestPolicy: "network-only" });
  }, [reloadKey, refetch]);
  useEffect(() => {
    if (data) onShown({ keys: data.warnings.map((w) => w.key), texts: data.warnings.map(warningText) });
    // Only when the set of warnings changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!data, keys]);

  return (
    <View style={{ gap: space(2) }}>
      {warnings.map((w) => (
        <Notice key={w.key} message={warningText(w)} tone="danger" />
      ))}
      {q.error ? <Muted>{friendlyError(q.error)}</Muted> : null}
      {data && warnings.length === 0 ? <Muted>{STR.finBankStmtWarnNone}</Muted> : null}
      <Button title={open ? STR.finBankStmtHideLines : STR.finBankStmtViewLines} variant="secondary" onPress={() => setOpen(!open)} />
      {!open ? null : q.fetching && !data ? (
        <Loader label={STR.loading} />
      ) : (
        <>
          <Muted>
            {STR.finBankStmtShownOf.replace("{from}", String(total ? (page - 1) * PAGE + 1 : 0))
              .replace("{to}", String((page - 1) * PAGE + rows.length))
              .replace("{total}", String(total))}
          </Muted>
          {rows.map((l, i) => (
            <View key={`${page}-${i}`}>
              <Divider />
              <Body style={{ fontWeight: "700" }}>{`${bankLineAmounts(l)} · ${isoDateLabel(l.txnDate)}`}</Body>
              <Body>{[l.particulars, l.instrumentNo].filter(Boolean).join(" · ")}</Body>
              <Muted>{`${STR.finBankStmtBalance}: ${money(l.balance)} · ${l.isNew ? STR.finBankStmtLineNew : STR.finBankStmtLineSaved}`}</Muted>
            </View>
          ))}
          <Pager page={page} pageSize={PAGE} total={total} onPage={setPage} />
          {pages > 2 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: space(2) }}>
              <Button title={STR.finBankStmtFirstPage} variant="ghost" disabled={page <= 1} onPress={() => setPage(1)} />
              <Button title={STR.finBankStmtLastPage} variant="ghost" disabled={page >= pages} onPress={() => setPage(pages)} />
            </View>
          ) : null}
        </>
      )}
    </View>
  );
}
