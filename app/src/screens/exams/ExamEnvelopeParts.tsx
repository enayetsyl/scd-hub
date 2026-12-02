/**
 * Room envelope handover pieces ("খাম দিন", owner 30 Nov 2026), shared by two screens:
 *   - EnvelopeRoomOffice  — the seat-plan screen: give the envelope, see where it stands, receive the scripts back.
 *   - EnvelopeRoomTeacher — "আমার পরীক্ষার ডিউটি": accept the envelope with a count, then hand the scripts in.
 * The signatures are the existing custody two-signature rules; this is only the room-shaped way to drive them.
 */
import React, { useState } from "react";
import { View } from "react-native";
import { useMutation } from "urql";
import {
  ACKNOWLEDGE_EXAM_ENVELOPE_RETURN,
  GIVE_EXAM_ENVELOPE,
  RETURN_EXAM_ROOM_SCRIPTS,
  type EnvelopeEventT,
  type EnvelopeRoomT,
} from "../../graphql/examSeatPlan";
import { ACKNOWLEDGE_EXAM_CUSTODY } from "../../graphql/operations";
import { Badge, Body, Button, Chip, ChipRow, Field, Muted, Notice } from "../../components/ui";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum } from "../../lib/labels";
import { space, typeScale } from "../../theme";

const fill = (s: string, vars: Record<string, string | number>) =>
  Object.entries(vars).reduce((acc, [k, v]) => acc.replace(`{${k}}`, String(v)), s);

/** "বুক ১ ×২ · বুক ২ ×২ · মোট ৮টি" */
export const envelopeContents = (room: Pick<EnvelopeRoomT, "counts" | "total">): string =>
  [...room.counts.map((c) => `${c.label} ×${bnNum(c.count)}`), fill(STR.evhTotal, { n: bnNum(room.total) })].join(" · ");

const toInt = (v: string): number | null => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : null);

/** A count (and, when it differs from what was declared, the reason) — one signature. */
function CountForm({
  expected,
  title,
  hint,
  busy,
  onSubmit,
}: {
  /** The giver's declared number; a different count asks for a reason. */
  expected: number;
  title: string;
  hint?: string;
  busy: boolean;
  onSubmit: (count: number, note: string | null) => void;
}): React.ReactElement {
  const [count, setCount] = useState("");
  const [note, setNote] = useState("");
  const n = toInt(count);
  const differs = n !== null && n !== expected;
  return (
    <View style={{ gap: space(2) }}>
      {hint ? <Muted>{hint}</Muted> : null}
      <Field label={STR.evhCountLabel} value={count} onChangeText={setCount} keyboardType="number-pad" />
      {differs ? <Field label={STR.evhNote} value={note} onChangeText={setNote} autoCapitalize="sentences" /> : null}
      <Button
        title={title}
        onPress={() => n !== null && onSubmit(n, differs ? note.trim() : null)}
        loading={busy}
        disabled={n === null || (differs && !note.trim())}
      />
    </View>
  );
}

const eventTone = (e: EnvelopeEventT): "ok" | "danger" | "warn" => (e.status === "DISPUTED" ? "danger" : e.status === "ACKNOWLEDGED" ? "ok" : "warn");

/** Where the room's envelope stands: given -> teacher accepted -> scripts back -> office received. */
export function EnvelopeBadges({ room }: { room: EnvelopeRoomT }): React.ReactElement | null {
  const { envelope, scriptsBack, unusedBack } = room;
  if (!envelope) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(1) }}>
      <Badge text={STR.evhStepGiven} tone="info" />
      {envelope.counted !== null ? (
        <Badge text={fill(envelope.status === "DISPUTED" ? STR.evhStepDisputed : STR.evhStepAccepted, { n: bnNum(envelope.counted) })} tone={eventTone(envelope)} />
      ) : null}
      {scriptsBack ? <Badge text={fill(STR.evhStepScripts, { n: bnNum(scriptsBack.declared) })} tone="info" /> : null}
      {scriptsBack && scriptsBack.counted !== null ? (
        <Badge
          text={fill(scriptsBack.status === "DISPUTED" ? STR.evhStepOfficeDisputed : STR.evhStepOffice, { n: bnNum(scriptsBack.counted) })}
          tone={eventTone(scriptsBack)}
        />
      ) : null}
      {unusedBack ? (
        <Badge
          text={fill(STR.evhStepUnused, { n: bnNum(unusedBack.counted ?? unusedBack.declared) })}
          tone={unusedBack.status === "PENDING_ACK" ? "info" : eventTone(unusedBack)}
        />
      ) : null}
    </View>
  );
}

/** Office: one room of the seat-plan envelope table. */
export function EnvelopeRoomOffice({
  room,
  invigilatorName,
  onChanged,
}: {
  room: EnvelopeRoomT;
  invigilatorName: string;
  onChanged: () => void;
}): React.ReactElement {
  const [giving, give] = useMutation(GIVE_EXAM_ENVELOPE);
  const [receiving, receive] = useMutation(ACKNOWLEDGE_EXAM_ENVELOPE_RETURN);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onGive = async () => {
    setError(null);
    const r = await give({ seatPlanId: room.planId, roomNo: room.roomNo });
    setAsking(false);
    if (r.error) { setError(friendlyError(r.error)); onChanged(); return; }
    onChanged();
  };
  const onReceive = async (eventId: string, count: number, note: string | null) => {
    setError(null);
    const r = await receive({ eventId, countedCount: count, note });
    if (r.error) { setError(friendlyError(r.error)); onChanged(); return; }
    onChanged();
  };

  const scripts = room.scriptsBack;
  const unused = room.unusedBack;
  return (
    <View style={{ gap: space(2), marginTop: space(2) }}>
      <Body style={{ ...typeScale.bodyStrong }}>{envelopeContents(room)}</Body>
      {error ? <Notice tone="danger" message={error} /> : null}
      <EnvelopeBadges room={room} />

      {!room.envelope ? (
        !invigilatorName ? (
          <Muted>{STR.evhNoInv}</Muted>
        ) : asking ? (
          <View style={{ gap: space(2) }}>
            <Notice tone="warn" message={fill(STR.evhConfirm, { name: invigilatorName, n: bnNum(room.total) })} />
            <Button title={STR.evhConfirmYes} onPress={onGive} loading={giving.fetching} />
            <Button title={STR.cancel} variant="secondary" onPress={() => setAsking(false)} />
          </View>
        ) : (
          <View style={{ flexDirection: "row" }}>
            <Button title={STR.evhGive} onPress={() => setAsking(true)} />
          </View>
        )
      ) : null}

      {scripts && scripts.status === "PENDING_ACK" ? (
        <CountForm
          expected={scripts.declared}
          title={STR.evhOfficeReceive}
          hint={`${STR.evhScripts}: ${bnNum(scripts.declared)} (${scripts.fromName})`}
          busy={receiving.fetching}
          onSubmit={(c, n) => onReceive(scripts.eventId, c, n)}
        />
      ) : null}
      {unused && unused.status === "PENDING_ACK" ? (
        <CountForm
          expected={unused.declared}
          title={STR.evhOfficeReceiveUnused}
          hint={`${STR.evhUnused}: ${bnNum(unused.declared)} (${unused.fromName})`}
          busy={receiving.fetching}
          onSubmit={(c, n) => onReceive(unused.eventId, c, n)}
        />
      ) : null}
    </View>
  );
}

/** Teacher: one of today's invigilation rooms. */
export function EnvelopeRoomTeacher({ room, onChanged }: { room: EnvelopeRoomT; onChanged: () => void }): React.ReactElement {
  const [accepting, accept] = useMutation(ACKNOWLEDGE_EXAM_CUSTODY);
  const [returning, giveBack] = useMutation(RETURN_EXAM_ROOM_SCRIPTS);
  const [scripts, setScripts] = useState("");
  const [unused, setUnused] = useState("");
  // D-#1709: the children named on the scripts who did not sit - the rest are present for the day.
  const [absent, setAbsent] = useState<Set<string>>(new Set());
  const [typed, setTyped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const env = room.envelope;
  const seated = room.students.length;
  // Papers per child can be two on one day, so scale the issued total instead of counting heads.
  const expectedScripts = seated > 0 ? Math.round((room.total * (seated - absent.size)) / seated) : 0;
  const toggleAbsent = (id: string) => {
    setAbsent((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    setTyped(false);
  };
  const scriptsValue = typed ? scripts : String(expectedScripts);

  const onAccept = async (count: number, note: string | null) => {
    if (!env) return;
    setError(null);
    const r = await accept({ eventId: env.eventId, countedCount: count, discrepancyNote: note });
    if (r.error) { setError(friendlyError(r.error)); onChanged(); return; }
    onChanged();
  };
  const onReturn = async () => {
    const s = toInt(scriptsValue);
    const u = unused.trim() ? toInt(unused) : 0;
    if (s === null || u === null) return;
    setError(null);
    const r = await giveBack({ seatPlanId: room.planId, roomNo: room.roomNo, scripts: s, unused: u, absentStudentIds: [...absent] });
    if (r.error) { setError(friendlyError(r.error)); onChanged(); return; }
    setScripts("");
    setUnused("");
    setAbsent(new Set());
    setTyped(false);
    onChanged();
  };

  return (
    <View style={{ gap: space(2), marginTop: space(2) }}>
      <Body style={{ ...typeScale.bodyStrong }}>{STR.evhMyEnvelope}</Body>
      <Muted>{envelopeContents(room)}</Muted>
      {error ? <Notice tone="danger" message={error} /> : null}
      {!env ? <Muted>{STR.evhNotGiven}</Muted> : <EnvelopeBadges room={room} />}

      {env && env.status === "PENDING_ACK" ? (
        <CountForm
          expected={env.declared}
          title={STR.evhAccept}
          hint={fill(STR.evhAcceptHint, { n: bnNum(env.declared) })}
          busy={accepting.fetching}
          onSubmit={onAccept}
        />
      ) : null}

      {env && env.status !== "PENDING_ACK" && !room.scriptsBack ? (
        <View style={{ gap: space(2) }}>
          <Muted>{STR.evhReturnHint}</Muted>
          {seated > 0 ? (
            <View style={{ gap: space(1) }}>
              <Muted>{STR.exAbsentPick}</Muted>
              <ChipRow>
                {room.students.map((s) => (
                  <Chip
                    key={s.studentId}
                    label={`${s.name}${s.schoolId ? ` (${s.schoolId})` : ""}${absent.has(s.studentId) ? " ✗" : ""}`}
                    selected={absent.has(s.studentId)}
                    onPress={() => toggleAbsent(s.studentId)}
                  />
                ))}
              </ChipRow>
              {absent.size > 0 ? <Muted>{fill(STR.exAbsentCount, { n: bnNum(absent.size) })}</Muted> : null}
            </View>
          ) : null}
          <Field label={STR.evhScripts} value={scriptsValue} onChangeText={(v) => { setScripts(v); setTyped(true); }} keyboardType="number-pad" />
          {seated > 0 && toInt(scriptsValue) !== null && toInt(scriptsValue) !== expectedScripts ? (
            <Notice tone="warn" message={fill(STR.exAbsentMismatch, { scripts: bnNum(toInt(scriptsValue) ?? 0), present: bnNum(expectedScripts) })} />
          ) : null}
          <Field label={STR.evhUnused} value={unused} onChangeText={setUnused} keyboardType="number-pad" />
          <Button
            title={STR.evhReturn}
            onPress={onReturn}
            loading={returning.fetching}
            disabled={toInt(scriptsValue) === null || (unused.trim() !== "" && toInt(unused) === null)}
          />
        </View>
      ) : null}
      {room.scriptsBack && room.absentStudentIds.length > 0 ? (
        <Muted>
          {STR.exAbsentNamed}: {room.students.filter((s) => room.absentStudentIds.includes(s.studentId)).map((s) => s.name).join(", ")}
        </Muted>
      ) : null}
      {room.scriptsBack && room.scriptsBack.status === "PENDING_ACK" ? <Muted>{STR.evhWaitOffice}</Muted> : null}
    </View>
  );
}
