/** One price row: what it says, its paged history and, with distribution:manage, the buttons that change it. */
import React, { useState } from "react";
import { View } from "react-native";
import { useQuery } from "urql";
import {
  DISTRIBUTION_PRICE_HISTORY_PAGE,
  type DistributionPriceChangeT,
  type DistributionPriceItemT,
  type DistributionPriceRowT,
} from "../../graphql/distribution";
import { Badge, Body, Button, Card, Muted } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { QueryGate } from "../../components/QueryGate";
import { PAGE_SIZE, usePageState } from "../../lib/paging";
import { STR, isoDateTimeLabel, money } from "../../lib/labels";
import { space } from "../../theme";
import { DistributionPriceForm, type PriceDraft } from "./DistributionPriceForm";

const ROW = { flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) } as const;

const priceText = (price: number | null): string => (price === null ? STR.dstPriceLater : money(price));

const whatLabel = (what: string): string =>
  ({
    ADDED: STR.dstPriceWhatAdded,
    COPIED: STR.dstPriceWhatCopied,
    PRICE: STR.dstPriceWhatPrice,
    NAME: STR.dstPriceWhatName,
    ITEM: STR.dstPriceWhatItem,
    COUNT: STR.dstPriceWhatCount,
    ON: STR.dstPriceWhatOn,
    OFF: STR.dstPriceWhatOff,
  })[what] ?? what;

/** An open change, with the version of the row it was started from. */
export type PriceEdit = PriceDraft & { version: number };

export interface PriceCardActions {
  save: (row: DistributionPriceRowT, draft: PriceDraft, version: number) => Promise<boolean>;
  move: (row: DistributionPriceRowT, up: boolean) => Promise<void>;
  toggle: (row: DistributionPriceRowT) => Promise<void>;
  remove: (row: DistributionPriceRowT) => Promise<void>;
}

export function DistributionPriceCard({
  row, items, canManage, first, last, busy, stale, run, actions, draft, setDraft,
}: {
  row: DistributionPriceRowT;
  items: DistributionPriceItemT[];
  canManage: boolean;
  first: boolean;
  last: boolean;
  busy: boolean;
  /** The list is being read again: its versions and order may be old. */
  stale: boolean;
  run: (save: () => Promise<void>) => void;
  actions: PriceCardActions;
  /** Kept by the screen, so a failed read does not wipe it. */
  draft: PriceEdit | undefined;
  setDraft: (draft: PriceEdit | undefined) => void;
}): React.ReactElement {
  const [history, setHistory] = useState(false);
  // Someone changed the row since the form was opened: the form goes, so old values are not sent back.
  const editing = draft && draft.version === row.version ? draft : null;
  const off = busy || stale;

  const edit = (): void =>
    setDraft({
      name: row.nameBn,
      price: row.price === null ? "" : String(row.price),
      itemKey: row.itemKey ?? "",
      tick: row.countForChild,
      version: row.version,
    });

  return (
    <Card>
      <Body>{row.nameBn}</Body>
      <Body>{priceText(row.price)}</Body>
      {row.itemKey ? <Muted>{STR.dstPriceItem.replace("{item}", row.itemNameBn ?? STR.dstPriceItemGone)}</Muted> : null}
      {row.countForChild || !row.active ? (
        <View style={ROW}>
          {row.countForChild ? <Badge text={STR.dstPriceTick} tone="info" /> : null}
          {row.active ? null : <Badge text={STR.dstPriceOff} tone="warn" />}
        </View>
      ) : null}

      <View style={ROW}>
        <Button title={STR.dstPriceHistory} variant="ghost" onPress={() => setHistory((h) => !h)} />
        {canManage && !editing ? (
          <>
            <Button title={STR.dstPriceEdit} variant="ghost" disabled={off} onPress={edit} />
            <Button title={STR.dstPriceUp} variant="ghost" disabled={off || first} onPress={() => run(() => actions.move(row, true))} />
            <Button title={STR.dstPriceDown} variant="ghost" disabled={off || last} onPress={() => run(() => actions.move(row, false))} />
            <Button title={row.active ? STR.dstPriceSwitchOff : STR.dstPriceSwitchOn} variant="ghost" disabled={off}
              onPress={() => run(() => actions.toggle(row))} />
            {row.used ? null : (
              <Button title={STR.dstPriceDelete} variant="ghost" disabled={off} onPress={() => run(() => actions.remove(row))} />
            )}
          </>
        ) : null}
      </View>

      {canManage && editing ? (
        <View style={{ gap: space(2), marginTop: space(2) }}>
          <DistributionPriceForm draft={editing} items={items} linkLocked={row.used} lockedName={row.itemNameBn}
            onChange={(d) => setDraft({ ...d, version: editing.version })} />
          <Button title={STR.save} loading={busy} disabled={stale || !editing.name.trim()}
            onPress={() => run(async () => {
              if (await actions.save(row, editing, editing.version)) setDraft(undefined);
            })} />
          <Button title={STR.cancel} variant="ghost" disabled={busy} onPress={() => setDraft(undefined)} />
        </View>
      ) : null}

      {history ? <PriceHistory key={row.version} priceId={row.id} /> : null}
    </Card>
  );
}

function PriceHistory({ priceId }: { priceId: string }): React.ReactElement {
  const [page, setPage] = usePageState(priceId);
  const [q, refetch] = useQuery({
    query: DISTRIBUTION_PRICE_HISTORY_PAGE,
    variables: { priceId, page, pageSize: PAGE_SIZE },
    requestPolicy: "cache-and-network",
  });
  const rows = q.data?.distributionPriceHistoryPage?.rows ?? [];

  const priceLine = (c: DistributionPriceChangeT): string | null => {
    if (c.what.includes("PRICE")) {
      return STR.dstPricePriceChange.replace("{from}", priceText(c.priceFrom)).replace("{to}", priceText(c.priceTo));
    }
    return c.what.includes("ADDED") || c.what.includes("COPIED")
      ? STR.dstPricePriceLine.replace("{price}", priceText(c.priceTo))
      : null;
  };

  return (
    <View style={{ marginTop: space(2) }}>
      <QueryGate results={[q]} onRetry={() => refetch({ requestPolicy: "network-only" })} loaderLabel={STR.loading}>
        {rows.length === 0 && !q.fetching ? <Muted>{STR.dstPriceHistoryEmpty}</Muted> : null}
        {rows.map((c) => {
          const price = priceLine(c);
          return (
            <View key={c.id} style={{ marginBottom: space(2) }}>
              <Body>{c.what.map(whatLabel).join(", ")}</Body>
              {price ? <Muted>{price}</Muted> : null}
              {c.nameFrom && c.nameTo ? (
                <Muted>{STR.dstPriceNameChange.replace("{from}", c.nameFrom).replace("{to}", c.nameTo)}</Muted>
              ) : null}
              <Muted>{STR.dstEntryBy.replace("{name}", c.byName).replace("{time}", isoDateTimeLabel(c.at))}</Muted>
            </View>
          );
        })}
        <Pager page={page} pageSize={PAGE_SIZE} total={q.data?.distributionPriceHistoryPage?.total ?? 0} onPage={setPage} />
      </QueryGate>
    </View>
  );
}
