/**
 * EximusCheckScreen — "Eximus-এর সাথে মিল" (finance adoption S6). The accountant types every entry in
 * the app AND in Eximus; this screen takes the Eximus ledger CSV and shows where the two disagree:
 * per day both closings + the difference (known differences shown apart), and three lists — in Eximus
 * not in the app, in the app not in Eximus, ambiguous pairs (+ possible amount typos). Tap an item to
 * see its details. finance_ledger:view runs the check (it writes nothing); reconciliation:create adds
 * the "record the Eximus closings" button. Every action is re-gated server-side.
 */
import React, { useState } from "react";
import { ScrollView, View, Pressable } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { useMutation } from "urql";
import {
  EXIMUS_CHECK,
  EXIMUS_RECORD_CLOSINGS,
  type EximusCheckResultT,
  type EximusCheckPayloadT,
  type EximusCheckEximusItemT,
  type EximusCheckAppItemT,
} from "../../graphql/finance";
import { Screen, Card, Body, Muted, Button, Row, Notice, Divider, Badge, Chip, ChipRow, breakAnywhere } from "../../components/ui";
import { DateField } from "../../components/DateField";
import { STR, money, bnNum } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme/tokens";
import { useAuth } from "../../auth/AuthContext";

const LEDGERS: Array<{ value: string; label: string }> = [
  { value: "CASH", label: STR.finEximusLedgerCash },
  { value: "BANK", label: STR.finEximusLedgerBank },
  { value: "ONLINE", label: STR.finEximusLedgerOnline },
  { value: "QARD_CONTROL", label: STR.finEximusLedgerQard },
  { value: "IOU_CONTROL", label: STR.finEximusLedgerIou },
];

interface Picked {
  name: string;
  text: string;
}

async function pickText(): Promise<Picked | null> {
  const res = await DocumentPicker.getDocumentAsync({ multiple: false, copyToCacheDirectory: true });
  if (res.canceled || !res.assets?.[0]) return null;
  const a = res.assets[0];
  return { name: a.name, text: await fetch(a.uri).then((r) => r.text()) };
}

/** One tappable list row: a short line, details below when opened. */
function ItemCard({ title, lines }: { title: string; lines: string[] }): React.ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <Pressable onPress={() => setOpen((v) => !v)} accessibilityRole="button">
      <View style={{ paddingVertical: space(2) }}>
        <Body style={breakAnywhere}>{title}</Body>
        {open ? lines.map((l, i) => <Muted key={i} style={breakAnywhere}>{l}</Muted>) : null}
      </View>
      <Divider />
    </Pressable>
  );
}

const eximusTitle = (e: EximusCheckEximusItemT): string => `${e.dateKey} · ${money(e.amount)} · ${e.particulars.slice(0, 40)}`;
const appTitle = (a: EximusCheckAppItemT): string => `${a.dateKey} · ${money(a.amount)} · ${a.head}`;
const eximusLines = (e: EximusCheckEximusItemT): string[] => [
  `${STR.finEximusRowNo}: ${bnNum(e.rowNo)}`,
  `${STR.finEximusVoucher}: ${e.voucherNo || "—"}`,
  e.particulars,
  ...(e.schoolId ? [`${STR.finEximusStudentId}: ${e.schoolId}`] : []),
];
const appLines = (a: EximusCheckAppItemT): string[] => [a.label, `${a.refKind === "POSTING" ? "Posting" : "Qard/IOU"} · ${a.refId}`, ...(a.schoolId ? [`${STR.finEximusStudentId}: ${a.schoolId}`] : [])];

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }): React.ReactElement {
  return (
    <Card>
      <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{`${title} (${bnNum(count)})`}</Body>
      {count === 0 ? <Muted>{STR.finEximusNoneHere}</Muted> : children}
    </Card>
  );
}

export default function EximusCheckScreen(): React.ReactElement {
  const { can } = useAuth();
  const [, check] = useMutation(EXIMUS_CHECK);
  const [, record] = useMutation(EXIMUS_RECORD_CLOSINGS);

  const [ledger, setLedger] = useState("CASH");
  const [csv, setCsv] = useState<Picked | null>(null);
  const [ids, setIds] = useState<Picked | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<EximusCheckPayloadT | null>(null);

  const result: EximusCheckResultT | null = payload ? (JSON.parse(payload.resultJson) as EximusCheckResultT) : null;
  const vars = (): { csv: string; fileName: string; ledger: string; sidecar: string | null; from: string | null; to: string | null } => ({
    csv: csv?.text ?? "",
    fileName: csv?.name ?? "",
    ledger,
    sidecar: ids?.text ?? null,
    from: from.trim() || null,
    to: to.trim() || null,
  });

  async function pick(setter: (p: Picked | null) => void): Promise<void> {
    setError(null);
    try {
      const p = await pickText();
      if (p) setter(p);
    } catch (e) {
      setError(STR.errGeneric);
    }
  }

  async function run(): Promise<void> {
    setError(null);
    if (!csv) return setError(STR.finEximusNoFile);
    setBusy(true);
    const res = await check(vars());
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setPayload(res.data?.financeEximusCheck ?? null);
  }

  async function doRecord(): Promise<void> {
    setError(null);
    if (!csv) return setError(STR.finEximusNoFile);
    setBusy(true);
    const res = await record(vars());
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setPayload(res.data?.financeEximusRecordClosings ?? null);
  }

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4) }} keyboardShouldPersistTaps="handled">
        {error ? <Notice message={error} tone="danger" /> : null}

        <Card>
          <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.finEximusCheckTitle}</Body>
          <Muted style={{ marginBottom: space(2) }}>{STR.finEximusCheckIntro}</Muted>
          <ChipRow>
            {LEDGERS.map((l) => (
              <Chip key={l.value} label={l.label} selected={ledger === l.value} onPress={() => { setLedger(l.value); setPayload(null); }} />
            ))}
          </ChipRow>
          <View style={{ marginTop: space(2), gap: space(2) }}>
            <Button title={STR.finEximusPickCsv} variant="secondary" onPress={() => void pick(setCsv)} />
            {csv ? <Muted style={breakAnywhere}>{`${STR.finEximusFile}: ${csv.name}`}</Muted> : null}
            <Button title={STR.finEximusPickIds} variant="ghost" onPress={() => void pick(setIds)} />
            {ids ? <Muted style={breakAnywhere}>{`${STR.finEximusIdsFile}: ${ids.name}`}</Muted> : null}
            <DateField label={STR.finEximusFrom} value={from} onChange={setFrom} />
            <DateField label={STR.finEximusTo} value={to} onChange={setTo} />
            <Button title={STR.finEximusRun} onPress={() => void run()} loading={busy} disabled={busy} />
          </View>
        </Card>

        {result ? (
          <>
            <Card>
              <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.finEximusSummary}</Body>
              <Muted style={breakAnywhere}>{`${result.fileName} · ${result.from} → ${result.to}`}</Muted>
              {!result.file.chainOk ? <Notice message={STR.finEximusChainBroken} tone="danger" /> : null}
              <Row label={STR.finEximusMatched} value={bnNum(result.counts.matched)} />
              <Row label={STR.finEximusMatchedImported} value={bnNum(result.counts.matchedImported)} />
              <Row label={STR.finEximusMatchedNextDay} value={bnNum(result.counts.matchedNextDay)} />
              <Row label={STR.finEximusOnlyList} value={bnNum(result.counts.eximusOnly)} />
              <Row label={STR.finEximusAppOnlyList} value={bnNum(result.counts.appOnly)} />
              <Row label={STR.finEximusAmbiguousList} value={bnNum(result.counts.ambiguous)} />
              <Row label={STR.finEximusTypoList} value={bnNum(result.counts.possibleTypos)} />
              <Row label={STR.finEximusDaysDiffer} value={bnNum(result.totals.daysDiffering)} />
              <Divider />
              <Body style={{ fontWeight: "700" }}>{STR.finEximusKnownDiff}</Body>
              <Row label={`${STR.finEximusExcluded} · ${bnNum(result.counts.excludedRows)}`} value={money(result.totals.excludedNet)} />
              <Row label={`${STR.finEximusOtherBranch} · ${bnNum(result.counts.otherBranchRows)}`} value={money(result.totals.otherBranchesNet)} />
              {Math.abs(result.openingDifference) >= 0.005 ? <Row label={STR.finEximusOpeningGap} value={money(result.openingDifference)} /> : null}
              {result.truncated ? <Muted>{STR.finEximusTruncated}</Muted> : null}
            </Card>

            <Card>
              <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.finEximusDays}</Body>
              {result.days.map((d) => (
                <View key={d.dateKey} style={{ paddingVertical: space(2) }}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), alignItems: "center" }}>
                    <Body style={{ fontWeight: "700" }}>{d.dateKey}</Body>
                    <Badge text={d.differs ? STR.finEximusDayDiffer : STR.finEximusDayAgree} tone={d.differs ? "danger" : "ok"} />
                  </View>
                  <Row label={STR.finEximusEximusNet} value={money(d.eximusNet)} />
                  <Row label={STR.finEximusAppNet} value={money(d.appNet)} />
                  <Row label={STR.finEximusNetDiff} value={money(d.netDifference)} />
                  <Row label={STR.finEximusEximusClose} value={money(d.eximusClosing)} />
                  <Row label={STR.finEximusAppClose} value={money(d.appClosing)} />
                  <Row label={STR.finEximusCloseDiff} value={money(d.closingDifference)} />
                  {Math.abs(d.excludedNet) >= 0.005 || Math.abs(d.otherBranchesNet) >= 0.005 ? (
                    <Muted style={breakAnywhere}>{`${STR.finEximusExcluded}: ${money(d.excludedNet)} · ${STR.finEximusOtherBranch}: ${money(d.otherBranchesNet)}`}</Muted>
                  ) : null}
                  <Divider />
                </View>
              ))}
            </Card>

            <Section title={STR.finEximusOnlyList} count={result.counts.eximusOnly}>
              {result.eximusOnly.map((e) => <ItemCard key={`e${e.rowNo}`} title={eximusTitle(e)} lines={eximusLines(e)} />)}
            </Section>
            <Section title={STR.finEximusAppOnlyList} count={result.counts.appOnly}>
              {result.appOnly.map((a) => <ItemCard key={`a${a.refId}${a.amount}`} title={appTitle(a)} lines={appLines(a)} />)}
            </Section>
            <Section title={STR.finEximusAmbiguousList} count={result.counts.ambiguous}>
              {result.ambiguous.map((g, i) => (
                <View key={i}>
                  {g.eximus.map((e) => <ItemCard key={`ge${e.rowNo}`} title={`Eximus · ${eximusTitle(e)}`} lines={eximusLines(e)} />)}
                  {g.app.map((a) => <ItemCard key={`ga${a.refId}${a.amount}`} title={`App · ${appTitle(a)}`} lines={appLines(a)} />)}
                  {(g.moreEximus ?? 0) + (g.moreApp ?? 0) > 0 ? <Muted>{`+${bnNum((g.moreEximus ?? 0) + (g.moreApp ?? 0))} ${STR.finEximusMore}`}</Muted> : null}
                </View>
              ))}
            </Section>
            <Section title={STR.finEximusTypoList} count={result.counts.possibleTypos}>
              {result.possibleTypos.map((t) => (
                <ItemCard key={`t${t.eximus.rowNo}`} title={`${t.eximus.dateKey} · Eximus ${money(t.eximus.amount)} ≠ App ${money(t.app.amount)}`} lines={[...eximusLines(t.eximus), ...appLines(t.app)]} />
              ))}
            </Section>

            <Card>
              {result.canRecord ? (
                can("reconciliation:create") ? (
                  <>
                    <Muted style={{ marginBottom: space(2) }}>{STR.finEximusRecordHint}</Muted>
                    <Button title={STR.finEximusRecordBtn} variant="secondary" onPress={() => void doRecord()} loading={busy} disabled={busy} />
                  </>
                ) : null
              ) : (
                <Muted>{STR.finEximusRecordOnlyCash}</Muted>
              )}
              {payload?.recorded ? (
                <View style={{ marginTop: space(2) }}>
                  <Notice message={STR.finEximusRecorded} tone="ok" />
                  <Row label={STR.finEximusRecordedWritten} value={bnNum(payload.recorded.written)} />
                  <Row label={STR.finEximusRecordedReplaced} value={bnNum(payload.recorded.replaced)} />
                  <Row label={STR.finEximusRecordedUnchanged} value={bnNum(payload.recorded.unchanged)} />
                </View>
              ) : null}
            </Card>
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
