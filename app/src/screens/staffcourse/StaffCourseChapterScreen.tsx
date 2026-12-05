/**
 * StaffCourseChapterScreen — one chapter of the private SCD Phonics study course (owner 5 Dec 2026).
 * Five parts: সংক্ষেপ (Bangla brief, then English) · বিস্তারিত (sections, the Help reading-guide renderer) ·
 * ভিডিও (watch list; opens the Drive link) · যাচাই (self-check, scored on the server) · প্রশ্ন ও ভাবনা
 * (open questions + a note box). Opening the chapter marks it read once.
 * Every hook runs before any early return; one scroll (the Screen) — no nested ScrollViews.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Linking, Pressable, View } from "react-native";
import { useRoute, type RouteProp } from "@react-navigation/native";
import { useMutation, useQuery } from "urql";
import {
  MARK_STAFF_COURSE_CHAPTER_READ,
  SAVE_STAFF_COURSE_NOTE,
  STAFF_COURSE_CHAPTER_QUERY,
  SUBMIT_STAFF_COURSE_QUIZ,
  type StaffCourseChapter,
  type StaffCourseQuizResult,
  type StaffCourseChapterData,
} from "../../graphql/staffCourse";
import { Badge, Body, Button, Card, Chip, ChipRow, Divider, ErrorBanner, Field, H2, Loader, Muted, Notice, Screen } from "../../components/ui";
import { HelpReadSections } from "../../components/HelpReadSections";
import type { HelpSectionT } from "../../graphql/help";
import { STR, bnNum } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { space, useColors } from "../../theme";
import type { StaffCourseStackParamList } from "../../navigation/types";

type TabKey = "brief" | "detail" | "video" | "quiz" | "notes";
const TABS: { key: TabKey; label: string }[] = [
  { key: "brief", label: STR.pcBrief },
  { key: "detail", label: STR.pcDetail },
  { key: "video", label: STR.pcVideo },
  { key: "quiz", label: STR.pcQuiz },
  { key: "notes", label: STR.pcQuestions },
];

function Bullets({ items }: { items: string[] }): React.ReactElement {
  const colors = useColors();
  return (
    <View style={{ gap: space(2) }}>
      {items.map((b, i) => (
        <View key={i} style={{ flexDirection: "row", gap: space(2), alignItems: "flex-start" }}>
          <View style={{ width: 6, height: 6, marginTop: 9, borderRadius: 3, backgroundColor: colors.primary }} />
          <Body style={{ flex: 1 }}>{b}</Body>
        </View>
      ))}
    </View>
  );
}

function BriefPart({ chapter }: { chapter: StaffCourseChapter }): React.ReactElement {
  return (
    <Card>
      {chapter.briefBn.length > 0 ? <Bullets items={chapter.briefBn} /> : null}
      {chapter.briefBn.length > 0 && chapter.brief.length > 0 ? <Divider /> : null}
      {chapter.brief.length > 0 ? <Bullets items={chapter.brief} /> : null}
    </Card>
  );
}

function DetailPart({ chapter }: { chapter: StaffCourseChapter }): React.ReactElement {
  const sections: HelpSectionT[] = useMemo(
    () =>
      chapter.sections.map((sec) => ({
        heading: sec.heading,
        blocks: sec.blocks.map((b) => ({
          p: b.p ?? null,
          list: b.list ?? null,
          check: b.check ?? null,
          tableHead: b.tableHead ?? null,
          tableRows: b.tableRows ?? null,
        })),
      })),
    [chapter.sections],
  );
  return <HelpReadSections sections={sections} />;
}

function VideoPart({ chapter }: { chapter: StaffCourseChapter }): React.ReactElement {
  if (chapter.watch.length === 0) return <Notice message={STR.pcWatchNoUrl} tone="info" />;
  return (
    <>
      {chapter.watch.map((w, i) => (
        <Card key={i}>
          <Body style={{ fontWeight: "700" }}>{w.label}</Body>
          <Muted>
            {w.code}
            {w.from || w.to ? ` · ${w.from}–${w.to}` : ""}
          </Muted>
          {w.notice ? <Body style={{ marginTop: space(2) }}>{w.notice}</Body> : null}
          {/* Owner 5 Dec 2026: YouTube first; the private Drive copy is the fallback. */}
          {w.youtubeUrl || w.driveUrl ? (
            <View style={{ marginTop: space(3), flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
              {w.youtubeUrl ? <Button title={STR.pcWatchYoutube} onPress={() => void Linking.openURL(w.youtubeUrl)} /> : null}
              {w.driveUrl ? <Button title={STR.pcWatchDrive} variant="secondary" onPress={() => void Linking.openURL(w.driveUrl)} /> : null}
            </View>
          ) : (
            <Muted style={{ marginTop: space(2) }}>{STR.pcWatchNoUrl}</Muted>
          )}
          {w.youtubeUrl && w.driveUrl ? <Muted style={{ marginTop: space(1) }}>{STR.pcWatchFallback}</Muted> : null}
        </Card>
      ))}
    </>
  );
}

function QuizPart({ chapter }: { chapter: StaffCourseChapter }): React.ReactElement {
  const colors = useColors();
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [result, setResult] = useState<StaffCourseQuizResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [{ fetching }, submitQuiz] = useMutation(SUBMIT_STAFF_COURSE_QUIZ);

  if (chapter.quiz.length === 0) return <Notice message={STR.pcNoQuiz} tone="info" />;
  const allAnswered = chapter.quiz.every((_, i) => answers[i] !== undefined);

  const submit = async (): Promise<void> => {
    if (!allAnswered) { setErr(STR.pcAnswerAll); return; }
    setErr(null);
    const res = await submitQuiz({ key: chapter.key, answers: chapter.quiz.map((_, i) => answers[i]) });
    if (res.error) setErr(friendlyError(res.error));
    else if (res.data?.submitStaffCourseQuiz) setResult(res.data.submitStaffCourseQuiz);
  };

  return (
    <>
      {result ? (
        <Card>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
            <H2>{STR.pcQuizResult}</H2>
            <Badge text={`${bnNum(result.score)}/${bnNum(result.total)}`} tone={result.score === result.total ? "ok" : "warn"} />
          </View>
        </Card>
      ) : null}
      {chapter.quiz.map((q, qi) => {
        const r = result?.results[qi];
        return (
          <Card key={qi}>
            <Body style={{ fontWeight: "700", marginBottom: space(2) }}>
              {bnNum(qi + 1)}. {q.q}
            </Body>
            <View style={{ gap: space(2) }}>
              {q.options.map((opt, oi) => {
                const chosen = answers[qi] === oi;
                const isRight = r ? r.answer === oi : false;
                const isWrongPick = r ? chosen && !isRight : false;
                const border = isRight ? colors.success : isWrongPick ? colors.error : chosen ? colors.primary : colors.border;
                return (
                  <Pressable
                    key={oi}
                    disabled={!!result}
                    onPress={() => setAnswers((a) => ({ ...a, [qi]: oi }))}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: chosen }}
                    style={{ flexDirection: "row", gap: space(2), alignItems: "flex-start", padding: space(3), borderRadius: 8, borderWidth: chosen || isRight ? 2 : 1, borderColor: border }}
                  >
                    <Body style={{ fontWeight: "700", color: border }}>{isRight ? "✓" : isWrongPick ? "✗" : chosen ? "●" : "○"}</Body>
                    <Body style={{ flex: 1 }}>{opt}</Body>
                  </Pressable>
                );
              })}
            </View>
            {r ? (
              <View style={{ marginTop: space(2), gap: space(1) }}>
                <Body style={{ fontWeight: "700", color: r.correct ? colors.success : colors.error }}>{r.correct ? STR.pcCorrect : STR.pcWrong}</Body>
                {r.why ? <Muted>{STR.pcWhy}: {r.why}</Muted> : null}
              </View>
            ) : null}
          </Card>
        );
      })}
      {err ? <ErrorBanner message={err} /> : null}
      {result ? null : <Button title={STR.pcSubmitQuiz} onPress={() => void submit()} loading={fetching} disabled={!allAnswered} />}
    </>
  );
}

function NotesPart({ chapter }: { chapter: StaffCourseChapter }): React.ReactElement {
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [{ fetching }, saveNote] = useMutation(SAVE_STAFF_COURSE_NOTE);

  const save = async (): Promise<void> => {
    const t = text.trim();
    if (!t) return;
    const res = await saveNote({ key: chapter.key, text: t });
    if (res.error) setMsg({ ok: false, text: friendlyError(res.error) });
    else { setMsg({ ok: true, text: STR.pcNoteSaved }); setText(""); }
  };

  return (
    <>
      {chapter.openQuestions.length > 0 ? (
        <Card>
          <H2>{STR.pcOpenQs}</H2>
          <View style={{ marginTop: space(2) }}>
            <Bullets items={chapter.openQuestions} />
          </View>
        </Card>
      ) : null}
      <Card>
        <Field label={STR.pcQuestions} value={text} onChangeText={setText} placeholder={STR.pcNotePlaceholder} multiline autoCapitalize="sentences" />
        <View style={{ marginTop: space(3), alignSelf: "flex-start" }}>
          <Button title={STR.pcSaveNote} onPress={() => void save()} loading={fetching} disabled={!text.trim()} />
        </View>
        {msg ? <View style={{ marginTop: space(2) }}><Notice message={msg.text} tone={msg.ok ? "ok" : "danger"} /></View> : null}
      </Card>
    </>
  );
}

export default function StaffCourseChapterScreen(): React.ReactElement {
  const route = useRoute<RouteProp<StaffCourseStackParamList, "StaffCourseChapter">>();
  const key = route.params.key;
  const [tab, setTab] = useState<TabKey>("brief");
  const [{ data, fetching, error }, refetch] = useQuery<StaffCourseChapterData>({ query: STAFF_COURSE_CHAPTER_QUERY, variables: { key } });
  const [, markRead] = useMutation(MARK_STAFF_COURSE_CHAPTER_READ);
  const marked = useRef(false);
  const chapter = data?.staffCourseChapter ?? null;

  // Mark read once, the first time the chapter loads unread.
  useEffect(() => {
    if (!chapter || chapter.readAt || marked.current) return;
    marked.current = true;
    void markRead({ key });
  }, [chapter, key, markRead]);

  if (fetching && !chapter) return <Screen><Loader /></Screen>;
  if (error) return <Screen><ErrorBanner message={friendlyError(error)} onRetry={() => refetch({ requestPolicy: "network-only" })} /></Screen>;
  if (!chapter) return <Screen><Notice message={STR.pcNoChapters} tone="warn" /></Screen>;

  return (
    <Screen scroll>
      <Card>
        <H2>
          {bnNum(chapter.order)}. {chapter.titleBn}
        </H2>
        <Muted>{chapter.titleEn}</Muted>
        {chapter.readAt || (chapter.quizScore !== null && chapter.quizTotal !== null) ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
            {chapter.readAt ? <Badge text={STR.pcRead} tone="ok" /> : null}
            {chapter.quizScore !== null && chapter.quizTotal !== null ? <Badge text={`${STR.pcScore} ${bnNum(chapter.quizScore)}/${bnNum(chapter.quizTotal)}`} /> : null}
          </View>
        ) : null}
      </Card>
      <ChipRow>
        {TABS.map((t) => (
          <Chip key={t.key} label={t.label} selected={tab === t.key} onPress={() => setTab(t.key)} />
        ))}
      </ChipRow>
      {tab === "brief" ? <BriefPart chapter={chapter} /> : null}
      {tab === "detail" ? <DetailPart chapter={chapter} /> : null}
      {tab === "video" ? <VideoPart chapter={chapter} /> : null}
      {tab === "quiz" ? <QuizPart key={`quiz-${chapter.key}`} chapter={chapter} /> : null}
      {tab === "notes" ? <NotesPart chapter={chapter} /> : null}
    </Screen>
  );
}
