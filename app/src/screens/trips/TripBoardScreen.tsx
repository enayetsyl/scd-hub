/**
 * TripBoardScreen (picnic planner) — the head-count board ("মোট হিসাব"), computed in the app from TRIP_QUERY.
 * Route: TripBoard { tripId, title } — everyone with trip:view.
 * "আসেনি" (absent) and "চলে গেছে" (left part-way) are counted apart; a seat is any seat but the lap.
 */
import React, { useMemo } from "react";
import { RefreshControl, View } from "react-native";
import type { ViewStyle } from "react-native";
import { useQuery } from "urql";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { TRIP_QUERY } from "../../graphql/trips";
import { Badge, Body, Button, Card, Muted, Notice, Screen } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { usePullRefresh } from "../../lib/useRefresh";
import { STR, bnNum } from "../../lib/labels";
import type { TripStackParamList } from "../../navigation/types";
import { space, useColors } from "../../theme";
import { computeTripStats } from "./tripStats";

type Props = NativeStackScreenProps<TripStackParamList, "TripBoard">;

const rowWrap: ViewStyle = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(1) };

export default function TripBoardScreen({ route, navigation }: Props): React.ReactElement {
  const { tripId, title } = route.params;
  const colors = useColors();
  const [q, refetch] = useQuery({ query: TRIP_QUERY, variables: { id: tripId }, requestPolicy: "cache-and-network" });
  const reload = (): void => refetch({ requestPolicy: "network-only" });
  const { refreshing, onRefresh } = usePullRefresh(q.fetching, reload);

  const trip = q.data?.trip;
  const stats = useMemo(() => (trip ? computeTripStats(trip.people, trip.groups) : null), [trip]);
  const n = (v: number): string => bnNum(v);

  return (
    <Screen scroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      <QueryGate results={[q]} onRetry={reload} loaderLabel={STR.loading}>
        {trip && stats ? (
          <View>
            <View style={[rowWrap, { marginBottom: space(2) }]}>
              <Badge text={trip.trip.status === "ACTIVE" ? STR.tripStActive : STR.tripStDone} tone={trip.trip.status === "ACTIVE" ? "info" : "muted"} />
              <Button title={STR.tripEPrintPlan} variant="secondary" onPress={() => navigation.navigate("TripPrint", { tripId, title })} />
            </View>

            <Card style={{ marginBottom: space(3) }}>
              <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.tripETotals}</Body>
              <View style={rowWrap}>
                <Badge text={STR.tripETotal.replace("{n}", n(stats.all))} tone="brand" />
                <Badge text={STR.tripEStudents.replace("{n}", n(stats.students))} tone="info" />
                <Badge text={STR.tripEBoys.replace("{n}", n(stats.boys))} tone="muted" />
                <Badge text={STR.tripEGirls.replace("{n}", n(stats.girls))} tone="muted" />
                <Badge text={STR.tripEStaff.replace("{n}", n(stats.staff))} tone="muted" />
                {stats.guests > 0 ? <Badge text={STR.tripEGuests.replace("{n}", n(stats.guests))} tone="muted" /> : null}
                {stats.children > 0 ? <Badge text={STR.tripEChildren.replace("{n}", n(stats.children))} tone="muted" /> : null}
                <Badge text={STR.tripEAbsent.replace("{n}", n(stats.absent))} tone={stats.absent > 0 ? "warn" : "ok"} />
                <Badge text={STR.tripELeft.replace("{n}", n(stats.left))} tone={stats.left > 0 ? "warn" : "ok"} />
              </View>
            </Card>

            {stats.noVehicle > 0 ? <Notice tone="warn" message={STR.tripENoVehicle.replace("{n}", n(stats.noVehicle))} /> : null}
            {stats.careGroups.filter((r) => r.leaderAbsent && r.orphans > 0).map((r) => (
              <Notice key={r.group.id} tone="danger" message={STR.tripELeaderAbsent.replace("{group}", r.group.nameBn).replace("{n}", n(r.orphans))} />
            ))}
            {stats.noCareGroup - stats.leaderAbsentChildren > 0 ? <Notice tone="warn" message={STR.tripENoCareGroup.replace("{n}", n(stats.noCareGroup - stats.leaderAbsentChildren))} /> : null}

            {stats.byClass.length > 0 ? (
              <Card style={{ marginBottom: space(3) }}>
                <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.tripEByClass}</Body>
                {stats.byClass.map((r) => (
                  <View key={r.label} style={[rowWrap, { paddingVertical: space(1), borderBottomWidth: 1, borderBottomColor: colors.border }]}>
                    <View style={{ flexGrow: 1, flexBasis: 90 }}>
                      <Body>{r.label}</Body>
                    </View>
                    <Badge text={STR.tripEBoys.replace("{n}", n(r.boys))} tone="muted" />
                    <Badge text={STR.tripEGirls.replace("{n}", n(r.girls))} tone="muted" />
                    <Badge text={STR.tripETotal.replace("{n}", n(r.total))} tone="info" />
                  </View>
                ))}
              </Card>
            ) : null}

            {stats.vehicles.length > 0 ? (
              <Card style={{ marginBottom: space(3) }}>
                <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.tripEByVehicle}</Body>
                {stats.vehicles.map((r) => (
                  <View key={r.vehicle.id} style={{ paddingVertical: space(2), borderBottomWidth: 1, borderBottomColor: colors.border }}>
                    <View style={rowWrap}>
                      <Body style={{ fontWeight: "700" }}>{r.vehicle.nameBn} ({r.vehicle.code})</Body>
                      <Badge
                        text={r.capacity ? STR.tripESeated.replace("{seated}", n(r.seated)).replace("{capacity}", n(r.capacity)) : STR.tripESeatedNoCap.replace("{seated}", n(r.seated))}
                        tone={r.over ? "danger" : "ok"}
                      />
                      {r.lap > 0 ? <Badge text={STR.tripELapN.replace("{n}", n(r.lap))} tone="muted" /> : null}
                    </View>
                    <Muted>{STR.tripEPeopleN.replace("{n}", n(r.occupants.length))}</Muted>
                    {!r.capacity ? <Muted>{STR.tripESeatsNotSet}</Muted> : null}
                    {r.over ? <Muted>{STR.tripEOverCapacity}</Muted> : null}
                    {r.careGroups.length > 0 ? <Muted>{STR.tripECareGroupsInVehicle}: {r.careGroups.map((g) => g.nameBn).join(", ")}</Muted> : null}
                  </View>
                ))}
              </Card>
            ) : null}

            {stats.careGroups.length > 0 ? (
              <Card style={{ marginBottom: space(3) }}>
                <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.tripEByCareGroup}</Body>
                {stats.careGroups.map((r) => (
                  <View key={r.group.id} style={{ paddingVertical: space(2), borderBottomWidth: 1, borderBottomColor: colors.border }}>
                    <View style={rowWrap}>
                      <Body style={{ fontWeight: "700" }}>{r.group.nameBn} ({r.group.code})</Body>
                      <Badge text={STR.tripEMembers.replace("{n}", n(r.members.length))} tone="info" />
                    </View>
                    <Muted>{STR.tripELeader}: {r.group.leaderName ?? STR.tripNoLeader}</Muted>
                    {r.group.helperNames.length > 0 ? <Muted>{STR.tripEHelpers}: {r.group.helperNames.join(", ")}</Muted> : null}
                    {r.vehicles.length > 0 ? <Muted>{STR.tripEVehicles}: {r.vehicles.map((v) => v.nameBn).join(", ")}</Muted> : null}
                  </View>
                ))}
              </Card>
            ) : null}
          </View>
        ) : null}
      </QueryGate>
    </Screen>
  );
}
