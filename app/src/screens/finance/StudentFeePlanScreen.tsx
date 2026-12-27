/**
 * StudentFeePlanScreen (finance_ledger:fee_plan) — set one student's fee heads and monthly amounts.
 */
import React from "react";
import { Screen, Body } from "../../components/ui";
import { STR } from "../../lib/labels";

export default function StudentFeePlanScreen(): React.ReactElement {
  return (
    <Screen>
      <Body>{STR.finFeePlanHint}</Body>
    </Screen>
  );
}
