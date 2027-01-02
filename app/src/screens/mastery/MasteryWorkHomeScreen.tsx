/**
 * MasteryWorkHomeScreen (M-2, mock T1/T3 entry) — pick a শাখা and subject, see its work
 * sheets (newest first, paged — D-#761), open one to enter marks, or start a new one.
 *
 * Param-free: the drawer leaf reaches it with no params. The server refuses a section ×
 * subject the routine does not give the caller (unless they hold mastery:edit_all), so the
 * list is the caller's own classes from useAccessibleClasses.
 */
import React, { useMemo, useState, useEffect } from "react";
import { View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useQuery } from "urql";
import { HW_SUBJECTS, subjectsForClassLevel } from "@scd/shared";
import { MASTERY_LOOP_POLICY_QUERY, MASTERY_PAPERS_PAGE_QUERY, type MasteryPaperRow } from "../../graphql/mastery";
import { MY_ROUTINE_QUERY } from "../../graphql/operations";
import { firstTaughtSection, taughtSubject } from "../../lib/taughtPair";
import { Screen, Card, Body, Muted, Badge, Button, Chip, ChipRow, Loader, EmptyState, Notice } from "../../components/ui";
import { useAccessibleClasses } from "../../components/ClassSectionDashboard";
import { useMasteryLevelLabels } from "../../lib/useMasteryLevelLabels";
import { levelFill } from "./masteryStateUi";
import { STR, bnNum, classLevelLabel, hwSubjectLabel, masterySourceLabel } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { openPdf } from "../../lib/pdf";
import { useAuth } from "../../auth/AuthContext";
import { space } from "../../theme";
import type { MasteryStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<MasteryStackParamList, "MasteryWork">;

const sourceLabel = masterySourceLabel;

export default function MasteryWorkHomeScreen({ navigation }: Props): React.ReactElement {
  const lv = useMasteryLevelLabels();
  const { can } = useAuth();
  const canCreate = can("mastery:create");
  const { myClasses, fetching: classesFetching } = useAccessibleClasses({ viewAll: "mastery:edit_all" });
  const sections = useMemo(
    () =>
      myClasses.flatMap((c) =>
        c.sections.map((s) => ({ id: s.id, level: c.cls.level, label: `${classLevelLabel(c.cls.level)} · ${s.nameBn}` })),
      ),
    [myClasses],
  );
  const [sectionId, setSectionId] = useState<string | null>(null);
  const [pickedSubject, setSubject] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  // AL-6b: the in-class work sheet ("ক্লাসের কাজ") exists only with the 2027 release switch on (§3.6).
  const [loopQ] = useQuery({ query: MASTERY_LOOP_POLICY_QUERY });
  const loopOn = loopQ.data?.masteryPolicy?.resolved?.academicLoop2027On === true;
  const [printMsg, setPrintMsg] = useState<string | null>(null);
  // Until the caller picks, start on a section × subject their own routine gives them.
  const [routineQ] = useQuery({ query: MY_ROUTINE_QUERY });
  const slots = routineQ.data?.myRoutineSlots ?? [];
  const active = sectionId ?? firstTaughtSection(sections, (s) => subjectsForClassLevel(HW_SUBJECTS, s.level), slots) ?? sections[0]?.id ?? null;
  const activeLevel = sections.find((s) => s.id === active)?.level ?? null;
  const subject: string = pickedSubject ?? (active ? taughtSubject(active, subjectsForClassLevel(HW_SUBJECTS, activeLevel), slots) : null) ?? "MATH";

  const [{ data, fetching, error }, refetch] = useQuery({
    query: MASTERY_PAPERS_PAGE_QUERY,
    variables: { sectionId: active ?? "", subject, page, pageSize: 20 },
    pause: !active || routineQ.fetching,
    requestPolicy: "cache-and-network",
  });
  const pg = data?.masteryPapersPage as { rows: MasteryPaperRow[]; total: number; page: number; pageSize: number } | undefined;
  // Back from a child screen (entry, sheet, action) must show what changed there.
  useEffect(() => {
    const unsub = navigation.addListener("focus", () => refetch({ requestPolicy: "network-only" }));
    return unsub;
  }, [navigation, refetch]);

  const rows = pg?.rows ?? [];
  const pages = pg ? Math.max(1, Math.ceil(pg.total / pg.pageSize)) : 1;

  if (classesFetching || routineQ.fetching) {
    return (
      <Screen>
        <Loader />
      </Screen>
    );
  }
  if (sections.length === 0) {
    return (
      <Screen>
        <EmptyState message={STR.msNoReach} />
      </Screen>
    );
  }

  return (
    <Screen scroll>
      <Muted>{STR.msPickSection}</Muted>
      <ChipRow>
        {sections.map((s) => (
          <Chip key={s.id} label={s.label} selected={s.id === active} onPress={() => { setSectionId(s.id); setPage(1); }} />
        ))}
      </ChipRow>
      <ChipRow>
        {/* Sheets follow the routine / homework subjects; ICT, BAN2, ENG2 joined them in YC-3 (D-#1480), for Class 6 and above only. */}
        {subjectsForClassLevel(HW_SUBJECTS, activeLevel).map((s) => (
          <Chip key={s} label={hwSubjectLabel(s)} selected={s === subject} onPress={() => { setSubject(s); setPage(1); }} />
        ))}
      </ChipRow>

      {/* The four views below all read on mastery:view (owner rule 2026-10-25). */}
      {active && can("mastery:view") ? (
        <View style={{ flexDirection: "row", gap: space(2), flexWrap: "wrap" }}>
          <Button title={STR.msHeatmap} variant="secondary" onPress={() => navigation.navigate("MasteryHeatmap", { sectionId: active, subject })} />
          <Button title={STR.msQuality} variant="secondary" onPress={() => navigation.navigate("MasteryQuality", { sectionId: active, subject })} />
          <Button title={STR.msAssignment} variant="secondary" onPress={() => navigation.navigate("MasteryAssignment", { sectionId: active, subject })} />
          <Button title={STR.msActions} variant="secondary" onPress={() => navigation.navigate("MasteryActions", { sectionId: active, subject })} />
        </View>
      ) : null}

      {/* AL-8: the weekly suggestion for this শাখা (every subject teacher of the week, the class teacher, the Office),
          and the Office / Principal's view of every শাখা. Only with the 2027 release switch on (§3.6). */}
      {loopOn && active && (can("assignment:suggest") || can("assignment:view_all")) ? (
        <View style={{ flexDirection: "row", gap: space(2), flexWrap: "wrap" }}>
          <Button title={STR.al8WeekButton} variant="secondary" onPress={() => navigation.navigate("AssignmentWeekReview", { sectionId: active })} />
          {can("assignment:view_all") ? <Button title={STR.al8OfficeButton} variant="secondary" onPress={() => navigation.navigate("AssignmentOfficeWeeks")} /> : null}
        </View>
      ) : null}

      {canCreate && active && activeLevel !== null ? (
        <View style={{ flexDirection: "row", gap: space(2), flexWrap: "wrap" }}>
          <Button
            title={STR.msNewSheet}
            onPress={() => navigation.navigate("MasteryNewPaper", { sectionId: active, subject, classLevel: activeLevel })}
          />
          {/* PR-D (D-#1322): an extra tailored homework for the weak children of this শাখা × subject. */}
          <Button title={STR.msExtraButton} variant="secondary" onPress={() => navigation.navigate("MasteryExtraHomework", { sectionId: active, subject })} />
          {/* AL-6b: in-class work, marked in the period — never printed for home, never a tracker item. */}
          {loopOn ? (
            <Button title={STR.al6CwButton} variant="secondary" onPress={() => navigation.navigate("MasteryNewPaper", { sectionId: active, subject, classLevel: activeLevel, source: "CW" })} />
          ) : null}
        </View>
      ) : null}

      {error ? <Notice message={friendlyError(error)} tone="danger" /> : null}
      {printMsg ? <Notice message={printMsg} tone="danger" /> : null}
      {fetching && rows.length === 0 ? <Loader /> : null}
      {!fetching && !error && rows.length === 0 ? <EmptyState message={STR.msNoSheets} /> : null}

      {rows.map((p) => (
        <Card key={p.paperId}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space(2), flexWrap: "wrap" }}>
            <Body style={{ fontWeight: "700", flexShrink: 1 }}>
              {sourceLabel(p.source)} · {p.date}
              {p.title ? ` · ${p.title}` : ""}
            </Body>
            <View style={{ flexDirection: "row", gap: space(1) }}>
              {p.extra ? <Badge text={STR.msExtraBadge} tone="info" /> : null}
              <Badge text={p.entryState === "CONFIRMED" ? STR.msConfirmed : STR.msOpen} tone={p.entryState === "CONFIRMED" ? "ok" : "gold"} />
            </View>
          </View>
          <Muted>
            {p.workNo ? `${p.workNo} · ` : ""}
            {p.paperId} · {p.source === "RUBRIC" ? `${levelFill(STR.msRubricLos, lv)}: ${bnNum(p.rubricLoCodes.length)}` : `${STR.msItems}: ${bnNum(p.items.length)} · ${bnNum(p.totalMarks)}`}
          </Muted>
          <View style={{ flexDirection: "row", gap: space(2), flexWrap: "wrap" }}>
            <Button title={STR.msEntry} variant="secondary" onPress={() => navigation.navigate("MasteryEntry", { paperId: p.paperId })} />
            {/* AL-6b: an AS / in-class sheet's marks go on the grid (each child only their own questions). */}
            {(p.source === "AS" && loopOn) || p.source === "CW" ? (
              <Button title={STR.al5GridOpen} variant="secondary" onPress={() => navigation.navigate("HomeworkMarksGrid", { paperId: p.paperId })} />
            ) : null}
            {/* PR-J (D-#1420): the extra sheet as printed — one page per child. */}
            {p.extra ? <Button title={STR.msPrint} variant="secondary" onPress={() => { setPrintMsg(null); void openPdf(`/pdf/mastery-extra/${p.paperId}`).catch(() => setPrintMsg(STR.errGeneric)); }} /> : null}
          </View>
        </Card>
      ))}

      {pages > 1 ? (
        <View style={{ flexDirection: "row", gap: space(2), justifyContent: "center" }}>
          <Button title="‹" variant="secondary" disabled={page <= 1} onPress={() => setPage((n) => n - 1)} />
          <Body>
            {bnNum(page)} / {bnNum(pages)}
          </Body>
          <Button title="›" variant="secondary" disabled={page >= pages} onPress={() => setPage((n) => n + 1)} />
        </View>
      ) : null}
    </Screen>
  );
}
