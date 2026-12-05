/**
 * StaffCourseHomeScreen — list of Phonics course chapters in order.
 * Shows chapter number, titleBn (large), titleEn (small), read tick, quiz score.
 * Tap → StaffCourseChapterScreen.
 */
import React from "react";
import { View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery } from "urql";
import { STAFF_COURSE_CHAPTERS_QUERY, type StaffCourseChaptersData } from "../../graphql/staffCourse";
import {
  Screen,
  Card,
  Body,
  Muted,
  H2,
  Badge,
  Loader,
  EmptyState,
} from "../../components/ui";
import { STR, bnNum } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { space } from "../../theme";
import type { StaffCourseStackParamList } from "../../navigation/types";

type Nav = NativeStackNavigationProp<StaffCourseStackParamList>;

export default function StaffCourseHomeScreen(): React.ReactElement {
  const nav = useNavigation<Nav>();
  const [{ data, fetching, error }] = useQuery<StaffCourseChaptersData>({
    query: STAFF_COURSE_CHAPTERS_QUERY,
  });

  const chapters = data?.staffCourseChapters ?? [];

  if (fetching) return <Screen><Loader /></Screen>;
  if (error) return <Screen><EmptyState message={friendlyError(error)} /></Screen>;
  if (chapters.length === 0) return <Screen><EmptyState message={STR.pcNoChapters} /></Screen>;

  return (
    <Screen scroll>
      <H2>{STR.pcHomeTitle}</H2>
      {chapters.map((ch) => (
        <Card
          key={ch.key}
          onPress={() => nav.navigate("StaffCourseChapter", { key: ch.key })}
        >
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space(3), alignItems: "center" }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Body style={{ fontWeight: "700", fontSize: 18, marginBottom: 2 }}>
                {bnNum(ch.order)}. {ch.titleBn}
              </Body>
              <Muted style={{ fontSize: 13 }}>{ch.titleEn}</Muted>
            </View>
            <View style={{ alignItems: "flex-end", gap: 2 }}>
              {ch.readAt ? (
                <Badge text={STR.pcRead} tone="ok" />
              ) : null}
              {ch.quizScore !== null && ch.quizTotal !== null ? (
                <Badge text={`${bnNum(ch.quizScore)}/${bnNum(ch.quizTotal)}`} tone="muted" />
              ) : null}
            </View>
          </View>
        </Card>
      ))}
    </Screen>
  );
}
