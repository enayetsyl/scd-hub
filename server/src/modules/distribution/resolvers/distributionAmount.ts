/** The money shown on the child page and the section account: information only, nothing reaches fees. */
import { builder } from "../../../schema";
import type { DistributionAmount } from "../types";

export const DistributionAmountRef = builder.objectRef<DistributionAmount>("DistributionAmount");
DistributionAmountRef.implement({
  fields: (t) => ({
    givenCount: t.exposeInt("givenCount"),
    givenTaka: t.exposeInt("givenTaka"),
    toGetCount: t.exposeInt("toGetCount"),
    toGetTaka: t.exposeInt("toGetTaka"),
    noPriceCount: t.exposeInt("noPriceCount"),
  }),
});
