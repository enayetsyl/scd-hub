/** The money of what one child, or one section, has got and is still to get. Information only. */
import React from "react";
import { Card, H2, Muted, Row } from "../../components/ui";
import type { DistributionAmountT } from "../../graphql/distribution";
import { STR, bnNum, money } from "../../lib/labels";

const line = (n: number, taka: number): string =>
  STR.dstAmountLine.replace("{n}", bnNum(n)).replace("{amount}", money(taka));

export function DistributionAmountCard({ amount }: { amount: DistributionAmountT }): React.ReactElement {
  return (
    <Card>
      <H2>{STR.dstAmountTitle}</H2>
      <Row label={STR.dstAmountGiven} value={line(amount.givenCount, amount.givenTaka)} />
      <Row label={STR.dstAmountToGet} value={line(amount.toGetCount, amount.toGetTaka)} />
      <Row label={STR.dstAmountAll} value={line(amount.givenCount + amount.toGetCount, amount.givenTaka + amount.toGetTaka)} />
      {amount.noPriceCount > 0 ? <Muted>{STR.dstPriceMissing.replace("{n}", bnNum(amount.noPriceCount))}</Muted> : null}
      <Muted>{STR.dstAmountInfo}</Muted>
    </Card>
  );
}
