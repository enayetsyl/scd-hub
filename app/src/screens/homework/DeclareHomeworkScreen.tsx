/**
 * DeclareHomeworkScreen (§8.2) — a subject teacher declares one common sheet for
 * the class+subject+day: HW item with ≥1 TOP-tag, TIME_DECL, Q_COUNT, optional
 * Pool ref + revision flag. classLevel is derived from the selected class.
 *
 * EDIT MODE (D-#336): `route.params.editItem` prefills the same form for an
 * existing item and submits updateHomeworkItem instead. Identity (subject/date)
 * is locked — a wrong subject/date is fixed by delete + re-declare (hwId embeds
 * them). Issued items additionally lock TIME_DECL / Q_COUNT / pool / revision
 * (server re-gates): only description, topics and attachments stay editable.
 */
import React, { useEffect, useReducer, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { UNSTABLE_usePreventRemove as usePreventRemove } from "@react-navigation/native";
import { useClient, useQuery, useMutation, type CombinedError } from "urql";
import { HW_SUBJECTS, MASTERY_POLICY_DEFAULTS, subjectsForClassLevel } from "@scd/shared";
import {
  ACADEMIC_YEARS_QUERY,
  CLASSES_QUERY,
  DECLARE_HOMEWORK_ITEM,
  UPDATE_HOMEWORK_ITEM,
  ATTACH_HW_QUESTION_FILE,
  HOMEWORK_TOPICS_QUERY,
  HOMEWORK_DAY_TALLY,
  HW_NIL_DECLARATIONS,
  DECLARE_NO_HOMEWORK,
  REMOVE_NO_HOMEWORK,
} from "../../graphql/operations";
import {
  pickAndUploadHomeworkFile,
  pickAndUploadHomeworkFiles,
  uploadHomeworkWebFile,
  uploadHomeworkQuestionWebFiles,
  openStoredFile,
  HW_MAX_ATTACHMENTS,
  FileUploadError,
  type UploadedFile,
  type MultiUploadResult,
} from "../../lib/files";
import { MASTERY_LOOP_POLICY_QUERY, MASTERY_PAPER_QUERY } from "../../graphql/mastery";
import { HomeworkQuestionPicker, SendHomeworkToPrint, type SheetDetail } from "../../components/HomeworkQuestionPicker";
import { QueryGate } from "../../components/QueryGate";
import { homeworkFormGate, readSheet, type SheetAnswer } from "../../lib/homeworkSheet";
import { emptyPicker, estMinutes, ownTextLine, pickerReducer, saveArgs, type PickerAction } from "../../lib/homeworkPicker";
import { dayHomeworkFor, dayNoticeKey, editItemParam, mayEditDayHomework } from "../../lib/homeworkDayItem";
import { homeworkFormDirty, leaveUnlessKept, registerUnsavedForm, takeNewParams, type HomeworkFormInput } from "../../lib/unsavedForm";
import { useAuth } from "../../auth/AuthContext";
import type { HomeworkStackParamList } from "../../navigation/types";
import { Screen, breakAnywhere, Body, Muted, Card, Field, Button, Chip, ChipRow, EmptyState, Loader } from "../../components/ui";
import { UploadDropZone } from "../../components/UploadDropZone";
import { DateField } from "../../components/DateField";
import { MoreOptions } from "../../components/MoreOptions";
import { ClassSectionDashboard } from "../../components/ClassSectionDashboard";
import { STR, hwSubjectLabel, classLevelLabel, hwNilReasonLabel, HW_NIL_REASONS } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { required } from "../../lib/validate";
import { useSectionContext } from "../../state/SectionContext";
import { useToast } from "../../state/ToastContext";
import { useConfirm } from "../../state/ConfirmContext";
import { findLessonSection } from "../../lib/sectionPicks";
import { useColors } from "../../theme";
import { space } from "../../theme/tokens";
import { dateKey } from "../../lib/dates";

type Props = NativeStackScreenProps<HomeworkStackParamList, "DeclareHomework">;

const today = (): string => dateKey();

export default function DeclareHomeworkScreen(props: Props): React.ReactElement {
  // The screen may still be open from an earlier press of the class-note button: a new press starts a new form,
  // after the leave question when something is unsaved. Until then the open form keeps its own params.
  const next = props.route.params;
  const [shown, setShown] = useState(next);
  const { confirmAction } = useConfirm();
  useEffect(() => {
    const ask = () => confirmAction({ title: STR.formLeaveTitle, message: STR.formLeaveBody, confirmLabel: STR.formLeave });
    void takeNewParams(next?.fromLesson?.at === shown?.fromLesson?.at, ask, () => setShown(next));
    // Only a navigation asks; `shown` changing must not ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [next]);
  return <DeclareHomeworkForm key={shown?.fromLesson?.at ?? "form"} {...props} route={{ ...props.route, params: shown }} />;
}

function DeclareHomeworkForm({ navigation, route }: Props): React.ReactElement {
  const { selection, hasSection, setSection, setAcademicYearId, clearSection } = useSectionContext();
  const fromLesson = route.params?.fromLesson ?? null;
  // D-#336 edit mode: prefill from the carried item; identity fields are locked.
  const editItem = route.params?.editItem ?? null;
  const isEdit = editItem !== null;
  const issued = editItem?.status === "issued";
  const [subject, setSubject] = useState<string | null>(editItem?.subject ?? fromLesson?.subject ?? null);
  // R-Context (UX-5): inherit the date picked on Homework home; still editable here.
  const [date, setDate] = useState(route.params?.date ?? today());
  const [selectedTopics, setSelectedTopics] = useState<string[]>(editItem?.topTags ?? []);
  const [timeDecl, setTimeDecl] = useState(editItem ? String(editItem.timeDecl) : "20");
  const [qCount, setQCount] = useState(editItem?.qCount != null ? String(editItem.qCount) : "");
  // D-#317: the mandatory brief "what is the homework".
  const [description, setDescription] = useState(editItem?.description ?? "");
  const [poolRef, setPoolRef] = useState(editItem?.poolRef ?? "");
  const [revItem, setRevItem] = useState(editItem?.revItem ?? false);
  // R-Validate (UX-1): per-field errors; the toast names the first offending field.
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // AL-5: the 2027 question picker. Everything below is inert while the school's release switch is off.
  const [loopQ, refetchLoop] = useQuery({ query: MASTERY_LOOP_POLICY_QUERY });
  const loopOn = loopQ.data?.masteryPolicy?.resolved?.academicLoop2027On === true;
  const policyRate = Number(loopQ.data?.masteryPolicy?.resolved?.minutesPerMark);
  const minutesPerMark = policyRate > 0 ? policyRate : MASTERY_POLICY_DEFAULTS.minutesPerMark;
  // A homework with no sheet and no free lines: its own text and minutes go on the sheet with the first question,
  // as the fields read now (an emptied time field = the saved time).
  const ownLine =
    editItem && !issued && !editItem.paperId && !editItem.paperCode && !editItem.freeLines?.length
      ? ownTextLine(description, timeDecl.trim() === "" ? editItem.timeDecl : parseInt(timeDecl, 10))
      : null;
  const savedText = editItem && !issued ? editItem.description : null;
  const [picker, dispatchPicker] = useReducer(pickerReducer, undefined, () => emptyPicker(ownLine, savedText));
  useEffect(() => {
    dispatchPicker({ type: "ownText", line: ownLine });
  }, [ownLine?.textBn, ownLine?.estMinutes]);
  // For the leave warning: what the teacher changed on the sheet, or typed there and did not add yet.
  const [sheetTouched, setSheetTouched] = useState(false);
  const [pendingText, setPendingText] = useState(false);
  const dispatchSheet = (a: PickerAction): void => {
    if (a.type !== "load" && a.type !== "merge") setSheetTouched(true);
    dispatchPicker(a);
  };
  // The paper CODE ("MP-…") is what every mastery read takes; the Mongo id is only for the print request.
  const editPaperId = editItem?.paperCode ?? null;
  const editPaperMongoId = editItem?.paperId ?? null;
  // The saved sheet, read from the server when the form opens (`sheetRead` asks again). The form is drawn only then.
  const client = useClient();
  const [sheet, setSheet] = useState<SheetAnswer<SheetDetail> | null>(null);
  const [sheetRead, setSheetRead] = useState(0);
  const needsSheet = loopOn && !!editPaperId;
  useEffect(() => {
    if (!needsSheet) return;
    let live = true;
    void readSheet<SheetDetail>(client, MASTERY_PAPER_QUERY, editPaperId!).then((answer) => {
      if (live) setSheet(answer);
    });
    return () => {
      live = false;
    };
  }, [client, needsSheet, editPaperId, sheetRead]);
  const readSheetAgain = (): void => {
    if (sheet?.error) setSheet(null); // retry: the loader again
    setSheetRead((n) => n + 1);
  };
  const gate = homeworkFormGate(loopQ, needsSheet, sheet);
  /** The saved sheet is not this person's to read: the homework is edited without it. */
  const noSheetAccess = gate.show === "form" && !gate.picker;
  const paperLocked = sheet?.detail?.paper.locked === true;
  // The print shows the sheet's lines, not the description: the line made from it follows a change of it.
  useEffect(() => {
    if (!paperLocked) dispatchPicker({ type: "editText", text: description });
  }, [description, picker.placed, paperLocked]);
  const pickerActive = loopOn && (picker.items.length > 0 || picker.freeLines.length > 0);
  const toast = useToast();
  const colors = useColors();
  /** The just-declared item — target for the optional question-file attach (GP-A). */
  const [lastItem, setLastItem] = useState<{ id: string; hwId: string } | null>(null);
  const [fileBusy, setFileBusy] = useState(false);
  /** Declare-form attachments (≤5) — uploaded on pick, bound at declare time.
   *  Edit mode seeds the item's existing ids (names aren't stored client-side —
   *  a generic label; tap opens the file to check which is which). */
  const [files, setFiles] = useState<UploadedFile[]>(
    (editItem?.attachmentIds ?? []).map((fileId, i) => ({
      fileId,
      originalName: `${STR.cnAttachments} ${i + 1}`,
      mime: "",
    })),
  );
  const [pickBusy, setPickBusy] = useState(false);
  /** "No homework today" (D-#299): reason chip + declare/remove. */
  const [nilReason, setNilReason] = useState<string | null>(null);
  const [nilBusy, setNilBusy] = useState(false);
  const [, declareNil] = useMutation(DECLARE_NO_HOMEWORK);
  const [, removeNil] = useMutation(REMOVE_NO_HOMEWORK);
  const [nilQ, refetchNil] = useQuery({
    query: HW_NIL_DECLARATIONS,
    variables: { sectionId: selection.sectionId ?? "", classId: selection.classId ?? "", date },
    pause: !selection.sectionId || !selection.classId,
  });
  const nilForSubject = subject
    ? (nilQ.data?.homeworkNilDeclarations ?? []).find((n) => n.subject === subject) ?? null
    : null;

  async function onDeclareNil(): Promise<void> {
    if (!subject || nilBusy) return;
    if (!nilReason) {
      toast.show(STR.hwNilPickReason, "danger");
      return;
    }
    setNilBusy(true);
    const res = await declareNil({
      classId: selection.classId!,
      sectionId: selection.sectionId!,
      subject,
      date,
      reason: nilReason,
    });
    setNilBusy(false);
    if (res.error || !res.data?.declareNoHomework) {
      toast.show(friendlyError(res.error), "danger");
      return;
    }
    toast.show(STR.hwNilDeclaredOk, "ok");
    setNilReason(null);
    refetchNil({ requestPolicy: "network-only" });
  }

  async function onRemoveNil(): Promise<void> {
    if (!subject || nilBusy) return;
    setNilBusy(true);
    const res = await removeNil({
      classId: selection.classId!,
      sectionId: selection.sectionId!,
      subject,
      date,
    });
    setNilBusy(false);
    if (res.error) {
      toast.show(friendlyError(res.error), "danger");
      return;
    }
    toast.show(STR.hwNilRemovedOk, "ok");
    refetchNil({ requestPolicy: "network-only" });
  }
  const [, declare] = useMutation(DECLARE_HOMEWORK_ITEM);
  const [, updateItem] = useMutation(UPDATE_HOMEWORK_ITEM);
  const [, attachQuestion] = useMutation(ATTACH_HW_QUESTION_FILE);

  const [classesQ] = useQuery({
    query: CLASSES_QUERY,
    variables: { academicYearId: selection.academicYearId ?? "" },
    pause: !selection.academicYearId,
  });
  // From a class note: pick that note's শাখা once. Until then nothing is drawn, so nothing can be saved on the last শাখা.
  const [lessonPicked, setLessonPicked] = useState(!fromLesson || selection.sectionId === fromLesson.sectionId);
  useEffect(() => {
    if (lessonPicked || !fromLesson || !(classesQ.data || classesQ.error)) return;
    let live = true;
    void findLessonSection(
      fromLesson.sectionId,
      { yearId: selection.academicYearId, classes: classesQ.data?.classes ?? [] },
      async () => (await client.query(ACADEMIC_YEARS_QUERY, {}).toPromise()).data?.academicYears ?? [],
      async (academicYearId) => (await client.query(CLASSES_QUERY, { academicYearId }).toPromise()).data?.classes ?? [],
    ).then((found) => {
      if (!live) return;
      if (found) {
        if (found.yearId) setAcademicYearId(found.yearId);
        setSection(found.pick);
      } else clearSection(); // not found → the teacher picks the শাখা
      setLessonPicked(true);
    });
    return () => {
      live = false;
    };
  }, [lessonPicked, fromLesson, classesQ.data, classesQ.error, selection.academicYearId, client, setAcademicYearId, setSection, clearSection]);
  const classLevel = classesQ.data?.classes?.find((c) => c.id === selection.classId)?.level ?? null;

  // Switch on, new form: does this শাখা × subject already have homework that day (a published class note makes one)?
  // Then there is nothing to fill in here — the server would refuse the second one at the end.
  const { user, can } = useAuth();
  const lookUpDay = loopOn && !isEdit && !!subject && !!selection.sectionId && !!selection.classId;
  const [dayQ, refetchDay] = useQuery({
    query: HOMEWORK_DAY_TALLY,
    variables: { sectionId: selection.sectionId ?? "", classId: selection.classId ?? "", date },
    pause: !lookUpDay,
    requestPolicy: "cache-and-network",
  });
  // urql keeps the previous answer while the next one loads: only an answer for THIS section and day counts.
  const dayVars = dayQ.operation?.variables as { sectionId?: string; date?: string } | undefined;
  const dayAnswered = dayVars?.sectionId === selection.sectionId && dayVars?.date === date;
  const tally = dayAnswered ? dayQ.data?.homeworkDayTally : undefined;
  const checkingDay = lookUpDay && !tally && !(dayAnswered && dayQ.error);
  const existing = lookUpDay ? dayHomeworkFor(tally?.items, subject) : null;

  // Topic picker — load the catalog for the chosen (subject, class); a topic code is
  // subject-specific, so clear the selection whenever the subject changes.
  const [topicsQ, refetchTopics] = useQuery({
    query: HOMEWORK_TOPICS_QUERY,
    variables: { subject: subject ?? "", classLevel: classLevel ?? 0 },
    pause: !subject || classLevel == null,
  });
  const topics = topicsQ.data?.homeworkTopics ?? [];
  // A catalog of ONE is not a choice — pick it. Nursery/KG, Arabic, Islamic Studies,
  // English 1-4 and BGS/Science 1-2 offer only the general topic (prod, 2026-09-29),
  // and a lone unselected chip ends in a "Topics required" refusal (same fix as the
  // Class Notes form).
  useEffect(() => {
    // Match subject + class too: right after a subject change the query can still hold
    // the PREVIOUS subject's catalog, and picking its code would declare a wrong topic.
    const only = topics.length === 1 ? topics[0] : null;
    if (only && only.subject === subject && only.classLevel === classLevel && selectedTopics.length === 0) {
      setSelectedTopics([only.code]);
    }
  }, [topics, subject, classLevel, selectedTopics.length]);
  const formNow: HomeworkFormInput = {
    description,
    timeDecl,
    qCount,
    poolRef,
    revItem,
    fileIds: files.map((f) => f.fileId),
    topics: [...selectedTopics].sort(),
    sheetTouched,
    pendingText,
  };
  const [formStart, setFormStart] = useState(formNow);
  const formDirty = useRef(false);
  // With one topic or none to choose from, the form picked it, not the teacher.
  formDirty.current = homeworkFormDirty(formStart, topics.length > 1 ? formNow : { ...formNow, topics: formStart.topics });
  useEffect(() => registerUnsavedForm(() => formDirty.current), []);
  // The ← arrow, the phone's back button and the swipe back ask the same question the menu asks.
  const dirty = formDirty.current;
  const { confirmAction } = useConfirm();
  usePreventRemove(dirty, ({ data }) => {
    const leave = (): void => navigation.dispatch(data.action);
    if (!formDirty.current) return leave(); // just saved
    const ask = () => confirmAction({ title: STR.formLeaveTitle, message: STR.formLeaveBody, confirmLabel: STR.formLeave });
    void leaveUnlessKept(ask, leave);
  });
  // Web: the browser's own back, reload and close leave the app itself; only the browser can ask there.
  useEffect(() => {
    if (!dirty || Platform.OS !== "web") return;
    const warn = (e: BeforeUnloadEvent): void => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  function chooseSubject(s: string): void {
    setSubject(s);
    setSelectedTopics([]);
  }
  function toggleTopic(code: string): void {
    setSelectedTopics((cur) => (cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code]));
  }

  const openExisting =
    existing &&
    existing.status === "declared" &&
    mayEditDayHomework(existing, tally?.state, {
      userId: user?.id,
      declare: can("homework:declare"),
      editAll: can("homework:edit_all"),
      supervisor: !!user?.homeworkSupervisor,
    })
      ? () => navigation.replace("DeclareHomework", { date, editItem: editItemParam(existing), loadQuestions: true })
      : null;

  async function onSubmit(): Promise<void> {
    setFieldErrors({});
    // AL-5: with picked questions / free lines the count and the minutes come from the picker (the server sets them too).
    // An item saved without a count (plan homework) may stay without one: q undefined = not sent.
    const noCount = !!editItem && editItem.qCount == null && !pickerActive && !qCount.trim();
    const q = noCount ? undefined : pickerActive ? picker.items.length + picker.freeLines.length : parseInt(qCount, 10);
    const { firstErrorKey, errors } = required({
      subject: { value: subject, message: `${STR.hwSubject} — ${STR.fieldRequired}` },
      topics: { value: selectedTopics, message: `${STR.hwTopTags} — ${STR.fieldRequired}` },
      qCount: { value: noCount ? true : Number.isFinite(q) ? q : null, message: `${STR.hwQCount} — ${STR.fieldRequired}` },
      // D-#317: the brief description is mandatory — it labels the item on every card.
      description: { value: description.trim() || null, message: STR.hwDescRequired },
    });
    if (firstErrorKey) {
      setFieldErrors(errors);
      toast.show(errors[firstErrorKey], "danger");
      return;
    }
    if (classLevel == null) {
      toast.show(STR.hwNoClassLevel, "danger");
      return;
    }
    const tags = selectedTopics;
    const td = pickerActive ? estMinutes(picker, minutesPerMark) : timeDecl.trim() === "" ? undefined : parseInt(timeDecl, 10);
    // The picker's save arguments; sent only while the switch is on and the sheet is not locked.
    const touchesSheet = pickerActive || Boolean(editPaperId) || (editItem?.freeLines?.length ?? 0) > 0;
    // An edit never sends the picker before the saved sheet has loaded into it (an empty list would drop the sheet).
    const sheetLoaded = !editPaperId || Boolean(sheet?.detail);
    const pick = loopOn && touchesSheet && sheetLoaded && !(isEdit && (issued || paperLocked)) ? saveArgs(picker) : null;

    // D-#336 edit mode — same form, updateHomeworkItem instead. Issued items send
    // ONLY the descriptive fields (the server rejects frozen ones with a clear
    // error anyway; not sending them keeps a stale form from tripping it).
    if (isEdit && editItem) {
      setBusy(true);
      const res = await updateItem({
        itemId: editItem.itemId,
        description: description.trim(),
        topTags: tags,
        attachmentIds: files.map((f) => f.fileId),
        ...(issued
          ? {}
          : {
              ...(pick && !paperLocked ? { selectedQids: pick.selectedQids, teacherItems: pick.teacherItems, freeLines: pick.freeLines } : {}),
              // With a sheet the server sets the time and the count from it (a differing value is refused).
              ...(pick || editPaperId || pickerActive ? {} : { timeDecl: td, qCount: q }),
              ...(poolRef.trim() ? { poolRef: poolRef.trim() } : { clearPoolRef: true }),
              revItem,
            }),
      });
      setBusy(false);
      if (res.error || !res.data?.updateHomeworkItem) {
        toast.show(friendlyError(res.error), "danger");
        return;
      }
      toast.show(`${res.data.updateHomeworkItem.hwId} — ${STR.hwUpdated}`, "ok");
      formDirty.current = false; // saved: leave without a question
      // Back to the list, on the edited homework's own day (the class stays in SectionContext).
      navigation.navigate({ name: "HomeworkHome", params: { date }, merge: true });
      return;
    }

    setBusy(true);
    const res = await declare({
      academicYearId: selection.academicYearId!,
      classId: selection.classId!,
      classLevel,
      sectionId: selection.sectionId!,
      subject: subject!,
      dateGiven: date,
      topTags: tags,
      timeDecl: td,
      qCount: q as number, // a new declaration is never `noCount`
      poolRef: poolRef.trim() || undefined,
      revItem,
      description: description.trim(),
      attachmentIds: files.length > 0 ? files.map((f) => f.fileId) : undefined,
      ...(pick ? { selectedQids: pick.selectedQids, teacherItems: pick.teacherItems, freeLines: pick.freeLines } : {}),
    });
    setBusy(false);
    if (res.error || !res.data?.declareHomeworkItem) {
      toast.show(friendlyError(res.error), "danger");
      return;
    }
    toast.show(`${res.data.declareHomeworkItem.hwId} ${STR.hwDeclared}`, "ok");
    setLastItem({ id: res.data.declareHomeworkItem.id, hwId: res.data.declareHomeworkItem.hwId });
    setSelectedTopics([]);
    setQCount("");
    setPoolRef("");
    setRevItem(false);
    setDescription("");
    setFiles([]);
    dispatchPicker({ type: "load", items: [], freeLines: [] });
    setSheetTouched(false);
    setFormStart({ ...formNow, description: "", qCount: "", poolRef: "", revItem: false, fileIds: [], topics: [], sheetTouched: false, pendingText: false });
    refetchNil({ requestPolicy: "network-only" }); // a real declaration auto-clears a nil
    if (loopOn) refetchDay({ requestPolicy: "network-only" });
  }

  /** Multi-pick question attachments (≤5) — each uploads immediately; partial
   *  failures toast but the good ones stay (the print-form pattern). Shared by
   *  the pick button and the web drop zone; both cap at remaining capacity. */
  async function runAttachmentsUpload(upload: (remaining: number) => Promise<MultiUploadResult>): Promise<void> {
    if (pickBusy || files.length >= HW_MAX_ATTACHMENTS) return;
    setPickBusy(true);
    try {
      const res = await upload(HW_MAX_ATTACHMENTS - files.length);
      if (res.uploaded.length > 0) setFiles((cur) => [...cur, ...res.uploaded]);
      if (res.failures.length > 0) toast.show(res.failures.join("\n"), "danger");
    } catch (e) {
      toast.show(e instanceof FileUploadError ? e.message : STR.hwFileUploadFail, "danger");
    } finally {
      setPickBusy(false);
    }
  }

  function onPickFiles(): Promise<void> {
    return runAttachmentsUpload(pickAndUploadHomeworkFiles);
  }

  /** Web drag-and-drop → same handling, starting from browser File objects. */
  function onDropFiles(dropped: File[]): Promise<void> {
    return runAttachmentsUpload((remaining) => uploadHomeworkQuestionWebFiles(dropped, remaining));
  }

  /** Optional question-file attach (GP-A, D-#70) — failure toasts a Bangla
   *  message and never blocks the declaration (GP-J8). Shared by the pick
   *  button (null = picker cancelled) and the web drop zone. */
  async function runAttachQuestion(upload: () => Promise<UploadedFile | null>): Promise<void> {
    if (!lastItem || fileBusy) return;
    setFileBusy(true);
    try {
      const uploaded = await upload();
      if (!uploaded) return; // picker cancelled
      const res = await attachQuestion({ hwItemId: lastItem.id, fileId: uploaded.fileId });
      if (res.error || !res.data?.attachHomeworkQuestionFile) {
        toast.show(friendlyError(res.error), "danger");
        return;
      }
      toast.show(`${lastItem.hwId} — ${STR.hwFileAttached}`, "ok");
    } catch (e) {
      toast.show(e instanceof FileUploadError ? e.message : STR.hwFileUploadFail, "danger");
    } finally {
      setFileBusy(false);
    }
  }

  function onAttachQuestion(): Promise<void> {
    return runAttachQuestion(() => pickAndUploadHomeworkFile("question"));
  }

  /** Single-file flow — a multi-file drop attaches only the first file. */
  function onDropQuestion(dropped: File[]): Promise<void> {
    return runAttachQuestion(() => uploadHomeworkWebFile(dropped[0], "question"));
  }

  if (!lessonPicked && (selection.academicYearId || hasSection)) {
    return (
      <Screen>
        <Loader />
      </Screen>
    );
  }

  if (!hasSection) {
    return (
      <Screen>
        <ClassSectionDashboard />
        <EmptyState message={STR.pickSection} />
      </Screen>
    );
  }

  if (gate.show !== "form") {
    return (
      <Screen>
        <QueryGate
          result={{ fetching: gate.show === "loader", error: gate.show === "error" ? (gate.error as CombinedError) : undefined }}
          onRetry={gate.show === "error" && gate.of === "setting" ? () => refetchLoop({ requestPolicy: "network-only" }) : readSheetAgain}
        >
          {null}
        </QueryGate>
      </Screen>
    );
  }

  return (
    <Screen padded={false}>
      <View style={{ padding: space(4), paddingBottom: 0 }}>
        <ClassSectionDashboard />
      </View>
      <ScrollView contentContainerStyle={{ padding: space(4) }}>
        {lastItem ? (
          <View style={{ marginBottom: space(3) }}>
            <UploadDropZone onFiles={(dropped) => void onDropQuestion(dropped)} disabled={fileBusy}>
              <Button
                title={`${STR.hwAttachQuestion} (${lastItem.hwId})`}
                variant="secondary"
                onPress={onAttachQuestion}
                loading={fileBusy}
                disabled={fileBusy}
              />
            </UploadDropZone>
          </View>
        ) : null}
        {isEdit && editItem ? (
          <Card>
            <Body style={{ fontWeight: "700" }}>
              {STR.hwEditTitle} — {editItem.hwId}
            </Body>
            <Muted style={{ marginTop: 4 }}>
              {hwSubjectLabel(editItem.subject)}
              {classLevel != null ? ` · ${classLevelLabel(classLevel)}` : ""}
            </Muted>
            {issued ? <Muted style={{ color: colors.warning, marginTop: 4 }}>{STR.hwIssuedEditNote}</Muted> : null}
          </Card>
        ) : (
          <>
            <Card>
              <Body style={{ fontWeight: "700", marginBottom: 8 }}>{STR.hwSubject}</Body>
              <ChipRow>
                {/* ICT / BAN2 / ENG2 only for a Class 6 section (YC-3); names follow the class. */}
                {subjectsForClassLevel(HW_SUBJECTS, classLevel).map((s) => (
                  <Chip key={s} label={hwSubjectLabel(s, classLevel)} selected={subject === s} onPress={() => chooseSubject(s)} />
                ))}
              </ChipRow>
              {fieldErrors.subject ? <Body style={{ color: colors.error, marginTop: 4 }}>⚠ {fieldErrors.subject}</Body> : null}
              {classLevel != null ? <Muted style={{ marginTop: 4 }}>{classLevelLabel(classLevel)}</Muted> : null}
            </Card>
            <DateField label={STR.hwDate} value={date} onChange={setDate} />
          </>
        )}
        {existing && existing.hwId !== lastItem?.hwId ? (
          <Card>
            <Body>{STR[dayNoticeKey(existing, !!openExisting)].replace("{hwId}", existing.hwId)}</Body>
            {openExisting ? <Button title={STR.hwDayOpen} onPress={openExisting} style={{ marginTop: space(2) }} /> : null}
          </Card>
        ) : null}
        {checkingDay ? <Loader /> : null}
        {/* Nothing below can be saved while the day's homework exists, or before we know. */}
        {existing || checkingDay ? null : (
        <>
        {subject && !isEdit ? (
          <Card>
            <Body style={{ fontWeight: "700", marginBottom: 4 }}>{STR.hwNilTitle}</Body>
            {nilForSubject ? (
              <>
                <Muted>
                  ✓ {STR.hwNilDeclaredNotice} — {hwNilReasonLabel(nilForSubject.reason)}
                </Muted>
                <Button
                  title={STR.hwNilRemove}
                  variant="ghost"
                  onPress={() => void onRemoveNil()}
                  loading={nilBusy}
                  disabled={nilBusy}
                  style={{ marginTop: space(1) }}
                />
              </>
            ) : (
              <>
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
                <Button
                  title={STR.hwNilButton}
                  variant="secondary"
                  onPress={() => void onDeclareNil()}
                  loading={nilBusy}
                  disabled={nilBusy || !nilReason}
                  style={{ marginTop: space(1) }}
                />
              </>
            )}
          </Card>
        ) : null}
        <Card>
          <Body style={{ fontWeight: "700", marginBottom: 4 }}>{STR.hwTopTags}</Body>
          <Muted style={{ marginBottom: space(2) }}>{STR.hwTopicHint}</Muted>
          {!subject || classLevel == null ? (
            <Muted>{STR.hwPickSubjectFirst}</Muted>
          ) : topicsQ.fetching ? (
            <Muted>{STR.hwTopicsLoading}</Muted>
          ) : topicsQ.error ? (
            // A failed fetch used to render an EMPTY chip row with no reason given.
            <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
              <Muted style={{ flexShrink: 1, color: colors.error }}>⚠ {friendlyError(topicsQ.error)}</Muted>
              <Button title={STR.retry} variant="ghost" onPress={() => refetchTopics({ requestPolicy: "network-only" })} />
            </View>
          ) : (
            <ChipRow>
              {topics.map((tp) => (
                <Chip
                  key={tp.code}
                  label={tp.labelBn}
                  selected={selectedTopics.includes(tp.code)}
                  onPress={() => toggleTopic(tp.code)}
                />
              ))}
            </ChipRow>
          )}
          {fieldErrors.topics ? <Body style={{ color: colors.error, marginTop: 4 }}>⚠ {fieldErrors.topics}</Body> : null}
        </Card>
        {/* AL-5: the question picker (switch on). Create mode drafts from the sessions taught that day; edit mode
            loads the saved sheet and is read-only once it is issued or sent to print. */}
        {loopOn && !noSheetAccess && (isEdit || subject) ? (
          <>
            <HomeworkQuestionPicker
              state={picker}
              dispatch={dispatchSheet}
              onPendingText={setPendingText}
              minutesPerMark={minutesPerMark}
              sectionId={selection.sectionId ?? ""}
              subject={isEdit ? (editItem?.subject ?? null) : subject}
              classLevel={classLevel}
              date={isEdit ? (route.params?.date ?? today()) : date}
              loadDraft={!isEdit}
              offerDraft={isEdit && !issued && !editPaperId && !editPaperMongoId}
              autoDraft={route.params?.loadQuestions === true}
              editPaperId={editPaperId}
              sheet={sheet?.detail ?? null}
              editFreeLines={editItem?.freeLines}
              description={description}
              readOnly={isEdit && (issued || paperLocked)}
              locked={paperLocked}
            />
            {isEdit && editItem && editPaperMongoId && !paperLocked ? (
              <SendHomeworkToPrint
                paperId={editPaperMongoId}
                hwId={editItem.hwId}
                subject={editItem.subject}
                classId={selection.classId ?? ""}
                sectionId={selection.sectionId ?? ""}
                dateGiven={route.params?.date ?? today()}
                onSent={readSheetAgain}
              />
            ) : null}
          </>
        ) : null}
        {/* D-#336: TIME_DECL/Q_COUNT freeze at issue (reconciled DAY_TOTAL contract). */}
        {issued || pickerActive || noSheetAccess ? null : (
          <>
            <Field label={STR.hwTimeDecl} value={timeDecl} onChangeText={setTimeDecl} keyboardType="number-pad" />
            <Field label={STR.hwQCount} value={qCount} onChangeText={setQCount} keyboardType="number-pad" error={fieldErrors.qCount} />
          </>
        )}
        {/* D-#317: the mandatory brief "what is the homework" — every later card shows it. */}
        <Field
          label={STR.hwDescLabel}
          value={description}
          onChangeText={setDescription}
          multiline
          error={fieldErrors.description}
        />
        {/* Rarely changed — folded (UX-6): pool ref + revision flag. Time (default 20)
            stays visible above per the PRD. */}
        <Card>
          <Body style={{ fontWeight: "700", marginBottom: 4 }}>
            📎 {STR.cnAttachments} ({files.length}/{HW_MAX_ATTACHMENTS})
          </Body>
          {files.map((f, i) => (
            <View key={f.fileId} style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
              <Pressable
                style={{ flex: 1, minWidth: 0 }}
                onPress={() => void openStoredFile(f.fileId).catch(() => toast.show(STR.errGeneric, "danger"))}
              >
                <Body style={breakAnywhere}>📎 {f.originalName}</Body>
              </Pressable>
              <Button
                title={STR.remove}
                variant="ghost"
                onPress={() => setFiles((cur) => cur.filter((_, j) => j !== i))}
              />
            </View>
          ))}
          <UploadDropZone
            onFiles={(dropped) => void onDropFiles(dropped)}
            disabled={pickBusy || files.length >= HW_MAX_ATTACHMENTS}
          >
            <Button
              title={pickBusy ? STR.saving : STR.cnAttachFile}
              variant="secondary"
              onPress={() => void onPickFiles()}
              loading={pickBusy}
              disabled={pickBusy || files.length >= HW_MAX_ATTACHMENTS}
            />
          </UploadDropZone>
        </Card>
        {issued ? null : (
          <MoreOptions>
            <Field label={STR.hwPoolRef} value={poolRef} onChangeText={setPoolRef} placeholder={`QP-${subject ?? "MATH"}-C${classLevel ?? 1}-U01`} />
            <ChipRow>
              <Chip label={STR.hwRevItem} selected={revItem} onPress={() => setRevItem((v) => !v)} />
            </ChipRow>
          </MoreOptions>
        )}
        <View style={{ marginTop: space(3) }}>
          <Button title={isEdit ? STR.save : STR.hwDeclare} onPress={onSubmit} loading={busy} disabled={busy} />
        </View>
        </>
        )}
      </ScrollView>
    </Screen>
  );
}
