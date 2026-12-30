/**
 * ChildResultsScreen (owner 23 Dec 2026) — the guardian's published exam results for the
 * selected child, fully Bangla: one card per published exam (chips when there is more than
 * one), the subject table, the GPA and grade, and the report card PDF.
 *
 * Every number is derived server-side (the same card the staff and the PDF use); this screen
 * never recomputes. Quran and Arabic are not in the GPA and the screen says so. The result
 * notice opens this screen for its own child and exam (route params). The scanned papers the
 * school has shown for that exam are listed under the table (D-#1749).
 */
import React from "react";
import { ScrollView, View } from "react-native";
import { useQuery } from "urql";
import { GUARDIAN_CHILD_RESULTS_QUERY, type ExamReportRowT } from "../../graphql/operations";
import { Screen, Body, Muted, Card, Badge, Button, Chip, ChipRow, Loader, EmptyState, Notice, Divider } from "../../components/ui";
import { ChildSwitcher } from "../../components/ChildSwitcher";
import GuardianExamScripts from "../../components/GuardianExamScripts";
import { useGuardianChild } from "../../state/GuardianChildContext";
import { STR, bnNum, routineSubjectLabel, gradeLetterLabel } from "../../lib/labels";
import { qxLevelLabel } from "../../lib/quranExam";
import { friendlyError } from "../../lib/errors";
import { openLetterPdf } from "../../lib/pdf";
import { useToast } from "../../state/ToastContext";
import { space } from "../../theme/tokens";

const SEPARATE = ["QURAN", "ARABIC"];

const subjectText = (r: ExamReportRowT): string =>
  r.level ? `${routineSubjectLabel(r.subject)} (${qxLevelLabel(r.level)})` : routineSubjectLabel(r.subject);

export default function ChildResultsScreen({ route }: { route?: { params?: { studentId?: string; examId?: string } } }): React.ReactElement {
  const { selected, selectChild } = useGuardianChild();
  // The result notice names its own child and exam.
  const deepChild = route?.params?.studentId;
  const deepExam = route?.params?.examId;
  React.useEffect(() => {
    if (deepChild) selectChild(deepChild);
  }, [deepChild, selectChild]);
  const sid = selected?.studentId ?? "";
  const [{ data, fetching, error }] = useQuery({
    query: GUARDIAN_CHILD_RESULTS_QUERY,
    variables: { studentId: sid },
    pause: !selected,
    requestPolicy: "cache-and-network",
  });
  const cards = data?.guardianChildResults ?? [];
  const toast = useToast();
  const [pickedExam, setPickedExam] = React.useState<string | null>(null);
  // A pick belongs to one child: switching child starts again from the notice's exam / the newest.
  React.useEffect(() => {
    setPickedExam(null);
  }, [sid]);
  const examId = pickedExam ?? (deepExam && cards.some((c) => c.examId === deepExam) ? deepExam : cards[0]?.examId ?? null);
  // A picked exam this child has no card for never leaves the screen blank: show the newest.
  const card = cards.find((c) => c.examId === examId) ?? cards[0] ?? null;

  return (
    <Screen padded={false}>
      <View style={{ padding: space(4), paddingBottom: 0 }}>
        <ChildSwitcher />
      </View>
      <ScrollView contentContainerStyle={{ flexGrow: 1, padding: space(4), gap: space(3) }}>
        {!selected || (fetching && !data) ? <Loader label={STR.loading} /> : null}
        {error ? <Notice message={friendlyError(error)} tone="danger" /> : null}
        {data && cards.length === 0 && !error ? <EmptyState message={STR.gpResultsNone} /> : null}

        {cards.length > 1 ? (
          <ChipRow>
            {cards.map((c) => (
              <Chip key={c.examId} label={c.examName} selected={c.examId === card?.examId} onPress={() => setPickedExam(c.examId)} />
            ))}
          </ChipRow>
        ) : null}

        {card ? (
          <>
            <Card>
              <Body style={{ fontWeight: "700" }}>{card.studentName}</Body>
              <Muted>
                {card.examName} · {bnNum(card.session)}
              </Muted>
              <View style={{ flexDirection: "row", alignItems: "baseline", gap: space(3), marginTop: space(2) }}>
                <View>
                  <Muted>{STR.gpResGpa}</Muted>
                  <Body style={{ fontSize: 34, fontWeight: "700" }}>{bnNum(card.totals.gpa.toFixed(2))}</Body>
                </View>
                <View>
                  <Muted>{STR.gpResGrade}</Muted>
                  <Body style={{ fontSize: 34, fontWeight: "700" }}>{gradeLetterLabel(card.totals.letter)}</Body>
                </View>
              </View>
              <Muted style={{ marginTop: space(1) }}>
                {STR.gpResTotal}: {bnNum(card.totals.totalObtained)}/{bnNum(card.totals.totalFullMarks)}
              </Muted>
              <Muted style={{ marginTop: space(1) }}>{STR.gpResNotCounted}</Muted>
              {card.totals.failedBySubject ? (
                <View style={{ marginTop: space(2) }}>
                  <Notice
                    message={STR.gpResFailNote.replace("{subjects}", card.totals.failedSubjects.map((s) => routineSubjectLabel(s)).join(", "))}
                    tone="danger"
                  />
                </View>
              ) : null}
            </Card>

            <Card>
              {/* Header row: বিষয় / পূর্ণমান / প্রাপ্ত নম্বর / গ্রেড */}
              <View style={{ flexDirection: "row", gap: space(2) }}>
                <Muted style={{ flex: 3, fontWeight: "700" }}>{STR.gpResSubject}</Muted>
                <Muted style={{ flex: 1.4, fontWeight: "700", textAlign: "right" }}>{STR.gpResFull}</Muted>
                <Muted style={{ flex: 1.6, fontWeight: "700", textAlign: "right" }}>{STR.gpResObtained}</Muted>
                <Muted style={{ flex: 1.1, fontWeight: "700", textAlign: "right" }}>{STR.gpResGrade}</Muted>
              </View>
              {card.rows.map((r, i) => {
                const absent = r.letter === null && r.cells.some((c) => c.absent);
                const failed = r.letter === "F" && !SEPARATE.includes(r.subject.toUpperCase());
                return (
                  <View key={`${r.paperId}|${r.subject}|${i}`}>
                    <Divider />
                    <View style={{ flexDirection: "row", gap: space(2), alignItems: "center", marginTop: space(2) }}>
                      <Body style={{ flex: 3, fontWeight: "700" }}>{subjectText(r)}</Body>
                      <Body style={{ flex: 1.4, textAlign: "right" }}>{bnNum(r.fullMarks)}</Body>
                      <Body style={{ flex: 1.6, textAlign: "right" }}>{absent ? STR.gpResAbsent : bnNum(r.obtained)}</Body>
                      <View style={{ flex: 1.1, alignItems: "flex-end" }}>
                        {r.letter ? <Badge text={gradeLetterLabel(r.letter)} tone={failed || r.letter === "F" ? "danger" : "ok"} /> : <Muted>—</Muted>}
                      </View>
                    </View>
                  </View>
                );
              })}
            </Card>

            <GuardianExamScripts key={`${card.studentId}|${card.examId}`} studentId={card.studentId} examId={card.examId} />

            <Button title={STR.gpResPdf} variant="secondary" onPress={() => void openLetterPdf(`/pdf/report-card/${card.examId}/${card.studentId}`).catch(() => toast.show(STR.errGeneric, "danger"))} />
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
