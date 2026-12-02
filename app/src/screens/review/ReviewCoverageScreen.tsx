/**
 * ReviewCoverageScreen "বই অনুযায়ী পর্যালোচনা" (owner 2 Dec 2026, .claude/plans/review-rotation.md, Slice B).
 *
 * Per book: a progress bar (reviewed share of plans + questions) and a strip of chapter chips colour-coded by
 * state (✓ done, ◐ in review / partly, ○ not started), grouped by round when rotation is on. Tap a chip to see
 * that chapter's plan and question counts and who is reviewing it. Header: totals, the rotation line and a
 * subject filter. Read-only; the server query is open to review_program:supervise / plan_review:review /
 * question_review:review.
 *
 * Mobile width: chips and rows wrap, no fixed widths, so it holds at ~360 dp.
 */
import React, { useMemo, useState } from "react";
import { Pressable, RefreshControl, View } from "react-native";
import { useQuery } from "urql";
import {
  REVIEW_COVERAGE_QUERY,
  type ReviewCoverageBookT,
  type ReviewCoverageChapterT,
  type ReviewCoverageCountsT,
} from "../../graphql/reviewHub";
import { Body, Card, Chip, ChipRow, EmptyState, H2, Muted, Screen, wrapRowText } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { STR, bnNum, subjectLabel } from "../../lib/labels";
import { usePullRefresh } from "../../lib/useRefresh";
import { useColors, type ThemeColors } from "../../theme";
import { space } from "../../theme/tokens";

const SYMBOL: Record<string, string> = { DONE: "✓", IN_REVIEW: "◐", PARTLY: "◑", NOT_STARTED: "○" };

function stateLabel(state: string): string {
  if (state === "DONE") return STR.rcvStateDone;
  if (state === "IN_REVIEW") return STR.rcvStateInReview;
  if (state === "PARTLY") return STR.rcvStatePartly;
  return STR.rcvStateNotStarted;
}

function stateColors(c: ThemeColors, state: string): { bg: string; fg: string } {
  if (state === "DONE") return { bg: c.primaryContainer, fg: c.onPrimaryContainer };
  if (state === "IN_REVIEW") return { bg: c.warningContainer, fg: c.warning };
  if (state === "PARTLY") return { bg: c.infoContainer, fg: c.info };
  return { bg: c.surfaceAlt, fg: c.textSecondary };
}

const sum = (a: ReviewCoverageCountsT, b: ReviewCoverageCountsT): { total: number; reviewed: number } => ({
  total: a.total + b.total,
  reviewed: a.reviewed + b.reviewed,
});

function Bar({ share }: { share: number }): React.ReactElement {
  const colors = useColors();
  return (
    <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.surfaceAlt, overflow: "hidden", marginTop: space(2) }}>
      <View style={{ height: 8, width: `${Math.round(share * 100)}%`, backgroundColor: colors.primary }} />
    </View>
  );
}

function ChapterChip({ ch, selected, onPress }: { ch: ReviewCoverageChapterT; selected: boolean; onPress: () => void }): React.ReactElement {
  const colors = useColors();
  const t = stateColors(colors, ch.state);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${bnNum(ch.number)} ${stateLabel(ch.state)}`}
      onPress={onPress}
      style={{
        minWidth: 44, minHeight: 36, paddingHorizontal: space(2), paddingVertical: space(1), borderRadius: 8,
        backgroundColor: t.bg, borderWidth: selected ? 2 : 1, borderColor: selected ? colors.primary : colors.border,
        alignItems: "center", justifyContent: "center",
      }}
    >
      <Body style={{ color: t.fg, fontWeight: "700" }}>
        {SYMBOL[ch.state] ?? "○"} {bnNum(ch.number)}
      </Body>
    </Pressable>
  );
}

function CountsLine({ label, c }: { label: string; c: ReviewCoverageCountsT }): React.ReactElement {
  return (
    <Muted style={wrapRowText}>
      {label}: {bnNum(c.reviewed)}/{bnNum(c.total)} {STR.rcvReviewedOf} · {STR.rcvStateInReview} {bnNum(c.inReview)} · {STR.rcvStateNotStarted} {bnNum(c.notStarted)}
    </Muted>
  );
}

function BookCard({ book, rotation }: { book: ReviewCoverageBookT; rotation: number }): React.ReactElement {
  const [sel, setSel] = useState<string | null>(null);
  const t = sum(book.plans, book.questions);
  const share = t.total > 0 ? t.reviewed / t.total : 0;
  const rounds = useMemo(() => {
    const m = new Map<number, ReviewCoverageChapterT[]>();
    for (const ch of book.chapters) {
      const r = rotation > 0 ? ch.round ?? 1 : 0;
      m.set(r, [...(m.get(r) ?? []), ch]);
    }
    return [...m.entries()].sort((a, b) => a[0] - b[0]);
  }, [book.chapters, rotation]);
  const picked = sel ? book.chapters.find((c) => c.number === sel) ?? null : null;
  const s = book.chapterStates;
  return (
    <Card>
      <Body style={[wrapRowText, { fontWeight: "700" }]}>{book.labelBn}</Body>
      <Muted style={wrapRowText}>
        {bnNum(s.done)} {STR.rcvChaptersDone} · {bnNum(s.inReview)} {STR.rcvChaptersInReview} · {bnNum(s.partly)} {STR.rcvStatePartly} · {bnNum(s.notStarted)} {STR.rcvChaptersLeft}
      </Muted>
      <Bar share={share} />
      <Muted style={{ marginTop: space(1) }}>
        {bnNum(t.reviewed)}/{bnNum(t.total)} {STR.rcvReviewedOf} ({bnNum(Math.round(share * 100))}%)
      </Muted>
      <CountsLine label={STR.rcvChapterPlans} c={book.chapterPlans} />
      <CountsLine label={STR.rcvSessionPlans} c={book.sessionPlans} />
      <CountsLine label={STR.rcvQuestions} c={book.questions} />
      {rounds.map(([round, list]) => (
        <View key={round} style={{ marginTop: space(2) }}>
          {rotation > 0 ? <Muted>{STR.rcvRound} {bnNum(round)}</Muted> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(1), marginTop: space(1) }}>
            {list.map((ch) => (
              <ChapterChip key={ch.number} ch={ch} selected={sel === ch.number} onPress={() => setSel(sel === ch.number ? null : ch.number)} />
            ))}
          </View>
        </View>
      ))}
      {picked ? (
        <View style={{ marginTop: space(3) }}>
          <Body style={[wrapRowText, { fontWeight: "700" }]}>
            {book.anchorWord} {bnNum(picked.number)} · {stateLabel(picked.state)}
          </Body>
          <CountsLine label={STR.rcvChapterPlans} c={picked.chapterPlans} />
          <CountsLine label={STR.rcvSessionPlans} c={picked.sessionPlans} />
          <CountsLine label={STR.rcvQuestions} c={picked.questions} />
          {picked.reviewerNames.length > 0 ? (
            <Muted style={wrapRowText}>{STR.rcvReviewers}: {picked.reviewerNames.join(", ")}</Muted>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

export default function ReviewCoverageScreen(): React.ReactElement {
  const [q, refetch] = useQuery({ query: REVIEW_COVERAGE_QUERY, requestPolicy: "cache-and-network" });
  const { refreshing, onRefresh } = usePullRefresh(q.fetching, () => refetch({ requestPolicy: "network-only" }));
  const cov = q.data?.reviewCoverage ?? null;
  const [subject, setSubject] = useState<string | null>(null);

  const subjects = useMemo(() => [...new Set((cov?.books ?? []).map((b) => b.subject))].sort(), [cov]);
  const books = (cov?.books ?? []).filter((b) => subject == null || b.subject === subject);

  const rotationLine = !cov
    ? ""
    : cov.rotationChapters <= 0
      ? STR.rcvRotationOff
      : (cov.currentRound != null ? STR.rcvRotationLine : STR.rcvRotationDone)
          .replace("{n}", bnNum(cov.rotationChapters))
          .replace("{round}", bnNum(cov.currentRound ?? 0));

  return (
    <Screen scroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      <QueryGate result={q} onRetry={() => refetch({ requestPolicy: "network-only" })} isEmpty={!cov || cov.books.length === 0} empty={<EmptyState message={STR.rcvEmpty} />}>
        {cov ? (
          <>
            <Muted style={{ marginBottom: space(3) }}>{STR.rcvSubtitle}</Muted>
            <Card>
              <Body style={{ fontWeight: "700" }}>{rotationLine}</Body>
              <Muted style={{ marginTop: space(2) }}>
                {bnNum(cov.chapterStates.done)} {STR.rcvChaptersDone} · {bnNum(cov.chapterStates.inReview)} {STR.rcvChaptersInReview} · {bnNum(cov.chapterStates.partly)} {STR.rcvStatePartly} · {bnNum(cov.chapterStates.notStarted)} {STR.rcvChaptersLeft}
              </Muted>
              <CountsLine label={STR.rcvChapterPlans} c={cov.chapterPlans} />
              <CountsLine label={STR.rcvSessionPlans} c={cov.sessionPlans} />
              <CountsLine label={STR.rcvQuestions} c={cov.questions} />
              <Muted style={[wrapRowText, { marginTop: space(1) }]}>{STR.rcvPlanKindsNote}</Muted>
            </Card>
            <ChipRow>
              <Chip label={STR.rcvAllSubjects} selected={subject == null} onPress={() => setSubject(null)} />
              {subjects.map((sj) => (
                <Chip key={sj} label={subjectLabel(sj)} selected={subject === sj} onPress={() => setSubject(subject === sj ? null : sj)} />
              ))}
            </ChipRow>
            <H2>{STR.rcvHeader}</H2>
            {books.map((b) => (
              <BookCard key={b.key} book={b} rotation={cov.rotationChapters} />
            ))}
          </>
        ) : null}
      </QueryGate>
    </Screen>
  );
}
