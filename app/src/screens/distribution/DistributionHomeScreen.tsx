/**
 * Home of giving out books and supplies: one card per section (teacher, given of planned, what
 * waits), the whole-school totals for view_all and the plan setup for manage.
 */
import React, { useCallback, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useQuery } from "urql";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { DISTRIBUTION_OVERVIEW, type DistributionSectionSummaryT } from "../../graphql/distribution";
import { Badge, Body, Button, Card, H2, Muted, Notice, Screen } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { useAuth } from "../../auth/AuthContext";
import { decodePending, pendingKey, type Pending } from "../../lib/distributionForm";
import { STR, bnNum, classLevelLabel } from "../../lib/labels";
import { getItem } from "../../lib/storage";
import { space } from "../../theme";
import type { DistributionStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<DistributionStackParamList, "DistributionHome">;

const ROW = { flexDirection: "row", flexWrap: "wrap", gap: space(2), marginVertical: space(2) } as const;

export default function DistributionHomeScreen({ navigation }: Props): React.ReactElement {
  const { can, user } = useAuth();
  const userId = user?.id ?? "";
  const canGive = can("distribution:give");
  const [q, refetch] = useQuery({ query: DISTRIBUTION_OVERVIEW, requestPolicy: "cache-and-network" });
  const reload = useCallback((): void => refetch({ requestPolicy: "network-only" }), [refetch]);

  // What was given or handed over on another page must show when coming back.
  // Not when the page opened underneath another one (a restored web page): then read on first focus.
  const firstFocus = useRef(navigation.isFocused());
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      reload();
    }, [reload]),
  );

  const plan = q.data?.distributionOverview;
  const sections = plan?.sections ?? [];
  const items = (plan?.items ?? []).filter((i) => i.active);
  const totals = plan?.totals ?? [];

  /** Lists kept on this phone and not yet sent, read again each time the page gets the focus. */
  const [pendings, setPendings] = useState<Pending[]>([]);
  const sectionIds = sections.map((s) => s.sectionId).join(",");
  const itemKeys = items.map((i) => i.key).join(",");
  useFocusEffect(
    useCallback(() => {
      if (!canGive || !userId || !sectionIds || !itemKeys) {
        setPendings([]);
        return;
      }
      let gone = false;
      const read = async (sectionId: string, key: string): Promise<Pending[]> => {
        const kept = decodePending(await getItem(pendingKey(userId, sectionId, key)).catch(() => null));
        return kept && kept.sectionId === sectionId && kept.itemKey === key ? [kept] : [];
      };
      void Promise.all(sectionIds.split(",").flatMap((s) => itemKeys.split(",").map((k) => read(s, k)))).then((found) => {
        if (!gone) setPendings(found.flat());
      });
      return () => {
        gone = true;
      };
    }, [canGive, userId, sectionIds, itemKeys]),
  );

  const priceButton = can("distribution:view") ? (
    <View style={{ marginVertical: space(2) }}>
      <Button title={STR.dstPriceTitle} variant="secondary" onPress={() => navigation.navigate("DistributionPrices")} />
    </View>
  ) : null;

  const card = (s: DistributionSectionSummaryT): React.ReactElement => {
    const params = { sectionId: s.sectionId, title: `${classLevelLabel(s.classLevel)} · ${s.sectionNameBn}` };
    return (
      <Card key={s.sectionId}>
        <H2>{params.title}</H2>
        {pendings.filter((p) => p.sectionId === s.sectionId).map((p) => (
          <Pressable key={p.itemKey} accessibilityRole="button" onPress={() => navigation.navigate("DistributionGive", params)}>
            <Notice
              tone="warn"
              message={STR.dstPending
                .replace("{item}", items.find((i) => i.key === p.itemKey)?.nameBn ?? p.itemKey)
                .replace("{n}", bnNum(p.rows.length))}
            />
          </Pressable>
        ))}
        <Muted>{s.teacherName ? STR.dstTeacher.replace("{name}", s.teacherName) : STR.dstTeacherNone}</Muted>
        <Muted>{STR.dstChildren.replace("{n}", bnNum(s.childCount))}</Muted>
        <Body>{STR.dstGivenOf.replace("{planned}", bnNum(s.planned)).replace("{given}", bnNum(s.given))}</Body>
        <View style={ROW}>
          {s.childrenMissing > 0 ? (
            <Badge text={STR.dstChildrenMissing.replace("{n}", bnNum(s.childrenMissing))} tone="warn" />
          ) : s.planned > 0 ? (
            <Badge text={STR.dstAllGiven} tone="ok" />
          ) : null}
          {s.waitingToReceive > 0 ? <Badge text={STR.dstWaitReceive} tone="danger" /> : null}
          {s.waitingReturns > 0 ? <Badge text={STR.dstWaitReturn} tone="info" /> : null}
        </View>
        <View style={{ gap: space(2) }}>
          {canGive ? (
            <Button title={STR.dstBtnGive} onPress={() => navigation.navigate("DistributionGive", params)} />
          ) : null}
          {can("distribution:view") ? (
            <>
              <Button title={STR.dstBtnAccount} variant="secondary" onPress={() => navigation.navigate("DistributionHandover", params)} />
              <Button title={STR.dstBtnMissing} variant="secondary" onPress={() => navigation.navigate("DistributionMissing", params)} />
            </>
          ) : null}
        </View>
      </Card>
    );
  };

  return (
    <Screen scroll>
      <QueryGate results={[q]} onRetry={reload} loaderLabel={STR.loading}>
        {!plan ? (
          <>
            <Muted>{STR.dstNoPlan}</Muted>
            {priceButton}
          </>
        ) : (
          <>
            <H2>{STR.dstHomeTitle}</H2>
            <Muted>{STR.dstYear.replace("{year}", bnNum(plan.yearLabel))}</Muted>
            {can("distribution:manage") ? (
              <View style={{ marginVertical: space(3) }}>
                <Button title={STR.dstBtnSetup} variant="secondary" onPress={() => navigation.navigate("DistributionSetup")} />
              </View>
            ) : null}
            {priceButton}
            {sections.length === 0 ? <Muted>{STR.dstNoSection}</Muted> : null}
            {sections.map(card)}
            {can("distribution:view_all") && sections.length > 0 ? (
              <Card>
                <H2>{STR.dstSchoolTotals}</H2>
                {items.map((item) => {
                  const total = totals.find((t) => t.itemKey === item.key);
                  if (total && total.planned === 0 && total.given === 0) return null;
                  return (
                    <View key={item.key} style={{ marginBottom: space(2) }}>
                      <Body>{item.nameBn}</Body>
                      <Muted>
                        {`${STR.dstPlanned}: ${bnNum(total?.planned ?? 0)} · ${STR.dstGiven}: ${bnNum(total?.given ?? 0)} · ${STR.dstLeft}: ${bnNum(total?.missing ?? 0)}`}
                      </Muted>
                    </View>
                  );
                })}
              </Card>
            ) : null}
          </>
        )}
      </QueryGate>
    </Screen>
  );
}
