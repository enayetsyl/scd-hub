/**
 * One child's record: what is planned, given and missing per item, every entry with who and when,
 * and the correction form (a new entry with a reason; nothing is edited).
 */
import React, { useRef, useState } from "react";
import { View } from "react-native";
import { useMutation, useQuery } from "urql";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  CORRECT_DISTRIBUTION,
  DISTRIBUTION_CHILD,
  DISTRIBUTION_SECTION,
  type DistributionCellT,
} from "../../graphql/distribution";
import { Badge, Body, Button, Card, Chip, ChipRow, Field, H2, Muted, Screen } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { QueryGate } from "../../components/QueryGate";
import { DistributionAmountCard } from "./DistributionAmountCard";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../state/ToastContext";
import { parseCount, usedInSection } from "../../lib/distributionForm";
import { makeKeyKeeper, makeSubmitLock } from "../../lib/financeInput";
import { usePagedRows } from "../../lib/paging";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum, classLevelLabel, isoDateTimeLabel } from "../../lib/labels";
import { space } from "../../theme";
import type { DistributionStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<DistributionStackParamList, "DistributionChild">;

const MAX_QTY = 99;

const bookLabel = (book: string): string =>
  ({
    BOOK_1: STR.dstArabicBook1,
    BOOK_2: STR.dstArabicBook2,
    BOOK_3: STR.dstArabicBook3,
    QURANIC: STR.dstArabicQuranic,
    QAIDA: STR.dstArabicQaida,
  })[book] ?? book;

const cellLine = (c: DistributionCellT): string =>
  STR.dstCellLine.replace("{planned}", bnNum(c.planned)).replace("{given}", bnNum(c.given)).replace("{left}", bnNum(c.missing));

export default function DistributionChildScreen({ route }: Props): React.ReactElement {
  const { studentId } = route.params;
  const { can } = useAuth();
  const toast = useToast();
  const [q, refetch] = useQuery({ query: DISTRIBUTION_CHILD, variables: { studentId }, requestPolicy: "cache-and-network" });
  const [, correct] = useMutation(CORRECT_DISTRIBUTION);
  const child = q.data?.distributionChild;
  // Only to know which items this section uses at all.
  const [section] = useQuery({
    query: DISTRIBUTION_SECTION,
    variables: { sectionId: child?.sectionId ?? "" },
    pause: !child,
  });
  const reload = (): void => refetch({ requestPolicy: "network-only" });

  const [open, setOpen] = useState(false);
  /** The item being corrected and the total the person saw when choosing it (two people at once). */
  const [picked, setPicked] = useState<{ itemKey: string; before: number } | null>(null);
  const [total, setTotal] = useState("");
  const [reason, setReason] = useState("");
  const lock = useRef(makeSubmitLock()).current;
  const keeper = useRef(makeKeyKeeper()).current;
  const [busy, setBusy] = useState(false);

  const { shown: entries, pager } = usePagedRows(child?.entries ?? [], { resetKey: studentId });
  const items = child?.items ?? [];
  const cells = child?.cells ?? [];
  const mates = section.data?.distributionSection?.children ?? [];
  const shown = cells.filter((c) => c.planned > 0 || c.given > 0 || usedInSection(mates, c.itemKey));
  // Who hands out keeps every item: a correction is the way to record one that was not planned.
  const fixable = can("distribution:hand_over") ? cells : shown;
  const nameOf = (key: string): string => {
    const item = items.find((i) => i.key === key);
    if (!item) return key;
    return item.active ? item.nameBn : STR.dstItemOff.replace("{item}", item.nameBn);
  };

  const close = (): void => {
    setOpen(false);
    setPicked(null);
    setTotal("");
    setReason("");
  };

  const save = async (): Promise<void> => {
    if (!picked) return;
    const newTotal = parseCount(total, MAX_QTY);
    if (newTotal === null) return toast.show(STR.dstBadNumber, "danger");
    const form = { studentId, itemKey: picked.itemKey, newTotal, givenBefore: picked.before, reasonBn: reason.trim() };
    const res = await correct({ ...form, clientKey: keeper.keyFor(form) });
    if (res.error) {
      toast.show(friendlyError(res.error), "danger");
      // No connection: keep the form, so the same key goes again. A refusal: read again and
      // make the person choose the item again, against the new number.
      if (!res.error.networkError) {
        setPicked(null);
        reload();
      }
      return;
    }
    keeper.saved();
    close();
    toast.show(STR.dstFixSaved, "ok");
    reload();
  };

  const press = (): void =>
    void lock(async () => {
      setBusy(true);
      try {
        await save();
      } finally {
        setBusy(false);
      }
    });

  const pickedCell = cells.find((c) => c.itemKey === picked?.itemKey);

  return (
    <Screen scroll>
      <QueryGate results={[q]} onRetry={reload} loaderLabel={STR.loading}>
        {child ? (
          <>
            <H2>{child.name}</H2>
            {child.active ? null : <Badge text={STR.dstChildLeft} tone="warn" />}
            <Muted>{`${child.schoolId} · ${classLevelLabel(child.classLevel)} · ${child.sectionNameBn}`}</Muted>
            <Muted>{`${STR.dstArabicBook}: ${child.arabicBook ? bookLabel(child.arabicBook) : STR.dstArabicNone}`}</Muted>

            <View style={{ marginTop: space(3) }}>
              {shown.map((c) => (
                <Card key={c.itemKey}>
                  <H2>{nameOf(c.itemKey)}</H2>
                  <Body>{c.planned === 0 && c.given === 0 ? STR.dstNotFor : cellLine(c)}</Body>
                  {c.given > c.planned ? <Muted>{STR.dstExtra.replace("{n}", bnNum(c.given - c.planned))}</Muted> : null}
                </Card>
              ))}
            </View>

            {child.amount ? <DistributionAmountCard amount={child.amount} /> : null}

            {can("distribution:correct") && child.canWrite ? (
              open ? (
                <Card>
                  <H2>{STR.dstFixBtn}</H2>
                  <Muted>{STR.dstFixItem}</Muted>
                  <ChipRow>
                    {/* Also a switched-off item the child has: the server sends it only then, and lets it be put right. */}
                    {fixable.map((c) => (
                      <Chip
                        key={c.itemKey}
                        label={nameOf(c.itemKey)}
                        selected={picked?.itemKey === c.itemKey}
                        onPress={() => {
                          setPicked({ itemKey: c.itemKey, before: c.given });
                          setTotal("");
                        }}
                      />
                    ))}
                  </ChipRow>
                  {pickedCell ? <Body>{cellLine(pickedCell)}</Body> : null}
                  <Field label={STR.dstFixTotal} value={total} onChangeText={setTotal} keyboardType="number-pad" maxLength={2} />
                  <Field label={STR.dstReason} value={reason} onChangeText={setReason} maxLength={300} multiline />
                  <Muted>{STR.dstFixHint}</Muted>
                  <View style={{ gap: space(2), marginTop: space(2) }}>
                    <Button title={STR.save} loading={busy} disabled={!picked || !total.trim() || !reason.trim()} onPress={press} />
                    <Button title={STR.cancel} variant="ghost" disabled={busy} onPress={close} />
                  </View>
                </Card>
              ) : (
                <View style={{ marginBottom: space(3) }}>
                  <Button title={STR.dstFixBtn} variant="secondary" onPress={() => setOpen(true)} />
                </View>
              )
            ) : null}

            <H2>{STR.dstEntries}</H2>
            {child.entries.length === 0 ? <Muted>{STR.dstEntriesEmpty}</Muted> : null}
            {entries.map((e) => (
              <Card key={e.id}>
                <Body>
                  {(e.kind === "FIX" ? STR.dstEntryFix : STR.dstEntryGive)
                    .replace("{item}", nameOf(e.itemKey))
                    .replace("{n}", bnNum(e.kind === "FIX" ? e.totalAfter : e.qty))}
                </Body>
                {e.arabicBook ? <Muted>{`${STR.dstArabicBook}: ${bookLabel(e.arabicBook)}`}</Muted> : null}
                {e.reasonBn ? <Muted>{`${STR.dstReason}: ${e.reasonBn}`}</Muted> : null}
                {e.classLevel === null ? null : (
                  <Muted>{`${classLevelLabel(e.classLevel)} · ${e.sectionNameBn ?? ""}`}</Muted>
                )}
                <Muted>{STR.dstEntryBy.replace("{name}", e.byName).replace("{time}", isoDateTimeLabel(e.at))}</Muted>
              </Card>
            ))}
            <Pager {...pager} />
          </>
        ) : null}
      </QueryGate>
    </Screen>
  );
}
