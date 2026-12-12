/**
 * TripMessagesScreen (picnic planner) — guardian message templates filled from the trip detail,
 * with a copy button. Route: TripMessages { tripId, title } — trip:manage only.
 */
import React, { useMemo, useState } from "react";
import { View } from "react-native";
import type { ViewStyle } from "react-native";
import { useQuery } from "urql";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import * as Clipboard from "expo-clipboard";
import { TRIP_QUERY } from "../../graphql/trips";
import { Body, Button, Card, Chip, ChipRow, EmptyState, Notice, Screen } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { useAuth } from "../../auth/AuthContext";
import { STR } from "../../lib/labels";
import type { TripStackParamList } from "../../navigation/types";
import { space, useColors } from "../../theme";
import { TRIP_MESSAGE_TEMPLATES, fillTripMessage, formatTripDate, formatTripTime } from "./tripMessageTemplates";

type Props = NativeStackScreenProps<TripStackParamList, "TripMessages">;
type Lang = "bn" | "en";

const rowWrap: ViewStyle = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(1) };

export default function TripMessagesScreen({ route }: Props): React.ReactElement {
  const { tripId } = route.params;
  const colors = useColors();
  const { can } = useAuth();
  const manage = can("trip:manage");

  const [q, refetch] = useQuery({ query: TRIP_QUERY, variables: { id: tripId }, pause: !manage, requestPolicy: "cache-and-network" });
  const [lang, setLang] = useState<Lang>("bn");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const trip = q.data?.trip;
  const values = useMemo(
    () =>
      trip
        ? {
            tripName: trip.trip.nameBn,
            date: formatTripDate(trip.trip.dateKey, lang),
            place: trip.trip.placeBn,
            departAt: formatTripTime(trip.trip.departAt, lang),
            returnAt: formatTripTime(trip.trip.returnAt, lang),
          }
        : null,
    [trip, lang],
  );

  const copy = async (text: string, key: string): Promise<void> => {
    setFailed(false);
    try {
      await Clipboard.setStringAsync(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 2000);
    } catch {
      setFailed(true);
    }
  };

  if (!manage) {
    return (
      <Screen>
        <EmptyState message={STR.tripPlanNoAccess} />
      </Screen>
    );
  }

  return (
    <Screen scroll>
      <QueryGate results={[q]} onRetry={() => refetch({ requestPolicy: "network-only" })} loaderLabel={STR.loading}>
        {trip && values ? (
          <View>
            {failed ? <Notice tone="danger" message={STR.tripECopyFailed} /> : null}
            <ChipRow>
              <Chip label={STR.tripEBangla} selected={lang === "bn"} onPress={() => setLang("bn")} />
              <Chip label={STR.tripEEnglish} selected={lang === "en"} onPress={() => setLang("en")} />
            </ChipRow>
            <View style={{ height: space(3) }} />
            {TRIP_MESSAGE_TEMPLATES.map((tmpl) => {
              const filled = fillTripMessage(lang === "bn" ? tmpl.textBn : tmpl.textEn, values);
              const done = copiedKey === tmpl.key;
              return (
                <Card key={tmpl.key} style={{ marginBottom: space(3) }}>
                  <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR[tmpl.titleKey]}</Body>
                  <View style={{ backgroundColor: colors.surfaceAlt, padding: space(3), borderRadius: 8, marginBottom: space(2) }}>
                    <Body>{filled}</Body>
                  </View>
                  <View style={rowWrap}>
                    <Button title={done ? STR.tripECopiedShort : STR.tripECopy} variant={done ? "secondary" : "primary"} onPress={() => { void copy(filled, tmpl.key); }} />
                  </View>
                </Card>
              );
            })}
          </View>
        ) : null}
      </QueryGate>
    </Screen>
  );
}
