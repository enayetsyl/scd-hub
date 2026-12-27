/**
 * The fee part of Daily Entry: what the student's fee plan gives for the date (useStudentFees) and
 * the lines of the receipt. The screen owns the lines; nothing here saves anything.
 */
import React, { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useQuery } from "urql";
import { FINANCE_FEE_PAYERS, FINANCE_STUDENT_FEE_HEADS } from "@scd/shared";
import { STUDENT_FEE_HEADS_QUERY, STUDENT_FEE_PAID_QUERY, type StudentFeeHeadsT } from "../../graphql/finance";
import { Body, Muted, Button, Field, Select, Divider, Notice, Row, Loader, Chip, ChipRow, Badge } from "../../components/ui";
import { STR, financeFeeHeadLabel, financeFeePayerLabel } from "../../lib/labels";
import { latinDate, latinMoney } from "./latin";
import { friendlyError } from "../../lib/errors";
import { feeAmountChanged, fundPaidHeads, handFeeLine, isAnswerFor, latinDigits, type FeeFormLine, type PaidFee } from "../../lib/financeInput";
import { useColors } from "../../theme";
import { radius, space } from "../../theme/tokens";

/** Mark an amount that differs from the student's plan. */
const MARK_CHANGED = true;

export interface StudentFees {
  loading: boolean;
  /** null while loading, without a student, or after an error. */
  data: StudentFeeHeadsT | null;
  error: string | null;
  retry: () => void;
  /** False for a student already seen with fee support: typing by hand would leave the payer out. */
  mayByHand: boolean;
  /** This month's saved money, for the second-payment warning. */
  paid: PaidFee[];
  paidFailed: boolean;
}

/** An answer for another student or date is ignored. `reloadKey` rises after a save. */
export function useStudentFees(studentId: string, date: string, reloadKey: number): StudentFees {
  const pause = !studentId || !date;
  const variables = { studentId, date };
  const [q, reload] = useQuery({ query: STUDENT_FEE_HEADS_QUERY, variables, pause, requestPolicy: "network-only" });
  const [p, reloadPaid] = useQuery({ query: STUDENT_FEE_PAID_QUERY, variables, pause, requestPolicy: "network-only" });
  const [supported] = useState(() => new Set<string>());

  // A send whose answer was lost may have saved: read the payments again.
  useEffect(() => {
    if (reloadKey > 0 && !pause) reloadPaid({ requestPolicy: "network-only" });
  }, [reloadKey]);

  const mine = !pause && isAnswerFor(variables, q.operation?.variables);
  const loading = !pause && (!mine || q.fetching || q.stale);
  const paidMine = !pause && isAnswerFor(variables, p.operation?.variables);
  const paidLoading = !pause && (!paidMine || p.fetching || p.stale);
  const data = mine && !loading && !q.error ? (q.data?.studentFeeHeads ?? null) : null;
  if (data?.fundName) supported.add(studentId);
  return {
    loading: loading || paidLoading,
    data,
    error: mine && !loading && q.error ? friendlyError(q.error) : null,
    retry: () => {
      reload({ requestPolicy: "network-only" });
      reloadPaid({ requestPolicy: "network-only" });
    },
    mayByHand: !supported.has(studentId),
    paid: paidMine && !paidLoading && !p.error ? (p.data?.studentFeePaidInMonth ?? []) : [],
    paidFailed: paidMine && !paidLoading && !!p.error,
  };
}

export default function FeeLinesCard({
  studentId,
  fees,
  lines,
  payer,
  total,
  byHand,
  onByHand,
  onPayer,
  onLines,
}: {
  studentId: string;
  fees: StudentFees;
  lines: FeeFormLine[];
  payer: string | null;
  total: number;
  byHand: boolean;
  onByHand: () => void;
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
  // A failed read: nothing can be typed until it is read again or the user chooses to type by hand.
  const mayType = !awaitingPayer && (!fees.error || byHand);
  const data = fees.data;
  const used = lines.map((l) => l.head);
  const free = (FINANCE_STUDENT_FEE_HEADS as readonly string[]).filter((h) => !used.includes(h));
  const setLine = (i: number, patch: Partial<FeeFormLine>): void => onLines(lines.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  return (
    <View>
      <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.finFeeLines}</Body>
      {fees.error ? (
        <View style={{ gap: space(2), marginBottom: space(3) }}>
          <Notice message={`${STR.finFeeHeadsFailed}\n${fees.error}`} tone="danger" />
          <Button title={STR.retry} onPress={fees.retry} />
          {!byHand && fees.mayByHand ? <Button title={STR.finFeeByHand} variant="ghost" onPress={onByHand} /> : null}
        </View>
      ) : null}
      {fees.paidFailed ? <Notice message={STR.finFeePaidCheckFailed} tone="warn" /> : null}
      {data && !data.planSet ? (
        <Muted style={{ marginBottom: space(2) }}>
          {data.planStartsOn ? `${STR.finFeeStartsOn} ${latinDate(data.planStartsOn)}` : STR.finFeeNoPlan}
        </Muted>
      ) : null}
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
          // A wide gap after each head, so the notes under it read as its own.
          <View key={line.head} style={{ marginBottom: space(4) }}>
            <View style={{ flexDirection: "row", alignItems: "stretch", gap: space(2) }}>
              <View
                style={{ flex: 1, justifyContent: "center", paddingHorizontal: space(3), borderRadius: radius.md, backgroundColor: c.primaryContainer }}
              >
                <Text style={{ color: c.onPrimaryContainer }}>{financeFeeHeadLabel(line.head)}</Text>
              </View>
              {/* Takes back the Field's own bottom margin. */}
              <View style={{ width: 130, marginBottom: -space(4) }}>
                <Field
                  value={line.amount}
                  onChangeText={(amount) => setLine(i, { amount: latinDigits(amount) })}
                  keyboardType="number-pad"
                  inputStyle={[{ textAlign: "right" }, MARK_CHANGED && feeAmountChanged(line) && { borderColor: c.warning, borderWidth: 2 }]}
                />
              </View>
            </View>
            {line.other > 0 ? <Muted style={{ marginTop: space(1) }}>{`${STR.finOtherPart} ${latinMoney(line.other)}`}</Muted> : null}
            {MARK_CHANGED && feeAmountChanged(line) ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2), marginTop: space(1) }}>
                <Badge tone="warn" text={STR.finAmountChanged} />
                <Muted>{`${STR.finSetAmount} ${latinMoney(line.set)}`}</Muted>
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
            <Field
              label={STR.finAmount}
              value={line.amount}
              onChangeText={(amount) => setLine(i, { amount: latinDigits(amount) })}
              keyboardType="number-pad"
              inputStyle={{ textAlign: "right" }}
            />
            <Button title={STR.finRemoveLine} variant="ghost" onPress={() => onLines(lines.filter((_, idx) => idx !== i))} />
          </View>
        ),
      )}
      {lines.some((l) => l.set !== null) ? <Muted style={{ marginBottom: space(2) }}>{STR.finFeeFromPlan}</Muted> : null}

      {fundPaidHeads(data?.heads ?? [], payer).map((h) => (
        <Muted key={h.head} style={{ marginBottom: space(2) }}>
          {`${financeFeeHeadLabel(h.head)} — ${STR.finPaidByFund} ${fundName}: ${latinMoney(h.amount)}`}
        </Muted>
      ))}
      {data?.planSet
        ? data.offHeads.map((head) => (
            <Muted key={head} style={{ marginBottom: space(2) }}>
              {head === "TRANSPORT" ? STR.finFeeNoTransport : `${financeFeeHeadLabel(head)} — ${STR.finFeeHeadOff}`}
            </Muted>
          ))
        : null}

      {mayType && free.length > 0 ? (
        <Button title={STR.finAddOtherHead} variant="secondary" onPress={() => onLines([...lines, handFeeLine()])} />
      ) : null}
      <Row label={STR.finFeeTotal} value={latinMoney(total)} />
    </View>
  );
}
