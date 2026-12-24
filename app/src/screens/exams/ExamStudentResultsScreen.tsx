/**
 * শিক্ষার্থীদের ফলাফল — published results of every class, for any staff member with `exam_results:view`
 * (owner 24 Dec 2026: all teachers may see any student's result). Read only: exam → class → student → report card.
 *
 * Only PUBLISHED exams are listed; marks still being checked stay on the Office's Results tab. No route params: the
 * sidebar and a pop-up button open it directly.
 */
import React, { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useQuery } from "urql";
import { CLASSES_QUERY, EXAMS_QUERY, EXAM_CLASS_REPORT_CARDS_QUERY, EXAM_PAPERS_QUERY } from "../../graphql/operations";
import { Screen, Card, Body, Muted, Badge, Button, Chip, Divider, Field, Loader, Notice } from "../../components/ui";
import { STR, bnNum, gradeLetterLabel, isoDateLabel } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { openPdf, PDF_SUPPORTED } from "../../lib/pdf";
import { useAuth } from "../../auth/AuthContext";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamStudentResults">;

export default function ExamStudentResultsScreen({ navigation }: Props): React.ReactElement {
  const canView = useAuth().can("exam_results:view");
  const [pickedExam, setPickedExam] = useState<string | null>(null);
  const [classId, setClassId] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const [examsQ] = useQuery({ query: EXAMS_QUERY, variables: { academicYearId: null }, pause: !canView });
  const exams = useMemo(
    () =>
      (examsQ.data?.exams ?? [])
        .filter((e) => !!e.publishedAt)
        .sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt))),
    [examsQ.data],
  );
  const exam = exams.find((e) => e.id === pickedExam) ?? exams[0] ?? null;

  const [classesQ] = useQuery({ query: CLASSES_QUERY, variables: { academicYearId: exam?.academicYearId ?? "" }, pause: !exam });
  const [papersQ] = useQuery({ query: EXAM_PAPERS_QUERY, variables: { examId: exam?.id ?? "" }, pause: !exam });
  const classes = useMemo(() => {
    const withPapers = new Set((papersQ.data?.examPapers ?? []).map((p) => p.classId));
    return (classesQ.data?.classes ?? []).filter((k) => withPapers.has(k.id)).sort((a, b) => a.level - b.level);
  }, [classesQ.data, papersQ.data]);

  const [cardsQ] = useQuery({
    query: EXAM_CLASS_REPORT_CARDS_QUERY,
    variables: { examId: exam?.id ?? "", classId: classId ?? "" },
    pause: !exam || !classId,
  });
  const q = search.trim().toLowerCase();
  const cards = (cardsQ.data?.examClassReportCards ?? []).filter(
    (k) => !q || k.studentName.toLowerCase().includes(q) || k.studentSchoolId.toLowerCase().includes(q),
  );

  if (!canView) return <Screen><Notice message={STR.erzOnlyOffice} tone="danger" /></Screen>;
  if (examsQ.fetching && !examsQ.data) return <Screen><Loader label={STR.loading} /></Screen>;
  if (examsQ.error) return <Screen><Notice message={friendlyError(examsQ.error)} tone="danger" /></Screen>;
  if (!exam) return <Screen><Notice message={STR.srNone} tone="info" /></Screen>;

  const listError = classesQ.error ?? papersQ.error;
  return (
    <Screen scroll>
      <Card>
        <Muted>{STR.srIntro}</Muted>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
          {exams.map((e) => (
            <Chip key={e.id} label={e.name} selected={e.id === exam.id} onPress={() => { setPickedExam(e.id); setClassId(null); }} />
          ))}
        </View>
        <Muted style={{ marginTop: space(2) }}>{STR.exPublished} {isoDateLabel(exam.publishedAt)}</Muted>
      </Card>

      <Card>
        <Body style={{ fontWeight: "700" }}>{STR.srPickClass}</Body>
        {listError ? <Notice message={friendlyError(listError)} tone="danger" /> : null}
        {(classesQ.fetching && !classesQ.data) || (papersQ.fetching && !papersQ.data) ? <Loader label={STR.loading} /> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
          {classes.map((k) => (
            <Chip key={k.id} label={k.nameBn} selected={k.id === classId} onPress={() => { setClassId(k.id); setSearch(""); }} />
          ))}
        </View>
      </Card>

      {!classId ? null : cardsQ.fetching ? (
        <Loader label={STR.loading} />
      ) : cardsQ.error ? (
        <Notice message={friendlyError(cardsQ.error)} tone="danger" />
      ) : (
        <Card>
          <Field label={STR.erzSearch} value={search} onChangeText={setSearch} placeholder={STR.erzSearch} />
          {PDF_SUPPORTED ? (
            <View style={{ alignSelf: "flex-start", marginTop: space(2) }}>
              <Button title={STR.erzClassPdf} variant="secondary" onPress={() => void openPdf(`/pdf/report-card/${exam.id}?classId=${classId}`)} />
            </View>
          ) : null}
          {cards.length === 0 ? <Muted style={{ marginTop: space(3) }}>{STR.erzNoMatch}</Muted> : null}
          {cards.map((k, i) => (
            <View key={k.studentId}>
              {i > 0 ? <Divider /> : null}
              <Pressable
                accessibilityRole="button"
                onPress={() => navigation.navigate("ExamReportCard", { examId: exam.id, studentId: k.studentId, title: k.studentName })}
                style={{ flexDirection: "row", alignItems: "center", gap: space(2), paddingVertical: space(3) }}
              >
                <View style={{ flex: 1 }}>
                  <Body style={{ fontWeight: "700" }}>{k.studentName}</Body>
                  <Muted>
                    {k.studentSchoolId} · {bnNum(k.totals.totalObtained)}/{bnNum(k.totals.totalFullMarks)} · {bnNum(k.totals.gpa.toFixed(2))}
                  </Muted>
                </View>
                <Badge text={gradeLetterLabel(k.totals.letter)} tone={k.totals.letter === "F" ? "danger" : "ok"} />
                <Muted>›</Muted>
              </Pressable>
            </View>
          ))}
        </Card>
      )}
    </Screen>
  );
}
