/**
 * RoutineVersionDetailScreen — one routine version. Without `routine:view_all` the
 * server's `slots` are the caller's own periods; with it the screen also shows any one
 * class or group and what changed from the version before. A draft (`routine:edit`) has
 * no periods yet: its fields are edited and published here.
 */
import React, { useState } from "react";
import { ScrollView, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import {
  PUBLISH_ROUTINE_VERSION,
  ROUTINE_VERSION_CHANGES_QUERY,
  ROUTINE_VERSION_QUERY,
  UPDATE_ROUTINE_VERSION,
  type RoutineVersionHeadT,
  type RoutineVersionSlotT,
} from "../../graphql/routineVersions";
import type { RoutineStackParamList } from "../../navigation/types";
import { Screen, Body, Muted, Card, Button, Chip, ChipRow, Field, Select, Notice, ErrorBanner } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { DateField } from "../../components/DateField";
import { useAuth } from "../../auth/AuthContext";
import { useConfirm } from "../../state/ConfirmContext";
import { STR, bnNum, dayOfWeekLabel, dhakaDateKey, routineSubjectLabel } from "../../lib/labels";
import { space } from "../../theme/tokens";
import { SlotList, type SlotListItem } from "./SlotList";
import { RoutineVersionHeader } from "./RoutineVersionHeader";
import { routineVersionError } from "./routineVersionError";

type Props = NativeStackScreenProps<RoutineStackParamList, "RoutineVersionDetail">;
type Tab = "mine" | "group" | "changes";

const DASH = "—";

/** Minutes after midnight → "HH:MM", the shape SlotList shows. */
const clock = (m: number | null): string | null =>
  m == null ? null : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

const timeRange = (s: RoutineVersionSlotT): string =>
  s.startMinutes != null && s.endMinutes != null ? `${clock(s.startMinutes)}–${clock(s.endMinutes)}` : DASH;

const groupKey = (s: RoutineVersionSlotT): string => s.sectionId ?? s.subjectGroupId ?? "";
const groupName = (s: RoutineVersionSlotT): string | null => s.sectionName ?? s.subjectGroupName;
const subjectText = (s: RoutineVersionSlotT): string => (s.isBreak ? STR.rtBreak : routineSubjectLabel(s.subject));

const toListItem = (s: RoutineVersionSlotT, i: number, withGroup: boolean): SlotListItem => ({
  id: `${s.dayOfWeek}|${s.periodNumber}|${groupKey(s)}|${i}`,
  dayOfWeek: s.dayOfWeek,
  periodNumber: s.periodNumber,
  isBreak: s.isBreak,
  subject: s.subject,
  groupName: withGroup ? groupName(s) : null,
  startTime: clock(s.startMinutes),
  endTime: clock(s.endMinutes),
  teacherName: s.teacherName,
});

export default function RoutineVersionDetailScreen({ route }: Props): React.ReactElement {
  const { id } = route.params;
  const { can } = useAuth();
  const [q, refetch] = useQuery({ query: ROUTINE_VERSION_QUERY, variables: { id }, requestPolicy: "cache-and-network" });
  const version = q.data?.routineVersion;
  const reload = (): void => refetch({ requestPolicy: "network-only" });

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4), gap: space(3) }}>
        <QueryGate result={q} onRetry={reload}>
          {version ? (
            <>
              <RoutineVersionHeader version={version} />
              {version.status === "DRAFT" ? (
                <>
                  <Notice message={STR.rvDraftNoSlots} tone="info" />
                  {can("routine:edit") ? <DraftForm key={version.id} version={version} onSaved={reload} /> : null}
                </>
              ) : (
                <Periods versionId={version.id} slots={version.slots} />
              )}
            </>
          ) : null}
        </QueryGate>
      </ScrollView>
    </Screen>
  );
}

function DraftForm({ version, onSaved }: { version: RoutineVersionHeadT; onSaved: () => void }): React.ReactElement {
  const { confirmAction } = useConfirm();
  const [updateState, update] = useMutation(UPDATE_ROUTINE_VERSION);
  const [publishState, publish] = useMutation(PUBLISH_ROUTINE_VERSION);
  const savedFrom = dhakaDateKey(version.effectiveFrom);
  const [title, setTitle] = useState(version.title);
  const [note, setNote] = useState(version.note);
  const [from, setFrom] = useState(savedFrom);
  const [error, setError] = useState<string | null>(null);

  const busy = updateState.fetching || publishState.fetching;
  // Publish sends the SAVED draft, so it waits until the typed changes are saved.
  const dirty = title.trim() !== version.title || note.trim() !== version.note || from !== savedFrom;

  const onSave = async (): Promise<void> => {
    setError(null);
    const res = await update({ id: version.id, title: title.trim(), note: note.trim(), effectiveFrom: from });
    if (res.error) {
      setError(routineVersionError(res.error));
      return;
    }
    setTitle(title.trim());
    setNote(note.trim());
    onSaved();
  };

  const onPublish = async (): Promise<void> => {
    // The start day is named here: a published version can never be changed or deleted.
    const message = `${STR.rvStart}: ${bnNum(savedFrom)}\n\n${STR.rvPublishAsk}`;
    if (!(await confirmAction({ title: STR.rvPublish, message, confirmLabel: STR.rvPublish }))) return;
    setError(null);
    const res = await publish({ id: version.id });
    if (res.error) {
      setError(routineVersionError(res.error));
      onSaved(); // a lost reply may have published it: show the real state
      return;
    }
    onSaved();
  };

  return (
    <Card>
      <Field label={STR.rvName} value={title} onChangeText={setTitle} autoCapitalize="sentences" />
      <Field label={STR.rvNote} value={note} onChangeText={setNote} multiline autoCapitalize="sentences" />
      <DateField label={STR.rvStart} value={from} onChange={setFrom} />
      {error ? <ErrorBanner message={error} /> : null}
      <View style={{ gap: space(2) }}>
        <Button
          title={STR.save}
          variant="secondary"
          onPress={() => void onSave()}
          loading={updateState.fetching}
          disabled={busy || !dirty || !title.trim() || !from}
        />
        <Button
          title={STR.rvPublish}
          onPress={() => void onPublish()}
          loading={publishState.fetching}
          disabled={busy || dirty}
        />
      </View>
    </Card>
  );
}

function Periods({ versionId, slots }: { versionId: string; slots: RoutineVersionSlotT[] }): React.ReactElement {
  const { can, user } = useAuth();
  const canViewAll = can("routine:view_all");
  const [chosen, setTab] = useState<Tab | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  // Without view_all the server already sends only the caller's own slots.
  if (!canViewAll) return <SlotList slots={slots.map((s, i) => toListItem(s, i, true))} />;

  const groups = [...new Map(slots.map((s) => [groupKey(s), groupName(s) ?? DASH])).entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const mine = slots.filter((s) => s.teacherId === user?.id);
  // Someone who teaches nothing (the Principal) starts on the class list, not an empty page.
  const tab: Tab = chosen ?? (mine.length > 0 ? "mine" : "group");
  const ofGroup = slots.filter((s) => groupKey(s) === picked);

  return (
    <>
      <ChipRow>
        <Chip label={STR.rvMine} selected={tab === "mine"} onPress={() => setTab("mine")} />
        <Chip label={STR.rvByGroup} selected={tab === "group"} onPress={() => setTab("group")} />
        <Chip label={STR.rvChanges} selected={tab === "changes"} onPress={() => setTab("changes")} />
      </ChipRow>

      {tab === "mine" ? <SlotList slots={mine.map((s, i) => toListItem(s, i, true))} /> : null}
      {tab === "group" ? (
        <>
          <Select label={STR.rvByGroup} value={picked} options={groups} onChange={setPicked} searchable />
          {picked ? <SlotList slots={ofGroup.map((s, i) => toListItem(s, i, false))} /> : null}
        </>
      ) : null}
      {tab === "changes" ? <Changes versionId={versionId} /> : null}
    </>
  );
}

/** Mounted only for `routine:view_all` on a published version. */
function Changes({ versionId }: { versionId: string }): React.ReactElement {
  const [q, refetch] = useQuery({
    query: ROUTINE_VERSION_CHANGES_QUERY,
    variables: { id: versionId },
    // A version published for an earlier date changes what this one is compared with.
    requestPolicy: "cache-and-network",
  });
  const c = q.data?.routineVersionChanges;
  const added = c?.added ?? [];
  const removed = c?.removed ?? [];
  const changed = c?.changed ?? [];

  return (
    <QueryGate result={q} onRetry={() => refetch({ requestPolicy: "network-only" })}>
      {c && !c.previousVersionId ? <Muted>{STR.rvFirst}</Muted> : null}
      {c?.previousVersionId && added.length + removed.length + changed.length === 0 ? (
        <Muted>{STR.rvNoChanges}</Muted>
      ) : null}
      <SlotChanges title={STR.rvAdded} slots={added} />
      <SlotChanges title={STR.rvRemoved} slots={removed} />
      {changed.length > 0 ? (
        <>
          <Body style={{ fontWeight: "700" }}>{STR.rvChanged}</Body>
          {changed.map(({ before, after, fields }, i) => (
            <Card key={i}>
              <Place slot={after} />
              {fields.includes("subject") ? null : <Body>{subjectText(after)}</Body>}
              {fields.map((f) => (
                <FieldChange key={f} field={f} before={before} after={after} />
              ))}
            </Card>
          ))}
        </>
      ) : null}
    </QueryGate>
  );
}

function Place({ slot }: { slot: RoutineVersionSlotT }): React.ReactElement {
  return (
    <>
      <Body style={{ fontWeight: "700" }}>{groupName(slot) ?? DASH}</Body>
      <Muted>
        {dayOfWeekLabel(slot.dayOfWeek)} · {STR.rtPeriodN} {bnNum(slot.periodNumber)}
      </Muted>
    </>
  );
}

function SlotChanges({ title, slots }: { title: string; slots: RoutineVersionSlotT[] }): React.ReactElement | null {
  if (slots.length === 0) return null;
  return (
    <>
      <Body style={{ fontWeight: "700" }}>{title}</Body>
      {slots.map((s, i) => (
        <Card key={i}>
          <Place slot={s} />
          <Body>{subjectText(s)}</Body>
          <Muted>{timeRange(s)}</Muted>
          {s.isBreak ? null : (
            <Muted>
              {s.teacherName ?? DASH}
              {s.roomName ? ` · ${s.roomName}` : ""}
            </Muted>
          )}
        </Card>
      ))}
    </>
  );
}

function FieldChange({
  field,
  before,
  after,
}: {
  field: string;
  before: RoutineVersionSlotT;
  after: RoutineVersionSlotT;
}): React.ReactElement | null {
  const spec: Record<string, [string, (s: RoutineVersionSlotT) => string]> = {
    subject: [STR.rtSubjectF, subjectText],
    teacher: [STR.rtTeacher, (s) => s.teacherName ?? DASH],
    room: [STR.rtRoom, (s) => s.roomName ?? DASH],
    time: [STR.cmSlotTime, timeRange],
  };
  const entry = spec[field];
  if (!entry) return null;
  const [label, text] = entry;
  return (
    <Body>
      {label}: {text(before)} → {text(after)}
    </Body>
  );
}
