/**
 * MarkAttendanceScreen (AT2.3, D-#63; unit-shaped by D-#278) — ABSENT-ONLY capture:
 * the marker taps the absent students; everyone else counts present. One record per
 * attendance UNIT per day; re-submitting the same day overwrites it (editable until
 * end of day, O2). The server enforces the marker gate + the FULL-day calendar.
 *
 * The unit is the caller's Quran group (Class 1–5) or their Nursery/KG section — but
 * the roster is always rendered under CLASS/SECTION headings, because a Quran group
 * mixes sections and the school reads attendance class-wise (D-#278).
 */
import { SupportProfileRow } from "../../components/SupportProfileButton";
import React, { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useQuery, useMutation } from "urql";
import {
  ATTENDANCE_UNIT_ROSTER,
  ATTENDANCE_UNIT_DAY,
  ATTENDANCE_UNIT_EXAM_STATUS,
  MARK_ATTENDANCE_UNIT,
  AMEND_ATTENDANCE_UNIT,
} from "../../graphql/operations";
import type { AttendanceStackParamList } from "../../navigation/types";
import { Screen, H2, Body, Muted, Card, Chip, ChipRow, Button, Loader, EmptyState, ErrorBanner, Notice } from "../../components/ui";
import { STR, bnNum, classLevelLabel } from "../../lib/labels";
import { useTodayKey } from "../../lib/useTodayKey";
import { friendlyError } from "../../lib/errors";
import { useToast } from "../../state/ToastContext";
import { useMistakeReason } from "../../state/MistakeReasonContext";
import { useAuth } from "../../auth/AuthContext";
import { space } from "../../theme/tokens";
import { personName } from "../../lib/personName";

type Props = NativeStackScreenProps<AttendanceStackParamList, "MarkAttendance">;

export default function MarkAttendanceScreen({ route, navigation }: Props): React.ReactElement {
  const { unitType, unitId, title, dateKey, amend } = route.params;
  const [absent, setAbsent] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const { askMistakeReason } = useMistakeReason();
  const { user, can } = useAuth();

  // A screen opened for TODAY and left open overnight (a restored browser tab, a
  // resumed app) must move to the new day by itself — its first submit of the morning
  // otherwise goes out with yesterday's date and the server refuses it as locked
  // (owner report 2026-10-20). A day the marker deliberately opened in the past stays.
  const today = useTodayKey();
  const openedForToday = useRef(dateKey === today);
  useEffect(() => {
    if (!amend && openedForToday.current && dateKey < today) navigation.setParams({ dateKey: today });
  }, [today]); // eslint-disable-line react-hooks/exhaustive-deps
  // The marker's own path cannot write a past day (O2) — say so instead of offering
  // a submit that can only fail. The Principal/Office amend path is unaffected.
  const pastDayLocked = !amend && dateKey < today;

  // A new date is a new record: never carry the previous day's taps across.
  useEffect(() => {
    setAbsent(new Set());
  }, [dateKey]);

  const [rosterQ, refetchRoster] = useQuery({ query: ATTENDANCE_UNIT_ROSTER, variables: { unitType, unitId, dateKey } });
  const [dayQ, refetchDay] = useQuery({
    query: ATTENDANCE_UNIT_DAY,
    variables: { unitType, unitId, dateKey },
    requestPolicy: "network-only",
  });
  // D-#1709: on an exam-period day the exam itself is the attendance, so the form gives way to a notice.
  const [examQ] = useQuery({
    query: ATTENDANCE_UNIT_EXAM_STATUS,
    variables: { unitType, unitId, dateKey },
    pause: !!amend,
    requestPolicy: "network-only",
  });
  const examStatus = amend ? "NONE" : (examQ.data?.attendanceUnitExamStatus ?? "NONE");
  const [, mark] = useMutation(MARK_ATTENDANCE_UNIT);
  // D-#292: the Principal/Office path — any unit, today or a locked past day (audited).
  const [, amendMark] = useMutation(AMEND_ATTENDANCE_UNIT);

  const sections = rosterQ.data?.attendanceUnitRoster ?? [];
  const existing = dayQ.data?.attendanceUnitDay ?? null;
  const totalStudents = sections.reduce((n, s) => n + s.students.length, 0);

  // Prefill from the already-marked day (same-day edit, O2).
  useEffect(() => {
    if (existing) setAbsent(new Set(existing.absentStudentIds));
  }, [existing?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  function toggle(studentId: string): void {
    setAbsent((prev) => {
      const next = new Set(prev);
      if (next.has(studentId)) next.delete(studentId);
      else next.add(studentId);
      return next;
    });
  }

  async function onSubmit(): Promise<void> {
    // D-#944: changing a list you already submitted asks what happened. Someone else's
    // list (Office amending a marker's day) is the marker's to explain later.
    let correctionReason: { code: string; text: string } | null = null;
    if (existing && existing.markedBy === user?.id) {
      const before = new Set(existing.absentStudentIds);
      const changed = [...before].filter((id) => !absent.has(id)).length + [...absent].filter((id) => !before.has(id)).length;
      if (changed > 0) {
        correctionReason = await askMistakeReason({
          kind: "ATTENDANCE_CORRECTION",
          title: STR.smrAttFixTitle,
          // D-#1020: someone who is not told reads no "counted as a mistake" line.
          message: (can("staff_mistakes:view_own") ? STR.smrAttFixBody : STR.smrAttFixBodyQuiet).replace("{n}", bnNum(changed)),
          hideHint: !can("staff_mistakes:view_own"),
          submitLabel: STR.smrSendAndChange,
        });
        if (!correctionReason) return;
      }
    }
    setBusy(true);
    const vars = { unitType, unitId, dateKey, absentStudentIds: [...absent], correctionReason };
    const res = amend ? await amendMark(vars) : await mark(vars);
    setBusy(false);
    const day = amend
      ? (res.data as { amendAttendanceUnit?: unknown } | undefined)?.amendAttendanceUnit
      : (res.data as { markAttendanceUnit?: unknown } | undefined)?.markAttendanceUnit;
    if (res.error || !day) {
      toast.show(friendlyError(res.error), "danger");
      return;
    }
    toast.show(STR.attSubmitted, "ok");
    refetchDay({ requestPolicy: "network-only" });
  }

  const presentCount = totalStudents - absent.size;

  return (
    <Screen scroll>
      <H2>{title}</H2>
      <Muted>{dateKey} · {STR.attTapAbsent}</Muted>

      {examStatus !== "NONE" ? (
        <Notice message={examStatus === "EXAM" ? STR.attExamDayNotice : STR.attNoExamNotice} tone="info" />
      ) : rosterQ.error ? (
        <ErrorBanner
          message={friendlyError(rosterQ.error)}
          onRetry={() => refetchRoster({ requestPolicy: "network-only" })}
        />
      ) : rosterQ.fetching ? (
        <Loader label={STR.loading} />
      ) : totalStudents === 0 ? (
        <EmptyState message={STR.empty} />
      ) : (
        <>
          <Card style={{ marginTop: space(3) }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              <Body style={{ flexShrink: 1 }}>
                {STR.attPresentWord}: <Body style={{ fontWeight: "700" }}>{bnNum(presentCount)}</Body>
              </Body>
              <Body style={{ flexShrink: 1 }}>
                {STR.attAbsentWord}: <Body style={{ fontWeight: "700" }}>{bnNum(absent.size)}</Body>
              </Body>
            </View>
            {existing ? <Muted style={{ marginTop: space(1) }}>✓ {STR.attMarked}</Muted> : null}
          </Card>

          {/* One card per class/section — a Quran group's roster still reads class-wise. */}
          {sections.map((section) => (
            <Card key={section.sectionId}>
              <Body style={{ fontWeight: "700", marginBottom: space(2) }}>
                {classLevelLabel(section.classLevel)}
                {section.sectionNameBn ? ` — ${section.sectionNameBn}` : ""}
                {" · "}
                {bnNum(section.students.length)} {STR.attStudentsWord}
              </Body>
              <ChipRow>
                {section.students.map((s) => (
                  <Chip
                    key={s.studentId}
                    label={`${personName(s)}${absent.has(s.studentId) ? " ✗" : ""}`}
                    selected={!absent.has(s.studentId)}
                    onPress={() => toggle(s.studentId)}
                  />
                ))}
              </ChipRow>
              {/* D-#1557: a leaf beside each child with a support profile (readers only). */}
              <SupportProfileRow students={section.students.map((s) => ({ id: s.studentId, name: personName(s) }))} via="ATTENDANCE" />
            </Card>
          ))}

          {pastDayLocked ? (
            <>
              <Notice message={STR.attPastDayNotice} tone="warn" />
              <Button title={STR.attMarkToday} onPress={() => navigation.setParams({ dateKey: today })} />
            </>
          ) : (
            <Button title={STR.attSubmit} onPress={onSubmit} loading={busy} />
          )}
          <View style={{ height: space(4) }} />
        </>
      )}
    </Screen>
  );
}
