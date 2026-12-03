/**
 * ExamSeatPlanScreen (EF-1, D-#1690) — "পরীক্ষার কক্ষ ও আসন": Office/Principal arrange who sits where
 * on each exam day. Day chips -> the day's rooms (a table grid, left and right of the aisle; a floor
 * circle for Nursery/KG) -> tap two seats to swap. Each room has an invigilator; each day has a boys'
 * and a girls' support teacher. A badge lists same-paper neighbours; the envelope table says how many
 * of each question paper go into each room's envelope. Publishing tells the invigilators and the
 * guardians of seated children. Opened from the exam hub with an `examId`.
 * 3 Dec 2026: every teacher (exam_routine:view) opens it READ-ONLY (published days, no editing, no
 * check comments) and can search a student by name/ID to see the room, table and seat.
 */
import React, { useState } from "react";
import { Pressable, RefreshControl, Switch, Text, View, useWindowDimensions } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import {
  ADD_EXAM_SEAT_PLAN_COMMENT,
  RENAME_EXAM_ROOM,
  RESOLVE_EXAM_SEAT_PLAN_COMMENT,
  EXAM_ENVELOPE_STATUS,
  EXAM_SEAT_PLAN,
  EXAM_SEAT_PLANS,
  EXAM_SEAT_SEARCH,
  EXAM_SEAT_STAFF,
  IMPORT_EXAM_SEAT_PLANS,
  PUBLISH_EXAM_SEAT_PLAN,
  SET_EXAM_ROOM_INVIGILATOR,
  SET_EXAM_SEAT_SUPPORT,
  SWAP_EXAM_SEATS,
  type SeatImportReportT,
  type SeatPlanT,
  type SeatRoomT,
  type SeatSearchHitT,
  type SeatT,
  type SeatTableT,
} from "../../graphql/examSeatPlan";
import { CURRENT_EXAM_ID_QUERY } from "../../graphql/operations";
import { Badge, Body, Button, Card, Chip, EmptyState, Field, H2, Muted, Notice, Screen, Select } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { useAuth } from "../../auth/AuthContext";
import { usePullRefresh } from "../../lib/useRefresh";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum, fullDateLabel } from "../../lib/labels";
import { space, typeScale, useColors } from "../../theme";
import type { ExamsStackParamList } from "../../navigation/types";
import { EnvelopeRoomOffice } from "./ExamEnvelopeParts";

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
  highlighted,
  onPress,
}: {
  seat: SeatT;
  selected: boolean;
  flagged: boolean;
  highlighted: boolean;
  onPress: () => void;
}): React.ReactElement {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      style={{
        borderWidth: selected || highlighted ? 2 : 1,
        borderColor: selected || highlighted ? colors.primary : flagged ? colors.warning : colors.border,
        backgroundColor: selected || highlighted ? colors.primaryContainer : flagged ? colors.warningContainer : colors.surface,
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
  highlightId,
  onSeat,
}: {
  room: SeatRoomT;
  table: SeatTableT;
  picked: Picked | null;
  flagged: Set<string>;
  highlightId: string | null;
  onSeat: (t: SeatTableT, i: number) => void;
}): React.ReactElement {
  const colors = useColors();
  const circle = room.layout === "CIRCLE";
  const seats = circle ? table.seats.slice(0, 1) : table.seats;
  const cells = seats.map((s, i) => (
    <View key={i} style={{ flex: 1, minWidth: 0 }}>
      <SeatCell
        seat={s}
        selected={!!picked && picked.roomNo === room.no && picked.t === table.t && picked.i === i}
        flagged={flagged.has(`${room.no}|${table.t}|${i}`)}
        highlighted={!!highlightId && s.studentId === highlightId}
        onPress={() => onSeat(table, i)}
      />
    </View>
  ));
  if (circle) {
    return (
      <View style={{ flex: 1, gap: space(1) }}>
        <Muted>{fill(STR.espTable, { n: bnNum(table.t) })}</Muted>
        {cells}
      </View>
    );
  }
  // A real bench: one thin box, the two students side by side.
  return (
    <View style={{ flex: 1, minWidth: 0, gap: space(1), borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: space(1) }}>
      <Muted>{fill(STR.espTable, { n: bnNum(table.t) })}</Muted>
      <View style={{ flexDirection: "row", gap: space(1) }}>{cells}</View>
    </View>
  );
}

function RoomGrid({
  room,
  picked,
  flagged,
  highlightId,
  onSeat,
}: {
  room: SeatRoomT;
  picked: Picked | null;
  flagged: Set<string>;
  highlightId: string | null;
  onSeat: (t: SeatTableT, i: number) => void;
}): React.ReactElement {
  const { width } = useWindowDimensions();
  if (room.layout === "CIRCLE") {
    return (
      <View style={{ gap: space(2) }}>
        {room.tables.map((t) => (
          <TableCard key={t.t} room={room} table={t} picked={picked} flagged={flagged} highlightId={highlightId} onSeat={onSeat} />
        ))}
      </View>
    );
  }
  const rows = [...new Set(room.tables.map((t) => t.row))].sort((a, b) => a - b);
  const narrow = width < 600;
  return (
    <View style={{ gap: space(3) }}>
      {rows.map((row) => {
        const ts = room.tables.filter((t) => t.row === row).sort((a, b) => (a.side === b.side ? a.t - b.t : a.side === "L" ? -1 : 1));
        return (
          <View key={row} style={{ flexDirection: narrow ? "column" : "row", gap: space(2) }}>
            {ts.map((t) => (
              <TableCard key={t.t} room={room} table={t} picked={picked} flagged={flagged} highlightId={highlightId} onSeat={onSeat} />
            ))}
          </View>
        );
      })}
    </View>
  );
}

/** Inline editor for a room's number and title (a placeholder room gets its real number). */
function RoomRenameEditor({
  room,
  saving,
  onSave,
  onCancel,
}: {
  room: SeatRoomT;
  saving: boolean;
  onSave: (newNo: number, title: string, allDays: boolean) => void;
  onCancel: () => void;
}): React.ReactElement {
  const [no, setNo] = useState(String(room.no));
  const [title, setTitle] = useState(room.title);
  const [allDays, setAllDays] = useState(true);
  const n = Number(no);
  const ok = Number.isInteger(n) && n >= 1 && title.trim().length > 0;
  return (
    <View style={{ gap: space(2), marginVertical: space(2) }}>
      <Field label={STR.espRenameNo} value={no} onChangeText={setNo} keyboardType="number-pad" />
      <Field label={STR.espRenameTitle} value={title} onChangeText={setTitle} autoCapitalize="sentences" />
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) }}>
        <Switch value={allDays} onValueChange={setAllDays} />
        <Body>{STR.espRenameAllDays}</Body>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
        <Button title={STR.espRenameSave} onPress={() => onSave(n, title, allDays)} loading={saving} disabled={!ok} />
        <Button title={STR.espRenameCancel} variant="ghost" onPress={onCancel} />
      </View>
    </View>
  );
}

const commentTime = (iso: string): string => {
  try {
    return new Date(iso).toLocaleString("bn-BD", { timeZone: "Asia/Dhaka", dateStyle: "short", timeStyle: "short" });
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
};

/** The check comments of one day, with a composer (optional room chip) and a resolve toggle. */
function CommentsCard({
  plan,
  sending,
  onSend,
  onResolve,
}: {
  plan: SeatPlanT;
  sending: boolean;
  onSend: (text: string, roomNo: number | null) => Promise<boolean>;
  onResolve: (commentId: string, resolved: boolean) => void;
}): React.ReactElement {
  const [text, setText] = useState("");
  const [forRoom, setForRoom] = useState<number | null>(null);
  const send = async () => {
    if (await onSend(text.trim(), forRoom)) {
      setText("");
      setForRoom(null);
    }
  };
  return (
    <Card>
      <H2>{STR.espCommentsTitle}</H2>
      {plan.comments.length === 0 ? <Muted>{STR.espCommentsNone}</Muted> : null}
      {plan.comments.map((c) => (
        <View key={c.id} style={{ gap: space(1), marginTop: space(2), opacity: c.resolved ? 0.6 : 1 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), alignItems: "center" }}>
            <Text style={{ ...typeScale.bodyStrong }}>{c.byName}</Text>
            <Muted>{commentTime(c.at)}</Muted>
            {c.roomNo ? <Badge text={fill(STR.espRoom, { n: bnNum(c.roomNo) })} tone="muted" /> : null}
          </View>
          <Body>{c.text}</Body>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), alignItems: "center" }}>
            {c.resolved ? <Muted>{fill(STR.espCommentResolved, { name: c.resolvedByName })}</Muted> : null}
            <Button
              title={c.resolved ? STR.espCommentReopen : STR.espCommentResolve}
              variant="ghost"
              onPress={() => onResolve(c.id, !c.resolved)}
            />
          </View>
        </View>
      ))}
      <View style={{ gap: space(2), marginTop: space(3) }}>
        <Muted>{STR.espCommentRoomLabel}</Muted>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
          <Chip label={STR.espCommentAllRooms} selected={forRoom === null} onPress={() => setForRoom(null)} />
          {plan.rooms.map((r) => (
            <Chip key={r.no} label={fill(STR.espRoom, { n: bnNum(r.no) })} selected={forRoom === r.no} onPress={() => setForRoom(r.no)} />
          ))}
        </View>
        <Field value={text} onChangeText={setText} multiline placeholder={STR.espCommentHint} autoCapitalize="sentences" />
        <Button title={STR.espCommentSend} onPress={send} loading={sending} disabled={!text.trim()} />
      </View>
    </Card>
  );
}

const sideLabel = (side: string): string => (side === "R" ? STR.espSideR : side === "C" ? STR.espSideC : STR.espSideL);

/** "ছাত্র/ছাত্রীর নাম বা আইডি" — which room and table does this child sit at (published days). */
function SeatSearchCard({
  examId,
  refreshKey,
  onOpen,
}: {
  examId: string;
  /** Bumped when the plan changes or the screen is pulled, so a result never shows an old seat. */
  refreshKey: number;
  onOpen: (planId: string, roomNo: number, studentId: string) => void;
}): React.ReactElement {
  const colors = useColors();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  React.useEffect(() => {
    const h = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(h);
  }, [text]);
  const active = q.length >= 2;
  const [res, reSearch] = useQuery({
    query: EXAM_SEAT_SEARCH,
    variables: { examId, q },
    pause: !active || !examId,
    requestPolicy: "cache-and-network",
  });
  React.useEffect(() => {
    if (refreshKey > 0 && active && examId) reSearch({ requestPolicy: "network-only" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);
  const hits: SeatSearchHitT[] = active ? res.data?.examSeatSearch ?? [] : [];
  return (
    <Card>
      <H2>{STR.espSearchTitle}</H2>
      <Field value={text} onChangeText={setText} placeholder={STR.espSearchHint} autoCapitalize="none" />
      {text.trim().length === 1 ? <Muted>{STR.espSearchMin}</Muted> : null}
      {active && res.error ? <Notice tone="danger" message={friendlyError(res.error)} /> : null}
      {active && !res.fetching && !res.error && hits.length === 0 ? <Muted>{STR.espSearchNone}</Muted> : null}
      {hits.map((h) => (
        <View key={h.studentId} style={{ gap: space(1), marginTop: space(3), borderTopWidth: 1, borderTopColor: colors.border, paddingTop: space(2) }}>
          <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary }}>{h.name}</Text>
          <Muted>
            {h.schoolId ? `${bnNum(h.schoolId)} · ` : ""}
            {fill(STR.espSearchClass, { cls: h.classLabelBn, sec: h.sectionLabelBn || "—" })}
          </Muted>
          {h.days.length === 0 ? <Muted>{STR.espSearchNoDays}</Muted> : null}
          {h.days.map((d) => (
            <View key={d.planId} style={{ gap: space(1), marginTop: space(1) }}>
              <Body>
                {fullDateLabel(d.dateKey)}
                {d.published ? "" : ` (${STR.espDraftBadge})`}
              </Body>
              <Muted>
                {d.roomTitle ? `${d.roomTitle} · ` : ""}
                {STR.espGuardianLine
                  .replace("{room}", bnNum(d.roomNo))
                  .replace("{table}", bnNum(d.tableNo))
                  .replace("{side}", sideLabel(d.tableSide))
                  .replace("{seat}", bnNum(d.seatNo))}
              </Muted>
              <View style={{ flexDirection: "row" }}>
                <Button title={STR.espSearchOpen} variant="ghost" onPress={() => onOpen(d.planId, d.roomNo, h.studentId)} />
              </View>
            </View>
          ))}
        </View>
      ))}
    </Card>
  );
}

function EnvelopeTable({ plan }: { plan: SeatPlanT }): React.ReactElement {
  const colors = useColors();
  // "খাম দিন": where each room envelope stands (given / accepted / scripts back / received).
  // Other people change this (the invigilator accepts / hands scripts in from their phone): always revalidate,
  // and re-read every 30 s while the screen is open so "খাতা গ্রহণ করলাম" appears without a restart.
  const [envQ, reenv] = useQuery({ query: EXAM_ENVELOPE_STATUS, variables: { seatPlanId: plan.id }, requestPolicy: "cache-and-network" });
  React.useEffect(() => {
    const t = setInterval(() => reenv({ requestPolicy: "network-only" }), 30000);
    return () => clearInterval(t);
  }, [reenv]);
  const statusOf = new Map((envQ.data?.examEnvelopeStatus ?? []).map((s) => [s.roomNo, s]));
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
            <View key={r.roomNo} style={{ borderBottomWidth: 1, borderBottomColor: colors.border, paddingBottom: space(2) }}>
            <View style={[rowStyle, { alignItems: "flex-start", borderBottomWidth: 0 }]}>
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
            {statusOf.get(r.roomNo) ? (
              <EnvelopeRoomOffice
                room={statusOf.get(r.roomNo)!}
                invigilatorName={plan.rooms.find((x) => x.no === r.roomNo)?.invigilatorName ?? ""}
                onChanged={() => reenv({ requestPolicy: "network-only" })}
              />
            ) : null}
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
  const { can } = useAuth();
  // Only Office/Principal edit; any other teacher (exam_routine:view) reads published days and searches.
  const canManage = can("exam_routine:manage");
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const paramExamId = route.params?.examId ?? null;
  const [curQ] = useQuery({ query: CURRENT_EXAM_ID_QUERY, pause: paramExamId !== null });
  const examId = paramExamId ?? curQ.data?.currentExamId ?? "";
  const [listQ, relist] = useQuery({ query: EXAM_SEAT_PLANS, variables: { examId }, pause: !examId });
  const plans = listQ.data?.examSeatPlans ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const planId = chosen && plans.some((p) => p.id === chosen) ? chosen : plans[0]?.id ?? null;
  const [planQ, replan] = useQuery({ query: EXAM_SEAT_PLAN, variables: { id: planId ?? "" }, pause: !planId });
  const [staffQ] = useQuery({ query: EXAM_SEAT_STAFF, pause: !canManage });
  const [, swap] = useMutation(SWAP_EXAM_SEATS);
  const [, setInv] = useMutation(SET_EXAM_ROOM_INVIGILATOR);
  const [, setSupport] = useMutation(SET_EXAM_SEAT_SUPPORT);
  const [publishing, publish] = useMutation(PUBLISH_EXAM_SEAT_PLAN);
  const [importing, importPlans] = useMutation(IMPORT_EXAM_SEAT_PLANS);
  const [renaming, renameRoom] = useMutation(RENAME_EXAM_ROOM);
  const [commenting, addComment] = useMutation(ADD_EXAM_SEAT_PLAN_COMMENT);
  const [, resolveComment] = useMutation(RESOLVE_EXAM_SEAT_PLAN_COMMENT);
  const [editingRoom, setEditingRoom] = useState(false);
  const [searchKey, setSearchKey] = useState(0);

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
    setSearchKey((k) => k + 1);
    setOverride(null);
    relist({ requestPolicy: "network-only" });
    if (planId) replan({ requestPolicy: "network-only" });
  }, [planId, relist, replan]);
  const refresh = usePullRefresh(listQ.fetching, refetch);

  const staff = (staffQ.data?.examSeatStaffCandidates ?? []).map((u) => ({ label: u.name, value: u.userId }));
  const room = plan?.rooms.find((r) => r.no === roomNo) ?? plan?.rooms[0] ?? null;
  const flagged = new Set<string>();
  // Same-paper neighbours are an office check; viewers have no legend for the amber.
  for (const f of canManage ? plan?.flags ?? [] : []) {
    flagged.add(`${f.roomNo}|${f.a.t}|${f.a.i}`);
    flagged.add(`${f.roomNo}|${f.b.t}|${f.b.i}`);
  }
  const fail = (err: { message: string } | undefined) =>
    setMsg({ tone: "danger", text: friendlyError(err as Parameters<typeof friendlyError>[0]) });

  const onSeat = async (table: SeatTableT, i: number) => {
    if (!canManage || !plan || !room) return;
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
    setSearchKey((k) => k + 1);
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
    setSearchKey((k) => k + 1);
    relist({ requestPolicy: "network-only" });
  };

  const onRename = async (newNo: number, title: string, allDays: boolean) => {
    if (!plan || !room) return;
    const r = await renameRoom({ planId: plan.id, roomNo: room.no, newNo, title, allDays });
    if (r.error) return fail(r.error);
    if (r.data) {
      setOverride(r.data.renameExamRoom);
      setRoomNo(newNo);
      setEditingRoom(false);
      setMsg(null);
    }
    relist({ requestPolicy: "network-only" });
    // Another day may have been renamed too: drop the cached copy of the plan.
    if (planId) replan({ requestPolicy: "network-only" });
  };

  const onSendComment = async (text: string, forRoom: number | null): Promise<boolean> => {
    if (!plan) return false;
    const r = await addComment({ planId: plan.id, text, roomNo: forRoom });
    if (r.error) {
      fail(r.error);
      return false;
    }
    if (r.data) setOverride(r.data.addExamSeatPlanComment);
    relist({ requestPolicy: "network-only" });
    return true;
  };

  const onResolveComment = async (commentId: string, resolved: boolean) => {
    if (!plan) return;
    const r = await resolveComment({ planId: plan.id, commentId, resolved });
    if (r.error) return fail(r.error);
    if (r.data) setOverride(r.data.resolveExamSeatPlanComment);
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

  const openFromSearch = (pid: string, rno: number, sid: string) => {
    setChosen(pid);
    setOverride(null);
    setRoomNo(rno);
    setPicked(null);
    setAsking(false);
    setEditingRoom(false);
    setHighlightId(sid);
  };

  if (!examId) {
    return (
      <Screen scroll>
        <EmptyState message={STR.espPickExam} />
      </Screen>
    );
  }

  return (
    <Screen scroll refreshControl={<RefreshControl refreshing={refresh.refreshing} onRefresh={refresh.onRefresh} />}>
      <QueryGate result={listQ} onRetry={refetch}>
        <View style={{ gap: space(3) }}>
          {msg ? <Notice tone={msg.tone} message={msg.text} /> : null}

          {!canManage ? <Muted>{STR.espReadOnly}</Muted> : null}

          <SeatSearchCard examId={examId} refreshKey={searchKey} onOpen={openFromSearch} />

          {plans.length === 0 ? <EmptyState message={STR.espNoPlans} /> : null}

          {canManage ? (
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
          ) : null}

          {plans.length > 0 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
              {plans.map((p) => (
                <Chip
                  key={p.id}
                  label={`${fullDateLabel(p.dateKey)}${p.published ? " ✓" : ""}${p.openCommentCount > 0 ? ` 💬${bnNum(p.openCommentCount)}` : ""}`}
                  selected={p.id === planId}
                  onPress={() => {
                    setChosen(p.id);
                    setHighlightId(null);
                    setOverride(null);
                    setRoomNo(null);
                    setPicked(null);
                    setAsking(false);
                    setEditingRoom(false);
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
                {canManage ? (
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
                ) : (
                  <View style={{ marginTop: space(2), gap: space(1) }}>
                    <Muted>
                      {STR.espSupportBoys}: {plan.supportBoysName || STR.espSupportNone}
                    </Muted>
                    <Muted>
                      {STR.espSupportGirls}: {plan.supportGirlsName || STR.espSupportNone}
                    </Muted>
                  </View>
                )}
                {!canManage ? null : asking ? (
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

              {canManage ? (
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
              ) : null}

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
                {plan.rooms.map((r) => (
                  <Chip
                    key={r.no}
                    label={fill(STR.espRoom, { n: bnNum(r.no) })}
                    selected={room?.no === r.no}
                    onPress={() => {
                      setRoomNo(r.no);
                      setPicked(null);
                      setEditingRoom(false);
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
                  {!canManage ? null : editingRoom ? (
                    <RoomRenameEditor key={room.no} room={room} saving={renaming.fetching} onSave={onRename} onCancel={() => setEditingRoom(false)} />
                  ) : (
                    <View style={{ flexDirection: "row", marginTop: space(1) }}>
                      <Button title={STR.espRenameBtn} variant="ghost" onPress={() => setEditingRoom(true)} />
                    </View>
                  )}
                  <View style={{ marginVertical: space(2) }}>
                    {canManage ? (
                      <Select
                        label={STR.espInvigilator}
                        value={room.invigilatorUserId || null}
                        options={staff}
                        placeholder={STR.espNoInvigilator}
                        searchable
                        onChange={onInvigilator}
                      />
                    ) : (
                      <Muted>
                        {STR.espInvigilator}: {room.invigilatorName || STR.espNoInvigilator}
                      </Muted>
                    )}
                  </View>
                  {canManage ? <Muted>{STR.espSwapHint}</Muted> : null}
                  {picked ? (
                    <View style={{ gap: space(2), marginVertical: space(2) }}>
                      <Notice tone="info" message={fill(STR.espPicked, { name: picked.name })} />
                      <Button title={STR.espCancelPick} variant="ghost" onPress={() => setPicked(null)} />
                    </View>
                  ) : null}
                  <View style={{ marginTop: space(2) }}>
                    <RoomGrid room={room} picked={picked} flagged={flagged} highlightId={highlightId} onSeat={onSeat} />
                  </View>
                </Card>
              ) : null}

              {canManage ? (
                <>
                  <CommentsCard key={plan.id} plan={plan} sending={commenting.fetching} onSend={onSendComment} onResolve={onResolveComment} />

                  <EnvelopeTable plan={plan} />
                </>
              ) : null}
            </>
          ) : null}
        </View>
      </QueryGate>
    </Screen>
  );
}
