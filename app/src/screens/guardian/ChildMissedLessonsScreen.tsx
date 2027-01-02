/**
 * ChildMissedLessonsScreen (LP-4, D-#828) — every class period the guardian's child missed this academic year
 * (D-#1758: also those with no lesson chosen or no class note), newest first, so the family can go over it at
 * home; `dateKey` shows one day. Server-paged (D-#761). The 13:00 LESSON_MISSED notice lands here (GH-4, D-#1528);
 * each period also shows the class homework and the session's home guide (steps + the classwork items done in
 * class). No teacher is shown (D-#69).
 */
import React from "react";
import { ScrollView, View } from "react-native";
import { useQuery } from "urql";
import { CHILD_MISSED_CLASSES_PAGE_QUERY } from "../../graphql/operations";
import { Screen, Body, Muted, Button, Loader, EmptyState, Notice } from "../../components/ui";
import { ChildSwitcher } from "../../components/ChildSwitcher";
import { Pager } from "../../components/Pager";
import { MissedClassCard } from "../../components/MissedClassCard";
import { useGuardianChild } from "../../state/GuardianChildContext";
import { STR, bnNum, dateHeaderLabel } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { usePageState, PAGE_SIZE } from "../../lib/paging";
import { space } from "../../theme/tokens";

export default function ChildMissedLessonsScreen({
  route,
  navigation,
}: {
  route?: { params?: { studentId?: string; dateKey?: string } };
  navigation: { setParams: (params: { dateKey?: string }) => void };
}): React.ReactElement {
  const { selected, selectChild } = useGuardianChild();
  // GH-4: the 13:00 notice names its own child (refs.studentId).
  const deepLinkedChild = route?.params?.studentId;
  React.useEffect(() => {
    if (deepLinkedChild) selectChild(deepLinkedChild);
  }, [deepLinkedChild, selectChild]);
  const sid = selected?.studentId ?? "";
  const dateKey = route?.params?.dateKey;
  const [page, setPage] = usePageState(`${sid}|${dateKey ?? ""}`);
  const [{ data, fetching, error }] = useQuery({
    query: CHILD_MISSED_CLASSES_PAGE_QUERY,
    variables: { studentId: sid, page, pageSize: PAGE_SIZE, dateKey },
    pause: !selected,
    requestPolicy: "cache-and-network",
  });
  const pg = data?.childMissedLessonsPage;
  const rows = pg?.rows ?? [];

  return (
    <Screen padded={false}>
      <View style={{ padding: space(4), paddingBottom: 0 }}>
        <ChildSwitcher />
      </View>
      <ScrollView contentContainerStyle={{ flexGrow: 1, padding: space(4), gap: space(3) }}>
        <Muted>{STR.gpMissedHint}</Muted>
        {dateKey ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: space(2) }}>
            <Body style={{ fontWeight: "700" }}>{dateHeaderLabel(dateKey)}</Body>
            <Button title={STR.mcSeeAll} variant="secondary" onPress={() => navigation.setParams({ dateKey: undefined })} />
          </View>
        ) : null}
        {!selected || (fetching && !pg) ? <Loader label={STR.loading} /> : null}
        {error ? <Notice message={friendlyError(error)} tone="danger" /> : null}
        {pg && rows.length === 0 && !error ? <EmptyState message={dateKey ? STR.mcDayNone : STR.gpMissedNone} /> : null}
        {rows.map((r, i) => (
          <MissedClassCard key={`${r.dateKey}|${r.periodNumber}|${r.subject}|${i}`} row={r} audience="guardian">
            {/* GH-4 (D-#1528): that day's homework, then each session's home guide + classwork. */}
            {r.homework ? (
              <View style={{ marginTop: space(1) }}>
                <Muted>{STR.gpMissedHomework}:</Muted>
                <Body>
                  {[
                    r.homework.description,
                    r.homework.qCount != null ? `${bnNum(r.homework.qCount)} ${STR.gpMissedHomeworkQs}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Body>
              </View>
            ) : null}
            {r.sessions.map((s) => (
              <View key={`g-${s.chapter}.${s.sessionIndex}`} style={{ marginTop: space(2), gap: 2 }}>
                {s.guide ? (
                  <>
                    <Body style={{ fontWeight: "700" }}>
                      {STR.gpMissedGuide} · {STR.gpMissedGuideTime} {bnNum(s.guide.homeTimeMin)} {STR.gpMissedMinutes}
                    </Body>
                    {s.guide.steps.map((step, i) => (
                      <Body key={i}>
                        {bnNum(i + 1)}. {step}
                      </Body>
                    ))}
                    {s.guide.classworkItems.length > 0 ? (
                      <View style={{ marginTop: space(1) }}>
                        <Muted>{STR.gpMissedClasswork}:</Muted>
                        {s.guide.classworkItems.map((c, i) => (
                          <Body key={i}>
                            • {c.label} — {c.textBn}
                          </Body>
                        ))}
                      </View>
                    ) : null}
                  </>
                ) : (
                  <Muted>{STR.gpMissedNoGuide}</Muted>
                )}
              </View>
            ))}
          </MissedClassCard>
        ))}
        {pg && pg.total > pg.pageSize ? <Pager page={pg.page} pageSize={pg.pageSize} total={pg.total} onPage={setPage} /> : null}
      </ScrollView>
    </Screen>
  );
}
