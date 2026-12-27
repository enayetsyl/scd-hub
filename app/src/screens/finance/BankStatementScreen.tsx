/**
 * BankStatementScreen (finance adoption S2) — the bank's own statement inside the app.
 * Upload the bank's export (.xlsx / .csv) → a dry-run summary → apply; lines of a month
 * are listed UNMATCHED FIRST; tap a line to match it to a BANK posting, note who the deposit
 * came from + the Eximus receipt no, or ignore it. View = reconciliation:view; upload /
 * match = reconciliation:create (re-gated server-side).
 */
import React, { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { useQuery, useMutation } from "urql";
import {
  BANK_STATEMENT_LINES_PAGE_QUERY,
  BANK_STATEMENT_SUMMARY_QUERY,
  BANK_STATEMENT_CANDIDATES_QUERY,
  PREVIEW_BANK_STATEMENT_IMPORT,
  IMPORT_BANK_STATEMENT,
  AUTO_MATCH_BANK_STATEMENT,
  SET_BANK_STATEMENT_MATCH,
  UPDATE_BANK_STATEMENT_LINE,
  IGNORE_BANK_STATEMENT_LINE,
  BANK_STATEMENT_PENDING_UPLOADS_QUERY,
  BANK_STATEMENT_PENDING_NOTES_QUERY,
  type BankStatementPendingT,
  type BankStatementLineT,
  type BankStatementPreviewT,
  type BankMatchStatusT,
} from "../../graphql/bankStatement";
import { Screen, Card, Body, Muted, Button, Field, Row, Notice, Divider, Loader, ErrorBanner, Badge, Chip, ChipRow } from "../../components/ui";
import { UploadDropZone } from "../../components/UploadDropZone";
import { Pager } from "../../components/Pager";
import { usePageState, PAGE_SIZE } from "../../lib/paging";
import { dateKey } from "../../lib/dates";
import { STR, isoDateLabel, money } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme/tokens";
import { useAuth } from "../../auth/AuthContext";

/** Binary bytes → base64 without Node Buffer / web btoa (cross-platform). */
function bytesToBase64(bytes: Uint8Array): string {
  const ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += ABC[a >> 2] + ABC[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? ABC[((b & 15) << 2) | (c >> 6)] : "=";
    out += i + 2 < bytes.length ? ABC[c & 63] : "=";
  }
  return out;
}
import { useApprovalAsk } from "./ApprovalAsk";
import { bankLineAmounts } from "./StatementRequestLines";

const STATUS_LABEL: Record<BankMatchStatusT, () => string> = {
  UNMATCHED: () => STR.finBankStmtUnmatched,
  AUTO: () => STR.finBankStmtAuto,
  MANUAL: () => STR.finBankStmtManual,
  IGNORED: () => STR.finBankStmtIgnored,
  ONLINE: () => STR.finBankStmtOnline,
};
const STATUS_TONE: Record<BankMatchStatusT, "danger" | "ok" | "info" | "muted"> = {
  UNMATCHED: "danger",
  AUTO: "ok",
  MANUAL: "info",
  IGNORED: "muted",
  ONLINE: "info",
};

export default function BankStatementScreen(): React.ReactElement {
  const { can, role } = useAuth();
  const canWrite = can("reconciliation:create");
  // Only the Principal's upload is applied at once; everybody else's waits (the server enforces it).
  const isPrincipal = role === "PRINCIPAL";

  const [month, setMonth] = useState(() => dateKey().slice(0, 7));
  const [status, setStatus] = useState<BankMatchStatusT | "">("");
  const [page, setPage] = usePageState(`${month}|${status}`);
  const monthOk = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);

  const [linesQ, refetchLines] = useQuery({
    query: BANK_STATEMENT_LINES_PAGE_QUERY,
    variables: { month, status: status || null, page, pageSize: PAGE_SIZE },
    pause: !monthOk,
    requestPolicy: "cache-and-network",
  });
  const [summaryQ, refetchSummary] = useQuery({
    query: BANK_STATEMENT_SUMMARY_QUERY,
    variables: { month },
    pause: !monthOk,
    requestPolicy: "cache-and-network",
  });
  const lines = linesQ.data?.bankStatementLinesPage?.rows ?? [];
  const summary = summaryQ.data?.bankStatementSummary;
  const [uploadsQ, refetchUploads] = useQuery({
    query: BANK_STATEMENT_PENDING_UPLOADS_QUERY,
    variables: { page: 1, pageSize: PAGE_SIZE },
    requestPolicy: "cache-and-network",
  });
  const waiting = uploadsQ.data?.bankStatementPendingUploadsPage;
  const lineIds = lines.map((l) => l.id);
  const [notesQ, refetchNotes] = useQuery({
    query: BANK_STATEMENT_PENDING_NOTES_QUERY,
    variables: { lineIds },
    pause: lineIds.length === 0,
    requestPolicy: "cache-and-network",
  });
  const notesWaiting = new Map((notesQ.data?.bankStatementPendingNotes ?? []).map((p) => [p.targetId, p]));

  const [, runPreview] = useMutation(PREVIEW_BANK_STATEMENT_IMPORT);
  const [, runImport] = useMutation(IMPORT_BANK_STATEMENT);
  const [, runAuto] = useMutation(AUTO_MATCH_BANK_STATEMENT);

  const [fileBase64, setFileBase64] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<BankStatementPreviewT | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const askUpload = useApprovalAsk(() => {
    setFileBase64(null);
    setPreview(null);
    setFileName("");
    refetchUploads({ requestPolicy: "network-only" });
  });

  function reload(): void {
    refetchNotes({ requestPolicy: "network-only" });
    refetchLines({ requestPolicy: "network-only" });
    refetchSummary({ requestPolicy: "network-only" });
  }

  async function stage(name: string, b64: string): Promise<void> {
    setError(null);
    setOk(null);
    setPreview(null);
    setFileName(name);
    setFileBase64(b64);
    setBusy(true);
    const res = await runPreview({ fileBase64: b64, filename: name });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setPreview(res.data?.previewBankStatementImport ?? null);
  }

  async function pickFile(): Promise<void> {
    try {
      const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, type: "*/*" });
      if (res.canceled || !res.assets?.[0]) return;
      const bytes = new Uint8Array(await (await fetch(res.assets[0].uri)).arrayBuffer());
      await stage(res.assets[0].name, bytesToBase64(bytes));
    } catch {
      setError(STR.errGeneric);
    }
  }

  async function onDrop(files: File[]): Promise<void> {
    try {
      const f = files[0];
      await stage(f.name, bytesToBase64(new Uint8Array(await f.arrayBuffer())));
    } catch {
      setError(STR.errGeneric);
    }
  }

  async function onImport(): Promise<void> {
    if (!fileBase64) return;
    if (!isPrincipal) return askUpload.open("BANK_STATEMENT_IMPORT", { fileBase64, filename: fileName });
    setBusy(true);
    setError(null);
    const res = await runImport({ fileBase64, filename: fileName });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    const r = res.data?.importBankStatement;
    setOk(`${STR.finBankStmtDone}: ${r?.inserted ?? 0} · ${STR.finBankStmtAuto}: ${r?.autoMatched ?? 0}`);
    setFileBase64(null);
    setPreview(null);
    reload();
  }

  async function onAutoRun(): Promise<void> {
    setBusy(true);
    setError(null);
    const res = await runAuto({ month });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setOk(`${STR.finBankStmtAutoDone} ${res.data?.autoMatchBankStatement ?? 0}`);
    reload();
  }

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4) }} keyboardShouldPersistTaps="handled">
        {ok ? <Notice message={ok} tone="ok" /> : null}
        {error ? <Notice message={error} tone="danger" /> : null}

        {canWrite ? (
          <Card>
            <UploadDropZone onFiles={onDrop} disabled={busy}>
              <Button title={STR.finBankStmtUpload} variant="secondary" onPress={pickFile} disabled={busy} />
            </UploadDropZone>
            {fileName ? <Muted style={{ marginTop: space(2) }}>{fileName}</Muted> : null}
            {preview ? (
              <View style={{ marginTop: space(2) }}>
                <Body style={{ fontWeight: "700" }}>{STR.finBankStmtPreviewTitle}</Body>
                <Row label={`${STR.finDate}`} value={`${preview.fromDate ?? ""} → ${preview.toDate ?? ""}`} />
                {preview.openingBalance != null ? <Row label={STR.finBankStmtOpening} value={money(preview.openingBalance)} /> : null}
                <Row label={STR.finBankStmtNew} value={String(preview.newRows)} />
                <Row label={STR.finBankStmtDup} value={String(preview.duplicateRows)} />
                <Row label={STR.finBankStmtWouldMatch} value={String(preview.wouldAutoMatch)} />
                <Row label={STR.finBankStmtDebit} value={money(preview.totalDebit)} />
                <Row label={STR.finBankStmtCredit} value={money(preview.totalCredit)} />
                <Button title={isPrincipal ? STR.finBankStmtImport : STR.finSendForApproval} onPress={onImport} loading={busy} disabled={busy || preview.newRows === 0} />
              </View>
            ) : null}
          </Card>
        ) : null}

        {waiting && waiting.total > 0 ? (
          <Card>
            <Body style={{ fontWeight: "700" }}>{`${STR.finBankStmtPendingTitle} (${waiting.total})`}</Body>
            {waiting.rows.map((p) => (
              <View key={p.requestId} style={{ marginTop: space(2) }}>
                <Body>{p.filename ?? ""}</Body>
                <Muted>{pendingBy(p)}</Muted>
              </View>
            ))}
          </Card>
        ) : null}

        <Card>
          <Field label={STR.finBankStmtMonth} value={month} onChangeText={setMonth} autoCapitalize="none" />
          <ChipRow>
            <Chip label={STR.finBankStmtFilterAll} selected={status === ""} onPress={() => setStatus("")} />
            {(Object.keys(STATUS_LABEL) as BankMatchStatusT[]).map((s) => (
              <Chip key={s} label={STATUS_LABEL[s]()} selected={status === s} onPress={() => setStatus(s)} />
            ))}
          </ChipRow>
          {summary ? (
            <View style={{ marginTop: space(2) }}>
              <Row label={STR.finBankStmtUnmatched} value={String(summary.unmatched)} />
              <Row label={`${STR.finBankStmtAuto} / ${STR.finBankStmtManual}`} value={`${summary.auto} / ${summary.manual}`} />
              <Row label={STR.finBankStmtCredit} value={money(summary.totalCredit)} />
              <Row label={STR.finBankStmtDebit} value={money(summary.totalDebit)} />
            </View>
          ) : null}
          {canWrite ? <Button title={STR.finBankStmtAutoRun} variant="ghost" onPress={onAutoRun} disabled={busy || !monthOk} /> : null}
          <Muted style={{ marginTop: space(2) }}>{STR.finBankStmtReconHint}</Muted>
        </Card>

        {linesQ.fetching && lines.length === 0 ? (
          <Loader label={STR.loading} />
        ) : linesQ.error ? (
          <ErrorBanner message={friendlyError(linesQ.error)} onRetry={reload} />
        ) : lines.length === 0 ? (
          <Muted>{STR.finNone}</Muted>
        ) : (
          lines.map((l) => (
            <LineCard
              key={l.id}
              line={l}
              canWrite={canWrite}
              isPrincipal={isPrincipal}
              pending={notesWaiting.get(l.id) ?? null}
              open={openId === l.id}
              onToggle={() => setOpenId(openId === l.id ? null : l.id)}
              onChanged={reload}
              onError={setError}
            />
          ))
        )}
        <Pager page={page} pageSize={PAGE_SIZE} total={linesQ.data?.bankStatementLinesPage?.total ?? 0} onPage={setPage} />
      </ScrollView>
      {askUpload.card}
    </Screen>
  );
}

/** "Waiting for the Principal · who · when". */
const pendingBy = (p: BankStatementPendingT): string =>
  [STR.finUndoWaiting, p.requestedByName, isoDateLabel(p.createdAt)].filter(Boolean).join(" · ");

function LineCard({
  line,
  canWrite,
  isPrincipal,
  pending,
  open,
  onToggle,
  onChanged,
  onError,
}: {
  line: BankStatementLineT;
  canWrite: boolean;
  isPrincipal: boolean;
  pending: BankStatementPendingT | null;
  open: boolean;
  onToggle: () => void;
  onChanged: () => void;
  onError: (m: string | null) => void;
}): React.ReactElement {
  const [claimedBy, setClaimedBy] = useState(line.claimedBy ?? "");
  const [eximusNo, setEximusNo] = useState(line.eximusReceiptNo ?? "");
  const [note, setNote] = useState(line.note ?? "");
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string[]>(line.matchedPostingIds);
  const [, setMatch] = useMutation(SET_BANK_STATEMENT_MATCH);
  const [, updateLine] = useMutation(UPDATE_BANK_STATEMENT_LINE);
  const [, ignoreLine] = useMutation(IGNORE_BANK_STATEMENT_LINE);
  // After a request is sent the fields show what is really saved again.
  const showSaved = (): void => {
    setClaimedBy(line.claimedBy ?? "");
    setEximusNo(line.eximusReceiptNo ?? "");
    setNote(line.note ?? "");
  };
  useEffect(showSaved, [line.claimedBy, line.eximusReceiptNo, line.note]);
  const ask = useApprovalAsk(() => {
    showSaved();
    onChanged();
  });
  // Only what was edited is sent: a field somebody else filled meanwhile is not cleared by this save.
  const edited: { claimedBy?: string; eximusReceiptNo?: string; note?: string } = {};
  if (claimedBy.trim() !== (line.claimedBy ?? "")) edited.claimedBy = claimedBy;
  if (eximusNo.trim() !== (line.eximusReceiptNo ?? "")) edited.eximusReceiptNo = eximusNo;
  if (note.trim() !== (line.note ?? "")) edited.note = note;
  // Changing or clearing a filled claimant or receipt no is the Principal's (the server enforces it).
  const needsApproval =
    !isPrincipal && ((edited.claimedBy !== undefined && !!line.claimedBy) || (edited.eximusReceiptNo !== undefined && !!line.eximusReceiptNo));
  const saveNotes = (): void => {
    const change = { lineId: line.id, ...edited };
    if (needsApproval) return ask.open("BANK_LINE_NOTES", change);
    void run(updateLine(change), { kind: "BANK_LINE_NOTES", payload: change });
  };
  const [candQ] = useQuery({
    query: BANK_STATEMENT_CANDIDATES_QUERY,
    variables: { lineId: line.id },
    pause: !open || line.matchStatus === "IGNORED",
    requestPolicy: "network-only",
  });
  const candidates = candQ.data?.bankStatementCandidates ?? [];

  async function run<T extends { error?: unknown }>(p: Promise<T>, change?: { kind: string; payload: object }): Promise<void> {
    setBusy(true);
    onError(null);
    const res = await p;
    setBusy(false);
    if (res.error) {
      if (change && ask.intercept(res.error as Parameters<typeof ask.intercept>[0], change.kind, change.payload)) return;
      return onError(friendlyError(res.error as Parameters<typeof friendlyError>[0]));
    }
    onChanged();
  }

  const amount = bankLineAmounts(line);

  return (
    <>
      <Card onPress={onToggle}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), alignItems: "center" }}>
          <Badge text={STATUS_LABEL[line.matchStatus]()} tone={STATUS_TONE[line.matchStatus]} />
          <Body style={{ fontWeight: "700" }}>{amount}</Body>
          <Muted>{line.txnDate.slice(0, 10)}</Muted>
        </View>
        <Body>{line.particulars}</Body>
        {line.claimedBy ? <Muted>{`${STR.finBankStmtClaimedBy}: ${line.claimedBy}`}</Muted> : null}
        {line.matchedPostingIds.length > 0 ? <Muted>{`${line.matchedPostingIds.length} ${STR.finBankStmtMatched}`}</Muted> : null}
        <Muted>{`${STR.finBankStmtBalance}: ${money(line.balance)}`}</Muted>
        {pending ? <Muted>{`${STR.finBankStmtNotesPending} · ${pendingBy(pending)}`}</Muted> : null}

        {open && canWrite ? (
          <View style={{ marginTop: space(2) }}>
            <Divider />
            <Field label={STR.finBankStmtClaimedBy} value={claimedBy} onChangeText={setClaimedBy} />
            <Field label={STR.finBankStmtEximusNo} value={eximusNo} onChangeText={setEximusNo} />
            <Field label={STR.finNote} value={note} onChangeText={setNote} multiline />
            <Button
              title={needsApproval ? STR.finSendForApproval : STR.finBankStmtSaveNotes}
              variant="secondary"
              disabled={busy || Object.keys(edited).length === 0 || (needsApproval && !!pending)}
              onPress={saveNotes}
            />
            {line.matchStatus !== "IGNORED" ? (
              <View style={{ marginTop: space(2) }}>
                <Body style={{ fontWeight: "700" }}>{STR.finBankStmtCandidates}</Body>
                {candQ.fetching ? <Loader label={STR.loading} /> : null}
                {!candQ.fetching && candidates.length === 0 ? <Muted>{STR.finBankStmtNoCandidates}</Muted> : null}
                <ChipRow>
                  {candidates.map((c) => (
                    <Chip
                      key={c.id}
                      label={`${c.date.slice(0, 10)} · ${money(Math.abs(c.amount))}${c.voucherNo ? ` · ${c.voucherNo}` : ""}${c.note ? ` · ${c.note}` : ""}`}
                      selected={picked.includes(c.id)}
                      onPress={() => setPicked(picked.includes(c.id) ? picked.filter((x) => x !== c.id) : [...picked, c.id])}
                    />
                  ))}
                </ChipRow>
                {picked.length > 0 ? (
                  <Button
                    title={STR.finBankStmtSaveMatch}
                    disabled={busy}
                    onPress={() => run(setMatch({ lineId: line.id, postingIds: picked }), { kind: "BANK_MATCH_CHANGE", payload: { lineId: line.id, postingIds: picked } })}
                  />
                ) : null}
                {line.matchedPostingIds.length > 0 ? (
                  <Button title={STR.finBankStmtClearMatch} variant="ghost" disabled={busy} onPress={() => run(setMatch({ lineId: line.id, postingIds: [] }), { kind: "BANK_MATCH_CHANGE", payload: { lineId: line.id, postingIds: [] } })} />
                ) : null}
              </View>
            ) : null}
            <Button
              title={line.matchStatus === "IGNORED" ? STR.finBankStmtUnignore : STR.finBankStmtIgnore}
              variant="ghost"
              disabled={busy}
              onPress={() => run(ignoreLine({ lineId: line.id, ignored: line.matchStatus !== "IGNORED" }), { kind: "BANK_LINE_IGNORE", payload: { lineId: line.id } })}
            />
          </View>
        ) : null}
      </Card>
      {/* Outside the card: a tap in the sheet must not fold the line and take the sheet with it. */}
      {ask.card}
    </>
  );
}
