/**
 * ExamGradeScaleScreen — Setup → "গ্রেড স্কেল": the exam's grade scale (`exams.gradeScale`) as a read-only
 * table (Marks % / Grade / Point), with the pass mark. Nothing here can be changed.
 */
import React from "react";
import { View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useQuery } from "urql";
import { EXAMS_QUERY } from "../../graphql/operations";
import { Body, Card, Divider, Loader, Muted, Notice, Screen } from "../../components/ui";
import { STR, bnNum } from "../../lib/labels";
import { passMarkOf } from "../../lib/examChecking";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamGradeScale">;

export default function ExamGradeScaleScreen({ route }: Props): React.ReactElement {
  const [examsQ] = useQuery({ query: EXAMS_QUERY, variables: { academicYearId: null } });
  const exam = examsQ.data?.exams?.find((e) => e.id === route.params.examId) ?? null;

  if (examsQ.fetching && !examsQ.data) {
    return (
      <Screen>
        <Loader label={STR.loading} />
      </Screen>
    );
  }
  const bands = [...(exam?.gradeScale ?? [])].sort((a, b) => b.minPercent - a.minPercent);
  if (!exam || bands.length === 0) {
    return (
      <Screen>
        <Notice message={STR.noPermission} tone="danger" />
      </Screen>
    );
  }
  const pass = passMarkOf(bands);
  const top = bands[0];
  const rangeText = (b: (typeof bands)[number]): string =>
    b === top
      ? STR.ecGsAbove.replace("{n}", bnNum(b.minPercent))
      : b.point === 0 && pass != null
        ? STR.ecGsBelow.replace("{n}", bnNum(pass))
        : STR.ecGsRange.replace("{a}", bnNum(b.minPercent)).replace("{b}", bnNum(Math.floor(b.maxPercent)));

  const cell = { flex: 1, flexShrink: 1 } as const;
  return (
    <Screen scroll>
      <Card>
        <Body style={{ fontWeight: "700" }}>
          {STR.ecSetGrades} · {exam.name}
        </Body>
        {pass != null ? <Muted>{STR.ecPassLine.replace("{n}", bnNum(pass))}</Muted> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", marginTop: space(3) }}>
          <Body style={{ ...cell, fontWeight: "700" }}>{STR.ecGsMarks}</Body>
          <Body style={{ ...cell, fontWeight: "700" }}>{STR.ecGsGrade}</Body>
          <Body style={{ ...cell, fontWeight: "700" }}>{STR.ecGsPoint}</Body>
        </View>
        {bands.map((b) => (
          <View key={b.letter}>
            <Divider />
            <View style={{ flexDirection: "row", flexWrap: "wrap", paddingVertical: space(2) }}>
              <Body style={cell}>{rangeText(b)}</Body>
              <Body style={{ ...cell, fontWeight: "700" }}>{b.letter}</Body>
              <Body style={cell}>{b.point.toFixed(2)}</Body>
            </View>
          </View>
        ))}
        <Muted style={{ marginTop: space(2) }}>{STR.ecGsNote}</Muted>
      </Card>
    </Screen>
  );
}
