/**
 * RoutineHomeScreen (R-3) — routine landing. Anyone with `routine:read` can view
 * their own routine, a section's grid, or a Quran/Arabic group's grid; holders of
 * `routine:manage` (Principal/Office) also get the editor entry points.
 */
import React from "react";
import { View, ScrollView } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useQuery } from "urql";
import { SUBJECT_GROUPS_QUERY } from "../../graphql/operations";
import type { RoutineStackParamList } from "../../navigation/types";
import { Screen, Body, Muted, Card, Button, Badge } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { ClassSectionDashboard } from "../../components/ClassSectionDashboard";
import { STR, periodTrackLabel, getActiveLang } from "../../lib/labels";
import { useSectionContext } from "../../state/SectionContext";
import { useAuth } from "../../auth/AuthContext";
import { space } from "../../theme/tokens";

type Props = NativeStackScreenProps<RoutineStackParamList, "RoutineHome">;

export default function RoutineHomeScreen({ navigation }: Props): React.ReactElement {
  const { selection, hasSection } = useSectionContext();
  const { role, user, can } = useAuth();
  const lang = getActiveLang();
  // PM catalogue actions (D-#790–#801) — the old routine:manage covered all of these.
  const canViewAll = can("routine:view_all"); // live board + master grid
  const canSettings = can("routine:settings"); // bell schedule
  const canCalendar = can("routine:edit_calendar"); // holidays
  const canNotesAll = can("class_note:view_all"); // note report + notes admin
  const canEdit = can("routine:edit"); // routine editor
  const canCover = can("cover:assign"); // slot cover
  const [groupsQ, refetchGroups] = useQuery({ query: SUBJECT_GROUPS_QUERY, variables: { track: null } });
  const sectionLabel = lang === "en" ? selection.sectionCode ?? selection.sectionNameBn : selection.sectionNameBn;
  const routineTitle = sectionLabel ?? STR.rtSectionRoutine;

  return (
    <Screen padded={false}>
      <View style={{ padding: space(4), paddingBottom: 0 }}>
        <ClassSectionDashboard />
      </View>
      <ScrollView contentContainerStyle={{ padding: space(4), gap: space(3) }}>
        <Button title={STR.rtMyRoutine} onPress={() => navigation.navigate("MyRoutine")} />
        {can("routine:view") ? (
          <Button title={STR.rvTitle} variant="secondary" onPress={() => navigation.navigate("RoutineVersions")} />
        ) : null}
        {user?.id ? (
          <Button
            title={STR.clMyLoad}
            variant="secondary"
            onPress={() =>
              navigation.navigate("TeacherClassLoadDetail", { teacherId: user.id, teacherName: user.name ?? undefined })
            }
          />
        ) : null}
        {canViewAll ? (
          <>
            <Button title={STR.lcbBoardTitle} onPress={() => navigation.navigate("LiveClassBoard")} />
            <Button title={STR.rtMasterGrid} onPress={() => navigation.navigate("RoutineMaster")} />
          </>
        ) : null}
        {canSettings ? (
          <Button title={STR.rtBellSchedule} variant="secondary" onPress={() => navigation.navigate("BellSchedule")} />
        ) : null}
        {canCalendar ? (
          <>
            <Button title={STR.hxManage} variant="secondary" onPress={() => navigation.navigate("Holidays")} />
            <Button title={STR.apManage} variant="secondary" onPress={() => navigation.navigate("AcademicPauses")} />
          </>
        ) : null}
        {canNotesAll ? (
          <>
            <Button title={STR.rtNoteReportTitle} variant="secondary" onPress={() => navigation.navigate("ClassNoteReport")} />
            <Button title={STR.cnClassNotesAdmin} variant="secondary" onPress={() => navigation.navigate("ClassNotesAdmin")} />
          </>
        ) : null}

        <Card>
          <Body style={{ fontWeight: "700", marginBottom: space(2) }}>{STR.rtSectionRoutine}</Body>
          {hasSection && selection.sectionId ? (
            <View style={{ gap: space(2) }}>
              <Muted>{sectionLabel ?? selection.sectionId}</Muted>
              <Button
                title={STR.rtView}
                variant="secondary"
                onPress={() =>
                  navigation.navigate("GroupRoutine", {
                    groupType: "section",
                    groupId: selection.sectionId!,
                    title: routineTitle,
                  })
                }
              />
              <Button
                title={STR.rtClassNote}
                variant="secondary"
                onPress={() =>
                  navigation.navigate("DailyNote", {
                    groupType: "section",
                    groupId: selection.sectionId!,
                    title: routineTitle,
                  })
                }
              />
              {canEdit ? (
                <Button
                  title={STR.rtEdit}
                  variant="secondary"
                  onPress={() =>
                    navigation.navigate("RoutineEditor", {
                      groupType: "section",
                      groupId: selection.sectionId!,
                      title: routineTitle,
                    })
                  }
                />
              ) : null}
              {canCover ? (
                <Button
                  title={STR.rtCover}
                  variant="secondary"
                  onPress={() =>
                    navigation.navigate("CoverManage", {
                      groupType: "section",
                      groupId: selection.sectionId!,
                      title: routineTitle,
                    })
                  }
                />
              ) : null}
            </View>
          ) : (
            <Muted>{STR.pickSection}</Muted>
          )}
        </Card>

        <Body style={{ fontWeight: "700", marginTop: space(2) }}>{STR.rtSubjectGroups}</Body>
        <QueryGate result={groupsQ} onRetry={() => refetchGroups({ requestPolicy: "network-only" })}>
        {groupsQ.data && (groupsQ.data.subjectGroups ?? []).length === 0 ? <Muted>{STR.empty}</Muted> : null}
        {(groupsQ.data?.subjectGroups ?? []).map((g) => (
          <Card key={g.id}>
            {/* Wraps: a long group code (ARABIC_QURANIC_ARABIC_MIXED) is an unshrinkable
                badge, and beside it the name was crushed to one word per line on a phone.
                The name keeps a minimum width; the badge moves under it when they don't fit. */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
              <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 }}>
                <Body style={{ fontWeight: "700" }}>{g.nameBn}</Body>
                <Muted>
                  {periodTrackLabel(g.track)} · {g.level}
                </Muted>
              </View>
              <Badge text={g.code} tone="brand" />
            </View>
            {/* Wraps too — four buttons do not fit one phone-width row. */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
              <Button
                title={STR.rtView}
                variant="secondary"
                onPress={() => navigation.navigate("GroupRoutine", { groupType: "subjectgroup", groupId: g.id, title: g.nameBn })}
              />
              <Button
                title={STR.rtClassNote}
                variant="secondary"
                onPress={() => navigation.navigate("DailyNote", { groupType: "subjectgroup", groupId: g.id, title: g.nameBn })}
              />
              {canEdit ? (
                <Button
                  title={STR.rtEdit}
                  variant="secondary"
                  onPress={() => navigation.navigate("RoutineEditor", { groupType: "subjectgroup", groupId: g.id, title: g.nameBn })}
                />
              ) : null}
              {canCover ? (
                <Button
                  title={STR.rtCover}
                  variant="secondary"
                  onPress={() => navigation.navigate("CoverManage", { groupType: "subjectgroup", groupId: g.id, title: g.nameBn })}
                />
              ) : null}
            </View>
          </Card>
        ))}
        </QueryGate>
      </ScrollView>
    </Screen>
  );
}
