/**
 * TripsScreen (trip day mode, picnic planner) — list of trips, newest dateKey first.
 * Every teacher/staff with `trip:view` sees the whole plan and "my part".
 * Users with `trip:manage` see "নতুন ভ্রমণ" button to create a trip.
 */
import React from "react";
import { RefreshControl, View } from "react-native";
import { useQuery } from "urql";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { TRIPS_QUERY, type TripT } from "../../graphql/trips";
import { Badge, Body, Button, Card, EmptyState, Muted, Notice, Screen } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { useAuth } from "../../auth/AuthContext";
import { usePullRefresh } from "../../lib/useRefresh";
import { STR, bnNum } from "../../lib/labels";
import type { TripStackParamList } from "../../navigation/types";
import { space } from "../../theme";

type Props = NativeStackScreenProps<TripStackParamList, "Trips">;

function Row({ t, onOpen }: { t: TripT; onOpen: () => void }): React.ReactElement {
  return (
    <Card onPress={onOpen} style={{ marginBottom: space(3) }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space(3) }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Body style={{ fontWeight: "700" }}>{t.nameBn}</Body>
          <Muted>{t.placeBn}</Muted>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(1) }}>
            <Badge text={t.status === "ACTIVE" ? STR.tripStActive : STR.tripStDone} tone={t.status === "ACTIVE" ? "info" : "muted"} />
            <Badge text={t.dateKey} tone="muted" />
          </View>
        </View>
        <Button title={STR.tripOpen} variant="secondary" onPress={onOpen} />
      </View>
    </Card>
  );
}

export default function TripsScreen({ navigation }: Props): React.ReactElement {
  const { can } = useAuth();
  const canManage = can("trip:manage");
  const [q, refetch] = useQuery({ query: TRIPS_QUERY, requestPolicy: "cache-and-network" });
  const reload = (): void => refetch({ requestPolicy: "network-only" });
  const { refreshing, onRefresh } = usePullRefresh(q.fetching, reload);
  const trips = q.data?.trips ?? [];
  return (
    <Screen scroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      <Notice tone="info" message={STR.tripsHint} />
      {canManage && (
        <View style={{ marginBottom: space(3) }}>
          <Button title={STR.tripPlanNew} onPress={() => navigation.navigate("TripEdit", {})} />
        </View>
      )}
      <QueryGate results={[q]} onRetry={reload} loaderLabel={STR.loading}>
        {trips.length === 0 ? (
          <EmptyState message={STR.tripsEmpty} />
        ) : (
          <View style={{ marginTop: space(3) }}>
            {trips.map((t) => (
              <Row
                key={t.id}
                t={t}
                onOpen={() => navigation.navigate("Trip", { tripId: t.id, title: t.nameBn })}
              />
            ))}
          </View>
        )}
      </QueryGate>
    </Screen>
  );
}