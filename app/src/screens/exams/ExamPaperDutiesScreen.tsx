/**
 * ExamPaperDutiesScreen (EF-2, D-#1691) — "বিষয়পত্রের দায়িত্ব": Office/Principal create the exam's
 * class x subject papers from the routine, choose who CHECKS and who RECHECKS each paper, and pick
 * the recheck mode (verify against the script, or blind count).
 *
 * Opened from the exam hub with `examId` + `academicYearId` (the class names come from the year).
 * Needs `exam_results:assign` to pick people and `exam_results:settings` to create papers / set the mode.
 */
import React, { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import {
  ASSIGN_EXAM_DUTY,
  CLASSES_QUERY,
  CURRENT_EXAM_ID_QUERY,
  EXAMS_QUERY,
  EXAM_ASSIGNMENTS_QUERY,
  EXAM_PAPERS_QUERY,
  REVOKE_EXAM_DUTY,
  type ExamAssignmentT,
  type ExamPaperT,
} from "../../graphql/operations";
import {
  EXAM_DUTY_STAFF_CANDIDATES,
  SETUP_EXAM_PAPERS_FROM_ROUTINE,
  SET_EXAM_RECHECK_MODE,
} from "../../graphql/examDutiesSetup";
import { Badge, Body, Button, Card, Chip, Divider, Loader, Muted, Notice, Screen, Select } from "../../components/ui";
import { useAuth } from "../../auth/AuthContext";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum, routineSubjectLabel } from "../../lib/labels";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamPaperDuties">;
type Duty = "CHECKER" | "RECHECKER";

/** Exam UX job A: "বিষয়পত্রের দায়িত্ব" has no sidebar entry any more — it is a row of the Setup tab. The old
 *  sidebar route (no params) redirects to that tab; the Setup rows open it with the exam. */
export default function ExamPaperDutiesScreen({ route, navigation }: Props): React.ReactElement {
  const bare = !route.params;
  useEffect(() => {
    if (bare) navigation.replace("ExamChecking", { tab: "setup" });
  }, [bare, navigation]);
  if (bare) {
    return (
      <Screen>
        <Loader label={STR.loading} />
      </Screen>
    );
  }
  return <PaperDutiesForm route={route} navigation={navigation} />;
}

function PaperDutiesForm({ route }: Props): React.ReactElement {
  // From the exam hub the exam comes in the params; from the sidebar (D-#1720) there are none,
  // so the screen opens on the current exam (the same one the hub opens on).
  const params = route.params;
  const { can } = useAuth();
  const canAssign = can("exam_results:assign");
  const canSettings = can("exam_results:settings");

  const [curQ] = useQuery({ query: CURRENT_EXAM_ID_QUERY, pause: !!params?.examId });
  const [allExamsQ] = useQuery({ query: EXAMS_QUERY, variables: { academicYearId: null }, pause: !!params?.academicYearId });
  const examId = params?.examId ?? curQ.data?.currentExamId ?? "";
  const academicYearId =
    params?.academicYearId ?? (allExamsQ.data?.exams ?? []).find((e) => e.id === examId)?.academicYearId ?? "";

  const [examsQ, refetchExams] = useQuery({ query: EXAMS_QUERY, variables: { academicYearId }, pause: !academicYearId });
  const exam = (examsQ.data?.exams ?? []).find((e) => e.id === examId) ?? null;
  const [papersQ, refetchPapers] = useQuery({
    query: EXAM_PAPERS_QUERY,
    variables: { examId },
    requestPolicy: "cache-and-network",
    pause: !examId,
  });
  const [assignQ, refetchAssign] = useQuery({
    query: EXAM_ASSIGNMENTS_QUERY,
    variables: { examId, paperId: null },
    requestPolicy: "cache-and-network",
    pause: !canAssign || !examId,
  });
  const [classesQ] = useQuery({ query: CLASSES_QUERY, variables: { academicYearId }, pause: !academicYearId });
  const [staffQ] = useQuery({ query: EXAM_DUTY_STAFF_CANDIDATES, pause: !canAssign });

  const [, setup] = useMutation(SETUP_EXAM_PAPERS_FROM_ROUTINE);
  const [, setMode] = useMutation(SET_EXAM_RECHECK_MODE);
  const [, assign] = useMutation(ASSIGN_EXAM_DUTY);
  const [, revoke] = useMutation(REVOKE_EXAM_DUTY);

  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const papers = papersQ.data?.examPapers ?? [];
  const assignments = assignQ.data?.examAssignments ?? [];
  const staff = (staffQ.data?.examDutyStaffCandidates ?? []).map((s) => ({ label: s.name, value: s.userId }));

  const classLabel = useMemo(() => {
    const m = new Map<string, { name: string; level: number }>();
    for (const c of classesQ.data?.classes ?? []) m.set(c.id, { name: c.nameBn, level: c.level });
    return m;
  }, [classesQ.data]);

  const byPaperRole = useMemo(() => {
    const m = new Map<string, ExamAssignmentT>();
    for (const a of assignments) if (a.paperId) m.set(`${a.paperId}|${a.role}`, a);
    return m;
  }, [assignments]);

  const grouped = useMemo(() => {
    const m = new Map<string, ExamPaperT[]>();
    for (const p of papers) m.set(p.classId, [...(m.get(p.classId) ?? []), p]);
    return [...m.entries()].sort(
      (a, b) => (classLabel.get(a[0])?.level ?? 99) - (classLabel.get(b[0])?.level ?? 99),
    );
  }, [papers, classLabel]);

  const unassigned = papers.filter(
    (p) => !byPaperRole.has(`${p.id}|CHECKER`) || !byPaperRole.has(`${p.id}|RECHECKER`),
  ).length;

  async function onSetup(): Promise<void> {
    setError(null); setOk(null); setBusy(true);
    const res = await setup({ examId });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    const r = res.data?.setupExamPapersFromRoutine;
    if (r) {
      setOk(
        `${bnNum(r.created)} ${STR.epdSetupDone} · ${bnNum(r.kept)} ${STR.epdSetupKept}` +
          (r.skipped ? ` · ${bnNum(r.skipped)} ${STR.epdSetupSkipped}` : ""),
      );
    }
    refetchPapers({ requestPolicy: "network-only" });
  }

  async function onMode(mode: string): Promise<void> {
    setError(null); setOk(null); setBusy(true);
    const res = await setMode({ examId, mode });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    refetchExams({ requestPolicy: "network-only" });
  }

  async function onPick(paperId: string, role: Duty, userId: string): Promise<void> {
    setError(null); setOk(null); setBusy(true);
    const current = byPaperRole.get(`${paperId}|${role}`);
    if (current?.userId === userId) { setBusy(false); return; }
    const other = byPaperRole.get(`${paperId}|${role === "CHECKER" ? "RECHECKER" : "CHECKER"}`);
    if (other?.userId === userId) { setBusy(false); return setError(STR.epdSamePerson); }
    // Assign first; only then drop the old holder, so a refused assign never leaves the duty empty.
    const res = await assign({ examId, paperId, userId, role });
    if (res.error) {
      setBusy(false);
      refetchAssign({ requestPolicy: "network-only" });
      return setError(friendlyError(res.error));
    }
    if (current) {
      const rv = await revoke({ assignmentId: current.id });
      if (rv.error) { setBusy(false); refetchAssign({ requestPolicy: "network-only" }); return setError(friendlyError(rv.error)); }
    }
    setBusy(false);
    refetchAssign({ requestPolicy: "network-only" });
  }

  async function onRemove(a: ExamAssignmentT): Promise<void> {
    setError(null); setOk(null); setBusy(true);
    const res = await revoke({ assignmentId: a.id });
    setBusy(false);
    if (res.error) return setError(friendlyError(res.error));
    refetchAssign({ requestPolicy: "network-only" });
  }

  if (papersQ.fetching && !papersQ.data) {
    return (
      <Screen>
        <Loader label={STR.loading} />
      </Screen>
    );
  }

  const mode = exam?.recheckMode ?? "VERIFY";

  function dutyRow(p: ExamPaperT, role: Duty): React.ReactElement {
    const a = byPaperRole.get(`${p.id}|${role}`);
    return (
      <View style={{ marginTop: space(2) }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
          <Muted style={{ flexShrink: 1 }}>
            {role === "CHECKER" ? STR.epdChecker : STR.epdRechecker}: {a ? a.userName ?? "—" : STR.epdNobody}
          </Muted>
          {a && canAssign ? <Button title={STR.epdRemove} variant="ghost" onPress={() => onRemove(a)} disabled={busy} /> : null}
        </View>
        {canAssign ? (
          <Select
            value={a?.userId ?? null}
            options={staff}
            placeholder={STR.epdPick}
            searchable
            onChange={(v) => onPick(p.id, role, v)}
          />
        ) : null}
      </View>
    );
  }

  return (
    <Screen scroll>
      {ok ? <Notice message={ok} tone="ok" /> : null}
      {error ? <Notice message={error} tone="danger" /> : null}

      {canSettings ? (
        <Card>
          <Button title={STR.epdSetup} variant="secondary" onPress={onSetup} loading={busy} disabled={busy} />
          <Body style={{ fontWeight: "700", marginTop: space(3) }}>{STR.epdModeTitle}</Body>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
            <Chip label={STR.epdModeVerify} selected={mode === "VERIFY"} onPress={() => onMode("VERIFY")} />
            <Chip label={STR.epdModeBlind} selected={mode === "BLIND"} onPress={() => onMode("BLIND")} />
          </View>
          <Muted style={{ marginTop: space(2) }}>
            {mode === "VERIFY" ? STR.epdModeVerifyHint : STR.epdModeBlindHint}
          </Muted>
        </Card>
      ) : null}

      {papers.length === 0 ? (
        <Card>
          <Muted>{STR.epdNoPapers}</Muted>
        </Card>
      ) : (
        <Card>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
            <Body style={{ flexShrink: 1, fontWeight: "700" }}>
              {unassigned === 0 ? STR.epdAllAssigned : `${bnNum(unassigned)} ${STR.epdUnassigned}`}
            </Body>
            <Badge text={bnNum(papers.length)} tone={unassigned === 0 ? "ok" : "warn"} />
          </View>
        </Card>
      )}

      {grouped.map(([classId, list]) => (
        <Card key={classId}>
          <Body style={{ fontWeight: "700" }}>{classLabel.get(classId)?.name ?? classId}</Body>
          {list.map((p) => (
            <View key={p.id}>
              <Divider />
              <View style={{ marginTop: space(2) }}>
                <Body style={{ fontWeight: "700" }}>{routineSubjectLabel(p.subject, classLabel.get(classId)?.level)}</Body>
                {dutyRow(p, "CHECKER")}
                {dutyRow(p, "RECHECKER")}
              </View>
            </View>
          ))}
        </Card>
      ))}
    </Screen>
  );
}
