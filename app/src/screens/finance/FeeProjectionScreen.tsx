/**
 * FeeProjectionScreen (fee_projection:view) — the school year's fees against the expenses, month by
 * month, with the year's deficit and the expense estimate. A month's expenses are marked complete,
 * or opened again, with fee_projection:complete_month. The server computes every figure.
 */
import React, { useState } from "react";
import { ScrollView, View } from "react-native";
import { useMutation, useQuery } from "urql";
import {
  FINANCE_FEE_PROJECTION_QUERY,
  SET_FINANCE_MONTH_COMPLETE,
  type FinanceFeeProjectionT,
  type FinanceProjectionEstimateLineT,
  type FinanceProjectionMonthT,
} from "../../graphql/finance";
import { Screen, Card, Body, Muted, Button, Badge, Row, Notice, Divider, Loader, EmptyState } from "../../components/ui";
import { AcademicYearSelect } from "../../components/selects";
import { STR, bnNum, financeExpenseHeadLabel, money, monthLabel } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme/tokens";
import { useAuth } from "../../auth/AuthContext";
import { useConfirm } from "../../state/ConfirmContext";

/** "2031-02" as the month's name with its year. */
function monthName(monthKey: string): string {
  const [year, month] = monthKey.split("-");
  return `${monthLabel(Number(month) - 1)} ${bnNum(year)}`;
}

/** A positive deficit is a deficit; a negative one is a surplus. The amount never carries a minus. */
function balance(deficit: number): { surplus: boolean; amount: string } {
  return { surplus: deficit < 0, amount: money(Math.abs(deficit)) };
}

function signedValue(deficit: number): string {
  const b = balance(deficit);
  return `${b.surplus ? STR.finProjSurplus : STR.finProjDeficit} ${b.amount}`;
}

function sourceText(source: FinanceProjectionEstimateLineT["source"], basisCount: number): string {
  if (source === "BUDGET") return STR.finProjSrcBudget;
  if (source === "PAYROLL") return STR.finProjSrcPayroll;
  return STR.finProjSrcAverage.replace("{n}", bnNum(basisCount));
}

/** The month whose missing fee plans are shown: this month, else the first open one, else the last. */
function noticeMonth(data: FinanceFeeProjectionT): FinanceProjectionMonthT | undefined {
  const months = data.months ?? [];
  return (
    months.find((m) => m.monthKey === data.currentMonth) ??
    months.find((m) => !m.complete) ??
    months[months.length - 1]
  );
}

function YearCard({ data }: { data: FinanceFeeProjectionT }): React.ReactElement | null {
  const totals = data.totals;
  if (!totals) return null;
  const year = balance(totals.deficit);
  return (
    <Card>
      <Body style={{ fontWeight: "700" }}>{STR.finProjYearTotal}</Body>
      <Row label={STR.finProjTotalIncome} value={money(totals.income)} />
      <Row label={STR.finProjExpense} value={money(totals.expense)} />
      <Divider />
      <Muted>{year.surplus ? STR.finProjYearSurplus : STR.finProjYearDeficit}</Muted>
      <Body style={{ fontWeight: "700", fontSize: 24, lineHeight: 34 }}>{year.amount}</Body>
      <Divider />
      <Row label={STR.finProjCompletePart} value={signedValue(totals.completeDeficit)} />
      <Row label={STR.finProjOpenPart} value={signedValue(totals.openDeficit)} />
      <Row
        label={STR.finProjCompleteCount}
        value={STR.finProjCountOf.replace("{done}", bnNum(totals.completeCount)).replace("{total}", bnNum(data.months?.length ?? 0))}
      />
    </Card>
  );
}

function MonthCard({
  month,
  currentMonth,
  saving,
  onComplete,
  onReopen,
}: {
  month: FinanceProjectionMonthT;
  currentMonth: string;
  saving: boolean;
  onComplete: (m: FinanceProjectionMonthT) => void;
  onReopen: (m: FinanceProjectionMonthT) => void;
}): React.ReactElement {
  const { can } = useAuth();
  const result = balance(month.deficit);
  return (
    <Card>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) }}>
        <Body style={{ fontWeight: "700", flexShrink: 1 }}>{monthName(month.monthKey)}</Body>
        <Badge text={month.complete ? STR.finProjComplete : STR.finProjEstimated} tone={month.complete ? "ok" : "warn"} />
      </View>
      <Row label={STR.finProjFees} value={money(month.fees)} />
      {month.feesFromFund > 0 ? <Row label={STR.finProjFromFund} value={money(month.feesFromFund)} /> : null}
      {month.otherIncome !== 0 ? <Row label={STR.finProjOtherIncome} value={money(month.otherIncome)} /> : null}
      <Row label={STR.finProjTotalIncome} value={money(month.income)} />
      <Row label={STR.finProjExpense} value={money(month.expense)} />
      {month.complete ? null : <Row label={STR.finProjEntered} value={money(month.expenseEntered)} />}
      {month.monthKey <= currentMonth ? <Row label={STR.finProjReceived} value={money(month.feesReceived)} /> : null}
      <Divider />
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: space(2) }}>
        <Body style={{ fontWeight: "700", flexShrink: 1 }}>{result.surplus ? STR.finProjSurplus : STR.finProjDeficit}</Body>
        <Body style={{ fontWeight: "700", flexShrink: 1 }}>{result.amount}</Body>
      </View>
      {can("fee_projection:complete_month") && month.canComplete ? (
        <Button title={STR.finProjMarkComplete} onPress={() => onComplete(month)} disabled={saving} style={{ marginTop: space(2) }} />
      ) : null}
      {can("fee_projection:complete_month") && month.complete ? (
        <Button title={STR.finProjReopen} variant="ghost" onPress={() => onReopen(month)} disabled={saving} style={{ marginTop: space(2) }} />
      ) : null}
    </Card>
  );
}

function EstimateCard({ data }: { data: FinanceFeeProjectionT }): React.ReactElement | null {
  const estimate = data.estimate;
  if (!estimate) return null;
  const basisCount = data.basisMonths?.length ?? 0;
  return (
    <Card>
      <Body style={{ fontWeight: "700" }}>{STR.finProjEstimateTitle.replace("{month}", monthName(estimate.monthKey))}</Body>
      <Muted style={{ marginTop: space(1) }}>{STR.finProjEstimateNote}</Muted>
      {(estimate.lines ?? []).map((l) => (
        <Row key={l.head} label={`${financeExpenseHeadLabel(l.head)} · ${sourceText(l.source, basisCount)}`} value={money(l.amount)} />
      ))}
      <Divider />
      <Row label={STR.finProjExpense} value={money(estimate.total)} />
    </Card>
  );
}

export default function FeeProjectionScreen(): React.ReactElement {
  const { confirmAction } = useConfirm();
  const [academicYearId, setAcademicYearId] = useState("");
  const [q, refetch] = useQuery({
    query: FINANCE_FEE_PROJECTION_QUERY,
    variables: { academicYearId },
    pause: !academicYearId,
    requestPolicy: "cache-and-network",
  });
  const [, setMonthComplete] = useMutation(SET_FINANCE_MONTH_COMPLETE);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  // While another year loads, urql still holds the previous year's answer: do not show it.
  const answer = q.data?.financeFeeProjection ?? null;
  const data = answer && answer.academicYearId === academicYearId ? answer : null;
  const withoutPlan = data ? (noticeMonth(data)?.studentsWithoutPlan ?? 0) : 0;

  async function save(monthKey: string, complete: boolean): Promise<void> {
    setSaving(true);
    setError(null);
    setOk(null);
    const res = await setMonthComplete({ monthKey, complete });
    setSaving(false);
    if (res.error) return setError(friendlyError(res.error));
    setOk(complete ? STR.finProjSavedComplete : STR.finProjSavedReopen);
    refetch({ requestPolicy: "network-only" });
  }

  async function onComplete(m: FinanceProjectionMonthT): Promise<void> {
    const body = m.salaryEntered === 0 ? `${STR.finProjConfirmBody}\n${STR.finProjNoSalary}` : STR.finProjConfirmBody;
    const yes = await confirmAction({
      title: STR.finProjConfirmTitle.replace("{month}", monthName(m.monthKey)),
      message: body,
      confirmLabel: STR.finProjYes,
      tone: "primary",
    });
    if (yes) await save(m.monthKey, true);
  }

  async function onReopen(m: FinanceProjectionMonthT): Promise<void> {
    const yes = await confirmAction({
      title: STR.finProjReopenTitle.replace("{month}", monthName(m.monthKey)),
      message: STR.finProjReopenBody,
      confirmLabel: STR.finProjReopenYes,
      tone: "primary",
    });
    if (yes) await save(m.monthKey, false);
  }

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4) }}>
        {error ? <Notice message={error} tone="danger" /> : null}
        {ok ? <Notice message={ok} tone="ok" /> : null}
        <AcademicYearSelect
          variant="filter"
          label={STR.finProjYear}
          value={academicYearId}
          onChange={(v) => {
            setAcademicYearId(v);
            setError(null);
            setOk(null);
          }}
        />
        {!academicYearId ? null : q.error && !data ? (
          <Notice message={friendlyError(q.error)} tone="danger" />
        ) : !data ? (
          q.fetching || q.stale ? <Loader label={STR.loading} /> : <EmptyState message={STR.finNone} />
        ) : (data.months?.length ?? 0) === 0 ? (
          <EmptyState message={STR.finNone} />
        ) : (
          <>
            {q.error ? <Notice message={friendlyError(q.error)} tone="danger" /> : null}
            {withoutPlan > 0 ? <Notice message={STR.finProjNoPlan.replace("{n}", bnNum(withoutPlan))} tone="warn" /> : null}
            <YearCard data={data} />
            {data.months.map((m) => (
              <MonthCard
                key={m.monthKey}
                month={m}
                currentMonth={data.currentMonth}
                saving={saving}
                onComplete={(month) => void onComplete(month)}
                onReopen={(month) => void onReopen(month)}
              />
            ))}
            <EstimateCard data={data} />
            <Muted style={{ marginTop: space(2) }}>{STR.finProjNoteFees}</Muted>
            <Muted style={{ marginTop: space(1) }}>{STR.finProjNoteOut}</Muted>
          </>
        )}
      </ScrollView>
    </Screen>
  );
}
