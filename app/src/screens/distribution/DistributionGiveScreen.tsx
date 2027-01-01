/** STUB (chunk B0). */
import React from "react";
import { EmptyState, Screen } from "../../components/ui";
import { STR } from "../../lib/labels";

export default function DistributionGiveScreen(): React.ReactElement {
  return (
    <Screen>
      <EmptyState message={STR.dstGiveTitle} />
    </Screen>
  );
}
