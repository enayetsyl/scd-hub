/**
 * Results tab of "খাতা দেখা ও নম্বর" (exam UX job E; research 4.5, 5, 10.3/10.4/10.6).
 *
 * The in-app results page: banner, tiles (each one a filter), "still to be marked", the publish checklist, class
 * chips, search, filters, one table per class, the verbal marks per class (Nursery), the legend, the class PDF,
 * and a tap on a student opens the Student result page. Principal and Office only (the tab is hidden for others
 * and the server query refuses them). One read: `examResultsOverview`; the script board adds the checklist counts.
 */
import React, { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery } from "urql";
import { EXAM_RESULTS_OVERVIEW_QUERY } from "../../../graphql/examResultsOverview";
import { EXAM_SCRIPT_BOARD_QUERY } from "../../../graphql/examScriptBatches";
import { Badge, Body, Button, Card, Chip, Field, Loader, Muted, Notice } from "../../../components/ui";
import { useAuth } from "../../../auth/AuthContext";
import { friendlyError } from "../../../lib/errors";
import { openPdf, PDF_SUPPORTED } from "../../../lib/pdf";
import { STR, bnNum, gradeLetterLabel, isoDateLabel, routineSubjectLabel } from "../../../lib/labels";
import { checkingAccess, type CheckTab } from "../../../lib/examChecking";
import {
  NON_GENERAL_SUBJECTS,
  applyQuery,
  checklistOf,
  correctionsOf,
  classSummary,
  sortBySubject,
  sortByTotal,
  stillToMark,
  subjectStats,
  subjectsOf,
  tilesOf,
  verbalByClass,
  viewsOf,
  isRowMissing,
  type ChecklistKey,
  type ResultFilter,
} from "../../../lib/examResults";
import { space, useColors } from "../../../theme";
import type { ExamsStackParamList } from "../../../navigation/types";
import { ResultsTable } from "./ResultsTable";
import { StudentResultView } from "./StudentResultView";
import { PublishChecklist } from "./PublishChecklist";
import { ResultCorrections } from "./ResultCorrections";

export interface ResultsTabProps {
  examId: string | null;
  exam: { status: string | null; publishedAt: string | null } | null;
  goTab: (tab: CheckTab, paperId?: string) => void;
  /** Re-read the exam row (its status and publish date live in the parent's query). */
  onExamChanged: () => void;
}

const num = (n: number): string => bnNum(Math.round(n * 10) / 10);

export function ExamResultsTab({ examId, exam, goTab, onExamChanged }: ResultsTabProps): React.ReactElement {
  const c = useColors();
  const navigation = useNavigation<NativeStackNavigationProp<ExamsStackParamList>>();
  const { can } = useAuth();
  const access = checkingAccess(can);
  const results = access.act || can("exam_results:publish");

  const [ovQ, refetchOv] = useQuery({ query: EXAM_RESULTS_OVERVIEW_QUERY, variables: { examId: examId ?? "" }, pause: !examId || !results });
  const [boardQ, refetchBoard] = useQuery({ query: EXAM_SCRIPT_BOARD_QUERY, variables: { examId: examId ?? "" }, pause: !examId || !access.act });
  const ov = ovQ.data?.examResultsOverview ?? null;
  const board = boardQ.data?.examScriptBoard ?? [];

  const [classId, setClassId] = useState<string | null>(null);
  const [filter, setFilter] = useState<ResultFilter>("all");
  const [subject, setSubject] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sortSubject, setSortSubject] = useState<string | null>(null);
  const [cards, setCards] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const data = useMemo(() => {
    if (!ov) return null;
    const openPapers = new Set(ov.papers.filter((p) => !p.tabulated).map((p) => p.paperId));
    const views = viewsOf(ov.students, openPapers);
    return { views, tiles: tilesOf(views), still: stillToMark(views, ov.papers, ov.classes), verbal: verbalByClass(ov.classes) };
  }, [ov]);

  if (!results) return <Notice message={STR.erzOnlyOffice} tone="danger" />;
  if (!examId) return <Muted>{STR.exNoExams}</Muted>;
  if (ovQ.fetching && !ov) return <Loader label={STR.loading} />;
  if (!ov || !data) return <Notice message={ovQ.error ? friendlyError(ovQ.error) : STR.erzLoadError} tone="danger" />;

  const classById = new Map(ov.classes.map((k) => [k.classId, k]));
  const paperById = new Map(ov.papers.map((p) => [p.paperId, p]));
  const paperName = (paperId: string): string => {
    const p = paperById.get(paperId);
    const k = p ? classById.get(p.classId) : undefined;
    return p ? `${k?.nameBn ?? ""} · ${routineSubjectLabel(p.subject, k?.level)}` : "—";
  };
  const refetchAll = (): void => {
    onExamChanged();
    refetchOv({ requestPolicy: "network-only" });
    refetchBoard({ requestPolicy: "network-only" });
  };
  const published = !!(exam?.publishedAt ?? ov.publishedAt);
  const sent = exam?.status === "TABULATED" || exam?.status === "APPROVED";
  const checklist = checklistOf({ marksMissing: data.tiles.marksMissing, board, papers: ov.papers, classes: ov.classes, sent, published });

  const open = openId ? data.views.find((v) => v.s.studentId === openId) ?? null : null;
  if (open) {
    const k = classById.get(open.s.classId);
    return (
      <StudentResultView
        view={open}
        order={sortByTotal(data.views.filter((v) => v.s.classId === open.s.classId))}
        className={k?.nameBn ?? ""}
        level={k?.level ?? null}
        onPick={setOpenId}
        onBack={() => setOpenId(null)}
        onOpenCard={(studentId) => navigation.navigate("ExamReportCard", { examId, studentId })}
      />
    );
  }

  const query = { classId, filter, search, subject };
  const shown = applyQuery(data.views, query);
  const filtering = filter !== "all" || search.trim() !== "";
  const classesShown = ov.classes.filter((k) => (!classId || k.classId === classId) && shown.some((v) => v.s.classId === k.classId));
  const subjectsInScope = subjectsOf(data.views.filter((v) => !classId || v.s.classId === classId));
  const setF = (f: ResultFilter): void => {
    setFilter(f === filter ? "all" : f);
    if (f !== "subject") setSubject(null);
  };

  const onGo = (key: ChecklistKey): void => {
    if (key === "marks") setFilter("missing");
    else if (key === "second" || key === "mismatch") goTab("checks");
    else goTab("scripts");
  };

  const tile = (f: ResultFilter, n: number, label: string): React.ReactElement => (
    <Pressable
      key={f}
      onPress={() => setF(f)}
      style={{
        flexGrow: 1, flexBasis: 96, borderWidth: 1, borderColor: filter === f ? c.primary : c.border, borderRadius: 12,
        padding: space(3), backgroundColor: filter === f ? c.primaryContainer : c.surface,
      }}
    >
      <Body style={{ fontWeight: "700", fontSize: 20 }}>{bnNum(n)}</Body>
      <Muted style={{ fontSize: 12 }}>{label}</Muted>
    </Pressable>
  );

  return (
    <View style={{ gap: space(3) }}>
      <Notice
        message={published ? `${STR.erzPublishedOn} ${isoDateLabel(exam?.publishedAt ?? ov.publishedAt)}` : STR.erzNotPublished}
        tone="info"
      />

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
        {tile("all", data.tiles.students, STR.erzStudents)}
        {tile("complete", data.tiles.complete, STR.erzAllMarked)}
        {tile("passed", data.tiles.passed, STR.erzPassed)}
        {tile("failed", data.tiles.failed, STR.erzFailed)}
        {tile("missing", data.tiles.marksMissing, STR.erzMarksMissing)}
      </View>
      {Object.keys(data.tiles.letters).length ? (
        <Muted>
          {STR.erzSpread}:{" "}
          {Object.entries(data.tiles.letters).map(([l, n]) => `${gradeLetterLabel(l)} ${bnNum(n)}`).join(" · ")}
        </Muted>
      ) : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(3), alignItems: "flex-start" }}>
        <View style={{ flexGrow: 1, flexBasis: 280 }}>
          <Card>
            <Body style={{ fontWeight: "700" }}>{STR.erzStill}</Body>
            {data.still.length === 0 ? (
              <Muted>{STR.erzAllIn}</Muted>
            ) : (
              data.still.map((s) => (
                <Pressable key={s.paperId} onPress={() => goTab("scripts", s.paperId)} style={{ marginTop: space(2) }}>
                  <Body>
                    {paperName(s.paperId)}: {bnNum(s.students)} {STR.erzPeople} ›
                  </Body>
                </Pressable>
              ))
            )}
          </Card>
          {data.verbal.length ? (
            <View style={{ marginTop: space(3) }}>
              <Card>
                <Body style={{ fontWeight: "700" }}>{STR.erzVerbalTitle}</Body>
                {data.verbal.map((v) => (
                  <View key={v.classId} style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                    <Body style={{ flexShrink: 1 }}>{classById.get(v.classId)?.nameBn}</Body>
                    <Badge text={`${STR.erzVerbalLine} ${bnNum(v.in)}/${bnNum(v.expected)}`} tone={v.waiting === 0 ? "ok" : "muted"} />
                    {v.waiting > 0 ? <Badge text={`${STR.erzVerbalWaiting} ${bnNum(v.waiting)}`} tone="warn" /> : null}
                  </View>
                ))}
              </Card>
            </View>
          ) : null}
        </View>
        <View style={{ flexGrow: 1, flexBasis: 320 }}>
          <PublishChecklist
            examId={examId}
            checklist={checklist}
            paperName={paperName}
            canLock={access.act && can("exam_results:edit_all")}
            canSend={access.act && can("exam_results:submit")}
            canApprove={access.act && can("exam_results:publish")}
            onChanged={refetchAll}
            onGo={onGo}
          />
          <ResultCorrections
            examId={examId}
            allowed={correctionsOf({ can, sent, published, papersLocked: checklist.papersLocked })}
            published={published}
            lockedPapers={ov.papers.filter((p) => p.tabulated).map((p) => ({ paperId: p.paperId, name: paperName(p.paperId) }))}
            onChanged={refetchAll}
          />
        </View>
      </View>

      <Card>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
          <Chip label={STR.erzAllClasses} selected={classId === null} onPress={() => setClassId(null)} />
          {ov.classes.map((k) => (
            <Chip key={k.classId} label={k.nameBn} selected={classId === k.classId} onPress={() => setClassId(k.classId === classId ? null : k.classId)} />
          ))}
        </View>
        <View style={{ marginTop: space(2) }}>
          <Field label={STR.erzSearch} value={search} onChangeText={setSearch} placeholder={STR.erzSearch} />
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
          <Chip label={STR.erzFAll} selected={filter === "all"} onPress={() => { setFilter("all"); setSubject(null); }} />
          <Chip label={STR.erzFMissing} selected={filter === "missing"} onPress={() => setF("missing")} />
          <Chip label={STR.erzFFailed} selected={filter === "failed"} onPress={() => setF("failed")} />
          <Chip label={STR.erzFGeneral} selected={filter === "general"} onPress={() => setF("general")} />
          <Chip label={STR.erzFNotFinal} selected={filter === "notfinal"} onPress={() => setF("notfinal")} />
          <Chip label={STR.erzSubjectFilter} selected={filter === "subject"} onPress={() => setF("subject")} />
        </View>
        {filter === "subject" ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
            {subjectsInScope.map((s) => (
              <Chip key={s} label={routineSubjectLabel(s)} selected={subject === s} onPress={() => setSubject(s === subject ? null : s)} />
            ))}
          </View>
        ) : null}
        {filter === "general" ? (
          <Muted style={{ marginTop: space(2) }}>
            {STR.erzGeneralNote} ({NON_GENERAL_SUBJECTS.map((s) => routineSubjectLabel(s)).join(", ")})
          </Muted>
        ) : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
          <Button title={cards ? STR.erzTable : STR.erzCards} variant="ghost" onPress={() => setCards(!cards)} />
          {PDF_SUPPORTED && classId ? (
            <Button title={STR.erzClassPdf} variant="secondary" onPress={() => void openPdf(`/pdf/report-card/${examId}?classId=${classId}`)} />
          ) : null}
        </View>
      </Card>

      {filter === "subject" && subject ? (
        <SubjectList views={sortBySubject(shown, subject)} subject={subject} classNameOf={(id) => classById.get(id)?.nameBn ?? ""} onOpen={setOpenId} />
      ) : shown.length === 0 ? (
        <Muted>{filter === "failed" && classId ? STR.erzNoFailed : STR.erzNoMatch}</Muted>
      ) : !classId && !filtering ? (
        // All classes, no filter: a summary card per class (research 4.11) — open one to see its table.
        classesShown.map((k) => {
          const s = classSummary(shown.filter((v) => v.s.classId === k.classId));
          return (
            <Card key={k.classId}>
              <Body style={{ fontWeight: "700" }}>{k.nameBn}</Body>
              <Muted>{summaryLine(s)}</Muted>
              <View style={{ alignSelf: "flex-start", marginTop: space(2) }}>
                <Button title={`${k.nameBn} ›`} variant="secondary" onPress={() => setClassId(k.classId)} />
              </View>
            </Card>
          );
        })
      ) : (
        classesShown.map((k) => {
          const all = data.views.filter((v) => v.s.classId === k.classId);
          const list = sortSubject ? sortBySubject(shown.filter((v) => v.s.classId === k.classId), sortSubject) : sortByTotal(shown.filter((v) => v.s.classId === k.classId));
          return (
            <View key={k.classId} style={{ gap: space(2) }}>
              <Body style={{ fontWeight: "700", fontSize: 16 }}>{k.nameBn}</Body>
              <Muted>{summaryLine(classSummary(all))}</Muted>
              <ResultsTable
                views={list}
                level={k.level}
                papers={ov.papers.filter((p) => p.classId === k.classId)}
                sortSubject={sortSubject}
                onSortSubject={setSortSubject}
                onOpenStudent={setOpenId}
                cards={cards}
              />
            </View>
          );
        })
      )}

      <Muted>
        {STR.erzLegend} ● {STR.erzMayChange}.
      </Muted>
    </View>
  );

  function summaryLine(s: ReturnType<typeof classSummary>): string {
    const f = Object.entries(s.fBySubject).map(([sub, n]) => `${routineSubjectLabel(sub)} ${bnNum(n)}`).join(", ");
    return `${bnNum(s.students)} ${STR.erzClassLine} · ${bnNum(s.complete)} ${STR.erzComplete} · ${STR.erzPassed} ${bnNum(s.passed)}, ${STR.erzFailed} ${bnNum(s.failed)} · ${STR.erzAvg} ${bnNum(s.avgPct)}%${f ? ` · ${STR.erzFGrades}: ${f}` : ""}`;
  }
}

function SubjectList(p: {
  views: ReturnType<typeof viewsOf>;
  subject: string;
  classNameOf: (classId: string) => string;
  onOpen: (studentId: string) => void;
}): React.ReactElement {
  const c = useColors();
  const st = subjectStats(p.views, p.subject);
  return (
    <Card>
      <Body style={{ fontWeight: "700" }}>{routineSubjectLabel(p.subject)}</Body>
      <Muted>
        {STR.erzAvg} {bnNum(st.avgPct)}% · {STR.erzHighestShort} {st.highest === null ? "—" : num(st.highest)} · F {bnNum(st.fCount)} · {STR.erzNotMarkedShort} {bnNum(st.notMarked)}
      </Muted>
      {p.views.map((v) => {
        const r = v.s.rows.find((x) => x.subject === p.subject);
        const missing = !r || isRowMissing(r);
        return (
          <Pressable key={v.s.studentId} onPress={() => p.onOpen(v.s.studentId)} style={{ marginTop: space(2) }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), alignItems: "center" }}>
              <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 180 }}>
                <Body>{v.s.nameBn || v.s.name}</Body>
                <Muted style={{ fontSize: 12 }}>{v.s.schoolId} · {p.classNameOf(v.s.classId)}</Muted>
              </View>
              <Body style={{ fontWeight: "700", color: r && !missing && r.letter === "F" ? c.error : c.textPrimary }}>
                {missing ? STR.erzNotMarked : `${num(r!.obtained)}/${num(r!.fullMarks)} · ${gradeLetterLabel(r!.letter)}`}
              </Body>
            </View>
          </Pressable>
        );
      })}
    </Card>
  );
}
