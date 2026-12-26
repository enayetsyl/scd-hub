/**
 * DailyEntryScreen (FIN-2A, finance:manage) — record a fee collection / other income /
 * expense / transfer via recordFinancePosting. The kind discriminates the required
 * block: FEE_COLLECTION needs a student (picked, never typed) + per-head feeLines; OTHER_INCOME an
 * incomeHead; EXPENSE an expenseHead (SALARY may carry a salary base); TRANSFER a mode + toLedger.
 * A save clears the whole entry (date, kind and ledger stay) and says what was saved; the day's
 * entries are listed below, with undo. Every action is re-gated server-side — the Bangla deny
 * surfaces inline.
 */
import React, { useState } from "react";
import { ScrollView, View } from "react-native";
import { useMutation, useQuery } from "urql";
import {
  FINANCE_POSTING_KINDS,
  FINANCE_PAYMENT_MODES,
  FINANCE_INCOME_HEADS,
  FINANCE_EXPENSE_HEADS,
  FINANCE_STUDENT_FEE_HEADS,
} from "@scd/shared";
import { RECORD_FINANCE_POSTING, FINANCE_STUDENTS_QUERY } from "../../graphql/finance";
import { Screen, Card, Body, Button, Field, Select, Divider, Notice, Row } from "../../components/ui";
import { DateField } from "../../components/DateField";
import { FinanceStudentSelect } from "../../components/selects";
import DayEntries from "./DayEntries";
import {
  STR,
  financePostingKindLabel,
  financeModeLabel,
  financeIncomeHeadLabel,
  financeExpenseHeadLabel,
  financeFeeHeadLabel,
  ledgerKindLabel,
  money,
  isoDateLabel,
  dhakaDateKey,
} from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { required } from "../../lib/validate";
import { useToast } from "../../state/ToastContext";
import { space } from "../../theme/tokens";
import { useAuth } from "../../auth/AuthContext";
import { emptyEntry, isAfterToday, makeKeyKeeper, makeSubmitLock, parseAmount, readFeeLines, type EntryFields } from "../../lib/financeInput";

export default function DailyEntryScreen(): React.ReactElement {
  const { can } = useAuth();
  const [, record] = useMutation(RECORD_FINANCE_POSTING);
  const [studentsQ] = useQuery({ query: FINANCE_STUDENTS_QUERY, variables: {} });
  const today = dhakaDateKey();

  // UX-6 default: the entry date is today (editable) — most postings are same-day.
  const [date, setDate] = useState(today);
  const [kind, setKind] = useState<string | null>(null);
  const [mode, setMode] = useState<string | null>(null);
  const [entry, setEntry] = useState<EntryFields>(emptyEntry);
  const { studentId, feeLines, incomeHead, expenseHead, toLedger, salaryBase, amount, note } = entry;
  const set = (patch: Partial<EntryFields>): void => setEntry((e) => ({ ...e, ...patch }));
  /** What the last save wrote, shown until the next one. */
  const [savedText, setSavedText] = useState<string | null>(null);
  // Bumped after a save so the day's list below reloads.
  const [saved, setSaved] = useState(0);

  // R-Validate (UX-1): per-field errors; the toast names the first offending field.
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [lock] = useState(makeSubmitLock);
  const [keys] = useState(makeKeyKeeper);
  /** Set when the answer to a send never came back. */
  const [lost, setLost] = useState(false);
  const fees = readFeeLines(feeLines);
  const toast = useToast();

  function setFeeRow(i: number, patch: Partial<EntryFields["feeLines"][number]>): void {
    setEntry((e) => ({ ...e, feeLines: e.feeLines.map((r, idx) => (idx === i ? { ...r, ...patch } : r)) }));
  }

  function refuse(errors: Record<string, string>, message: string): void {
    setFieldErrors(errors);
    toast.show(message, "danger");
  }

  async function onSubmit(): Promise<void> {
    setFieldErrors({});
    const { firstErrorKey, errors } = required({
      date: { value: date.trim(), message: `${STR.finDate} — ${STR.fieldRequired}` },
      kind: { value: kind, message: `${STR.finKind} — ${STR.fieldRequired}` },
      ...(kind === "FEE_COLLECTION" ? { studentId: { value: studentId, message: `${STR.finStudent} — ${STR.fieldRequired}` } } : {}),
      // The server declares mode non-null; it used to be sent as null and the whole
      // document was rejected, so this never actually reached the server (2026-08-03).
      mode: { value: mode, message: `${STR.finMode} — ${STR.fieldRequired}` },
    });
    if (firstErrorKey) return refuse(errors, errors[firstErrorKey]);
    if (isAfterToday(date.trim(), today)) return refuse({ date: STR.finFutureDate }, STR.finFutureDate);

    const isFee = kind === "FEE_COLLECTION";
    const parsedAmount = isFee ? null : parseAmount(amount);
    const parsedBase = kind === "EXPENSE" && expenseHead === "SALARY" ? parseAmount(salaryBase) : null;
    if (Number.isNaN(parsedAmount) || Number.isNaN(parsedBase)) return refuse({}, STR.finBadAmount);
    if (isFee && fees.problem) {
      return refuse({}, { NO_HEAD: STR.finFeeLineNoHead, NO_AMOUNT: STR.finFeeLineNoAmount, BAD_AMOUNT: STR.finBadAmount }[fees.problem]);
    }
    if (parsedBase !== null && parsedAmount !== null && parsedBase !== parsedAmount) return refuse({}, STR.finSalaryMismatch);

    const variables = {
      date: date.trim(),
      kind: kind!,
      mode: mode!,
      amount: parsedAmount,
      note: note.trim() || null,
      studentId: isFee ? studentId || null : null,
      feeLines: isFee ? fees.lines : null,
      incomeHead: kind === "OTHER_INCOME" ? incomeHead : null,
      expenseHead: kind === "EXPENSE" ? expenseHead : null,
      toLedger: kind === "TRANSFER" ? toLedger : null,
      salaryBaseAmount: parsedBase,
      salaryAdjustments: null,
    };
    setBusy(true);
    setSavedText(null);
    setLost(false);
    const res = await record({ ...variables, clientKey: keys.keyFor(variables) });
    setBusy(false);
    if (res.error) {
      if (res.error.networkError) {
        setLost(true);
        setSaved((n) => n + 1);
      }
      toast.show(friendlyError(res.error), "danger");
      return;
    }
    const posting = res.data?.recordFinancePosting;
    if (posting) {
      const student = studentsQ.data?.financeStudents?.find((s) => s.id === studentId);
      setSavedText(
        [
          STR.finRecorded,
          isoDateLabel(posting.date),
          financePostingKindLabel(posting.kind),
          financeModeLabel(posting.mode),
          posting.kind === "FEE_COLLECTION" && student ? `${student.name} · ${student.schoolId}` : null,
          ...(posting.feeLines ?? []).map((l) => `${financeFeeHeadLabel(l.head)} ${money(l.amount)}`),
          posting.incomeHead ? financeIncomeHeadLabel(posting.incomeHead) : null,
          posting.expenseHead ? financeExpenseHeadLabel(posting.expenseHead) : null,
          posting.toLedger ? ledgerKindLabel(posting.toLedger) : null,
          money(posting.amount),
        ]
          .filter(Boolean)
          .join(" · "),
      );
      toast.show(STR.finRecorded, "ok");
      // UX-6 repeat-entry flow: date, kind and ledger stay; everything of THIS entry goes, so a
      // second tap cannot save the same money twice.
      keys.saved();
      setEntry(emptyEntry());
      setSaved((n) => n + 1);
    }
  }

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4) }} keyboardShouldPersistTaps="handled">
        {savedText ? <Notice message={savedText} tone="ok" /> : null}
        {lost ? <Notice message={STR.finSendLost} tone="warn" /> : null}
        <Card>
          <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.finDailyEntryTitle}</Body>
          <DateField label={STR.finDate} value={date} onChange={setDate} max={today} error={fieldErrors.date} />
          <Select
            label={STR.finKind}
            value={kind}
            options={(FINANCE_POSTING_KINDS as readonly string[]).map((k) => ({ label: financePostingKindLabel(k), value: k }))}
            onChange={setKind}
            placeholder={STR.finPickKind}
          />
          {kind !== "FEE_COLLECTION" ? (
            <Field label={STR.finAmount} value={amount} onChangeText={(t) => set({ amount: t })} keyboardType="number-pad" />
          ) : null}
          <Select
            label={STR.finMode}
            value={mode}
            options={(FINANCE_PAYMENT_MODES as readonly string[]).map((m) => ({ label: financeModeLabel(m), value: m }))}
            onChange={setMode}
          />

          {kind === "FEE_COLLECTION" ? (
            <>
              <Divider />
              <FinanceStudentSelect label={STR.finStudent} value={studentId} onChange={(v) => set({ studentId: v })} />
              <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.finFeeLines}</Body>
              {feeLines.map((r, i) => (
                <View key={i} style={{ marginBottom: space(2) }}>
                  <Select
                    label={STR.finHead}
                    value={r.head}
                    options={(FINANCE_STUDENT_FEE_HEADS as readonly string[]).map((h) => ({ label: financeFeeHeadLabel(h), value: h }))}
                    onChange={(v) => setFeeRow(i, { head: v })}
                  />
                  <Field label={STR.finAmount} value={r.amount} onChangeText={(t) => setFeeRow(i, { amount: t })} keyboardType="number-pad" />
                </View>
              ))}
              <Button title={STR.finAddFeeLine} variant="secondary" onPress={() => setEntry((e) => ({ ...e, feeLines: [...e.feeLines, { head: null, amount: "" }] }))} />
              <Row label={STR.finFeeTotal} value={money(fees.total)} />
            </>
          ) : null}

          {kind === "OTHER_INCOME" ? (
            <Select
              label={STR.finIncomeHead}
              value={incomeHead}
              options={(FINANCE_INCOME_HEADS as readonly string[]).map((h) => ({ label: financeIncomeHeadLabel(h), value: h }))}
              onChange={(v) => set({ incomeHead: v })}
            />
          ) : null}

          {kind === "EXPENSE" ? (
            <>
              <Select
                label={STR.finExpenseHead}
                value={expenseHead}
                options={(FINANCE_EXPENSE_HEADS as readonly string[]).map((h) => ({ label: financeExpenseHeadLabel(h), value: h }))}
                onChange={(v) => set({ expenseHead: v })}
              />
              {expenseHead === "SALARY" ? (
                <Field label={STR.finSalaryBase} value={salaryBase} onChangeText={(t) => set({ salaryBase: t })} keyboardType="number-pad" />
              ) : null}
            </>
          ) : null}

          {kind === "TRANSFER" ? (
            <Select
              label={STR.finToLedger}
              value={toLedger}
              options={(FINANCE_PAYMENT_MODES as readonly string[]).filter((l) => l !== mode).map((l) => ({ label: ledgerKindLabel(l), value: l }))}
              onChange={(v) => set({ toLedger: v })}
            />
          ) : null}

          <Field label={STR.finNote} value={note} onChangeText={(t) => set({ note: t })} multiline />
          <View style={{ marginTop: space(2) }}>
            {can("finance_ledger:create") ? (
              <Button title={STR.finSubmit} onPress={() => void lock(onSubmit)} loading={busy} disabled={busy} />
            ) : null}
          </View>
        </Card>
        {can("finance_ledger:view") ? <DayEntries date={date} reloadKey={saved} /> : null}
      </ScrollView>
    </Screen>
  );
}
