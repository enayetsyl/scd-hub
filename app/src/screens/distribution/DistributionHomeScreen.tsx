/**
 * Home of giving out books and supplies: one card per section (teacher, given of planned, what
 * waits), the whole-school totals for view_all and the plan setup for manage.
 */
import React, { useCallback, useRef } from "react";
import { View } from "react-native";
import { useQuery } from "urql";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { DISTRIBUTION_OVERVIEW, type DistributionSectionSummaryT } from "../../graphql/distribution";
import { Badge, Body, Button, Card, H2, Muted, Screen } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { useAuth } from "../../auth/AuthContext";
import { STR, bnNum, classLevelLabel } from "../../lib/labels";
import { space } from "../../theme";
import type { DistributionStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<DistributionStackParamList, "DistributionHome">;

const ROW = { flexDirection: "row", flexWrap: "wrap", gap: space(2), marginVertical: space(2) } as const;

export default function DistributionHomeScreen({ navigation }: Props): React.ReactElement {
  const { can } = useAuth();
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

  const card = (s: DistributionSectionSummaryT): React.ReactElement => {
    const params = { sectionId: s.sectionId, title: `${classLevelLabel(s.classLevel)} · ${s.sectionNameBn}` };
    return (
      <Card key={s.sectionId}>
        <H2>{params.title}</H2>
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
          {can("distribution:give") ? (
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
          <Muted>{STR.dstNoPlan}</Muted>
        ) : (
          <>
            <H2>{STR.dstHomeTitle}</H2>
            <Muted>{STR.dstYear.replace("{year}", bnNum(plan.yearLabel))}</Muted>
            {can("distribution:manage") ? (
              <View style={{ marginVertical: space(3) }}>
                <Button title={STR.dstBtnSetup} variant="secondary" onPress={() => navigation.navigate("DistributionSetup")} />
              </View>
            ) : null}
            {sections.length === 0 ? <Muted>{STR.dstNoSection}</Muted> : null}
            {sections.map(card)}
            {can("distribution:view_all") && sections.length > 0 ? (
              <Card>
                <H2>{STR.dstSchoolTotals}</H2>
                {items.map((item) => {
                  const total = totals.find((t) => t.itemKey === item.key);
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
