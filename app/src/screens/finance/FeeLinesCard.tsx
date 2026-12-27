/**
 * The fee part of Daily Entry: what the student's fee plan gives for the date (useStudentFees) and
 * the lines of the receipt. The screen owns the lines; nothing here saves anything.
 */
import React, { useEffect } from "react";
import { View } from "react-native";
import { useQuery } from "urql";
import { FINANCE_FEE_PAYERS, FINANCE_STUDENT_FEE_HEADS } from "@scd/shared";
import { STUDENT_FEE_HEADS_QUERY, STUDENT_FEE_HISTORY_QUERY, type FinancePostingT, type StudentFeeHeadsT } from "../../graphql/finance";
import { Body, Muted, Button, Field, Select, Divider, Notice, Row, Loader, Chip, ChipRow, Badge } from "../../components/ui";
import { STR, financeFeeHeadLabel, financeFeePayerLabel, money } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { feeAmountChanged, handFeeLine, type FeeFormLine } from "../../lib/financeInput";
import { useColors } from "../../theme";
import { radius, space } from "../../theme/tokens";
import { useAuth } from "../../auth/AuthContext";

/** Mark an amount that differs from the student's plan. */
const MARK_CHANGED = true;

export interface StudentFees {
  loading: boolean;
  /** null while loading, without a student, or after an error. */
  data: StudentFeeHeadsT | null;
  error: string | null;
  /** The student's earlier fee entries, for the second-payment warning. */
  history: FinancePostingT[];
  historyError: string | null;
}

/** An answer for another student or date is ignored. `reloadKey` rises after a save. */
export function useStudentFees(studentId: string, date: string, reloadKey: number): StudentFees {
  const { can } = useAuth();
  const pause = !studentId || !date;
  const historyPause = !studentId || !can("finance_ledger:view");
  const [q] = useQuery({ query: STUDENT_FEE_HEADS_QUERY, variables: { studentId, date }, pause, requestPolicy: "network-only" });
  const [h, reloadHistory] = useQuery({
    query: STUDENT_FEE_HISTORY_QUERY,
    variables: { studentId },
    pause: historyPause,
    requestPolicy: "network-only",
  });

  // A send whose answer was lost may have saved: read the history again.
  useEffect(() => {
    if (reloadKey > 0 && !historyPause) reloadHistory({ requestPolicy: "network-only" });
  }, [reloadKey]);

  const mine = !pause && q.operation?.variables?.studentId === studentId && q.operation.variables.date === date;
  const loading = !pause && (!mine || q.fetching || q.stale);
  const historyMine = !historyPause && h.operation?.variables?.studentId === studentId;
  const historyLoading = !historyPause && (!historyMine || h.fetching || h.stale);
  return {
    loading: loading || historyLoading,
    data: mine && !loading && !q.error ? (q.data?.studentFeeHeads ?? null) : null,
    error: mine && !loading && q.error ? friendlyError(q.error) : null,
    history: historyMine && !historyLoading ? (h.data?.studentFeeHistory ?? []) : [],
    historyError: historyMine && !historyLoading && h.error ? friendlyError(h.error) : null,
  };
}

export default function FeeLinesCard({
  studentId,
  fees,
  lines,
  payer,
  total,
  onPayer,
  onLines,
}: {
  studentId: string;
  fees: StudentFees;
  lines: FeeFormLine[];
  payer: string | null;
  total: number;
  onPayer: (payer: string) => void;
  onLines: (lines: FeeFormLine[]) => void;
}): React.ReactElement {
  const c = useColors();

  if (!studentId) {
    return (
      <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: radius.md, padding: space(3), marginBottom: space(3) }}>
        <Body>{STR.finPickStudentFirst}</Body>
        <Muted>{STR.finPickStudentFirstHint}</Muted>
      </View>
    );
  }
  if (fees.loading) return <Loader label={STR.loading} />;

  const fundName = fees.data?.fundName ?? null;
  const awaitingPayer = !!fundName && !payer;
  const used = lines.map((l) => l.head);
  const free = (FINANCE_STUDENT_FEE_HEADS as readonly string[]).filter((h) => !used.includes(h));
  const setLine = (i: number, patch: Partial<FeeFormLine>): void => onLines(lines.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  return (
    <View>
      <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.finFeeLines}</Body>
      {fees.error ? <Notice message={fees.error} tone="danger" /> : null}
      {fees.historyError ? <Muted>{fees.historyError}</Muted> : null}
      {fees.data && !fees.data.planSet ? <Muted style={{ marginBottom: space(2) }}>{STR.finFeeNoPlan}</Muted> : null}
      {fundName ? (
        <View style={{ marginBottom: space(2) }}>
          <Body>{STR.finWhoPays}</Body>
          <ChipRow>
            {FINANCE_FEE_PAYERS.map((p) => (
              <Chip
                key={p}
                label={p === "FUND" ? `${financeFeePayerLabel(p)} · ${fundName}` : financeFeePayerLabel(p)}
                selected={payer === p}
                onPress={() => onPayer(p)}
              />
            ))}
          </ChipRow>
        </View>
      ) : null}

      {lines.map((line, i) =>
        line.set !== null && line.head ? (
          <View key={line.head} style={{ marginBottom: space(1) }}>
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space(2) }}>
              <Body style={{ flex: 1, paddingTop: space(3) }}>{financeFeeHeadLabel(line.head)}</Body>
              <View style={{ width: 130 }}>
                <Field value={line.amount} onChangeText={(amount) => setLine(i, { amount })} keyboardType="number-pad" />
              </View>
            </View>
            {line.other > 0 ? <Muted>{`${STR.finOtherPart} ${money(line.other)}`}</Muted> : null}
            {MARK_CHANGED && feeAmountChanged(line) ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) }}>
                <Badge tone="warn" text={STR.finAmountChanged} />
                <Muted>{`${STR.finSetAmount} ${money(line.set)}`}</Muted>
              </View>
            ) : null}
          </View>
        ) : (
          <View key={`hand-${i}`} style={{ marginBottom: space(2) }}>
            <Divider />
            <Select
              label={STR.finHead}
              value={line.head}
              options={(FINANCE_STUDENT_FEE_HEADS as readonly string[])
                .filter((h) => h === line.head || !used.includes(h))
                .map((h) => ({ label: financeFeeHeadLabel(h), value: h }))}
              onChange={(head) => setLine(i, { head })}
            />
            <Field label={STR.finAmount} value={line.amount} onChangeText={(amount) => setLine(i, { amount })} keyboardType="number-pad" />
            <Button title={STR.finRemoveLine} variant="ghost" onPress={() => onLines(lines.filter((_, idx) => idx !== i))} />
          </View>
        ),
      )}
      {lines.some((l) => l.set !== null) ? <Muted style={{ marginBottom: space(2) }}>{STR.finFeeFromPlan}</Muted> : null}

      {!awaitingPayer && free.length > 0 ? (
        <Button title={STR.finAddOtherHead} variant="secondary" onPress={() => onLines([...lines, handFeeLine()])} />
      ) : null}
      <Row label={STR.finFeeTotal} value={money(total)} />
    </View>
  );
}
