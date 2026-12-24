/**
 * GuardianHomeScreen ("আজ", GP-2) — the selected child's today: routine
 * (day-type aware — a holiday shows its label), class notes, open homework with
 * state chips, and the personal day-load vs the LOCKED 120. The bottom cards
 * now open the live guardian surfaces for attendance, fees, notices, leave,
 * and notifications.
 */
import React from "react";
import { Pressable, ScrollView, View, RefreshControl } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery } from "urql";
import {
  CHILD_ROUTINE_QUERY,
  CHILD_CLASS_NOTES_QUERY,
  CHILD_HOMEWORK_QUERY,
  CHILD_DAY_LOAD_QUERY,
  CHILD_UPCOMING_CLASS_TESTS_QUERY,
  CHILD_LIBRARY_LOANS_QUERY,
  CHILD_VOCAB_QUERY,
  CHILD_ASSIGNMENTS,
  CHILD_FEE_DUE_QUERY,
} from "../../graphql/operations";
import { CHILD_TEST_RESULTS_PAGE_QUERY, CHILD_TEST_RESULT_STATS_QUERY } from "../../graphql/classTest";
import { CHILD_COMMENTS_QUERY } from "../../graphql/comments";
import { CHILD_REVISION_QUERY } from "../../graphql/revision";
import { Screen, Body, Muted, Card, Badge, Button, Notice, Loader, EmptyState } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { GuardianMeetingCard } from "../../components/GuardianMeetingCard";
import { GuardianMeetingResultCard } from "../../components/GuardianMeetingResultCard";
import { LoadOlder } from "../../components/LoadOlder";
import { ChildSwitcher } from "../../components/ChildSwitcher";
import { useGuardianChild } from "../../state/GuardianChildContext";
import { GuardianQuranExamCard } from "../../components/GuardianQuranExamCard";
import { GuardianResultsCard } from "../../components/GuardianResultsCard";
import { useRecordView } from "../../lib/useRecordView";
import { countNewResults } from "../../lib/childClassTests";
import { UpcomingClassTestsCard, ClassTestResultRow } from "../../components/ChildClassTestCards";
import { ImprovementTasksGuardianCard } from "../../components/ImprovementTasksGuardianCard";
import { ChildWeekCard } from "../../components/ChildWeekCard";
import { guardianMarksLine } from "../../lib/marksDisplay";
import { useNotifications } from "../../state/NotificationContext";
import { CHILD_TRAJECTORY_QUERY } from "../../graphql/wholePicture";
import { openStoredFile, FILE_VIEW_SUPPORTED } from "../../lib/files";
import { useFileOpen } from "../../lib/useFileOpen";
import { usePullRefresh } from "../../lib/useRefresh";
import { openNotificationCenter } from "../../navigation/navigationRef";
import type { GuardianHomeStackParamList } from "../../navigation/types";
import {
  STR,
  bnNum,
  loanStatusLabel,
  vocabProgramLabel,
  hwSubjectLabel,
  commentTypeLabel,
  commentSentimentLabel,
  revCategoryLabel,
  subjectLabel,
  lifecycleStateLabel,
  dayTypeLabel,
  getActiveLang,
  isoDateLabel,
} from "../../lib/labels";
import { space } from "../../theme/tokens";
import { dateKey } from "../../lib/dates";
import { useRecentLimit, RECENT_ROWS } from "../../lib/useRecentLimit";
import { ChildCommentRows, ChildRevisionRows } from "../../components/ChildCommentRevisionRows";
import { StorybookTodayCard } from "../storybooks/StorybookTodayCard";
import { ActivityTodayCard } from "../activity/ActivityTodayCard";
import { AllRounderCard } from "../../components/AllRounderCard";
import { useGuardianFeatures, useLessonProgressOn } from "../../lib/guardianFeatures";

type Nav = NativeStackNavigationProp<GuardianHomeStackParamList>;

const isoDay = (d: Date): string => dateKey(d);
const today = (): string => isoDay(new Date());
const daysAgo = (n: number): string => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return isoDay(d);
};

/** Lifecycle states that still need the family's attention (not RETURNED). */
const OPEN_STATES = new Set(["GIVEN", "ABSENT_REDELIVER", "DUE", "SUBMITTED", "CHASE", "CHECKED", "RESUBMIT"]);

/** D-#761: Today is a summary. Each history card shows the newest few rows; a card
 *  with a tab of its own links there ("see all"), the others page back with LoadOlder. */
const HOME_RECENT = RECENT_ROWS;
/** D-#919: given-dates the home homework card summarises; the rest are on its screen. */
const HW_HOME_DATES = 3;

export default function GuardianHomeScreen({ route }: { route?: { params?: { studentId?: string } } } = {}): React.ReactElement {
  // D-#1011: storybook / activity cards (and the all-rounder that came with them) only when switched on.
  const guardianFeatures = useGuardianFeatures();
  const lessonProgressOn = useLessonProgressOn(); // GH-4 (D-#1528): the missed-lessons shortcut waits for the school switch
  const nav = useNavigation<Nav>();
  const { selected, fetching, selectChild } = useGuardianChild();
  // AL-10: the weekly message (GUARDIAN_WEEKLY_SUMMARY) names its own child (refs.studentId), as LESSON_MISSED does.
  const deepLinkedChild = route?.params?.studentId;
  React.useEffect(() => {
    if (deepLinkedChild) selectChild(deepLinkedChild);
  }, [deepLinkedChild, selectChild]);
  useRecordView("HOME", selected?.studentId);
  const lang = getActiveLang();
  const [showTrajHow, setShowTrajHow] = React.useState(false);
  const sid = selected?.studentId ?? "";
  const date = today();
  const { openingId, runOpen } = useFileOpen();

  // The guardian trajectory summary (D-#277 follow-up): direction of travel and the
  // child's OWN numbers. No rank, no class comparison — the server never sends them.
  const [trajQ, refetchTraj] = useQuery({ query: CHILD_TRAJECTORY_QUERY, variables: { studentId: sid }, pause: !selected });
  const traj = trajQ.data?.childTrajectory ?? null;

  const [routineQ, refetchRoutine] = useQuery({
    query: CHILD_ROUTINE_QUERY,
    variables: { studentId: sid, date },
    pause: !selected,
  });
  const [notesQ, refetchNotes] = useQuery({
    query: CHILD_CLASS_NOTES_QUERY,
    variables: { studentId: sid, date },
    pause: !selected,
  });
  const [hwQ, refetchHw] = useQuery({
    query: CHILD_HOMEWORK_QUERY,
    variables: { studentId: sid, from: daysAgo(7), to: date },
    pause: !selected,
  });
  const [loadQ, refetchLoad] = useQuery({
    query: CHILD_DAY_LOAD_QUERY,
    variables: { studentId: sid, date },
    pause: !selected,
  });
  // D-#761: the history cards below are bounded (newest few + LoadOlder / see-all).
  const libraryLimit = useRecentLimit(sid);
  const vocabLimit = useRecentLimit(sid);
  const commentsLimit = useRecentLimit(sid);
  const revisionLimit = useRecentLimit(sid);
  const [libraryQ, refetchLibrary] = useQuery({
    query: CHILD_LIBRARY_LOANS_QUERY,
    variables: { studentId: sid, limit: libraryLimit.limit },
    pause: !selected,
  });
  // D-#472: confirmed class tests the child will sit — shown until the exam day
  // passes, then the row simply stops being returned (no cleanup job).
  const [testsQ, refetchUpcoming] = useQuery({
    query: CHILD_UPCOMING_CLASS_TESTS_QUERY,
    variables: { studentId: sid },
    pause: !selected,
  });
  const upcomingTests = testsQ.data?.childUpcomingClassTests ?? [];

  const [vocabQ, refetchVocab] = useQuery({
    query: CHILD_VOCAB_QUERY,
    variables: { studentId: sid, limit: vocabLimit.limit },
    pause: !selected,
  });
  // D-#761: the card shows the newest few (the Class Test tab has the rest); the
  // "new result" count reads the light stats rows, so it still counts every result.
  const [testResultsQ, refetchTests] = useQuery({
    query: CHILD_TEST_RESULTS_PAGE_QUERY,
    variables: { studentId: sid, page: 1, pageSize: HOME_RECENT },
    pause: !selected,
  });
  const [testStatsQ, refetchTestStats] = useQuery({
    query: CHILD_TEST_RESULT_STATS_QUERY,
    variables: { studentId: sid },
    pause: !selected,
  });
  const [commentsQ, refetchComments] = useQuery({
    query: CHILD_COMMENTS_QUERY,
    variables: { studentId: sid, limit: commentsLimit.limit },
    pause: !selected,
  });
  const [revisionQ, refetchRevision] = useQuery({
    query: CHILD_REVISION_QUERY,
    variables: { studentId: sid, limit: revisionLimit.limit },
    pause: !selected,
  });
  // D-#761: the assignment card shows the newest few (the Assignments tab has the
  // rest). The করতে হবে rows and the late alert need every OUTSTANDING one however
  // old, so they come from their own outstanding-only read.
  const [asgnQ, refetchAsgn] = useQuery({
    query: CHILD_ASSIGNMENTS,
    variables: { studentId: sid, limit: HOME_RECENT },
    pause: !selected,
  });
  const [asgnTodoQ, refetchAsgnTodo] = useQuery({
    query: CHILD_ASSIGNMENTS,
    variables: { studentId: sid, outstandingOnly: true },
    pause: !selected,
  });

  const [feeQ, refetchFee] = useQuery({
    query: CHILD_FEE_DUE_QUERY,
    variables: { studentId: sid },
    pause: !selected,
  });
  const { unreadCount } = useNotifications();

  // UX-7: pull-to-refresh — one gesture refreshes every card on the guardian home.
  const anyFetching =
    routineQ.fetching || notesQ.fetching || hwQ.fetching || loadQ.fetching || libraryQ.fetching ||
    vocabQ.fetching || testResultsQ.fetching || testStatsQ.fetching || commentsQ.fetching || revisionQ.fetching ||
    asgnQ.fetching || asgnTodoQ.fetching || feeQ.fetching;
  const { refreshing, onRefresh } = usePullRefresh(anyFetching, () => {
    const opts = { requestPolicy: "network-only" as const };
    refetchRoutine(opts);
    refetchNotes(opts);
    refetchHw(opts);
    refetchLoad(opts);
    refetchLibrary(opts);
    refetchVocab(opts);
    refetchTests(opts);
    refetchTestStats(opts);
    refetchUpcoming(opts);
    refetchComments(opts);
    refetchRevision(opts);
    refetchAsgn(opts);
    refetchAsgnTodo(opts);
    refetchFee(opts);
  });
  // The family's meeting slot is GuardianMeetingCard (myMeetingSlots, D-#841), mounted
  // beside the QueryGate below.

  if (fetching && !selected) {
    return (
      <Screen>
        <Loader label={STR.loading} />
      </Screen>
    );
  }
  if (!selected) {
    return (
      <Screen>
        <EmptyState message={STR.gpNoChildren} />
      </Screen>
    );
  }

  const day = routineQ.data?.childRoutine;
  const notes = notesQ.data?.childClassNotes ?? [];
  const openHomework = (hwQ.data?.childHomework ?? []).filter(
    (r) => OPEN_STATES.has(r.state) || r.dateGiven.slice(0, 10) === date,
  );
  const load = loadQ.data?.childDayLoad;

  // Owner ask 2026-07-21: the open-homework list groups by GIVEN date (the
  // server already sorts newest-first, and Map keeps that order), each date
  // showing its own load sum (declared minutes + top-up) so the family sees
  // the day-wise চাপ; tapping the card opens the homework screen.
  // DE-6 (D-#477): the action list. DUE = "hand it in today", CHASE = "did not
  // bring it" — the only two homework states a family can still act on. Everything
  // else open (submitted, checked, awaiting return) is progress, not a to-do.
  const TODO_STATES = new Set(["DUE", "CHASE"]);
  const todoHomework = openHomework.filter((r) => TODO_STATES.has(r.state));

  // D-#919: করতে হবে is counts only now, so the dated summary below covers EVERY open
  // row again (DE-6 had to drop the to-do rows from it to avoid listing one twice).
  const hwByDate = new Map<string, typeof openHomework>();
  for (const r of openHomework) {
    const k = r.dateGiven.slice(0, 10);
    const list = hwByDate.get(k);
    if (list) list.push(r);
    else hwByDate.set(k, [r]);
  }
  const dateMinutes = (rows: typeof openHomework): number =>
    rows.reduce((m, r) => m + (r.timeDecl ?? 0) + (r.topupFlag ? (r.topupTimeMin ?? 0) : 0), 0);
  const goHomework = (): void =>
    (nav as unknown as { navigate: (name: string, params?: object) => void }).navigate(
      "GuardianHomeworkTab",
      { screen: "ChildHomework" },
    );

  // Same treatment for assignments: group by the given (delivery) date — due
  // date as fallback — with a per-date item count; the card opens the
  // assignment screen. Assignments carry no declared minutes, so the count is
  // the load figure here.
  const assignments = asgnQ.data?.childAssignments ?? [];
  // DE-6: the assignment half of the action list — late, or being chased. D-#761: read
  // from the outstanding-only query (the card above is only the newest few); the
  // filter stays so the rule reads the same here as in ChildHomeworkScreen.
  const todoAssignments = (asgnTodoQ.data?.childAssignments ?? []).filter(
    (a) => a.state === "CHASE" || (a.pending && a.daysLate > 0),
  );
  const asgnByDate = new Map<string, typeof assignments>();
  for (const a of assignments) {
    const k = (a.deliveryDate ?? a.dueDate ?? "").slice(0, 10);
    const list = asgnByDate.get(k);
    if (list) list.push(a);
    else asgnByDate.set(k, [a]);
  }
  const asgnDates = [...asgnByDate.keys()].sort((x, y) => y.localeCompare(x));
  const goAssignments = (): void =>
    (nav as unknown as { navigate: (name: string, params?: object) => void }).navigate(
      "GuardianAssignmentsTab",
      { screen: "ChildAssignments" },
    );

  // Owner ask 2026-07-19: teacher-Today-style attention cards for the family.
  // Each fires only when there is something to act on; the strip hides entirely
  // on a quiet day. Composed from the queries this screen already runs (+fees).
  const RECENT_MS = 7 * 24 * 60 * 60 * 1000;
  const isRecent = (iso: string | null | undefined): boolean =>
    !!iso && Date.now() - new Date(iso).getTime() <= RECENT_MS;
  const hwChaseCount = openHomework.filter((r) => r.state === "CHASE").length;
  const asgnChaseCount = todoAssignments.length;
  const asgnLateCount = todoAssignments.filter((a) => a.daysLate > 0).length;
  const feeDue = feeQ.data?.childFeeDue?.guardianDue ?? 0;
  const commentRows = commentsQ.data?.childComments ?? [];
  const recentComments = commentRows.filter((c) => isRecent(c.deliveredAt ?? c.createdAt)).length;
  // D-#761: the comment card holds only the newest few, so when every one of them is
  // recent there may be more — say "N+" rather than a count that reads as exact.
  const recentCommentsCapped = commentsLimit.more(commentRows.length) && recentComments === commentRows.length;
  // D-#732: the shared rule, so this count, the sidebar badge and the tab's NEW
  // tags always agree.
  const recentTests = countNewResults(testStatsQ.data?.childTestResultStats ?? [], Date.now());
  const testResults = testResultsQ.data?.childTestResultsPage?.rows ?? [];
  const testResultsTotal = testResultsQ.data?.childTestResultsPage?.total ?? 0;
  const goClassTests = (): void =>
    (nav as unknown as { navigate: (name: string, params?: object) => void }).navigate(
      "GuardianClassTestTab",
      { screen: "ChildClassTests" },
    );
  // D-#750: the lesson history is its own sidebar tab now.
  const goClassNotes = (): void =>
    (nav as unknown as { navigate: (name: string, params?: object) => void }).navigate(
      "GuardianClassNotesTab",
      { screen: "ChildClassNotes" },
    );
  const alerts: Array<{ key: string; text: string; tone: "danger" | "warn" | "info"; onPress?: () => void }> = [];
  if (hwChaseCount > 0) {
    alerts.push({ key: "hw", text: `${STR.gpAlertHwChase}: ${bnNum(hwChaseCount)}`, tone: "danger" });
  }
  if (asgnChaseCount > 0) {
    alerts.push({ key: "asgn", text: `${STR.gpAlertAsgnLate}: ${bnNum(asgnChaseCount)}`, tone: "danger" });
  }
  if (feeDue > 0) {
    alerts.push({
      key: "fees",
      text: `${STR.gpAlertFeesDue}: ${bnNum(feeDue)}`,
      tone: "warn",
      onPress: () => nav.navigate("ChildFees"),
    });
  }
  if (recentComments > 0) {
    alerts.push({
      key: "comments",
      text: `${STR.gpAlertNewComment}: ${bnNum(recentComments)}${recentCommentsCapped ? "+" : ""}`,
      tone: "info",
    });
  }
  if (recentTests > 0) {
    alerts.push({
      key: "tests",
      text: `${STR.gpAlertNewTest}: ${bnNum(recentTests)}`,
      tone: "info",
      onPress: goClassTests,
    });
  }
  if (unreadCount > 0) {
    alerts.push({
      key: "notifications",
      text: `${STR.gpAlertNotifications}: ${bnNum(unreadCount)}`,
      tone: "info",
      onPress: () => openNotificationCenter(),
    });
  }
  const shortcuts = [
    { key: "attendance", title: STR.gpAttendance, onPress: () => nav.navigate("ChildAttendance") },
    // Fees hidden for guardians (owner 15 Dec 2026): the "due" was really the total PAID.
    // The server answers childFeeDue with null meanwhile; restore this tile with it.
    { key: "leave", title: STR.gpLeave, onPress: () => nav.navigate("ChildLeave") },
    { key: "mastery", title: STR.gpMsProgress, onPress: () => nav.navigate("ChildMastery") },
    ...(lessonProgressOn ? [{ key: "missed", title: STR.gpMissedLessons, onPress: () => nav.navigate("ChildMissedLessons") }] : []),
    { key: "notifications", title: STR.gpPush, onPress: () => openNotificationCenter() },
  ];

  return (
    <Screen padded={false}>
      <ScrollView
        contentContainerStyle={{ padding: space(4) }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        <ChildSwitcher />
        <GuardianMeetingCard />
        <GuardianMeetingResultCard />
        {/* Quran oral exam (D-#877): the child's sittings from publish to the last day. */}
        <GuardianQuranExamCard studentId={selected?.studentId ?? null} />
        {/* Published exam results (owner 23 Dec 2026): only when the child has one. */}
        <GuardianResultsCard studentId={selected?.studentId ?? null} onOpen={() => nav.navigate("ChildResults")} />

        <QueryGate
          results={[
            trajQ, routineQ, notesQ, hwQ, loadQ, libraryQ, vocabQ, testResultsQ, testStatsQ, commentsQ, revisionQ,
            asgnQ, asgnTodoQ, feeQ,
          ]}
          onRetry={() => {
            const opts = { requestPolicy: "network-only" as const };
            refetchTraj(opts);
            refetchRoutine(opts);
            refetchNotes(opts);
            refetchHw(opts);
            refetchLoad(opts);
            refetchLibrary(opts);
            refetchVocab(opts);
            refetchTests(opts);
            refetchTestStats(opts);
            refetchComments(opts);
            refetchRevision(opts);
            refetchAsgn(opts);
            refetchAsgnTodo(opts);
            refetchFee(opts);
          }}
          loaderLabel={STR.loading}
        >
        {/* D-#472: upcoming class tests — sits ABOVE the attention strip because it is
            the one thing on this screen the family can still act on (revise). Each row
            drops off by itself once its exam day has passed. */}
        {/* SP-2 (D-#735) — today's tasks from school for this child; first, because it is
            the one thing here the family is asked to DO today. Renders nothing on a day
            without a task. */}
        {selected ? <ImprovementTasksGuardianCard studentId={selected.studentId} /> : null}

        {/* AL-10 (R13, R31): this week's confirmed marks + level words, topics, what to practise - the weekly message, on screen. */}
        {selected ? <ChildWeekCard studentId={selected.studentId} onOpenProgress={() => nav.navigate("ChildMastery")} /> : null}

        <UpcomingClassTestsCard tests={upcomingTests} />

        {/* Attention strip (owner ask 2026-07-19) — chase, fees due, new comment/
            result, unread notifications. Hidden entirely on a quiet day. */}
        {alerts.length > 0 ? (
          <Card>
            <Body style={{ fontWeight: "700" }}>{STR.gpAlertsTitle}</Body>
            {alerts.map((a) =>
              a.onPress ? (
                <Pressable
                  key={a.key}
                  onPress={a.onPress}
                  accessibilityRole="button"
                  accessibilityLabel={a.text}
                  style={({ pressed }) => [pressed && { opacity: 0.7 }]}
                >
                  <Notice message={`${a.text} ›`} tone={a.tone} />
                </Pressable>
              ) : (
                <Notice key={a.key} message={a.text} tone={a.tone} />
              ),
            )}
          </Card>
        ) : null}

        {/* Trajectory summary — how the child is doing, in plain Bangla. The server
            sends direction + their own numbers only; there is no rank to leak here. */}
        {traj ? (
          <Card>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Body style={{ flexShrink: 1, fontWeight: "700" }}>{STR.wpTrajectoryChild}</Body>
              <Badge
                text={
                  traj.overall === "improving"
                    ? STR.wpImproving
                    : traj.overall === "declining"
                      ? STR.wpDeclining
                      : traj.overall === "steady"
                        ? STR.wpSteady
                        : STR.wpNa
                }
                tone={traj.overall === "improving" ? "ok" : traj.overall === "declining" ? "danger" : "warn"}
              />
            </View>
            {(lang === "en" && traj.linesEn.length > 0 ? traj.linesEn : traj.linesBn).map((line, i) => (
              <Muted key={i} style={{ marginTop: space(1) }}>
                {line}
              </Muted>
            ))}
            {/* Owner ask 2026-07-19: guardians should see HOW the badge is decided. */}
            <Pressable
              onPress={() => setShowTrajHow((v) => !v)}
              accessibilityRole="button"
              accessibilityLabel={STR.gpTrajHowTitle}
              style={({ pressed }) => [{ marginTop: space(2) }, pressed && { opacity: 0.7 }]}
            >
              <Body style={{ textDecorationLine: "underline" }}>
                {showTrajHow ? STR.gpTrajHowHide : STR.gpTrajHowTitle}
              </Body>
            </Pressable>
            {showTrajHow ? <Muted style={{ marginTop: space(1) }}>{STR.gpTrajHowBody}</Muted> : null}
          </Card>
        ) : null}

        {/* SB-7 (D-#987): the all-rounder — how balanced, beside which way they are going. */}
        {selected && guardianFeatures.any ? <AllRounderCard studentId={selected.studentId} /> : null}

        {/* Child info — section + Quran/Arabic group memberships (myChildren,
            already loaded by the provider; cross-grade groups per D-#48/#56). */}
        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.gpChildInfo}</Body>
          <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: space(2) }}>
            <Muted>{STR.gpSection}</Muted>
            <Body>{lang === "en" ? selected.sectionCode || selected.sectionName : selected.sectionName}</Body>
          </View>
          {selected.quranGroup ? (
            <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: space(1) }}>
              <Muted>{STR.gpQuranGroup}</Muted>
              <Body style={{ flexShrink: 1 }}>{selected.quranGroup.name}</Body>
            </View>
          ) : null}
          {selected.arabicGroup ? (
            <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: space(1) }}>
              <Muted>{STR.gpArabicGroup}</Muted>
              <Body style={{ flexShrink: 1 }}>{selected.arabicGroup.name}</Body>
            </View>
          ) : null}
        </Card>

        {/* Today's routine (subject + period + time ONLY, D-#69). Titled "আজকের
            রুটিন", not "আজ" (owner ask 2026-08-17): the screen as a whole is
            "আজ", so a card inside it repeating that title said nothing about
            what the card actually holds. */}
        <Card>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Body style={{ fontWeight: "700" }}>{STR.gpTodayRoutine}</Body>
            {day ? (
              <Badge
                text={day.dayType === "HOLIDAY" && day.holidayNameBn ? day.holidayNameBn : dayTypeLabel(day.dayType)}
                tone={day.dayType === "FULL" ? "brand" : "warn"}
              />
            ) : null}
          </View>
          {!day || day.slots.length === 0 ? (
            <Muted style={{ marginTop: space(2) }}>{day ? dayTypeLabel(day.dayType) : ""}</Muted>
          ) : (
            day.slots.map((s) => (
              <View
                key={`${s.periodNumber}-${s.subject}`}
                style={{ flexDirection: "row", justifyContent: "space-between", marginTop: space(2) }}
              >
                <Body style={{ flexShrink: 1 }}>
                  {bnNum(s.periodNumber)}. {subjectLabel(s.subject)}
                </Body>
                <Muted>{s.startHHMM && s.endHHMM ? `${s.startHHMM}–${s.endHHMM}` : ""}</Muted>
              </View>
            ))
          )}
        </Card>

        {/* Class notes — what was taught today. D-#919: straight after the routine, above
            করতে হবে — the lesson and its homework are what the family reads each day. */}
        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.gpClassNotes}</Body>
          {notes.length === 0 ? (
            <Muted style={{ marginTop: space(2) }}>{STR.gpNoNotes}</Muted>
          ) : (
            notes.map((n, i) => (
              <View key={`${n.subject}-${n.periodNumber ?? i}`} style={{ marginTop: space(2) }}>
                <Body style={{ fontWeight: "700" }}>{subjectLabel(n.subject)}</Body>
                <Body>{n.taughtSummaryBn}</Body>
                {n.homework ? (
                  <>
                    {/* DE-6: the lesson and its homework read as one thing, which is
                        how the family thinks of them. */}
                    {n.homework.description ? (
                      <Body>
                        {STR.gpHomeworkOpen}: {n.homework.description}
                      </Body>
                    ) : null}
                    <Muted>
                      {n.homework.hwId}
                      {n.homework.qCount != null ? ` · ${bnNum(n.homework.qCount)}` : ""} · {bnNum(n.homework.timeDecl)}{" "}
                      {STR.gpMinutes}
                    </Muted>
                  </>
                ) : null}
              </View>
            ))
          )}
          <View style={{ marginTop: space(2) }}>
            <Button
              title={STR.gpPastLessons}
              variant="ghost"
              onPress={goClassNotes}
            />
          </View>
        </Card>

        {/* DE-6 (D-#477) → D-#919 (owner 2026-11-04): "করতে হবে" is a SUMMARY now, one
            line per tracker, each opening its screen. The full rows (description, dates,
            the GC-3 "বাড়িতে সম্পন্ন হয়েছে" control) made it the longest card here and
            pushed today's lesson out of sight; the homework and assignment screens carry
            the same rows and the same control. Sits BELOW the class notes for the same
            reason. Hidden entirely on a clear day. */}
        {todoHomework.length > 0 || todoAssignments.length > 0 ? (
          <Card>
            <Body style={{ fontWeight: "700" }}>{STR.gpTodo}</Body>
            {todoHomework.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={goHomework}
                style={{ marginTop: space(2), flexDirection: "row", alignItems: "center", gap: space(2) }}
              >
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) }}>
                    <Body style={{ fontWeight: "700" }}>
                      {STR.gpHomeworkOpen} — {bnNum(todoHomework.length)}
                      {STR.gpTodoPending}
                    </Body>
                    {hwChaseCount > 0 ? (
                      <Badge text={`${bnNum(hwChaseCount)}${STR.gpTodoChased}`} tone="danger" />
                    ) : null}
                  </View>
                  <Muted>{[...new Set(todoHomework.map((r) => subjectLabel(r.subject)))].join(", ")}</Muted>
                  {todoHomework.some((r) => r.canClaim) ? (
                    <Muted>
                      {STR.gpTodoClaimHint}: “{STR.wcButton}”
                    </Muted>
                  ) : null}
                </View>
                <Body style={{ fontWeight: "700" }}>›</Body>
              </Pressable>
            ) : null}
            {todoAssignments.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={goAssignments}
                style={{ marginTop: space(2), flexDirection: "row", alignItems: "center", gap: space(2) }}
              >
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) }}>
                    <Body style={{ fontWeight: "700" }}>
                      {STR.gpAssignments} — {bnNum(todoAssignments.length)}
                      {STR.gpTodoPending}
                    </Body>
                    {asgnLateCount > 0 ? (
                      <Badge text={`${bnNum(asgnLateCount)}${STR.gpTodoLate}`} tone="danger" />
                    ) : null}
                  </View>
                  <Muted>{[...new Set(todoAssignments.map((a) => hwSubjectLabel(a.subject)))].join(", ")}</Muted>
                  {todoAssignments.some((a) => a.canClaim) ? (
                    <Muted>
                      {STR.gpTodoClaimHint}: “{STR.wcButton}”
                    </Muted>
                  ) : null}
                </View>
                <Body style={{ fontWeight: "700" }}>›</Body>
              </Pressable>
            ) : null}
          </Card>
        ) : null}

        {/* Open homework + day-load vs 120. D-#919: one line per given-date — the
            subjects and that day's load — for the newest few dates; each row's
            description and file live on the homework screen, which the whole card
            opens. */}
        <Card>
          <Pressable accessibilityRole="button" onPress={goHomework}>
            <Body style={{ fontWeight: "700" }}>{STR.gpHomeworkOpen}</Body>
            {load ? (
              <Muted style={{ marginTop: space(1) }}>
                {STR.gpDayLoad}: {bnNum(load.totalMinutes)}/{bnNum(load.ceiling)} {STR.gpMinutes}
                {load.topupMinutes > 0
                  ? ` (${STR.gpDayLoadBase} ${bnNum(load.baseMinutes)} + ${STR.gpDayLoadTopup} ${bnNum(
                      load.topupMinutes,
                    )})`
                  : ""}
              </Muted>
            ) : null}
            {load?.overCeiling ? (
              <Notice
                message={`${STR.gpDayLoad}: ${bnNum(load.totalMinutes)}/${bnNum(load.ceiling)} ${STR.gpMinutes}`}
                tone="warn"
              />
            ) : null}
            {openHomework.length === 0 ? (
              <Muted style={{ marginTop: space(2) }}>{STR.gpNoHomework}</Muted>
            ) : (
              <>
                {[...hwByDate.entries()].slice(0, HW_HOME_DATES).map(([k, rows]) => (
                  <View key={k} style={{ marginTop: space(2) }}>
                    {/* Owner report 2026-08-15: a gap plus flexWrap, so the load figure
                        drops to its own line on a phone instead of touching the date. */}
                    <View
                      style={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: space(2),
                      }}
                    >
                      <Body style={{ fontWeight: "700" }}>{isoDateLabel(k)}</Body>
                      <Muted>
                        {STR.gpDateLoad}: {bnNum(dateMinutes(rows))}/{bnNum(load?.ceiling ?? 120)} {STR.gpMinutes}
                      </Muted>
                    </View>
                    <Muted>{rows.map((r) => subjectLabel(r.subject)).join(", ")}</Muted>
                  </View>
                ))}
                {hwByDate.size > HW_HOME_DATES ? (
                  <Muted style={{ marginTop: space(2) }}>
                    +{bnNum(hwByDate.size - HW_HOME_DATES)} {STR.gpHwMoreDates}
                  </Muted>
                ) : null}
                {/* The whole card is the button (a nested pressable double-fires, the
                    D-#371 lesson), so this is a marker, not a second button. */}
                <Muted style={{ marginTop: space(2), textDecorationLine: "underline" }}>{STR.gpSeeAll}</Muted>
              </>
            )}
          </Pressable>
        </Card>

        {/* Assignments — the child's weekly AS-… items (AS-T5 childAssignments,
            read-only; issued items only — a DRAFT week has no student record yet),
            grouped per date with a count; the card taps through to the
            assignment screen. */}
        <Card>
          <Pressable accessibilityRole="button" onPress={goAssignments}>
            <Body style={{ fontWeight: "700" }}>{STR.gpAssignments}</Body>
            {assignments.length === 0 ? (
              <Muted style={{ marginTop: space(2) }}>{STR.gpNoAssignments}</Muted>
            ) : (
              asgnDates.map((k) => (
                <View key={k || "-"} style={{ marginTop: space(2) }}>
                  <View
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: space(2),
                    }}
                  >
                    <Body style={{ fontWeight: "700" }}>{k ? isoDateLabel(k) : "—"}</Body>
                    <Muted>
                      {STR.gpDateCount}: {bnNum((asgnByDate.get(k) ?? []).length)}
                    </Muted>
                  </View>
                  {(asgnByDate.get(k) ?? []).map((a) => (
                    <View
                      key={a.recordId}
                      style={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "flex-start",
                        gap: space(2),
                        marginTop: space(2),
                      }}
                    >
                      {/* `flex: 1` (not flexShrink alone) so the column claims the
                          leftover width; with a shrinkable badge beside it, the AS_ID
                          stops breaking mid-token ("AS-C-1-ENG-000 / 2" on a phone —
                          owner report 2026-08-15). */}
                      <View style={{ flex: 1 }}>
                        <Body>{hwSubjectLabel(a.subject)}</Body>
                        {/* D-#478, the assignment twin of the homework row above. */}
                        {a.description ? <Body>{a.description}</Body> : null}
                        <Muted>
                          {a.asId}
                          {a.daysLate > 0 ? ` · ${bnNum(a.daysLate)} ${STR.asDaysOverdue}` : ""}
                          {a.availableMarks != null && a.marks !== null
                            ? ` · ${guardianMarksLine(a.marks, a.availableMarks, bnNum, lang) ?? ""}`
                            : a.marks !== null
                              ? ` · ${bnNum(a.marks)}${a.totalMarks !== null ? `/${bnNum(a.totalMarks)}` : ""}`
                              : ""}
                        </Muted>
                      </View>
                      <Badge text={lifecycleStateLabel(a.state)} tone={a.state === "CHASE" ? "danger" : "brand"} />
                    </View>
                  ))}
                </View>
              ))
            )}
            {/* D-#761: only the newest few are here; the whole card already opens the
                Assignments tab, so this is a marker, not a second button. */}
            {assignments.length >= HOME_RECENT ? (
              <Muted style={{ marginTop: space(2), textDecorationLine: "underline" }}>{STR.gpSeeAll}</Muted>
            ) : null}
          </Pressable>
        </Card>

        {/* SB-4 (D-#984): storybooks — a book lent today, one held at the office, books at home. */}
        {selected && guardianFeatures.has("STORYBOOKS") ? (
          <StorybookTodayCard
            studentId={selected.studentId}
            childName={selected.nameBn || selected.name}
            onOpen={() =>
              (nav.getParent() as unknown as { navigate: (r: string, p: unknown) => void } | undefined)?.navigate("GuardianStoriesTab", { screen: "StoryChildBooks" })
            }
          />
        ) : null}

        {/* AS-4 (D-#991): activity sheets — with the child, the latest checked, a hint, an owed sticker. */}
        {selected && guardianFeatures.has("ACTIVITY_SHEETS") ? (
          <ActivityTodayCard
            studentId={selected.studentId}
            onOpen={() =>
              (nav.getParent() as unknown as { navigate: (r: string, p: unknown) => void } | undefined)?.navigate("GuardianActivityTab", { screen: "ActivityChildSheets" })
            }
          />
        ) : null}

        {/* Library loans — read-only child-loans card (LB-5 rider, J-L9; D-#68:
            no reserve/renew control exists for guardians) */}
        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.gpLibraryLoans}</Body>
          {(libraryQ.data?.childLibraryLoans ?? []).length === 0 ? (
            <Muted style={{ marginTop: space(2) }}>{STR.gpNoLibraryLoans}</Muted>
          ) : (
            (libraryQ.data?.childLibraryLoans ?? []).map((loan) => (
              <View
                key={loan.id}
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginTop: space(2),
                }}
              >
                <View style={{ flex: 1 }}>
                  <Body>{loan.titleBn ?? loan.accessionNo ?? "—"}</Body>
                  <Muted>
                    {loan.status === "ACTIVE"
                      ? `${STR.libDue}: ${isoDateLabel(loan.dueDate)}`
                      : loan.returnedAt
                        ? `${loanStatusLabel(loan.status)}: ${isoDateLabel(loan.returnedAt)}`
                        : loanStatusLabel(loan.status)}
                  </Muted>
                </View>
                {loan.overdue ? (
                  <Badge text={STR.libOverdue} tone="danger" />
                ) : loan.status === "ACTIVE" ? (
                  <Badge text={loanStatusLabel(loan.status)} tone="brand" />
                ) : (
                  <Badge text={loanStatusLabel(loan.status)} tone="muted" />
                )}
              </View>
            ))
          )}
          {libraryLimit.more((libraryQ.data?.childLibraryLoans ?? []).length, libraryQ.fetching) ? (
            <LoadOlder onPress={libraryLimit.older} loading={libraryQ.fetching} />
          ) : null}
        </Card>

        {/* Vocabulary results — read-only, marked tests only (VC-5 / J7, D-#155) */}
        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.gpVocab}</Body>
          {(vocabQ.data?.childVocab ?? []).length === 0 ? (
            <Muted style={{ marginTop: space(2) }}>{STR.gpNoVocab}</Muted>
          ) : (
            (vocabQ.data?.childVocab ?? []).map((v) => (
              <View
                key={v.testId}
                style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: space(2) }}
              >
                <View style={{ flex: 1 }}>
                  <Body>
                    {vocabProgramLabel(v.program)} · {v.label}
                  </Body>
                  <Muted>{isoDateLabel(v.testDate)}</Muted>
                </View>
                <Badge
                  text={
                    v.result.status === "ABSENT"
                      ? STR.vbAbsent
                      : `${bnNum(v.result.score ?? 0)}/${bnNum(v.result.totalMarks)}`
                  }
                  tone={v.result.status === "ABSENT" ? "muted" : "brand"}
                />
              </View>
            ))
          )}
          {vocabLimit.more((vocabQ.data?.childVocab ?? []).length, vocabQ.fetching) ? (
            <LoadOlder onPress={vocabLimit.older} loading={vocabQ.fetching} />
          ) : null}
        </Card>

        {/* Class-test results — read-only, PUBLISHED only (CT-5 / J7, D-#68). Never
            shows teacherAction (the childTestResults query doesn't fetch it). */}
        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.gpTestResults}</Body>
          {testResults.length === 0 ? (
            <Muted style={{ marginTop: space(2) }}>{STR.gpNoTestResults}</Muted>
          ) : (
            testResults.map((r) => <ClassTestResultRow key={r.testId} r={r} />)
          )}
          {/* D-#761: the newest few; every result lives on the Class Test tab. */}
          {testResultsTotal > testResults.length ? (
            <View style={{ marginTop: space(2) }}>
              <Button title={STR.gpSeeAll} variant="ghost" onPress={goClassTests} />
            </View>
          ) : null}
        </Card>

        {/* Teacher comments — read-only, DELIVERED daily comments only (CM-6 / CM-5,
            J-CM8, D-#68). The childComments query structurally omits authorUserId /
            sectionId / deliveryChannels. Attachments open on web via openStoredFile. */}
        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.gpComments}</Body>
          <ChildCommentRows rows={commentRows} openingId={openingId} runOpen={runOpen} />
          {commentsLimit.more(commentRows.length, commentsQ.fetching) ? (
            <LoadOlder onPress={commentsLimit.older} loading={commentsQ.fetching} />
          ) : null}
        </Card>

        {/* Saturday Hifz revision — read-only, DELIVERED Saturdays only (SR-4). The
            childRevision query structurally omits teacherUserId / deliveryChannels;
            portions / ØªÙ†Ø¨ÛŒÙ‡ / ÙØªØ­ / structured mistakes / the teacher's comment. */}
        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.gpRevision}</Body>
          <ChildRevisionRows rows={revisionQ.data?.childRevision ?? []} />
          {revisionLimit.more((revisionQ.data?.childRevision ?? []).length, revisionQ.fetching) ? (
            <LoadOlder onPress={revisionLimit.older} loading={revisionQ.fetching} />
          ) : null}
        </Card>
        </QueryGate>

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
          {shortcuts.map((item) => (
            <Pressable key={item.key} onPress={item.onPress} style={{ flexGrow: 1, minWidth: 140 }}>
              <Card>
                <Body style={{ fontWeight: "700" }}>{item.title}</Body>
                <Muted>{STR.open}</Muted>
              </Card>
            </Pressable>
          ))}
        </View>
      </ScrollView>
    </Screen>
  );
}

