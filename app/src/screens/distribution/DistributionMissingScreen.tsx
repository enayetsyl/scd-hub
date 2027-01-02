/** Who still misses what: filtered by section and item, paged; a row opens the child's record. */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "urql";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { DISTRIBUTION_MISSING_PAGE, DISTRIBUTION_OVERVIEW } from "../../graphql/distribution";
import { Body, Card, Muted, Screen, Select } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { QueryGate } from "../../components/QueryGate";
import { PAGE_SIZE, usePageState } from "../../lib/paging";
import { STR, bnNum, classLevelLabel } from "../../lib/labels";
import type { DistributionStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<DistributionStackParamList, "DistributionMissing">;

export default function DistributionMissingScreen({ route, navigation }: Props): React.ReactElement {
  const [sectionId, setSectionId] = useState(route.params?.sectionId ?? "");
  const [itemKey, setItemKey] = useState("");
  useEffect(() => setSectionId(route.params?.sectionId ?? ""), [route.params?.sectionId]);
  const [page, setPage] = usePageState(`${sectionId}|${itemKey}`);

  const [overview, refetchOverview] = useQuery({ query: DISTRIBUTION_OVERVIEW, requestPolicy: "cache-and-network" });
  const plan = overview.data?.distributionOverview;
  const [missing, refetchMissing] = useQuery({
    query: DISTRIBUTION_MISSING_PAGE,
    variables: { sectionId: sectionId || null, itemKey: itemKey || null, page, pageSize: PAGE_SIZE },
    pause: !plan,
    requestPolicy: "cache-and-network",
  });

  const reload = useCallback((): void => {
    refetchOverview({ requestPolicy: "network-only" });
    refetchMissing({ requestPolicy: "network-only" });
  }, [refetchOverview, refetchMissing]);

  // A correction made on the child's page must show when coming back.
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

  const items = plan?.items ?? [];
  // Only what the chosen section (or any section shown here) is to get or has.
  const inView = (plan?.sections ?? []).filter((s) => !sectionId || s.sectionId === sectionId);
  const offered = items.filter((i) => i.active && (i.key === itemKey || inView.length === 0 ||
    inView.some((s) => s.totals.some((t) => t.itemKey === i.key && (t.planned > 0 || t.given > 0)))));
  const sectionOptions = [
    { label: STR.dstAllSections, value: "" },
    ...(plan?.sections ?? []).map((s) => ({
      label: `${classLevelLabel(s.classLevel)} · ${s.sectionNameBn}`,
      value: s.sectionId,
    })),
  ];
  const rows = missing.data?.distributionMissingPage?.rows ?? [];

  return (
    <Screen scroll>
      <QueryGate results={[overview]} onRetry={reload} loaderLabel={STR.loading}>
        {!plan ? (
          <Muted>{STR.dstNoPlan}</Muted>
        ) : (
          <>
            <Select value={sectionId} options={sectionOptions} onChange={setSectionId} searchable />
            <Select
              value={itemKey}
              options={[{ label: STR.dstAllItems, value: "" }, ...offered.map((i) => ({ label: i.nameBn, value: i.key }))]}
              onChange={setItemKey}
            />
            <QueryGate results={[missing]} onRetry={reload} loaderLabel={STR.loading}>
              {rows.length === 0 && !missing.fetching ? <Muted>{STR.dstMissingNone}</Muted> : null}
              {rows.map((r) => (
                <Card
                  key={`${r.studentId}|${r.itemKey}`}
                  onPress={() => navigation.navigate("DistributionChild", { studentId: r.studentId, title: r.name })}
                >
                  <Body>{r.name}</Body>
                  <Muted>{`${r.schoolId} · ${classLevelLabel(r.classLevel)} · ${r.sectionNameBn}`}</Muted>
                  <Body>
                    {STR.dstMissingRow.replace("{item}", items.find((i) => i.key === r.itemKey)?.nameBn ?? r.itemKey)
                      .replace("{n}", bnNum(r.missing))}
                  </Body>
                </Card>
              ))}
              <Pager page={page} pageSize={PAGE_SIZE} total={missing.data?.distributionMissingPage?.total ?? 0} onPage={setPage} />
            </QueryGate>
          </>
        )}
      </QueryGate>
    </Screen>
  );
}
