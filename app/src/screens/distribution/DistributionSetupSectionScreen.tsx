/**
 * Settings of one section: the number per child, the responsible teacher and the children with a
 * different number. None of these touches what was already given.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useMutation, useQuery, type CombinedError } from "urql";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  DISTRIBUTION_SECTION,
  SET_DISTRIBUTION_EXCEPTION,
  SET_DISTRIBUTION_NUMBERS,
  SET_DISTRIBUTION_TEACHER,
  type DistributionNumberInputT,
  type DistributionSectionViewT,
} from "../../graphql/distribution";
import { Body, Button, Card, Chip, ChipRow, Field, H2, Muted, Screen, Select } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { TeacherSelect } from "../../components/selects";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../state/ToastContext";
import { parseCount } from "../../lib/distributionForm";
import { makeSubmitLock } from "../../lib/financeInput";
import { friendlyError } from "../../lib/errors";
import { STR, bnNum } from "../../lib/labels";
import { space } from "../../theme";
import type { DistributionStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<DistributionStackParamList, "DistributionSetupSection">;
type Run = (save: () => Promise<void>) => void;
type Done = (error: CombinedError | undefined) => boolean;

const MAX_QTY = 99;
const NUMBER_PAD = "number-pad" as const;

/** One page per section, so nothing typed for one section is ever saved to another. */
export default function DistributionSetupSectionScreen({ route }: Props): React.ReactElement {
  return <SectionSettings key={route.params.sectionId} sectionId={route.params.sectionId} />;
}

function SectionSettings({ sectionId }: { sectionId: string }): React.ReactElement {
  const { can } = useAuth();
  const toast = useToast();
  const [q, refetch] = useQuery({
    query: DISTRIBUTION_SECTION,
    variables: { sectionId },
    requestPolicy: "cache-and-network",
  });
  const view = q.data?.distributionSection;

  const reload = useCallback((): void => refetch({ requestPolicy: "network-only" }), [refetch]);
  useFocusEffect(reload);

  const lock = useRef(makeSubmitLock()).current;
  const [busy, setBusy] = useState(false);
  const run: Run = (save) =>
    void lock(async () => {
      setBusy(true);
      try {
        await save();
      } finally {
        setBusy(false);
      }
    });

  /** Toast, then read again. Without a connection there is nothing to read and the form stays. */
  const done: Done = (error) => {
    if (error) toast.show(friendlyError(error), "danger");
    else toast.show(STR.saved, "ok");
    if (!error?.networkError) reload();
    return !error;
  };

  return (
    <Screen scroll>
      <QueryGate results={[q]} onRetry={reload} loaderLabel={STR.loading}>
        {!view ? null : !can("distribution:manage") ? (
          <Muted>{STR.errForbiddenWrite}</Muted>
        ) : (
          <>
            <Numbers view={view} run={run} busy={busy || q.fetching} done={done} />
            <Teacher view={view} run={run} busy={busy || q.fetching} done={done} />
            <Exceptions view={view} run={run} busy={busy || q.fetching} done={done} />
          </>
        )}
      </QueryGate>
    </Screen>
  );
}

interface PartProps {
  view: DistributionSectionViewT;
  run: Run;
  busy: boolean;
  done: Done;
}

function Numbers({ view, run, busy, done }: PartProps): React.ReactElement {
  const toast = useToast();
  const [, setNumbers] = useMutation(SET_DISTRIBUTION_NUMBERS);
  /** Only the fields the person touched. The others follow the server. */
  const [typed, setTyped] = useState<Record<string, string>>({});
  const items = view.items;
  const serverOf = (key: string): number => view.numbers.find((n) => n.itemKey === key)?.qty ?? 0;
  const changed = items.filter((i) => {
    const text = typed[i.key];
    return text !== undefined && parseCount(text, MAX_QTY) !== serverOf(i.key);
  });

  // New data: forget what now equals the server, so a later change by someone else shows.
  useEffect(() => {
    setTyped((t) =>
      Object.fromEntries(Object.entries(t).filter(([key, text]) => parseCount(text, MAX_QTY) !== serverOf(key))),
    );
  }, [view.numbers]);

  const save = async (): Promise<void> => {
    const lines: DistributionNumberInputT[] = [];
    for (const item of changed) {
      const qty = parseCount(typed[item.key] ?? "", MAX_QTY);
      if (qty === null) return toast.show(STR.dstBadNumber, "danger");
      lines.push({ itemKey: item.key, qty });
    }
    // Only the changed items go, so another person's change to a different item stays.
    const res = await setNumbers({ sectionId: view.sectionId, lines });
    done(res.error);
  };

  return (
    <Card>
      <H2>{STR.dstSetNumbers}</H2>
      {items.map((item) => (
        <Field
          key={item.key}
          label={item.nameBn}
          value={typed[item.key] ?? String(serverOf(item.key))}
          onChangeText={(text) => setTyped((t) => ({ ...t, [item.key]: text }))}
          keyboardType={NUMBER_PAD}
          maxLength={2}
        />
      ))}
      <Button title={STR.save} loading={busy} disabled={changed.length === 0} onPress={() => run(save)} />
    </Card>
  );
}

function Teacher({ view, run, busy, done }: PartProps): React.ReactElement {
  const [, setTeacher] = useMutation(SET_DISTRIBUTION_TEACHER);
  const save = async (teacherId: string | null): Promise<void> => {
    const res = await setTeacher({ sectionId: view.sectionId, teacherId });
    done(res.error);
  };
  return (
    <Card>
      <H2>{STR.dstSetTeacher}</H2>
      <Body>{view.teacherName ? STR.dstTeacher.replace("{name}", view.teacherName) : STR.dstTeacherNone}</Body>
      <TeacherSelect
        value={view.teacherId ?? ""}
        onChange={(id) => {
          if (id !== view.teacherId) run(() => save(id));
        }}
      />
      <Button title={STR.dstSetTeacherDefault} variant="ghost" disabled={busy || !view.teacherId}
        onPress={() => run(() => save(null))} />
    </Card>
  );
}

function Exceptions({ view, run, busy, done }: PartProps): React.ReactElement {
  const toast = useToast();
  const [, setException] = useMutation(SET_DISTRIBUTION_EXCEPTION);
  const [picked, setStudentId] = useState<string | null>(null);
  // A child who has left this section since being chosen is no longer chosen.
  const studentId = view.children.some((c) => c.studentId === picked) ? picked : null;
  const [itemKey, setItemKey] = useState("");
  const [qtyText, setQtyText] = useState("");

  const nameOf = (key: string): string => view.items.find((i) => i.key === key)?.nameBn ?? key;
  const different = view.children.flatMap((child) =>
    child.cells.filter((c) => c.exception).map((cell) => ({ child, cell })),
  );

  const send = async (vars: { studentId: string; itemKey: string; qty: number | null }): Promise<boolean> => {
    const res = await setException(vars);
    return done(res.error);
  };

  const save = async (): Promise<void> => {
    if (!studentId || !itemKey) return;
    const qty = parseCount(qtyText, MAX_QTY);
    if (qty === null) return toast.show(STR.dstBadNumber, "danger");
    if (await send({ studentId, itemKey, qty })) {
      // The child stays chosen: a new child needs a bag and a bottle.
      setItemKey("");
      setQtyText("");
    }
  };

  return (
    <>
      <H2>{STR.dstSetExceptions}</H2>
      {view.children.length === 0 ? (
        <Muted>{STR.dstNoChildren}</Muted>
      ) : (
        <Card>
          <Muted>{STR.dstSetExceptionHint}</Muted>
          <Select
            label={STR.dstSetStudent}
            value={studentId}
            options={view.children.map((c) => ({ label: c.name, value: c.studentId, hint: c.schoolId }))}
            onChange={(id) => {
              setStudentId(id);
              setQtyText("");
            }}
            searchable
          />
          <ChipRow>
            {view.items.map((i) => (
              <Chip
                key={i.key}
                label={i.nameBn}
                selected={itemKey === i.key}
                onPress={() => {
                  setItemKey(i.key);
                  setQtyText("");
                }}
              />
            ))}
          </ChipRow>
          <Field label={STR.dstSetQty} value={qtyText} onChangeText={setQtyText} keyboardType={NUMBER_PAD} maxLength={2} />
          <Button title={STR.save} loading={busy} disabled={!studentId || !itemKey || !qtyText.trim()}
            onPress={() => run(save)} />
        </Card>
      )}
      {different.map(({ child, cell }) => (
        <Card key={`${child.studentId}|${cell.itemKey}`}>
          <Body>{child.name}</Body>
          <Muted>{child.schoolId}</Muted>
          <Body>{`${nameOf(cell.itemKey)} · ${STR.dstSetQty}: ${bnNum(cell.planned)}`}</Body>
          <View style={{ marginTop: space(2) }}>
            <Button title={STR.dstSetExceptionClear} variant="ghost" disabled={busy}
              onPress={() => run(async () => void (await send({ studentId: child.studentId, itemKey: cell.itemKey, qty: null })))} />
          </View>
        </Card>
      ))}
    </>
  );
}
