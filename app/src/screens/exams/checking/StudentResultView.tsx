/**
 * Student result page (research 5.7) — the report card restyled for the Results tab: name, ID, class, section and
 * position; each subject with its written and verbal parts, mark, grade and the highest in class; the separate Quran
 * exam line (Class 1–5); total, GPA, grade and the plain "why F" note; previous / next student; and a button to the
 * full card (school comment, PDF). Every number comes from the server; nothing is recomputed here.
 */
import React from "react";
import { View } from "react-native";
import { Badge, Body, Button, Card, Divider, Muted, Notice } from "../../../components/ui";
import { STR, bnNum, gradeLetterLabel, routineSubjectLabel } from "../../../lib/labels";
import { isRowAbsent, isRowMissing, partsOf, type ResultView } from "../../../lib/examResults";
import { space } from "../../../theme";

const num = (n: number): string => bnNum(Math.round(n * 10) / 10);

export interface StudentResultViewProps {
  view: ResultView;
  /** The student's class, in table order, for the previous / next arrows. */
  order: ResultView[];
  className: string;
  level: number | null;
  onPick: (studentId: string) => void;
  onBack: () => void;
  onOpenCard: (studentId: string) => void;
}

export function StudentResultView({ view, order, className, level, onPick, onBack, onOpenCard }: StudentResultViewProps): React.ReactElement {
  const i = order.findIndex((v) => v.s.studentId === view.s.studentId);
  const prev = i > 0 ? order[i - 1] : null;
  const next = i >= 0 && i < order.length - 1 ? order[i + 1] : null;
  const completeCount = order.filter((v) => v.complete).length;
  const q = view.s.quran;
  return (
    <View style={{ gap: space(3) }}>
      <View style={{ alignSelf: "flex-start" }}>
        <Button title={STR.erzBack} variant="ghost" onPress={onBack} />
      </View>
      <Card>
        <Body style={{ fontWeight: "700", fontSize: 18 }}>{view.s.nameBn || view.s.name}</Body>
        {view.s.nameBn ? <Muted>{view.s.name}</Muted> : null}
        <Muted>
          {view.s.schoolId} · {className}
          {view.s.sectionName ? ` · ${STR.erzSection} ${view.s.sectionName}` : ""}
        </Muted>
        <Muted>
          {view.position ? `${STR.erzPosition}: ${bnNum(view.position)} / ${bnNum(completeCount)}` : STR.erzWaiting}
        </Muted>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(3) }}>
          <Button title={`‹ ${STR.erzPrev}`} variant="secondary" disabled={!prev} onPress={() => prev && onPick(prev.s.studentId)} />
          <Button title={`${STR.erzNext} ›`} variant="secondary" disabled={!next} onPress={() => next && onPick(next.s.studentId)} />
        </View>
      </Card>

      <Card>
        {view.s.rows.map((r, idx) => {
          const p = partsOf(r);
          const missing = isRowMissing(r);
          return (
            <View key={r.paperId}>
              {idx > 0 ? <Divider /> : null}
              <View style={{ marginTop: space(2) }}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
                  <Body style={{ flexShrink: 1, fontWeight: "700" }}>{routineSubjectLabel(r.subject, level)}</Body>
                  {missing ? (
                    <Badge text={STR.erzNotMarked} tone="muted" />
                  ) : isRowAbsent(r) ? (
                    <Badge text={STR.erzAbsent} tone="warn" />
                  ) : (
                    <Badge text={gradeLetterLabel(r.letter)} tone={r.letter === "F" ? "danger" : "ok"} />
                  )}
                </View>
                {!missing && !isRowAbsent(r) ? (
                  <Body>
                    {num(r.obtained)} / {num(r.fullMarks)}
                  </Body>
                ) : null}
                <Muted>
                  {p.hasVerbal
                    ? `${STR.erzWritten} ${p.written === null ? "—" : num(p.written)} · ${STR.erzVerbal} ${p.verbal === null ? STR.erzWaiting : num(p.verbal)}`
                    : r.cells.map((c) => (c.value === null ? "—" : num(c.value))).join(" · ")}
                  {r.highest !== null ? ` · ${STR.erzHighest}: ${num(r.highest)}` : ""}
                </Muted>
              </View>
            </View>
          );
        })}
        {q ? (
          <View>
            <Divider />
            <View style={{ marginTop: space(2) }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
                <Body style={{ flexShrink: 1, fontWeight: "700" }}>{STR.erzQuran} ({STR.erzQuranSep})</Body>
                {q.absent ? (
                  <Badge text={STR.erzAbsent} tone="warn" />
                ) : q.mark === null ? (
                  <Badge text={STR.erzNotMarked} tone="muted" />
                ) : (
                  <Badge text={gradeLetterLabel(q.letter)} tone={q.letter === "F" ? "danger" : "ok"} />
                )}
              </View>
              {q.mark !== null ? <Body>{num(q.mark)} / {num(q.fullMarks)}</Body> : null}
              <Muted>{STR.erzQuranNote}</Muted>
            </View>
          </View>
        ) : null}
        <Divider />
        <View style={{ marginTop: space(2) }}>
          {view.complete ? (
            <>
              <Body style={{ fontWeight: "700" }}>
                {STR.erzTotal} {num(view.total)} / {num(view.fullMarks)} · {bnNum(view.pct)}% · {STR.erzGpa} {bnNum(view.gpa.toFixed(2))} · {gradeLetterLabel(view.letter)}
              </Body>
              {view.failed ? <Notice message={STR.erzFNote} tone="warn" /> : null}
            </>
          ) : (
            <Notice message={STR.erzWaitingNote} tone="info" />
          )}
        </View>
      </Card>

      <View style={{ alignSelf: "flex-start" }}>
        <Button title={STR.erzComment} variant="secondary" onPress={() => onOpenCard(view.s.studentId)} />
      </View>
    </View>
  );
}
