/**
 * Plan and numbers: the item list (add, rename, take off, put back) and the sections, each
 * opening its own page for numbers, responsible teacher and exceptions.
 */
import React, { useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { useMutation, useQuery } from "urql";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  DISTRIBUTION_OVERVIEW,
  SAVE_DISTRIBUTION_ITEM,
  type DistributionItemT,
} from "../../graphql/distribution";
import { Badge, Body, Button, Card, Field, H2, Muted, Screen } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { useAuth } from "../../auth/AuthContext";
import { useConfirm } from "../../state/ConfirmContext";
import { useToast } from "../../state/ToastContext";
import { makeSubmitLock } from "../../lib/financeInput";
import { friendlyError } from "../../lib/errors";
import { STR, classLevelLabel } from "../../lib/labels";
import { space } from "../../theme";
import type { DistributionStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<DistributionStackParamList, "DistributionSetup">;

const MAX_NAME = 60;

export default function DistributionSetupScreen({ navigation }: Props): React.ReactElement {
  const { can } = useAuth();
  const canManage = can("distribution:manage");
  const toast = useToast();
  const { confirmAction } = useConfirm();
  const [overview, refetch] = useQuery({ query: DISTRIBUTION_OVERVIEW, requestPolicy: "cache-and-network" });
  const [, saveItem] = useMutation(SAVE_DISTRIBUTION_ITEM);
  const plan = overview.data?.distributionOverview;

  const reload = useCallback((): void => refetch({ requestPolicy: "network-only" }), [refetch]);
  useFocusEffect(reload);

  const lock = useRef(makeSubmitLock()).current;
  const [busy, setBusy] = useState(false);
  const run = (save: () => Promise<void>): void =>
    void lock(async () => {
      setBusy(true);
      try {
        await save();
      } finally {
        setBusy(false);
      }
    });

  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState<{ key: string; name: string } | null>(null);

  const send = async (vars: { itemKey: string | null; nameBn: string; active: boolean }): Promise<boolean> => {
    const res = await saveItem(vars);
    if (res.error) {
      toast.show(friendlyError(res.error), "danger");
      // A refusal means the list may have changed; without a connection there is nothing to read.
      if (!res.error.networkError) reload();
      return false;
    }
    toast.show(STR.saved, "ok");
    reload();
    return true;
  };

  const add = async (): Promise<void> => {
    if (await send({ itemKey: null, nameBn: newName.trim(), active: true })) setNewName("");
  };

  const rename = async (item: DistributionItemT, name: string): Promise<void> => {
    if (await send({ itemKey: item.key, nameBn: name.trim(), active: item.active })) setEditing(null);
  };

  const toggle = async (item: DistributionItemT): Promise<void> => {
    if (item.active) {
      const yes = await confirmAction({
        message: STR.dstSetItemOffAsk.replace("{item}", item.nameBn),
        confirmLabel: STR.dstSetItemOff,
      });
      if (!yes) return;
    }
    await send({ itemKey: item.key, nameBn: item.nameBn, active: !item.active });
  };

  return (
    <Screen scroll>
      <QueryGate results={[overview]} onRetry={reload} loaderLabel={STR.loading}>
        {!plan ? (
          <Muted>{STR.dstNoPlan}</Muted>
        ) : (
          <>
            <H2>{STR.dstSetupTitle}</H2>
            <H2>{STR.dstSetSections}</H2>
            <View style={{ gap: space(2), marginBottom: space(4) }}>
              {plan.sections.map((s) => {
                const title = `${classLevelLabel(s.classLevel)} · ${s.sectionNameBn}`;
                return (
                  <Button
                    key={s.sectionId}
                    title={title}
                    variant="secondary"
                    onPress={() => navigation.navigate("DistributionSetupSection", { sectionId: s.sectionId, title })}
                  />
                );
              })}
            </View>

            <H2>{STR.dstSetItems}</H2>
            {plan.items.map((item) => (
              <Card key={item.key}>
                <Body>{item.nameBn}</Body>
                {item.active ? null : (
                  <View style={{ flexDirection: "row", marginTop: space(1) }}>
                    <Badge text={STR.dstSetItemIsOff} />
                  </View>
                )}
                {!canManage ? null : editing?.key === item.key ? (
                  <View style={{ gap: space(2), marginTop: space(2) }}>
                    <Field
                      label={STR.dstSetItemName}
                      value={editing.name}
                      onChangeText={(name) => setEditing({ key: item.key, name })}
                      maxLength={MAX_NAME}
                    />
                    <Button title={STR.save} loading={busy} disabled={!editing.name.trim()}
                      onPress={() => run(() => rename(item, editing.name))} />
                    <Button title={STR.cancel} variant="ghost" disabled={busy} onPress={() => setEditing(null)} />
                  </View>
                ) : (
                  <View style={{ gap: space(2), marginTop: space(2) }}>
                    <Button title={STR.dstSetItemName} variant="ghost" disabled={busy}
                      onPress={() => setEditing({ key: item.key, name: item.nameBn })} />
                    <Button title={item.active ? STR.dstSetItemOff : STR.dstSetItemOn} variant="ghost"
                      disabled={busy || overview.fetching} onPress={() => run(() => toggle(item))} />
                  </View>
                )}
              </Card>
            ))}

            {canManage ? (
              <Card>
                <H2>{STR.dstSetItemNew}</H2>
                <Field label={STR.dstSetItemName} value={newName} onChangeText={setNewName} maxLength={MAX_NAME} />
                <Button title={STR.add} loading={busy} disabled={!newName.trim()} onPress={() => run(add)} />
              </Card>
            ) : null}
          </>
        )}
      </QueryGate>
    </Screen>
  );
}
