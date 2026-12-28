/**
 * RoutineVersionsScreen (RV-1) — list of routine versions for the current academic year.
 * 
 * Shows versions with status badges, allows creating new drafts (routine:edit),
 * and navigates to detail views. Newest start first as returned by server.
 */
import React, { useState } from "react";
import { View, ScrollView, Pressable } from "react-native";
import { useQuery, useMutation } from "urql";
import { StackNavigationProp } from "@react-navigation/stack";
import { ACADEMIC_YEARS_QUERY, ROUTINE_VERSIONS_QUERY, CREATE_ROUTINE_VERSION } from "../../graphql/operations";
import { ROUTINE_VERSIONS_QUERY as RoutineVersionsQuery, CREATE_ROUTINE_VERSION as CreateRoutineVersion } from "../../graphql/routineVersions";
import type { RoutineStackParamList } from "../../navigation/types";
import type { RoutineVersionT } from "../../graphql/routineVersions";
import { Screen, Body, Muted, Card, Button, Badge, Loader, Notice } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { STR, rvTitle, rvNumber, rvLive, rvUpcoming, rvSuperseded, rvDraft, rvFrom, rvEmpty, rvNew } from "../../lib/labels";
import { useAuth } from "../../auth/AuthContext";
import { DateField } from "../../components/DateField";
import { space } from "../../theme/tokens";
import { friendlyError } from "../../lib/errors";

type Props = StackNavigationProp<RoutineStackParamList, "RoutineVersions">;

const stateBadgeTones = {
  LIVE: "ok" as const,
  UPCOMING: "muted" as const,
  SUPERSEDED: "warn" as const,
  DRAFT: "brand" as const,
};

const stateLabels = {
  LIVE: rvLive,
  UPCOMING: rvUpcoming,
  SUPERSEDED: rvSuperseded,
  DRAFT: rvDraft,
};

export default function RoutineVersionsScreen({ navigation }: { navigation: Props }): React.ReactElement {
  const { can } = useAuth();
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [createVars, setCreateVars] = useState({
    title: "",
    note: "",
    effectiveFrom: "",
  });

  // Get current academic year
  const [academicYearsQ] = useQuery({ query: ACADEMIC_YEARS_QUERY });
  const currentAcademicYear = academicYearsQ.data?.academicYears?.find((year) => year.current);
  
  // Get versions for current year (or selected year)
  const [versionsQ, refetchVersions] = useQuery({
    query: ROUTINE_VERSIONS_QUERY,
    variables: { academicYearId: currentAcademicYear?.id || "" },
    pause: !currentAcademicYear?.id,
  });

  // Create new version mutation
  const [createResult, createVersion] = useMutation(CreateRoutineVersion);

  const handleCreateVersion = () => {
    if (!createVars.title || !createVars.effectiveFrom) return;
    
    createVersion({
      academicYearId: currentAcademicYear?.id || "",
      title: createVars.title,
      note: createVars.note || undefined,
      effectiveFrom: createVars.effectiveFrom,
    }).then(() => {
      setShowCreateForm(false);
      setCreateVars({ title: "", note: "", effectiveFrom: "" });
      refetchVersions({ requestPolicy: "network-only" });
    });
  };

  const handleVersionPress = (version: RoutineVersionT) => {
    navigation.navigate("RoutineVersionDetail", { id: version.id });
  };

  const canEdit = can("routine:edit");

  if (!currentAcademicYear) {
    return (
      <Screen padded={false}>
        <View style={{ padding: space(4) }}>
          <Loader />
        </View>
      </Screen>
    );
  }

  return (
    <Screen padded={false}>
      <ScrollView contentContainerStyle={{ padding: space(4), gap: space(3) }}>
        {/* Header */}
        <View style={{ gap: space(2) }}>
          <Body style={{ fontWeight: "700", fontSize: 20 }}>{rvTitle}</Body>
          <Muted>{currentAcademicYear.label}</Muted>
        </View>

        {/* Create new version button (for editors) */}
        {canEdit && (
          <Button
            title={rvNew}
            variant="secondary"
            onPress={() => setShowCreateForm(!showCreateForm)}
          />
        )}

        {/* Create new version form (collapsible) */}
        {showCreateForm && canEdit && (
          <Card>
            <View style={{ gap: space(3) }}>
              <DateField
                label={rvFrom}
                value={createVars.effectiveFrom}
                onChange={(date) => setCreateVars({ ...createVars, effectiveFrom: date || "" })}
              />
              <Body style={{ fontWeight: "700" }}>{STR.rtName}</Body>
              <View style={{ height: 40, borderWidth: 1, borderRadius: 4, padding: 8 }}>
                <Body>{createVars.title}</Body>
              </View>
              <Body style={{ fontWeight: "700" }}>{STR.rvNote}</Body>
              <View style={{ height: 80, borderWidth: 1, borderRadius: 4, padding: 8 }}>
                <Body>{createVars.note}</Body>
              </View>
              <View style={{ flexDirection: "row", gap: space(2) }}>
                <Button
                  title={STR.save}
                  onPress={handleCreateVersion}
                  disabled={!createVars.title || !createVars.effectiveFrom}
                />
                <Button
                  title={STR.cancel}
                  variant="secondary"
                  onPress={() => setShowCreateForm(false)}
                />
              </View>
            </View>
          </Card>
        )}

        {/* Versions list */}
        <QueryGate result={versionsQ} onRetry={() => refetchVersions({ requestPolicy: "network-only" })}>
          {versionsQ.data && versionsQ.data.routineVersions.length === 0 ? (
            <Notice message={rvEmpty} tone="info" />
          ) : null}
          
          {(versionsQ.data?.routineVersions ?? []).map((version) => (
            <Pressable
              key={version.id}
              onPress={() => handleVersionPress(version)}
              style={{ borderRadius: 8 }}
            >
              <Card>
                <View style={{ gap: space(2) }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" }}>
                    <Body style={{ fontWeight: "700" }}>
                      {version.number ? rvNumber.replace("{n}", version.number.toString()) : version.title}
                    </Body>
                    <Badge text={stateLabels[version.state as keyof typeof stateLabels] || version.status} tone={stateBadgeTones[version.state as keyof typeof stateBadgeTones] || "muted"} />
                  </View>
                  
                  <Muted>{new Date(version.effectiveFrom).toLocaleDateString()}</Muted>
                  
                  {version.note && (
                    <Body style={{ fontSize: 14, color: "#666" }}>{version.note}</Body>
                  )}
                </View>
              </Card>
            </Pressable>
          ))}
        </QueryGate>

        {/* Loading state */}
        {versionsQ.fetching && <Loader />}

        {/* Error state */}
        {versionsQ.error && (
          <Notice message={friendlyError(versionsQ.error)} tone="danger" />
        )}
      </ScrollView>
    </Screen>
  );
}