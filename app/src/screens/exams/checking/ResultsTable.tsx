/**
 * One class's results table (research 5.4): one row per student, a column per subject (mark, grade below it;
 * "লিখিত + মৌখিক" where the subject has a verbal part), the separate Quran exam column for Class 1–5, total,
 * GPA, grade. The name column stays fixed while the subjects scroll sideways; on a phone a "cards" switch shows
 * one student per card instead. Pure counting lives in lib/examResults.ts.
 */
import React from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Body, Muted, Badge } from "../../../components/ui";
import { useColors, space } from "../../../theme";
import { STR, bnNum, gradeLetterLabel, routineSubjectLabel } from "../../../lib/labels";
import { isRowAbsent, isRowMissing, partsOf, subjectsOf, type ResultView } from "../../../lib/examResults";
import type { OverviewRowT, OverviewPaperT } from "../../../graphql/examResultsOverview";

const ROW_H = 60;
const COL_W = 84;
const NAME_W = 150;

const num = (n: number): string => bnNum(Math.round(n * 10) / 10);

export interface ResultsTableProps {
  views: ResultView[];
  level: number | null;
  papers: OverviewPaperT[];
  sortSubject: string | null;
  onSortSubject: (subject: string | null) => void;
  onOpenStudent: (studentId: string) => void;
  cards: boolean;
}

function SubjectCell({ row, open }: { row: OverviewRowT | undefined; open: boolean }): React.ReactElement {
  const c = useColors();
  if (!row) return <Muted>—</Muted>;
  if (isRowMissing(row)) {
    const p = partsOf(row);
    return (
      <View>
        <Muted style={{ fontSize: 12 }}>{STR.erzNotMarked}</Muted>
        {p.hasVerbal && p.written !== null ? <Muted style={{ fontSize: 11 }}>{STR.erzWritten} {num(p.written)}</Muted> : null}
      </View>
    );
  }
  if (isRowAbsent(row)) return <Muted style={{ fontSize: 12 }}>Ab · {STR.erzAbsent}</Muted>;
  const p = partsOf(row);
  const failed = row.letter === "F";
  return (
    <View>
      <Body style={{ fontWeight: "700", color: failed ? c.error : c.textPrimary }}>
        {num(row.obtained)}
        {open ? <Body style={{ color: c.warning }}> ●</Body> : null}
      </Body>
      <Muted style={{ fontSize: 11, color: failed ? c.error : c.textSecondary }}>
        {gradeLetterLabel(row.letter)}
        {p.hasVerbal ? ` · ${num(p.written ?? 0)}+${num(p.verbal ?? 0)}` : ""}
      </Muted>
    </View>
  );
}

function QuranCell({ v }: { v: ResultView }): React.ReactElement {
  const c = useColors();
  const q = v.s.quran;
  if (!q) return <Muted style={{ fontSize: 12 }}>—</Muted>;
  if (q.absent) return <Muted style={{ fontSize: 12 }}>Ab · {STR.erzAbsent}</Muted>;
  if (q.mark === null) return <Muted style={{ fontSize: 12 }}>{STR.erzNotMarked}</Muted>;
  const failed = q.letter === "F";
  return (
    <View>
      <Body style={{ fontWeight: "700", color: failed ? c.error : c.textPrimary }}>{num(q.mark)}/{num(q.fullMarks)}</Body>
      <Muted style={{ fontSize: 11, color: failed ? c.error : c.textSecondary }}>{gradeLetterLabel(q.letter)}</Muted>
    </View>
  );
}

function nameOf(v: ResultView): string {
  return v.s.nameBn || v.s.name;
}

export function ResultsTable(p: ResultsTableProps): React.ReactElement {
  const c = useColors();
  const subjects = subjectsOf(p.views);
  const hasQuran = p.views.some((v) => v.s.quran !== null);
  const openPapers = new Set(p.papers.filter((x) => !x.tabulated).map((x) => x.paperId));
  const paperBy = new Map(p.papers.map((x) => [x.paperId, x]));
  const rowOf = (v: ResultView, subject: string): OverviewRowT | undefined => v.s.rows.find((r) => r.subject === subject);
  const fullOf = (subject: string): number => {
    const r = p.views.map((v) => rowOf(v, subject)).find((x) => x);
    return r ? r.fullMarks : 100;
  };
  const verbalOf = (subject: string): boolean => {
    const r = p.views.map((v) => rowOf(v, subject)).find((x) => x);
    return !!r && !!(r.paperId && paperBy.get(r.paperId)?.hasVerbal);
  };

  if (p.cards) {
    return (
      <View style={{ gap: space(2) }}>
        {p.views.map((v) => (
          <Pressable
            key={v.s.studentId}
            onPress={() => p.onOpenStudent(v.s.studentId)}
            style={{ borderWidth: 1, borderColor: c.border, borderRadius: 12, padding: space(3), backgroundColor: c.surface }}
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: space(2) }}>
              <View style={{ flexShrink: 1, flexBasis: 160, flexGrow: 1 }}>
                <Body style={{ fontWeight: "700" }}>{v.position ? `${bnNum(v.position)}. ` : ""}{nameOf(v)}</Body>
                <Muted style={{ fontSize: 12 }}>{v.s.schoolId}{v.s.sectionName ? ` · ${v.s.sectionName}` : ""}</Muted>
              </View>
              {v.complete ? (
                <Badge text={`${gradeLetterLabel(v.letter)} · ${STR.erzGpa} ${bnNum(v.gpa.toFixed(2))}`} tone={v.failed ? "danger" : "ok"} />
              ) : (
                <Badge text={STR.erzWaiting} tone="muted" />
              )}
            </View>
            {v.complete ? <Muted>{STR.erzTotal}: {num(v.total)}/{num(v.fullMarks)} ({bnNum(v.pct)}%)</Muted> : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
              {subjects.map((s) => {
                const r = rowOf(v, s);
                const missing = !r || isRowMissing(r);
                return (
                  <Muted key={s} style={{ fontSize: 12, color: r && !missing && r.letter === "F" ? c.error : c.textSecondary }}>
                    {routineSubjectLabel(s, p.level)} {!r ? "—" : missing ? "–" : isRowAbsent(r) ? "Ab" : num(r.obtained)}
                  </Muted>
                );
              })}
              {hasQuran ? (
                <Muted style={{ fontSize: 12 }}>
                  {STR.erzQuran} {v.s.quran ? (v.s.quran.absent ? "Ab" : v.s.quran.mark === null ? "–" : num(v.s.quran.mark)) : "—"}
                </Muted>
              ) : null}
            </View>
          </Pressable>
        ))}
      </View>
    );
  }

  const headerStyle = { height: ROW_H, justifyContent: "center" as const, borderBottomWidth: 1, borderColor: c.border };
  const rowStyle = { height: ROW_H, justifyContent: "center" as const, borderBottomWidth: 1, borderColor: c.border };
  return (
    <View style={{ flexDirection: "row", borderWidth: 1, borderColor: c.border, borderRadius: 12, overflow: "hidden", backgroundColor: c.surface }}>
      {/* Fixed name column */}
      <View style={{ width: NAME_W, borderRightWidth: 1, borderColor: c.border }}>
        <View style={[headerStyle, { paddingHorizontal: space(2) }]}>
          <Body style={{ fontWeight: "700" }}>{STR.erzStudentCol}</Body>
        </View>
        {p.views.map((v) => (
          <Pressable key={v.s.studentId} onPress={() => p.onOpenStudent(v.s.studentId)} style={[rowStyle, { paddingHorizontal: space(2) }]}>
            <Body numberOfLines={1} style={{ fontWeight: "700" }}>{v.position ? `${bnNum(v.position)}. ` : ""}{nameOf(v)}</Body>
            <Muted style={{ fontSize: 11 }}>{v.s.schoolId}{v.s.sectionName ? ` · ${v.s.sectionName}` : ""}</Muted>
          </Pressable>
        ))}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator style={{ flex: 1 }}>
        <View>
          <View style={{ flexDirection: "row" }}>
            {subjects.map((s) => (
              <Pressable
                key={s}
                onPress={() => p.onSortSubject(p.sortSubject === s ? null : s)}
                style={[headerStyle, { width: COL_W, paddingHorizontal: space(2), backgroundColor: p.sortSubject === s ? c.primaryContainer : undefined }]}
              >
                <Body numberOfLines={1} style={{ fontWeight: "700", fontSize: 13 }}>{routineSubjectLabel(s, p.level)}</Body>
                <Muted style={{ fontSize: 10 }}>
                  {fullOf(s) !== 100 ? `/${bnNum(fullOf(s))}` : ""}{verbalOf(s) ? ` ${STR.erzVerbal}` : ""}
                </Muted>
              </Pressable>
            ))}
            {hasQuran ? (
              <View style={[headerStyle, { width: COL_W, paddingHorizontal: space(2) }]}>
                <Body numberOfLines={1} style={{ fontWeight: "700", fontSize: 13 }}>{STR.erzQuran}</Body>
                <Muted style={{ fontSize: 10 }}>{STR.erzQuranSep}</Muted>
              </View>
            ) : null}
            <View style={[headerStyle, { width: COL_W, paddingHorizontal: space(2) }]}><Body style={{ fontWeight: "700", fontSize: 13 }}>{STR.erzTotal}</Body></View>
            <View style={[headerStyle, { width: 64, paddingHorizontal: space(2) }]}><Body style={{ fontWeight: "700", fontSize: 13 }}>{STR.erzGpa}</Body></View>
            <View style={[headerStyle, { width: 64, paddingHorizontal: space(2) }]}><Body style={{ fontWeight: "700", fontSize: 13 }}>{STR.erzGrade}</Body></View>
          </View>
          {p.views.map((v) => (
            <Pressable key={v.s.studentId} onPress={() => p.onOpenStudent(v.s.studentId)} style={{ flexDirection: "row" }}>
              {subjects.map((s) => {
                const r = rowOf(v, s);
                return (
                  <View key={s} style={[rowStyle, { width: COL_W, paddingHorizontal: space(2) }]}>
                    <SubjectCell row={r} open={!!r && openPapers.has(r.paperId)} />
                  </View>
                );
              })}
              {hasQuran ? (
                <View style={[rowStyle, { width: COL_W, paddingHorizontal: space(2) }]}><QuranCell v={v} /></View>
              ) : null}
              {v.complete ? (
                <>
                  <View style={[rowStyle, { width: COL_W, paddingHorizontal: space(2) }]}>
                    <Body style={{ fontWeight: "700" }}>{num(v.total)}</Body>
                    <Muted style={{ fontSize: 11 }}>{bnNum(v.pct)}%</Muted>
                  </View>
                  <View style={[rowStyle, { width: 64, paddingHorizontal: space(2) }]}><Body>{bnNum(v.gpa.toFixed(2))}</Body></View>
                  <View style={[rowStyle, { width: 64, paddingHorizontal: space(2) }]}>
                    <Body style={{ fontWeight: "700", color: v.failed ? c.error : c.textPrimary }}>{gradeLetterLabel(v.letter)}</Body>
                  </View>
                </>
              ) : (
                <View style={[rowStyle, { width: COL_W + 128, paddingHorizontal: space(2) }]}>
                  <Muted style={{ fontSize: 12 }}>{STR.erzWaiting}</Muted>
                </View>
              )}
            </Pressable>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}
