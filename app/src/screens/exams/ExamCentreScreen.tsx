/**
 * ExamCentreScreen — "পরীক্ষা কেন্দ্র" (Exam centre): the EXAM-DAY work only (owner rulings 20 Dec 2026).
 *
 *   আজকের পরীক্ষা · প্রশ্নপত্র বিতরণ · খাতা সংগ্রহ · প্রস্তুতি, over one exam and one day (a day picker).
 *
 *   · Principal and Office (`exam_results:assign`) work on every room; a supervisor (`exam_results:supervise`)
 *     sees every room with no action button; a plain teacher sees only their own room(s) and no Setup tab.
 *   · Scripts are NOT a second flow: collecting them is the existing room envelope chain (the invigilator hands the
 *     scripts in with the absentees, the Office counts them), shown here per room.
 *   · Checking, marks and results are in "খাতা দেখা ও নম্বর" (ExamCheckingScreen), not here.
 *
 * The tab, exam and day live in the route params, so a deep link and the back button work.
 */
import React, { useCallback, useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useQuery } from "urql";
import { CURRENT_EXAM_ID_QUERY, EXAMS_QUERY } from "../../graphql/operations";
import { EXAM_CENTRE_DAY } from "../../graphql/examCentre";
import { Body, Card, Chip, Loader, Muted, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthContext";
import { STR, dhakaDateKey, examTermLabel, isoDateLabel } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { centreAccess, centreBadges, defaultCentreDay, resolveCentreTab, type CentreTab } from "../../lib/examCentre";
import { space } from "../../theme/tokens";
import type { ExamsStackParamList } from "../../navigation/types";
import { CollectTab, PapersTab, SetupTab, TodayTab } from "./centre/CentreTabs";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamCentre">;

const tabLabel = (t: CentreTab): string =>
  t === "today" ? STR.xcTabToday : t === "papers" ? STR.xcTabPapers : t === "collect" ? STR.xcTabCollect : STR.xcTabSetup;

/** Re-read every 30 s while open: the Office hands the envelope and counts scripts on another phone. */
const REFRESH_MS = 30_000;

export default function ExamCentreScreen({ route, navigation }: Props): React.ReactElement {
  const { can } = useAuth();
  const access = centreAccess(can);

  const [examsQ] = useQuery({ query: EXAMS_QUERY, variables: { academicYearId: null } });
  const exams = examsQ.data?.exams ?? [];
  const [curQ] = useQuery({ query: CURRENT_EXAM_ID_QUERY });
  const [picked, setPicked] = useState<string | null>(null);
  const examId = picked ?? route.params?.examId ?? curQ.data?.currentExamId ?? exams[0]?.id ?? null;
  const tab = resolveCentreTab(route.params?.tab, access);
  const dateKey = route.params?.dateKey ?? null;

  const [dayQ, reexec] = useQuery({
    query: EXAM_CENTRE_DAY,
    variables: { examId: examId ?? "", dateKey },
    pause: !examId || !access.area,
  });
  const refresh = useCallback(() => reexec({ requestPolicy: "network-only" }), [reexec]);
  useEffect(() => {
    if (!examId || !access.area) return undefined;
    const id = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(id);
  }, [examId, access.area, refresh]);

  const day = dayQ.data?.examCentreDay ?? null;
  // No day asked for and today has no sitting: open the next day that has one (or the last).
  useEffect(() => {
    if (dateKey || !day || day.days.length === 0) return;
    const d = defaultCentreDay(day.days, day.dateKey || dhakaDateKey());
    if (d !== day.dateKey) navigation.setParams({ dateKey: d });
  }, [dateKey, day, navigation]);

  if (!access.area) {
    return (
      <Screen>
        <Notice message={STR.noPermission} tone="danger" />
      </Screen>
    );
  }
  if (examsQ.fetching && !examsQ.data) {
    return (
      <Screen>
        <Loader label={STR.loading} />
      </Screen>
    );
  }

  const badges = day ? centreBadges(day.rooms) : { papers: 0, collect: 0 };
  const today = dhakaDateKey();
  const badgeOf = (t: CentreTab): string => {
    const n = t === "papers" ? badges.papers : t === "collect" ? badges.collect : 0;
    return n > 0 ? ` (${n})` : "";
  };

  return (
    <Screen scroll>
      <View>
        <Body style={{ fontWeight: "700", fontSize: 18 }}>{STR.xcNav}</Body>
        <Muted style={{ fontSize: 12 }}>{STR.xcSub}</Muted>
      </View>

      {exams.length === 0 ? (
        <Card>
          <Muted>{STR.xcNoExam}</Muted>
        </Card>
      ) : (
        <Card>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
            {exams.map((e) => (
              <Chip
                key={e.id}
                label={`${e.name} · ${examTermLabel(e.term)}`}
                selected={e.id === examId}
                onPress={() => {
                  setPicked(e.id);
                  navigation.setParams({ examId: e.id, dateKey: undefined });
                }}
              />
            ))}
          </View>
          {day && day.days.length > 0 ? (
            <View style={{ marginTop: space(2), gap: space(1) }}>
              <Muted>{STR.xcDayLabel}</Muted>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space(2) }}>
                {day.days.map((d) => (
                  <Chip
                    key={d}
                    label={`${isoDateLabel(d)}${d === today ? ` · ${STR.xcToday}` : ""}`}
                    selected={d === day.dateKey}
                    onPress={() => navigation.setParams({ dateKey: d })}
                  />
                ))}
              </ScrollView>
            </View>
          ) : null}
        </Card>
      )}

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space(2) }}>
        {access.tabs.map((t) => (
          <Chip key={t} label={`${tabLabel(t)}${badgeOf(t)}`} selected={t === tab} onPress={() => navigation.setParams({ tab: t })} />
        ))}
      </ScrollView>

      {access.readOnly ? <Notice message={STR.xcReadOnly} tone="info" /> : null}
      {!access.office && !access.readOnly ? <Notice message={STR.xcOwnOnly} tone="info" /> : null}
      {dayQ.error ? <Notice message={friendlyError(dayQ.error)} tone="danger" /> : null}

      {!day ? (
        dayQ.fetching ? <Loader label={STR.loading} /> : null
      ) : tab === "today" ? (
        <TodayTab day={day} access={access} onChanged={refresh} />
      ) : tab === "papers" ? (
        <PapersTab day={day} access={access} onChanged={refresh} />
      ) : tab === "collect" ? (
        <CollectTab day={day} access={access} onChanged={refresh} />
      ) : (
        <SetupTab day={day} access={access} onChanged={refresh} />
      )}
    </Screen>
  );
}
