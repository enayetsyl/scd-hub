/**
 * ClassTestPublishScreen (CT-5 + CT-8 approval gate, tracker:write / roster:manage) —
 * the release surface, role-aware:
 *   • Teacher (tracker:write): SUBMIT the exam for release / RECALL a pending submission.
 *     Submitting does NOT reach guardians.
 *   • Office/Principal (roster:manage): APPROVE & release (→ guardian delivery: wa.me +
 *     in-app), SEND BACK with a reason (→ draft), or UNPUBLISH. Only the admin sends the
 *     wa.me messages (ADR-003 manual send). A re-publish notifies only guardians whose result was not yet published
 *     or whose marks changed (owner 2026-11-30).
 * Per-row status: Draft → Pending approval → Published.
 */
import React, { useMemo, useState } from "react";
import { Linking, ScrollView, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useQuery, useMutation, type CombinedError } from "urql";
import {
  CLASS_TEST_ROSTER_QUERY,
  CLASS_TEST_RESULTS_QUERY,
  PUBLISH_CLASS_TEST_EXAM,
  UNPUBLISH_CLASS_TEST_RESULT,
  UNPUBLISH_CLASS_TEST_EXAM,
  SUBMIT_CLASS_TEST_EXAM,
  RECALL_CLASS_TEST_EXAM,
  SEND_BACK_CLASS_TEST_EXAM,
  CLASS_TEST_QUERY,
  type ClassTestPublishOutcomeT,
} from "../../graphql/classTest";
import { Screen, Card, Body, Muted, Button, Badge, Field, Loader, Notice } from "../../components/ui";
import { CT_RECHECK_QUERY } from "../../graphql/classTestRecheck";
import { CtRecheckPanel, ctrcFill } from "../../components/CtRecheckPanel";
import { CtScriptReminderSheet } from "../../components/CtScriptReminderSheet";
import { STR, hwSubjectLabel, ctUnitLabel, bnNum } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { useSectionNames } from "../../lib/useSectionNames";
import { useAuth } from "../../auth/AuthContext";
import { space } from "../../theme/tokens";
import type { ClassTestStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<ClassTestStackParamList, "ClassTestPublish">;

export default function ClassTestPublishScreen({ route }: Props): React.ReactElement {
  const { testId, title } = route.params;
  // CT-8 role split: teacher submits; Office/Principal (roster:manage) approve + send WhatsApp.
  const { role, can, user } = useAuth();
  // PM: approve / send back / WhatsApp = class_test:publish; withdraw = class_test:revoke;
  // the teacher's submit / recall = class_test:enter_results (the same actions the server checks).
  const isAdmin = can("class_test:publish");
  const canRevoke = can("class_test:revoke");
  const canEnter = can("class_test:enter_results");

  const [testQ] = useQuery({ query: CLASS_TEST_QUERY, variables: { id: testId } });
  const test = testQ.data?.classTest ?? null;
  // A teacher who also holds the OFFICE template carries roster:manage, and this screen
  // used to offer EITHER the teacher's submit OR the office's approve — so on their OWN
  // test they saw only Approve, which the server refuses until someone submits (owner
  // report 2026-09-28: Tazkir, Class 5 English Test 5, "I don't have submit option").
  // The test's own teacher always gets the teacher leg; the office leg sits beside it.
  const ownsTest = !!test && !!user && (test.teacherId === user.id || test.requestedBy === user.id);
  const showTeacherLeg = canEnter && (!isAdmin || ownsTest);
  // The EXAM's roster, not the section's current students: a pre-split test on the
  // emptied সম্মিলিত (and a group exam) has none, so every row showed a raw id.
  const [studentsQ] = useQuery({ query: CLASS_TEST_ROSTER_QUERY, variables: { testId }, pause: !test });
  const nameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of studentsQ.data?.classTestRoster ?? []) m.set(s.id, s.name);
    return m;
  }, [studentsQ.data]);
  const sectionName = useSectionNames();
  const [resultsQ, refetch] = useQuery({ query: CLASS_TEST_RESULTS_QUERY, variables: { testId }, requestPolicy: "cache-and-network" });
  const results = resultsQ.data?.classTestResults ?? [];
  // CT-RC: the unusual marks — the teacher must tick each before Submit; the approver
  // ticks "I have looked at them" before Approve (both enforced by the server too).
  const [recheckQ, refetchRecheck] = useQuery({ query: CT_RECHECK_QUERY, variables: { testId }, requestPolicy: "cache-and-network" });
  const recheck = recheckQ.data?.classTestRecheck ?? null;
  const unconfirmed = recheck?.rules.enabled ? recheck.unconfirmedCount : 0;
  const flagsAwaiting = recheck?.rules.enabled ? recheck.awaitingApprovalCount : 0;
  const [reviewed, setReviewed] = useState(false);
  const [scriptPopup, setScriptPopup] = useState(false);

  const [, publishExam] = useMutation(PUBLISH_CLASS_TEST_EXAM);
  const [, unpublishOne] = useMutation(UNPUBLISH_CLASS_TEST_RESULT);
  const [, unpublishExam] = useMutation(UNPUBLISH_CLASS_TEST_EXAM);
  const [, submitExam] = useMutation(SUBMIT_CLASS_TEST_EXAM);
  const [, recallExam] = useMutation(RECALL_CLASS_TEST_EXAM);
  const [, sendBackExam] = useMutation(SEND_BACK_CLASS_TEST_EXAM);

  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ClassTestPublishOutcomeT | null>(null);
  const [sendBackOpen, setSendBackOpen] = useState(false);
  const [sendBackReason, setSendBackReason] = useState("");

  const refresh = (): void => {
    refetch({ requestPolicy: "network-only" });
    refetchRecheck({ requestPolicy: "network-only" });
  };

  async function run(fn: () => Promise<{ error?: CombinedError; data?: unknown }>, okMsg: string): Promise<unknown> {
    setError(null);
    setOk(null);
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (res.error) {
      setError(friendlyError(res.error));
      return null;
    }
    setOk(okMsg);
    refresh();
    return res.data;
  }

  async function onApprove(): Promise<void> {
    const data = (await run(() => publishExam({ testId, flagsReviewed: reviewed || null }), STR.ctPublishedSummary)) as
      | { publishClassTestExam: ClassTestPublishOutcomeT }
      | null;
    if (data) setOutcome(data.publishClassTestExam);
  }

  async function onSendBack(): Promise<void> {
    const done = await run(() => sendBackExam({ testId, reason: sendBackReason.trim() }), STR.ctSentBack);
    if (done) {
      setSendBackOpen(false);
      setSendBackReason("");
    }
  }

  // Nothing entered yet ⇒ neither submit nor approve can do anything: the server
  // throws "No results entered for this exam". That guard is right, but letting the
  // button be pressed turns a foreseeable empty state into a server error (and, until
  // the observability fix, a GlitchTip alert). Gate it here instead.
  // `resultsQ.fetching` guard: an in-flight first load must not look "empty".
  const hasResults = results.length > 0;
  const resultsUnknown = resultsQ.fetching && results.length === 0;
  const blockEmpty = !hasResults && !resultsUnknown;

  // Exam-level status: any pending (submitted, not published) row?
  const anySubmitted = results.some((r) => r.submittedAt && !r.publishedAt);
  const anyPublished = results.some((r) => !!r.publishedAt);
  // The teacher's leg is DONE once EVERY entered row carries a submittedAt (a
  // published row was submitted first). A live "প্রকাশের জন্য জমা দিন" button after
  // that reads as "your submission never landed" — the owner's report. It goes
  // inert and says so; Recall is the way back, and a row entered AFTER the submit
  // leaves this false so the rest can still be sent.
  const allSubmitted = hasResults && results.every((r) => !!r.submittedAt || !!r.publishedAt);
  const sentBackReason = results.find((r) => r.sendBackReason)?.sendBackReason ?? null;
  // The teacher ticks while their rows are still open; the approver reviews a submission.
  const recheckMode: "teacher" | "approver" = showTeacherLeg && (!isAdmin || !allSubmitted) ? "teacher" : "approver";

  async function onScriptAck(): Promise<void> {
    // Close either way: a refusal shows its reason on the screen behind the pop-up.
    await run(() => submitExam({ testId, scriptReminderAck: true }), STR.ctSubmittedForApproval);
    setScriptPopup(false);
  }

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4) }}>
        <Card>
          <Body style={{ fontWeight: "700" }}>{title}</Body>
          {/* Same reason as the results grid: this is the surface where Office/Principal
              APPROVE a release, so the class must be on screen before they press it
              (owner ask 2026-08-02). */}
          {test ? (
            <Muted>
              {ctUnitLabel(test, sectionName(test.sectionId))} · {hwSubjectLabel(test.subject)} · {STR.ctTotalMarks}{" "}
              {bnNum(test.totalMarks)} · {STR.ctPassMark} {bnNum(test.passMark)}
            </Muted>
          ) : null}
          {/* Whose marks the approver is releasing (owner ask 2026-10-20). */}
          {test?.teacherName ? <Muted>{STR.ctSubjectTeacher}: {test.teacherName}</Muted> : null}

          {showTeacherLeg ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
              <Button
                title={allSubmitted ? STR.ctSubmittedForApproval : STR.ctSubmitForRelease}
                onPress={() => setScriptPopup(true)}
                loading={busy}
                disabled={busy || blockEmpty || allSubmitted || unconfirmed > 0}
              />
              <Button title={STR.ctRecall} variant="ghost" onPress={() => void run(() => recallExam({ testId }), STR.ctRecall)} disabled={busy} />
            </View>
          ) : null}
          {isAdmin ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
              <Button
                title={STR.ctApproveRelease}
                onPress={onApprove}
                loading={busy}
                disabled={busy || blockEmpty || (flagsAwaiting > 0 && !reviewed)}
              />
              <Button title={STR.ctSendBack} variant="secondary" onPress={() => setSendBackOpen((v) => !v)} disabled={busy} />
              {canRevoke ? (
                <Button title={STR.ctUnpublishAll} variant="ghost" onPress={() => void run(() => unpublishExam({ testId }), STR.ctUnpublishedBadge)} disabled={busy} />
              ) : null}
            </View>
          ) : null}

          {/* Say WHY the action is unavailable — a disabled button with no reason is
              its own support ticket. */}
          {blockEmpty ? <Muted style={{ marginTop: space(2) }}>{STR.ctNoResultsYet}</Muted> : null}
          {showTeacherLeg && !allSubmitted && unconfirmed > 0 ? (
            <Muted style={{ marginTop: space(2) }}>{ctrcFill(STR.ctrcRemaining, { n: bnNum(unconfirmed) })}</Muted>
          ) : null}
          {isAdmin && flagsAwaiting > 0 && !reviewed ? <Muted style={{ marginTop: space(2) }}>{STR.ctrcReviewFirst}</Muted> : null}
          {/* Same rule for the teacher's own disabled submit: say that it is already in,
              and name the way back (recall) rather than leaving a dead button. */}
          {showTeacherLeg && allSubmitted && !blockEmpty ? (
            <Muted style={{ marginTop: space(2) }}>
              {anyPublished ? STR.ctPublishedBadge : STR.ctSubmittedLocked}
            </Muted>
          ) : null}

          {/* Admin send-back reason (D-A: reason required) */}
          {isAdmin && sendBackOpen ? (
            <View style={{ marginTop: space(2) }}>
              <Field label={STR.ctSendBackReason} value={sendBackReason} onChangeText={setSendBackReason} />
              <Button title={STR.ctSendBack} onPress={onSendBack} loading={busy} disabled={busy || !sendBackReason.trim()} />
            </View>
          ) : null}

          {/* Exam-level state hints */}
          <View style={{ marginTop: space(2) }}>
            {anyPublished ? <Badge text={STR.ctPublishedBadge} tone="ok" /> : anySubmitted ? <Badge text={STR.ctPendingApproval} tone="brand" /> : <Badge text={STR.ctUnpublishedBadge} tone="muted" />}
          </View>
          {sentBackReason ? <Notice message={`${STR.ctSentBack}: ${sentBackReason}`} tone="warn" /> : null}
        </Card>

        {ok ? <Notice message={ok} tone="ok" /> : null}
        {error ? <Notice message={error} tone="danger" /> : null}

        <CtRecheckPanel
          testId={testId}
          data={recheck}
          mode={recheckMode}
          onChanged={refresh}
          reviewed={reviewed}
          onReviewedChange={isAdmin ? setReviewed : undefined}
        />

        {outcome ? (
          <Card>
            <Body style={{ fontWeight: "700" }}>
              {STR.ctPublishedSummary}: {bnNum(outcome.recipients.length)} · {STR.ctUnreachable}: {bnNum(outcome.unreachableCount)}
            </Body>
            {outcome.recipients.length === 0 ? <Notice message={STR.ctNothingNew} tone="info" /> : null}
            {!isAdmin ? <Notice message={STR.ctWaAdminOnly} tone="info" /> : null}
            {outcome.recipients.map((r) => (
              <View key={r.studentId} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: space(2) }}>
                <View style={{ flexShrink: 1 }}>
                  <Body>{r.studentName}</Body>
                  <Muted>{r.unreachableByWa ? STR.ctUnreachable : ""}</Muted>
                </View>
                {r.waLink && isAdmin ? <Button title={STR.ctOpenWa} variant="secondary" onPress={() => void Linking.openURL(r.waLink as string)} /> : null}
              </View>
            ))}
          </Card>
        ) : null}

        {resultsQ.fetching ? (
          <Loader label={STR.loading} />
        ) : results.length === 0 ? (
          <Card>
            <Muted>{STR.ctNoEntered}</Muted>
          </Card>
        ) : (
          results.map((r) => {
            const published = !!r.publishedAt;
            const pending = !!r.submittedAt && !published;
            return (
              <Card key={r.id}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <View style={{ flexShrink: 1 }}>
                    <Body style={{ fontWeight: "700" }}>{nameById.get(r.studentId) ?? r.studentId}</Body>
                    <Muted>
                      {r.status === "ABSENT" ? STR.ctAbsent : `${bnNum(r.marks ?? 0)}/${bnNum(r.totalMarks)}`}
                      {published ? ` · ${STR.ctPublishedVersion} ${bnNum(r.publishedVersion)}` : ""}
                    </Muted>
                  </View>
                  <Badge
                    text={published ? STR.ctPublishedBadge : pending ? STR.ctPendingApproval : STR.ctUnpublishedBadge}
                    tone={published ? "ok" : pending ? "brand" : "muted"}
                  />
                </View>
                {/* Admin can retract a single released student (per-student override). */}
                {canRevoke && published ? (
                  <View style={{ marginTop: space(2) }}>
                    <Button
                      title={STR.ctUnpublish}
                      variant="ghost"
                      onPress={() => void run(() => unpublishOne({ testId, studentId: r.studentId }), STR.ctUnpublishedBadge)}
                      disabled={busy}
                    />
                  </View>
                ) : null}
              </Card>
            );
          })
        )}
      </ScrollView>
      <CtScriptReminderSheet visible={scriptPopup} busy={busy} onBack={() => setScriptPopup(false)} onConfirm={() => void onScriptAck()} />
    </Screen>
  );
}
