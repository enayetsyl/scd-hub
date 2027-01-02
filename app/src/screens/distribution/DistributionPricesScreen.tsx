/**
 * Book prices (বইয়ের দাম): one list per school year and class with the total of the full set.
 * Information only, nothing reaches fees. distribution:manage changes the list and copies a year.
 */
import React, { useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { useMutation, useQuery, type CombinedError } from "urql";
import { useFocusEffect } from "@react-navigation/native";
import {
  COPY_DISTRIBUTION_PRICES,
  DELETE_DISTRIBUTION_PRICE,
  DISTRIBUTION_PRICES_PAGE,
  DISTRIBUTION_PRICE_HOME,
  MOVE_DISTRIBUTION_PRICE,
  SAVE_DISTRIBUTION_PRICE,
  type DistributionPriceItemT,
  type DistributionPriceRowT,
} from "../../graphql/distribution";
import { Body, Button, Card, Chip, ChipRow, H2, Muted, Screen } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { QueryGate } from "../../components/QueryGate";
import { useAuth } from "../../auth/AuthContext";
import { useConfirm } from "../../state/ConfirmContext";
import { useToast } from "../../state/ToastContext";
import { parsePrice } from "../../lib/distributionForm";
import { makeSubmitLock } from "../../lib/financeInput";
import { PAGE_SIZE, usePageState } from "../../lib/paging";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum, classLevelLabel, money } from "../../lib/labels";
import { space } from "../../theme";
import { DistributionPriceCard, type PriceCardActions, type PriceEdit } from "./DistributionPriceCard";
import { DistributionPriceForm, EMPTY_PRICE_DRAFT, type PriceDraft } from "./DistributionPriceForm";

/** What was typed and not saved yet: the new row per year + class, and the open changes per price row. */
interface Typed {
  added: Record<string, PriceDraft>;
  edits: Record<string, PriceEdit | undefined>;
}

type Run = (save: () => Promise<void>) => void;

export default function DistributionPricesScreen(): React.ReactElement {
  const { can } = useAuth();
  const canManage = can("distribution:manage");
  const toast = useToast();
  const { confirmAction } = useConfirm();
  /** "" and null = what the server and the list give first. */
  const [yearId, setYearId] = useState("");
  const [pickedLevel, setLevel] = useState<number | null>(null);
  // Above both gates: a failed read takes the list off the screen, never what was typed.
  const [typed, setTyped] = useState<Typed>({ added: {}, edits: {} });
  const [q, refetch] = useQuery({
    query: DISTRIBUTION_PRICE_HOME,
    variables: { academicYearId: yearId || null },
    requestPolicy: "cache-and-network",
  });
  const [, copyPrices] = useMutation(COPY_DISTRIBUTION_PRICES);
  const home = q.data?.distributionPriceHome;

  const reload = useCallback((): void => refetch({ requestPolicy: "network-only" }), [refetch]);
  useFocusEffect(reload);

  const lock = useRef(makeSubmitLock()).current;
  const [busy, setBusy] = useState(false);
  const run: Run = (save) =>
    void lock(async () => {
      setBusy(true);
      try {
        await save();
      } finally {
        setBusy(false);
      }
    });

  const classes = home?.classes ?? [];
  const cls = classes.find((c) => c.classLevel === pickedLevel) ?? classes[0];
  const years = home?.years ?? [];
  const next = home?.nextYear;
  const canCopy = canManage && !!next && !next.hasPrices && classes.some((c) => c.rowCount > 0);

  const copy = async (fromYearId: string, label: string): Promise<void> => {
    const yes = await confirmAction({
      message: STR.dstPriceCopyAsk.replace("{year}", bnNum(label)),
      confirmLabel: STR.dstPriceCopy,
      tone: "primary",
    });
    if (!yes) return;
    const res = await copyPrices({ fromYearId });
    if (res.error) toast.show(friendlyError(res.error), "danger");
    else toast.show(STR.dstPriceCopied.replace("{year}", bnNum(label)), "ok");
    reload();
  };

  return (
    <Screen scroll>
      <QueryGate results={[q]} onRetry={reload} loaderLabel={STR.loading}>
        {!home || !cls ? (
          <Muted>{STR.dstPriceNoList}</Muted>
        ) : (
          <>
            <H2>{STR.dstPriceTitle}</H2>
            {years.length > 1 ? (
              <ChipRow>
                {years.map((y) => (
                  <Chip key={y.id} label={bnNum(y.label)} selected={y.id === home.yearId} onPress={() => setYearId(y.id)} />
                ))}
              </ChipRow>
            ) : (
              <Muted>{STR.dstYear.replace("{year}", bnNum(home.yearLabel))}</Muted>
            )}
            <ChipRow>
              {classes.map((c) => (
                <Chip key={c.classLevel} label={classLevelLabel(c.classLevel)} selected={c.classLevel === cls.classLevel}
                  onPress={() => setLevel(c.classLevel)} />
              ))}
            </ChipRow>

            <Card>
              <H2>{STR.dstPriceTotal.replace("{amount}", money(cls.total))}</H2>
              {cls.missingCount > 0 ? <Body>{STR.dstPriceMissing.replace("{n}", bnNum(cls.missingCount))}</Body> : null}
            </Card>

            {/* One list per year and class, so nothing typed for one is ever saved to another. */}
            <PriceList key={`${home.yearId}|${cls.classLevel}`} academicYearId={home.yearId} classLevel={cls.classLevel}
              items={home.items} canManage={canManage} busy={busy} run={run} reloadHome={reload}
              typed={typed} setTyped={setTyped} />

            {canCopy && next ? (
              <View style={{ marginTop: space(3) }}>
                <Button title={STR.dstPriceCopy} variant="secondary" disabled={busy || q.fetching}
                  onPress={() => run(() => copy(home.yearId, next.label))} />
              </View>
            ) : null}
          </>
        )}
      </QueryGate>
    </Screen>
  );
}

function PriceList({
  academicYearId, classLevel, items, canManage, busy, run, reloadHome, typed, setTyped,
}: {
  academicYearId: string;
  classLevel: number;
  items: DistributionPriceItemT[];
  canManage: boolean;
  busy: boolean;
  run: Run;
  reloadHome: () => void;
  typed: Typed;
  setTyped: React.Dispatch<React.SetStateAction<Typed>>;
}): React.ReactElement {
  const toast = useToast();
  const { confirmAction } = useConfirm();
  const [page, setPage] = usePageState();
  const [q, refetch] = useQuery({
    query: DISTRIBUTION_PRICES_PAGE,
    variables: { academicYearId, classLevel, page, pageSize: PAGE_SIZE },
    requestPolicy: "cache-and-network",
  });
  const [, savePrice] = useMutation(SAVE_DISTRIBUTION_PRICE);
  const [, movePrice] = useMutation(MOVE_DISTRIBUTION_PRICE);
  const [, deletePrice] = useMutation(DELETE_DISTRIBUTION_PRICE);
  const listKey = `${academicYearId}|${classLevel}`;
  const added = typed.added[listKey] ?? EMPTY_PRICE_DRAFT;
  const setAdded = (draft: PriceDraft): void => setTyped((t) => ({ ...t, added: { ...t.added, [listKey]: draft } }));
  const setEdit = (id: string, edit: PriceEdit | undefined): void =>
    setTyped((t) => ({ ...t, edits: { ...t.edits, [id]: edit } }));

  const reloadList = useCallback((): void => refetch({ requestPolicy: "network-only" }), [refetch]);
  useFocusEffect(reloadList);
  const reload = (): void => {
    reloadList();
    reloadHome();
  };

  const done = (error: CombinedError | undefined, ok: string): boolean => {
    if (error) {
      toast.show(friendlyError(error), "danger");
      // A refusal means the list may have changed; without a connection there is nothing to read.
      if (!error.networkError) reload();
      return false;
    }
    toast.show(ok, "ok");
    reload();
    return true;
  };

  /** The whole row goes every time: an empty price or no item clears what was there. */
  const send = async (
    draft: PriceDraft,
    old: { id: string; version: number; active: boolean } | null,
  ): Promise<boolean> => {
    const price = parsePrice(draft.price);
    if (price === undefined) {
      toast.show(STR.dstPriceBad, "danger");
      return false;
    }
    const res = await savePrice({
      id: old?.id ?? null,
      academicYearId,
      classLevel,
      nameBn: draft.name.trim(),
      price,
      itemKey: draft.itemKey || null,
      countForChild: !!draft.itemKey && draft.tick,
      active: old?.active ?? true,
      version: old?.version ?? null,
    });
    return done(res.error, STR.saved);
  };

  const actions: PriceCardActions = {
    save: (row, draft, version) => send(draft, { id: row.id, version, active: row.active }),
    move: async (row, up) => {
      const res = await movePrice({ id: row.id, up });
      done(res.error, STR.saved);
    },
    toggle: async (row: DistributionPriceRowT) => {
      if (row.active) {
        const yes = await confirmAction({
          message: STR.dstPriceSwitchOffAsk.replace("{name}", row.nameBn),
          confirmLabel: STR.dstPriceSwitchOff,
        });
        if (!yes) return;
      }
      const draft = {
        name: row.nameBn,
        price: row.price === null ? "" : String(row.price),
        itemKey: row.itemKey ?? "",
        tick: row.countForChild,
      };
      await send(draft, { id: row.id, version: row.version, active: !row.active });
    },
    remove: async (row) => {
      const yes = await confirmAction({
        message: STR.dstPriceDeleteAsk.replace("{name}", row.nameBn),
        confirmLabel: STR.dstPriceDelete,
      });
      if (!yes) return;
      const res = await deletePrice({ id: row.id });
      done(res.error, STR.saved);
    },
  };

  const add = async (): Promise<void> => {
    if (await send(added, null)) setAdded(EMPTY_PRICE_DRAFT);
  };

  const rows = q.data?.distributionPricesPage?.rows ?? [];
  const total = q.data?.distributionPricesPage?.total ?? 0;

  return (
    <QueryGate results={[q]} onRetry={reload} loaderLabel={STR.loading}>
      {rows.length === 0 && !q.fetching ? <Muted>{STR.dstPriceEmpty}</Muted> : null}
      {rows.map((row, i) => (
        <DistributionPriceCard key={row.id} row={row} items={items} canManage={canManage}
          first={(page - 1) * PAGE_SIZE + i === 0} last={(page - 1) * PAGE_SIZE + i === total - 1}
          busy={busy} stale={q.fetching} run={run} actions={actions}
          draft={typed.edits[row.id]} setDraft={(d) => setEdit(row.id, d)} />
      ))}
      <Pager page={page} pageSize={PAGE_SIZE} total={total} onPage={setPage} />

      {canManage ? (
        <Card>
          <H2>{STR.dstPriceNew}</H2>
          <DistributionPriceForm draft={added} items={items} onChange={setAdded} />
          <View style={{ marginTop: space(2) }}>
            <Button title={STR.add} loading={busy} disabled={!added.name.trim()} onPress={() => run(add)} />
          </View>
        </Card>
      ) : null}
    </QueryGate>
  );
}
