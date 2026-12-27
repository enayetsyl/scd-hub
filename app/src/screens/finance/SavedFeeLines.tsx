/** A saved fee receipt's lines: who paid, and which amounts differ from the student's plan. */
import React from "react";
import { View } from "react-native";
import type { FinanceFeeLineT } from "../../graphql/finance";
import { Body, Muted, Badge } from "../../components/ui";
import { STR, financeFeeHeadLabel, financeFeePayerLabel } from "../../lib/labels";
import { space } from "../../theme/tokens";
import { latinMoney } from "./latin";

export default function SavedFeeLines({
  lines,
  payer,
  providerName,
}: {
  lines: readonly FinanceFeeLineT[];
  payer?: string | null;
  providerName?: string | null;
}): React.ReactElement {
  return (
    <View>
      {payer ? <Muted>{[financeFeePayerLabel(payer), providerName].filter(Boolean).join(" · ")}</Muted> : null}
      {lines.map((l) => (
        <View key={l.head} style={{ marginBottom: space(1) }}>
          <Body>{`${financeFeeHeadLabel(l.head)} ${latinMoney(l.amount)}`}</Body>
          {l.setAmount != null && l.setAmount !== l.amount ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) }}>
              <Badge tone="warn" text={STR.finAmountChanged} />
              <Muted>{`${STR.finSetAmount} ${latinMoney(l.setAmount)}`}</Muted>
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}
