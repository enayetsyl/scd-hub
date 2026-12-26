/**
 * TripProgramScreen (picnic planner phase P2) — the PROGRAM of one trip, five tabs:
 * 1. সময়সূচি — the time schedule. 2. দায়িত্ব — duties (my duties highlighted).
 * 3. খেলা — the rotation table (rounds x game teams) + "নিজে থেকে সাজান". 4. সরঞ্জাম — equipment, packed ticks, flow.
 * 5. খেলার তালিকা — the school-wide game library.
 * Everyone with trip:view reads; edit controls show only when program.canManage.
 * Every set* mutation replaces a whole list, so each tab edits a local draft and saves it in one go;
 * after every write the program is refetched (network-only).
 */
import React, { useState } from "react";
import { Linking, RefreshControl, ScrollView, Text, View } from "react-native";
import type { ViewStyle } from "react-native";
import { CombinedError, useMutation, useQuery } from "urql";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  TRIP_PROGRAM_QUERY,
  TRIP_GAMES_QUERY,
  TRIP_CANDIDATE_STAFF_QUERY,
  UPSERT_TRIP_GAME,
  SET_TRIP_SCHEDULE,
  SET_TRIP_DUTIES,
  SET_TRIP_ROUNDS,
  AUTO_TRIP_ROTATION,
  SET_TRIP_EQUIPMENT,
  BUILD_TRIP_EQUIPMENT_FROM_GAMES,
  SET_TRIP_EQUIPMENT_PACKED,
  type TripProgramT,
  type TripGameT,
} from "../../graphql/tripProgram";
import { Badge, Body, Button, Card, Chip, ChipRow, EmptyState, Field, Muted, Notice, Screen, Select } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { usePullRefresh } from "../../lib/useRefresh";
import { friendlyError } from "../../lib/errors";
import { splitTextLinks } from "../../lib/textLinks";
import { useToast } from "../../state/ToastContext";
import { STR, bnNum } from "../../lib/labels";
import type { TripStackParamList } from "../../navigation/types";
import { space, typeScale, useColors } from "../../theme";

type Props = NativeStackScreenProps<TripStackParamList, "TripProgram">;
type Msg = { tone: "ok" | "danger"; text: string };
type Run = (fn: () => Promise<{ error?: CombinedError | undefined }>, ok?: string) => Promise<boolean>;

const TABS = ["schedule", "duties", "games", "equipment", "library"] as const;
type TabKey = (typeof TABS)[number];

const tabLabel = (t: TabKey): string => {
  switch (t) {
    case "schedule": return STR.tripProgTabSchedule;
    case "duties": return STR.tripProgTabDuties;
    case "games": return STR.tripProgTabGames;
    case "equipment": return STR.tripProgTabEquipment;
    case "library": return STR.tripProgTabLibrary;
  }
};

const KINDS = ["REUSABLE", "CONSUMABLE", "OTHER"] as const;
const kindLabel = (k: string): string =>
  k === "REUSABLE" ? STR.tripProgKindReusable : k === "CONSUMABLE" ? STR.tripProgKindConsumable : STR.tripProgKindOther;

const small: ViewStyle = { minHeight: 36, paddingHorizontal: space(2) };
const rowWrap: ViewStyle = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(1) };

const toInt = (s: string, fallback: number): number => {
  const n = parseInt(s.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

function moveItem<T>(arr: T[], i: number, d: number): T[] {
  const j = i + d;
  if (j < 0 || j >= arr.length) return arr;
  const next = [...arr];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}
const patchAt = <T,>(arr: T[], i: number, p: Partial<T>): T[] => arr.map((x, k) => (k === i ? { ...x, ...p } : x));

/** ↑ ↓ and remove for one draft row. */
function RowTools({ i, n, onMove, onRemove }: { i: number; n: number; onMove: (d: number) => void; onRemove: () => void }): React.ReactElement {
  return (
    <View style={rowWrap}>
      {i > 0 ? <Button title={`${STR.tripProgUp} ↑`} variant="ghost" style={small} onPress={() => onMove(-1)} /> : null}
      {i < n - 1 ? <Button title={`${STR.tripProgDown} ↓`} variant="ghost" style={small} onPress={() => onMove(1)} /> : null}
      <Button title={STR.tripProgDelete} variant="ghost" style={small} onPress={onRemove} />
    </View>
  );
}

function SaveBar({ busy, onSave, onCancel }: { busy: boolean; onSave: () => void; onCancel: () => void }): React.ReactElement {
  return (
    <View style={[rowWrap, { marginTop: space(2) }]}>
      <Button title={STR.tripProgSave} loading={busy} onPress={onSave} />
      <Button title={STR.tripProgCancel} variant="secondary" disabled={busy} onPress={onCancel} />
    </View>
  );
}

function SectionHead({ text }: { text: string }): React.ReactElement {
  const colors = useColors();
  return <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary, marginBottom: space(2) }}>{text}</Text>;
}

// ========== 1. Schedule ==========

type ScheduleDraft = { startAt: string; endAt: string; titleBn: string; whoBn: string };

function ScheduleTab({ tripId, prog, run, busy }: { tripId: string; prog: TripProgramT; run: Run; busy: boolean }): React.ReactElement {
  const [, setSchedule] = useMutation(SET_TRIP_SCHEDULE);
  const [draft, setDraft] = useState<ScheduleDraft[] | null>(null);
  const start = (): void => setDraft(prog.schedule.map((s) => ({ startAt: s.startAt, endAt: s.endAt ?? "", titleBn: s.titleBn, whoBn: s.whoBn ?? "" })));
  const save = async (): Promise<void> => {
    if (!draft) return;
    const ok = await run(
      () => setSchedule({ tripId, startAts: draft.map((r) => r.startAt), endAts: draft.map((r) => r.endAt), titleBns: draft.map((r) => r.titleBn), whoBns: draft.map((r) => r.whoBn) }),
      STR.tripProgScheduleSaved,
    );
    if (ok) setDraft(null);
  };

  if (draft) {
    return (
      <View style={{ gap: space(2) }}>
        {draft.map((r, i) => (
          <Card key={i}>
            <View style={rowWrap}>
              <View style={{ flexGrow: 1, flexBasis: 120 }}>
                <Field label={STR.tripProgStartAt} value={r.startAt} placeholder="10:30" onChangeText={(v) => setDraft(patchAt(draft, i, { startAt: v }))} />
              </View>
              <View style={{ flexGrow: 1, flexBasis: 120 }}>
                <Field label={STR.tripProgEndAt} value={r.endAt} placeholder="11:00" onChangeText={(v) => setDraft(patchAt(draft, i, { endAt: v }))} />
              </View>
            </View>
            <Field label={STR.tripProgTitle} value={r.titleBn} placeholder={STR.tripProgTitlePlaceholder} autoCapitalize="sentences" onChangeText={(v) => setDraft(patchAt(draft, i, { titleBn: v }))} />
            <Field label={STR.tripProgWhoLabel} value={r.whoBn} placeholder={STR.tripProgWhoPlaceholder} autoCapitalize="sentences" onChangeText={(v) => setDraft(patchAt(draft, i, { whoBn: v }))} />
            <RowTools i={i} n={draft.length} onMove={(d) => setDraft(moveItem(draft, i, d))} onRemove={() => setDraft(draft.filter((_, k) => k !== i))} />
          </Card>
        ))}
        <Button title={STR.tripProgAddSchedule} variant="secondary" onPress={() => setDraft([...draft, { startAt: "", endAt: "", titleBn: "", whoBn: "" }])} />
        <SaveBar busy={busy} onSave={save} onCancel={() => setDraft(null)} />
      </View>
    );
  }

  return (
    <View style={{ gap: space(2) }}>
      {prog.canManage ? <Button title={STR.tripProgEditSchedule} variant="secondary" onPress={start} /> : null}
      {prog.schedule.length === 0 ? <EmptyState message={STR.tripProgNoSchedule} /> : null}
      {prog.schedule.map((s) => (
        <Card key={s.id}>
          <Body style={{ fontWeight: "700" }}>{s.titleBn}</Body>
          <Muted>{s.endAt ? STR.tripProgTimeRange.replace("{start}", s.startAt).replace("{end}", s.endAt) : s.startAt}</Muted>
          {s.whoBn ? <Muted>{STR.tripProgWho.replace("{who}", s.whoBn)}</Muted> : null}
        </Card>
      ))}
    </View>
  );
}

// ========== 2. Duties ==========

type DutyDraft = { titleBn: string; staffIds: string[]; noteBn: string };

function DutiesTab({ tripId, prog, run, busy }: { tripId: string; prog: TripProgramT; run: Run; busy: boolean }): React.ReactElement {
  const colors = useColors();
  const [, setDuties] = useMutation(SET_TRIP_DUTIES);
  const [draft, setDraft] = useState<DutyDraft[] | null>(null);
  // Candidate staff: trip:manage only, and only while the editor is open.
  const [cand] = useQuery({ query: TRIP_CANDIDATE_STAFF_QUERY, variables: { tripId }, pause: !(prog.canManage && draft !== null) });
  const candidates = cand.data?.tripCandidateStaff ?? [];

  // id -> name for staff already on a duty (so a staff member missing from the candidates still shows).
  const known = new Map<string, string>();
  for (const d of prog.duties) d.staffIds.forEach((id, k) => known.set(id, d.staffNames[k] ?? id));
  for (const c of candidates) known.set(c.userId, c.name);
  const staffOptions = (selected: string[]): { id: string; name: string }[] => {
    const list = candidates.map((c) => ({ id: c.userId, name: c.name }));
    for (const id of selected) if (!list.some((x) => x.id === id)) list.push({ id, name: known.get(id) ?? id });
    return list;
  };

  const start = (): void => setDraft(prog.duties.map((d) => ({ titleBn: d.titleBn, staffIds: [...d.staffIds], noteBn: d.noteBn ?? "" })));
  const save = async (): Promise<void> => {
    if (!draft) return;
    const ok = await run(
      () => setDuties({ tripId, titleBns: draft.map((r) => r.titleBn), staffIdsCsv: draft.map((r) => r.staffIds.join(",")), noteBns: draft.map((r) => r.noteBn) }),
      STR.tripProgDutiesSaved,
    );
    if (ok) setDraft(null);
  };
  const toggleStaff = (i: number, id: string): void => {
    if (!draft) return;
    const cur = draft[i].staffIds;
    setDraft(patchAt(draft, i, { staffIds: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] }));
  };

  if (draft) {
    return (
      <View style={{ gap: space(2) }}>
        {draft.map((r, i) => (
          <Card key={i}>
            <Field label={STR.tripProgDutyTitle} value={r.titleBn} placeholder={STR.tripProgDutyTitlePlaceholder} autoCapitalize="sentences" onChangeText={(v) => setDraft(patchAt(draft, i, { titleBn: v }))} />
            <Muted style={{ marginBottom: space(1) }}>{STR.tripProgPickStaff}</Muted>
            {cand.fetching && candidates.length === 0 ? <Muted>{STR.loading}</Muted> : null}
            <ChipRow>
              {staffOptions(r.staffIds).map((s) => (
                <Chip key={s.id} label={s.name} selected={r.staffIds.includes(s.id)} onPress={() => toggleStaff(i, s.id)} />
              ))}
            </ChipRow>
            <Field label={STR.tripProgNote} value={r.noteBn} placeholder={STR.tripProgNotePlaceholder} autoCapitalize="sentences" onChangeText={(v) => setDraft(patchAt(draft, i, { noteBn: v }))} />
            <RowTools i={i} n={draft.length} onMove={(d) => setDraft(moveItem(draft, i, d))} onRemove={() => setDraft(draft.filter((_, k) => k !== i))} />
          </Card>
        ))}
        <Button title={STR.tripProgAddDuty} variant="secondary" onPress={() => setDraft([...draft, { titleBn: "", staffIds: [], noteBn: "" }])} />
        <SaveBar busy={busy} onSave={save} onCancel={() => setDraft(null)} />
      </View>
    );
  }

  return (
    <View style={{ gap: space(2) }}>
      {prog.canManage ? <Button title={STR.tripProgEditDuty} variant="secondary" onPress={start} /> : null}
      {prog.duties.length === 0 ? <EmptyState message={STR.tripProgNoDuties} /> : null}
      {prog.duties.map((d) => {
        const mine = prog.myDutyIds.includes(d.id);
        return (
          <Card key={d.id} style={mine ? { borderLeftWidth: 4, borderLeftColor: colors.primary } : undefined}>
            <View style={rowWrap}>
              <Body style={{ fontWeight: "700" }}>{d.titleBn}</Body>
              {mine ? <Badge text={STR.tripProgMyDuty} tone="info" /> : null}
            </View>
            <Muted>{d.staffNames.length > 0 ? d.staffNames.join(", ") : STR.tripProgNoStaff}</Muted>
            {d.noteBn ? <Muted>{d.noteBn}</Muted> : null}
          </Card>
        );
      })}
    </View>
  );
}

// ========== 3. Games & rotation ==========

type RoundDraft = { startAt: string; endAt: string; ids: string[] };

function RotationTab({ tripId, prog, games, run, busy, setMsg }: { tripId: string; prog: TripProgramT; games: TripGameT[]; run: Run; busy: boolean; setMsg: (m: Msg | null) => void }): React.ReactElement {
  const colors = useColors();
  const [, setRounds] = useMutation(SET_TRIP_ROUNDS);
  const [, autoRotation] = useMutation(AUTO_TRIP_ROTATION);
  const [draft, setDraft] = useState<RoundDraft[] | null>(null);
  const [auto, setAuto] = useState<{ gameIds: string[]; startAt: string; minutes: string } | null>(null);

  // Teams = the distinct teams in the rounds, in first-seen order.
  const groups: { id: string; name: string }[] = [];
  for (const r of prog.rounds) for (const c of r.cells) if (!groups.some((g) => g.id === c.gameGroupId)) groups.push({ id: c.gameGroupId, name: c.gameGroupNameBn });
  const activeGames = games.filter((g) => g.active);
  const gameOptions = [{ label: STR.tripProgRest, value: "" }, ...activeGames.map((g) => ({ label: g.nameBn, value: g.id }))];

  const startManual = (): void =>
    setDraft(prog.rounds.map((r) => ({ startAt: r.startAt, endAt: r.endAt ?? "", ids: groups.map((g) => r.cells.find((c) => c.gameGroupId === g.id)?.gameId ?? "") })));
  const saveManual = async (): Promise<void> => {
    if (!draft) return;
    const ok = await run(
      () => setRounds({ tripId, startAts: draft.map((r) => r.startAt), endAts: draft.map((r) => r.endAt), gameGroupIds: groups.map((g) => g.id), gameIdsByRound: draft.map((r) => r.ids.join(",")) }),
      STR.tripProgRotationApplied,
    );
    if (ok) setDraft(null);
  };
  const applyAuto = async (): Promise<void> => {
    if (!auto) return;
    if (auto.gameIds.length === 0) { setMsg({ tone: "danger", text: STR.tripProgNoGamesSelected }); return; }
    const ok = await run(() => autoRotation({ tripId, gameIds: auto.gameIds, startAt: auto.startAt.trim(), minutesPerRound: toInt(auto.minutes, 0) }), STR.tripProgRotationApplied);
    if (ok) setAuto(null);
  };

  const colW = 120;
  return (
    <View style={{ gap: space(3) }}>
      {/* Table */}
      {prog.rounds.length === 0 ? (
        <EmptyState message={STR.tripProgNoRotationData} />
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator>
          <View>
            <View style={{ flexDirection: "row" }}>
              <View style={{ width: 90, padding: space(1) }}>
                <Muted>{STR.tripProgRound}</Muted>
              </View>
              {groups.map((g) => (
                <View key={g.id} style={{ width: colW, padding: space(1) }}>
                  <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary }}>{g.name}</Text>
                </View>
              ))}
            </View>
            {prog.rounds.map((r) => (
              <View key={r.id} style={{ flexDirection: "row", borderTopWidth: 1, borderTopColor: colors.border }}>
                <View style={{ width: 90, padding: space(1) }}>
                  <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary }}>{bnNum(r.order)}</Text>
                  <Muted>{r.endAt ? STR.tripProgTimeRange.replace("{start}", r.startAt).replace("{end}", r.endAt) : r.startAt}</Muted>
                </View>
                {groups.map((g) => {
                  const c = r.cells.find((x) => x.gameGroupId === g.id);
                  return (
                    <View key={g.id} style={{ width: colW, padding: space(1) }}>
                      {c?.gameNameBn ? <Body>{c.gameNameBn}</Body> : <Muted>{STR.tripProgRest}</Muted>}
                    </View>
                  );
                })}
              </View>
            ))}
          </View>
        </ScrollView>
      )}

      {prog.canManage && !draft && !auto ? (
        <View style={rowWrap}>
          <Button title={STR.tripProgAutoRotation} onPress={() => setAuto({ gameIds: [], startAt: "10:00", minutes: "20" })} />
          {groups.length > 0 ? <Button title={STR.tripProgEditRotation} variant="secondary" onPress={startManual} /> : null}
        </View>
      ) : null}

      {/* Auto rotation form */}
      {prog.canManage && auto ? (
        <Card>
          <SectionHead text={STR.tripProgPickGames} />
          {activeGames.length === 0 ? <Muted>{STR.tripProgNoGames}</Muted> : null}
          <ChipRow>
            {activeGames.map((g) => (
              <Chip
                key={g.id}
                label={g.nameBn}
                selected={auto.gameIds.includes(g.id)}
                onPress={() => setAuto({ ...auto, gameIds: auto.gameIds.includes(g.id) ? auto.gameIds.filter((x) => x !== g.id) : [...auto.gameIds, g.id] })}
              />
            ))}
          </ChipRow>
          <View style={rowWrap}>
            <View style={{ flexGrow: 1, flexBasis: 120 }}>
              <Field label={STR.tripProgStartAt} value={auto.startAt} placeholder="10:00" onChangeText={(v) => setAuto({ ...auto, startAt: v })} />
            </View>
            <View style={{ flexGrow: 1, flexBasis: 120 }}>
              <Field label={STR.tripProgMinutesPerRound} value={auto.minutes} keyboardType="numeric" onChangeText={(v) => setAuto({ ...auto, minutes: v })} />
            </View>
          </View>
          <View style={[rowWrap, { marginTop: space(2) }]}>
            <Button title={STR.tripProgApplyRotation} loading={busy} onPress={applyAuto} />
            <Button title={STR.tripProgCancel} variant="secondary" disabled={busy} onPress={() => setAuto(null)} />
          </View>
        </Card>
      ) : null}

      {/* Manual edit */}
      {prog.canManage && draft ? (
        <View style={{ gap: space(2) }}>
          {draft.map((r, i) => (
            <Card key={i}>
              <SectionHead text={`${STR.tripProgRound} ${bnNum(i + 1)}`} />
              <View style={rowWrap}>
                <View style={{ flexGrow: 1, flexBasis: 120 }}>
                  <Field label={STR.tripProgStartAt} value={r.startAt} placeholder="10:00" onChangeText={(v) => setDraft(patchAt(draft, i, { startAt: v }))} />
                </View>
                <View style={{ flexGrow: 1, flexBasis: 120 }}>
                  <Field label={STR.tripProgEndAt} value={r.endAt} placeholder="10:20" onChangeText={(v) => setDraft(patchAt(draft, i, { endAt: v }))} />
                </View>
              </View>
              {groups.map((g, t) => (
                <Select
                  key={g.id}
                  label={g.name}
                  value={r.ids[t] ?? ""}
                  options={gameOptions}
                  onChange={(v) => setDraft(patchAt(draft, i, { ids: r.ids.map((x, k) => (k === t ? v : x)) }))}
                />
              ))}
              <RowTools i={i} n={draft.length} onMove={(d) => setDraft(moveItem(draft, i, d))} onRemove={() => setDraft(draft.filter((_, k) => k !== i))} />
            </Card>
          ))}
          <Button title={STR.tripProgAddRound} variant="secondary" onPress={() => setDraft([...draft, { startAt: "", endAt: "", ids: groups.map(() => "") }])} />
          <SaveBar busy={busy} onSave={saveManual} onCancel={() => setDraft(null)} />
        </View>
      ) : null}
    </View>
  );
}

// ========== 4. Equipment ==========

type EquipDraft = { itemBn: string; qty: string; kind: string; whoBn: string; noteBn: string; packed: boolean };

function EquipmentTab({ tripId, prog, run, busy }: { tripId: string; prog: TripProgramT; run: Run; busy: boolean }): React.ReactElement {
  const [, setEquipment] = useMutation(SET_TRIP_EQUIPMENT);
  const [, buildFromGames] = useMutation(BUILD_TRIP_EQUIPMENT_FROM_GAMES);
  const [, setPacked] = useMutation(SET_TRIP_EQUIPMENT_PACKED);
  const [draft, setDraft] = useState<EquipDraft[] | null>(null);

  const start = (): void =>
    setDraft(prog.equipment.map((e) => ({ itemBn: e.itemBn, qty: String(e.qty), kind: e.kind, whoBn: e.whoBn ?? "", noteBn: e.noteBn ?? "", packed: e.packed })));
  const save = async (): Promise<void> => {
    if (!draft) return;
    const ok = await run(
      () => setEquipment({
        tripId,
        itemBns: draft.map((r) => r.itemBn),
        qtys: draft.map((r) => toInt(r.qty, 1)),
        kinds: draft.map((r) => r.kind),
        whoBns: draft.map((r) => r.whoBn),
        noteBns: draft.map((r) => r.noteBn),
        packeds: draft.map((r) => r.packed),
      }),
      STR.tripProgEquipmentSaved,
    );
    if (ok) setDraft(null);
  };

  if (draft) {
    return (
      <View style={{ gap: space(2) }}>
        {draft.map((r, i) => (
          <Card key={i}>
            <Field label={STR.tripProgItemName} value={r.itemBn} placeholder={STR.tripProgItemNamePlaceholder} autoCapitalize="sentences" onChangeText={(v) => setDraft(patchAt(draft, i, { itemBn: v }))} />
            <Field label={STR.tripProgQty} value={r.qty} keyboardType="numeric" onChangeText={(v) => setDraft(patchAt(draft, i, { qty: v }))} />
            <ChipRow>
              {KINDS.map((k) => (
                <Chip key={k} label={kindLabel(k)} selected={r.kind === k} onPress={() => setDraft(patchAt(draft, i, { kind: k }))} />
              ))}
            </ChipRow>
            <Field label={STR.tripProgWhoLabel} value={r.whoBn} placeholder={STR.tripProgWhoPlaceholder} autoCapitalize="sentences" onChangeText={(v) => setDraft(patchAt(draft, i, { whoBn: v }))} />
            <Field label={STR.tripProgNote} value={r.noteBn} placeholder={STR.tripProgNotePlaceholder} autoCapitalize="sentences" onChangeText={(v) => setDraft(patchAt(draft, i, { noteBn: v }))} />
            <Chip label={STR.tripProgPacked} selected={r.packed} onPress={() => setDraft(patchAt(draft, i, { packed: !r.packed }))} />
            <RowTools i={i} n={draft.length} onMove={(d) => setDraft(moveItem(draft, i, d))} onRemove={() => setDraft(draft.filter((_, k) => k !== i))} />
          </Card>
        ))}
        <Button title={STR.tripProgAddEquipment} variant="secondary" onPress={() => setDraft([...draft, { itemBn: "", qty: "1", kind: "REUSABLE", whoBn: "", noteBn: "", packed: false }])} />
        <SaveBar busy={busy} onSave={save} onCancel={() => setDraft(null)} />
      </View>
    );
  }

  return (
    <View style={{ gap: space(2) }}>
      {prog.canManage ? (
        <View style={rowWrap}>
          <Button title={STR.tripProgEditEquipment} variant="secondary" onPress={start} />
          <Button title={STR.tripProgBuildFromGamesBtn} variant="secondary" loading={busy} onPress={() => { void run(() => buildFromGames({ tripId }), STR.tripProgBuiltFromGames); }} />
        </View>
      ) : null}
      {prog.equipment.length === 0 ? <EmptyState message={STR.tripProgNoEquipment} /> : null}
      {prog.equipment.map((e) => (
        <Card key={e.id}>
          <View style={rowWrap}>
            <Body style={{ fontWeight: "700" }}>{e.itemBn} × {bnNum(e.qty)}</Body>
            <Badge text={kindLabel(e.kind)} tone="muted" />
          </View>
          {e.whoBn ? <Muted>{STR.tripProgWho.replace("{who}", e.whoBn)}</Muted> : null}
          {e.noteBn ? <Muted>{e.noteBn}</Muted> : null}
          {prog.canManage ? (
            <View style={{ marginTop: space(1), alignItems: "flex-start" }}>
              <Chip label={STR.tripProgPacked} selected={e.packed} onPress={() => { void run(() => setPacked({ tripId, itemId: e.id, packed: !e.packed }), STR.tripProgPackedUpdated); }} />
            </View>
          ) : e.packed ? (
            <Badge text={STR.tripProgPacked} tone="ok" />
          ) : null}
        </Card>
      ))}

      {prog.flow.length > 0 ? (
        <View style={{ marginTop: space(2) }}>
          <SectionHead text={STR.tripProgFlowTitle} />
          {prog.flow.map((f) => (
            <Card key={f.gameId} style={{ marginBottom: space(2) }}>
              <Body style={{ fontWeight: "700" }}>{f.gameNameBn}</Body>
              {f.steps.map((s) => (
                <Muted key={s.round}>
                  {STR.tripProgFlowStep.replace("{round}", bnNum(s.round)).replace("{from}", s.fromGroupNameBn ?? STR.tripProgFlowStart).replace("{to}", s.toGroupNameBn)}
                </Muted>
              ))}
            </Card>
          ))}
        </View>
      ) : null}
    </View>
  );
}

// ========== 5. Game library ==========

type GameDraft = {
  gameId?: string;
  nameBn: string;
  rulesBn: string;
  items: { itemBn: string; qty: string }[];
  minPlayers: string;
  forClassesBn: string;
  active: boolean;
};

/** The rules as staff read them: each video link is a button, not a URL. */
function GameRules({ rulesBn }: { rulesBn: string }): React.ReactElement {
  const toast = useToast();
  const { text, links } = splitTextLinks(rulesBn);
  const open = (url: string): void => {
    Linking.openURL(url).catch(() => toast.show(STR.tripProgVideoFailed, "danger"));
  };
  return (
    <>
      {text ? <Body>{text}</Body> : null}
      {links.map((url, i) => (
        <View key={url} style={{ marginTop: space(1), alignItems: "flex-start" }}>
          <Button
            title={links.length > 1 ? STR.tripProgWatchVideoN.replace("{n}", bnNum(i + 1)) : STR.tripProgWatchVideo}
            variant="secondary"
            style={small}
            onPress={() => open(url)}
          />
        </View>
      ))}
    </>
  );
}

function LibraryTab({ games, canManage, run, busy }: { games: TripGameT[]; canManage: boolean; run: Run; busy: boolean }): React.ReactElement {
  const [, upsertGame] = useMutation(UPSERT_TRIP_GAME);
  const [draft, setDraft] = useState<GameDraft | null>(null);

  const fromGame = (g: TripGameT): GameDraft => ({
    gameId: g.id,
    nameBn: g.nameBn,
    rulesBn: g.rulesBn,
    items: g.equipment.map((e) => ({ itemBn: e.itemBn, qty: String(e.qty) })),
    minPlayers: g.minPlayers ? String(g.minPlayers) : "",
    forClassesBn: g.forClassesBn ?? "",
    active: g.active,
  });
  const send = (d: GameDraft, ok: string): Promise<boolean> => {
    const items = d.items.filter((x) => x.itemBn.trim() !== "");
    const mp = d.minPlayers.trim() === "" ? undefined : toInt(d.minPlayers, 1);
    return run(
      () => upsertGame({
        gameId: d.gameId,
        nameBn: d.nameBn,
        rulesBn: d.rulesBn,
        itemBns: items.map((x) => x.itemBn),
        qtys: items.map((x) => toInt(x.qty, 1)),
        minPlayers: mp,
        forClassesBn: d.forClassesBn.trim() === "" ? undefined : d.forClassesBn,
        active: d.active,
      }),
      ok,
    );
  };
  const save = async (): Promise<void> => {
    if (!draft) return;
    if (await send(draft, STR.tripProgGameSaved)) setDraft(null);
  };

  if (draft) {
    return (
      <View style={{ gap: space(2) }}>
        <Card>
          <Field label={STR.tripProgGameName} value={draft.nameBn} placeholder={STR.tripProgGameNamePlaceholder} autoCapitalize="sentences" onChangeText={(v) => setDraft({ ...draft, nameBn: v })} />
          <Field label={STR.tripProgGameRules} value={draft.rulesBn} placeholder={STR.tripProgGameRulesPlaceholder} multiline autoCapitalize="sentences" onChangeText={(v) => setDraft({ ...draft, rulesBn: v })} />
          <View style={rowWrap}>
            <View style={{ flexGrow: 1, flexBasis: 120 }}>
              <Field label={STR.tripProgMinPlayers} value={draft.minPlayers} keyboardType="numeric" onChangeText={(v) => setDraft({ ...draft, minPlayers: v })} />
            </View>
            <View style={{ flexGrow: 1, flexBasis: 120 }}>
              <Field label={STR.tripProgForClasses} value={draft.forClassesBn} autoCapitalize="sentences" onChangeText={(v) => setDraft({ ...draft, forClassesBn: v })} />
            </View>
          </View>
          <SectionHead text={STR.tripProgGameEquipment} />
          {draft.items.map((it, i) => (
            <View key={i} style={{ marginBottom: space(1) }}>
              <View style={rowWrap}>
                <View style={{ flexGrow: 3, flexBasis: 140 }}>
                  <Field label={STR.tripProgItemName} value={it.itemBn} placeholder={STR.tripProgItemNamePlaceholder} autoCapitalize="sentences" onChangeText={(v) => setDraft({ ...draft, items: patchAt(draft.items, i, { itemBn: v }) })} />
                </View>
                <View style={{ flexGrow: 1, flexBasis: 80 }}>
                  <Field label={STR.tripProgQty} value={it.qty} keyboardType="numeric" onChangeText={(v) => setDraft({ ...draft, items: patchAt(draft.items, i, { qty: v }) })} />
                </View>
              </View>
              <Button title={STR.tripProgDelete} variant="ghost" style={small} onPress={() => setDraft({ ...draft, items: draft.items.filter((_, k) => k !== i) })} />
            </View>
          ))}
          <Button title={STR.tripProgAddEquipmentRow} variant="secondary" onPress={() => setDraft({ ...draft, items: [...draft.items, { itemBn: "", qty: "1" }] })} />
          <View style={{ marginTop: space(2), alignItems: "flex-start" }}>
            <Chip label={STR.tripProgActive} selected={draft.active} onPress={() => setDraft({ ...draft, active: !draft.active })} />
          </View>
        </Card>
        <SaveBar busy={busy} onSave={save} onCancel={() => setDraft(null)} />
      </View>
    );
  }

  return (
    <View style={{ gap: space(2) }}>
      {canManage ? (
        <Button title={STR.tripProgAddGame} variant="secondary" onPress={() => setDraft({ nameBn: "", rulesBn: "", items: [], minPlayers: "", forClassesBn: "", active: true })} />
      ) : null}
      {games.length === 0 ? <EmptyState message={STR.tripProgNoGames} /> : null}
      {games.map((g) => (
        <Card key={g.id}>
          <View style={rowWrap}>
            <Body style={{ fontWeight: "700" }}>{g.nameBn}</Body>
            {!g.active ? <Badge text={STR.tripProgInactive} tone="muted" /> : null}
          </View>
          {g.rulesBn ? <GameRules rulesBn={g.rulesBn} /> : null}
          {g.minPlayers ? <Muted>{STR.tripProgMinPlayers}: {bnNum(g.minPlayers)}</Muted> : null}
          {g.forClassesBn ? <Muted>{STR.tripProgForClasses}: {g.forClassesBn}</Muted> : null}
          {g.equipment.length > 0 ? <Muted>{STR.tripProgGameEquipment}: {g.equipment.map((e) => `${e.itemBn} × ${bnNum(e.qty)}`).join(", ")}</Muted> : null}
          {canManage ? (
            <View style={[rowWrap, { marginTop: space(1) }]}>
              <Button title={STR.tripProgEdit} variant="ghost" style={small} onPress={() => setDraft(fromGame(g))} />
              <Button
                title={g.active ? STR.tripProgDeactivate : STR.tripProgActivate}
                variant="ghost"
                style={small}
                onPress={() => { void send({ ...fromGame(g), active: !g.active }, g.active ? STR.tripProgGameDeleted : STR.tripProgGameSaved); }}
              />
            </View>
          ) : null}
        </Card>
      ))}
    </View>
  );
}

// ========== Screen ==========

export default function TripProgramScreen({ route }: Props): React.ReactElement {
  const { tripId } = route.params;
  const colors = useColors();

  const [q, refetchProgram] = useQuery({ query: TRIP_PROGRAM_QUERY, variables: { tripId }, requestPolicy: "cache-and-network" });
  const prog = q.data?.tripProgram;
  // Managers also see switched-off games in the library; everyone else only the active ones.
  const [gq, refetchGames] = useQuery({
    query: TRIP_GAMES_QUERY,
    variables: { activeOnly: !(prog?.canManage ?? false) },
    pause: !prog,
    requestPolicy: "cache-and-network",
  });
  const games = gq.data?.tripGames ?? [];

  const reload = (): void => {
    refetchProgram({ requestPolicy: "network-only" });
    refetchGames({ requestPolicy: "network-only" });
  };
  const { refreshing, onRefresh } = usePullRefresh(q.fetching, reload);

  const [activeTab, setActiveTab] = useState<TabKey>("schedule");
  const [msg, setMsg] = useState<Msg | null>(null);
  const [busy, setBusy] = useState(false);

  const run: Run = async (fn, ok) => {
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

  return (
    <Screen scroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      <QueryGate results={[q]} onRetry={reload} loaderLabel={STR.loading}>
        {prog ? (
          <View>
            <Text style={{ ...typeScale.sectionTitle, color: colors.textPrimary, marginBottom: space(2) }}>{route.params.title}</Text>
            {msg ? <Notice tone={msg.tone} message={msg.text} /> : null}
            <View style={{ marginBottom: space(3) }}>
              <ChipRow>
                {TABS.map((t) => (
                  <Chip key={t} label={tabLabel(t)} selected={activeTab === t} onPress={() => { setActiveTab(t); setMsg(null); }} />
                ))}
              </ChipRow>
            </View>
            {activeTab === "schedule" ? <ScheduleTab tripId={tripId} prog={prog} run={run} busy={busy} /> : null}
            {activeTab === "duties" ? <DutiesTab tripId={tripId} prog={prog} run={run} busy={busy} /> : null}
            {activeTab === "games" ? <RotationTab tripId={tripId} prog={prog} games={games} run={run} busy={busy} setMsg={setMsg} /> : null}
            {activeTab === "equipment" ? <EquipmentTab tripId={tripId} prog={prog} run={run} busy={busy} /> : null}
            {activeTab === "library" ? <LibraryTab games={games} canManage={prog.canManage} run={run} busy={busy} /> : null}
          </View>
        ) : null}
      </QueryGate>
    </Screen>
  );
}
