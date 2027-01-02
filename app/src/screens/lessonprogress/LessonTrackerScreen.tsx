/**
 * LessonTrackerScreen (LP-2, D-#824) — one শাখা × subject's lesson plan in book order: each session
 * finished (date, teacher), continuing, skipped (a later one is finished) or not yet. The header is
 * the overview row: progress, pace, projection, lag. Pages by chapter (D-#761: bounded by the book).
 * D-#1758: the absent count opens the students behind it; a chip keeps only lessons someone missed.
 */
import React, { useCallback, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp, NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import type { TaskStatus } from "@scd/shared";
import {
  CREATE_LESSON_CATCHUP,
  LESSON_CATCHUP_SUGGESTION_QUERY,
  LESSON_SECTION_TRACKER_QUERY,
  LESSON_SESSION_ABSENTEES_QUERY,
  type LessonCatchupT,
  type LessonTrackerSessionT,
} from "../../graphql/operations";
import { Screen, Card, Body, Muted, Badge, Button, Chip, ChipRow, Field, Loader, Notice, ErrorBanner, EmptyState } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { SectionObjectivesCard } from "../../components/SectionObjectivesCard";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../state/ToastContext";
import { STR, bnNum, taskStatusLabel } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { usePagedRows, usePageState } from "../../lib/paging";
import { space } from "../../theme/tokens";
import type { ClassNotesStackParamList } from "../../navigation/types";
import { dayMonth, lastLine, paceLine, progressLine, reasonsLine, targetLine } from "./lessonProgressUi";

type Props = NativeStackScreenProps<ClassNotesStackParamList, "LessonTracker">;

const STATUS: Record<string, { label: () => string; tone: "ok" | "info" | "danger" | "muted" }> = {
  FINISHED: { label: () => STR.lpDoneOn, tone: "ok" },
  STARTED: { label: () => STR.lpStarted, tone: "info" },
  SKIPPED: { label: () => STR.lpSkipped, tone: "danger" },
  NOT_YET: { label: () => STR.lpNotYet, tone: "muted" },
};

const ABSENTEE_PAGE_SIZE = 10;

/** D-#1758: who the session's absent count is, by name, with the days each missed. */
function Absentees({ sectionId, subject, sessionKey }: { sectionId: string; subject: string; sessionKey: string }): React.ReactElement {
  const { can } = useAuth();
  const nav = useNavigation<NativeStackNavigationProp<ClassNotesStackParamList>>();
  const mayOpen = can("student_profile:view") || can("student_profile:view_all");
  const [page, setPage] = usePageState();
  const [q] = useQuery({
    query: LESSON_SESSION_ABSENTEES_QUERY,
    variables: { sectionId, subject, sessionKey, page, pageSize: ABSENTEE_PAGE_SIZE },
    requestPolicy: "cache-and-network",
  });
  const pg = q.data?.lessonSessionAbsenteesPage;
  if (q.error) return <Notice message={friendlyError(q.error)} tone="danger" />;
  if (!pg) return <Loader label={STR.loading} />;
  return (
    <View style={{ gap: space(1), marginTop: space(1), paddingLeft: space(2) }}>
      {(pg.rows ?? []).map((a) => {
        const studentId = a.studentId;
        const days = (a.absentOn ?? []).map((d) => `${dayMonth(d)}${a.leaveOn?.includes(d) ? ` (${STR.mcOnLeave})` : ""}`).join(", ");
        return (
          <View key={studentId ?? a.name}>
            {mayOpen && studentId ? (
              <Pressable
                accessibilityRole="link"
                onPress={() => nav.navigate("StudentProfile", { studentId, studentName: a.name ?? undefined, initialPanel: "lessons" })}
              >
                <Body style={{ textDecorationLine: "underline" }}>{a.name}</Body>
              </Pressable>
            ) : (
              <Body>{a.name}</Body>
            )}
            <Muted>{days}</Muted>
          </View>
        );
      })}
      <Pager page={pg.page} pageSize={pg.pageSize} total={pg.total} onPage={setPage} />
    </View>
  );
}

function SessionLine({ s, sectionId, subject }: { s: LessonTrackerSessionT; sectionId: string; subject: string }): React.ReactElement {
  const [open, setOpen] = useState(false);
  const st = STATUS[s.status] ?? STATUS.NOT_YET;
  const dates = s.status === "FINISHED" ? s.finishedOn : s.startedOn;
  const teachers = [...new Set(s.teacherNames.filter(Boolean))];
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space(2), marginTop: space(1) }}>
      <View style={{ flex: 1 }}>
        <Body>
          {STR.lpSession} {bnNum(s.sessionIndex)}/{bnNum(s.sessionOf)} · {s.titleBn}
        </Body>
        {dates.length > 0 ? (
          <Muted>
            {dates.map(dayMonth).join(", ")}
            {teachers.length ? ` · ${teachers.join(", ")}` : ""}
          </Muted>
        ) : null}
        {/* LP-4: how many on the roster missed it ("+" = some day had no attendance). Tap for the names. */}
        {s.absentCount > 0 ? (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((o) => !o)}>
            <Muted style={{ textDecorationLine: "underline" }}>
              {bnNum(s.absentCount)}
              {s.attendanceComplete ? "" : "+"} {STR.lpAbsentN} {open ? "▴" : "▾"}
            </Muted>
          </Pressable>
        ) : null}
        {open ? <Absentees sectionId={sectionId} subject={subject} sessionKey={s.key} /> : null}
      </View>
      <Badge text={st.label()} tone={st.tone} />
    </View>
  );
}

const catchupStatus = (c: LessonCatchupT): { text: string; tone: "ok" | "info" | "muted" | "danger" } =>
  c.status === "CANCELLED"
    ? { text: STR.lpCatchupCancelled, tone: "muted" }
    : c.blockedReason && c.status !== "DONE"
      ? { text: STR.lpCatchupBlocked, tone: "danger" }
      : { text: taskStatusLabel(c.status as TaskStatus), tone: c.status === "DONE" ? "ok" : "info" };

/**
 * LP-4 (D-#827): the Office's corrective action — the catch-ups raised here (the task's live state)
 * and, for a caller who may (lesson_progress:view_all + work_board:assign), a pre-filled form that
 * puts a catch-up task on the teacher's work board.
 */
function CatchupCard({
  sectionId,
  subject,
  catchups,
  onCreated,
}: {
  sectionId: string;
  subject: string;
  catchups: LessonCatchupT[];
  onCreated: () => void;
}): React.ReactElement | null {
  const { can } = useAuth();
  const toast = useToast();
  const mayRaise = can("lesson_progress:view_all") && can("work_board:assign");
  const [open, setOpen] = useState(false);
  const [sugQ] = useQuery({ query: LESSON_CATCHUP_SUGGESTION_QUERY, variables: { sectionId, subject }, pause: !open });
  const sug = sugQ.data?.lessonCatchupSuggestion;
  const [assignee, setAssignee] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const [, create] = useMutation(CREATE_LESSON_CATCHUP);

  // Seed the form once the suggestion arrives.
  const seeded = useRef(false);
  React.useEffect(() => {
    if (!sug || seeded.current) return;
    seeded.current = true;
    setAssignee(sug.assignees[0]?.userId ?? null);
    setTitle(sug.titleBn);
    setNotes(sug.notes);
    setDue(sug.dueKey);
  }, [sug]);

  if (!mayRaise && catchups.length === 0) return null;

  async function submit(): Promise<void> {
    if (!assignee) {
      toast.show(STR.lpCatchupAssignee, "danger");
      return;
    }
    setBusy(true);
    const res = await create({
      sectionId,
      subject,
      input: { assigneeUserId: assignee, titleBn: title.trim(), notes: notes.trim(), dueKey: due.trim(), sessionKeys: sug?.sessionKeys ?? [] },
    });
    setBusy(false);
    if (res.error || !res.data?.createLessonCatchup) {
      toast.show(friendlyError(res.error), "danger");
      return;
    }
    toast.show(STR.lpCatchupCreated, "ok");
    setOpen(false);
    seeded.current = false;
    onCreated();
  }

  return (
    <Card>
      <Body style={{ fontWeight: "700" }}>{STR.lpCatchupTitle}</Body>
      {catchups.length === 0 ? <Muted>{STR.lpCatchupNone}</Muted> : null}
      {catchups.map((c) => {
        const st = catchupStatus(c);
        return (
          <View key={c.id} style={{ flexDirection: "row", alignItems: "flex-start", gap: space(2), marginTop: space(1) }}>
            <View style={{ flex: 1 }}>
              <Body>{c.titleBn}</Body>
              <Muted>
                {c.assigneeName} · {dayMonth(c.dueKey)} · {STR.lpCatchupAtRaise}: {bnNum(c.snapshot.finished)}/{bnNum(c.snapshot.total)}
                {c.snapshot.lagSessions > 0 ? `, ${bnNum(c.snapshot.lagSessions)} ${STR.lpBehind}` : ""}
              </Muted>
              {c.blockedReason && c.status !== "DONE" ? <Muted>⚠ {c.blockedReason}</Muted> : null}
            </View>
            <Badge text={st.text} tone={st.tone} />
          </View>
        );
      })}
      {mayRaise && !open ? <Button title={STR.lpCatchupNew} variant="secondary" onPress={() => setOpen(true)} style={{ marginTop: space(2) }} /> : null}
      {open ? (
        <View style={{ marginTop: space(2), gap: space(1) }}>
          {sugQ.error ? <Notice message={friendlyError(sugQ.error)} tone="danger" /> : null}
          {!sug && !sugQ.error ? <Loader label={STR.loading} /> : null}
          {sug ? (
            <>
              <Muted>{STR.lpCatchupAssignee}</Muted>
              <ChipRow>
                {sug.assignees.map((a) => (
                  <Chip
                    key={a.userId}
                    label={`${a.name} · ${a.why === "ROUTINE" ? STR.lpWhyRoutine : STR.lpWhyClassTeacher}`}
                    selected={assignee === a.userId}
                    onPress={() => setAssignee(a.userId)}
                  />
                ))}
              </ChipRow>
              <Field label={STR.lpCatchupTitleField} value={title} onChangeText={setTitle} />
              <Field label={STR.lpCatchupNotes} value={notes} onChangeText={setNotes} multiline />
              <Field label={STR.lpCatchupDue} value={due} onChangeText={setDue} />
              <View style={{ flexDirection: "row", gap: space(2) }}>
                <Button title={STR.lpCatchupCreate} onPress={() => void submit()} loading={busy} disabled={busy} />
                <Button title={STR.cancel} variant="ghost" onPress={() => setOpen(false)} />
              </View>
            </>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

export default function LessonTrackerScreen({ route, navigation }: Props): React.ReactElement {
  const { sectionId, subject, title } = route.params;
  React.useLayoutEffect(() => {
    if (title) navigation.setOptions({ title });
  }, [navigation, title]);

  const [q, refetch] = useQuery({ query: LESSON_SECTION_TRACKER_QUERY, variables: { sectionId, subject } });
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      refetch({ requestPolicy: "network-only" });
    }, [refetch]),
  );

  const t = q.data?.lessonSectionTracker;
  const [onlyMissed, setOnlyMissed] = useState(false);
  const chapters = useMemo(() => {
    const out: Array<{ chapter: string; heading: string; sessions: LessonTrackerSessionT[] }> = [];
    for (const s of t?.sessions ?? []) {
      if (onlyMissed && !(s.absentCount > 0)) continue;
      let c = out[out.length - 1];
      if (!c || c.chapter !== s.chapter) {
        c = { chapter: s.chapter, heading: `${s.anchorWord} ${bnNum(s.chapter)}${s.chapterTitle ? ` · ${s.chapterTitle}` : ""}`, sessions: [] };
        out.push(c);
      }
      c.sessions.push(s);
    }
    return out;
  }, [t?.sessions, onlyMissed]);
  const { shown, pager } = usePagedRows(chapters, { pageSize: 10, resetKey: `${sectionId}|${subject}|${onlyMissed}` });

  if (q.error) {
    return (
      <Screen>
        <ErrorBanner message={friendlyError(q.error)} onRetry={() => refetch({ requestPolicy: "network-only" })} />
      </Screen>
    );
  }
  if (!t) return <Screen>{q.fetching ? <Loader label={STR.loading} /> : <EmptyState message={STR.lpEmpty} />}</Screen>;
  const r = t.row;
  const reasons = reasonsLine(r);
  const target = targetLine(r);

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4), gap: space(2) }}>
        <Card>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
            <Body style={{ fontWeight: "700", flex: 1 }}>{progressLine(r)}</Body>
            {r.lagSessions > 0 ? <Badge text={`${bnNum(r.lagSessions)} ${STR.lpBehind}`} tone="gold" /> : null}
          </View>
          <Muted style={{ marginTop: 2 }}>{paceLine(r)}</Muted>
          <Muted style={{ marginTop: 2 }}>{lastLine(r)}</Muted>
          {/* AL-11: where the term target says the school should be. */}
          {target ? (
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space(2), marginTop: 4 }}>
              <Muted>{STR.ltTargetCol}:</Muted>
              <Badge text={target.text} tone={target.tone} />
            </View>
          ) : null}
          {target?.detail ? <Muted style={{ marginTop: 2 }}>{target.detail}</Muted> : null}
          {reasons ? <Muted style={{ marginTop: 2 }}>{reasons}</Muted> : null}
          {r.unansweredNotes > 0 ? (
            <Muted style={{ marginTop: 2 }}>
              {STR.lpUnanswered}: {bnNum(r.unansweredNotes)}
            </Muted>
          ) : null}
        </Card>
        <CatchupCard sectionId={sectionId} subject={subject} catchups={t.catchups} onCreated={() => refetch({ requestPolicy: "network-only" })} />
        <ChipRow>
          <Chip label={STR.mcOnlyMissed} selected={onlyMissed} onPress={() => setOnlyMissed((v) => !v)} />
        </ChipRow>
        {onlyMissed && chapters.length === 0 ? <EmptyState message={STR.mcNobodyMissed} /> : null}
        {shown.map((c) => (
          <Card key={c.chapter}>
            <Body style={{ fontWeight: "700" }}>{c.heading}</Body>
            {c.sessions.map((s) => (
              <SessionLine key={s.key} s={s} sectionId={sectionId} subject={subject} />
            ))}
          </Card>
        ))}
        <Pager {...pager} />
        {/* OT-5 (prd-objective-tree §8.3): per objective row — taught on / not yet, absent that day. */}
        <SectionObjectivesCard sectionId={sectionId} subject={subject} />
      </ScrollView>
    </Screen>
  );
}
