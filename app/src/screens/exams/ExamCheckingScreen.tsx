/**
 * ExamCheckingScreen — "খাতা দেখা ও নম্বর" (Checking & marks), exam UX job A (owner rulings 20 Dec 2026).
 *
 * One area for everything between "the scripts are back" and "the results are published", with an exam
 * picker on top and five tabs: Overview / Scripts / Checks / Results / Setup. It replaces the sidebar
 * entries "নম্বর ও ফলাফল", "খাতা দেখার অবস্থা", "খাতা বণ্টন" and "বিষয়পত্রের দায়িত্ব"; the old routes redirect here.
 *
 *   · Principal and Office (`exam_results:assign`) work in it; a supervisor (`exam_results:supervise`)
 *     sees the same lists with no action buttons; the Results tab is for Principal and Office only.
 *   · Teachers do not see this area (they keep আমার খাতা, and the old ExamHome screen).
 *   · For now each tab shows the closest EXISTING content (Overview = the old exam hub, Scripts = the script
 *     board, Checks = the problems list, Results = report cards + publish); later jobs replace them.
 *
 * The tab and the paper live in the route params, so a deep link, a notification and the back button all work.
 * Exam-day work (rooms, question papers out, scripts in — "পরীক্ষা কেন্দ্র") is a later job and is not here.
 */
import React, { useState } from "react";
import { ScrollView, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useQuery } from "urql";
import { CURRENT_EXAM_ID_QUERY, EXAMS_QUERY } from "../../graphql/operations";
import { Body, Button, Card, Chip, Loader, Muted, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthContext";
import { STR, examStatusLabel, examTermLabel, isoDateLabel } from "../../lib/labels";
import { checkingAccess, resolveTab, type CheckTab } from "../../lib/examChecking";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";
import { ExamHomeBody } from "./ExamHomeScreen";
import { ExamScriptBoardBody } from "./ExamScriptBoardScreen";
import { ExamCheckingSetup } from "./ExamCheckingSetup";
import { ChecksTab } from "./checking/ChecksTab";
import { ExamResultsTab } from "./checking/ResultsTab";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamChecking">;

const tabLabel = (t: CheckTab): string =>
  t === "overview" ? STR.ecTabOverview
  : t === "scripts" ? STR.ecTabScripts
  : t === "checks" ? STR.ecTabChecks
  : t === "results" ? STR.ecTabResults
  : STR.ecTabSetup;

export default function ExamCheckingScreen({ route, navigation }: Props): React.ReactElement {
  const { can } = useAuth();
  const access = checkingAccess(can);

  const [examsQ] = useQuery({ query: EXAMS_QUERY, variables: { academicYearId: null } });
  const exams = examsQ.data?.exams ?? [];
  const [curQ] = useQuery({ query: CURRENT_EXAM_ID_QUERY });
  const [picked, setPicked] = useState<string | null>(null);
  const examId = picked ?? route.params?.examId ?? curQ.data?.currentExamId ?? exams[0]?.id ?? null;
  const exam = exams.find((e) => e.id === examId) ?? null;

  const tab = resolveTab(route.params?.tab, access);
  const paperId = route.params?.paperId ?? null;

  if (!access.area) {
    return (
      <Screen>
        <Notice message={STR.noPermission} tone="danger" />
      </Screen>
    );
  }
  if (examsQ.fetching && !examsQ.data) {
    return (
      <Screen>
        <Loader label={STR.loading} />
      </Screen>
    );
  }

  const goTab = (t: CheckTab, paper?: string): void => navigation.setParams({ tab: t, paperId: paper });

  return (
    <Screen scroll>
      <View>
        <Body style={{ fontWeight: "700", fontSize: 18 }}>{STR.ecNav}</Body>
        <Muted style={{ fontSize: 12 }}>{STR.ecSub}</Muted>
      </View>

      {exams.length === 0 ? (
        <Card>
          <Muted>{STR.exNoExams}</Muted>
        </Card>
      ) : (
        <Card>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
            {exams.map((e) => (
              <Chip
                key={e.id}
                label={`${e.name} · ${examTermLabel(e.term)}`}
                selected={e.id === examId}
                onPress={() => {
                  setPicked(e.id);
                  navigation.setParams({ examId: e.id, paperId: undefined });
                }}
              />
            ))}
          </View>
          {exam ? (
            <Muted style={{ marginTop: space(2) }}>
              {examStatusLabel(exam.status)}
              {exam.publishedAt ? ` · ${STR.exPublished} ${isoDateLabel(exam.publishedAt)}` : ` · ${STR.exUnpublishedState}`}
            </Muted>
          ) : null}
        </Card>
      )}

      {/* Five tabs; a row that scrolls sideways on a phone. */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space(2) }}>
        {access.tabs.map((t) => (
          <Chip key={t} label={tabLabel(t)} selected={t === tab} onPress={() => goTab(t)} />
        ))}
      </ScrollView>

      {!access.act ? <Notice message={STR.ecReadOnly} tone="info" /> : null}

      {tab === "overview" ? (
        <ExamHomeBody mode="overview" examId={examId} onOpenScripts={(p) => goTab("scripts", p)} />
      ) : tab === "scripts" ? (
        <>
          {access.act ? (
            <View style={{ alignSelf: "flex-start" }}>
              <Button
                title={STR.ecGiveOut}
                onPress={() => navigation.navigate("ExamScriptBatches", { examId: examId ?? undefined })}
              />
            </View>
          ) : null}
          <ExamScriptBoardBody examId={examId} view="scripts" paperId={paperId} />
        </>
      ) : tab === "checks" ? (
        <ChecksTab examId={examId} access={access} />
      ) : tab === "results" ? (
        <ExamResultsTab examId={examId} exam={exam} goTab={goTab} />
      ) : (
        <ExamCheckingSetup examId={examId} exam={exam} />
      )}
    </Screen>
  );
}
