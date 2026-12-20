/**
 * ExamScriptBoardScreen — the old "খাতা দেখার অবস্থা" route. Since the Exam UX rework (20 Dec 2026) it only
 * redirects to the Scripts tab of "খাতা দেখা ও নম্বর" (ExamCheckingScreen); the lists it used to hold live in
 * ScriptsTab and ChecksTab. Kept so old links and phones on an older bundle still land somewhere useful.
 */
import React, { useEffect } from "react";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { Loader, Screen } from "../../components/ui";
import { STR } from "../../lib/labels";
import type { ExamsStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamScriptBoard">;

/** The old "খাতা দেখার অবস্থা" sidebar route: opens the Scripts tab of খাতা দেখা ও নম্বর. */
export default function ExamScriptBoardScreen({ route, navigation }: Props): React.ReactElement {
  const examId = route.params?.examId;
  const paperId = route.params?.paperId;
  useEffect(() => {
    navigation.replace("ExamChecking", { tab: "scripts", examId, paperId });
  }, [navigation, examId, paperId]);
  return (
    <Screen>
      <Loader label={STR.loading} />
    </Screen>
  );
}
