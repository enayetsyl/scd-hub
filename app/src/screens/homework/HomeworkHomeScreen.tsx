/**
 * HomeworkHomeScreen (§8.1/§8.3) — the per-class daily homework dashboard.
 *
 * Class buttons (the teacher's assigned classes; Principal/Office see all) each carry a
 * cumulative badge (pending-checking count; red when chases are open) so a teacher sees
 * where the work is at a glance. Tapping a class loads that class+date's detail inline —
 * if the class has one accessible section it auto-selects; with several, a section row
 * appears. The selection flows through SectionContext so Declare/Reconcile/Records/
 * Checking keep working unchanged. The date is a real calendar (DateField, web + phone).
 */
import React, { useMemo, useState, useRef, useCallback } from "react";
import { View, ScrollView, Pressable } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useFocusEffect } from "@react-navigation/native";
import { useMutation, useQuery } from "urql";
import { HW_DAILY_CEILING_MIN } from "@scd/shared";
import {
  HOMEWORK_DAY_TALLY,
  HOMEWORK_SUMMARY,
  HOMEWORK_CLASS_OVERVIEW,
  DELETE_HOMEWORK_ITEM,
  VOID_HOMEWORK_ITEM,
  type HwClassRefInput,
} from "../../graphql/operations";
import type { HomeworkStackParamList } from "../../navigation/types";
import {
  Screen,
  Body,
  Muted,
  Card,
  Badge,
  Button,
  Loader,
  EmptyState,
  ErrorBanner,
} from "../../components/ui";
import { DateField } from "../../components/DateField";
import {
  ClassSectionDashboard,
  useAccessibleClasses,
  type ClassBadge,
} from "../../components/ClassSectionDashboard";
import { STR, bnNum, hwSubjectLabel } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { useAuth } from "../../auth/AuthContext";
import { useConfirm } from "../../state/ConfirmContext";
import { useToast } from "../../state/ToastContext";
import { useSectionContext } from "../../state/SectionContext";
import { space, useColors } from "../../theme";
import { dateKey } from "../../lib/dates";

type Props = NativeStackScreenProps<HomeworkStackParamList, "HomeworkHome">;

const today = (): string => dateKey();

export default function HomeworkHomeScreen({ navigation }: Props): React.ReactElement {
  const colors = useColors();
  const { user, can } = useAuth();
  // D-#741: `homework:delete` (Principal/Office by default) may remove a never-issued
  // item even once the day is closed.
  const canVoid = can("homework:delete");
  const { selection } = useSectionContext();

  const [date, setDate] = useState(today());
  const [summaryOpen, setSummaryOpen] = useState(false);
  // Owner 2026-08-11: the chase list folds, CLOSED by default — it runs to dozens of
  // rows and buried everything below it.
  const [chaseOpen, setChaseOpen] = useState(false);

  // The caller's accessible classes — the shared UX-5 hook (also feeds the badge refs).
  const accessible = useAccessibleClasses({ viewAll: "homework:view_all" });
  const { myClasses } = accessible;

  // D-#770: one ref per accessible SECTION, one row back per section. A class-keyed
  // fold pooled a split class's বালক and বালিকা (one badge, and over-ceiling days that
  // added both halves' minutes); the class button now sums its own sections' rows.
  const refs = useMemo<HwClassRefInput[]>(
    () => myClasses.flatMap((m) => m.sections.map((s) => ({ classId: m.cls.id, sectionId: s.id }))),
    [myClasses],
  );
  const [overviewQ, refetchOverview] = useQuery({
    query: HOMEWORK_CLASS_OVERVIEW,
    variables: { refs },
    pause: refs.length === 0,
  });
  const overviewBySection = useMemo(() => {
    const m = new Map<string, NonNullable<typeof overviewQ.data>["homeworkClassOverview"][number]>();
    for (const o of overviewQ.data?.homeworkClassOverview ?? []) if (o.sectionId) m.set(o.sectionId, o);
    return m;
  }, [overviewQ.data]);
  // Per-class badge for the dashboard buttons: pending-checking count summed over the
  // class's sections; red when chases are open, amber when resubmissions are.
  const badges = useMemo(() => {
    const totals = new Map<string, { pending: number; chases: number; resubs: number }>();
    for (const ov of overviewBySection.values()) {
      const t = totals.get(ov.classId) ?? { pending: 0, chases: 0, resubs: 0 };
      t.pending += ov.pendingChecking;
      t.chases += ov.activeChases;
      t.resubs += ov.openResubmissions;
      totals.set(ov.classId, t);
    }
    const m = new Map<string, ClassBadge>();
    for (const [classId, t] of totals) {
      m.set(classId, {
        count: t.pending,
        tone: t.chases > 0 ? "danger" : t.resubs > 0 ? "warn" : "muted",
      });
    }
    return m;
  }, [overviewBySection]);

  // The selected class+section detail (existing day-tally + summary).
  const hasSection = !!(selection.classId && selection.sectionId);
  const vars = { sectionId: selection.sectionId ?? "", classId: selection.classId ?? "", date };
  const [tallyQ, refetchTally] = useQuery({ query: HOMEWORK_DAY_TALLY, variables: vars, pause: !hasSection });
  const [sumQ, refetchSum] = useQuery({
    query: HOMEWORK_SUMMARY,
    variables: { sectionId: vars.sectionId, classId: vars.classId },
    pause: !hasSection,
  });

  // Refetch on focus (after declaring / reconciling) so nothing is stale.
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      if (refs.length > 0) refetchOverview({ requestPolicy: "network-only" });
      if (hasSection) {
        refetchTally({ requestPolicy: "network-only" });
        refetchSum({ requestPolicy: "network-only" });
      }
    }, [refs.length, hasSection, refetchOverview, refetchTally, refetchSum]),
  );

  // D-#336: delete a mis-declared item (declared-only; server re-gates).
  const { confirmAction } = useConfirm();
  const toast = useToast();
  const [, deleteItem] = useMutation(DELETE_HOMEWORK_ITEM);
  const [, voidItem] = useMutation(VOID_HOMEWORK_ITEM);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const onDeleteItem = useCallback(
    async (itemId: string): Promise<void> => {
      if (deletingId) return;
      if (!(await confirmAction({ title: STR.hwDeleteAction, message: STR.hwDeleteConfirm, confirmLabel: STR.hwDeleteAction }))) return;
      setDeletingId(itemId);
      // homework:delete holders take the D-#741 path — it also works on a closed day.
      const res = canVoid ? await voidItem({ itemId }) : await deleteItem({ itemId });
      setDeletingId(null);
      const ok = canVoid
        ? !!(res.data as { voidHomeworkItem?: unknown } | undefined)?.voidHomeworkItem
        : !!(res.data as { deleteHomeworkItem?: unknown } | undefined)?.deleteHomeworkItem;
      if (res.error || !ok) {
        toast.show(friendlyError(res.error), "danger");
        return;
      }
      toast.show(STR.hwDeleted, "ok");
      refetchTally({ requestPolicy: "network-only" });
    },
    [deletingId, confirmAction, canVoid, voidItem, deleteItem, toast, refetchTally],
  );

  const selectedSection =
    myClasses.find((m) => m.cls.id === selection.classId)?.sections.find((s) => s.id === selection.sectionId) ?? null;
  // PM: `homework:confirm_day` + the designation (class teacher / confirmer / supervisor),
  // waived by `homework:edit_all` — the server's confirm gate.
  const canReconcileHomework =
    can("homework:confirm_day") &&
    (can("homework:edit_all") ||
      !!user?.homeworkSupervisor ||
      (!!selectedSection && (selectedSection.classTeacherId === user?.id || selectedSection.homeworkConfirmerId === user?.id)));

  const tally = tallyQ.data?.homeworkDayTally;
  const summary = sumQ.data?.homeworkSummary;
  const over = tally ? !tally.withinCeiling : false;
  const selectedOverview = selection.sectionId ? overviewBySection.get(selection.sectionId) : undefined;

  return (
    <Screen padded={false}>
      <View style={{ padding: space(4), paddingBottom: 0 }}>
        <DateField label={STR.hwDate} value={date} onChange={setDate} />
        {/* The house class-button dashboard (UX-5) with the homework badge counts. */}
        <ClassSectionDashboard myClasses={accessible} badges={badges} />
      </View>

      <ScrollView contentContainerStyle={{ flexGrow: 1, padding: space(4), paddingTop: space(2) }}>
        {!hasSection ? (
          <EmptyState message={STR.hwPickClass} />
        ) : tallyQ.error ? (
          <ErrorBanner message={friendlyError(tallyQ.error)} onRetry={() => refetchTally({ requestPolicy: "network-only" })} />
        ) : tallyQ.fetching && !tally ? (
          <Loader label={STR.loading} />
        ) : (
          <>
            {/* Day total vs ceiling */}
            <Card>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Body style={{ flexShrink: 1, fontWeight: "700" }}>{STR.hwDayTotal}</Body>
                <Badge
                  text={`${bnNum(tally?.dayTotal ?? 0)} / ${bnNum(tally?.ceiling ?? HW_DAILY_CEILING_MIN)} ${STR.hwMinutes}`}
                  tone={over ? "danger" : "ok"}
                />
              </View>
              <Muted style={{ marginTop: 4 }}>
                {over ? `${STR.hwOverCeiling} · ${STR.hwOverBy} ${bnNum(tally?.overBy ?? 0)} ${STR.hwMinutes}` : STR.hwWithinCeiling}
              </Muted>
            </Card>

            {/* Declarations — D-#336: full detail + edit/delete affordances.
                Declared (+ day unreconciled): edit everything, delete. Issued:
                descriptive-only edit (the form disables the frozen fields). */}
            {(tally?.items ?? []).length === 0 ? (
              <EmptyState message={STR.empty} />
            ) : (
              (tally?.items ?? []).map((it) => {
                // WHOSE work it is. Another subject teacher looking at the same class-day
                // must not be able to rewrite or delete homework they did not set
                // (owner report 2026-08-04); Office/Principal keep the override. The
                // reconciled-day rule still applies on top.
                // PM: own item under `homework:declare`; others' under `homework:edit_all`
                // (the supervisor keeps today's override). F-9: the server checks no owner.
                const mine =
                  can("homework:declare") &&
                  (can("homework:edit_all") || !!user?.homeworkSupervisor || (!!user && it.declaredBy === user.id));
                const dayOpen = it.status === "declared" ? tally?.state !== "reconciled" : true;
                const editable = mine && dayOpen;
                const canDelete = it.status === "declared" && (editable || canVoid);
                return (
                  <Card key={it.itemId}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Body style={{ flexShrink: 1, fontWeight: "700" }}>{hwSubjectLabel(it.subject)}</Body>
                      <Badge text={it.status === "issued" ? STR.hwIssued : STR.hwDeclared} tone={it.status === "issued" ? "ok" : "muted"} />
                    </View>
                    <Muted style={{ marginTop: 4 }}>
                      {it.hwId} · {bnNum(it.timeDecl)} {STR.hwMinutes}
                      {it.qCount != null ? ` · ${bnNum(it.qCount)} ${STR.questionsWord}` : ""}
                    </Muted>
                    {it.topicLabelBn ? <Muted style={{ marginTop: 2 }}>{STR.hwTopTags}: {it.topicLabelBn}</Muted> : null}
                    {it.description ? <Body style={{ marginTop: space(1) }}>{it.description}</Body> : null}
                    {(it.attachmentIds ?? []).length > 0 ? (
                      <Muted style={{ marginTop: 2 }}>
                        {STR.cnAttachments}: {bnNum((it.attachmentIds ?? []).length)}
                      </Muted>
                    ) : null}
                    {it.bandWarning ? <Muted style={{ color: colors.warning, marginTop: 4 }}>{STR.hwBandWarning}</Muted> : null}
                    {editable || canDelete ? (
                      <View style={{ flexDirection: "row", gap: space(2), marginTop: space(3) }}>
                        {editable ? (
                        <View style={{ flex: 1 }}>
                          <Button
                            title={STR.hwEditAction}
                            variant="secondary"
                            onPress={() =>
                              navigation.navigate("DeclareHomework", {
                                date,
                                editItem: {
                                  itemId: it.itemId,
                                  hwId: it.hwId,
                                  subject: it.subject,
                                  status: it.status,
                                  description: it.description,
                                  topTags: it.topTags ?? [],
                                  timeDecl: it.timeDecl,
                                  qCount: it.qCount,
                                  poolRef: it.poolRef ?? null,
                                  revItem: it.revItem,
                                  attachmentIds: it.attachmentIds ?? [],
                                  paperId: it.paperId ?? null,
                                  paperCode: it.paperCode ?? null,
                                  freeLines: it.freeLines ?? [],
                                },
                              })
                            }
                          />
                        </View>
                        ) : null}
                        {canDelete ? (
                          <View style={{ flex: 1 }}>
                            <Button
                              title={STR.hwDeleteAction}
                              variant="danger"
                              loading={deletingId === it.itemId}
                              onPress={() => void onDeleteItem(it.itemId)}
                            />
                          </View>
                        ) : null}
                      </View>
                    ) : null}
                  </Card>
                );
              })
            )}

            {/* Summary roll-ups (cumulative for this class).
                COLLAPSED BY DEFAULT (owner ask 2026-08-03): the chase list runs to
                dozens of rows on a busy class, so the card buried the rest of the
                screen. The shut header still carries the two numbers worth glancing
                at — a summary that shows nothing is not a summary. */}
            {summary ? (
              <Card>
                <Pressable
                  onPress={() => setSummaryOpen((v) => !v)}
                  accessibilityRole="button"
                  style={{ flexDirection: "row", alignItems: "center", minHeight: 36 }}
                  hitSlop={8}
                >
                  <Body style={{ fontWeight: "700" }}>
                    {summaryOpen ? "▾" : "▸"} {STR.trackerSummary}
                  </Body>
                </Pressable>
                {!summaryOpen ? (
                  <Muted>
                    {STR.hwPendingChecking}: {bnNum(summary.pendingChecking)} · {STR.hwActiveChases}:{" "}
                    {bnNum(summary.chaseList.length)}
                  </Muted>
                ) : null}
                {summaryOpen ? (
                  <>
                    <SummaryRow label={STR.hwPendingChecking} value={bnNum(summary.pendingChecking)} />
                    <SummaryRow label={STR.hwOpenResubmissions} value={bnNum(summary.openResubmissions)} />
                    <SummaryRow label={STR.hwActiveChases} value={bnNum(summary.chaseList.length)} />
                    {selectedOverview ? (
                      <SummaryRow label={STR.hwOverCeilingDays} value={bnNum(selectedOverview.overCeilingDaysThisWeek)} />
                    ) : null}
                    <SummaryRow
                      label={STR.hwOnTimePct}
                      value={summary.submittedOnTimePct == null ? "—" : `${bnNum(summary.submittedOnTimePct)}%`}
                    />
                    <SummaryRow
                      label={STR.hwReturnLatency}
                      value={summary.avgReturnLatencyDays == null ? "—" : bnNum(summary.avgReturnLatencyDays)}
                    />
                    {/* Owner 2026-08-11: the chase list runs to dozens of rows and buried
                        everything under it, so it folds — CLOSED by default, count on the
                        toggle so its size is readable without opening it. */}
                    {summary.chaseList.length > 0 ? (
                      <>
                        <Pressable
                          onPress={() => setChaseOpen((v) => !v)}
                          accessibilityRole="button"
                          style={{ marginTop: 8 }}
                        >
                          <Muted style={{ fontWeight: "700" }}>
                            {chaseOpen ? "▾" : "▸"} {STR.hwChaseList} ({bnNum(summary.chaseList.length)})
                          </Muted>
                        </Pressable>
                        {chaseOpen ? summary.chaseList.map((c) => (
                          <View key={c.recordId} style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 4 }}>
                            <Muted>{c.hwId}</Muted>
                            <View style={{ flexDirection: "row", gap: 6 }}>
                              <Badge text={`${STR.trackerEntry} ${bnNum(c.chaseCount)}`} tone="muted" />
                              {c.commsPrompt ? <Badge text={STR.hwCommsPrompt} tone="danger" /> : c.attention ? <Badge text={STR.hwAttention} tone="warn" /> : null}
                            </View>
                          </View>
                        )) : null}
                      </>
                    ) : null}
                    {summary.topicTouches.length > 0 ? (
                      <>
                        <Muted style={{ marginTop: 8, fontWeight: "700" }}>{STR.hwTopicTouches}</Muted>
                        {summary.topicTouches.slice(0, 8).map((tt) => (
                          <View key={tt.topTag} style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 4 }}>
                            <Muted>{tt.topTag}</Muted>
                            <Muted>{bnNum(tt.count)}</Muted>
                          </View>
                        ))}
                      </>
                    ) : null}
                  </>
                ) : null}
              </Card>
            ) : null}

            {/* Actions — the chosen date rides along (R-Context: never re-ask). */}
            <View style={{ gap: space(2), marginTop: space(2) }}>
              {can("homework:declare") ? (
                <Button title={STR.hwDeclare} onPress={() => navigation.navigate("DeclareHomework", { date })} />
              ) : null}
              {canReconcileHomework ? (
                <Button title={STR.hwReconcile} variant="secondary" onPress={() => navigation.navigate("HomeworkReconcile", { date })} />
              ) : null}
              {/* RP-2 (D-#355): one workspace replaces Records + Checking. */}
              <Button title={STR.hwWorkspace} variant="secondary" onPress={() => navigation.navigate("HomeworkWorkspace")} />
              <Button title={STR.hwRollups} variant="secondary" onPress={() => navigation.navigate("HomeworkRollups")} />
              {!canReconcileHomework && hasSection ? <Muted>{STR.hwClassTeacherOnly}</Muted> : null}
            </View>
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }): React.ReactElement {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 4 }}>
      <Muted style={{ flexShrink: 1 }}>{label}</Muted>
      <Body>{value}</Body>
    </View>
  );
}
