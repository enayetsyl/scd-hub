/**
 * PrintHomeScreen (PQ-4, D-#281) — role-aware landing for the ONE print queue.
 *
 *   Office / Principal (roster:manage): three tabs matching the three buckets they
 *     track — Yet to print → Printing done → Delivered — with the actions that
 *     advance a job between them.
 *   TEACHER (tracker:write): their own requests with status, plus "New request".
 *     They may withdraw a job while it is still REQUESTED.
 *
 * A row opens its source the right way: an assembled set renders via `/pdf/set/:id`,
 * an upload streams through `GET /files/:id`, a link opens externally, a plan opens
 * in the plan viewer.
 *
 * The Office list must never go stale — a withdrawn job left on screen gets printed.
 * Three independent refresh paths keep it honest: the D-#295 SSE nudge (web), a 60s
 * poll while the queue is open, and a refetch on every focus (see below).
 */
import React, { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useFocusEffect } from "@react-navigation/native";
import { useQuery, useMutation } from "urql";
import { PRINT_COLOUR_LABELS_EN, PRINT_SIDES_LABELS_EN } from "@scd/shared";
import type { Role } from "@scd/shared";
import {
  PRINT_QUEUE_QUERY,
  MY_PRINT_REQUESTS_PAGE_QUERY,
  MARK_PRINT_REQUEST_PRINTED,
  MARK_PRINT_REQUEST_DELIVERED,
  CANCEL_PRINT_REQUEST,
  ADJUST_PRINT_COPIES,
  SET_PRINT_ENVELOPE,
  type PrintRequestT,
} from "../../graphql/printing";
import { RECON_REPORT_QUERY } from "../../graphql/operations";
import type { PrintStackParamList } from "../../navigation/types";
import { Screen, breakAnywhere, H2, Body, Muted, Card, Chip, ChipRow, Button, Badge, Loader, EmptyState, ErrorBanner, Field } from "../../components/ui";
import { DateField } from "../../components/DateField";
import { Pager } from "../../components/Pager";
import { usePageState } from "../../lib/paging";
import { STR, bnNum, classLevelLabel, hwSubjectLabel } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { isWholeClassSectionName } from "../../lib/sectionPicks";
import { openStoredFile } from "../../lib/files";
import { subscribeLiveEvents } from "../../lib/liveEvents";
import { useFileOpen } from "../../lib/useFileOpen";
import { openPrintSource } from "../../lib/printSource";
import { getItem, setItem } from "../../lib/storage";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../state/ToastContext";
import { useConfirm } from "../../state/ConfirmContext";
import { space } from "../../theme/tokens";

type Props = NativeStackScreenProps<PrintStackParamList, "PrintHome">;

/** The Office's three buckets, in the order a job moves through them. */
const BUCKETS = ["REQUESTED", "PRINTED", "DELIVERED"] as const;

/** D-#1010: the buckets the Office may view in class order — the two work tabs. The
 *  delivered history stays newest-first. */
const CLASS_SORTABLE: readonly string[] = ["REQUESTED", "PRINTED"];
type QueueSort = "ARRIVAL" | "CLASS";
/** The device remembers the Office's last choice (a per-device convenience). */
const SORT_PREF_KEY = "scd.printQueueSort";

/** D-#1010: the class + section a row files under in the by-class view — the job's own
 *  class, else the class a CLASS_PRESENT count is for (the server groups the same way). */
const classGroupOf = (r: PrintRequestT): { key: string; label: string } => {
  const level = r.classLevel ?? r.copiesClassLevel;
  if (level === null) return { key: "none", label: STR.prNoClass };
  const section = isWholeClassSectionName(r.sectionNameBn) ? "" : ` ${r.sectionNameBn}`;
  return { key: `${level}|${section}`, label: `${classLevelLabel(level)}${section}` };
};

/** D-#461: the queue pages — DELIVERED runs to hundreds of rows over a term. */
const PAGE_SIZE = 25;

/** How often the open queue re-reads itself when the SSE stream cannot carry the nudge
 *  (native, or a dropped web stream). Matches the drawer badge's long-standing cadence. */
const QUEUE_POLL_MS = 60_000;

/** Today as a `YYYY-MM-DD` key — the default day for the print-gap glance (D-#459). */
function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const bucketLabel = (s: string): string =>
  s === "REQUESTED"
    ? STR.prsRequested
    : s === "PRINTED"
      ? STR.prsPrinted
      : s === "CANCELLED"
        ? STR.prsCancelled
        : STR.prsDelivered;

const statusTone = (s: string): "ok" | "warn" | "muted" =>
  s === "DELIVERED" ? "ok" : s === "PRINTED" ? "warn" : "muted";

/** " (৪র্থ শ্রেণি বালক)" — whose present students a CLASS_PRESENT count is, naming the
 *  section when the count is narrower than the class; "" when the job names no class. */
const countedFor = (r: PrintRequestT): string =>
  r.copiesClassLevel !== null
    ? ` (${classLevelLabel(r.copiesClassLevel)}${
        isWholeClassSectionName(r.copiesSectionNameBn) ? "" : ` ${r.copiesSectionNameBn}`
      })`
    : "";

export default function PrintHomeScreen({ navigation }: Props): React.ReactElement {
  const { role, can } = useAuth();
  const toast = useToast();
  const { confirmAction } = useConfirm();
  // PM (D-#790..#801): the queue is printing:view_all, its buttons printing:process,
  // filing a request printing:create (were roster:manage / tracker:write).
  const isOffice = can("printing:view_all");
  const canProcess = can("printing:process");
  const canRequest = can("printing:create");
  const canHistory = canRequest || isOffice;
  const canPictureBank = can("worksheets:edit") && can("worksheets:create");
  const canWorksheetPlan = can("worksheets:settings") && can("worksheets:create");

  const [bucket, setBucket] = useState<string>("REQUESTED");
  // D-#461: 0-based page within the current bucket; reset whenever the bucket changes
  // (page 3 of DELIVERED is meaningless the moment you switch to REQUESTED).
  const [page, setPage] = useState(0);
  // D-#1010: arrival order stays the default; "By class" is opt-in, shared by both work tabs.
  const [sortBy, setSortBy] = useState<QueueSort>("ARRIVAL");
  useEffect(() => {
    let live = true;
    getItem(SORT_PREF_KEY)
      .then((v) => {
        if (live && v === "CLASS") setSortBy("CLASS");
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const chooseSort = (s: QueueSort): void => {
    setSortBy(s);
    setPage(0); // page 2 of one order is meaningless in the other
    void setItem(SORT_PREF_KEY, s).catch(() => undefined);
  };
  const sortApplies = CLASS_SORTABLE.includes(bucket);
  const byClass = sortApplies && sortBy === "CLASS";
  // D-#459: a same-day glance at rotation-expected assignments with no matching print
  // request — a separate view from the three status buckets, not a PrintRequest status.
  const [view, setView] = useState<"QUEUE" | "GAPS">("QUEUE");
  const [gapDate, setGapDate] = useState(todayKey());
  const [busy, setBusy] = useState(false);
  // D-#302: past requests (delivered/cancelled) fold away by default — the top of
  // "My requests" carries only the jobs still in flight.
  const [showPast, setShowPast] = useState(false);
  // D-#294: manual copy count entry for a CLASS_PRESENT job whose use-day attendance
  // is still pending — expands inline under that row's Mark-printed action.
  const [manualFor, setManualFor] = useState<string | null>(null);
  const [manualCount, setManualCount] = useState("");
  // EF-5: the exam job's inline panel — change copies (with a reason) and the envelope name + place.
  const [examPanelFor, setExamPanelFor] = useState<string | null>(null);
  const [panelCopies, setPanelCopies] = useState("");
  const [panelReason, setPanelReason] = useState("");
  const [panelEnvelope, setPanelEnvelope] = useState("");
  const [panelPlace, setPanelPlace] = useState("");

  // cache-and-network: advancing a job moves it BETWEEN buckets, so the destination
  // tab's cached list is stale the moment we act. Without this, "Mark printed" left the
  // Printing-done tab empty until a manual refresh (live-testing find).
  const [queueQ, refetchQueue] = useQuery({
    query: PRINT_QUEUE_QUERY,
    variables: { status: bucket, limit: PAGE_SIZE, offset: page * PAGE_SIZE, sort: byClass ? "CLASS" : "ARRIVAL" },
    pause: !isOffice || view !== "QUEUE",
    requestPolicy: "cache-and-network",
  });
  // D-#761: the own list is PAGED — in-flight and past each page on their own, so an old
  // request is never out of reach and the past count is the real total.
  const [minePage, setMinePage] = usePageState();
  const [pastPage, setPastPage] = usePageState();
  const [mineQ, refetchMineActive] = useQuery({
    query: MY_PRINT_REQUESTS_PAGE_QUERY,
    variables: { active: true, page: minePage, pageSize: PAGE_SIZE },
    pause: !canRequest,
    requestPolicy: "cache-and-network",
  });
  const [pastQ, refetchPast] = useQuery({
    query: MY_PRINT_REQUESTS_PAGE_QUERY,
    variables: { active: false, page: pastPage, pageSize: PAGE_SIZE },
    pause: !canRequest,
    requestPolicy: "cache-and-network",
  });
  const refetchMine = useCallback(
    (opts: { requestPolicy: "network-only" }): void => {
      refetchMineActive(opts);
      refetchPast(opts);
    },
    [refetchMineActive, refetchPast],
  );
  // D-#459: the same reconciliationReport query the Reports-hub AsPrintPending screen
  // uses, narrowed to a single day — avoids a second server code path/gate.
  const [gapsQ, refetchGaps] = useQuery({
    query: RECON_REPORT_QUERY,
    variables: { from: gapDate, to: gapDate },
    pause: !isOffice || view !== "GAPS",
    requestPolicy: "cache-and-network",
  });

  const [, markPrinted] = useMutation(MARK_PRINT_REQUEST_PRINTED);
  const [, markDelivered] = useMutation(MARK_PRINT_REQUEST_DELIVERED);
  const [, cancelRequest] = useMutation(CANCEL_PRINT_REQUEST);
  const [, adjustCopies] = useMutation(ADJUST_PRINT_COPIES);
  const [, setEnvelope] = useMutation(SET_PRINT_ENVELOPE);

  const refresh = useCallback((): void => {
    if (isOffice) refetchQueue({ requestPolicy: "network-only" });
    if (canRequest) refetchMine({ requestPolicy: "network-only" });
  }, [isOffice, canRequest, refetchQueue, refetchMine]);

  // D-#295: the Office's open queue refreshes the instant a job is filed or
  // advanced on ANY device (SSE push; web only — native relies on focus refetch).
  useEffect(() => {
    if (!isOffice) return;
    return subscribeLiveEvents(["print_queue"], () => {
      refetchQueue({ requestPolicy: "network-only" });
    });
  }, [isOffice, refetchQueue]);

  /*
   * Owner report (prod): a teacher filed a job, withdrew it, and the Office printed it
   * anyway — the withdrawn row was still sitting on their screen. The cancel DOES
   * publish its `print_queue` nudge, but `subscribeLiveEvents` is WEB ONLY (React
   * Native cannot stream a fetch body), so on the Android build this list had no
   * refresh path at all beyond mount; on web it also goes quiet whenever the stream
   * drops. The drawer BADGE has polled every 60s since D-#295 — which is why the count
   * could fall while the list it belongs to still showed the job.
   *
   * Two plain fallbacks, neither depending on the stream: the same 60s poll while the
   * queue is actually on screen, and a refetch every time the screen regains focus.
   * The server already refuses to mark a CANCELLED job printed, so this closes the
   * remaining half — the Office seeing stale paper-work before they walk to the printer.
   */
  useEffect(() => {
    if (!isOffice || view !== "QUEUE") return;
    const id = setInterval(() => refetchQueue({ requestPolicy: "network-only" }), QUEUE_POLL_MS);
    return () => clearInterval(id);
  }, [isOffice, view, refetchQueue]);

  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );

  // A set/plan PDF is RENDERED on demand and an upload streams through the server, so an
  // Open can take seconds. Without this the button looked dead and a double-tap opened
  // duplicate tabs (the BUG-014 pattern, applied here).
  const { openingId, runOpen } = useFileOpen();

  /** Open the job's SINGLE-document sources (shared with the reprint history via
   *  `openPrintSource`). Uploads get one button PER FILE (below) — opening only
   *  fileIds[0] left every other attachment unreachable (live-testing find: a teacher
   *  attached a PDF + an image and only the image could be opened). */
  async function openSource(r: PrintRequestT): Promise<void> {
    if (!(await openPrintSource(r))) toast.show(STR.prOpenPlanHint, "info");
  }

  async function run(fn: () => Promise<{ error?: unknown }>, okMsg: string): Promise<void> {
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (res.error) {
      toast.show(friendlyError(res.error as Parameters<typeof friendlyError>[0]), "danger");
      return;
    }
    toast.show(okMsg, "ok");
    refresh();
  }

  const Row = ({ r, office }: { r: PrintRequestT; office: boolean }): React.ReactElement => (
    <Card key={r.id}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
        <View style={{ flex: 1 }}>
          <Body style={{ fontWeight: "700" }}>{r.title}</Body>
          {/* D-#294: a CLASS_PRESENT job's count resolves from the USE day's attendance. */}
          {r.copiesMode === "CLASS_PRESENT" && r.status === "REQUESTED" ? (
            r.copiesPending ? (
              <Muted style={{ fontWeight: "600" }}>
                ⚠ {STR.prCopiesPending}
                {countedFor(r)}
              </Muted>
            ) : (
              <Muted>
                {bnNum(r.effectiveCopies ?? 0)} {STR.prCopiesShort} · {STR.prCopiesFromPresent}
                {countedFor(r)}
              </Muted>
            )
          ) : (
            <Muted>
              {bnNum(r.copies)} {STR.prCopiesShort}
              {r.copiesMode === "CLASS_ENROLLED" && r.copiesChanges.length === 0 ? ` · ${STR.prCopiesEnrolled}` : ""}
              {r.copiesMode === "CLASS_PRESENT" && r.copiesClassLevel !== null
                ? ` · ${STR.prCopiesFromPresent}${countedFor(r)}`
                : ""}
            </Muted>
          )}
          <Muted>
            {r.purpose}
            {/* "বালক" alone can't tell class 4 from class 5 — lead with the class. */}
            {r.classLevel !== null ? ` · ${classLevelLabel(r.classLevel)}` : ""}
            {!isWholeClassSectionName(r.sectionNameBn) ? ` · ${r.sectionNameBn}` : ""}
            {r.neededByKey ? ` · ${STR.prUseDate}: ${bnNum(r.neededByKey)}` : ""}
          </Muted>
          {/* The Office cannot start a job without knowing how to print it. */}
          <Muted>
            {r.colour === "COLOR" ? PRINT_COLOUR_LABELS_EN.COLOR : PRINT_COLOUR_LABELS_EN.BW}
            {" · "}
            {r.sides === "DOUBLE" ? PRINT_SIDES_LABELS_EN.DOUBLE : PRINT_SIDES_LABELS_EN.SINGLE}
          </Muted>
          {office && r.requesterName ? (
            <Muted>
              {STR.prRequester}: {r.requesterName}
            </Muted>
          ) : null}
          {r.copiesChanges.length > 0 ? (
            <Muted>
              {r.copiesChanges.map((c) => `${STR.prCopiesWas} ${bnNum(c.from)} → ${bnNum(c.to)}: ${c.reason}`).join("\n")}
            </Muted>
          ) : null}
          {r.envelopeName || r.storageLocation ? (
            <Muted>
              {r.envelopeName ? `${STR.prEnvelopeName}: ${r.envelopeName}` : ""}
              {r.envelopeName && r.storageLocation ? " · " : ""}
              {r.storageLocation ? `${STR.prStorageLocation}: ${r.storageLocation}` : ""}
            </Muted>
          ) : null}
          {r.examPaperStale ? <Muted style={{ fontWeight: "600" }}>{STR.prExamPaperStale}</Muted> : null}
          {r.notes ? <Muted>{r.notes}</Muted> : null}
        </View>
        <Badge text={bucketLabel(r.status)} tone={statusTone(r.status)} />
      </View>

      {/* An UPLOAD job can carry up to 5 files — the Office must be able to open EVERY
          one, so each gets its own named button. */}
      {r.sourceType === "UPLOAD" ? (
        <View style={{ gap: space(1), marginTop: space(2) }}>
          {r.files.map((f) => (
            <View
              key={f.id}
              style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}
            >
              <Muted style={[{ flex: 1, minWidth: 0 }, breakAnywhere]}>📄 {f.name}</Muted>
              <Button
                title={STR.prOpen}
                variant="secondary"
                loading={openingId === f.id}
                disabled={!!openingId}
                onPress={() => runOpen(f.id, () => openStoredFile(f.id))}
              />
            </View>
          ))}
        </View>
      ) : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
        {r.sourceType !== "UPLOAD" ? (
          <Button
            title={STR.prOpen}
            variant="secondary"
            loading={openingId === r.id}
            disabled={!!openingId}
            onPress={() => runOpen(r.id, () => openSource(r))}
          />
        ) : null}

        {office && canProcess && r.status === "REQUESTED" ? (
          <Button
            title={STR.prMarkPrinted}
            onPress={() => {
              // D-#294: no live count yet → collect a manual count inline instead.
              if (r.copiesMode === "CLASS_PRESENT" && r.copiesPending) {
                setManualCount("");
                setManualFor(manualFor === r.id ? null : r.id);
                return;
              }
              void run(() => markPrinted({ id: r.id }), STR.prPrintedOk);
            }}
            disabled={busy}
          />
        ) : null}
        {office && canProcess && r.sourceType === "EXAM_PAPER" && r.status !== "CANCELLED" ? (
          <Button
            title={STR.prEnvelopeOpen}
            variant="secondary"
            disabled={busy}
            onPress={() => {
              if (examPanelFor === r.id) {
                setExamPanelFor(null);
                return;
              }
              setPanelCopies(String(r.copies));
              setPanelReason("");
              setPanelEnvelope(r.envelopeName ?? "");
              setPanelPlace(r.storageLocation ?? "");
              setExamPanelFor(r.id);
            }}
          />
        ) : null}
        {office && canProcess && r.status === "PRINTED" ? (
          <Button
            title={STR.prMarkDelivered}
            onPress={() => run(() => markDelivered({ id: r.id }), STR.prDeliveredOk)}
            disabled={busy}
          />
        ) : null}
        {/* A PRINTED job cannot be cancelled — the paper already exists. */}
        {r.status === "REQUESTED" && (!office || canProcess) ? (
          <Button
            title={STR.prCancel}
            variant="danger"
            disabled={busy}
            onPress={async () => {
              // D-#628: cancelling a CLASS-TEST job mirrors onto the exam and retires it,
              // taking mark entry away from the teacher. The confirm must say so — a
              // generic "are you sure" cost three ISLAM exams on 2026-08-30, cleared from
              // the queue days AFTER they had been sat.
              const ok = await confirmAction(
                r.classTestId
                  ? {
                      title: STR.prCancelCtConfirmTitle,
                      message: STR.prCancelCtConfirmBody,
                      confirmLabel: STR.prCancel,
                    }
                  : {
                      title: STR.prCancelConfirmTitle,
                      message: STR.prCancelConfirmBody,
                      confirmLabel: STR.prCancel,
                    },
              );
              if (!ok) return;
              await run(() => cancelRequest({ id: r.id }), STR.prCancelledOk);
            }}
          />
        ) : null}
      </View>

      {/* EF-5: exam job — change copies (reason required) and record the envelope + where it is kept. */}
      {office && canProcess && examPanelFor === r.id && r.sourceType === "EXAM_PAPER" ? (
        <View style={{ marginTop: space(2), gap: space(2) }}>
          {r.status === "REQUESTED" ? (
            <>
              <Field label={STR.prNewCopies} value={panelCopies} onChangeText={setPanelCopies} keyboardType="number-pad" />
              <Field label={STR.prChangeReason} value={panelReason} onChangeText={setPanelReason} />
              <Button
                title={STR.prChangeSave}
                disabled={
                  busy ||
                  !panelReason.trim() ||
                  !Number.isInteger(Number(panelCopies)) ||
                  Number(panelCopies) < 1 ||
                  Number(panelCopies) === r.copies
                }
                onPress={() =>
                  run(
                    () => adjustCopies({ id: r.id, copies: Number(panelCopies), reason: panelReason.trim() }),
                    STR.prCopiesChangedOk,
                  )
                }
              />
            </>
          ) : null}
          <Field label={STR.prEnvelopeName} value={panelEnvelope} onChangeText={setPanelEnvelope} />
          <Field label={STR.prStorageLocation} value={panelPlace} onChangeText={setPanelPlace} />
          <Button
            title={STR.prEnvelopeSave}
            disabled={busy}
            onPress={() =>
              run(
                () => setEnvelope({ id: r.id, envelopeName: panelEnvelope.trim(), storageLocation: panelPlace.trim() }),
                STR.prEnvelopeSavedOk,
              )
            }
          />
        </View>
      ) : null}

      {/* D-#294: manual count for a pending CLASS_PRESENT job — attendance for the
          use day isn't in yet, so the Office types the number it printed. */}
      {office && canProcess && manualFor === r.id && r.status === "REQUESTED" ? (
        <View style={{ marginTop: space(2) }}>
          <Field
            label={STR.prManualCount}
            value={manualCount}
            onChangeText={setManualCount}
            keyboardType="number-pad"
          />
          <Button
            title={STR.prMarkPrinted}
            disabled={busy || !Number.isInteger(Number(manualCount)) || Number(manualCount) < 1}
            onPress={async () => {
              await run(
                () => markPrinted({ id: r.id, copies: Number(manualCount) }),
                STR.prPrintedOk,
              );
              setManualFor(null);
            }}
          />
        </View>
      ) : null}
    </Card>
  );

  const queue = queueQ.data?.printQueue?.items ?? [];
  const queueTotal = queueQ.data?.printQueue?.total ?? 0;
  const queueHasMore = queueQ.data?.printQueue?.hasMore ?? false;
  // D-#461: the 1-based range this page covers, for the "১–২৫ / ৩৪১" pager label.
  const pageFrom = queueTotal === 0 ? 0 : page * PAGE_SIZE + 1;
  const pageTo = page * PAGE_SIZE + queue.length;
  // D-#302: in-flight jobs on top; delivered/cancelled behind the fold. D-#761: each is
  // one server page; the totals are the real counts.
  const mineActive = mineQ.data?.myPrintRequestsPage?.rows ?? [];
  const mineActiveTotal = mineQ.data?.myPrintRequestsPage?.total ?? 0;
  const minePast = pastQ.data?.myPrintRequestsPage?.rows ?? [];
  const minePastTotal = pastQ.data?.myPrintRequestsPage?.total ?? 0;
  const mineTotal = mineActiveTotal + minePastTotal;

  return (
    <Screen scroll>
      {canRequest ? (
        <Button title={`➕ ${STR.prNew}`} onPress={() => navigation.navigate("NewPrintRequest")} />
      ) : null}
      {/* D-#362: before filing a new request, check whether it was printed before —
          a reprint reuses the earlier job's file instead of sending it again. */}
      {/* D-#744: Nursery/KG papers generated in final-exam style — teacher or Office. */}
      {can("worksheets:create") ? (
        <Button
          title={`📝 ${STR.wsOpen}`}
          variant="secondary"
          onPress={() => navigation.navigate("WorksheetGenerate")}
        />
      ) : null}
      {/* Owner rule (2026-10-25): each link shows only when its screen opens — the
          picture bank and the plan both load on worksheets:create as well. */}
      {canPictureBank || canWorksheetPlan ? (
        <View style={{ flexDirection: "row", gap: space(2), flexWrap: "wrap" }}>
          {canPictureBank ? (
            <Button title={`🖼 ${STR.wsBank}`} variant="ghost" onPress={() => navigation.navigate("PictureBank")} />
          ) : null}
          {canWorksheetPlan ? (
            <Button title={`📋 ${STR.wsPlan}`} variant="ghost" onPress={() => navigation.navigate("WorksheetPlan")} />
          ) : null}
        </View>
      ) : null}
      {canHistory ? (
        <>
          <Button
            title={`🗂 ${STR.prHistory}`}
            variant="secondary"
            onPress={() => navigation.navigate("PrintHistory")}
          />
          <Muted style={{ marginBottom: space(2) }}>{STR.prHistoryHint}</Muted>
        </>
      ) : null}

      {isOffice ? (
        <>
          <H2>{STR.prQueueTitle}</H2>
          <ChipRow>
            {BUCKETS.map((b) => (
              <Chip
                key={b}
                label={bucketLabel(b)}
                selected={view === "QUEUE" && bucket === b}
                onPress={() => {
                  setView("QUEUE");
                  setBucket(b);
                  setPage(0); // D-#461: a page index never carries across buckets
                }}
              />
            ))}
            <Chip label={STR.prsNotSubmitted} selected={view === "GAPS"} onPress={() => setView("GAPS")} />
          </ChipRow>
          {/* D-#1010: the work tabs can be viewed Nursery → KG → Class 1…5 instead. */}
          {view === "QUEUE" && sortApplies ? (
            <ChipRow>
              <Chip
                label={`↓ ${STR.prSortArrival}`}
                selected={sortBy === "ARRIVAL"}
                onPress={() => chooseSort("ARRIVAL")}
              />
              <Chip
                label={`↓ ${STR.prSortClass}`}
                selected={sortBy === "CLASS"}
                onPress={() => chooseSort("CLASS")}
              />
            </ChipRow>
          ) : null}
          {view === "QUEUE" ? (
            queueQ.error ? (
              <ErrorBanner message={friendlyError(queueQ.error)} onRetry={() => refetchQueue({ requestPolicy: "network-only" })} />
            ) : queueQ.fetching && queue.length === 0 ? (
              <Loader label={STR.loading} />
            ) : queue.length === 0 ? (
              <EmptyState message={STR.prNoJobs} />
            ) : (
              <>
                {queue.map((r, i) => {
                  // D-#1010: in class order, each class/section group gets a heading so
                  // the Office can find a class at a glance.
                  const g = byClass ? classGroupOf(r) : null;
                  const showHead = g !== null && (i === 0 || classGroupOf(queue[i - 1]).key !== g.key);
                  return (
                    <React.Fragment key={r.id}>
                      {showHead ? (
                        <Body style={{ fontWeight: "700", marginTop: i === 0 ? 0 : space(2) }}>{g!.label}</Body>
                      ) : null}
                      <Row r={r} office />
                    </React.Fragment>
                  );
                })}
                {/* D-#461: the pager — shown once the bucket outgrows a single page. */}
                {queueTotal > PAGE_SIZE ? (
                  <View
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginVertical: space(2),
                    }}
                  >
                    <Muted>{`${bnNum(pageFrom)}–${bnNum(pageTo)} / ${bnNum(queueTotal)}`}</Muted>
                    <View style={{ flexDirection: "row", gap: space(2) }}>
                      <Button
                        title={STR.pagePrev}
                        variant="secondary"
                        onPress={() => setPage((p) => Math.max(0, p - 1))}
                        disabled={page === 0}
                      />
                      <Button
                        title={STR.pageNext}
                        variant="secondary"
                        onPress={() => setPage((p) => p + 1)}
                        disabled={!queueHasMore}
                      />
                    </View>
                  </View>
                ) : null}
              </>
            )
          ) : (
            <>
              <DateField label={STR.prUseDate} value={gapDate} onChange={setGapDate} />
              {gapsQ.error ? (
                <ErrorBanner message={friendlyError(gapsQ.error)} onRetry={() => refetchGaps({ requestPolicy: "network-only" })} />
              ) : gapsQ.fetching && !gapsQ.data ? (
                <Loader label={STR.loading} />
              ) : (gapsQ.data?.reconciliationReport?.asNotPrinted?.length ?? 0) === 0 ? (
                <EmptyState message={STR.prsNotSubmittedEmpty} />
              ) : (
                (gapsQ.data?.reconciliationReport?.asNotPrinted ?? []).map((m) => (
                  <Card key={`${m.sectionId}|${m.subject}`}>
                    <Body style={{ fontWeight: "600" }}>
                      {classLevelLabel(m.classLevel)}
                      {m.sectionNameBn ? ` — ${m.sectionNameBn}` : ""}
                      {` · ${hwSubjectLabel(m.subject)}`}
                    </Body>
                    <Muted>
                      {STR.rrConfirmer}: {m.teacherName ?? STR.rrNoConfirmer}
                    </Muted>
                  </Card>
                ))
              )}
            </>
          )}
        </>
      ) : null}

      {canRequest ? (
        <>
          <View style={{ marginTop: space(4) }}>
            <H2>{STR.prMyRequests}</H2>
          </View>
          {mineQ.error || pastQ.error ? (
            <ErrorBanner
              message={friendlyError((mineQ.error ?? pastQ.error)!)}
              onRetry={() => refetchMine({ requestPolicy: "network-only" })}
            />
          ) : (mineQ.fetching || pastQ.fetching) && mineTotal === 0 ? (
            <Loader label={STR.loading} />
          ) : mineTotal === 0 ? (
            <EmptyState message={STR.prNoJobs} />
          ) : (
            <>
              {mineActiveTotal === 0 ? (
                <EmptyState message={STR.prNoJobs} />
              ) : (
                mineActive.map((r) => <Row key={r.id} r={r} office={false} />)
              )}
              <Pager page={minePage} pageSize={PAGE_SIZE} total={mineActiveTotal} onPage={setMinePage} />
              {/* D-#302: delivered/cancelled history folds behind one toggle. */}
              {minePastTotal > 0 ? (
                <>
                  <Button
                    title={`${showPast ? "▾" : "▸"} ${STR.prPastRequests} (${bnNum(minePastTotal)})`}
                    variant="secondary"
                    onPress={() => setShowPast((v) => !v)}
                  />
                  {showPast ? minePast.map((r) => <Row key={r.id} r={r} office={false} />) : null}
                  {showPast ? (
                    <Pager page={pastPage} pageSize={PAGE_SIZE} total={minePastTotal} onPage={setPastPage} />
                  ) : null}
                </>
              ) : null}
            </>
          )}
        </>
      ) : null}

      {!isOffice && !canRequest ? <EmptyState message={STR.empty} /> : null}
      <View style={{ height: space(4) }} />
    </Screen>
  );
}
