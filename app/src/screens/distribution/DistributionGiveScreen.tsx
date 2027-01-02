/**
 * Give one item to the children of one section. First round: everyone is preset and the absent are
 * tapped off; later rounds: nobody is preset. The list is kept on the phone before it is sent, with
 * its key, so a lost connection is sent again by hand and counted once. Nothing sends by itself.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useMutation, useQuery } from "urql";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  DISTRIBUTION_SECTION,
  GIVE_DISTRIBUTION,
  SET_DISTRIBUTION_ARABIC_BOOK,
  type DistributionChildRowT,
} from "../../graphql/distribution";
import { Body, Button, Card, H2, Muted, Notice, Screen, Select } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { useAuth } from "../../auth/AuthContext";
import { useConfirm } from "../../state/ConfirmContext";
import { useToast } from "../../state/ToastContext";
import {
  buildRows,
  cellFor,
  changePick,
  decodePending,
  encodePending,
  isFirstRound,
  openChildren,
  partPicks,
  pendingKey,
  pickSummary,
  startPicks,
  togglePick,
  usedInSection,
  type Pending,
} from "../../lib/distributionForm";
import { makeKeyKeeper, makeSubmitLock } from "../../lib/financeInput";
import { getItem, removeItem, setItem } from "../../lib/storage";
import { friendlyError, isForbidden, isUncertain } from "../../lib/errors";
import { STR, bnNum } from "../../lib/labels";
import { space, useColors } from "../../theme";
import type { DistributionStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<DistributionStackParamList, "DistributionGive">;

/** The server takes at most this many children in one call; the same key covers every slice. */
const ROWS_PER_CALL = 60;
const ARABIC_KEY = "arabic";
const TOUCH = 48;

const bookOptions = (): { label: string; value: string }[] => [
  { label: STR.dstArabicNone, value: "" },
  { label: STR.dstArabicBook1, value: "BOOK_1" },
  { label: STR.dstArabicBook2, value: "BOOK_2" },
  { label: STR.dstArabicBook3, value: "BOOK_3" },
  { label: STR.dstArabicQuranic, value: "QURANIC" },
  { label: STR.dstArabicQaida, value: "QAIDA" },
];

export default function DistributionGiveScreen({ route, navigation }: Props): React.ReactElement {
  const { sectionId } = route.params;
  const { can, user } = useAuth();
  const userId = user?.id ?? "";
  const toast = useToast();
  const { confirmAction } = useConfirm();
  const colors = useColors();

  const [q, refetch] = useQuery({ query: DISTRIBUTION_SECTION, variables: { sectionId }, requestPolicy: "cache-and-network" });
  const [, give] = useMutation(GIVE_DISTRIBUTION);
  const [bookSave, setBook] = useMutation(SET_DISTRIBUTION_ARABIC_BOOK);
  const reload = useCallback((): void => refetch({ requestPolicy: "network-only" }), [refetch]);

  // Not when the page opened underneath another one (a restored web page): then read on first focus.
  const firstFocus = useRef(navigation.isFocused());
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      reload();
    }, [reload]),
  );

  const view = q.data?.distributionSection;
  const children = view?.children ?? [];
  /** Only to be corrected on their own page: never in `children`, so never ticked or counted. */
  const leftChildren = view?.leftChildren ?? [];
  const items = (view?.items ?? []).filter((i) => i.active && usedInSection(children, i.key));
  const canGive = can("distribution:give") && view?.canWrite === true;

  const [chosen, setChosen] = useState<string | null>(null);
  const fallback = (items.find((i) => openChildren(children, i.key).length > 0) ?? items[0])?.key ?? "";
  const itemKey = items.some((i) => i.key === chosen) ? (chosen as string) : fallback;
  // Fixed once known, so a refresh from someone else's saving does not change the item under the hand.
  useEffect(() => {
    if (chosen === null && fallback) setChosen(fallback);
  }, [chosen, fallback]);

  const nameOf = (key: string): string => (view?.items ?? []).find((i) => i.key === key)?.nameBn ?? key;
  // The helper hands back the same objects, typed narrower.
  const open = openChildren(children, itemKey) as DistributionChildRowT[];
  const done = children.filter((c) => cellFor(c, itemKey).missing === 0 && cellFor(c, itemKey).given > 0);

  // The ticks belong to the numbers they were made against: when those change (someone else gave,
  // or a child moved) the ticks start again.
  const signature = `${sectionId}|${itemKey}|${open.map((c) => `${c.studentId}:${cellFor(c, itemKey).given}/${cellFor(c, itemKey).planned}`).join(",")}`;
  const [draft, setDraft] = useState<{ signature: string; picks: Record<string, number> } | null>(null);
  const picks = draft?.signature === signature ? draft.picks : startPicks(children, itemKey);
  const setPicks = (next: Record<string, number>): void => setDraft({ signature, picks: next });
  const summary = pickSummary(open, itemKey, picks);

  /** Lists kept on this phone and not yet sent; null = not read yet. */
  const [pendings, setPendings] = useState<Pending[] | null>(null);
  const itemKeys = (view?.items ?? []).map((i) => i.key).join(",");
  useEffect(() => {
    if (!userId || !itemKeys) return;
    let gone = false;
    setPendings(null);
    void (async () => {
      const found: Pending[] = [];
      for (const key of itemKeys.split(",")) {
        const kept = decodePending(await getItem(pendingKey(userId, sectionId, key)).catch(() => null));
        if (kept && kept.sectionId === sectionId && kept.itemKey === key) found.push(kept);
      }
      if (!gone) setPendings(found);
    })();
    return () => {
      gone = true;
    };
  }, [userId, sectionId, itemKeys]);
  const held = (pendings ?? []).some((p) => p.itemKey === itemKey);

  const [conflictCount, setConflictCount] = useState(0);
  const lock = useRef(makeSubmitLock()).current;
  const keeper = useRef(makeKeyKeeper()).current;
  const [busy, setBusy] = useState(false);
  const run = (save: () => Promise<void>): void =>
    void lock(async () => {
      setBusy(true);
      try {
        await save();
      } finally {
        setBusy(false);
      }
    });

  const readKept = async (key: string): Promise<Pending | null> =>
    decodePending(await getItem(pendingKey(userId, sectionId, key)).catch(() => null));

  const forget = async (pending: Pending): Promise<void> => {
    // A second window may have kept another list under the same name: leave that one.
    const kept = await readKept(pending.itemKey);
    if (kept?.clientKey === pending.clientKey) {
      await removeItem(pendingKey(userId, pending.sectionId, pending.itemKey)).catch(() => {});
    }
    keeper.saved();
    setPendings((all) => (all ?? []).filter((p) => p.itemKey !== pending.itemKey));
  };

  /** The next item after this one, going round, that somebody here still misses. */
  const nextOpen = (key: string): string | undefined => {
    const at = items.findIndex((i) => i.key === key);
    return [...items.slice(at + 1), ...items.slice(0, at)].find((i) => openChildren(children, i.key).length > 0)?.key;
  };

  const send = async (pending: Pending): Promise<void> => {
    let saved = 0;
    let refused = 0;
    for (let at = 0; at < pending.rows.length; at += ROWS_PER_CALL) {
      const rows = pending.rows.slice(at, at + ROWS_PER_CALL);
      const res = await give({ sectionId: pending.sectionId, itemKey: pending.itemKey, rows, clientKey: pending.clientKey });
      if (res.error) {
        if (isUncertain(res.error)) {
          // It may or may not be saved, so the list is kept.
          toast.show(STR.dstNotSent, "danger");
        } else if (isForbidden(res.error)) {
          // An expired login is refused in the same words as a missing right: kept for after the next login.
          toast.show(friendlyError(res.error), "danger");
        } else {
          await forget(pending);
          toast.show(friendlyError(res.error), "danger");
          reload();
        }
        return;
      }
      const result = res.data?.giveDistribution;
      saved += (result?.savedCount ?? 0) + (result?.alreadyCount ?? 0);
      refused += result?.conflicts?.length ?? 0;
    }
    await forget(pending);
    // Nobody stays ticked while the fresh list is on its way.
    if (pending.itemKey === itemKey) setDraft({ signature, picks: {} });
    setConflictCount(refused);
    // Saved: on to the next item. After a refusal the person stays to look at this one.
    const next = refused === 0 && pending.itemKey === itemKey ? nextOpen(itemKey) : undefined;
    if (next) setChosen(next);
    // A refusal is never hidden behind "saved".
    if (refused > 0) toast.show(STR.dstGiveConflict.replace("{n}", bnNum(refused)), "danger");
    else if (saved > 0) toast.show(STR.dstGiveSaved.replace("{n}", bnNum(saved)), "ok");
    reload();
  };

  const save = async (): Promise<void> => {
    const rows = buildRows(open, itemKey, picks);
    if (rows.length === 0) return;
    const part = partPicks(open, itemKey, picks).map((p) =>
      STR.dstGiveConfirmPartOne.replace("{name}", p.name).replace("{missing}", bnNum(p.missing)).replace("{n}", bnNum(p.qty)),
    );
    const told = [
      summary.leftOut.length ? STR.dstGiveConfirmLeft.replace("{names}", summary.leftOut.join(", ")) : "",
      part.length ? STR.dstGiveConfirmPart.replace("{names}", part.join(", ")) : "",
    ].filter(Boolean);
    const yes = await confirmAction({
      title: STR.dstGiveConfirmTitle.replace("{item}", nameOf(itemKey))
        .replace("{n}", bnNum(summary.count))
        .replace("{qty}", bnNum(summary.qty)),
      message: told.length ? told.join("\n") : STR.dstGiveConfirmAll,
      confirmLabel: STR.dstGiveConfirmYes,
      tone: "primary",
    });
    if (!yes) return;
    // Another window kept a list for this item meanwhile: show it, do not overwrite it.
    const other = await readKept(itemKey);
    if (other) {
      setPendings((all) => [...(all ?? []).filter((p) => p.itemKey !== itemKey), other]);
      return;
    }
    const clientKey = keeper.keyFor({ sectionId, itemKey, rows });
    const pending: Pending = { v: 1, sectionId, itemKey, rows, clientKey };
    // Kept first: if the app closes while sending, the list is here again with the same key.
    await setItem(pendingKey(userId, sectionId, itemKey), encodePending(pending)).catch(() => {});
    setPendings((all) => [...(all ?? []).filter((p) => p.itemKey !== itemKey), pending]);
    setConflictCount(0);
    await send(pending);
  };

  const drop = async (pending: Pending): Promise<void> => {
    if (!(await confirmAction({ message: STR.dstPendingDropAsk, confirmLabel: STR.dstPendingDrop }))) return;
    await forget(pending);
    reload();
  };

  const chooseBook = async (studentId: string, book: string): Promise<void> => {
    const res = await setBook({ studentId, book: book || null });
    if (res.error) toast.show(friendlyError(res.error), "danger");
    reload();
  };

  const openChild = (c: { studentId: string; name: string }): void =>
    navigation.navigate("DistributionChild", { studentId: c.studentId, title: c.name });

  const bookSelect = (c: DistributionChildRowT): React.ReactElement | null =>
    itemKey === ARABIC_KEY && canGive ? (
      <Select label={STR.dstArabicBook} value={c.arabicBook ?? ""} options={bookOptions()}
        onChange={(book) => void chooseBook(c.studentId, book)} />
    ) : null;

  const step = (c: DistributionChildRowT, delta: number): React.ReactElement => (
    <Pressable
      accessibilityLabel={delta < 0 ? STR.dstMinus : STR.dstPlus}
      onPress={() => setPicks(changePick(picks, c, itemKey, delta))}
      disabled={busy || held}
      style={{ width: TOUCH, height: TOUCH, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.border, borderRadius: space(2) }}
    >
      <Body>{delta < 0 ? "−" : "+"}</Body>
    </Pressable>
  );

  const openRow = (c: DistributionChildRowT): React.ReactElement => {
    const qty = picks[c.studentId] ?? 0;
    const missing = cellFor(c, itemKey).missing;
    return (
      <Card key={c.studentId}>
        <Pressable
          onPress={() => (canGive ? setPicks(togglePick(picks, c, itemKey)) : openChild(c))}
          disabled={busy || held}
          style={{ minHeight: TOUCH, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) }}
        >
          <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160 }}>
            <Body>{c.name}</Body>
            <Muted>{c.schoolId}</Muted>
          </View>
          {canGive ? (
            <Body style={{ fontWeight: "700", color: qty > 0 ? colors.primary : colors.textSecondary }}>
              {qty > 0 ? STR.dstGets.replace("{n}", bnNum(qty)) : STR.dstGetsNone}
            </Body>
          ) : null}
        </Pressable>
        {canGive && missing > 1 ? (
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space(3) }}>
            {step(c, -1)}
            {step(c, 1)}
          </View>
        ) : null}
        {bookSelect(c)}
      </Card>
    );
  };

  return (
    <Screen padded={false}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: space(4) }} keyboardShouldPersistTaps="handled">
        <QueryGate results={[q]} onRetry={reload} loaderLabel={STR.loading}>
          {(pendings ?? []).map((p) => (
            <Card key={p.itemKey}>
              <Notice tone="warn" message={STR.dstPending.replace("{item}", nameOf(p.itemKey)).replace("{n}", bnNum(p.rows.length))} />
              <View style={{ gap: space(2) }}>
                {canGive ? <Button title={STR.dstPendingSend} loading={busy} onPress={() => run(() => send(p))} /> : null}
                <Button title={STR.dstPendingDrop} variant="ghost" disabled={busy} onPress={() => run(() => drop(p))} />
              </View>
            </Card>
          ))}

          {/* A list, not chips: with a book per subject the chips pushed the names off the screen. */}
          <H2>{STR.dstPickItem}</H2>
          <Select
            value={itemKey}
            options={items.map((i) => {
              const missing = children.reduce((sum, c) => sum + cellFor(c, i.key).missing, 0);
              return {
                value: i.key,
                label: missing > 0 ? STR.dstItemLeft.replace("{item}", i.nameBn).replace("{n}", bnNum(missing)) : i.nameBn,
              };
            })}
            onChange={(key) => {
              if (busy) return;
              setChosen(key);
              setConflictCount(0);
            }}
          />

          {children.length === 0 ? <Muted>{STR.dstNoChildren}</Muted> : null}
          {children.length > 0 && open.length === 0 ? <Muted>{STR.dstAllGiven}</Muted> : null}
          {canGive && open.length > 0 ? (
            <>
              <Muted>{isFirstRound(children, itemKey) ? STR.dstGiveHintAll : STR.dstGiveHintRest}</Muted>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginVertical: space(2) }}>
                <Button title={STR.dstPickAll} variant="ghost" disabled={busy || held}
                  onPress={() => setPicks(Object.fromEntries(open.map((c) => [c.studentId, cellFor(c, itemKey).missing])))} />
                <Button title={STR.dstPickNone} variant="ghost" disabled={busy || held} onPress={() => setPicks({})} />
              </View>
            </>
          ) : null}
          {open.map(openRow)}

          {done.length > 0 ? (
            <>
              <H2>{STR.dstHasAll.replace("{n}", bnNum(done.length))}</H2>
              {done.map((c) => (
                <Card key={c.studentId}>
                  <Pressable onPress={() => openChild(c)} style={{ minHeight: TOUCH, justifyContent: "center" }}>
                    <Body>{c.name}</Body>
                    <Muted>{c.schoolId}</Muted>
                  </Pressable>
                  {bookSelect(c)}
                </Card>
              ))}
            </>
          ) : null}

          {leftChildren.length > 0 ? (
            <>
              <H2>{STR.dstChildLeft}</H2>
              {leftChildren.map((c) => (
                <Card key={c.studentId}>
                  <Pressable onPress={() => openChild(c)} style={{ minHeight: TOUCH, justifyContent: "center" }}>
                    <Body>{c.name}</Body>
                    <Muted>{c.schoolId}</Muted>
                  </Pressable>
                </Card>
              ))}
            </>
          ) : null}
        </QueryGate>
      </ScrollView>
      {/* Outside the scrolling list, so it is in view wherever the list stands. */}
      {conflictCount > 0 ? (
        <View style={{ paddingHorizontal: space(3), paddingTop: space(2) }}>
          <Notice tone="danger" message={STR.dstGiveConflict.replace("{n}", bnNum(conflictCount))} />
        </View>
      ) : null}
      {canGive && open.length > 0 ? (
        <View style={{ padding: space(3), borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
          <Button
            title={STR.dstGiveSave.replace("{n}", bnNum(summary.count))}
            loading={busy}
            disabled={summary.count === 0 || held || pendings === null || q.fetching || bookSave.fetching}
            onPress={() => run(save)}
          />
        </View>
      ) : null}
    </Screen>
  );
}
