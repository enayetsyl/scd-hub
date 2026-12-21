/**
 * The four tabs of the Exam centre ("পরীক্ষা কেন্দ্র"): আজকের পরীক্ষা, প্রশ্নপত্র বিতরণ, খাতা সংগ্রহ, প্রস্তুতি.
 * Every room is a card, so the same layout reads on a phone and on the web. Action buttons are rendered only for a
 * person who may act (`CentreAccess.readOnly` hides all of them; a plain teacher gets them on their own room only,
 * because the server sends only those rooms and marks them `canAct`).
 */
import React, { useState } from "react";
import { Pressable, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useMutation } from "urql";
import { Body, Button, Card, Divider, Field, Muted, Notice } from "../../../components/ui";
import { useAuth } from "../../../auth/AuthContext";
import { RECORD_EXAM_PAPERS_OUT, type CentreDayT, type CentreRoomT } from "../../../graphql/examCentre";
import { centreTiles, fullyCollected, scriptsState, type CentreAccess } from "../../../lib/examCentre";
import { friendlyError } from "../../../lib/errors";
import { STR, bnNum } from "../../../lib/labels";
import { dhakaClock } from "../../../lib/staffMistakeLabels";
import { space } from "../../../theme/tokens";
import type { ExamsStackParamList } from "../../../navigation/types";
import { EnvelopeRoomOffice, EnvelopeRoomTeacher } from "../ExamEnvelopeParts";
import { BadgeRow, PapersBadge, RoomHead, ScriptsBadge, fill } from "./CentreParts";

interface TabProps {
  day: CentreDayT;
  access: CentreAccess;
  onChanged: () => void;
}

const isMe = (id: string, me: string | undefined): boolean => !!me && id === me;

function Empty({ access }: { access: CentreAccess }): React.ReactElement {
  return (
    <Card>
      <Muted>{access.office || access.readOnly ? STR.xcNoRooms : STR.xcNoRoomsMine}</Muted>
    </Card>
  );
}

/** Who is on the room: the invigilator and the sitting-duty teachers. */
function People({ room, me }: { room: CentreRoomT; me?: string }): React.ReactElement {
  const duty = room.duties.filter((d) => d.userId !== room.invigilatorUserId);
  return (
    <View style={{ gap: 2 }}>
      <Body>
        {STR.xcInvigilator}: {room.invigilatorName || STR.xcNoInvigilator}
        {isMe(room.invigilatorUserId, me) ? ` ${STR.xcMeTag}` : ""}
      </Body>
      {duty.length > 0 ? (
        <Muted>
          {STR.xcDuty}: {duty.map((d) => `${d.name}${isMe(d.userId, me) ? ` ${STR.xcMeTag}` : ""}`).join(", ")}
        </Muted>
      ) : null}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------ Today

export function TodayTab({ day, access }: TabProps): React.ReactElement {
  const { user } = useAuth();
  const t = centreTiles(day.rooms);
  const tiles: [string, number][] = [
    [STR.xcTileRooms, t.rooms],
    [STR.xcTileSeated, t.seated],
    [STR.xcTilePresent, t.present],
    [STR.xcTileAbsent, t.absent],
    [STR.xcTileCollected, t.collected],
  ];
  return (
    <View style={{ gap: space(3) }}>
      {day.rooms.length === 0 ? (
        <Empty access={access} />
      ) : (
        <>
          <Card>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(4) }}>
              {tiles.map(([label, n]) => (
                <View key={label} style={{ minWidth: 96 }}>
                  <Body style={{ fontWeight: "700", fontSize: 20 }}>{bnNum(n)}</Body>
                  <Muted style={{ fontSize: 12 }}>{label}</Muted>
                </View>
              ))}
            </View>
          </Card>
          {day.rooms.map((r) => (
            <Card key={`${r.planId}:${r.roomNo}`}>
              <View style={{ gap: space(2) }}>
                <RoomHead room={r} />
                <People room={r} me={user?.id} />
                <Muted>
                  {fill(STR.xcSeatedN, { n: bnNum(r.seated) })} · {fill(STR.xcPresentN, { n: bnNum(r.present) })} ·{" "}
                  {fill(STR.xcAbsentN, { n: bnNum(r.absent) })}
                </Muted>
                {r.absentNames.length > 0 ? (
                  <Muted>
                    {STR.xcAbsentNames}: {r.absentNames.join(", ")}
                  </Muted>
                ) : null}
                <BadgeRow>
                  <PapersBadge room={r} />
                  <ScriptsBadge room={r} />
                </BadgeRow>
              </View>
            </Card>
          ))}
        </>
      )}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------ Question papers

function PapersForm({ room, onDone }: { room: CentreRoomT; onDone: () => void }): React.ReactElement {
  const [count, setCount] = useState(String(room.papersOut?.count ?? room.papersNeeded));
  const [time, setTime] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [res, save] = useMutation(RECORD_EXAM_PAPERS_OUT);
  const n = /^\d+$/.test(count.trim()) ? Number(count.trim()) : null;
  const timeOk = time.trim() === "" || /^([01]\d|2[0-3]):[0-5]\d$/.test(time.trim());
  const submit = async (): Promise<void> => {
    if (n === null || !timeOk) return;
    setError(null);
    const r = await save({ seatPlanId: room.planId, roomNo: room.roomNo, count: n, time: time.trim() || null });
    if (r.error) {
      setError(friendlyError(r.error));
      return;
    }
    onDone();
  };
  return (
    <View style={{ gap: space(2) }}>
      <Muted>{`${STR.xcQpNeeded}: ${bnNum(room.papersNeeded)}`}</Muted>
      {error ? <Notice tone="danger" message={error} /> : null}
      <Field label={STR.xcQpCount} value={count} onChangeText={setCount} keyboardType="number-pad" />
      <Field label={STR.xcQpTime} value={time} onChangeText={setTime} helper={STR.xcQpTimeHint} error={timeOk ? undefined : STR.xcQpTimeHint} />
      <View style={{ flexDirection: "row", gap: space(2), flexWrap: "wrap" }}>
        <Button title={STR.xcQpSave} onPress={submit} loading={res.fetching} disabled={n === null || !timeOk} />
        <Button title={STR.xcCancel} variant="secondary" onPress={onDone} />
      </View>
    </View>
  );
}

export function PapersTab({ day, access, onChanged }: TabProps): React.ReactElement {
  const { user } = useAuth();
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const out = day.rooms.filter((r) => r.papersOut).length;
  return (
    <View style={{ gap: space(3) }}>
      <Muted>{`${bnNum(out)}/${bnNum(day.rooms.length)} · ${STR.xcQpIntro}`}</Muted>
      {note ? <Notice tone="info" message={note} /> : null}
      {day.rooms.length === 0 ? <Empty access={access} /> : null}
      {day.rooms.map((r) => {
        const key = `${r.planId}:${r.roomNo}`;
        const canWrite = !access.readOnly && r.canAct;
        return (
          <Card key={key}>
            <View style={{ gap: space(2) }}>
              <RoomHead room={r} />
              <People room={r} me={user?.id} />
              <Body>
                {STR.xcQpNeeded}: {bnNum(r.papersNeeded)}
                {r.papersOut ? ` · ${fill(STR.xcQpOutN, { n: bnNum(r.papersOut.count) })}` : ""}
              </Body>
              {r.papersOut ? (
                <Muted>{fill(STR.xcQpBy, { name: r.papersOut.byName, time: dhakaClock(r.papersOut.at) })}</Muted>
              ) : null}
              <BadgeRow>
                <PapersBadge room={r} />
              </BadgeRow>
              {open === key ? (
                <PapersForm
                  room={r}
                  onDone={() => {
                    setOpen(null);
                    setNote(STR.xcQpSaved);
                    onChanged();
                  }}
                />
              ) : canWrite ? (
                <View style={{ flexDirection: "row" }}>
                  <Button
                    title={r.papersOut ? STR.xcQpAgain : STR.xcQpHandOut}
                    variant={r.papersOut ? "secondary" : "primary"}
                    onPress={() => {
                      setNote(null);
                      setOpen(key);
                    }}
                  />
                </View>
              ) : null}
            </View>
          </Card>
        );
      })}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------ Collect scripts

export function CollectTab({ day, access, onChanged }: TabProps): React.ReactElement {
  const { user } = useAuth();
  const me = user?.id;
  const done = day.rooms.filter(fullyCollected);
  const scripts = done.reduce((a, r) => a + (r.chain.scriptsBack?.counted ?? 0), 0);
  return (
    <View style={{ gap: space(3) }}>
      <Muted>{STR.xcCollectIntro}</Muted>
      {day.rooms.length === 0 ? <Empty access={access} /> : null}
      {day.rooms.map((r) => {
        const s = r.chain.scriptsBack;
        const st = scriptsState(r);
        const short = st.kind === "short" || (st.kind === "waiting" && st.n < 0);
        const canOffice = !access.readOnly && access.office;
        const canInvigilate = !access.readOnly && isMe(r.invigilatorUserId, me);
        return (
          <Card key={`${r.planId}:${r.roomNo}`}>
            <View style={{ gap: space(2) }}>
              <RoomHead room={r} />
              <People room={r} me={me} />
              <Body>
                {STR.xcExpected}: {bnNum(r.scriptsExpected)}
                {s ? ` · ${fill(STR.xcReceivedN, { n: bnNum(s.declared) })}` : ""}
                {s && s.counted !== null ? ` · ${fill(STR.xcOfficeCounted, { n: bnNum(s.counted) })}` : ""}
              </Body>
              {s ? (
                <Muted>
                  {s.fromName} · {dhakaClock(s.at)}
                </Muted>
              ) : null}
              <Muted>
                {STR.xcAbsentNames}: {r.absentNames.length > 0 ? r.absentNames.join(", ") : s ? "–" : STR.xcAbsentUnknown}
              </Muted>
              <BadgeRow>
                <ScriptsBadge room={r} />
              </BadgeRow>
              {short ? <Notice tone="warn" message={STR.xcShortFlag} /> : null}
              {canOffice ? <EnvelopeRoomOffice room={r.chain} invigilatorName={r.invigilatorName} onChanged={onChanged} /> : null}
              {canInvigilate ? <EnvelopeRoomTeacher room={r.chain} onChanged={onChanged} /> : null}
            </View>
          </Card>
        );
      })}
      {done.length > 0 ? (
        <Card>
          <Body style={{ fontWeight: "700" }}>{STR.xcCollectedCard}</Body>
          <Muted>{fill(STR.xcCollectedLine, { n: bnNum(scripts) })}</Muted>
        </Card>
      ) : null}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------ Setup

export function SetupTab({ day, access }: TabProps): React.ReactElement {
  const navigation = useNavigation<NativeStackNavigationProp<ExamsStackParamList>>();
  const { can } = useAuth();
  const s = day.setup;
  const other = (tab: "SyllabusTab" | "ExamPapersTab", screen: string): void =>
    (navigation.getParent() as unknown as { navigate: (r: string, p: unknown) => void } | undefined)?.navigate(tab, { screen });
  const rows = [
    {
      key: "routine",
      title: STR.xcSetRoutine,
      line: s ? fill(STR.xcSetRoutineLine, { state: s.routinePublished ? STR.xcStatePublished : STR.xcStateDraft, n: bnNum(s.routineSittings) }) : undefined,
      show: can("exam_routine:view") || can("exam_routine:manage"),
      onPress: () => other("SyllabusTab", "ExamRoutine"),
    },
    {
      key: "seats",
      title: STR.xcSetSeats,
      line: s ? fill(STR.xcSetSeatsLine, { n: bnNum(s.seatPlanDays), p: bnNum(s.seatPlanPublished) }) : undefined,
      show: can("exam_routine:manage") || can("exam_routine:view"),
      onPress: () => navigation.navigate("ExamSeatPlan", { examId: day.examId }),
    },
    {
      key: "duty",
      title: STR.xcSetDuty,
      line: s ? fill(STR.xcSetDutyLine, { n: bnNum(s.dutySittings), m: bnNum(s.sittingsWithoutDuty) }) : undefined,
      show: can("exam_routine:manage"),
      onPress: () => other("SyllabusTab", "ExamDutyRoster"),
    },
    {
      key: "qp",
      title: STR.xcSetPapers,
      show: can("exam_papers:review") || can("exam_papers:view") || can("exam_papers:manage"),
      onPress: () => other("ExamPapersTab", "ExamPapersHome"),
    },
  ].filter((r) => r.show);
  return (
    <View style={{ gap: space(3) }}>
      <Card>
        <Muted>{STR.xcSetupIntro}</Muted>
        {rows.map((r, i) => (
          <View key={r.key}>
            {i > 0 ? <Divider /> : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={r.title}
              onPress={r.onPress}
              style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(2), paddingVertical: space(3) }}
            >
              <View style={{ flexShrink: 1 }}>
                <Body style={{ fontWeight: "700" }}>{r.title}</Body>
                {r.line ? <Muted>{r.line}</Muted> : null}
              </View>
              <Body>›</Body>
            </Pressable>
          </View>
        ))}
      </Card>
      {access.office || access.readOnly ? <Muted>{STR.xcSetCheckingNote}</Muted> : null}
    </View>
  );
}
