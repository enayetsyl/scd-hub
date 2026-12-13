/**
 * TripScreen (trip day mode, picnic planner) — one trip, four sections (segmented buttons at the top):
 * 1. আমার অংশ — my care group(s): children with class, seat and vehicle; my vehicle's seat table; my game team; my own seat.
 * 2. পুরো পরিকল্পনা — care groups, vehicles (seat label → people, laps shown with their adult), game teams; collapsible cards.
 * 3. গণনা — pick the checkpoint; for each group in countGroupIds: the member list; tap a name to mark "নেই"; big button "সবাই আছে (N)" or "N জন নেই — পাঠান".
 * 4. অবস্থা — for the chosen checkpoint: every CARE group green/amber/grey; polls every 20s. canManage gets "অনুপস্থিত" switch per person in the plan view.
 */
import React, { useMemo, useState, useEffect, useCallback, useRef } from "react";
import { Pressable, RefreshControl, Text, View } from "react-native";
import { CombinedError, useMutation, useQuery } from "urql";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  TRIP_QUERY,
  TRIP_COUNT_STATUS_QUERY,
  SUBMIT_TRIP_HEAD_COUNT,
  SET_TRIP_PERSON_ABSENT,
  type TripDetailT,
  type TripCheckpointT,
  type TripGroupT,
  type TripPersonT,
  type TripGroupCountT,
} from "../../graphql/trips";
import { Badge, Body, Button, Card, Muted, Notice, Screen, Select } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { useAuth } from "../../auth/AuthContext";
import { TRIP_DAY_CHANGES_QUERY } from "../../graphql/tripDay";
import { DayBulkBar, DayChangesList, DayGroupsToVehicle, DayHandOver, DayPersonRow, DayVehicleOffer, canChangePerson, leadsGroup, type VehicleOffer } from "./TripDayParts";
import { absentLeaderGroupIds, countOrphans, vehicleOptionsForGroup } from "./tripStats";
import { FoldCard } from "../../components/FoldCard";
import { usePullRefresh } from "../../lib/useRefresh";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum } from "../../lib/labels";
import type { TripStackParamList } from "../../navigation/types";
import { radius, space, typeScale, useColors } from "../../theme";

type Props = NativeStackScreenProps<TripStackParamList, "Trip">;
type Msg = { tone: "ok" | "danger"; text: string };

const SECTIONS = ["myPart", "fullPlan", "count", "status"] as const;
type SectionKey = (typeof SECTIONS)[number];

const sectionLabel = (s: SectionKey): string =>
  s === "myPart" ? STR.tripSectionMyPart : s === "fullPlan" ? STR.tripSectionFullPlan : s === "count" ? STR.tripSectionCount : STR.tripSectionStatus;

function SectionChip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }): React.ReactElement {
  const colors = useColors();
  return (
    <Pressable onPress={onPress} hitSlop={4} style={({ pressed }) => [
      { paddingVertical: space(2), paddingHorizontal: space(3), borderRadius: radius.md, marginRight: space(2) },
      selected ? { backgroundColor: colors.primary, borderWidth: 0 } : { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
      pressed && !selected && { backgroundColor: colors.surfaceAlt },
    ]}>
      <Text style={{ ...typeScale.chip, color: selected ? colors.onPrimary : colors.textPrimary }}>{label}</Text>
    </Pressable>
  );
}

export default function TripScreen({ route, navigation }: Props): React.ReactElement {
  const { tripId } = route.params;
  const colors = useColors();
  const { can, user } = useAuth();

  const [q, refetchTrip] = useQuery({ query: TRIP_QUERY, variables: { id: tripId }, requestPolicy: "cache-and-network" });
  const selectedCheckpointRef = useRef<TripCheckpointT | null>(null);
  const [changesQ, refetchChanges] = useQuery({ query: TRIP_DAY_CHANGES_QUERY, variables: { tripId }, requestPolicy: "cache-and-network" });
  // After any change: the trip, the count status (only when a checkpoint is open) and the change log.
  const reload = (): void => {
    refetchTrip({ requestPolicy: "network-only" });
    refetchChanges({ requestPolicy: "network-only" });
    if (selectedCheckpointRef.current) refetchCountStatus({ requestPolicy: "network-only" });
  };
  const { refreshing, onRefresh } = usePullRefresh(q.fetching, reload);

  const [, submitCount] = useMutation(SUBMIT_TRIP_HEAD_COUNT);
  const [, setAbsent] = useMutation(SET_TRIP_PERSON_ABSENT);

  const [activeSection, setActiveSection] = useState<SectionKey>("myPart");
  const [selectedCheckpoint, setSelectedCheckpoint] = useState<TripCheckpointT | null>(null);
  selectedCheckpointRef.current = selectedCheckpoint;
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [missingIdsByGroup, setMissingIdsByGroup] = useState<Map<string, Set<string>>>(new Map());
  const [busy, setBusy] = useState(false);
  const [vehicleOffer, setVehicleOffer] = useState<VehicleOffer | null>(null);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [lastSubmit, setLastSubmit] = useState<{ groupId: string; checkpointKey: string; present: number; expected: number; time: string } | null>(null);

  const trip = q.data?.trip;
  const checkpoints = trip?.checkpoints ?? [];
  const groups = trip?.groups ?? [];
  const people = trip?.people ?? [];
  const myGroupIds = trip?.myGroupIds ?? [];
  const countGroupIds = trip?.countGroupIds ?? [];
  const canManage = trip?.canManage ?? false;
  const myPersonId = trip?.myPersonId ?? null;

  // Count status query - paused when no checkpoint selected
  const [countStatusQ, refetchCountStatus] = useQuery({
    query: TRIP_COUNT_STATUS_QUERY,
    variables: { tripId, checkpointKey: selectedCheckpoint?.key ?? "" },
    pause: !selectedCheckpoint,
    requestPolicy: "cache-and-network",
  });
  const countStatus = countStatusQ.data?.tripCountStatus ?? [];

  // Poll count status every 20s while Status section is open
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => {
    if (activeSection === "status" && selectedCheckpoint) {
      pollTimerRef.current = setInterval(() => {
        refetchCountStatus({ requestPolicy: "network-only" });
      }, 20000);
    }
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, [activeSection, selectedCheckpoint, refetchCountStatus]);

  // Default to the first checkpoint; the leader can pick another.
  useEffect(() => {
    if (checkpoints.length && !selectedCheckpoint) setSelectedCheckpoint(checkpoints[0]);
  }, [checkpoints, selectedCheckpoint]);

  const run = async (fn: () => Promise<{ error?: CombinedError | undefined }>, ok?: string): Promise<boolean> => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fn();
      if (res.error) {
        setMsg({ tone: "danger", text: friendlyError(res.error) });
        return false;
      }
      if (ok) setMsg({ tone: "ok", text: ok });
      reload();
      return true;
    } catch (e) {
      setMsg({ tone: "danger", text: e instanceof Error ? e.message : String(e) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const getMissingSet = (groupId: string): Set<string> => missingIdsByGroup.get(groupId) ?? new Set();

  const toggleMissing = (groupId: string, personId: string): void => {
    setMissingIdsByGroup((prev) => {
      const next = new Map(prev);
      const set = new Set(next.get(groupId) ?? []);
      if (set.has(personId)) set.delete(personId);
      else set.add(personId);
      next.set(groupId, set);
      return next;
    });
  };

  const handleSubmitCount = async (group: TripGroupT): Promise<void> => {
    if (!selectedCheckpoint) return;
    const missingSet = getMissingSet(group.id);
    const members = people.filter((p) => p.careGroupId === group.id && !p.absent);
    const expected = members.length;
    setBusy(true);
    setMsg(null);
    try {
      const res = await submitCount({ tripId, groupId: group.id, checkpointKey: selectedCheckpoint.key, missingPersonIds: Array.from(missingSet) });
      if (res.error) {
        setMsg({ tone: "danger", text: friendlyError(res.error) });
        setBusy(false);
        return;
      }
      const data = res.data?.submitTripHeadCount;
      if (data) {
        setMissingIdsByGroup((prev) => {
          const next = new Map(prev);
          next.delete(group.id);
          return next;
        });
        setLastSubmit({
          groupId: group.id,
          checkpointKey: selectedCheckpoint.key,
          present: data.present ?? expected - missingSet.size,
          expected: data.expected ?? expected,
          time: data.at ? new Date(data.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "",
        });
        setMsg({ tone: "ok", text: STR.tripCountSubmitted });
        refetchCountStatus({ requestPolicy: "network-only" });
      } else {
        setMsg({ tone: "danger", text: STR.tripCountFailed });
      }
      reload();
    } catch (e) {
      setMsg({ tone: "danger", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleSetAbsent = async (person: TripPersonT, absent: boolean): Promise<void> => {
    const ok = await run(() => setAbsent({ tripId, personId: person.id, absent }), STR.tripAbsentUpdated);
    if (ok) reload();
  };

  // --- My Part Data ---
  const myCareGroups = useMemo(() =>
    groups.filter((g) => g.kind === "CARE" && myGroupIds.includes(g.id)),
    [groups, myGroupIds]
  );

  const myGameGroups = useMemo(() =>
    groups.filter((g) => g.kind === "GAME" && myGroupIds.includes(g.id)),
    [groups, myGroupIds]
  );

  const myVehicleGroups = useMemo(() =>
    groups.filter((g) => g.kind === "VEHICLE" && myGroupIds.includes(g.id)),
    [groups, myGroupIds]
  );

  const myPeople = useMemo(() =>
    people.filter((p) => myGroupIds.includes(p.careGroupId ?? "") || myGroupIds.includes(p.gameGroupId ?? "") || myGroupIds.includes(p.vehicleGroupId ?? "")),
    [people, myGroupIds]
  );

  // --- Full Plan Data ---
  const careGroups = useMemo(() => groups.filter((g) => g.kind === "CARE").sort((a, b) => a.order - b.order), [groups]);
  const vehicleGroups = useMemo(() => groups.filter((g) => g.kind === "VEHICLE").sort((a, b) => a.order - b.order), [groups]);
  const gameGroups = useMemo(() => groups.filter((g) => g.kind === "GAME").sort((a, b) => a.order - b.order), [groups]);

  const peopleByCareGroup = useMemo(() => {
    const map = new Map<string, TripPersonT[]>();
    for (const p of people) {
      if (p.careGroupId) {
        const arr = map.get(p.careGroupId) ?? [];
        arr.push(p);
        map.set(p.careGroupId, arr);
      }
    }
    return map;
  }, [people]);

  const peopleByVehicleGroup = useMemo(() => {
    const map = new Map<string, TripPersonT[]>();
    for (const p of people) {
      if (p.vehicleGroupId) {
        const arr = map.get(p.vehicleGroupId) ?? [];
        arr.push(p);
        map.set(p.vehicleGroupId, arr);
      }
    }
    return map;
  }, [people]);

  const peopleByGameGroup = useMemo(() => {
    const map = new Map<string, TripPersonT[]>();
    for (const p of people) {
      if (p.gameGroupId) {
        const arr = map.get(p.gameGroupId) ?? [];
        arr.push(p);
        map.set(p.gameGroupId, arr);
      }
    }
    return map;
  }, [people]);

  // --- Count Section ---
  const countableGroups = useMemo(() =>
    groups.filter((g) => g.kind === "CARE" && (canManage || countGroupIds.includes(g.id))).sort((a, b) => a.order - b.order),
    [groups, canManage, countGroupIds]
  );

  const groupMembers = useCallback((groupId: string) => people.filter((p) => p.careGroupId === groupId && !p.absent), [people]);

  // A child moved or marked left mid-count is no longer a member: drop it from the ticked-missing sets.
  useEffect(() => {
    setMissingIdsByGroup((prev) => {
      let changed = false;
      const next = new Map<string, Set<string>>();
      prev.forEach((set, gid) => {
        const ok = new Set(people.filter((p) => p.careGroupId === gid && !p.absent).map((p) => p.id));
        const kept = new Set([...set].filter((id) => ok.has(id)));
        if (kept.size !== set.size) changed = true;
        next.set(gid, kept);
      });
      return changed ? next : prev;
    });
  }, [people]);

  // --- Day changes ---
  const myUserId = user?.id ?? null;
  const canChange = (p: TripPersonT): boolean => canChangePerson(p, canManage, groups, myUserId);
  const mayChangeAny = canManage || groups.some((g) => g.kind === "CARE" && leadsGroup(g, myUserId));
  const mayHandOver = (g: TripGroupT): boolean => canManage || leadsGroup(g, myUserId);
  const leaderAbsentIds = useMemo(() => absentLeaderGroupIds(people, groups), [people, groups]);
  const orphanCount = countOrphans;
  // After a child moves to another care group: the server follows the group's vehicle (the majority one when several);
  // when the group rides in 2+ vehicles, offer one tap each so the teacher can change it.
  const offerVehicle = (careGroupId: string, personIds: string[]): void => {
    // The server checks rights on the child's NEW group, so only a manager or that group's leader may change the vehicle.
    if (!canManage && !leadsGroup(groups.find((g) => g.id === careGroupId), myUserId)) return;
    const { options } = vehicleOptionsForGroup(people, careGroupId, personIds);
    if (options.length < 2) return;
    const names = people.filter((p) => personIds.includes(p.id)).map((p) => p.nameBn).join(", ");
    setVehicleOffer({ personIds, names, vehicleIds: options });
  };
  const notCame = (list: TripPersonT[]): number => list.filter((p) => p.absent && !p.leftAt).length;
  const goneHome = (list: TripPersonT[]): number => list.filter((p) => !!p.leftAt).length;
  const toggleSelected = (id: string): void => setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const renderPerson = (p: TripPersonT, trailing?: React.ReactNode): React.ReactElement => (
    <DayPersonRow
      key={p.id}
      tripId={tripId}
      person={p}
      groups={groups}
      canChange={canChange(p)}
      selectMode={selectMode}
      selected={selectedIds.includes(p.id)}
      onToggleSelect={() => toggleSelected(p.id)}
      run={run}
      busy={busy}
      trailing={trailing}
      onMovedCare={offerVehicle}
    />
  );
  const bulkBar = mayChangeAny ? (
    <DayBulkBar
      tripId={tripId}
      groups={groups}
      selectMode={selectMode}
      setSelectMode={setSelectMode}
      selectedIds={selectedIds}
      clearSelection={() => setSelectedIds([])}
      run={run}
      busy={busy}
      onMovedCare={offerVehicle}
    />
  ) : null;

  // --- Status Section ---
  const statusCheckpoints = checkpoints;

  return (
    <Screen scroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      <QueryGate results={[q]} onRetry={reload} loaderLabel={STR.loading}>
        {trip ? (
          <View>
            {/* Header */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2), marginBottom: space(2) }}>
              <Text style={{ ...typeScale.sectionTitle, color: colors.textPrimary }}>{trip.trip.nameBn}</Text>
              <Badge text={trip.trip.status === "ACTIVE" ? STR.tripStActive : STR.tripStDone} tone={trip.trip.status === "ACTIVE" ? "info" : "muted"} />
              {trip.trip.departAt && <Badge text={STR.tripDeparts.replace("{time}", trip.trip.departAt!)} tone="muted" />}
              {trip.trip.returnAt && <Badge text={STR.tripReturns.replace("{time}", trip.trip.returnAt!)} tone="muted" />}
              <Button
                title={STR.tripProgOpen}
                variant="secondary"
                onPress={() => navigation.navigate("TripProgram", { tripId, title: trip.trip.nameBn })}
              />
              <Button title={STR.tripEBoard} variant="secondary" onPress={() => navigation.navigate("TripBoard", { tripId, title: trip.trip.nameBn })} />
              <Button title={STR.tripEPrintPage} variant="secondary" onPress={() => navigation.navigate("TripPrint", { tripId, title: trip.trip.nameBn })} />
              {can("trip:manage") && can("popup_notice:view") && (
                <Button title={STR.tripERsvp} variant="secondary" onPress={() => navigation.navigate("TripRsvp", { tripId, title: trip.trip.nameBn })} />
              )}
              {can("trip:manage") && (
                <Button title={STR.tripEMessages} variant="secondary" onPress={() => navigation.navigate("TripMessages", { tripId, title: trip.trip.nameBn })} />
              )}
              {can("trip:manage") && (
                <Button
                  title={STR.tripPlanPlanner}
                  variant="secondary"
                  onPress={() => navigation.navigate("TripPlanner", { tripId, title: trip.trip.nameBn })}
                />
              )}
            </View>

            {msg ? <Notice tone={msg.tone} message={msg.text} /> : null}

            {/* Section Tabs */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(1), marginBottom: space(3), marginHorizontal: space(-2) }}>
              {SECTIONS.map((s) => (
                <SectionChip
                  key={s}
                  label={sectionLabel(s)}
                  selected={activeSection === s}
                  onPress={() => setActiveSection(s)}
                />
              ))}
            </View>

            {vehicleOffer ? <DayVehicleOffer tripId={tripId} offer={vehicleOffer} groups={groups} run={run} busy={busy} onDone={() => setVehicleOffer(null)} /> : null}

            <View style={{ marginBottom: space(3) }}>
              <DayChangesList changes={changesQ.data?.tripDayChanges ?? []} />
            </View>

            {/* 1. My Part */}
            {activeSection === "myPart" && (
              <View>
                {myCareGroups.length > 0 && (
                  <View>
                    {bulkBar}
                    <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary, marginBottom: space(2) }}>👶 {STR.tripMyCareGroups}</Text>
                    {myCareGroups.map((g) => {
                      const members = peopleByCareGroup.get(g.id) ?? [];
                      const presentMembers = members.filter((p) => !p.absent);
                      return (
                        <Card key={g.id} style={{ marginBottom: space(3) }}>
                          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(1), marginBottom: space(1) }}>
                            <Body style={{ fontWeight: "700", flexGrow: 1 }}>{g.nameBn} ({g.code})</Body>
                            <Badge text={STR.tripExpected.replace("{n}", bnNum(members.length))} tone="muted" />
                            <Badge text={STR.tripPresent.replace("{n}", bnNum(presentMembers.length))} tone="ok" />
                            {notCame(members) > 0 && <Badge text={STR.tripAbsentN.replace("{n}", bnNum(notCame(members)))} tone="danger" />}
                            {goneHome(members) > 0 && <Badge text={STR.tripDayLeftN.replace("{n}", bnNum(goneHome(members)))} tone="warn" />}
                            {leaderAbsentIds.has(g.id) && orphanCount(members) > 0 && <Badge text={STR.tripDayLeaderAbsentN.replace("{n}", bnNum(orphanCount(members)))} tone="danger" />}
                          </View>
                          <Muted style={{ marginBottom: space(2) }}>{STR.tripLeader.replace("{name}", g.leaderName ?? STR.tripNoLeader)}</Muted>
                          {leaderAbsentIds.has(g.id) && orphanCount(members) > 0 ? <Notice tone="danger" message={STR.tripDayLeaderAbsentHelp} /> : null}
                          <View>
                            {members.map((p) => renderPerson(p))}
                            {members.length === 0 && <Muted>{STR.tripNoMembers}</Muted>}
                          </View>
                          {mayHandOver(g) ? <DayHandOver tripId={tripId} group={g} people={people} run={run} busy={busy} /> : null}
                        </Card>
                      );
                    })}
                  </View>
                )}

                {myVehicleGroups.length > 0 && (
                  <View style={{ marginTop: space(3) }}>
                    <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary, marginBottom: space(2) }}>🚌 {STR.tripMyVehicles}</Text>
                    {myVehicleGroups.map((g) => {
                      const members = peopleByVehicleGroup.get(g.id) ?? [];
                      const seatMap = new Map<string, TripPersonT[]>();
                      for (const p of members) {
                        const seat = p.seatLabelBn ?? STR.tripNoSeat;
                        const arr = seatMap.get(seat) ?? [];
                        arr.push(p);
                        seatMap.set(seat, arr);
                      }
                      return (
                        <Card key={g.id} style={{ marginBottom: space(3) }}>
                          <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{g.nameBn} ({g.code})</Body>
                          <View style={{ gap: space(2) }}>
                            {Array.from(seatMap.entries()).map(([seat, occupants]) => (
                              <View key={seat} style={{ padding: space(2), borderRadius: radius.sm, backgroundColor: colors.surfaceAlt }}>
                                <Body style={{ fontWeight: "700", marginBottom: space(1) }}>{STR.tripSeatLabel.replace("{seat}", seat)}</Body>
                                {occupants.map((p) => (
                                  <Body key={p.id} style={{ marginLeft: space(2) }}>{p.nameBn}{p.withPersonId ? ` ${STR.tripWithAdult.replace("{adult}", people.find((pp) => pp.id === p.withPersonId)?.nameBn ?? "")}` : ""}</Body>
                                ))}
                              </View>
                            ))}
                          </View>
                        </Card>
                      );
                    })}
                  </View>
                )}

                {myGameGroups.length > 0 && (
                  <View style={{ marginTop: space(3) }}>
                    <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary, marginBottom: space(2) }}>🎮 {STR.tripMyGameTeams}</Text>
                    {myGameGroups.map((g) => {
                      const members = peopleByGameGroup.get(g.id) ?? [];
                      return (
                        <Card key={g.id} style={{ marginBottom: space(3) }}>
                          <Body style={{ fontWeight: "700", marginBottom: space(1) }}>{g.nameBn} ({g.code})</Body>
                          <View style={{ gap: space(1) }}>
                            {members.map((p) => (
                              <Body key={p.id} style={{ marginLeft: space(2) }}>{p.nameBn}</Body>
                            ))}
                            {members.length === 0 && <Muted style={{ marginLeft: space(2) }}>{STR.tripNoMembers}</Muted>}
                          </View>
                        </Card>
                      );
                    })}
                  </View>
                )}

                {myPersonId && (
                  <View style={{ marginTop: space(3) }}>
                    <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary, marginBottom: space(2) }}>👤 {STR.tripMyInfo}</Text>
                    {(() => {
                      const me = people.find((p) => p.id === myPersonId);
                      if (!me) return null;
                      return (
                        <Card>
                          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
                            <Body style={{ fontWeight: "700" }}>{me.nameBn}</Body>
                            {me.classLabelBn && <Badge text={me.classLabelBn} tone="muted" />}
                            {me.careGroupId && <Badge text={STR.tripCareGroup.replace("{code}", groups.find((cg) => cg.id === me.careGroupId)?.code ?? me.careGroupId)} tone="info" />}
                            {me.vehicleGroupId && <Badge text={STR.tripVehicleGroup.replace("{code}", groups.find((vg) => vg.id === me.vehicleGroupId)?.code ?? me.vehicleGroupId)} tone="muted" />}
                            {me.seatLabelBn && <Badge text={STR.tripSeat.replace("{seat}", me.seatLabelBn)} tone="info" />}
                          </View>
                        </Card>
                      );
                    })()}
                  </View>
                )}

                {(myCareGroups.length === 0 && myVehicleGroups.length === 0 && myGameGroups.length === 0 && !myPersonId) && (
                  <Notice tone="info" message={STR.tripMyPartEmpty} />
                )}
              </View>
            )}

            {/* 2. Full Plan */}
            {activeSection === "fullPlan" && (
              <View>
                {canManage ? <DayGroupsToVehicle tripId={tripId} groups={groups} run={run} busy={busy} setMsg={setMsg} /> : null}
                {bulkBar}
                {careGroups.length > 0 && (
                  <View>
                    <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary, marginBottom: space(2) }}>👶 {STR.tripCareGroups}</Text>
                    {careGroups.map((g) => {
                      const members = peopleByCareGroup.get(g.id) ?? [];
                      const presentMembers = members.filter((p) => !p.absent);
                      const canToggleAbsent = canManage || myGroupIds.includes(g.id);
                      return (
                        <Card key={g.id} style={{ marginBottom: space(3) }}>
                          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(1), marginBottom: space(2) }}>
                            <Body style={{ fontWeight: "700", flexGrow: 1 }}>{g.nameBn} ({g.code})</Body>
                            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(1) }}>
                              <Badge text={STR.tripExpected.replace("{n}", bnNum(members.length))} tone="muted" />
                              <Badge text={STR.tripPresent.replace("{n}", bnNum(presentMembers.length))} tone="ok" />
                              {notCame(members) > 0 && <Badge text={STR.tripAbsentN.replace("{n}", bnNum(notCame(members)))} tone="danger" />}
                              {goneHome(members) > 0 && <Badge text={STR.tripDayLeftN.replace("{n}", bnNum(goneHome(members)))} tone="warn" />}
                            {leaderAbsentIds.has(g.id) && orphanCount(members) > 0 && <Badge text={STR.tripDayLeaderAbsentN.replace("{n}", bnNum(orphanCount(members)))} tone="danger" />}
                            </View>
                          </View>
                          <Muted style={{ marginBottom: space(2) }}>{STR.tripLeader.replace("{name}", g.leaderName ?? STR.tripNoLeader)}</Muted>
                          {leaderAbsentIds.has(g.id) && orphanCount(members) > 0 ? <Notice tone="danger" message={STR.tripDayLeaderAbsentHelp} /> : null}
                          <View>
                            {members.map((p) => renderPerson(p, canToggleAbsent && !p.leftAt ? (
                              <Select<string>
                                value={p.absent ? "yes" : "no"}
                                options={[
                                  { label: STR.tripOptCame, value: "no" },
                                  { label: STR.tripOptNotCame, value: "yes" },
                                ]}
                                onChange={(v) => handleSetAbsent(p, v === "yes")}
                              />
                            ) : undefined))}
                            {members.length === 0 && <Muted>{STR.tripNoMembers}</Muted>}
                          </View>
                          {mayHandOver(g) ? <DayHandOver tripId={tripId} group={g} people={people} run={run} busy={busy} /> : null}
                        </Card>
                      );
                    })}
                  </View>
                )}

                {vehicleGroups.length > 0 && (
                  <View style={{ marginTop: space(3) }}>
                    <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary, marginBottom: space(2) }}>🚌 {STR.tripVehicles}</Text>
                    {vehicleGroups.map((g) => {
                      const members = peopleByVehicleGroup.get(g.id) ?? [];
                      const seatMap = new Map<string, TripPersonT[]>();
                      for (const p of members) {
                        const seat = p.seatLabelBn ?? STR.tripNoSeat;
                        const arr = seatMap.get(seat) ?? [];
                        arr.push(p);
                        seatMap.set(seat, arr);
                      }
                      return (
                        <Card key={g.id} style={{ marginBottom: space(3) }}>
                          <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{g.nameBn} ({g.code})</Body>
                          <View style={{ gap: space(2) }}>
                            {Array.from(seatMap.entries()).map(([seat, occupants]) => (
                              <View key={seat} style={{ padding: space(2), borderRadius: radius.sm, backgroundColor: colors.surfaceAlt }}>
                                <Body style={{ fontWeight: "700", marginBottom: space(1) }}>{STR.tripSeatLabel.replace("{seat}", seat)}</Body>
                                {occupants.map((p) => (
                                  <View key={p.id} style={{ marginLeft: space(2), marginBottom: space(1) }}>
                                    <Body>
                                      {p.nameBn}
                                      {p.withPersonId ? (
                                        <>
                                          {" "}
                                          {STR.tripWithAdult.replace("{adult}", people.find((pp) => pp.id === p.withPersonId)?.nameBn ?? "")}
                                        </>
                                      ) : null}
                                      {p.absent ? ` ${STR.tripAbsentLabel}` : ""}
                                    </Body>
                                    {canManage && !p.leftAt ? (
                                      <Select<string>
                                        value={p.absent ? "yes" : "no"}
                                        options={[
                                          { label: STR.tripOptCame, value: "no" },
                                          { label: STR.tripOptNotCame, value: "yes" },
                                        ]}
                                        onChange={(v) => handleSetAbsent(p, v === "yes")}
                                      />
                                    ) : null}
                                  </View>
                                ))}
                              </View>
                            ))}
                          </View>
                        </Card>
                      );
                    })}
                  </View>
                )}

                {gameGroups.length > 0 && (
                  <View style={{ marginTop: space(3) }}>
                    <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary, marginBottom: space(2) }}>🎮 {STR.tripGameTeams}</Text>
                    {gameGroups.map((g) => {
                      const members = peopleByGameGroup.get(g.id) ?? [];
                      return (
                        <Card key={g.id} style={{ marginBottom: space(3) }}>
                          <Body style={{ fontWeight: "700", marginBottom: space(1) }}>{g.nameBn} ({g.code})</Body>
                          <View style={{ gap: space(1) }}>
                            {members.map((p) => (
                              <Body key={p.id} style={{ marginLeft: space(2) }}>
                                {p.nameBn}
                                {p.absent ? ` ${STR.tripAbsentLabel}` : ""}
                              </Body>
                            ))}
                            {members.length === 0 && <Muted style={{ marginLeft: space(2) }}>{STR.tripNoMembers}</Muted>}
                          </View>
                        </Card>
                      );
                    })}
                  </View>
                )}
                {canManage ? (
                  <FoldCard id={`trip-everyone-${tripId}`} title={STR.tripEveryone} aside={<Badge text={bnNum(people.length)} tone="muted" />}>
                    {people.map((p) => (
                      <View key={p.id} style={{ paddingVertical: space(1), borderBottomWidth: 1, borderBottomColor: colors.border }}>
                        <Body>
                          {p.nameBn}
                          {p.classLabelBn ? ` · ${p.classLabelBn}` : ""}
                          {p.leftAt ? ` ${STR.tripDayLeftN.replace("{n}", "").trim()}` : p.absent ? ` ${STR.tripAbsentLabel}` : ""}
                        </Body>
                        {!p.leftAt ? (
                          <Select<string>
                            value={p.absent ? "yes" : "no"}
                            options={[
                              { label: STR.tripOptCame, value: "no" },
                              { label: STR.tripOptNotCame, value: "yes" },
                            ]}
                            onChange={(v) => handleSetAbsent(p, v === "yes")}
                          />
                        ) : null}
                      </View>
                    ))}
                  </FoldCard>
                ) : null}
              </View>
            )}

            {/* 3. Count */}
            {activeSection === "count" && (
              <View>
                {checkpoints.length === 0 ? (
                  <Notice tone="warn" message={STR.tripNoCheckpoints} />
                ) : (
                  <View>
                    <Muted style={{ marginBottom: space(2) }}>{STR.tripPickCheckpoint}</Muted>
                    <Select<TripCheckpointT["key"]>
                      label={STR.tripCheckpointLabel}
                      value={selectedCheckpoint?.key ?? null}
                      options={checkpoints.map((c) => ({ label: c.labelBn, value: c.key }))}
                      onChange={(key) => {
                        const cp = checkpoints.find((c) => c.key === key);
                        setSelectedCheckpoint(cp ?? null);
                        setMissingIdsByGroup(new Map());
                      }}
                      placeholder={STR.tripSelectCheckpoint}
                    />

                        {selectedCheckpoint && (
                      <View style={{ marginTop: space(3) }}>
                        <Muted style={{ marginBottom: space(2) }}>{STR.tripCheckpointSelected.replace("{label}", selectedCheckpoint.labelBn)}</Muted>
                        {lastSubmit && lastSubmit.checkpointKey === selectedCheckpoint.key && (
                          <View style={{ marginBottom: space(2) }}>
                            <Notice tone="ok" message={STR.tripCountSent.replace("{present}", bnNum(lastSubmit.present)).replace("{expected}", bnNum(lastSubmit.expected)).replace("{time}", lastSubmit.time)} />
                          </View>
                        )}
                        {countableGroups.length === 0 ? (
                          <Notice tone="info" message={STR.tripNoCountGroups} />
                        ) : (
                          <View style={{ gap: space(3) }}>
                            {countableGroups.map((g) => {
                              const members = groupMembers(g.id);
                              const expected = members.length;
                              const missingSet = getMissingSet(g.id);
                              const present = expected - missingSet.size;
                              const statusForGroup = countStatus.find((s) => s.groupId === g.id);
                              const submittedNote = statusForGroup && statusForGroup.reported
                                ? STR.tripCountReplaces
                                : null;
                              return (
                                <Card key={g.id}>
                                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: space(2) }}>
                                    <Body style={{ fontWeight: "700" }}>{g.nameBn} ({g.code})</Body>
                                    <View style={{ flexDirection: "row", gap: space(1) }}>
                                      <Badge text={STR.tripExpected.replace("{n}", bnNum(expected))} tone="muted" />
                                      <Badge text={STR.tripPresent.replace("{n}", bnNum(present))} tone={missingSet.size === 0 ? "ok" : "warn"} />
                                      {missingSet.size > 0 && <Badge text={STR.tripMissingN.replace("{n}", bnNum(missingSet.size))} tone="danger" />}
                                    </View>
                                  </View>
                                  {submittedNote && <Muted style={{ marginBottom: space(1), fontSize: 11 }}>{submittedNote}</Muted>}
                                  <View style={{ gap: space(1) }}>
                                    {members.map((p) => (
                                      <Pressable
                                        key={p.id}
                                        onPress={() => toggleMissing(g.id, p.id)}
                                        style={{
                                          flexDirection: "row",
                                          alignItems: "center",
                                          gap: space(2),
                                          paddingVertical: space(1),
                                          paddingHorizontal: space(2),
                                          borderRadius: radius.sm,
                                          backgroundColor: missingSet.has(p.id) ? colors.errorContainer : "transparent",
                                        }}
                                      >
                                        <Body style={{ flex: 1, color: missingSet.has(p.id) ? colors.onErrorContainer : colors.textPrimary }}>{p.nameBn}</Body>
                                        {p.classLabelBn && <Badge text={p.classLabelBn} tone="muted" />}
                                        {missingSet.has(p.id) && (
                                          <Badge text={STR.tripMissing} tone="danger" />
                                        )}
                                      </Pressable>
                                    ))}
                                  </View>
                                  <View style={{ flexDirection: "row", gap: space(2), marginTop: space(2) }}>
                                    <Button
                                      title={missingSet.size === 0 ? STR.tripAllPresent.replace("{n}", bnNum(expected)) : STR.tripMissingSubmit.replace("{n}", bnNum(missingSet.size))}
                                      loading={busy}
                                      disabled={busy}
                                      onPress={() => handleSubmitCount(g)}
                                    />
                                  </View>
                                </Card>
                              );
                            })}
                          </View>
                        )}
                      </View>
                    )}
                  </View>
                )}
              </View>
            )}

            {/* 4. Status */}
            {activeSection === "status" && (
              <View>
                {checkpoints.length === 0 ? (
                  <Notice tone="warn" message={STR.tripNoCheckpoints} />
                ) : (
                  <View>
                    <Muted style={{ marginBottom: space(2) }}>{STR.tripPickCheckpoint}</Muted>
                    <Select<TripCheckpointT["key"]>
                      label={STR.tripCheckpointLabel}
                      value={selectedCheckpoint?.key ?? null}
                      options={checkpoints.map((c) => ({ label: c.labelBn, value: c.key }))}
                      onChange={(key) => {
                        const cp = checkpoints.find((c) => c.key === key);
                        setSelectedCheckpoint(cp ?? null);
                      }}
                      placeholder={STR.tripSelectCheckpoint}
                    />

                        {selectedCheckpoint && (
                      <View style={{ marginTop: space(3) }}>
                        <Muted style={{ marginBottom: space(2) }}>{STR.tripCheckpointSelected.replace("{label}", selectedCheckpoint.labelBn)}</Muted>
                        {countStatusQ.fetching && !countStatusQ.data ? (
                          <Notice tone="info" message={STR.loading} />
                        ) : (
                          <View>
                            {/* Summary row */}
                            {(() => {
                              const reportedCount = countStatus.filter((s) => s.reported).length;
                              const totalGroups = careGroups.length;
                              const reportedRows = countStatus.filter((s) => s.reported);
                              const totalPresent = reportedRows.reduce((sum, s) => sum + (s.present ?? 0), 0);
                              const totalExpected = reportedRows.reduce((sum, s) => sum + s.expected, 0);
                              return (
                                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginBottom: space(2) }}>
                                  <Badge text={STR.tripStatusReportedGroups.replace("{reported}", String(reportedCount)).replace("{total}", String(totalGroups))} tone="muted" />
                                  <Badge text={STR.tripStatusTotalPresent.replace("{present}", bnNum(totalPresent)).replace("{expected}", bnNum(totalExpected))} tone="info" />
                                </View>
                              );
                            })()}
                            <View style={{ gap: space(2) }}>
                              {careGroups.map((g) => {
                                const status = countStatus.find((s) => s.groupId === g.id);
                                const reported = status?.reported ?? false;
                                const missingCount = status?.missingNames?.length ?? 0;
                                const borderColor = !reported
                                  ? colors.textDisabled
                                  : missingCount === 0
                                  ? colors.success
                                  : colors.warning;
                                const badgeText = !reported
                                  ? STR.tripStatusNotReported
                                  : missingCount === 0
                                  ? STR.tripStatusAllPresent
                                  : STR.tripStatusMissing;
                                const badgeTone = !reported ? "muted" : missingCount === 0 ? "ok" : "warn";
                                // Format time as HH:MM from ISO string
                                const formatHHMM = (iso: string | null): string => {
                                  if (!iso) return "";
                                  const d = new Date(iso);
                                  if (Number.isNaN(d.getTime())) return "";
                                  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
                                };
                                return (
                                  <Card key={g.id} style={{ borderLeftWidth: 4, borderLeftColor: borderColor }}>
                                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: space(1) }}>
                                      <Body style={{ fontWeight: "700" }}>{g.nameBn} ({g.code})</Body>
                                      <Badge text={badgeText} tone={badgeTone} />
                                    </View>
                            {reported && (
                              <View style={{ gap: space(1) }}>
                                <Muted>{STR.tripLeaderLabel}: {g.leaderName ?? STR.tripNoLeader}</Muted>
                                <Muted>{STR.tripPresentLabel}: {bnNum(status?.present ?? 0)} / {bnNum(status?.expected ?? 0)}</Muted>
                                <Muted>{STR.tripTimeLabel}: {formatHHMM(status?.at ?? null)}</Muted>
                                <Muted>{STR.tripCountedByLabel}: {status?.countedByName ?? STR.tripNoLeader}</Muted>
                                {status?.missingNames && status.missingNames.length > 0 && (
                                  <Muted>{STR.tripMissingNamesLabel}: {status.missingNames.join(", ")}</Muted>
                                )}
                              </View>
                            )}
                                  </Card>
                                );
                              })}
                            </View>
                          </View>
                        )}
                      </View>
                    )}
                  </View>
                )}
              </View>
            )}
          </View>
        ) : null}
      </QueryGate>
    </Screen>
  );
}