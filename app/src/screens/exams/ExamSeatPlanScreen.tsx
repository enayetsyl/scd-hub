/**
 * ExamSeatPlanScreen (EF-1, D-#1690) — "পরীক্ষার কক্ষ ও আসন": Office/Principal arrange who sits where
 * on each exam day. Day chips -> the day's rooms (a table grid, left and right of the aisle; a floor
 * circle for Nursery/KG) -> tap two seats to swap. Each room has an invigilator; each day has a boys'
 * and a girls' support teacher. A badge lists same-paper neighbours; the envelope table says how many
 * of each question paper go into each room's envelope. Publishing tells the invigilators and the
 * guardians of seated children. Opened from the exam hub with an `examId`.
 */
import React, { useState } from "react";
import { Pressable, RefreshControl, Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import {
  EXAM_SEAT_PLAN,
  EXAM_SEAT_PLANS,
  EXAM_SEAT_STAFF,
  IMPORT_EXAM_SEAT_PLANS,
  PUBLISH_EXAM_SEAT_PLAN,
  SET_EXAM_ROOM_INVIGILATOR,
  SET_EXAM_SEAT_SUPPORT,
  SWAP_EXAM_SEATS,
  type SeatImportReportT,
  type SeatPlanT,
  type SeatRoomT,
  type SeatT,
  type SeatTableT,
} from "../../graphql/examSeatPlan";
import { Badge, Body, Button, Card, Chip, EmptyState, Field, H2, Muted, Notice, Screen, Select } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { usePullRefresh } from "../../lib/useRefresh";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum, fullDateLabel } from "../../lib/labels";
import { space, typeScale, useColors } from "../../theme";
import type { ExamsStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamSeatPlan">;

interface Picked {
  roomNo: number;
  t: number;
  i: number;
  name: string;
}

const fill = (s: string, vars: Record<string, string | number>) =>
  Object.entries(vars).reduce((acc, [k, v]) => acc.replace(`{${k}}`, String(v)), s);

const flagKindLabel = (k: string): string =>
  k === "SIDE" ? STR.espFlagSIDE : k === "FRONT_BACK" ? STR.espFlagFRONT_BACK : STR.espFlagAISLE;

function SeatCell({
  seat,
  selected,
  flagged,
  onPress,
}: {
  seat: SeatT;
  selected: boolean;
  flagged: boolean;
  onPress: () => void;
}): React.ReactElement {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      style={{
        borderWidth: selected ? 2 : 1,
        borderColor: selected ? colors.primary : flagged ? colors.warning : colors.border,
        backgroundColor: selected ? colors.primaryContainer : flagged ? colors.warningContainer : colors.surface,
        borderRadius: 8,
        padding: space(2),
        minHeight: 48,
      }}
    >
      {seat.studentId ? (
        <>
          <Text style={{ ...typeScale.secondary, color: colors.textPrimary }}>{seat.name}</Text>
          <Text style={{ ...typeScale.caption, color: colors.textSecondary }}>
            {seat.classLabelBn}
            {seat.schoolId ? ` · ${bnNum(seat.schoolId)}` : ""}
          </Text>
        </>
      ) : (
        <Text style={{ ...typeScale.caption, color: colors.textDisabled }}>{STR.espEmptySeat}</Text>
      )}
    </Pressable>
  );
}

function TableCard({
  room,
  table,
  picked,
  flagged,
  onSeat,
}: {
  room: SeatRoomT;
  table: SeatTableT;
  picked: Picked | null;
  flagged: Set<string>;
  onSeat: (t: SeatTableT, i: number) => void;
}): React.ReactElement {
  const seats = room.layout === "CIRCLE" ? table.seats.slice(0, 1) : table.seats;
  return (
    <View style={{ flex: 1, gap: space(1) }}>
      <Muted>{fill(STR.espTable, { n: bnNum(table.t) })}</Muted>
      {seats.map((s, i) => (
        <SeatCell
          key={i}
          seat={s}
          selected={!!picked && picked.roomNo === room.no && picked.t === table.t && picked.i === i}
          flagged={flagged.has(`${room.no}|${table.t}|${i}`)}
          onPress={() => onSeat(table, i)}
        />
      ))}
    </View>
  );
}

function RoomGrid({
  room,
  picked,
  flagged,
  onSeat,
}: {
  room: SeatRoomT;
  picked: Picked | null;
  flagged: Set<string>;
  onSeat: (t: SeatTableT, i: number) => void;
}): React.ReactElement {
  if (room.layout === "CIRCLE") {
    return (
      <View style={{ gap: space(2) }}>
        {room.tables.map((t) => (
          <TableCard key={t.t} room={room} table={t} picked={picked} flagged={flagged} onSeat={onSeat} />
        ))}
      </View>
    );
  }
  const rows = [...new Set(room.tables.map((t) => t.row))].sort((a, b) => a - b);
  return (
    <View style={{ gap: space(3) }}>
      {rows.map((row) => {
        const ts = room.tables.filter((t) => t.row === row).sort((a, b) => (a.side === b.side ? a.t - b.t : a.side === "L" ? -1 : 1));
        return (
          <View key={row} style={{ flexDirection: "row", gap: space(2) }}>
            {ts.map((t) => (
              <TableCard key={t.t} room={room} table={t} picked={picked} flagged={flagged} onSeat={onSeat} />
            ))}
          </View>
        );
      })}
    </View>
  );
}

function EnvelopeTable({ plan }: { plan: SeatPlanT }): React.ReactElement {
  const colors = useColors();
  const labels = plan.envelopes.labels;
  const cell = { ...typeScale.caption, color: colors.textPrimary, padding: space(1) } as const;
  const rowStyle = { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: colors.border } as const;
  return (
    <Card>
      <H2>{STR.espEnvelopeTitle}</H2>
      <Muted>{fill(STR.espEnvelopeCount, { n: bnNum(plan.envelopes.envelopeCount) })}</Muted>
      <View style={{ marginTop: space(2) }}>
        {plan.envelopes.rooms
          .filter((r) => r.total > 0)
          .map((r) => (
            <View key={r.roomNo} style={[rowStyle, { alignItems: "flex-start" }]}>
              <Text style={[cell, { flex: 1, fontFamily: typeScale.bodyStrong.fontFamily }]}>{fill(STR.espRoom, { n: bnNum(r.roomNo) })}</Text>
              <View style={{ flex: 3 }}>
                {r.counts.map((c) => (
                  <Text key={c.label} style={cell}>
                    {c.label}: {bnNum(c.count)}
                  </Text>
                ))}
              </View>
              <Text style={[cell, { flex: 1, textAlign: "right" }]}>
                {STR.espEnvelopeTotal}: {bnNum(r.total)}
              </Text>
            </View>
          ))}
        <View style={{ marginTop: space(2) }}>
          <Body style={{ ...typeScale.bodyStrong }}>{STR.espEnvelopeFooter}</Body>
          {labels.map((l) => (
            <Text key={l.label} style={cell}>
              {l.label}: {bnNum(l.count)}
            </Text>
          ))}
        </View>
      </View>
    </Card>
  );
}

export default function ExamSeatPlanScreen({ route }: Props): React.ReactElement {
  const { examId } = route.params;
  const [listQ, relist] = useQuery({ query: EXAM_SEAT_PLANS, variables: { examId } });
  const plans = listQ.data?.examSeatPlans ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const planId = chosen && plans.some((p) => p.id === chosen) ? chosen : plans[0]?.id ?? null;
  const [planQ, replan] = useQuery({ query: EXAM_SEAT_PLAN, variables: { id: planId ?? "" }, pause: !planId });
  const [staffQ] = useQuery({ query: EXAM_SEAT_STAFF });
  const [, swap] = useMutation(SWAP_EXAM_SEATS);
  const [, setInv] = useMutation(SET_EXAM_ROOM_INVIGILATOR);
  const [, setSupport] = useMutation(SET_EXAM_SEAT_SUPPORT);
  const [publishing, publish] = useMutation(PUBLISH_EXAM_SEAT_PLAN);
  const [importing, importPlans] = useMutation(IMPORT_EXAM_SEAT_PLANS);

  // Mutations return the whole updated plan; keep it so the grid redraws at once.
  const [override, setOverride] = useState<SeatPlanT | null>(null);
  const plan: SeatPlanT | null = override && override.id === planId ? override : planQ.data?.examSeatPlan ?? null;
  const [roomNo, setRoomNo] = useState<number | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "danger" | "warn"; text: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [json, setJson] = useState("");
  const [report, setReport] = useState<SeatImportReportT | null>(null);

  const refetch = React.useCallback(() => {
    setOverride(null);
    relist({ requestPolicy: "network-only" });
    if (planId) replan({ requestPolicy: "network-only" });
  }, [planId, relist, replan]);
  const refresh = usePullRefresh(listQ.fetching, refetch);

  const staff = (staffQ.data?.examSeatStaffCandidates ?? []).map((u) => ({ label: u.name, value: u.userId }));
  const room = plan?.rooms.find((r) => r.no === roomNo) ?? plan?.rooms[0] ?? null;
  const flagged = new Set<string>();
  for (const f of plan?.flags ?? []) {
    flagged.add(`${f.roomNo}|${f.a.t}|${f.a.i}`);
    flagged.add(`${f.roomNo}|${f.b.t}|${f.b.i}`);
  }
  const fail = (err: { message: string } | undefined) =>
    setMsg({ tone: "danger", text: friendlyError(err as Parameters<typeof friendlyError>[0]) });

  const onSeat = async (table: SeatTableT, i: number) => {
    if (!plan || !room) return;
    const seat = table.seats[i];
    if (!picked) {
      setPicked({ roomNo: room.no, t: table.t, i, name: seat?.name || STR.espEmptySeat });
      setMsg(null);
      return;
    }
    if (picked.roomNo === room.no && picked.t === table.t && picked.i === i) {
      setPicked(null);
      return;
    }
    const r = await swap({ planId: plan.id, a: { roomNo: picked.roomNo, t: picked.t, i: picked.i }, b: { roomNo: room.no, t: table.t, i } });
    setPicked(null);
    if (r.error) return fail(r.error);
    if (r.data) setOverride(r.data.swapExamSeats);
    relist({ requestPolicy: "network-only" });
  };

  const onInvigilator = async (userId: string) => {
    if (!plan || !room) return;
    const r = await setInv({ planId: plan.id, roomNo: room.no, userId });
    if (r.error) return fail(r.error);
    if (r.data) setOverride(r.data.setExamRoomInvigilator);
    relist({ requestPolicy: "network-only" });
  };

  const onSupport = async (which: "boys" | "girls", userId: string) => {
    if (!plan) return;
    const r = await setSupport({
      planId: plan.id,
      boysUserId: which === "boys" ? userId : plan.supportBoysUserId || null,
      girlsUserId: which === "girls" ? userId : plan.supportGirlsUserId || null,
    });
    if (r.error) return fail(r.error);
    if (r.data) setOverride(r.data.setExamSeatSupport);
  };

  const onPublish = async (value: boolean) => {
    if (!plan) return;
    setAsking(false);
    const r = await publish({ planId: plan.id, publish: value });
    if (r.error) return fail(r.error);
    if (r.data) setOverride(r.data.publishExamSeatPlan);
    relist({ requestPolicy: "network-only" });
  };

  const onImport = async () => {
    const r = await importPlans({ examId, json });
    if (r.error) return fail(r.error);
    if (r.data) {
      setReport(r.data.importExamSeatPlans);
      setJson("");
      setOverride(null);
      relist({ requestPolicy: "network-only" });
      if (planId) replan({ requestPolicy: "network-only" });
    }
  };

  return (
    <Screen scroll refreshControl={<RefreshControl refreshing={refresh.refreshing} onRefresh={refresh.onRefresh} />}>
      <QueryGate result={listQ} onRetry={refetch}>
        <View style={{ gap: space(3) }}>
          {msg ? <Notice tone={msg.tone} message={msg.text} /> : null}

          {plans.length === 0 ? <EmptyState message={STR.espNoPlans} /> : null}

          <Card>
            <Pressable onPress={() => setShowImport((v) => !v)}>
              <Body style={{ ...typeScale.bodyStrong }}>{STR.espImportTitle}</Body>
            </Pressable>
            {showImport ? (
              <View style={{ gap: space(2), marginTop: space(2) }}>
                <Muted>{STR.espImportHint}</Muted>
                <Field value={json} onChangeText={setJson} multiline placeholder="[ { ... } ]" />
                <Button title={STR.espImportBtn} onPress={onImport} loading={importing.fetching} disabled={!json.trim()} />
              </View>
            ) : null}
            {report ? (
              <View style={{ gap: space(1), marginTop: space(2) }}>
                <Notice tone="ok" message={fill(STR.espImportDone, { created: bnNum(report.created), updated: bnNum(report.updated) })} />
                {report.skippedPublished.length > 0 ? (
                  <Notice tone="warn" message={fill(STR.espImportSkipped, { days: report.skippedPublished.join(", ") })} />
                ) : null}
                {report.unmatchedStaff.length > 0 ? (
                  <Notice tone="warn" message={fill(STR.espImportStaff, { names: report.unmatchedStaff.join(", ") })} />
                ) : null}
                {report.unmatchedSeats.length > 0 ? (
                  <>
                    <Muted>{fill(STR.espImportUnmatched, { n: bnNum(report.unmatchedSeats.length) })}</Muted>
                    {report.unmatchedSeats.map((u, k) => (
                      <Muted key={k}>
                        {u.dateKey} · {fill(STR.espRoom, { n: bnNum(u.roomNo) })} · {u.name} ({u.cls}) — {u.reason}
                      </Muted>
                    ))}
                  </>
                ) : null}
              </View>
            ) : null}
          </Card>

          {plans.length > 0 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
              {plans.map((p) => (
                <Chip
                  key={p.id}
                  label={`${fullDateLabel(p.dateKey)}${p.published ? " ✓" : ""}`}
                  selected={p.id === planId}
                  onPress={() => {
                    setChosen(p.id);
                    setOverride(null);
                    setRoomNo(null);
                    setPicked(null);
                    setAsking(false);
                  }}
                />
              ))}
            </View>
          ) : null}

          {plan ? (
            <>
              <Card>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), alignItems: "center" }}>
                  <Badge text={plan.published ? STR.espPublishedBadge : STR.espDraftBadge} tone={plan.published ? "ok" : "muted"} />
                  <Muted>
                    {fill(STR.espDayMeta, {
                      rooms: bnNum(plan.rooms.length),
                      students: bnNum(plan.rooms.reduce((n, r) => n + r.studentCount, 0)),
                    })}
                  </Muted>
                </View>
                <View style={{ marginTop: space(3), gap: space(2) }}>
                  <Select
                    label={STR.espSupportBoys}
                    value={plan.supportBoysUserId || null}
                    options={staff}
                    placeholder={STR.espSupportNone}
                    searchable
                    onChange={(v) => onSupport("boys", v)}
                  />
                  <Select
                    label={STR.espSupportGirls}
                    value={plan.supportGirlsUserId || null}
                    options={staff}
                    placeholder={STR.espSupportNone}
                    searchable
                    onChange={(v) => onSupport("girls", v)}
                  />
                </View>
                {asking ? (
                  <View style={{ gap: space(2), marginTop: space(3) }}>
                    <Notice tone="warn" message={STR.espPublishAsk} />
                    <Button title={STR.espPublishYes} onPress={() => onPublish(true)} loading={publishing.fetching} />
                    <Button title={STR.espPublishNo} variant="secondary" onPress={() => setAsking(false)} />
                  </View>
                ) : (
                  <View style={{ marginTop: space(3) }}>
                    {plan.published ? (
                      <Button title={STR.espUnpublish} variant="secondary" onPress={() => onPublish(false)} loading={publishing.fetching} />
                    ) : (
                      <Button title={STR.espPublish} onPress={() => setAsking(true)} />
                    )}
                  </View>
                )}
              </Card>

              <Card>
                <Body style={{ ...typeScale.bodyStrong }}>{fill(STR.espFlagsTitle, { n: bnNum(plan.flags.length) })}</Body>
                {plan.flags.length === 0 ? (
                  <Muted>{STR.espNoFlags}</Muted>
                ) : (
                  plan.flags.map((f, k) => (
                    <Muted key={k}>
                      {fill(STR.espRoom, { n: bnNum(f.roomNo) })} · {flagKindLabel(f.kind)} · {f.a.name} / {f.b.name} ({f.label})
                    </Muted>
                  ))
                )}
              </Card>

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
                {plan.rooms.map((r) => (
                  <Chip
                    key={r.no}
                    label={fill(STR.espRoom, { n: bnNum(r.no) })}
                    selected={room?.no === r.no}
                    onPress={() => {
                      setRoomNo(r.no);
                      setPicked(null);
                    }}
                  />
                ))}
              </View>

              {room ? (
                <Card>
                  <Body style={{ ...typeScale.bodyStrong }}>
                    {fill(STR.espRoom, { n: bnNum(room.no) })}
                    {room.title ? ` — ${room.title}` : ""}
                  </Body>
                  <View style={{ marginVertical: space(2) }}>
                    <Select
                      label={STR.espInvigilator}
                      value={room.invigilatorUserId || null}
                      options={staff}
                      placeholder={STR.espNoInvigilator}
                      searchable
                      onChange={onInvigilator}
                    />
                  </View>
                  <Muted>{STR.espSwapHint}</Muted>
                  {picked ? (
                    <View style={{ gap: space(2), marginVertical: space(2) }}>
                      <Notice tone="info" message={fill(STR.espPicked, { name: picked.name })} />
                      <Button title={STR.espCancelPick} variant="ghost" onPress={() => setPicked(null)} />
                    </View>
                  ) : null}
                  <View style={{ marginTop: space(2) }}>
                    <RoomGrid room={room} picked={picked} flagged={flagged} onSeat={onSeat} />
                  </View>
                </Card>
              ) : null}

              <EnvelopeTable plan={plan} />
            </>
          ) : null}
        </View>
      </QueryGate>
    </Screen>
  );
}
