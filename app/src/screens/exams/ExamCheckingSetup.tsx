/**
 * Setup tab of "খাতা দেখা ও নম্বর" (research 4.6): a plain list of link rows, each with a one-line status.
 * Nothing is built here except the two small screens it opens — "ফেরত খাতা কে নেবে" and "গ্রেড স্কেল".
 * Every row opens an existing screen; a row shows only when the person may use that screen.
 */
import React, { useMemo } from "react";
import { Pressable, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery } from "urql";
import { EXAM_PAPERS_QUERY, type ExamT } from "../../graphql/operations";
import { EXAM_DUTY_STAFF_CANDIDATES } from "../../graphql/examDutiesSetup";
import { Body, Card, Divider, Muted } from "../../components/ui";
import { useAuth } from "../../auth/AuthContext";
import { STR, bnNum } from "../../lib/labels";
import { passMarkOf } from "../../lib/examChecking";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";

type ExamForSetup = Pick<ExamT, "id" | "academicYearId" | "name" | "gradeScale" | "scriptReceiverUserId" | "startDateKey" | "endDateKey">;

interface Row {
  key: string;
  title: string;
  line?: string;
  show: boolean;
  onPress: () => void;
}

export function ExamCheckingSetup({ examId, exam }: { examId: string | null; exam: ExamForSetup | null }): React.ReactElement {
  const navigation = useNavigation<NativeStackNavigationProp<ExamsStackParamList>>();
  const { can } = useAuth();
  const assign = can("exam_results:assign");
  const settings = can("exam_results:settings");
  const supervise = can("exam_results:supervise");

  const [papersQ] = useQuery({ query: EXAM_PAPERS_QUERY, variables: { examId: examId ?? "" }, pause: !examId });
  const paperCount = papersQ.data?.examPapers?.length ?? 0;
  const [staffQ] = useQuery({ query: EXAM_DUTY_STAFF_CANDIDATES, pause: !exam?.scriptReceiverUserId || !(assign || settings) });
  const receiverName = useMemo(() => {
    if (!exam?.scriptReceiverUserId) return STR.ecReceiverOffice;
    return staffQ.data?.examDutyStaffCandidates?.find((s) => s.userId === exam.scriptReceiverUserId)?.name ?? "—";
  }, [exam?.scriptReceiverUserId, staffQ.data]);
  const pass = exam?.gradeScale ? passMarkOf(exam.gradeScale) : null;

  // Cross-tab links (the exam routine and duty roster live in the syllabus tab, the paper bank in its own).
  const other = (tab: "SyllabusTab" | "ExamPapersTab", screen: string): void =>
    (navigation.getParent() as unknown as { navigate: (r: string, p: unknown) => void } | undefined)?.navigate(tab, { screen });
  const duties = (): void =>
    navigation.navigate("ExamPaperDuties", { examId: exam?.id, academicYearId: exam?.academicYearId, title: exam?.name });

  const rows: Row[] = [
    { key: "exam", title: STR.ecSetExam, line: exam?.name, show: can("exam_syllabus:settings"), onPress: () => other("SyllabusTab", "SyllabusExams") },
    { key: "routine", title: STR.exrNav, show: can("exam_routine:view") || can("exam_routine:manage"), onPress: () => other("SyllabusTab", "ExamRoutine") },
    {
      key: "seats", title: STR.ecSetSeats, show: can("exam_routine:manage") || can("exam_routine:view"),
      onPress: () => navigation.navigate("ExamSeatPlan", { examId: exam?.id, title: exam?.name }),
    },
    { key: "duty", title: STR.edNav, show: can("exam_routine:manage"), onPress: () => other("SyllabusTab", "ExamDutyRoster") },
    { key: "papers", title: STR.ecSetPapers, line: STR.ecPapersN.replace("{n}", bnNum(paperCount)), show: assign || settings, onPress: duties },
    { key: "who", title: STR.ecSetWho, line: STR.ecWhoLine, show: assign || settings, onPress: duties },
    { key: "second", title: STR.ecSetSecond, show: assign || settings, onPress: duties },
    {
      key: "receiver", title: STR.ecSetReceiver, line: receiverName, show: !!exam && (settings || assign || supervise),
      onPress: () => exam && navigation.navigate("ExamScriptReceiver", { examId: exam.id }),
    },
    {
      key: "grades", title: STR.ecSetGrades, line: pass != null ? STR.ecPassLine.replace("{n}", bnNum(pass)) : undefined,
      show: !!exam, onPress: () => exam && navigation.navigate("ExamGradeScale", { examId: exam.id }),
    },
    { key: "qp", title: STR.ecSetQp, show: can("exam_papers:review") || can("exam_papers:view") || can("exam_papers:manage"), onPress: () => other("ExamPapersTab", "ExamPapersHome") },
    {
      key: "scan", title: STR.ecSetScan, show: !!exam && can("class_test_script:scan"),
      onPress: () => exam && navigation.navigate("ExamScriptScan", { examId: exam.id, title: exam.name }),
    },
    {
      key: "log", title: STR.ecSetLog, show: !!exam && can("exam_custody:view"),
      onPress: () => exam && navigation.navigate("ExamCustody", { examId: exam.id, title: exam.name }),
    },
  ].filter((r) => r.show);

  return (
    <Card>
      <Muted>{STR.ecSetupIntro}</Muted>
      {rows.map((r, i) => (
        <View key={r.key}>
          {i > 0 ? <Divider /> : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={r.title}
            onPress={r.onPress}
            style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(2), paddingVertical: space(3) }}
          >
            <View style={{ flexShrink: 1 }}>
              <Body style={{ fontWeight: "700" }}>{r.title}</Body>
              {r.line ? <Muted>{r.line}</Muted> : null}
            </View>
            <Body>›</Body>
          </Pressable>
        </View>
      ))}
    </Card>
  );
}
