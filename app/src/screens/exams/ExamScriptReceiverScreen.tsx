/**
 * ExamScriptReceiverScreen — Setup → "ফেরত খাতা কে নেবে": names who counts the scripts teachers hand back
 * (`setExamScriptReceiver` / `Exam.scriptReceiverUserId`). Nobody picked = the Office login. Changing it needs
 * `exam_results:settings`; anyone who can open the Setup tab may read it. The server checks the person
 * holds `exam_custody:acknowledge`.
 */
import React, { useState } from "react";
import { View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import { EXAMS_QUERY, SET_EXAM_SCRIPT_RECEIVER } from "../../graphql/operations";
import { EXAM_DUTY_STAFF_CANDIDATES } from "../../graphql/examDutiesSetup";
import { Body, Card, Chip, Loader, Muted, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthContext";
import { friendlyError } from "../../lib/errors";
import { STR } from "../../lib/labels";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamScriptReceiver">;

export default function ExamScriptReceiverScreen({ route }: Props): React.ReactElement {
  const { can } = useAuth();
  const canChange = can("exam_results:settings");
  const { examId } = route.params;

  const [examsQ] = useQuery({ query: EXAMS_QUERY, variables: { academicYearId: null } });
  const exam = examsQ.data?.exams?.find((e) => e.id === examId) ?? null;
  const [staffQ] = useQuery({ query: EXAM_DUTY_STAFF_CANDIDATES });
  const staff = staffQ.data?.examDutyStaffCandidates ?? [];
  const [, setReceiver] = useMutation(SET_EXAM_SCRIPT_RECEIVER);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [current, setCurrent] = useState<string | null | undefined>(undefined);
  const nowId = current !== undefined ? current : exam?.scriptReceiverUserId ?? null;
  const nowName = nowId ? staff.find((s) => s.userId === nowId)?.name ?? "—" : STR.ecRcOffice;

  async function pick(userId: string | null): Promise<void> {
    if (!canChange || busy) return;
    setError(null); setOk(null); setBusy(true);
    const res = await setReceiver({ examId, userId });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    setCurrent(res.data?.setExamScriptReceiver?.scriptReceiverUserId ?? null);
    setOk(STR.ecRcSaved);
  }

  if (examsQ.fetching && !examsQ.data) {
    return (
      <Screen>
        <Loader label={STR.loading} />
      </Screen>
    );
  }

  return (
    <Screen scroll>
      {ok ? <Notice message={ok} tone="ok" /> : null}
      {error ? <Notice message={error} tone="danger" /> : null}
      <Card>
        <Body style={{ fontWeight: "700" }}>{STR.ecSetReceiver}</Body>
        <Muted style={{ marginTop: space(1) }}>{STR.ecRcIntro}</Muted>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(3) }}>
          <Chip label={STR.ecRcOffice} selected={!nowId} onPress={() => pick(null)} />
          {staff.map((s) => (
            <Chip key={s.userId} label={s.name} selected={nowId === s.userId} onPress={() => pick(s.userId)} />
          ))}
        </View>
        <Muted style={{ marginTop: space(3) }}>
          {STR.ecRcNow}: {nowName}
        </Muted>
        {!canChange ? <Muted style={{ marginTop: space(2) }}>{STR.ecRcViewOnly}</Muted> : null}
      </Card>
    </Screen>
  );
}
