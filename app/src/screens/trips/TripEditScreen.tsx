/**
 * TripEditScreen (trip planner) — create a trip (optionally copying an earlier one) or edit one,
 * including its checkpoints (গণনার সময়). Route: TripEdit { tripId? } — tripId present = edit.
 * trip:manage only. After a write the trip detail (TRIP_QUERY) and the list are refetched,
 * because the day-mode screens read the same data.
 */
import React, { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import type { ViewStyle } from "react-native";
import { useMutation, useQuery } from "urql";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  CREATE_TRIP,
  UPDATE_TRIP,
  SET_TRIP_CHECKPOINTS,
  DELETE_TRIP,
  TRIPS_QUERY,
  TRIP_QUERY,
} from "../../graphql/trips";
import { Body, Button, Card, EmptyState, Field, Muted, Notice, Screen, Select } from "../../components/ui";
import { ConfirmSheet } from "../../components/ConfirmSheet";
import { DateField } from "../../components/DateField";
import { useAuth } from "../../auth/AuthContext";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum } from "../../lib/labels";
import type { TripStackParamList } from "../../navigation/types";
import { space } from "../../theme";

type Props = NativeStackScreenProps<TripStackParamList, "TripEdit">;
type Msg = { tone: "ok" | "danger"; text: string };
type Checkpoint = { key: string; labelBn: string };

// Same as the server's DEFAULT_TRIP_CHECKPOINTS: a new trip starts with these unless the list is edited.
const DEFAULT_CHECKPOINTS: Checkpoint[] = [
  { key: "depart", labelBn: "রওনার আগে" },
  { key: "arrive", labelBn: "পৌঁছে" },
  { key: "lunch", labelBn: "দুপুরের খাবারের আগে" },
  { key: "board_return", labelBn: "ফেরার গাড়িতে ওঠা" },
  { key: "back_school", labelBn: "স্কুলে ফিরে" },
];

const rowWrap: ViewStyle = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(1) };
const small: ViewStyle = { minHeight: 36, paddingHorizontal: space(2) };

export default function TripEditScreen({ route, navigation }: Props): React.ReactElement {
  const tripId = route.params.tripId;
  const isEdit = !!tripId;
  const { can } = useAuth();
  const canManage = can("trip:manage");

  // The trip being edited (paused when creating) and the list for "copy from".
  const [tripQ, refetchTrip] = useQuery({ query: TRIP_QUERY, variables: { id: tripId ?? "" }, pause: !isEdit || !canManage, requestPolicy: "cache-and-network" });
  const [tripsQ, refetchTrips] = useQuery({ query: TRIPS_QUERY, pause: !canManage, requestPolicy: "cache-and-network" });
  const allTrips = tripsQ.data?.trips ?? [];

  const [nameBn, setNameBn] = useState("");
  const [dateKey, setDateKey] = useState("");
  const [placeBn, setPlaceBn] = useState("");
  const [departAt, setDepartAt] = useState("");
  const [returnAt, setReturnAt] = useState("");
  const [status, setStatus] = useState("ACTIVE");
  const [copyFromTripId, setCopyFromTripId] = useState("");
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>(DEFAULT_CHECKPOINTS);
  const [cpTouched, setCpTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [, createTrip] = useMutation(CREATE_TRIP);
  const [, updateTrip] = useMutation(UPDATE_TRIP);
  const [, setCheckpointsMut] = useMutation(SET_TRIP_CHECKPOINTS);
  const [, deleteTrip] = useMutation(DELETE_TRIP);

  // Fill the form once from the loaded trip (edit mode).
  const filled = useRef(false);
  const loaded = tripQ.data?.trip;
  useEffect(() => {
    if (!loaded || filled.current) return;
    filled.current = true;
    setNameBn(loaded.trip.nameBn);
    setDateKey(loaded.trip.dateKey);
    setPlaceBn(loaded.trip.placeBn);
    setDepartAt(loaded.trip.departAt ?? "");
    setReturnAt(loaded.trip.returnAt ?? "");
    setStatus(loaded.trip.status);
    setCheckpoints(loaded.checkpoints.map((c) => ({ key: c.key, labelBn: c.labelBn })));
  }, [loaded]);

  const fail = (text: string): void => setMsg({ tone: "danger", text });
  const refreshAll = (): void => {
    refetchTrips({ requestPolicy: "network-only" });
    if (isEdit) refetchTrip({ requestPolicy: "network-only" });
  };

  const save = async (): Promise<void> => {
    if (!nameBn.trim() || !dateKey || !placeBn.trim()) { fail(STR.tripPlanRequired); return; }
    if ((isEdit || cpTouched) && checkpoints.some((c) => !c.labelBn.trim())) { fail(STR.tripPlanCheckpointEmpty); return; }
    setBusy(true);
    setMsg(null);
    try {
      if (tripId) {
        const res = await updateTrip({
          tripId,
          nameBn: nameBn.trim(),
          dateKey,
          placeBn: placeBn.trim(),
          departAt: departAt.trim() || null,
          returnAt: returnAt.trim() || null,
          status,
        });
        if (res.error) { fail(friendlyError(res.error)); return; }
        const cp = await setCheckpointsMut({ tripId, labels: checkpoints.map((c) => c.labelBn.trim()), keys: checkpoints.map((c) => c.key) });
        if (cp.error) { fail(friendlyError(cp.error)); return; }
        // Keep the server's keys, so a second Save does not send the new rows with key "" again.
        if (cp.data) setCheckpoints(cp.data.setTripCheckpoints.map((c) => ({ key: c.key, labelBn: c.labelBn })));
        refreshAll();
        setMsg({ tone: "ok", text: STR.tripPlanSaved });
      } else {
        const res = await createTrip({
          nameBn: nameBn.trim(),
          dateKey,
          placeBn: placeBn.trim(),
          departAt: departAt.trim() || null,
          returnAt: returnAt.trim() || null,
          copyFromTripId: copyFromTripId || null,
        });
        if (res.error) { fail(friendlyError(res.error)); return; }
        const made = res.data?.createTrip;
        // An untouched list keeps the defaults (or the copied trip's list); an edited one is saved on the new trip.
        if (made && cpTouched) {
          const cp = await setCheckpointsMut({ tripId: made.id, labels: checkpoints.map((c) => c.labelBn.trim()), keys: checkpoints.map((c) => c.key) });
          if (cp.error) { fail(friendlyError(cp.error)); refetchTrips({ requestPolicy: "network-only" }); return; }
        }
        refetchTrips({ requestPolicy: "network-only" });
        if (made) navigation.replace("TripPlanner", { tripId: made.id, title: made.nameBn });
        else navigation.goBack();
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (): Promise<void> => {
    if (!tripId) return;
    setConfirmDelete(false);
    setBusy(true);
    setMsg(null);
    try {
      const res = await deleteTrip({ tripId });
      if (res.error) { fail(friendlyError(res.error)); return; }
      refetchTrips({ requestPolicy: "network-only" });
      navigation.popToTop();
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const patchCp = (i: number, labelBn: string): void => { setCpTouched(true); setCheckpoints((prev) => prev.map((c, k) => (k === i ? { ...c, labelBn } : c))); };
  const moveCp = (i: number, d: number): void => {
    setCpTouched(true);
    setCheckpoints((prev) => {
      const j = i + d;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  };

  if (!canManage) {
    return (
      <Screen>
        <EmptyState message={STR.tripPlanNoAccess} />
      </Screen>
    );
  }

  return (
    <Screen scroll>
      {msg ? <Notice tone={msg.tone} message={msg.text} /> : null}

      <Card style={{ marginBottom: space(3) }}>
        <Field label={STR.tripPlanTitle} value={nameBn} onChangeText={setNameBn} placeholder={STR.tripPlanTitlePh} autoCapitalize="sentences" />
        <DateField label={STR.tripPlanDate} value={dateKey} onChange={setDateKey} />
        <Field label={STR.tripPlanPlace} value={placeBn} onChangeText={setPlaceBn} placeholder={STR.tripPlanPlacePh} autoCapitalize="sentences" />
        <View style={rowWrap}>
          <View style={{ flexGrow: 1, flexBasis: 120 }}>
            <Field label={STR.tripPlanDepart} value={departAt} onChangeText={setDepartAt} placeholder="08:30" />
          </View>
          <View style={{ flexGrow: 1, flexBasis: 120 }}>
            <Field label={STR.tripPlanReturn} value={returnAt} onChangeText={setReturnAt} placeholder="16:00" />
          </View>
        </View>
        {isEdit ? (
          <Select<string>
            label={STR.tripPlanStatus}
            value={status}
            options={[{ label: STR.tripStActive, value: "ACTIVE" }, { label: STR.tripStDone, value: "DONE" }]}
            onChange={setStatus}
          />
        ) : null}
      </Card>

      {!isEdit && allTrips.length > 0 ? (
        <Card style={{ marginBottom: space(3) }}>
          <Select<string>
            label={STR.tripPlanCopyFrom}
            value={copyFromTripId}
            options={[{ label: STR.tripPlanCopyFromNone, value: "" }, ...allTrips.map((t) => ({ label: `${t.nameBn} (${t.dateKey})`, value: t.id }))]}
            onChange={setCopyFromTripId}
            helper={STR.tripPlanCopyHint}
          />
        </Card>
      ) : null}

      {(
        <Card style={{ marginBottom: space(3) }}>
          <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.tripPlanCheckpoints}</Body>
          {checkpoints.length === 0 ? <Muted>{STR.tripNoCheckpoints}</Muted> : null}
          {checkpoints.map((cp, i) => (
            <View key={i} style={{ marginBottom: space(2) }}>
              <Field label={`${STR.tripPlanCheckpointLabel} ${bnNum(i + 1)}`} value={cp.labelBn} placeholder={STR.tripPlanCheckpointPh} autoCapitalize="sentences" onChangeText={(v) => patchCp(i, v)} />
              <View style={rowWrap}>
                {i > 0 ? <Button title={`${STR.tripPlanUp} ↑`} variant="ghost" style={small} onPress={() => moveCp(i, -1)} /> : null}
                {i < checkpoints.length - 1 ? <Button title={`${STR.tripPlanDown} ↓`} variant="ghost" style={small} onPress={() => moveCp(i, 1)} /> : null}
                <Button title={STR.tripPlanRemove} variant="ghost" style={small} onPress={() => { setCpTouched(true); setCheckpoints((prev) => prev.filter((_, k) => k !== i)); }} />
              </View>
            </View>
          ))}
          <Button title={STR.tripPlanAddCheckpoint} variant="secondary" onPress={() => { setCpTouched(true); setCheckpoints((prev) => [...prev, { key: "", labelBn: "" }]); }} />
        </Card>
      )}

      <View style={rowWrap}>
        <Button title={STR.tripPlanSave} loading={busy} onPress={save} />
        {isEdit ? <Button title={STR.tripPlanDelete} variant="danger" disabled={busy} onPress={() => setConfirmDelete(true)} /> : null}
      </View>

      <ConfirmSheet
        visible={confirmDelete}
        title={STR.tripPlanDelete}
        message={STR.tripPlanDeleteConfirm}
        confirmLabel={STR.tripPlanDelete}
        tone="danger"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => { void remove(); }}
      />
    </Screen>
  );
}
