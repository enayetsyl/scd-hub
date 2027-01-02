/** The fields of one price row, for adding and for changing. The caller owns the draft and saves it. */
import React from "react";
import { View } from "react-native";
import { Chip, ChipRow, Field, Muted, Select } from "../../components/ui";
import type { DistributionPriceItemT } from "../../graphql/distribution";
import { STR } from "../../lib/labels";

const MAX_NAME = 60;

export interface PriceDraft {
  name: string;
  price: string;
  /** "" = linked to no item. */
  itemKey: string;
  tick: boolean;
}

export const EMPTY_PRICE_DRAFT: PriceDraft = { name: "", price: "", itemKey: "", tick: false };

export function DistributionPriceForm({
  draft, items, onChange, linkLocked = false, lockedName,
}: {
  draft: PriceDraft;
  items: DistributionPriceItemT[];
  onChange: (draft: PriceDraft) => void;
  /** Something was given at this price, so the row stays on its item. */
  linkLocked?: boolean;
  lockedName?: string | null;
}): React.ReactElement {
  const options = [
    { label: STR.dstPriceItemNone, value: "" },
    ...items.map((i) => ({ label: i.nameBn, value: i.key })),
  ];
  // A row may keep a link to an item that has since been taken off the list.
  if (draft.itemKey && !items.some((i) => i.key === draft.itemKey)) {
    options.push({ label: STR.dstPriceItemGone, value: draft.itemKey });
  }
  const pick = (itemKey: string): void => {
    if (itemKey === draft.itemKey) return;
    onChange({ ...draft, itemKey, tick: items.find((i) => i.key === itemKey)?.countByDefault ?? false });
  };

  return (
    <View>
      <Field label={STR.dstPriceName} value={draft.name} onChangeText={(name) => onChange({ ...draft, name })} maxLength={MAX_NAME} />
      <Field label={STR.dstPriceAmount} value={draft.price} onChangeText={(price) => onChange({ ...draft, price })}
        keyboardType="number-pad" maxLength={6} />
      {linkLocked ? (
        <Muted>
          {`${STR.dstPriceItem.replace("{item}", lockedName ?? STR.dstPriceItemGone)}\n${STR.dstPriceItemLocked}`}
        </Muted>
      ) : (
        <Select label={STR.dstPriceItemPick} value={draft.itemKey} options={options} onChange={pick} />
      )}
      {draft.itemKey ? (
        <ChipRow>
          <Chip label={`${draft.tick ? "☑" : "☐"} ${STR.dstPriceTick}`} selected={draft.tick}
            onPress={() => onChange({ ...draft, tick: !draft.tick })} />
        </ChipRow>
      ) : (
        <Muted>{STR.dstPriceTickHint}</Muted>
      )}
    </View>
  );
}
