/**
 * "খাতা ছাড়া নম্বর" — a section of আমার খাতা: the papers where the teacher is checker / rechecker but holds no
 * script bundle, each opening the old enter-marks / recheck screen. Hidden when there are none.
 */
import React from "react";
import { View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery } from "urql";
import { CLASSES_QUERY, CURRENT_EXAM_ID_QUERY, EXAMS_QUERY, EXAM_PAPERS_QUERY, MY_EXAM_DUTIES_QUERY } from "../../graphql/operations";
import { Body, Button, Card, Muted } from "../../components/ui";
import { STR, routineSubjectLabel } from "../../lib/labels";
import { marksWithoutScripts, paperTitle } from "../../lib/examChecking";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";

export function MarksWithoutScripts({ bundlePaperIds }: { bundlePaperIds: ReadonlySet<string> }): React.ReactElement | null {
  const navigation = useNavigation<NativeStackNavigationProp<ExamsStackParamList>>();
  const [curQ] = useQuery({ query: CURRENT_EXAM_ID_QUERY });
  const examId = curQ.data?.currentExamId ?? null;
  const [dutiesQ] = useQuery({ query: MY_EXAM_DUTIES_QUERY, variables: { examId }, pause: !examId });
  const [papersQ] = useQuery({ query: EXAM_PAPERS_QUERY, variables: { examId: examId ?? "" }, pause: !examId });
  const [examsQ] = useQuery({ query: EXAMS_QUERY, variables: { academicYearId: null }, pause: !examId });
  const yearId = examsQ.data?.exams?.find((e) => e.id === examId)?.academicYearId ?? "";
  const [classesQ] = useQuery({ query: CLASSES_QUERY, variables: { academicYearId: yearId }, pause: !yearId });

  const papers = papersQ.data?.examPapers ?? [];
  const items = marksWithoutScripts(dutiesQ.data?.myExamDuties ?? [], bundlePaperIds, papers);
  if (items.length === 0) return null;
  const cls = new Map((classesQ.data?.classes ?? []).map((c) => [c.id, c]));

  return (
    <Card>
      <Body style={{ fontWeight: "700" }}>{STR.ecNoScripts}</Body>
      <Muted>{STR.ecNoScriptsHint}</Muted>
      {items.map((it) => {
        const p = papers.find((x) => x.id === it.paperId);
        if (!p) return null;
        const c = cls.get(p.classId);
        const title = paperTitle(c?.nameBn, routineSubjectLabel(p.subject, c?.level));
        return (
          <View key={`${it.paperId}-${it.role}`} style={{ marginTop: space(3), flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) }}>
            <Body style={{ flexShrink: 1 }}>{title}</Body>
            <Button
              title={it.role === "CHECKER" ? STR.exEnterMarks : STR.exRecheckTitle}
              variant="secondary"
              onPress={() =>
                it.role === "CHECKER"
                  ? navigation.navigate("ExamMarkGrid", { paperId: p.id, title })
                  : navigation.navigate("ExamRecheck", { paperId: p.id, title })
              }
            />
          </View>
        );
      })}
    </Card>
  );
}
