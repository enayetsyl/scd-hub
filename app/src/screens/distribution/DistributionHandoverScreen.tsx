/**
 * Account with the office of one section. Top to bottom: hand-overs waiting for a count, the
 * account per item, the form to hand over (office) or send back (teacher), the paged history.
 */
import React, { useRef, useState } from "react";
import { View } from "react-native";
import { useMutation, useQuery, type CombinedError } from "urql";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  ACCEPT_DISTRIBUTION_RETURN,
  CANCEL_DISTRIBUTION_HANDOVER,
  DISTRIBUTION_ACCOUNT,
  DISTRIBUTION_HANDOVERS_PAGE,
  DISTRIBUTION_SECTION,
  HAND_OVER_DISTRIBUTION,
  RECEIVE_DISTRIBUTION,
  RETURN_DISTRIBUTION,
  type DistributionAccountLineT,
  type DistributionHandoverT,
  type DistributionItemT,
  type DistributionNumberInputT,
} from "../../graphql/distribution";
import { Badge, Body, Button, Card, Field, H2, Muted, Notice, Row, Screen } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { QueryGate } from "../../components/QueryGate";
import { DistributionAmountCard } from "./DistributionAmountCard";
import { useAuth } from "../../auth/AuthContext";
import { useConfirm } from "../../state/ConfirmContext";
import { useToast } from "../../state/ToastContext";
import { isIdleLine, parseCount } from "../../lib/distributionForm";
import { makeKeyKeeper, makeSubmitLock } from "../../lib/financeInput";
import { PAGE_SIZE, usePageState } from "../../lib/paging";
import { friendlyError, isUncertain } from "../../lib/errors";
import { STR, bnNum, isoDateTimeLabel } from "../../lib/labels";
import { space, useColors } from "../../theme";
import type { DistributionStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<DistributionStackParamList, "DistributionHandover">;
type Kind = "OUT" | "BACK";
type Run = (save: () => Promise<void>) => void;

const MAX_QTY = 999;
const NUMBER_PAD = "number-pad" as const;

const itemName = (items: readonly DistributionItemT[], key: string): string => {
  const item = items.find((i) => i.key === key);
  if (!item) return key;
  return item.active ? item.nameBn : STR.dstItemOff.replace("{item}", item.nameBn);
};

/** What is typed in one send form, with its request key. */
interface SendDraft {
  /** null = closed. Filled once on opening, so a later refresh never changes a typed number. */
  counts: Record<string, string> | null;
  setCounts: React.Dispatch<React.SetStateAction<Record<string, string> | null>>;
  note: string;
  setNote: (note: string) => void;
  /** The last send got no clear answer: it may already be in the list. */
  unsure: boolean;
  setUnsure: (unsure: boolean) => void;
  keeper: ReturnType<typeof makeKeyKeeper>;
  /** true = the folded-away items are shown too. */
  every: boolean;
  setEvery: (every: boolean) => void;
}
function useSendDraft(): SendDraft {
  const [counts, setCounts] = useState<Record<string, string> | null>(null);
  const [note, setNote] = useState("");
  const [unsure, setUnsure] = useState(false);
  const keeper = useRef(makeKeyKeeper()).current;
  const [every, setEvery] = useState(false);
  return { counts, setCounts, note, setNote, unsure, setUnsure, keeper, every, setEvery };
}

/** One page per section, so nothing typed for one section is ever sent for another. */
export default function DistributionHandoverScreen({ route }: Props): React.ReactElement {
  return <SectionAccount key={route.params.sectionId} sectionId={route.params.sectionId} />;
}

function SectionAccount({ sectionId }: { sectionId: string }): React.ReactElement {
  const { can } = useAuth();
  const canReturn = can("distribution:receive");
  const canHandOver = can("distribution:hand_over");

  const [page, setPage] = usePageState(sectionId);
  const [account, refetchAccount] = useQuery({
    query: DISTRIBUTION_ACCOUNT,
    variables: { sectionId },
    requestPolicy: "cache-and-network",
  });
  // Newest first, so what still waits for a count is on the first page.
  const [latest, refetchLatest] = useQuery({
    query: DISTRIBUTION_HANDOVERS_PAGE,
    variables: { sectionId, page: 1, pageSize: PAGE_SIZE },
    requestPolicy: "cache-and-network",
  });
  const [history, refetchHistory] = useQuery({
    query: DISTRIBUTION_HANDOVERS_PAGE,
    variables: { sectionId, page, pageSize: PAGE_SIZE },
    requestPolicy: "cache-and-network",
  });
  // Only for `canWrite`, which decides whether this person may send things back.
  const [section, refetchSection] = useQuery({
    query: DISTRIBUTION_SECTION,
    variables: { sectionId },
    pause: !canReturn,
  });

  // Kept here, above the QueryGate: a failed read takes the forms off the page, and a retry after
  // that must still be the same send with the same key.
  const outDraft = useSendDraft();
  const backDraft = useSendDraft();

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

  const reload = (): void => {
    refetchAccount({ requestPolicy: "network-only" });
    refetchLatest({ requestPolicy: "network-only" });
    refetchHistory({ requestPolicy: "network-only" });
    if (canReturn) refetchSection({ requestPolicy: "network-only" });
  };

  const items = account.data?.distributionAccount?.items ?? [];
  const lines = account.data?.distributionAccount?.lines ?? [];
  const waiting = (latest.data?.distributionHandoversPage?.rows ?? []).filter((r) => r.status === "SENT");
  const waitingIds = new Set(waiting.map((r) => r.id));
  const rows = history.data?.distributionHandoversPage?.rows ?? [];
  const amount = account.data?.distributionAccount?.amount;
  const canSendBack = canReturn && section.data?.distributionSection?.canWrite === true;

  return (
    <Screen scroll>
      <QueryGate results={[account, latest, history]} onRetry={reload} loaderLabel={STR.loading}>
        {waiting.map((row) => (
          <HandoverCard key={row.id} row={row} items={items} actions run={run} busy={busy} reload={reload} />
        ))}

        {lines.filter((line) => !isIdleLine(line)).map((line) => (
          <AccountCard key={line.itemKey} name={itemName(items, line.itemKey)} line={line} />
        ))}
        {amount ? <DistributionAmountCard amount={amount} /> : null}

        {canHandOver ? (
          <SendForm kind="OUT" draft={outDraft} sectionId={sectionId} items={items} lines={lines} run={run} busy={busy}
            stale={account.fetching} reload={reload} />
        ) : null}
        {canSendBack ? (
          <SendForm kind="BACK" draft={backDraft} sectionId={sectionId} items={items} lines={lines} run={run} busy={busy}
            stale={account.fetching} reload={reload} />
        ) : null}

        <H2>{STR.dstHistory}</H2>
        {rows.length === 0 ? <Muted>{STR.dstHistoryEmpty}</Muted> : null}
        {rows.map((row) => (
          <HandoverCard key={row.id} row={row} items={items} actions={!waitingIds.has(row.id)} run={run}
            busy={busy} reload={reload} />
        ))}
        <Pager page={page} pageSize={PAGE_SIZE} total={history.data?.distributionHandoversPage?.total ?? 0} onPage={setPage} />
      </QueryGate>
    </Screen>
  );
}

function AccountCard({ name, line }: { name: string; line: DistributionAccountLineT }): React.ReactElement {
  const colors = useColors();
  return (
    <Card>
      <H2>{name}</H2>
      <Row label={STR.dstAccNeeded} value={bnNum(line.needed)} />
      <Row label={STR.dstAccTaken} value={bnNum(line.taken)} />
      <Row label={STR.dstAccWaiting} value={bnNum(line.waiting)} />
      <Row label={STR.dstAccGiven} value={bnNum(line.given)} />
      <Row label={STR.dstAccReturned} value={bnNum(line.returned)} />
      <Row label={STR.dstAccReturnWaiting} value={bnNum(line.returnWaiting)} />
      <Row
        label={STR.dstAccLeft}
        value={<Body style={line.left < 0 ? { color: colors.error } : undefined}>{bnNum(line.left)}</Body>}
      />
      {line.left < 0 ? <Notice tone="danger" message={STR.dstAccMismatch} /> : null}
    </Card>
  );
}

/** The office hands over (OUT, filled with what is needed) or the teacher sends back (BACK, filled with what is left). */
function SendForm({
  kind, draft, sectionId, items, lines, run, busy, stale, reload,
}: {
  kind: Kind;
  draft: SendDraft;
  sectionId: string;
  items: DistributionItemT[];
  lines: DistributionAccountLineT[];
  run: Run;
  busy: boolean;
  stale: boolean;
  reload: () => void;
}): React.ReactElement {
  const toast = useToast();
  const [, handOver] = useMutation(HAND_OVER_DISTRIBUTION);
  const [, sendBack] = useMutation(RETURN_DISTRIBUTION);
  const { counts, setCounts, note, setNote, unsure, setUnsure, keeper, every, setEvery } = draft;

  const defaultOf = (key: string): number => {
    const line = lines.find((l) => l.itemKey === key);
    return Math.max(0, Math.min(MAX_QTY, (kind === "OUT" ? line?.needed : line?.left) ?? 0));
  };
  // An item taken off the list can still be sent back while the teacher holds some.
  // What was typed stays in the form, so a retry after the stock was read again is the same send.
  const shown = items.filter((i) => i.active || (kind === "BACK" && (defaultOf(i.key) > 0 || !!counts?.[i.key])));
  // Items this section has nothing to do with stay folded away; they can still be opened and sent.
  const idle = (key: string): boolean => lines.some((l) => l.itemKey === key && isIdleLine(l)) && !counts?.[key];
  const visible = every ? shown : shown.filter((i) => !idle(i.key));
  const open = (): void => {
    setCounts(Object.fromEntries(shown.map((i) => [i.key, defaultOf(i.key) > 0 ? String(defaultOf(i.key)) : ""])));
  };
  const close = (): void => {
    setCounts(null);
    setNote("");
    setUnsure(false);
    setEvery(false);
    // A form opened later is a new send, even with the same numbers.
    keeper.saved();
  };

  const save = async (typed: Record<string, string>): Promise<void> => {
    const send: DistributionNumberInputT[] = [];
    for (const item of shown) {
      const text = (typed[item.key] ?? "").trim();
      if (!text) continue;
      const qty = parseCount(text, MAX_QTY);
      if (qty === null) return toast.show(STR.dstBadNumber, "danger");
      if (qty > 0) send.push({ itemKey: item.key, qty });
    }
    const form = { sectionId, lines: send, noteBn: note.trim() || null };
    const clientKey = keeper.keyFor(form);
    const res = kind === "OUT" ? await handOver({ ...form, clientKey }) : await sendBack({ ...form, clientKey });
    if (res.error) {
      const uncertain = isUncertain(res.error);
      // Stays until the form is closed: a later refusal says nothing about the first send.
      if (uncertain) setUnsure(true);
      toast.show(uncertain ? STR.dstSendUnsure : friendlyError(res.error), "danger");
      // It may have been saved all the same: show what the server has now.
      if (uncertain) reload();
      return;
    }
    close();
    toast.show(kind === "OUT" ? STR.dstOutSaved : STR.dstBackSaved, "ok");
    reload();
  };

  if (counts === null) {
    return (
      <View style={{ marginBottom: space(3) }}>
        <Button title={kind === "OUT" ? STR.dstOutNew : STR.dstBackNew} variant="secondary" disabled={busy || stale} onPress={open} />
      </View>
    );
  }
  return (
    <Card>
      <H2>{kind === "OUT" ? STR.dstOutNew : STR.dstBackNew}</H2>
      {kind === "OUT" ? <Muted>{STR.dstOutHint}</Muted> : null}
      {visible.map((item) => (
        <Field
          key={item.key}
          label={itemName(items, item.key)}
          value={counts[item.key] ?? ""}
          onChangeText={(text) => setCounts((c) => ({ ...c, [item.key]: text }))}
          keyboardType={NUMBER_PAD}
          maxLength={3}
        />
      ))}
      {visible.length < shown.length ? (
        <Button title={STR.dstAllItemsShow} variant="ghost" disabled={busy} onPress={() => setEvery(true)} />
      ) : null}
      <Field label={STR.dstNote} value={note} onChangeText={setNote} maxLength={300} multiline />
      {unsure ? <Notice tone="warn" message={STR.dstSendUnsure} /> : null}
      <View style={{ gap: space(2) }}>
        <Button title={kind === "OUT" ? STR.dstOutSave : STR.dstBackSave} loading={busy} disabled={stale || items.length === 0} onPress={() => run(() => save(counts))} />
        <Button title={STR.cancel} variant="ghost" disabled={busy} onPress={close} />
      </View>
    </Card>
  );
}

function HandoverCard({
  row, items, actions, run, busy, reload,
}: {
  row: DistributionHandoverT;
  items: DistributionItemT[];
  /** false = the same hand-over already has its buttons higher up the page. */
  actions: boolean;
  run: Run;
  busy: boolean;
  reload: () => void;
}): React.ReactElement {
  const { can } = useAuth();
  const toast = useToast();
  const { confirmAction } = useConfirm();
  const [, receive] = useMutation(RECEIVE_DISTRIBUTION);
  const [, accept] = useMutation(ACCEPT_DISTRIBUTION_RETURN);
  const [, cancel] = useMutation(CANCEL_DISTRIBUTION_HANDOVER);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [reason, setReason] = useState<string | null>(null);

  const showConfirm =
    actions && row.canConfirm && can(row.kind === "OUT" ? "distribution:receive" : "distribution:hand_over");
  const showCancel = actions && row.canCancel && (can("distribution:hand_over") || can("distribution:receive"));
  const countOf = (key: string, sent: number): string => typed[key] ?? String(sent);

  const done = (error: CombinedError | undefined, ok: string): void => {
    if (error) toast.show(friendlyError(error), "danger");
    else toast.show(ok, "ok");
    // A refusal usually means someone else got there first, so read again either way.
    reload();
  };

  const confirmCount = async (): Promise<void> => {
    const counted: DistributionNumberInputT[] = [];
    for (const line of row.lines) {
      const qty = parseCount(countOf(line.itemKey, line.qty), MAX_QTY);
      if (qty === null) return toast.show(STR.dstBadNumber, "danger");
      counted.push({ itemKey: line.itemKey, qty });
    }
    if (row.lines.some((line, i) => counted[i]?.qty !== line.qty)) {
      const yes = await confirmAction({ message: STR.dstRecvDiffAsk, confirmLabel: STR.dstRecvSave, tone: "primary" });
      if (!yes) return;
    }
    const vars = { handoverId: row.id, lines: counted };
    const res = row.kind === "OUT" ? await receive(vars) : await accept(vars);
    done(res.error, STR.dstRecvSaved);
  };

  const cancelIt = async (reasonBn: string): Promise<void> => {
    if (!(await confirmAction({ title: STR.dstCancelBtn, message: reasonBn, confirmLabel: STR.dstCancelBtn }))) return;
    const res = await cancel({ handoverId: row.id, reasonBn });
    if (!res.error) setReason(null);
    done(res.error, STR.dstCancelSaved);
  };

  const status =
    row.status === "SENT" ? STR.dstStSent : row.status === "CONFIRMED" ? STR.dstStConfirmed : STR.dstStCancelled;
  const by = (template: string, name: string | null, at: string | null): string =>
    template.replace("{name}", name ?? "").replace("{time}", isoDateTimeLabel(at));

  return (
    <Card>
      <H2>{row.kind === "OUT" ? STR.dstKindOut : STR.dstKindBack}</H2>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginBottom: space(2) }}>
        <Badge text={status} tone={row.status === "SENT" ? "warn" : row.status === "CONFIRMED" ? "ok" : "muted"} />
        {row.hasDifference ? <Badge text={STR.dstDiff} tone="danger" /> : null}
      </View>
      {row.lines.map((line) => (
        <Body key={line.itemKey}>
          {`${itemName(items, line.itemKey)} · ${STR.dstRecvSent.replace("{n}", bnNum(line.qty))}`}
          {line.confirmedQty === null ? "" : ` · ${STR.dstRecvCounted}: ${bnNum(line.confirmedQty)}`}
        </Body>
      ))}
      <Muted>{by(STR.dstSentBy, row.sentByName, row.sentAt)}</Muted>
      {row.noteBn ? <Muted>{row.noteBn}</Muted> : null}
      {row.confirmedAt ? <Muted>{by(STR.dstConfirmedBy, row.confirmedByName, row.confirmedAt)}</Muted> : null}
      {row.cancelledAt ? <Muted>{by(STR.dstCancelledBy, row.cancelledByName, row.cancelledAt)}</Muted> : null}
      {row.cancelReasonBn ? <Muted>{`${STR.dstReason}: ${row.cancelReasonBn}`}</Muted> : null}

      {showConfirm ? (
        <View style={{ marginTop: space(3) }}>
          <H2>{STR.dstRecvTitle}</H2>
          <Muted>{STR.dstRecvHint}</Muted>
          {row.lines.map((line) => (
            <Field
              key={line.itemKey}
              label={`${itemName(items, line.itemKey)} · ${STR.dstRecvCounted}`}
              value={countOf(line.itemKey, line.qty)}
              onChangeText={(text) => setTyped((t) => ({ ...t, [line.itemKey]: text }))}
              keyboardType={NUMBER_PAD}
              maxLength={3}
            />
          ))}
          <Button title={STR.dstRecvSave} loading={busy} onPress={() => run(confirmCount)} />
        </View>
      ) : null}

      {showCancel ? (
        <View style={{ marginTop: space(3), gap: space(2) }}>
          {reason === null ? (
            <Button title={STR.dstCancelBtn} variant="ghost" disabled={busy} onPress={() => setReason("")} />
          ) : (
            <>
              <Field label={STR.dstReason} value={reason} onChangeText={setReason} maxLength={300} multiline />
              <Button title={STR.dstCancelBtn} variant="danger" loading={busy} disabled={!reason.trim()}
                onPress={() => run(() => cancelIt(reason.trim()))} />
              <Button title={STR.close} variant="ghost" disabled={busy} onPress={() => setReason(null)} />
            </>
          )}
        </View>
      ) : null}
    </Card>
  );
}
