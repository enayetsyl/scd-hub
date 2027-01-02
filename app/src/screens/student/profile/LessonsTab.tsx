/**
 * LessonsTab (LP-3, D-#823) — the student profile's পাঠ tab, two views (D-#1758): by date, every class the child
 * missed; by subject, that subject's missed classes and then the session plans the child's শাখা was taught while they
 * were on its roster, with presence from the day attendance (missed ones first). Own queries, mounted only while the
 * tab is open (the profile's lazy-by-tab rule). A subject teacher sees only their subjects.
 */
import React, { useState } from "react";
import { View } from "react-native";
import { useQuery } from "urql";
import { STUDENT_LESSONS_QUERY, STUDENT_MISSED_SUBJECTS_QUERY } from "../../../graphql/operations";
import { Card, Body, Muted, Loader, ErrorBanner, EmptyState, Notice, Chip, ChipRow } from "../../../components/ui";
import { LessonPresenceList } from "../../../components/LessonPresenceList";
import { StudentMissedClasses } from "../../../components/StudentMissedClasses";
import { STR, bnNum, routineSubjectLabel } from "../../../lib/labels";
import { friendlyError } from "../../../lib/errors";
import { space } from "../../../theme/tokens";

interface LessonsTabProps {
  studentId: string;
  /** The past academic year picked on the profile; not given = the current year. */
  fromKey?: string;
  toKey?: string;
}

export function LessonsTab({ studentId, fromKey, toKey }: LessonsTabProps): React.ReactElement {
  const [bySubjectView, setBySubjectView] = useState(false);
  return (
    <View style={{ gap: space(3) }}>
      <ChipRow>
        <Chip label={STR.mcByDate} selected={!bySubjectView} onPress={() => setBySubjectView(false)} />
        <Chip label={STR.mcBySubject} selected={bySubjectView} onPress={() => setBySubjectView(true)} />
      </ChipRow>
      {bySubjectView ? (
        <BySubject studentId={studentId} fromKey={fromKey} toKey={toKey} />
      ) : (
        <StudentMissedClasses key={`${studentId}|${fromKey}`} studentId={studentId} fromKey={fromKey} toKey={toKey} emptyText={STR.mcNone} />
      )}
    </View>
  );
}

function BySubject({ studentId, fromKey, toKey }: LessonsTabProps): React.ReactElement {
  const [picked, setPicked] = useState<string | null>(null);
  const [q, refetch] = useQuery({ query: STUDENT_LESSONS_QUERY, variables: { studentId }, requestPolicy: "cache-and-network" });
  // A missed class with no lesson chosen (or no note) has no session, so its subject comes from the missed list.
  const [m, refetchMissed] = useQuery({ query: STUDENT_MISSED_SUBJECTS_QUERY, variables: { studentId, fromKey, toKey }, requestPolicy: "cache-and-network" });
  const data = q.data?.studentLessons;
  const missedPage = m.data?.studentMissedClassesPage;
  // A Quran/Arabic group teacher may read the missed list but not the child's lesson plans: show what they may see.
  const error = m.error ?? q.error?.networkError;
  if (error) {
    return (
      <ErrorBanner
        message={friendlyError(m.error ?? q.error)}
        onRetry={() => {
          refetch({ requestPolicy: "network-only" });
          refetchMissed({ requestPolicy: "network-only" });
        }}
      />
    );
  }
  if ((!data && !q.error) || !missedPage) return <Loader label={STR.loading} />;
  const subjects = data?.subjects ?? [];
  const codes = [...new Set([...(missedPage.subjects ?? []), ...subjects.map((s) => s.subject)])].sort();
  const subject = picked && codes.includes(picked) ? picked : (codes[0] ?? null);
  return (
    <View style={{ gap: space(3) }}>
      {/* With a subject chosen, its missed list below carries the notice. */}
      {data?.narrowed && !subject ? <Notice message={STR.lpNarrowed} tone="info" /> : null}
      {codes.length === 0 ? <EmptyState message={STR.mcNone} /> : null}
      <ChipRow>
        {codes.map((c) => (
          <Chip key={c} label={routineSubjectLabel(c)} selected={c === subject} onPress={() => setPicked(c)} />
        ))}
      </ChipRow>
      {subject ? (
        <StudentMissedClasses key={`${studentId}|${subject}|${fromKey}`} studentId={studentId} subject={subject} fromKey={fromKey} toKey={toKey} emptyText={STR.mcNone} />
      ) : null}
      {subjects.filter((s) => s.subject === subject).map((s) => {
        const missed = s.sessions.filter((x) => x.presence === "ABSENT" || x.presence === "PARTIAL");
        return (
          <Card key={s.subject}>
            <Body style={{ fontWeight: "700" }}>{routineSubjectLabel(s.subject)}</Body>
            <Muted style={{ marginTop: 2 }}>
              {STR.lpPresent} {bnNum(s.counts.present)} · {STR.lpPartial} {bnNum(s.counts.partial)} · {STR.lpAbsent} {bnNum(s.counts.absent)} ·{" "}
              {STR.lpUnknown} {bnNum(s.counts.unknown)}
            </Muted>
            {s.counts.unknown > 0 ? <Muted>{STR.lpUnknownHint}</Muted> : null}
            {missed.length > 0 ? (
              <View style={{ marginTop: space(2), gap: space(1) }}>
                <Body style={{ fontWeight: "700" }}>{STR.lpMissedTitle}</Body>
                <LessonPresenceList sessions={missed} />
              </View>
            ) : null}
            <View style={{ marginTop: space(2), gap: space(1) }}>
              <Body style={{ fontWeight: "700" }}>{STR.lpAllLessons}</Body>
              <LessonPresenceList sessions={s.sessions} />
            </View>
          </Card>
        );
      })}
    </View>
  );
}
