/**
 * TripPlannerScreen (trip planner) — four tabs: groups (দল), people (মানুষ), warnings (সতর্কতা), details (বিবরণ).
 * Route: TripPlanner { tripId, title }. trip:manage only.
 * Forms open inline (no modals). After every write the trip detail (TRIP_QUERY — day mode reads it too)
 * and the plan check are refetched network-only; candidate lists refetch when their picker opens.
 */
import React, { useMemo, useState } from "react";
import { Pressable, RefreshControl, Text, View } from "react-native";
import type { ViewStyle } from "react-native";
import { CombinedError, useMutation, useQuery } from "urql";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  TRIP_QUERY,
  TRIP_CANDIDATE_STUDENTS_QUERY,
  TRIP_CANDIDATE_STAFF_QUERY,
  TRIP_PLAN_CHECK_QUERY,
  UPSERT_TRIP_GROUP,
  DELETE_TRIP_GROUP,
  ADD_TRIP_STUDENTS,
  ADD_TRIP_STAFF,
  ADD_TRIP_GUEST,
  UPDATE_TRIP_PERSON,
  ASSIGN_TRIP_PEOPLE,
  REMOVE_TRIP_PERSON,
  type TripGroupT,
  type TripPersonT,
} from "../../graphql/trips";
import { Badge, Body, Button, Card, Chip, ChipRow, EmptyState, Field, Muted, Notice, Screen, Select } from "../../components/ui";
import { ConfirmSheet } from "../../components/ConfirmSheet";
import { QueryGate } from "../../components/QueryGate";
import { useAuth } from "../../auth/AuthContext";
import { usePullRefresh } from "../../lib/useRefresh";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum } from "../../lib/labels";
import type { TripStackParamList } from "../../navigation/types";
import { space, typeScale, useColors } from "../../theme";

type Props = NativeStackScreenProps<TripStackParamList, "TripPlanner">;
type Msg = { tone: "ok" | "danger"; text: string };
type GroupKind = "CARE" | "GAME" | "VEHICLE";

const TABS = ["groups", "people", "warnings", "details"] as const;
type TabKey = (typeof TABS)[number];
const tabLabel = (t: TabKey): string =>
  t === "groups" ? STR.tripPlanTabsGroups : t === "people" ? STR.tripPlanTabsPeople : t === "warnings" ? STR.tripPlanTabsWarnings : STR.tripPlanTabsDetails;

const KINDS: GroupKind[] = ["CARE", "GAME", "VEHICLE"];
const kindLabel = (k: string): string => (k === "CARE" ? STR.tripPlanKindCare : k === "GAME" ? STR.tripPlanKindGame : STR.tripPlanKindVehicle);
// Same string as the server's LAP_SEAT ("কোলে"); the lap seat does not use up a seat.
const SEATS = [STR.tripPlanSeatFront, STR.tripPlanSeatBench1, STR.tripPlanSeatBench2, STR.tripPlanSeatLap];

type PeopleFilter = "all" | "noCare" | "noVehicle" | "noGame";
const FILTERS: PeopleFilter[] = ["all", "noCare", "noVehicle", "noGame"];
const filterLabel = (f: PeopleFilter): string =>
  f === "all" ? STR.tripPlanFilterAll : f === "noCare" ? STR.tripPlanFilterNoCare : f === "noVehicle" ? STR.tripPlanFilterNoVehicle : STR.tripPlanFilterNoGame;

const small: ViewStyle = { minHeight: 36, paddingHorizontal: space(2) };
const rowWrap: ViewStyle = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(1) };
const NONE = "";

type GroupForm = { groupId: string | null; kind: GroupKind; nameBn: string; leaderStaffId: string; helperStaffIds: string[]; capacity: string };
type PersonForm = {
  id: string;
  nameBn: string;
  gender: string;
  careGroupId: string;
  gameGroupId: string;
  vehicleGroupId: string;
  seatLabelBn: string;
  withPersonId: string;
  noteBn: string;
};
type GuestForm = { kind: "GUEST" | "CHILD"; nameBn: string; gender: string; classLabelBn: string; withPersonId: string };

function Section({ text }: { text: string }): React.ReactElement {
  const colors = useColors();
  return <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary, marginBottom: space(2) }}>{text}</Text>;
}

export default function TripPlannerScreen({ route, navigation }: Props): React.ReactElement {
  const { tripId } = route.params;
  const colors = useColors();
  const { can } = useAuth();
  const canManage = can("trip:manage");

  const [activeTab, setActiveTab] = useState<TabKey>("groups");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [groupForm, setGroupForm] = useState<GroupForm | null>(null);
  const [personForm, setPersonForm] = useState<PersonForm | null>(null);
  const [guestForm, setGuestForm] = useState<GuestForm | null>(null);
  const [picker, setPicker] = useState<"students" | "staff" | null>(null);
  const [pickSearch, setPickSearch] = useState("");
  const [pickClass, setPickClass] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<PeopleFilter>("all");
  const [focusIds, setFocusIds] = useState<string[] | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [assign, setAssign] = useState<{ kind: GroupKind; groupId: string } | null>(null);
  const [delGroup, setDelGroup] = useState<TripGroupT | null>(null);
  const [delPerson, setDelPerson] = useState<TripPersonT | null>(null);

  const [tripQ, refetchTrip] = useQuery({ query: TRIP_QUERY, variables: { id: tripId }, pause: !canManage, requestPolicy: "cache-and-network" });
  const [warnQ, refetchWarn] = useQuery({ query: TRIP_PLAN_CHECK_QUERY, variables: { tripId }, pause: !canManage, requestPolicy: "cache-and-network" });
  // Candidate lists load only while something needs them.
  const [staffQ] = useQuery({ query: TRIP_CANDIDATE_STAFF_QUERY, variables: { tripId }, pause: !(canManage && (groupForm !== null || picker === "staff")), requestPolicy: "cache-and-network" });
  const [studentsQ] = useQuery({ query: TRIP_CANDIDATE_STUDENTS_QUERY, variables: { tripId }, pause: !(canManage && picker === "students"), requestPolicy: "cache-and-network" });

  const reload = (): void => {
    refetchTrip({ requestPolicy: "network-only" });
    refetchWarn({ requestPolicy: "network-only" });
  };
  const { refreshing, onRefresh } = usePullRefresh(tripQ.fetching, reload);

  const [, upsertGroup] = useMutation(UPSERT_TRIP_GROUP);
  const [, deleteGroup] = useMutation(DELETE_TRIP_GROUP);
  const [, addStudents] = useMutation(ADD_TRIP_STUDENTS);
  const [, addStaff] = useMutation(ADD_TRIP_STAFF);
  const [, addGuest] = useMutation(ADD_TRIP_GUEST);
  const [, updatePerson] = useMutation(UPDATE_TRIP_PERSON);
  const [, assignPeople] = useMutation(ASSIGN_TRIP_PEOPLE);
  const [, removePerson] = useMutation(REMOVE_TRIP_PERSON);

  const detail = tripQ.data?.trip;
  const groups = detail?.groups ?? [];
  const people = detail?.people ?? [];
  const staff = staffQ.data?.tripCandidateStaff ?? [];
  const students = studentsQ.data?.tripCandidateStudents ?? [];
  const warnings = warnQ.data?.tripPlanCheck ?? [];

  const groupsOf = (k: GroupKind): TripGroupT[] => groups.filter((g) => g.kind === k).sort((a, b) => a.order - b.order);
  const memberCount = (g: TripGroupT): number =>
    people.filter((p) => (g.kind === "CARE" ? p.careGroupId : g.kind === "GAME" ? p.gameGroupId : p.vehicleGroupId) === g.id).length;
  const groupOptions = (k: GroupKind): { label: string; value: string }[] => [
    { label: STR.tripPlanNone, value: NONE },
    ...groupsOf(k).map((g) => ({ label: `${g.code} · ${g.nameBn}`, value: g.id })),
  ];

  const run = async (fn: () => Promise<{ error?: CombinedError | undefined }>, ok?: string): Promise<boolean> => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fn();
      if (res.error) { setMsg({ tone: "danger", text: friendlyError(res.error) }); return false; }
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

  // ---- groups ----
  const openGroup = (kind: GroupKind, g?: TripGroupT): void => {
    setMsg(null);
    setGroupForm({
      groupId: g?.id ?? null,
      kind,
      nameBn: g?.nameBn ?? "",
      leaderStaffId: g?.leaderStaffId ?? NONE,
      helperStaffIds: g ? [...g.helperStaffIds] : [],
      capacity: g?.capacity ? String(g.capacity) : "",
    });
  };
  const saveGroup = async (): Promise<void> => {
    if (!groupForm) return;
    const cap = parseInt(groupForm.capacity.trim(), 10);
    const ok = await run(() => upsertGroup({
      tripId,
      groupId: groupForm.groupId,
      kind: groupForm.kind,
      nameBn: groupForm.nameBn.trim(),
      leaderStaffId: groupForm.leaderStaffId || null,
      helperStaffIds: groupForm.helperStaffIds,
      capacity: groupForm.kind === "VEHICLE" && Number.isFinite(cap) ? cap : null,
    }), STR.tripPlanSaved);
    if (ok) setGroupForm(null);
  };
  const staffName = new Map<string, string>();
  for (const s of staff) staffName.set(s.userId, s.name);
  for (const g of groups) {
    if (g.leaderStaffId && g.leaderName) staffName.set(g.leaderStaffId, g.leaderName);
    g.helperStaffIds.forEach((id, i) => { if (g.helperNames[i]) staffName.set(id, g.helperNames[i]); });
  }
  const helperOptions = (sel: string[]): { id: string; name: string }[] => {
    const list = staff.map((s) => ({ id: s.userId, name: s.name }));
    for (const id of sel) if (!list.some((x) => x.id === id)) list.push({ id, name: staffName.get(id) ?? id });
    return list;
  };

  // ---- people ----
  const openPerson = (p: TripPersonT): void => {
    setMsg(null);
    setPersonForm({
      id: p.id,
      nameBn: p.nameBn,
      gender: p.gender,
      careGroupId: p.careGroupId ?? NONE,
      gameGroupId: p.gameGroupId ?? NONE,
      vehicleGroupId: p.vehicleGroupId ?? NONE,
      seatLabelBn: p.seatLabelBn ?? "",
      withPersonId: p.withPersonId ?? NONE,
      noteBn: p.noteBn ?? "",
    });
  };
  // updateTripPerson is a FULL replace: every field is sent, "none" goes as null.
  const savePerson = async (): Promise<void> => {
    if (!personForm) return;
    const f = personForm;
    const ok = await run(() => updatePerson({
      tripId,
      personId: f.id,
      gender: f.gender,
      careGroupId: f.careGroupId || null,
      gameGroupId: f.gameGroupId || null,
      vehicleGroupId: f.vehicleGroupId || null,
      seatLabelBn: f.vehicleGroupId && f.seatLabelBn.trim() ? f.seatLabelBn.trim() : null,
      withPersonId: f.withPersonId || null,
      noteBn: f.noteBn.trim() || null,
    }), STR.tripPlanSaved);
    if (ok) setPersonForm(null);
  };
  const adults = people.filter((p) => p.kind === "STAFF" || p.kind === "GUEST");

  const saveGuest = async (): Promise<void> => {
    if (!guestForm) return;
    const f = guestForm;
    if (!f.nameBn.trim() || !f.gender) { setMsg({ tone: "danger", text: STR.tripPlanGuestRequired }); return; }
    const ok = await run(() => addGuest({
      tripId,
      kind: f.kind,
      nameBn: f.nameBn.trim(),
      gender: f.gender,
      classLabelBn: f.classLabelBn.trim() || null,
      withPersonId: f.withPersonId || null,
    }), STR.tripPlanSaved);
    if (ok) setGuestForm(null);
  };

  const openPicker = (k: "students" | "staff"): void => { setMsg(null); setPicker(k); setPicked([]); setPickSearch(""); setPickClass(""); };
  const savePicker = async (): Promise<void> => {
    if (picker === null || picked.length === 0) return;
    const ok = picker === "students"
      ? await run(() => addStudents({ tripId, studentIds: picked }), STR.tripPlanSaved)
      : await run(() => addStaff({ tripId, userIds: picked }), STR.tripPlanSaved);
    if (ok) setPicker(null);
  };
  const classOptions = useMemo(() => {
    const set = [...new Set(students.map((s) => s.classLabelBn))];
    return [{ label: STR.tripPlanClassAll, value: "" }, ...set.map((c) => ({ label: c, value: c }))];
  }, [students]);
  const pickRows = useMemo(() => {
    const q = pickSearch.trim().toLowerCase();
    const rows = picker === "students"
      ? students.filter((s) => (!pickClass || s.classLabelBn === pickClass) && (!q || s.nameBn.toLowerCase().includes(q))).map((s) => ({ id: s.studentId, name: s.nameBn, sub: s.classLabelBn, on: s.onTrip }))
      : staff.filter((s) => !q || s.name.toLowerCase().includes(q)).map((s) => ({ id: s.userId, name: s.name, sub: "", on: s.onTrip }));
    return rows;
  }, [picker, students, staff, pickSearch, pickClass]);

  const filteredPeople = useMemo(() => {
    let r = people;
    const q = search.trim().toLowerCase();
    if (q) r = r.filter((p) => p.nameBn.toLowerCase().includes(q) || (p.classLabelBn ?? "").toLowerCase().includes(q));
    if (filter === "noCare") r = r.filter((p) => !p.careGroupId);
    if (filter === "noVehicle") r = r.filter((p) => !p.vehicleGroupId);
    if (filter === "noGame") r = r.filter((p) => !p.gameGroupId);
    if (focusIds) r = r.filter((p) => focusIds.includes(p.id));
    return r;
  }, [people, search, filter, focusIds]);

  const toggle = (list: string[], id: string): string[] => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const doAssign = async (): Promise<void> => {
    if (!assign || selected.length === 0) return;
    const ok = await run(() => assignPeople({ tripId, personIds: selected, kind: assign.kind, groupId: assign.groupId || null }), STR.tripPlanSaved);
    if (ok) { setAssign(null); setSelected([]); setSelectMode(false); }
  };

  const gName = (id: string | null): string => groups.find((g) => g.id === id)?.code ?? "";

  if (!canManage) {
    return (
      <Screen>
        <EmptyState message={STR.tripPlanNoAccess} />
      </Screen>
    );
  }

  const renderGroupSection = (k: GroupKind): React.ReactElement => (
    <View key={k} style={{ marginBottom: space(4) }}>
      <Section text={kindLabel(k)} />
      {groupsOf(k).length === 0 ? <Muted style={{ marginBottom: space(2) }}>{STR.tripPlanNoGroups}</Muted> : null}
      {groupsOf(k).map((g) => (
        <Card key={g.id} style={{ marginBottom: space(2) }}>
          <View style={rowWrap}>
            <Badge text={g.code} tone="muted" />
            <Body style={{ fontWeight: "700" }}>{g.nameBn}</Body>
          </View>
          {g.leaderName ? <Muted>{STR.tripPlanLeader}: {g.leaderName}</Muted> : null}
          {g.helperNames.length > 0 ? <Muted>{STR.tripPlanHelpers}: {g.helperNames.join(", ")}</Muted> : null}
          {k === "VEHICLE" && g.capacity ? <Muted>{STR.tripPlanCapacity}: {bnNum(g.capacity)}</Muted> : null}
          <Muted>{STR.tripPlanMemberCount.replace("{n}", bnNum(memberCount(g)))}</Muted>
          <View style={[rowWrap, { marginTop: space(1) }]}>
            <Button title={STR.tripPlanEditGroup} variant="ghost" style={small} onPress={() => openGroup(k, g)} />
            <Button title={STR.tripPlanDelete} variant="ghost" style={small} onPress={() => setDelGroup(g)} />
          </View>
        </Card>
      ))}
      <Button title={STR.tripPlanAddGroup} variant="secondary" onPress={() => openGroup(k)} />
    </View>
  );

  return (
    <Screen scroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      <QueryGate results={[tripQ]} onRetry={reload} loaderLabel={STR.loading}>
        {detail ? (
          <View>
            <Text style={{ ...typeScale.sectionTitle, color: colors.textPrimary, marginBottom: space(2) }}>{route.params.title}</Text>
            {msg ? <Notice tone={msg.tone} message={msg.text} /> : null}
            <View style={{ marginBottom: space(3) }}>
              <ChipRow>
                {TABS.map((t) => (
                  <Chip
                    key={t}
                    label={t === "warnings" && warnings.length > 0 ? `${tabLabel(t)} (${bnNum(warnings.length)})` : tabLabel(t)}
                    selected={activeTab === t}
                    onPress={() => { setActiveTab(t); setMsg(null); setSelectMode(false); setSelected([]); }}
                  />
                ))}
              </ChipRow>
            </View>

            {/* ===== groups ===== */}
            {activeTab === "groups" ? (
              <View>
                {groupForm ? (
                  <Card style={{ marginBottom: space(3) }}>
                    <Section text={`${groupForm.groupId ? STR.tripPlanEditGroup : STR.tripPlanAddGroup} — ${kindLabel(groupForm.kind)}`} />
                    <Field label={STR.tripPlanGroupName} value={groupForm.nameBn} placeholder={STR.tripPlanGroupNamePh} autoCapitalize="sentences" onChangeText={(v) => setGroupForm({ ...groupForm, nameBn: v })} />
                    <Select<string>
                      label={STR.tripPlanLeader}
                      value={groupForm.leaderStaffId}
                      options={[{ label: STR.tripPlanNone, value: NONE }, ...helperOptions(groupForm.leaderStaffId ? [groupForm.leaderStaffId] : []).map((s) => ({ label: s.name, value: s.id }))]}
                      onChange={(v) => setGroupForm({ ...groupForm, leaderStaffId: v })}
                      searchable
                    />
                    <Muted style={{ marginBottom: space(1) }}>{STR.tripPlanHelpers}</Muted>
                    {staffQ.fetching && staff.length === 0 ? <Muted>{STR.loading}</Muted> : null}
                    <ChipRow>
                      {helperOptions(groupForm.helperStaffIds).map((s) => (
                        <Chip key={s.id} label={s.name} selected={groupForm.helperStaffIds.includes(s.id)} onPress={() => setGroupForm({ ...groupForm, helperStaffIds: toggle(groupForm.helperStaffIds, s.id) })} />
                      ))}
                    </ChipRow>
                    {groupForm.kind === "VEHICLE" ? (
                      <Field label={STR.tripPlanCapacity} value={groupForm.capacity} keyboardType="numeric" placeholder="12" onChangeText={(v) => setGroupForm({ ...groupForm, capacity: v })} />
                    ) : null}
                    <View style={[rowWrap, { marginTop: space(2) }]}>
                      <Button title={STR.tripPlanSave} loading={busy} onPress={saveGroup} />
                      <Button title={STR.cancel} variant="secondary" disabled={busy} onPress={() => setGroupForm(null)} />
                    </View>
                  </Card>
                ) : null}
                {KINDS.map(renderGroupSection)}
              </View>
            ) : null}

            {/* ===== people ===== */}
            {activeTab === "people" ? (
              <View>
                <View style={[rowWrap, { marginBottom: space(3) }]}>
                  <Button title={STR.tripPlanAddStudents} variant="secondary" onPress={() => openPicker("students")} />
                  <Button title={STR.tripPlanAddStaff} variant="secondary" onPress={() => openPicker("staff")} />
                  <Button title={STR.tripPlanAddGuest} variant="secondary" onPress={() => { setMsg(null); setGuestForm({ kind: "GUEST", nameBn: "", gender: "", classLabelBn: "", withPersonId: NONE }); }} />
                </View>

                {picker ? (
                  <Card style={{ marginBottom: space(3) }}>
                    <Section text={picker === "students" ? STR.tripPlanStudentListTitle : STR.tripPlanStaffListTitle} />
                    {picker === "students" ? (
                      <Select<string> label={STR.tripPlanClass} value={pickClass} options={classOptions} onChange={setPickClass} />
                    ) : null}
                    <Field label={STR.tripPlanPeopleSearch} value={pickSearch} onChangeText={setPickSearch} />
                    {(picker === "students" ? studentsQ.fetching : staffQ.fetching) && pickRows.length === 0 ? <Muted>{STR.loading}</Muted> : null}
                    <View style={[rowWrap, { marginBottom: space(2) }]}>
                      <Button title={STR.tripPlanSelectAll} variant="ghost" style={small} onPress={() => setPicked([...new Set([...picked, ...pickRows.filter((r) => !r.on).map((r) => r.id)])])} />
                      <Button title={STR.tripPlanClearPick} variant="ghost" style={small} onPress={() => setPicked([])} />
                    </View>
                    {pickRows.slice(0, 80).map((r) => (
                      <Pressable
                        key={r.id}
                        disabled={r.on}
                        onPress={() => setPicked(toggle(picked, r.id))}
                        style={{ flexDirection: "row", alignItems: "center", gap: space(2), paddingVertical: space(2), opacity: r.on ? 0.5 : 1 }}
                      >
                        <Text style={{ fontSize: 20 }}>{r.on || picked.includes(r.id) ? "✅" : "⬜"}</Text>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Body>{r.name}</Body>
                          {r.sub || r.on ? <Muted>{[r.sub, r.on ? STR.tripPlanAlreadyOnTrip : ""].filter(Boolean).join(" · ")}</Muted> : null}
                        </View>
                      </Pressable>
                    ))}
                    {pickRows.length > 80 ? <Muted>{STR.tripPlanMoreRows.replace("{n}", bnNum(pickRows.length - 80))}</Muted> : null}
                    <View style={[rowWrap, { marginTop: space(2) }]}>
                      <Button title={`${STR.tripPlanAddPicked} (${bnNum(picked.length)})`} loading={busy} disabled={picked.length === 0} onPress={savePicker} />
                      <Button title={STR.cancel} variant="secondary" disabled={busy} onPress={() => setPicker(null)} />
                    </View>
                  </Card>
                ) : null}

                {guestForm ? (
                  <Card style={{ marginBottom: space(3) }}>
                    <Section text={STR.tripPlanGuestFormTitle} />
                    <ChipRow>
                      <Chip label={STR.tripPlanKindGuest} selected={guestForm.kind === "GUEST"} onPress={() => setGuestForm({ ...guestForm, kind: "GUEST" })} />
                      <Chip label={STR.tripPlanKindChild} selected={guestForm.kind === "CHILD"} onPress={() => setGuestForm({ ...guestForm, kind: "CHILD" })} />
                    </ChipRow>
                    <Field label={STR.tripPlanGuestName} value={guestForm.nameBn} autoCapitalize="sentences" onChangeText={(v) => setGuestForm({ ...guestForm, nameBn: v })} />
                    <ChipRow>
                      <Chip label={STR.tripPlanGenderM} selected={guestForm.gender === "M"} onPress={() => setGuestForm({ ...guestForm, gender: "M" })} />
                      <Chip label={STR.tripPlanGenderF} selected={guestForm.gender === "F"} onPress={() => setGuestForm({ ...guestForm, gender: "F" })} />
                    </ChipRow>
                    <Field label={STR.tripPlanClass} value={guestForm.classLabelBn} autoCapitalize="sentences" onChangeText={(v) => setGuestForm({ ...guestForm, classLabelBn: v })} />
                    <Select<string>
                      label={STR.tripPlanWith}
                      value={guestForm.withPersonId}
                      options={[{ label: STR.tripPlanNone, value: NONE }, ...adults.map((p) => ({ label: p.nameBn, value: p.id }))]}
                      onChange={(v) => setGuestForm({ ...guestForm, withPersonId: v })}
                      searchable
                    />
                    <View style={[rowWrap, { marginTop: space(2) }]}>
                      <Button title={STR.tripPlanSave} loading={busy} onPress={saveGuest} />
                      <Button title={STR.cancel} variant="secondary" disabled={busy} onPress={() => setGuestForm(null)} />
                    </View>
                  </Card>
                ) : null}

                {personForm ? (
                  <Card style={{ marginBottom: space(3) }}>
                    <Section text={personForm.nameBn} />
                    <Muted style={{ marginBottom: space(1) }}>{STR.tripPlanPersonGender}</Muted>
                    <ChipRow>
                      <Chip label={STR.tripPlanGenderM} selected={personForm.gender === "M"} onPress={() => setPersonForm({ ...personForm, gender: "M" })} />
                      <Chip label={STR.tripPlanGenderF} selected={personForm.gender === "F"} onPress={() => setPersonForm({ ...personForm, gender: "F" })} />
                    </ChipRow>
                    <Select<string> label={STR.tripPlanKindCare} value={personForm.careGroupId} options={groupOptions("CARE")} onChange={(v) => setPersonForm({ ...personForm, careGroupId: v })} />
                    <Select<string> label={STR.tripPlanKindGame} value={personForm.gameGroupId} options={groupOptions("GAME")} onChange={(v) => setPersonForm({ ...personForm, gameGroupId: v })} />
                    <Select<string> label={STR.tripPlanKindVehicle} value={personForm.vehicleGroupId} options={groupOptions("VEHICLE")} onChange={(v) => setPersonForm({ ...personForm, vehicleGroupId: v })} />
                    {personForm.vehicleGroupId ? (
                      <View>
                        <Muted style={{ marginBottom: space(1) }}>{STR.tripPlanSeat}</Muted>
                        <ChipRow>
                          {SEATS.map((s) => (
                            <Chip key={s} label={s} selected={personForm.seatLabelBn === s} onPress={() => setPersonForm({ ...personForm, seatLabelBn: personForm.seatLabelBn === s ? "" : s })} />
                          ))}
                        </ChipRow>
                        <Field value={personForm.seatLabelBn} placeholder={STR.tripPlanSeatPh} autoCapitalize="sentences" onChangeText={(v) => setPersonForm({ ...personForm, seatLabelBn: v })} />
                      </View>
                    ) : null}
                    <Select<string>
                      label={STR.tripPlanWith}
                      value={personForm.withPersonId}
                      options={[{ label: STR.tripPlanNone, value: NONE }, ...adults.filter((p) => p.id !== personForm.id).map((p) => ({ label: p.nameBn, value: p.id }))]}
                      onChange={(v) => setPersonForm({ ...personForm, withPersonId: v })}
                      searchable
                    />
                    <Field label={STR.tripPlanNote} value={personForm.noteBn} autoCapitalize="sentences" onChangeText={(v) => setPersonForm({ ...personForm, noteBn: v })} />
                    <View style={[rowWrap, { marginTop: space(2) }]}>
                      <Button title={STR.tripPlanSave} loading={busy} onPress={savePerson} />
                      <Button title={STR.cancel} variant="secondary" disabled={busy} onPress={() => setPersonForm(null)} />
                      <Button title={STR.tripPlanRemovePerson} variant="ghost" disabled={busy} onPress={() => { const p = people.find((x) => x.id === personForm.id); if (p) setDelPerson(p); }} />
                    </View>
                  </Card>
                ) : null}

                <Field label={STR.tripPlanPeopleSearch} value={search} onChangeText={setSearch} placeholder={STR.tripPlanPeopleSearch} />
                <ChipRow>
                  {FILTERS.map((f) => (
                    <Chip key={f} label={filterLabel(f)} selected={filter === f} onPress={() => setFilter(f)} />
                  ))}
                </ChipRow>
                {focusIds ? (
                  <View style={[rowWrap, { marginVertical: space(2) }]}>
                    <Badge text={STR.tripPlanFocusOn.replace("{n}", bnNum(focusIds.length))} tone="warn" />
                    <Button title={STR.tripPlanFocusOff} variant="ghost" style={small} onPress={() => setFocusIds(null)} />
                  </View>
                ) : null}

                <View style={[rowWrap, { marginVertical: space(2) }]}>
                  <Button
                    title={selectMode ? STR.tripPlanSelectOff : STR.tripPlanSelectMode}
                    variant="ghost"
                    style={small}
                    onPress={() => { setSelectMode(!selectMode); setSelected([]); setAssign(null); }}
                  />
                  {selectMode ? <Button title={STR.tripPlanSelectAll} variant="ghost" style={small} onPress={() => setSelected(filteredPeople.map((p) => p.id))} /> : null}
                  <Muted>{STR.tripPlanPeopleCount.replace("{n}", bnNum(filteredPeople.length))}</Muted>
                </View>

                {selectMode && selected.length > 0 ? (
                  <Card style={{ marginBottom: space(3) }}>
                    <Section text={`${STR.tripPlanAssignToGroup} (${bnNum(selected.length)})`} />
                    <ChipRow>
                      {KINDS.map((k) => (
                        <Chip key={k} label={kindLabel(k)} selected={assign?.kind === k} onPress={() => setAssign({ kind: k, groupId: NONE })} />
                      ))}
                    </ChipRow>
                    {assign ? (
                      <Select<string> label={kindLabel(assign.kind)} value={assign.groupId} options={groupOptions(assign.kind)} onChange={(v) => setAssign({ ...assign, groupId: v })} />
                    ) : null}
                    <View style={[rowWrap, { marginTop: space(2) }]}>
                      <Button title={STR.tripPlanAssignGo} loading={busy} disabled={!assign} onPress={doAssign} />
                    </View>
                  </Card>
                ) : null}

                {filteredPeople.length === 0 ? <EmptyState message={STR.tripNoMembers} /> : null}
                {filteredPeople.map((p) => (
                  <Pressable
                    key={p.id}
                    onPress={() => (selectMode ? setSelected(toggle(selected, p.id)) : openPerson(p))}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: space(2),
                      paddingVertical: space(2),
                      borderBottomWidth: 1,
                      borderBottomColor: colors.border,
                    }}
                  >
                    {selectMode ? <Text style={{ fontSize: 20 }}>{selected.includes(p.id) ? "✅" : "⬜"}</Text> : null}
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Body style={{ fontWeight: "700" }}>{p.nameBn}</Body>
                      <View style={rowWrap}>
                        <Badge text={p.kind === "STUDENT" ? STR.tripPlanKindStudent : p.kind === "STAFF" ? STR.tripPlanKindStaff : p.kind === "CHILD" ? STR.tripPlanKindChild : STR.tripPlanKindGuest} tone="muted" />
                        {p.classLabelBn ? <Badge text={p.classLabelBn} tone="muted" /> : null}
                        {p.careGroupId ? <Badge text={STR.tripCareGroup.replace("{code}", gName(p.careGroupId))} tone="info" /> : null}
                        {p.gameGroupId ? <Badge text={STR.tripGameGroup.replace("{code}", gName(p.gameGroupId))} tone="brand" /> : null}
                        {p.vehicleGroupId ? <Badge text={STR.tripVehicleGroup.replace("{code}", gName(p.vehicleGroupId))} tone="muted" /> : null}
                        {p.seatLabelBn ? <Badge text={p.seatLabelBn} tone="info" /> : null}
                      </View>
                    </View>
                  </Pressable>
                ))}
              </View>
            ) : null}

            {/* ===== warnings ===== */}
            {activeTab === "warnings" ? (
              <View style={{ gap: space(2) }}>
                {warnings.length === 0 ? <Notice tone="ok" message={STR.tripPlanWarningsEmpty} /> : null}
                {warnings.map((w, i) => (
                  <Card key={i}>
                    <Body>{w.messageBn}</Body>
                    {w.personIds.length > 0 ? (
                      <View style={{ marginTop: space(1), alignItems: "flex-start" }}>
                        <Button
                          title={STR.tripPlanGoToPeople}
                          variant="ghost"
                          style={small}
                          onPress={() => { setSearch(""); setFilter("all"); setFocusIds(w.personIds); setActiveTab("people"); }}
                        />
                      </View>
                    ) : null}
                  </Card>
                ))}
              </View>
            ) : null}

            {/* ===== details ===== */}
            {activeTab === "details" ? (
              <Card>
                <Body style={{ fontWeight: "700" }}>{detail.trip.nameBn}</Body>
                <Muted>{detail.trip.dateKey} · {detail.trip.placeBn}</Muted>
                {detail.trip.departAt ? <Muted>{STR.tripDeparts.replace("{time}", detail.trip.departAt)}</Muted> : null}
                {detail.trip.returnAt ? <Muted>{STR.tripReturns.replace("{time}", detail.trip.returnAt)}</Muted> : null}
                <Muted>{STR.tripPlanCheckpoints}: {detail.checkpoints.map((c) => c.labelBn).join(", ")}</Muted>
                <View style={[rowWrap, { marginTop: space(2) }]}>
                  <Button title={STR.tripPlanDetailsEdit} onPress={() => navigation.navigate("TripEdit", { tripId })} />
                  <Button title={STR.tripProgOpen} variant="secondary" onPress={() => navigation.navigate("TripProgram", { tripId, title: route.params.title })} />
                </View>
              </Card>
            ) : null}
          </View>
        ) : null}
      </QueryGate>

      <ConfirmSheet
        visible={delGroup !== null}
        title={STR.tripPlanDelete}
        message={STR.tripPlanDeleteGroupConfirm}
        confirmLabel={STR.tripPlanDelete}
        tone="danger"
        onCancel={() => setDelGroup(null)}
        onConfirm={() => { const g = delGroup; setDelGroup(null); if (g) void run(() => deleteGroup({ tripId, groupId: g.id }), STR.tripPlanSaved); }}
      />
      <ConfirmSheet
        visible={delPerson !== null}
        title={STR.tripPlanRemovePerson}
        message={STR.tripPlanRemovePersonConfirm}
        confirmLabel={STR.tripPlanRemovePerson}
        tone="danger"
        onCancel={() => setDelPerson(null)}
        onConfirm={() => { const p = delPerson; setDelPerson(null); if (p) { setPersonForm(null); void run(() => removePerson({ tripId, personId: p.id }), STR.tripPlanSaved); } }}
      />
    </Screen>
  );
}
