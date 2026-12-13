/**
 * Day-mode change tools for TripScreen (owner, 12 Dec 2026): the person row with its "পরিবর্তন" panel,
 * the bulk move bar, the group hand-over, several care groups into one vehicle, and the day-changes log.
 * Each component owns its mutation hooks and local form state; the writes go through the parent's `run`,
 * which refetches the trip, the count status and the change log. The server checks the rights again.
 */
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ViewStyle } from "react-native";
import type { CombinedError } from "urql";
import { useMutation } from "urql";
import {
  MOVE_TRIP_PEOPLE,
  HAND_OVER_TRIP_GROUP,
  MOVE_TRIP_GROUPS_TO_VEHICLE,
  SET_TRIP_PERSON_LEFT,
  type TripDayChangeT,
} from "../../graphql/tripDay";
import type { TripGroupT, TripPersonT } from "../../graphql/trips";
import { Badge, Body, Button, Card, Chip, ChipRow, Field, Muted, Select } from "../../components/ui";
import { ConfirmSheet } from "../../components/ConfirmSheet";
import { FoldCard } from "../../components/FoldCard";
import { STR, bnNum } from "../../lib/labels";
import { space, useColors } from "../../theme";

export type DayRun = (fn: () => Promise<{ error?: CombinedError | undefined }>, ok?: string) => Promise<boolean>;
export type DayMsg = { tone: "ok" | "danger"; text: string };

const rowWrap: ViewStyle = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(1) };
const small: ViewStyle = { minHeight: 36, paddingHorizontal: space(2) };

export const hhmm = (iso: string | null): string => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

const groupOptions = (groups: TripGroupT[], kind: "CARE" | "VEHICLE", skipId?: string | null): { label: string; value: string }[] =>
  groups.filter((g) => g.kind === kind && g.id !== skipId).sort((a, b) => a.order - b.order).map((g) => ({ label: `${g.code} · ${g.nameBn}`, value: g.id }));

// ========== Person row ==========

const whoChips = (): string[] => [STR.tripDayWithMother, STR.tripDayWithFather, STR.tripDayWithGuardian, STR.tripDayWithRelative];

/** The caller leads or helps this group (server rule — countGroupIds also holds the caller's own TripPerson group, which does not count). */
export function leadsGroup(g: TripGroupT | undefined, myUserId: string | null): boolean {
  return !!g && !!myUserId && (g.leaderStaffId === myUserId || g.helperStaffIds.includes(myUserId));
}

/** Children only (staff are handled by the group hand-over). */
export function canChangePerson(p: TripPersonT, canManage: boolean, groups: TripGroupT[], myUserId: string | null): boolean {
  return p.kind !== "STAFF" && (canManage || (!!p.careGroupId && leadsGroup(groups.find((g) => g.id === p.careGroupId), myUserId)));
}

export function DayPersonRow({
  tripId,
  person,
  groups,
  canChange,
  selectMode,
  selected,
  onToggleSelect,
  run,
  busy,
  trailing,
  onMovedCare,
}: {
  tripId: string;
  person: TripPersonT;
  groups: TripGroupT[];
  canChange: boolean;
  selectMode: boolean;
  selected: boolean;
  onToggleSelect: () => void;
  run: DayRun;
  busy: boolean;
  trailing?: React.ReactNode;
  /** Called after the child moved to another care group (the parent may offer a vehicle change). */
  onMovedCare?: (careGroupId: string, personIds: string[]) => void;
}): React.ReactElement {
  const colors = useColors();
  const [, moveMut] = useMutation(MOVE_TRIP_PEOPLE);
  const [, leftMut] = useMutation(SET_TRIP_PERSON_LEFT);
  const [open, setOpen] = useState(false);
  const [leftOpen, setLeftOpen] = useState(false);
  const [who, setWho] = useState("");
  const [confirm, setConfirm] = useState(false);

  const code = (id: string | null): string => groups.find((g) => g.id === id)?.code ?? "";
  const left = !!person.leftAt;
  const dim = person.absent;

  const move = async (care: string | null, vehicle: string | null): Promise<void> => {
    const ok = await run(() => moveMut({ tripId, personIds: [person.id], toCareGroupId: care, toVehicleGroupId: vehicle }), STR.tripDayMoved);
    if (ok) {
      setOpen(false);
      if (care && !vehicle) onMovedCare?.(care, [person.id]);
    }
  };
  const markLeft = async (): Promise<void> => {
    setConfirm(false);
    const ok = await run(() => leftMut({ tripId, personId: person.id, left: true, leftWithBn: who.trim() }), STR.tripDayLeftSaved);
    if (ok) { setLeftOpen(false); setOpen(false); setWho(""); }
  };
  const bringBack = async (): Promise<void> => {
    await run(() => leftMut({ tripId, personId: person.id, left: false, leftWithBn: null }), STR.tripDayBroughtBack);
  };

  return (
    <View style={{ paddingVertical: space(1), borderBottomWidth: 1, borderBottomColor: colors.border, opacity: dim ? 0.75 : 1 }}>
      <View style={rowWrap}>
        {selectMode && canChange ? (
          <Pressable onPress={onToggleSelect} hitSlop={8}>
            <Text style={{ fontSize: 22 }}>{selected ? "✅" : "⬜"}</Text>
          </Pressable>
        ) : null}
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 140 }}>
          <Body style={{ fontWeight: "700", color: dim ? colors.textDisabled : colors.textPrimary }}>{person.nameBn}</Body>
        </View>
        {person.classLabelBn ? <Badge text={person.classLabelBn} tone="muted" /> : null}
        {person.seatLabelBn ? <Badge text={STR.tripSeat.replace("{seat}", person.seatLabelBn)} tone="info" /> : null}
        {person.vehicleGroupId ? <Badge text={STR.tripVehicleGroup.replace("{code}", code(person.vehicleGroupId))} tone="muted" /> : null}
      </View>

      {left ? (
        <Muted>{STR.tripDayLeftLine.replace("{who}", person.leftWithBn ?? "").replace("{time}", hhmm(person.leftAt))}</Muted>
      ) : person.absent ? (
        <Muted>{STR.tripAbsentLabel}</Muted>
      ) : null}

      {!selectMode ? (
        <View style={rowWrap}>
          {canChange && !left && !person.absent ? <Button title={STR.tripDayChange} variant="ghost" style={small} onPress={() => setOpen(!open)} /> : null}
          {canChange && left ? <Button title={STR.tripDayBringBack} variant="ghost" style={small} loading={busy} onPress={bringBack} /> : null}
          {trailing ? <View style={{ minWidth: 140, flexGrow: 1 }}>{trailing}</View> : null}
        </View>
      ) : null}

      {open && canChange ? (
        <Card style={{ marginTop: space(1) }}>
          <Select<string>
            label={STR.tripDayMoveCare}
            value={null}
            placeholder={STR.tripDayPickGroup}
            options={groupOptions(groups, "CARE", person.careGroupId)}
            onChange={(v) => { void move(v, null); }}
          />
          <Select<string>
            label={STR.tripDayMoveVehicle}
            value={null}
            placeholder={STR.tripDayPickVehicle}
            options={groupOptions(groups, "VEHICLE", person.vehicleGroupId)}
            onChange={(v) => { void move(null, v); }}
          />
          {!leftOpen ? (
            <Button title={STR.tripDayLeft} variant="secondary" onPress={() => setLeftOpen(true)} />
          ) : (
            <View>
              <Muted style={{ marginBottom: space(1) }}>{STR.tripDayLeftWho}</Muted>
              <ChipRow>
                {whoChips().map((w) => (
                  <Chip key={w} label={w} selected={who === w} onPress={() => setWho(w)} />
                ))}
              </ChipRow>
              <Field value={who} placeholder={STR.tripDayWhoPh} autoCapitalize="sentences" onChangeText={setWho} />
              <View style={rowWrap}>
                <Button title={STR.tripDayLeft} variant="danger" disabled={!who.trim()} loading={busy} onPress={() => setConfirm(true)} />
                <Button title={STR.cancel} variant="secondary" onPress={() => { setLeftOpen(false); setWho(""); }} />
              </View>
            </View>
          )}
        </Card>
      ) : null}

      <ConfirmSheet
        visible={confirm}
        title={STR.tripDayLeft}
        message={STR.tripDayLeftConfirm.replace("{name}", person.nameBn).replace("{who}", who.trim())}
        confirmLabel={STR.tripDayLeft}
        tone="danger"
        onCancel={() => setConfirm(false)}
        onConfirm={() => { void markLeft(); }}
      />
    </View>
  );
}

// ========== Bulk move ==========

export function DayBulkBar({
  tripId,
  groups,
  selectMode,
  setSelectMode,
  selectedIds,
  clearSelection,
  run,
  busy,
  onMovedCare,
}: {
  tripId: string;
  groups: TripGroupT[];
  selectMode: boolean;
  setSelectMode: (v: boolean) => void;
  selectedIds: string[];
  clearSelection: () => void;
  run: DayRun;
  busy: boolean;
  onMovedCare?: (careGroupId: string, personIds: string[]) => void;
}): React.ReactElement {
  const [, moveMut] = useMutation(MOVE_TRIP_PEOPLE);
  const move = async (care: string | null, vehicle: string | null): Promise<void> => {
    const moved = selectedIds;
    const ok = await run(() => moveMut({ tripId, personIds: moved, toCareGroupId: care, toVehicleGroupId: vehicle }), STR.tripDayMoved);
    if (ok) {
      clearSelection();
      setSelectMode(false);
      if (care && !vehicle) onMovedCare?.(care, moved);
    }
  };
  return (
    <View style={{ marginBottom: space(3) }}>
      <View style={rowWrap}>
        <Button
          title={selectMode ? STR.tripDaySelectOff : STR.tripDaySelectMode}
          variant="secondary"
          style={small}
          onPress={() => { setSelectMode(!selectMode); clearSelection(); }}
        />
        {selectMode ? <Muted>{STR.tripDaySelectedN.replace("{n}", bnNum(selectedIds.length))}</Muted> : null}
      </View>
      {selectMode && selectedIds.length > 0 ? (
        <Card style={{ marginTop: space(2) }}>
          <Select<string> label={STR.tripDayMoveCare} value={null} placeholder={STR.tripDayPickGroup} options={groupOptions(groups, "CARE")} onChange={(v) => { if (!busy) void move(v, null); }} />
          <Select<string> label={STR.tripDayMoveVehicle} value={null} placeholder={STR.tripDayPickVehicle} options={groupOptions(groups, "VEHICLE")} onChange={(v) => { if (!busy) void move(null, v); }} />
        </Card>
      ) : null}
    </View>
  );
}

// ========== Hand over a care group ==========

export function DayHandOver({
  tripId,
  group,
  people,
  run,
  busy,
}: {
  tripId: string;
  group: TripGroupT;
  people: TripPersonT[];
  run: DayRun;
  busy: boolean;
}): React.ReactElement {
  const [, handMut] = useMutation(HAND_OVER_TRIP_GROUP);
  const [open, setOpen] = useState(false);
  const [staffId, setStaffId] = useState<string | null>(null);
  const teachers = people.filter((p) => p.kind === "STAFF" && !!p.staffId && !p.absent && !p.leftAt && p.staffId !== group.leaderStaffId);
  const go = async (): Promise<void> => {
    if (!staffId) return;
    const ok = await run(() => handMut({ tripId, groupId: group.id, newLeaderStaffId: staffId }), STR.tripDayHandedOver);
    if (ok) { setOpen(false); setStaffId(null); }
  };
  return (
    <View style={{ marginTop: space(2) }}>
      <Button title={STR.tripDayHandOver} variant="ghost" style={small} onPress={() => setOpen(!open)} />
      {open ? (
        <Card style={{ marginTop: space(1) }}>
          <Select<string>
            label={STR.tripDayNewLeader}
            value={staffId}
            placeholder={STR.tripDayPickTeacher}
            options={teachers.map((p) => ({ label: p.nameBn, value: p.staffId! }))}
            onChange={setStaffId}
            emptyText={STR.tripDayNoTeacher}
          />
          <Muted style={{ marginBottom: space(2) }}>{STR.tripDayHandOverHelp}</Muted>
          <View style={rowWrap}>
            <Button title={STR.tripDayHandOver} loading={busy} disabled={!staffId} onPress={go} />
            <Button title={STR.cancel} variant="secondary" onPress={() => setOpen(false)} />
          </View>
        </Card>
      ) : null}
    </View>
  );
}

// ========== Several care groups into one vehicle (canManage) ==========

export function DayGroupsToVehicle({
  tripId,
  groups,
  run,
  busy,
  setMsg,
}: {
  tripId: string;
  groups: TripGroupT[];
  run: DayRun;
  busy: boolean;
  setMsg: (m: DayMsg | null) => void;
}): React.ReactElement | null {
  const [, moveMut] = useMutation(MOVE_TRIP_GROUPS_TO_VEHICLE);
  const [open, setOpen] = useState(false);
  const [ids, setIds] = useState<string[]>([]);
  const [vehicle, setVehicle] = useState<string | null>(null);
  const care = groups.filter((g) => g.kind === "CARE").sort((a, b) => a.order - b.order);
  if (care.length === 0) return null;
  const go = async (): Promise<void> => {
    if (!vehicle || ids.length === 0) return;
    let count = 0;
    const ok = await run(async () => {
      const res = await moveMut({ tripId, careGroupIds: ids, vehicleGroupId: vehicle });
      count = res.data?.moveTripGroupsToVehicle ?? 0;
      return res;
    });
    if (ok) {
      setMsg({ tone: "ok", text: STR.tripDayGroupsMoved.replace("{n}", bnNum(count)) });
      setOpen(false);
      setIds([]);
      setVehicle(null);
    }
  };
  return (
    <View style={{ marginBottom: space(3) }}>
      <Button title={STR.tripDayGroupsToVehicle} variant="secondary" style={small} onPress={() => setOpen(!open)} />
      {open ? (
        <Card style={{ marginTop: space(2) }}>
          <Muted style={{ marginBottom: space(1) }}>{STR.tripDayPickCareGroups}</Muted>
          <ChipRow>
            {care.map((g) => (
              <Chip key={g.id} label={`${g.code} · ${g.nameBn}`} selected={ids.includes(g.id)} onPress={() => setIds(ids.includes(g.id) ? ids.filter((x) => x !== g.id) : [...ids, g.id])} />
            ))}
          </ChipRow>
          <Select<string> label={STR.tripDayMoveVehicle} value={vehicle} placeholder={STR.tripDayPickVehicle} options={groupOptions(groups, "VEHICLE")} onChange={setVehicle} />
          <View style={rowWrap}>
            <Button title={STR.tripDayMoveGo} loading={busy} disabled={!vehicle || ids.length === 0} onPress={go} />
            <Button title={STR.cancel} variant="secondary" onPress={() => setOpen(false)} />
          </View>
        </Card>
      ) : null}
    </View>
  );
}

// ========== Today's changes (everyone) ==========

export function DayChangesList({ changes }: { changes: TripDayChangeT[] }): React.ReactElement {
  return (
    <FoldCard id="trip-day-changes" title={STR.tripDayChangesTitle} aside={<Badge text={bnNum(changes.length)} tone="muted" />}>
      {changes.length === 0 ? <Muted>{STR.tripDayChangesEmpty}</Muted> : null}
      {changes.map((c, i) => (
        <View key={i} style={{ paddingVertical: space(1) }}>
          <Body>{c.summaryBn}</Body>
          <Muted>{hhmm(c.at)}{c.byName ? ` · ${c.byName}` : ""}</Muted>
        </View>
      ))}
    </FoldCard>
  );
}

// ========== Vehicle offer after a move (the group rides in more than one vehicle) ==========

export interface VehicleOffer {
  personIds: string[];
  names: string;
  vehicleIds: string[];
}

/** One tap per vehicle: the server could not pick one (the new group rides in several), so the teacher chooses. */
export function DayVehicleOffer({
  tripId,
  offer,
  groups,
  run,
  busy,
  onDone,
}: {
  tripId: string;
  offer: VehicleOffer;
  groups: TripGroupT[];
  run: DayRun;
  busy: boolean;
  onDone: () => void;
}): React.ReactElement {
  const [, moveMut] = useMutation(MOVE_TRIP_PEOPLE);
  const put = async (vehicleId: string): Promise<void> => {
    const ok = await run(() => moveMut({ tripId, personIds: offer.personIds, toCareGroupId: null, toVehicleGroupId: vehicleId }), STR.tripDayMoved);
    if (ok) onDone();
  };
  return (
    <Card style={{ marginBottom: space(3) }}>
      <Body style={{ marginBottom: space(2) }}>{STR.tripDayVehicleOffer.replace("{names}", offer.names)}</Body>
      <View style={rowWrap}>
        {offer.vehicleIds.map((id) => (
          <Button key={id} title={STR.tripDayVehicleOfferBtn.replace("{code}", groups.find((g) => g.id === id)?.code ?? "")} loading={busy} onPress={() => { void put(id); }} />
        ))}
        <Button title={STR.tripDayVehicleOfferSkip} variant="secondary" onPress={onDone} />
      </View>
    </Card>
  );
}
