/**
 * TripPrintScreen (picnic planner) — the plan as a plain black-on-white page ("ছাপার পাতা").
 * Route: TripPrint { tripId, title } — everyone with trip:view. Reads TRIP_QUERY + tripProgram.
 * Order: title and date, totals, ONE SECTION PER VEHICLE (a new page each on web), care groups, program.
 * Web: a print button calls window.print(). Phones: the same page and a note that printing is on the web app.
 */
import React, { useMemo } from "react";
import { Platform, ScrollView, Text, View } from "react-native";
import type { TextStyle, ViewStyle } from "react-native";
import { useQuery } from "urql";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { TRIP_QUERY, type TripPersonT } from "../../graphql/trips";
import { TRIP_PROGRAM_QUERY } from "../../graphql/tripProgram";
import { Button, Notice, Screen } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { STR, bnNum } from "../../lib/labels";
import type { TripStackParamList } from "../../navigation/types";
import { computeTripStats, LAP_SEAT } from "./tripStats";
import { formatTripDate, formatTripTime } from "./tripMessageTemplates";

type Props = NativeStackScreenProps<TripStackParamList, "TripPrint">;

// Print colours are fixed on purpose: black on white, whatever the app theme.
const INK = "#000000";
const LINE = "#555555";
const text: TextStyle = { color: INK, fontSize: 13 };
const bold: TextStyle = { color: INK, fontSize: 13, fontWeight: "700" };
const DASH = "—";
const pageBreak = { breakBefore: "page" } as unknown as ViewStyle;

function H({ children }: { children: React.ReactNode }): React.ReactElement {
  return <Text style={{ color: INK, fontSize: 16, fontWeight: "700", marginTop: 14, marginBottom: 6 }}>{children}</Text>;
}

function Line({ label, value }: { label: string; value: string }): React.ReactElement {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", paddingVertical: 2 }}>
      <Text style={bold}>{label}: </Text>
      <Text style={[text, { flexShrink: 1 }]}>{value}</Text>
    </View>
  );
}

/** Plain table: every column shares the width by its flex weight, so a 4-column table fits a 360px phone. */
function Table({ heads, flex, rows }: { heads: string[]; flex: number[]; rows: string[][] }): React.ReactElement {
  const cell = (c: string, i: number, last: boolean, head: boolean): React.ReactElement => (
    <Text key={i} style={[head ? bold : text, { flex: flex[i] ?? 1, minWidth: 0, padding: 4, borderRightWidth: last ? 0 : 1, borderRightColor: LINE, fontSize: 12 }]}>
      {c}
    </Text>
  );
  return (
    <View style={{ borderWidth: 1, borderColor: LINE, marginBottom: 10 }}>
      <View style={{ flexDirection: "row", borderBottomWidth: 1, borderBottomColor: LINE }}>{heads.map((h, i) => cell(h, i, i === heads.length - 1, true))}</View>
      {rows.map((r, ri) => (
        <View key={ri} style={{ flexDirection: "row", borderBottomWidth: ri === rows.length - 1 ? 0 : 1, borderBottomColor: "#bbbbbb" }}>
          {r.map((c, i) => cell(c, i, i === r.length - 1, false))}
        </View>
      ))}
    </View>
  );
}

const seatOf = (p: TripPersonT): string => (p.seatLabelBn === LAP_SEAT ? STR.tripELap : p.seatLabelBn ?? DASH);
const hhmmRange = (a: string, b: string | null): string => (b ? `${formatTripTime(a, "bn")} – ${formatTripTime(b, "bn")}` : formatTripTime(a, "bn"));

export default function TripPrintScreen({ route }: Props): React.ReactElement {
  const { tripId } = route.params;
  const [tripQ, refetchTrip] = useQuery({ query: TRIP_QUERY, variables: { id: tripId }, requestPolicy: "cache-and-network" });
  // The program is optional: a failed program query just leaves that part out.
  const [programQ] = useQuery({ query: TRIP_PROGRAM_QUERY, variables: { tripId }, requestPolicy: "cache-and-network" });

  const trip = tripQ.data?.trip;
  const program = programQ.data?.tripProgram ?? null;
  const stats = useMemo(() => (trip ? computeTripStats(trip.people, trip.groups) : null), [trip]);
  const n = (v: number): string => bnNum(v);

  return (
    <Screen padded={false}>
      <QueryGate results={[tripQ]} onRetry={() => refetchTrip({ requestPolicy: "network-only" })} loaderLabel={STR.loading}>
        {trip && stats ? (
          <ScrollView style={{ backgroundColor: "#ffffff" }} contentContainerStyle={{ padding: 12, backgroundColor: "#ffffff" }}>
            {Platform.OS === "web" ? (
              <View style={{ alignItems: "flex-start", marginBottom: 10 }}>
                <Button title={STR.tripEPrintButton} onPress={() => window.print()} />
              </View>
            ) : (
              <Notice tone="info" message={STR.tripEPrintNote} />
            )}

            {/* 1. Title */}
            <View style={{ borderBottomWidth: 2, borderBottomColor: INK, paddingBottom: 8, marginBottom: 6 }}>
              <Text style={{ color: INK, fontSize: 22, fontWeight: "700", marginBottom: 4 }}>{trip.trip.nameBn}</Text>
              <Line label={STR.tripEDate} value={formatTripDate(trip.trip.dateKey, "bn")} />
              <Line label={STR.tripEPlace} value={trip.trip.placeBn} />
              {trip.trip.departAt ? <Line label={STR.tripEDepart} value={formatTripTime(trip.trip.departAt, "bn")} /> : null}
              {trip.trip.returnAt ? <Line label={STR.tripEReturn} value={formatTripTime(trip.trip.returnAt, "bn")} /> : null}
            </View>

            {/* 2. Totals */}
            <H>{STR.tripETotals}</H>
            <Table
              heads={[STR.tripETotalHead, STR.tripEBoysHead, STR.tripEGirlsHead, STR.tripEStaffHead, STR.tripEAbsentHead, STR.tripELeftHead]}
              flex={[1, 1, 1, 1, 1, 1]}
              rows={[[n(stats.all), n(stats.boys), n(stats.girls), n(stats.staff), n(stats.absent), n(stats.left)]]}
            />
            {stats.byClass.length > 0 ? (
              <Table
                heads={[STR.tripEClass, STR.tripEBoysHead, STR.tripEGirlsHead, STR.tripETotalHead]}
                flex={[2, 1, 1, 1]}
                rows={stats.byClass.map((r) => [r.label, n(r.boys), n(r.girls), n(r.total)])}
              />
            ) : null}
            {stats.noVehicle > 0 ? <Line label={STR.tripENoVehicleLabel} value={n(stats.noVehicle)} /> : null}
            {stats.noCareGroup - stats.leaderAbsentChildren > 0 ? <Line label={STR.tripENoCareGroupLabel} value={n(stats.noCareGroup - stats.leaderAbsentChildren)} /> : null}
            {stats.leaderAbsentChildren > 0 ? <Line label={STR.tripELeaderAbsentLabel} value={n(stats.leaderAbsentChildren)} /> : null}

            {/* 3. One section (one page on web) per vehicle */}
            {stats.vehicles.map((row) => {
              const sorted = [...row.occupants].sort((a, b) => {
                const sa = a.seatLabelBn ?? "￿";
                const sb = b.seatLabelBn ?? "￿";
                return sa !== sb ? sa.localeCompare(sb, "bn") : a.nameBn.localeCompare(b.nameBn, "bn");
              });
              return (
                <View key={row.vehicle.id} style={pageBreak}>
                  <H>{`${row.vehicle.nameBn} (${row.vehicle.code}) — ${row.capacity ? `${STR.tripESeats}: ${n(row.capacity)}, ` : ""}${STR.tripESeatedHead}: ${n(row.seated)}`}</H>
                  {sorted.length === 0 ? (
                    <Text style={text}>{STR.tripENoOccupants}</Text>
                  ) : (
                    <Table
                      heads={[STR.tripEName, STR.tripEClass, STR.tripESeat, STR.tripECareGroup]}
                      flex={[3, 2, 2, 1]}
                      rows={sorted.map((p) => [p.nameBn, p.classLabelBn ?? DASH, seatOf(p), trip.groups.find((g) => g.id === p.careGroupId)?.code ?? DASH])}
                    />
                  )}
                </View>
              );
            })}

            {/* 4. One section per care group */}
            {stats.careGroups.length > 0 ? <H>{STR.tripEByCareGroup}</H> : null}
            {stats.careGroups.map((row) => (
              <View key={row.group.id} style={{ marginBottom: 8 }}>
                <Text style={[bold, { fontSize: 14, marginBottom: 2 }]}>{`${row.group.nameBn} (${row.group.code})`}</Text>
                <Line label={STR.tripELeader} value={row.group.leaderName ?? STR.tripNoLeader} />
                {row.group.helperNames.length > 0 ? <Line label={STR.tripEHelpers} value={row.group.helperNames.join(", ")} /> : null}
                {row.members.length > 0 ? (
                  <Table
                    heads={[STR.tripEName, STR.tripEClass, STR.tripEVehicle, STR.tripESeat]}
                    flex={[3, 2, 2, 2]}
                    rows={row.members.map((p) => [p.nameBn, p.classLabelBn ?? DASH, trip.groups.find((g) => g.id === p.vehicleGroupId)?.nameBn ?? DASH, seatOf(p)])}
                  />
                ) : null}
              </View>
            ))}

            {/* 5. Program */}
            {program && (program.schedule.length > 0 || program.duties.length > 0 || program.rounds.length > 0) ? (
              <View style={pageBreak}>
                <H>{STR.tripEProgram}</H>
                {program.schedule.length > 0 ? (
                  <View>
                    <Text style={[bold, { marginBottom: 4 }]}>{STR.tripESchedule}</Text>
                    <Table heads={[STR.tripETime, STR.tripEWhat, STR.tripEWho]} flex={[2, 3, 2]} rows={program.schedule.map((s) => [hhmmRange(s.startAt, s.endAt), s.titleBn, s.whoBn ?? DASH])} />
                  </View>
                ) : null}
                {program.duties.length > 0 ? (
                  <View>
                    <Text style={[bold, { marginBottom: 4 }]}>{STR.tripEDuties}</Text>
                    <Table heads={[STR.tripEDuty, STR.tripEWho, STR.tripENote]} flex={[2, 3, 2]} rows={program.duties.map((d) => [d.titleBn, d.staffNames.join(", ") || DASH, d.noteBn ?? DASH])} />
                  </View>
                ) : null}
                {program.rounds.length > 0 ? (
                  <View>
                    <Text style={[bold, { marginBottom: 4 }]}>{STR.tripERotation}</Text>
                    <ScrollView horizontal>
                      <View style={{ minWidth: 90 + 100 * (program.rounds[0]?.cells.length ?? 0) }}>
                        <Table
                          heads={[STR.tripERound, ...(program.rounds[0]?.cells.map((c) => c.gameGroupNameBn) ?? [])]}
                          flex={[1, ...(program.rounds[0]?.cells.map(() => 1) ?? [])]}
                          rows={program.rounds.map((r) => [`${n(r.order)} · ${hhmmRange(r.startAt, r.endAt)}`, ...r.cells.map((c) => c.gameNameBn ?? STR.tripERest)])}
                        />
                      </View>
                    </ScrollView>
                  </View>
                ) : null}
              </View>
            ) : null}
          </ScrollView>
        ) : null}
      </QueryGate>
    </Screen>
  );
}
