/**
 * ChecksTab — "চেক ও অমিল", the Checks tab of খাতা দেখা ও নম্বর (exam UX job D, research 4.4).
 * Two sub-tabs with counts: the 2nd-check queue, and one mismatch list for the whole exam.
 * Action buttons (give a 2nd check, decide) show only when `access.act`; a supervisor reads only.
 */
import React, { useMemo, useState } from "react";
import { View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery } from "urql";
import { EXAM_SCRIPT_BOARD_QUERY } from "../../../graphql/examScriptBatches";
import { EXAM_CHECK_DIFFERENCES_FOR_EXAM_QUERY } from "../../../graphql/examChecksTab";
import { Card, Chip, Loader, Muted, Notice } from "../../../components/ui";
import { friendlyError } from "../../../lib/errors";
import { STR, bnNum } from "../../../lib/labels";
import { mismatchCounts, secondCounts } from "../../../lib/examChecksTab";
import type { CheckingAccess } from "../../../lib/examChecking";
import { space } from "../../../theme/tokens";
import type { ExamsStackParamList } from "../../../navigation/types";
import { SecondCheckList } from "./SecondCheckList";
import { MismatchList } from "./MismatchList";

type Sub = "second" | "mismatch";

export function ChecksTab({ examId, access }: { examId: string | null; access: CheckingAccess }): React.ReactElement {
  const navigation = useNavigation<NativeStackNavigationProp<ExamsStackParamList>>();
  const [sub, setSub] = useState<Sub>("second");

  const [boardQ] = useQuery({
    query: EXAM_SCRIPT_BOARD_QUERY,
    variables: { examId: examId ?? "" },
    pause: !examId,
    requestPolicy: "cache-and-network",
  });
  const [diffQ, refetchDiffs] = useQuery({
    query: EXAM_CHECK_DIFFERENCES_FOR_EXAM_QUERY,
    variables: { examId: examId ?? "" },
    pause: !examId,
    requestPolicy: "cache-and-network",
  });
  const rows = boardQ.data?.examScriptBoard ?? [];
  const diffs = diffQ.data?.examCheckDifferencesForExam ?? [];
  const sc = useMemo(() => secondCounts(rows), [rows]);
  const mc = useMemo(() => mismatchCounts(diffs), [diffs]);

  if (!examId) {
    return (
      <Card>
        <Muted>{STR.exNoExams}</Muted>
      </Card>
    );
  }

  return (
    <View style={{ gap: space(3) }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
        <Chip
          label={STR.cktSecondTitle.replace("{ng}", bnNum(sc.ngPapers)).replace("{run}", bnNum(sc.running))}
          selected={sub === "second"}
          onPress={() => setSub("second")}
        />
        <Chip label={STR.cktMismatchTitle.replace("{n}", bnNum(mc.open))} selected={sub === "mismatch"} onPress={() => setSub("mismatch")} />
      </View>
      {boardQ.error ? <Notice message={friendlyError(boardQ.error)} tone="danger" /> : null}
      {diffQ.error ? <Notice message={friendlyError(diffQ.error)} tone="danger" /> : null}
      {(sub === "second" ? boardQ.fetching && !boardQ.data : diffQ.fetching && !diffQ.data) ? (
        <Loader label={STR.loading} />
      ) : sub === "second" ? (
        <SecondCheckList
          examId={examId}
          rows={rows}
          counts={sc}
          act={access.act}
          onGive={(paperId) => navigation.navigate("ExamScriptBatches", { examId, paperId, round: 2 })}
        />
      ) : (
        <MismatchList
          rows={diffs}
          act={access.act}
          onChanged={() => {
            refetchDiffs({ requestPolicy: "network-only" });
          }}
          onMore={(paperId) => navigation.navigate("ExamCheckDifferences", { paperId })}
        />
      )}
    </View>
  );
}
