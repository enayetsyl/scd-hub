/**
 * StudentFeePlanScreen (finance_ledger:fee_plan) — set one student's fee heads and monthly amounts.
 * Saving adds a new version; anyone but the Principal is asked for a reason and sends a request.
 */
import React, { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "urql";
import { FINANCE_STUDENT_FEE_HEADS } from "@scd/shared";
import { SET_STUDENT_FEE_PLAN, STUDENT_FEE_PLAN_PAGE_QUERY, STUDENT_FEE_PLAN_PENDING_QUERY } from "../../graphql/finance";
import { FeesNotStartedList, FeesNotStartedSwitch } from "./FeesNotStarted";
import { Screen, Card, Body, Muted, Button, Field, Row, Notice, Divider, Loader } from "../../components/ui";
import { DateField } from "../../components/DateField";
import { FinanceStudentSelect } from "../../components/selects";
import { Pager } from "../../components/Pager";
import { usePageState } from "../../lib/paging";
import { STR, dhakaDateKey, financeFeeHeadLabel } from "../../lib/labels";
import { latinDate, latinMoney } from "./latin";
import { friendlyError } from "../../lib/errors";
import {
  defaultPlanDate,
  feePlanRows,
  laterPlanDate,
  latestFeePlan,
  latinDigits,
  makeSubmitLock,
  readFeePlan,
  type FeePlanProblem,
  type FeePlanRow,
} from "../../lib/financeInput";
import { useColors } from "../../theme";
import { radius, space } from "../../theme/tokens";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../state/ToastContext";
import { useConfirm } from "../../state/ConfirmContext";
import { useApprovalAsk } from "./ApprovalAsk";

const HISTORY_PAGE_SIZE = 10;
/** The server's largest page: the form picks its starting version from these. */
const FORM_PAGE_SIZE = 200;

function problemText(problem: FeePlanProblem): string {
  switch (problem) {
    case "NEED_ONE":
      return STR.finFeePlanNeedOne;
    case "NEED_AMOUNT":
      return STR.finFeePlanNeedAmount;
    case "WHOLE":
      return STR.finFeePlanWhole;
    case "BAD_AMOUNT":
      return STR.finBadAmount;
  }
}

function HeadSwitch({ name, on, onPress }: { name: string; on: boolean; onPress: () => void }): React.ReactElement {
  const c = useColors();
  return (
    <Pressable
      onPress={onPress}
      role="switch"
      aria-checked={on}
      accessibilityLabel={name}
      style={{
        minHeight: 48,
        minWidth: 72,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: space(3),
        borderWidth: 1,
        borderRadius: radius.md,
        borderColor: on ? c.primary : c.border,
        backgroundColor: on ? c.primaryContainer : c.surface,
      }}
    >
      <Text style={{ color: on ? c.onPrimaryContainer : c.textSecondary }}>
        {on ? STR.finFeePlanActive : STR.finFeePlanInactive}
      </Text>
    </Pressable>
  );
}

/** Everything about ONE student. Keyed by the student, so nothing carries over to another. */
function StudentPlan({ studentId, onFeesStopped }: { studentId: string; onFeesStopped: () => void }): React.ReactElement {
  const { can, role } = useAuth();
  const toast = useToast();
  const { confirmAction } = useConfirm();
  const [pendingQ, reloadPending] = useQuery({
    query: STUDENT_FEE_PLAN_PENDING_QUERY,
    variables: { studentId },
    requestPolicy: "network-only",
  });
  const ask = useApprovalAsk(() => reloadPending({ requestPolicy: "network-only" }));
  const waiting = !!pendingQ.data?.studentFeePlanPending;
  // Only the Principal saves directly; anyone else would send the same request a second time.
  const mustWait = role !== "PRINCIPAL" && (waiting || pendingQ.fetching);
  const [, setPlan] = useMutation(SET_STUDENT_FEE_PLAN);

  const [formQ, reloadForm] = useQuery({
    query: STUDENT_FEE_PLAN_PAGE_QUERY,
    variables: { studentId, page: 1, pageSize: FORM_PAGE_SIZE },
    requestPolicy: "network-only",
  });
  const [page, setPage] = usePageState();
  const [historyQ, reloadHistory] = useQuery({
    query: STUDENT_FEE_PLAN_PAGE_QUERY,
    variables: { studentId, page, pageSize: HISTORY_PAGE_SIZE },
    requestPolicy: "network-only",
  });

  // Until the user touches a row (null), the form follows the starting version.
  const [edited, setEdited] = useState<FeePlanRow[] | null>(null);
  const [pickedDate, setPickedDate] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lock] = useState(makeSubmitLock);

  const formData = formQ.operation?.variables?.studentId === studentId ? formQ.data : undefined;
  const loading = formQ.fetching || formQ.stale || (!formData && !formQ.error);
  const start = latestFeePlan(formData?.studentFeePlanPage.rows ?? []);
  const rows = edited ?? feePlanRows(FINANCE_STUDENT_FEE_HEADS, start);
  const versions = formData?.studentFeePlanPage.rows ?? [];
  const effectiveDate = pickedDate ?? defaultPlanDate(dhakaDateKey(), start);
  const later = laterPlanDate(versions, effectiveDate);
  const history = historyQ.operation?.variables?.studentId === studentId ? historyQ.data?.studentFeePlanPage : undefined;

  function setRow(head: string, patch: Partial<FeePlanRow>): void {
    setError(null);
    setEdited(rows.map((r) => (r.head === head ? { ...r, ...patch } : r)));
  }

  async function save(): Promise<void> {
    setError(null);
    const { heads, problem } = readFeePlan(rows, start);
    if (problem) return setError(problemText(problem));
    if (later) {
      const ok = await confirmAction({
        title: STR.finFeePlanEarlierTitle,
        message: `${STR.finFeePlanLater} ${latinDate(later)}\n${STR.finFeePlanEarlierBody}`,
        confirmLabel: STR.finReplaceYes,
        cancelLabel: STR.finReplaceNo,
      });
      if (!ok) return;
    }
    const variables = { studentId, heads, effectiveDate };
    setBusy(true);
    const res = await setPlan(variables);
    setBusy(false);
    if (res.error) {
      if (ask.intercept(res.error, "FEE_PLAN_CHANGE", variables)) return;
      // A toast, so the refusal is seen even after another student was chosen.
      return toast.show(friendlyError(res.error), "danger");
    }
    toast.show(STR.finFeePlanSaved, "ok");
    setEdited(null);
    setPickedDate(null);
    setPage(1);
    reloadForm({ requestPolicy: "network-only" });
    reloadHistory({ requestPolicy: "network-only" });
  }

  if (loading) return <Loader label={STR.loading} />;
  if (formQ.error) return <Notice message={friendlyError(formQ.error)} tone="danger" />;

  return (
    <>
      <Card>
        {start ? null : <Muted style={{ marginBottom: space(2) }}>{STR.finFeePlanNone}</Muted>}
        {rows.map((r) => {
          const name = financeFeeHeadLabel(r.head);
          return (
            <View key={r.head} style={{ marginBottom: space(2) }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space(2), marginBottom: space(1) }}>
                <Body style={{ flex: 1 }}>{name}</Body>
                <HeadSwitch name={name} on={r.on} onPress={() => setRow(r.head, { on: !r.on })} />
              </View>
              {r.on ? (
                <Field label={STR.finAmount} value={r.amount} onChangeText={(amount) => setRow(r.head, { amount: latinDigits(amount) })} keyboardType="number-pad" />
              ) : null}
            </View>
          );
        })}
        <Divider />
        <DateField label={STR.finFeePlanFrom} value={effectiveDate} onChange={setPickedDate} />
        {later ? <Notice message={`${STR.finFeePlanLater} ${latinDate(later)}`} tone="warn" /> : null}
        {waiting ? <Notice message={STR.finFeePlanWaiting} tone="info" /> : null}
        {error ? <Notice message={error} tone="danger" /> : null}
        {ask.card}
        {can("finance_ledger:fee_plan") ? (
          <Button title={STR.finFeePlanSave} onPress={() => void lock(save)} loading={busy} disabled={busy || mustWait} />
        ) : null}
      </Card>

      {can("finance_ledger:fee_plan") ? <FeesNotStartedSwitch studentId={studentId} onSwitchedOn={onFeesStopped} /> : null}

      <Card>
        <Body style={{ fontWeight: "700" }}>{STR.finFeePlanHistory}</Body>
        {historyQ.error ? (
          <Muted style={{ marginTop: space(2) }}>{friendlyError(historyQ.error)}</Muted>
        ) : !history ? (
          <Loader label={STR.loading} />
        ) : history.rows.length === 0 ? (
          <Muted style={{ marginTop: space(2) }}>{STR.finNone}</Muted>
        ) : (
          history.rows.map((v) => (
            <View key={v.id} style={{ marginTop: space(2) }}>
              <Body>{`${STR.finFeePlanFrom}: ${latinDate(v.effectiveDate)}`}</Body>
              {v.heads
                .filter((h) => h.active)
                .map((h) => (
                  <Row key={h.head} label={financeFeeHeadLabel(h.head)} value={latinMoney(h.amount)} />
                ))}
              <Divider />
            </View>
          ))
        )}
        <Pager page={page} pageSize={HISTORY_PAGE_SIZE} total={history?.total ?? 0} onPage={setPage} digits={latinDigits} />
      </Card>
    </>
  );
}

export default function StudentFeePlanScreen(): React.ReactElement {
  const [studentId, setStudentId] = useState("");
  // Bumped when the switch is turned on above, so the list below reads again.
  const [listVersion, setListVersion] = useState(0);
  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4) }} keyboardShouldPersistTaps="handled">
        <Muted style={{ marginBottom: space(2) }}>{STR.finFeePlanHint}</Muted>
        <FinanceStudentSelect label={STR.finStudent} value={studentId} onChange={setStudentId} />
        {studentId ? (
          <StudentPlan
            key={studentId}
            studentId={studentId}
            onFeesStopped={() => {
              setStudentId("");
              setListVersion((v) => v + 1);
            }}
          />
        ) : null}
        <FeesNotStartedList version={listVersion} />
      </ScrollView>
    </Screen>
  );
}
