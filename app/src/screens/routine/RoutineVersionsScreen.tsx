/**
 * RoutineVersionsScreen — the numbered routine versions of an academic year, newest
 * start first (as the server returns them). `routine:view` sees published versions;
 * `routine:edit` also sees drafts and makes new ones.
 */
import React, { useState } from "react";
import { ScrollView, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import { ACADEMIC_YEARS_QUERY } from "../../graphql/operations";
import { CREATE_ROUTINE_VERSION, ROUTINE_VERSIONS_QUERY } from "../../graphql/routineVersions";
import type { RoutineStackParamList } from "../../navigation/types";
import { Screen, Body, Muted, Card, Button, Chip, ChipRow, Field, ErrorBanner } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { DateField } from "../../components/DateField";
import { useAuth } from "../../auth/AuthContext";
import { STR } from "../../lib/labels";
import { space } from "../../theme/tokens";
import { RoutineVersionHeader } from "./RoutineVersionHeader";
import { routineVersionError } from "./routineVersionError";

type Props = NativeStackScreenProps<RoutineStackParamList, "RoutineVersions">;

export default function RoutineVersionsScreen({ navigation }: Props): React.ReactElement {
  const { can } = useAuth();
  const canEdit = can("routine:edit");
  const [yearsQ, refetchYears] = useQuery({ query: ACADEMIC_YEARS_QUERY });
  const years = yearsQ.data?.academicYears ?? [];
  const [pickedYear, setPickedYear] = useState<string | null>(null);
  const yearId = pickedYear ?? (years.find((y) => y.current) ?? years[0])?.id ?? "";
  const [q, refetch] = useQuery({
    query: ROUTINE_VERSIONS_QUERY,
    variables: { academicYearId: yearId },
    pause: !yearId,
    requestPolicy: "cache-and-network",
  });
  const rows = q.data?.routineVersions ?? [];

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4), gap: space(3) }}>
        {years.length > 1 ? (
          <ChipRow>
            {years.map((y) => (
              <Chip key={y.id} label={y.label} selected={y.id === yearId} onPress={() => setPickedYear(y.id)} />
            ))}
          </ChipRow>
        ) : null}

        {canEdit && yearId ? (
          <NewVersionForm key={yearId} academicYearId={yearId} onCreated={() => refetch({ requestPolicy: "network-only" })} />
        ) : null}

        <QueryGate
          results={[yearsQ, q]}
          onRetry={() => {
            refetchYears({ requestPolicy: "network-only" });
            if (yearId) refetch({ requestPolicy: "network-only" });
          }}
        >
          {rows.length === 0 ? <Muted>{STR.rvEmpty}</Muted> : null}
          {rows.map((v) => (
            <RoutineVersionHeader
              key={v.id}
              version={v}
              onPress={() => navigation.navigate("RoutineVersionDetail", { id: v.id })}
            />
          ))}
        </QueryGate>
      </ScrollView>
    </Screen>
  );
}

function NewVersionForm({
  academicYearId,
  onCreated,
}: {
  academicYearId: string;
  onCreated: () => void;
}): React.ReactElement {
  const [createState, create] = useMutation(CREATE_ROUTINE_VERSION);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [from, setFrom] = useState("");
  const [error, setError] = useState<string | null>(null);

  const close = (): void => {
    setOpen(false);
    setTitle("");
    setNote("");
    setFrom("");
    setError(null);
  };

  const onSave = async (): Promise<void> => {
    setError(null);
    const res = await create({ academicYearId, title: title.trim(), note: note.trim() || null, effectiveFrom: from });
    if (res.error) {
      setError(routineVersionError(res.error));
      return;
    }
    close();
    onCreated();
  };

  if (!open) return <Button title={STR.rvNew} variant="secondary" onPress={() => setOpen(true)} />;

  return (
    <Card>
      <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.rvNew}</Body>
      <Field label={STR.rvName} value={title} onChangeText={setTitle} autoCapitalize="sentences" />
      <Field label={STR.rvNote} value={note} onChangeText={setNote} multiline autoCapitalize="sentences" />
      <DateField label={STR.rvStart} value={from} onChange={setFrom} />
      {error ? <ErrorBanner message={error} /> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
        <Button
          title={STR.save}
          onPress={() => void onSave()}
          loading={createState.fetching}
          disabled={!title.trim() || !from}
        />
        <Button title={STR.cancel} variant="secondary" onPress={close} disabled={createState.fetching} />
      </View>
    </Card>
  );
}
