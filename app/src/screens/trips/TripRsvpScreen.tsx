/**
 * TripRsvpScreen (picnic planner) — "কে আসছে": link a per-child pop-up, read the answers, add the children
 * who said yes to the trip. Route: TripRsvp { tripId, title } — needs trip:manage AND popup_notice:view.
 * After every write the RSVP data and TRIP_QUERY (the people list) are refetched network-only.
 */
import React, { useMemo, useState } from "react";
import { RefreshControl, View } from "react-native";
import type { ViewStyle } from "react-native";
import { CombinedError, useMutation, useQuery } from "urql";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  TRIP_POPUP_OPTIONS_QUERY,
  TRIP_RSVP_QUERY,
  LINK_TRIP_POPUP_MUTATION,
  ADD_TRIP_STUDENTS_FROM_RSVP_MUTATION,
} from "../../graphql/tripRsvp";
import { TRIP_QUERY } from "../../graphql/trips";
import { Badge, Body, Button, Card, Chip, ChipRow, EmptyState, Muted, Notice, Screen, Select } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { useAuth } from "../../auth/AuthContext";
import { usePullRefresh } from "../../lib/useRefresh";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum } from "../../lib/labels";
import type { TripStackParamList } from "../../navigation/types";
import { space, useColors } from "../../theme";

type Props = NativeStackScreenProps<TripStackParamList, "TripRsvp">;
type Msg = { tone: "ok" | "danger"; text: string };

const rowWrap: ViewStyle = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(1) };
const ALL = "__all";
const NO_ANSWER = "__none";
const NO_APP = "__noapp";

export default function TripRsvpScreen({ route }: Props): React.ReactElement {
  const { tripId } = route.params;
  const colors = useColors();
  const { can } = useAuth();
  const allowed = can("trip:manage") && can("popup_notice:view");

  const [optionsQ] = useQuery({ query: TRIP_POPUP_OPTIONS_QUERY, pause: !allowed, requestPolicy: "cache-and-network" });
  const [rsvpQ, refetchRsvp] = useQuery({ query: TRIP_RSVP_QUERY, variables: { tripId }, pause: !allowed, requestPolicy: "cache-and-network" });
  // The trip's people change when children are added — keep the same document fresh for day mode.
  const [tripQ, refetchTrip] = useQuery({ query: TRIP_QUERY, variables: { id: tripId }, pause: !allowed, requestPolicy: "cache-and-network" });

  const reload = (): void => {
    refetchRsvp({ requestPolicy: "network-only" });
    refetchTrip({ requestPolicy: "network-only" });
  };
  const { refreshing, onRefresh } = usePullRefresh(rsvpQ.fetching || tripQ.fetching, reload);

  const [, linkPopup] = useMutation(LINK_TRIP_POPUP_MUTATION);
  const [, addStudents] = useMutation(ADD_TRIP_STUDENTS_FROM_RSVP_MUTATION);

  const [pickPopup, setPickPopup] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>(ALL);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg | null>(null);

  const options = optionsQ.data?.tripPopupOptions ?? [];
  const rsvp = rsvpQ.data?.tripRsvp ?? null;

  const run = async (fn: () => Promise<{ error?: CombinedError | undefined }>, ok: string): Promise<boolean> => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fn();
      if (res.error) { setMsg({ tone: "danger", text: friendlyError(res.error) }); return false; }
      setMsg({ tone: "ok", text: ok });
      reload();
      return true;
    } catch (e) {
      setMsg({ tone: "danger", text: e instanceof Error ? e.message : String(e) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const link = async (): Promise<void> => {
    if (!pickPopup) return;
    const ok = await run(() => linkPopup({ tripId, popupNoticeId: pickPopup }), STR.tripELinked);
    if (ok) { setPickPopup(null); setPicked([]); setFilter(ALL); }
  };
  const unlink = async (): Promise<void> => {
    const ok = await run(() => linkPopup({ tripId, popupNoticeId: null }), STR.tripEUnlinked);
    if (ok) { setPicked([]); setFilter(ALL); }
  };
  const addPicked = async (): Promise<void> => {
    if (picked.length === 0) return;
    const n = { count: 0 };
    const ok = await run(async () => {
      const res = await addStudents({ tripId, choiceIds: picked });
      n.count = res.data?.addTripStudentsFromRsvp?.length ?? 0;
      return res;
    }, STR.tripEAddedDone);
    if (ok) {
      setMsg({ tone: "ok", text: STR.tripEAdded.replace("{n}", bnNum(n.count)) });
      setPicked([]);
    }
  };

  const children = useMemo(() => {
    if (!rsvp) return [];
    return rsvp.children.filter((c) => {
      if (filter === ALL) return true;
      if (filter === NO_ANSWER) return !c.choiceId;
      if (filter === NO_APP) return !c.reachable;
      return c.choiceId === filter;
    });
  }, [rsvp, filter]);

  if (!allowed) {
    return (
      <Screen>
        <EmptyState message={STR.tripPlanNoAccess} />
      </Screen>
    );
  }

  return (
    <Screen scroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      <QueryGate results={[optionsQ, rsvpQ]} onRetry={reload} loaderLabel={STR.loading}>
        <View>
          {msg ? <Notice tone={msg.tone} message={msg.text} /> : null}

          <Card style={{ marginBottom: space(3) }}>
            <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.tripERsvpPopupTitle}</Body>
            {rsvp ? (
              <View>
                <Muted style={{ marginBottom: space(2) }}>{STR.tripELinkedTo.replace("{title}", rsvp.titleBn)}</Muted>
                <View style={rowWrap}>
                  <Button title={STR.tripEUnlink} variant="secondary" disabled={busy} onPress={unlink} />
                </View>
              </View>
            ) : (
              <View>
                <Muted style={{ marginBottom: space(2) }}>{STR.tripENotLinked}</Muted>
                {options.length === 0 ? <Muted>{STR.tripENoPopups}</Muted> : null}
                <Select<string>
                  label={STR.tripESelectPopup}
                  value={pickPopup}
                  options={options.map((o) => ({ label: o.titleBn, value: o.id, hint: o.createdDateKey }))}
                  onChange={setPickPopup}
                  placeholder={STR.tripESelectPopup}
                  searchable
                />
                <View style={rowWrap}>
                  <Button title={STR.tripELink} loading={busy} disabled={!pickPopup} onPress={link} />
                </View>
              </View>
            )}
          </Card>

          {rsvp ? (
            <View>
              <Card style={{ marginBottom: space(3) }}>
                <Body style={{ fontWeight: "700", marginBottom: space(1) }}>{STR.tripEChoices}</Body>
                <Muted style={{ marginBottom: space(2) }}>
                  {STR.tripEAnswered.replace("{answered}", bnNum(rsvp.childAnswered)).replace("{total}", bnNum(rsvp.childTotal))}
                </Muted>
                <Muted style={{ marginBottom: space(1) }}>{STR.tripEPickToAdd}</Muted>
                <ChipRow>
                  {rsvp.choices.map((ch) => (
                    <Chip
                      key={ch.choiceId}
                      label={`${picked.includes(ch.choiceId) ? "✓ " : ""}${ch.labelBn} ${bnNum(ch.count)}`}
                      selected={picked.includes(ch.choiceId)}
                      onPress={() => setPicked(picked.includes(ch.choiceId) ? picked.filter((x) => x !== ch.choiceId) : [...picked, ch.choiceId])}
                    />
                  ))}
                </ChipRow>
                <View style={[rowWrap, { marginTop: space(2) }]}>
                  <Button title={STR.tripEAddSelected} loading={busy} disabled={picked.length === 0} onPress={addPicked} />
                </View>
              </Card>

              <Card>
                <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.tripEChildren.replace("{n}", bnNum(children.length))}</Body>
                <ChipRow>
                  <Chip label={STR.tripEFilterAll} selected={filter === ALL} onPress={() => setFilter(ALL)} />
                  {rsvp.choices.map((ch) => (
                    <Chip key={ch.choiceId} label={ch.labelBn} selected={filter === ch.choiceId} onPress={() => setFilter(ch.choiceId)} />
                  ))}
                  <Chip label={STR.tripENoAnswer} selected={filter === NO_ANSWER} onPress={() => setFilter(NO_ANSWER)} />
                  <Chip label={STR.tripENoApp} selected={filter === NO_APP} onPress={() => setFilter(NO_APP)} />
                </ChipRow>
                {children.length === 0 ? <Muted>{STR.tripENoChildren}</Muted> : null}
                {children.map((c) => (
                  <View key={c.studentId} style={{ paddingVertical: space(2), borderBottomWidth: 1, borderBottomColor: colors.border }}>
                    <Body style={{ fontWeight: "700" }}>{c.nameBn}</Body>
                    <View style={rowWrap}>
                      {c.classLabelBn ? <Badge text={c.classLabelBn} tone="muted" /> : null}
                      <Badge text={c.choiceId ? c.choiceLabelBn : STR.tripENoAnswer} tone={c.choiceId ? "info" : "warn"} />
                      {!c.reachable ? <Badge text={STR.tripENoApp} tone="muted" /> : null}
                      {c.onTrip ? <Badge text={`✓ ${STR.tripEOnTrip}`} tone="ok" /> : null}
                    </View>
                  </View>
                ))}
              </Card>
            </View>
          ) : null}
        </View>
      </QueryGate>
    </Screen>
  );
}
