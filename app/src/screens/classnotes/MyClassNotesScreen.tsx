/**
 * MyClassNotesScreen (UX-8 → DE-4, D-#266/#477) — the teacher's ONE screen for the
 * day. The routine already knows which periods the caller taught, so this screen
 * never asks for class/subject/date: it lists the caller's OWN periods for the
 * chosen date (the UX-4 `myDay` read — cover-overlaid, day-type-filtered,
 * view-enriched), and each period card takes the whole entry for that period.
 *
 * DE-4 (D-#477): the card no longer merely LINKS an already-declared item — it
 * declares one. "যা পড়ালাম" plus বাড়ির কাজ আছে/নেই, with topics, description, time
 * and question count, all submitted in a single `publishClassNote` call that
 * reuses the existing tracker services server-side. A subject teacher who taught
 * five periods now fills five cards on one screen instead of touring three.
 *
 * What did NOT move: the class teacher's daily 120-minute reconciliation
 * (`confirmHomeworkDay`) stays its own screen — it is a different role's job,
 * across all subjects at once, and a single subject teacher cannot see whether the
 * day's total is over the ceiling. `DeclareHomeworkScreen` stays the admin /
 * back-date / edit-an-issued-item path; `DailyNoteScreen` stays the group-based
 * admin/cover/Principal path.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, View, RefreshControl } from "react-native";
import { useFocusEffect, useRoute } from "@react-navigation/native";
import { useClient, useMutation, useQuery } from "urql";
import {
  MY_DAY_QUERY,
  CLASS_NOTES_FOR_DATE_QUERY,
  PUBLISH_CLASS_NOTE,
  UPDATE_CLASS_NOTE,
  HOMEWORK_DAY_TALLY,
  HOMEWORK_TOPICS_QUERY,
  HW_NIL_DECLARATIONS,
  LESSON_PLAN_QUESTION_SETTING_QUERY,
  type ClassNoteHomeworkIn,
  type LessonPlanIn,
  type LessonPlanSessionT,
  type RoutineSlotT,
} from "../../graphql/operations";
import { LessonPlanBlock, deliverySummary, lessonPlanError } from "../../components/LessonPlanBlock";
import { ClassNotePublishSheet, type PublishPreview } from "../../components/ClassNotePublishSheet";
import {
  applyPlanFill,
  keepsPlanText,
  planFill,
  planHomeworkHints,
  refilledFields,
  refillFromPlan,
  refillReplacesTyped,
  replacedHomework,
  seedFromDay,
  sendsHomeworkFiles,
  teacherLines,
  touch,
  type NoteField,
  type NoteForm,
  type PlanFillSession,
} from "../../lib/lessonAutofill";
import { HomeworkFromLessonLink } from "../../components/HomeworkFromLessonLink";
import {
  Screen,
  Body,
  Muted,
  Card,
  Field,
  Button,
  Badge,
  Chip,
  ChipRow,
  Select,
  Loader,
  ErrorBanner,
  EmptyState,
  Notice,
} from "../../components/ui";
import { ClassNoteAttachments, type AttachmentRef } from "../../components/ClassNoteAttachments";
import { DateField } from "../../components/DateField";
import { AssignmentDeliverBlock } from "../../components/AssignmentDeliverBlock";
import { useAuth } from "../../auth/AuthContext";
import { STR, bnNum, dayTypeLabel, routineSubjectLabel, hwNilReasonLabel, HW_NIL_REASONS } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { usePullRefresh } from "../../lib/useRefresh";
import { mentionsHomework } from "../../lib/homeworkText";
import { useConfirm } from "../../state/ConfirmContext";
import { useToast } from "../../state/ToastContext";
import { space } from "../../theme/tokens";
import { dateKey } from "../../lib/dates";

const todayISO = (): string => dateKey();

/** Quran is out of the homework tracker entirely (D-#36), and a subject-group
 *  period has no section to declare against — the server refuses both. */
function canCarryHomework(slot: RoutineSlotT): boolean {
  return slot.groupType === "section" && !!slot.classId && slot.subject !== "QURAN";
}

/** Session plans exist only for section periods of Classes 1–6 (D-#820; Class 6 from YC-3); the server has the final say. */
function mayHavePlan(slot: RoutineSlotT): boolean {
  return canCarryHomework(slot) && (slot.classLevel ?? 0) >= 1 && (slot.classLevel ?? 0) <= 6;
}


/** What makes a declared item "the same" for this card. */
function itemKey(it: { itemId: string; description: string | null; topTags?: string[]; qCount: number | null; timeDecl: number } | null): string {
  return it ? JSON.stringify([it.itemId, it.description, it.topTags, it.qCount, it.timeDecl]) : "";
}

/**
 * One period card: the published note, or the inline entry box for the whole
 * period — what was taught AND the day's homework.
 */
function PeriodNoteCard({ slot, date }: { slot: RoutineSlotT; date: string }): React.ReactElement {
  const toast = useToast();
  const { confirmAction } = useConfirm();
  const client = useClient();
  const { can } = useAuth();
  const [open, setOpen] = useState(false);
  const [taught, setTaught] = useState("");
  const [taughtError, setTaughtError] = useState<string | undefined>(undefined);
  const [hwItemId, setHwItemId] = useState<string | null>(null);
  const [files, setFiles] = useState<AttachmentRef[]>([]);
  const filesTouched = useRef(false);
  const [busy, setBusy] = useState(false);

  // DE-4 homework block. `hwMode` null = the teacher has not answered yet; the
  // publish button stays disabled until they do, because "no homework today" is a
  // real declaration (D-#299) and silence is not.
  const [hwMode, setHwMode] = useState<"DECLARE" | "NIL" | null>(null);
  const [topics, setTopics] = useState<string[]>([]);
  const [hwDesc, setHwDesc] = useState("");
  const [qCount, setQCount] = useState("");
  const [timeDecl, setTimeDecl] = useState("20");
  const [nilReason, setNilReason] = useState<string | null>(null);
  const [hwError, setHwError] = useState<string | undefined>(undefined);

  // LP-1 (D-#820/#821): which session plan(s) this period taught. `lpApplies` is reported by the
  // block — a period with no lesson plan needs no answer. `lpEdit` = correcting the marks only
  // (updateClassNote; no guardian re-notify, unlike a re-publish).
  const [lessonPlan, setLessonPlan] = useState<LessonPlanIn | null>(null);
  const [lpApplies, setLpApplies] = useState(false);
  const [lpError, setLpError] = useState<string | undefined>(undefined);
  const [lpEdit, setLpEdit] = useState(false);
  // Auto-fill from the picked session plan(s). `touched` = fields the teacher changed (never refilled).
  const [picked, setPicked] = useState<Array<LessonPlanSessionT & { finished: boolean }>>([]);
  const touched = useRef(new Set<NoteField>());
  // R3: the plan homework texts put on this card — while some of one is left, the count is optional.
  const [planTexts, setPlanTexts] = useState<string[]>([]);
  // Just published: the note list still shows "no note" until the refetch lands, so nothing is filled.
  const [awaitingNote, setAwaitingNote] = useState(false);
  const [preview, setPreview] = useState<PublishPreview | null>(null);
  const [, updateNote] = useMutation(UPDATE_CLASS_NOTE);
  // D-#952: the school switch (default off) — off, the published card offers no session correction.
  // One cached query shared by every period card.
  const [lpSwitchQ] = useQuery({ query: LESSON_PLAN_QUESTION_SETTING_QUERY, variables: {} });
  const lpQuestionOn = lpSwitchQ.data?.lessonPlanQuestionSetting?.on === true;

  const [notesQ, refetchNotes] = useQuery({
    query: CLASS_NOTES_FOR_DATE_QUERY,
    variables: { groupType: slot.groupType, groupId: slot.groupId, date },
  });
  const note = (notesQ.data?.classNotesForDate ?? []).find((n) => n.slotId === slot.id);
  const [, publish] = useMutation(PUBLISH_CLASS_NOTE);
  useEffect(() => {
    if (note) setAwaitingNote(false);
  }, [note]);

  const isSection = canCarryHomework(slot);
  // The homework block is offered only to a caller who could actually write it —
  // the server gates the half independently either way (D-#477).
  const mayDeclare = isSection && can("homework:declare");

  // The day's already-declared items for this slot's section+subject.
  const tallyVars = { sectionId: slot.groupId, classId: slot.classId ?? "", date };
  const [tallyQ, refetchTally] = useQuery({
    query: HOMEWORK_DAY_TALLY,
    variables: tallyVars,
    requestPolicy: lpQuestionOn ? "network-only" : undefined,
    pause: !isSection || (!open && !note?.homeworkItemId),
  });
  const dayItems = (tallyQ.data?.homeworkDayTally?.items ?? []).filter((it) => it.subject === slot.subject);

  // The nil declarations for the day, so a card that already said "no homework"
  // reopens on that answer instead of looking unanswered.
  const [nilQ, refetchNil] = useQuery({
    query: HW_NIL_DECLARATIONS,
    variables: tallyVars,
    requestPolicy: lpQuestionOn ? "network-only" : undefined,
    pause: !isSection || !open,
  });
  const nilForSubject = (nilQ.data?.homeworkNilDeclarations ?? []).find((n) => n.subject === slot.subject) ?? null;
  // Never fill over what was declared since: read the day's answer again on every open.
  useEffect(() => {
    if (!open || !isSection || !lpQuestionOn) return;
    refetchTally({ requestPolicy: "network-only" });
    refetchNil({ requestPolicy: "network-only" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, lpQuestionOn]);

  // Topic catalog for (subject, classLevel) — the same read the declare screen uses.
  const [topicsQ, refetchTopics] = useQuery({
    query: HOMEWORK_TOPICS_QUERY,
    variables: { subject: slot.subject, classLevel: slot.classLevel ?? 0 },
    pause: !open || !mayDeclare || slot.classLevel == null,
  });
  const topicOptions = topicsQ.data?.homeworkTopics ?? [];

  // Exactly one declared item → link silently; the Select appears only for >1.
  useEffect(() => {
    if (open && dayItems.length === 1) setHwItemId(dayItems[0].itemId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, dayItems.length]);

  const fill = planFill(picked as PlanFillSession[]);
  const hwHints = planHomeworkHints(picked as PlanFillSession[]);
  const fillKey = JSON.stringify(fill);
  // Only on a note not yet published; homework only once the day is known to have no answer of its own.
  const mayFill = open && !awaitingNote && !!notesQ.data && !note && lpApplies;
  const homeworkFree =
    mayDeclare &&
    !!tallyQ.data && !tallyQ.fetching && !!nilQ.data && !nilQ.fetching &&
    dayItems.length === 0 && !nilForSubject;
  const mine = dayItems[0] ?? null;
  const dayAnswerKey = JSON.stringify([itemKey(mine), nilForSubject?.reason ?? null]);
  // The day's answer as last read successfully (a failed read in between must not look like a change).
  const lastItem = useRef(itemKey(null));
  const lastNil = useRef<string | null>(null);
  if (tallyQ.data) lastItem.current = itemKey(mine);
  if (nilQ.data) lastNil.current = nilForSubject?.reason ?? null;
  const switchOn = lpQuestionOn || lpApplies;

  function setForm(f: NoteForm): void {
    setTaught(f.taught);
    setHwMode(f.hwMode);
    setTopics(f.topics);
    setHwDesc(f.hwDesc);
    setTimeDecl(f.timeDecl);
    setQCount(f.qCount);
  }
  const form: NoteForm = { taught, hwMode, topics, hwDesc, timeDecl, qCount };

  // One effect for both sources, so neither writes over the other: the picked plan sessions, then
  // whatever the day already has (also when it appears while the card is open — a double period).
  useEffect(() => {
    if (!open) return;
    let next = form;
    if (mayFill) next = applyPlanFill(next, fill, touched.current, homeworkFree);
    // Switch off: as before — only a card with no answer yet takes the day's, whole.
    if (mayDeclare && (mine || nilForSubject) && (switchOn || next.hwMode === null)) {
      const kept = switchOn ? touched.current : new Set<NoteField>();
      next = seedFromDay(next, kept, mine, !!nilForSubject);
      if (!mine && nilForSubject && !kept.has("hwMode")) setNilReason(nilForSubject.reason);
    }
    setForm(next);
    if (mayFill && homeworkFree && fill.homework && !touched.current.has("hwMode")) setPlanTexts((cur) => [...new Set([...cur, fill.homework])]);
    // Runs when a source changes, never on the teacher's typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mayDeclare, mayFill, homeworkFree, fillKey, dayAnswerKey]);

  // Declared AFTER the fill above, so its pick wins when both run together.
  // A catalog of ONE (English Class 1-4 has only the general topic) is not a choice —
  // pick it, rather than leave a lone unlabelled chip the teacher reads as a note and
  // then a "Topics required" refusal on Publish (owner report, Class 4, 2026-09-29).
  useEffect(() => {
    const only = topicOptions.length === 1 ? topicOptions[0] : null;
    if (hwMode === "DECLARE" && only && only.subject === slot.subject && topics.length === 0) {
      setTopics([only.code]);
    }
  }, [hwMode, topicOptions, topics.length, slot.subject]);

  // A day that already has its homework answer (or one not read yet): "bring again" restores the text only.
  const refillSource = homeworkFree ? fill : { ...fill, homework: "" };
  async function refill(): Promise<void> {
    if (
      refillReplacesTyped(form, refillSource, touched.current) &&
      !(await confirmAction({ title: STR.lpRefill, message: STR.lpRefillConfirm, confirmLabel: STR.lpRefill, tone: "primary" }))
    ) {
      return;
    }
    for (const f of refilledFields(refillSource)) touched.current.delete(f);
    setForm(refillFromPlan(form, refillSource));
    if (refillSource.homework) setPlanTexts((cur) => [...new Set([...cur, refillSource.homework])]);
  }

  // R3: the question count is optional while the homework is still the plan's (or an item saved without one).
  const qCountOptional =
    planTexts.some((t) => keepsPlanText(t, hwDesc)) ||
    (!!mine && mine.qCount == null && keepsPlanText(mine.description, hwDesc));
  const flaggedLines = (lpQuestionOn || lpApplies) && hwMode === "DECLARE" ? teacherLines(hwDesc) : [];

  function toggleTopic(code: string): void {
    touch(touched.current, "topics");
    setTopics((cur) => (cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code]));
  }

  /** Build the homework payload, or an error message naming the missing field. */
  function buildHomework(): { hw?: ClassNoteHomeworkIn; error?: string } {
    if (!mayDeclare || hwMode === null) return {};
    if (hwMode === "NIL") {
      if (!nilReason) return { error: STR.hwNilPickReason };
      return { hw: { mode: "NIL", reason: nilReason } };
    }
    if (topics.length === 0) return { error: `${STR.hwTopTags} — ${STR.fieldRequired}` };
    if (!hwDesc.trim()) return { error: STR.hwDescRequired };
    const q = qCountOptional && !qCount.trim() ? null : parseInt(qCount, 10);
    if (q !== null && !Number.isFinite(q)) return { error: `${STR.hwQCount} — ${STR.fieldRequired}` };
    const t = parseInt(timeDecl, 10);
    return {
      hw: {
        mode: "DECLARE",
        topTags: topics,
        description: hwDesc.trim(),
        ...(q !== null ? { qCount: q } : {}),
        timeDecl: Number.isFinite(t) ? t : undefined,
        ...(sendsHomeworkFiles(filesTouched.current, !!tallyQ.data, mine) ? { attachmentIds: files.map((f) => f.fileId) } : {}),
      },
    };
  }

  /** The session titles stand in for "যা পড়ালাম" when the teacher left it empty. */
  function taughtText(): string {
    if (taught.trim()) return taught.trim();
    if (!lpApplies || !lessonPlan?.sessions?.length) return "";
    return lpTitles.join("\n");
  }
  const [lpTitles, setLpTitles] = useState<string[]>([]);

  async function saveLessonOnly(): Promise<void> {
    if (!note) return;
    const err = lessonPlanError(lessonPlan);
    setLpError(err ?? undefined);
    if (err) {
      toast.show(err, "danger");
      return;
    }
    setBusy(true);
    const res = await updateNote({ id: note.id, lessonPlan });
    setBusy(false);
    if (res.error || !res.data?.updateClassNote) {
      toast.show(friendlyError(res.error), "danger");
      return;
    }
    toast.show(STR.lpSaved, "ok");
    setLpEdit(false);
    setLessonPlan(null);
    refetchNotes({ requestPolicy: "network-only" });
  }

  async function submit(): Promise<void> {
    setTaughtError(undefined);
    setHwError(undefined);
    setLpError(undefined);
    if (lpApplies) {
      const err = lessonPlanError(lessonPlan);
      if (err) {
        setLpError(err);
        toast.show(err, "danger");
        return;
      }
    }
    const summary = taughtText();
    if (!summary) {
      const msg = `${STR.rtTaughtSummary} — ${STR.fieldRequired}`;
      setTaughtError(msg);
      toast.show(msg, "danger");
      return;
    }
    // The day's homework may have been declared elsewhere since this card read it.
    if (switchOn && mayDeclare) {
      const before = { item: lastItem.current, nil: lastNil.current };
      setBusy(true);
      const fresh = await client.query(HOMEWORK_DAY_TALLY, tallyVars, { requestPolicy: "network-only" }).toPromise();
      const freshNil = await client.query(HW_NIL_DECLARATIONS, tallyVars, { requestPolicy: "network-only" }).toPromise();
      setBusy(false);
      if (!fresh.data || !freshNil.data) {
        toast.show(friendlyError(fresh.error ?? freshNil.error), "danger");
        return;
      }
      const item = (fresh.data.homeworkDayTally?.items ?? []).find((it) => it.subject === slot.subject) ?? null;
      const nil = (freshNil.data.homeworkNilDeclarations ?? []).find((n) => n.subject === slot.subject)?.reason ?? null;
      if (itemKey(item) !== before.item || nil !== before.nil) {
        refetchTally({ requestPolicy: "network-only" });
        refetchNil({ requestPolicy: "network-only" });
        toast.show(STR.cnHwChanged, "danger");
        return;
      }
    }
    const { hw, error } = buildHomework();
    if (error) {
      setHwError(error);
      toast.show(error, "danger");
      return;
    }
    // With the switch on, every publish and re-publish is read and ticked first.
    if (switchOn) {
      setPreview({
        taught: summary,
        homework: hw ?? null,
        linkedHomework: hw ? null : dayItems.find((it) => it.itemId === hwItemId)?.description ?? null,
        unanswered: mayDeclare && hwMode === null,
        replaces: hw?.mode === "DECLARE" ? replacedHomework(mine, hw.description) : null,
        attachmentCount: files.length,
      });
      return;
    }
    await send(summary, hw);
  }

  async function send(summary: string, hw: ClassNoteHomeworkIn | null | undefined): Promise<void> {
    setBusy(true);
    const res = await publish({
      slotId: slot.id,
      date,
      taughtSummaryBn: summary,
      // When the card declares homework the server links what it created; the
      // manual link is only for the pick-an-existing-item path.
      homeworkItemId: hw ? null : hwItemId,
      attachmentIds: files.map((f) => f.fileId),
      homework: hw ?? null,
      lessonPlan: lpApplies ? lessonPlan : null,
    });
    setBusy(false);
    if (res.error || !res.data?.publishClassNote) {
      toast.show(friendlyError(res.error), "danger");
      return;
    }
    toast.show(STR.rtPublished, "ok");
    setAwaitingNote(true);
    setOpen(false);
    setTaught("");
    setHwItemId(null);
    setFiles([]);
    filesTouched.current = false;
    setHwMode(null);
    setTopics([]);
    setHwDesc("");
    setQCount("");
    setTimeDecl("20");
    setNilReason(null);
    setLessonPlan(null);
    setPicked([]);
    setPlanTexts([]);
    touched.current.clear();
    refetchNotes({ requestPolicy: "network-only" });
    refetchTally({ requestPolicy: "network-only" });
    refetchNil({ requestPolicy: "network-only" });
  }

  return (
    <Card>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <View style={{ flex: 1 }}>
          <Body style={{ fontWeight: "700" }}>
            {STR.rtPeriodN} {bnNum(slot.periodNumber)}
            {slot.startTime && slot.endTime ? ` · ${bnNum(slot.startTime)}–${bnNum(slot.endTime)}` : ""}
          </Body>
          <Muted>
            {routineSubjectLabel(slot.subject, slot.classLevel)}
            {slot.groupName ? ` · ${slot.groupName}` : ""}
          </Muted>
        </View>
        {note ? <Badge text={`✓ ${STR.rtPublished}`} tone="ok" /> : null}
      </View>

      {note && !open && lpEdit ? (
        <View style={{ marginTop: space(2), gap: space(1) }}>
          <LessonPlanBlock
            slotId={slot.id}
            date={date}
            value={lessonPlan}
            onChange={setLessonPlan}
            onApplies={setLpApplies}
            error={lpError}
          />
          <View style={{ flexDirection: "row", gap: space(2) }}>
            {lpApplies ? (
              <Button title={STR.lpSaveMarks} onPress={() => void saveLessonOnly()} loading={busy} disabled={busy} />
            ) : null}
            <Button
              title={STR.cancel}
              variant="ghost"
              onPress={() => {
                setLpEdit(false);
                setLessonPlan(null);
                setLpError(undefined);
              }}
            />
          </View>
        </View>
      ) : note && !open ? (
        <>
          <Muted style={{ marginTop: space(1) }}>{note.taughtSummaryBn}</Muted>
          {note.lessonDelivery ? (
            <Muted style={{ marginTop: 2 }}>📘 {deliverySummary(note.lessonDelivery)}</Muted>
          ) : null}
          {/* PR-D: build this lesson's homework (mastery on only). */}
          <HomeworkFromLessonLink
            sectionId={slot.groupType === "section" ? slot.groupId : null}
            subject={slot.subject}
            date={date}
            hasLesson={(note.lessonDelivery?.sessions.length ?? 0) > 0}
          />
          {note.homeworkItemId ? (
            <Muted style={{ marginTop: 2 }}>
              {STR.rtHomeworkId}: {dayItems.find((it) => it.itemId === note.homeworkItemId)?.hwId ?? "✓"}
            </Muted>
          ) : null}
          {note.attachmentIds.length > 0 ? (
            <Muted style={{ marginTop: 2 }}>
              {STR.cnAttachments}: {bnNum(note.attachmentIds.length)}
            </Muted>
          ) : null}
          {/* D-#336: the teacher edits their own note — the publish upsert
              (slotId+date) overwrites and RE-NOTIFIES guardians (owner policy). */}
          <Button
            title={STR.cnEditNote}
            variant="secondary"
            onPress={() => {
              setTaught(note.taughtSummaryBn);
              setHwItemId(note.homeworkItemId);
              filesTouched.current = false;
              setFiles(
                note.attachmentIds.map((fileId, i) => ({ fileId, name: `${STR.cnAttachments} ${i + 1}` })),
              );
              setOpen(true);
            }}
            style={{ marginTop: space(2) }}
          />
          {/* LP-1: correct the session marks alone — guardians are not re-notified. */}
          {lpQuestionOn && mayHavePlan(slot) ? (
            <Button title={STR.lpEditMarks} variant="ghost" onPress={() => setLpEdit(true)} style={{ marginTop: space(1) }} />
          ) : null}
        </>
      ) : open ? (
        <View style={{ marginTop: space(2), gap: space(1) }}>
          <LessonPlanBlock
            slotId={slot.id}
            date={date}
            value={lessonPlan}
            onChange={setLessonPlan}
            onApplies={setLpApplies}
            onTitles={setLpTitles}
            onPicked={setPicked}
            error={lpError}
          />
          {!note && !awaitingNote && lpApplies && (refillSource.taught || refillSource.homework) ? (
            <Button title={STR.lpRefill} variant="ghost" onPress={() => void refill()} />
          ) : null}
          {!note && !awaitingNote && lpApplies && homeworkFree && hwHints.pick ? <Notice message={STR.lpHwPickFromBank} tone="warn" /> : null}
          {!note && !awaitingNote && lpApplies && homeworkFree && hwHints.none ? <Notice message={STR.lpHwNone} tone="warn" /> : null}
          <Field
            label={STR.rtTaughtSummary}
            value={taught}
            onChangeText={(t) => {
              touch(touched.current, "taught");
              setTaught(t);
            }}
            multiline
            error={taughtError}
          />

          {/* DE-4: the day's homework, in the same card. */}
          {mayDeclare ? (
            <View style={{ gap: space(1) }}>
              <Body style={{ fontWeight: "700" }}>{STR.gpHomeworkOpen}</Body>
              <ChipRow>
                <Chip
                  label={STR.cnHwYes}
                  selected={hwMode === "DECLARE"}
                  onPress={() => {
                    touch(touched.current, "hwMode");
                    setHwMode("DECLARE");
                  }}
                />
                <Chip
                  label={STR.cnHwNo}
                  selected={hwMode === "NIL"}
                  onPress={() => {
                    touch(touched.current, "hwMode");
                    setHwMode("NIL");
                  }}
                />
              </ChipRow>

              {hwMode === "NIL" ? (
                <ChipRow>
                  {HW_NIL_REASONS.map((r) => (
                    <Chip
                      key={r}
                      label={hwNilReasonLabel(r)}
                      selected={nilReason === r}
                      onPress={() => setNilReason((cur) => (cur === r ? null : r))}
                    />
                  ))}
                </ChipRow>
              ) : null}

              {hwMode === "DECLARE" ? (
                <>
                  {/* The Publish refusal names "Topics", so the field must be labelled
                      so here too — the declare screen always had this heading. */}
                  <Body style={{ fontWeight: "700" }}>{STR.hwTopTags}</Body>
                  {slot.classLevel == null ? (
                    <Muted>{STR.hwNoClassLevel}</Muted>
                  ) : topicsQ.fetching ? (
                    <Muted>{STR.hwTopicsLoading}</Muted>
                  ) : topicsQ.error ? (
                    // A failed fetch used to render an EMPTY chip row — no topic to pick,
                    // no reason, no way back but reopening the screen.
                    <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
                      <Muted style={{ flexShrink: 1, color: "#b00020" }}>⚠ {friendlyError(topicsQ.error)}</Muted>
                      <Button
                        title={STR.retry}
                        variant="ghost"
                        onPress={() => refetchTopics({ requestPolicy: "network-only" })}
                      />
                    </View>
                  ) : (
                    <ChipRow>
                      {topicOptions.map((tp) => (
                        <Chip
                          key={tp.code}
                          label={tp.labelBn}
                          selected={topics.includes(tp.code)}
                          onPress={() => toggleTopic(tp.code)}
                        />
                      ))}
                    </ChipRow>
                  )}
                  <Field
                    label={STR.hwDescLabel}
                    value={hwDesc}
                    onChangeText={(t) => {
                      touch(touched.current, "hwDesc");
                      setHwDesc(t);
                    }}
                    multiline
                  />
                  {flaggedLines.length > 0 ? (
                    <Notice message={`${STR.cnTeacherLines}\n${flaggedLines.join("\n")}`} tone="warn" />
                  ) : null}
                  <View style={{ flexDirection: "row", gap: space(2) }}>
                    <View style={{ flex: 1 }}>
                      <Field
                        label={STR.hwTimeDecl}
                        value={timeDecl}
                        onChangeText={(t) => {
                          touch(touched.current, "timeDecl");
                          setTimeDecl(t);
                        }}
                        keyboardType="number-pad"
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Field
                        label={qCountOptional ? STR.hwQCountOptional : STR.hwQCount}
                        value={qCount}
                        onChangeText={(t) => {
                          touch(touched.current, "qCount");
                          setQCount(t);
                        }}
                        keyboardType="number-pad"
                      />
                    </View>
                  </View>
                </>
              ) : null}
              {hwError ? <Muted style={{ color: "#b00020" }}>⚠ {hwError}</Muted> : null}
              {/* D-#505: the text announces homework but this card is not declaring
                  any. A reminder, never a block — see `mentionsHomework`. */}
              {hwMode !== "DECLARE" && mentionsHomework(taught) ? (
                <Notice message={STR.cnHwTextButNoDeclare} tone="warn" />
              ) : null}
            </View>
          ) : isSection && dayItems.length > 1 ? (
            // No tracker:write — the old link-an-existing-item path stays available.
            <Select
              label={STR.rtHomeworkId}
              value={hwItemId}
              options={dayItems.map((it) => ({
                label: it.hwId,
                value: it.itemId,
                hint: it.topicLabelBn ?? routineSubjectLabel(slot.subject),
              }))}
              onChange={setHwItemId}
              placeholder={STR.rtHomeworkId}
            />
          ) : isSection && dayItems.length === 1 ? (
            <Muted>🔗 {dayItems[0].hwId}</Muted>
          ) : null}

          {/* One picker: the files land on the note, and on the homework item too
              when the card declares one — a worksheet is uploaded once. */}
          <ClassNoteAttachments
            value={files}
            onChange={(v) => {
              filesTouched.current = true;
              setFiles(v);
            }}
          />
          <Button title={STR.rtPublish} onPress={() => void submit()} loading={busy} disabled={busy} />
        </View>
      ) : (
        <Button title={STR.rtClassNote} variant="secondary" onPress={() => setOpen(true)} style={{ marginTop: space(2) }} />
      )}

      <ClassNotePublishSheet
        preview={preview}
        onBack={() => setPreview(null)}
        onSend={() => {
          const p = preview;
          setPreview(null);
          if (p) void send(p.taught, p.homework);
        }}
      />

      {/* DE-5: on this subject's delivery day the week's assignment is handed out
          from the same card — the third trip a teacher used to make. */}
      <AssignmentDeliverBlock slot={slot} date={date} />
    </Card>
  );
}

export default function MyClassNotesScreen(): React.ReactElement {
  // Read defensively: the initial route mounts with no params (rn-initial-route trap).
  const routeDate = (useRoute().params as { date?: string } | undefined)?.date;
  const [date, setDate] = useState(routeDate ?? todayISO());
  // A later deep link (another cover notification) re-targets the mounted screen.
  useEffect(() => {
    if (routeDate) setDate(routeDate);
  }, [routeDate]);
  const [dayQ, refetchDay] = useQuery({ query: MY_DAY_QUERY, variables: { date } });
  const day = dayQ.data?.myDay;
  const slots = day?.slots ?? [];

  // Focus-refetch (house pattern) so a note published elsewhere shows on return.
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      refetchDay({ requestPolicy: "network-only" });
    }, [refetchDay]),
  );
  const { refreshing, onRefresh } = usePullRefresh(dayQ.fetching, () =>
    refetchDay({ requestPolicy: "network-only" }),
  );

  return (
    <Screen padded={false}>
      <View style={{ padding: space(4), paddingBottom: 0 }}>
        <DateField label={STR.rtDate} value={date} onChange={setDate} />
        <Muted>{STR.cnMyPeriods}</Muted>
      </View>
      <ScrollView
        contentContainerStyle={{ flexGrow: 1, padding: space(4), paddingTop: space(2) }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        {dayQ.error ? (
          <ErrorBanner message={friendlyError(dayQ.error)} onRetry={() => refetchDay({ requestPolicy: "network-only" })} />
        ) : dayQ.fetching && !day ? (
          <Loader label={STR.loading} />
        ) : slots.length === 0 ? (
          <EmptyState
            message={day && day.dayType !== "FULL" && day.dayType !== "QURAN_ONLY" ? dayTypeLabel(day.dayType) : STR.rtNoSlots}
          />
        ) : (
          // Keyed by date too: the same weekly slot on another day must not inherit this day's form.
          slots.map((s) => <PeriodNoteCard key={`${s.id}|${date}`} slot={s} date={date} />)
        )}
      </ScrollView>
    </Screen>
  );
}
