/**
 * ExamScriptScanScreen (EF-3, D-#1692) — "পরীক্ষার খাতা স্ক্যান": before a paper's scripts are filed in
 * the archive, the Office scans every rostered student's script (or marks "খাতা নেই").
 *
 * Opened from the exam hub with `examId`. Step 1 lists the exam's papers with progress; step 2 is one
 * paper's roster with page counts, add-pages (file picker / camera on the device) and a missing toggle.
 * Needs `class_test_script:scan` to change anything — the server is the gate. Works at 360 dp.
 *
 * When a paper's scan is complete (every student has pages or is marked missing) a caller with
 * `archive:approve` (the permission the fileBundle mutation needs for an exam) sees "আর্কাইভে রাখুন":
 * pick an active box, confirm, and the paper's scripts are filed (source EXAM, refId = paper id).
 * A paper already filed shows "আর্কাইভ করা হয়েছে" and no button.
 *
 * Showing papers to guardians (D-#1750): step 1 has the exam's publish card (`exam_results:publish`); step 2 holds
 * one child's paper back (`class_test_script:scan` or `exam_results:publish`), archived papers included.
 */
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useMutation, useQuery } from "urql";
import {
  ATTACH_EXAM_SCRIPT_PAGES,
  EXAM_SCRIPT_QUEUE,
  EXAM_SCRIPT_SHEET,
  REMOVE_EXAM_SCRIPT_PAGE,
  SET_EXAM_SCRIPT_MISSING,
  SET_EXAM_SCRIPT_HOLD,
  type ExamScriptStudentT,
} from "../../graphql/examScripts";
import { FILE_SCRIPT_BUNDLE, STORAGE_BOXES_QUERY } from "../../graphql/archive";
import { Badge, Body, Button, Card, EmptyState, Field, Muted, Notice, Screen, Select } from "../../components/ui";
import ExamScriptPublishCard from "../../components/ExamScriptPublishCard";
import { QueryGate } from "../../components/QueryGate";
import { useAuth } from "../../auth/AuthContext";
import { useConfirm } from "../../state/ConfirmContext";
import { friendlyError } from "../../lib/errors";
import { FILE_VIEW_SUPPORTED, FileUploadError, openStoredFile, pickAndUploadCtScripts } from "../../lib/files";
import { personName } from "../../lib/personName";
import { STR, bnNum } from "../../lib/labels";
import { space, typeScale, useColors } from "../../theme";
import type { ExamsStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<ExamsStackParamList, "ExamScriptScan">;

export default function ExamScriptScanScreen({ route }: Props): React.ReactElement {
  const { examId } = route.params;
  const colors = useColors();
  const { can } = useAuth();
  const canScan = can("class_test_script:scan");
  const canArchive = can("archive:approve");
  const canPublish = can("exam_results:publish");
  const canHold = canScan || canPublish;
  const { confirmAction } = useConfirm();

  const [paperId, setPaperId] = useState<string | null>(null);
  const [queueQ, refetchQueue] = useQuery({
    query: EXAM_SCRIPT_QUEUE,
    variables: { examId },
    requestPolicy: "cache-and-network",
  });
  const [sheetQ, refetchSheet] = useQuery({
    query: EXAM_SCRIPT_SHEET,
    variables: { paperId: paperId ?? "" },
    pause: !paperId,
    requestPolicy: "cache-and-network",
  });
  const [, attach] = useMutation(ATTACH_EXAM_SCRIPT_PAGES);
  const [, removePage] = useMutation(REMOVE_EXAM_SCRIPT_PAGE);
  const [, setMissing] = useMutation(SET_EXAM_SCRIPT_MISSING);
  const [, fileBundle] = useMutation(FILE_SCRIPT_BUNDLE);
  const [, setHold] = useMutation(SET_EXAM_SCRIPT_HOLD);
  // The student whose hold reason is being written.
  const [holding, setHolding] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [boxId, setBoxId] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; tone: "ok" | "danger" } | null>(null);

  const rows = queueQ.data?.examScriptQueue ?? [];
  const sheet = sheetQ.data?.examScriptSheet ?? null;
  const archivable = !!sheet && canArchive && sheet.paper.complete && !sheet.paper.archived;
  const [boxesQ] = useQuery({ query: STORAGE_BOXES_QUERY, variables: { status: "ACTIVE" }, pause: !archivable });
  const boxes = boxesQ.data?.storageBoxes ?? [];

  const refetchAll = (): void => {
    refetchQueue({ requestPolicy: "network-only" });
    if (paperId) refetchSheet({ requestPolicy: "network-only" });
  };

  async function run(p: Promise<{ error?: unknown }>): Promise<void> {
    setNote(null);
    setBusy(true);
    try {
      const res = await p;
      if (res.error) setNote({ text: friendlyError(res.error as Parameters<typeof friendlyError>[0]), tone: "danger" });
      else refetchAll();
    } finally {
      setBusy(false);
    }
  }

  async function addPagesFor(s: ExamScriptStudentT): Promise<void> {
    if (!paperId) return;
    setNote(null);
    setBusy(true);
    let ids: string[] = [];
    try {
      const out = await pickAndUploadCtScripts(undefined, "examscript");
      ids = out.uploaded.map((u) => u.fileId);
      if (out.failures.length) setNote({ text: `${STR.escUploadFailed}: ${out.failures.join("; ")}`, tone: "danger" });
    } finally {
      setBusy(false);
    }
    if (ids.length === 0) return;
    await run(attach({ paperId, studentId: s.studentId, fileIds: ids }));
  }

  async function archiveNow(): Promise<void> {
    if (!paperId || !sheet || !boxId) return;
    const box = boxes.find((b) => b.id === boxId);
    const n = sheet.paper.scannedCount;
    if (
      !(await confirmAction({
        title: STR.escArchiveNow,
        message: STR.escArchiveConfirm.split("{n}").join(bnNum(n)).split("{box}").join(box?.boxCode ?? ""),
      }))
    )
      return;
    setNote(null);
    setBusy(true);
    try {
      const res = await fileBundle({ sourceKind: "EXAM", refId: paperId, scriptCount: n, boxId });
      if (res.error) setNote({ text: friendlyError(res.error), tone: "danger" });
      else {
        setNote({ text: STR.escArchiveDone, tone: "ok" });
        refetchAll();
      }
    } finally {
      setBusy(false);
    }
  }

  async function open(fileId: string): Promise<void> {
    try {
      await openStoredFile(fileId);
    } catch (e) {
      setNote({ text: e instanceof FileUploadError ? e.message : String(e), tone: "danger" });
    }
  }

  // ---- Step 2: one paper's roster ------------------------------------------------------------
  if (paperId) {
    return (
      <Screen scroll>
        <Button title={STR.escBack} variant="ghost" onPress={() => setPaperId(null)} />
        <QueryGate result={sheetQ} onRetry={refetchAll}>
          {sheet ? (
            <>
              <Card>
                <Body style={{ fontWeight: "700" }}>
                  {sheet.paper.classLabelBn} · {sheet.paper.subjectLabelBn}
                </Body>
                <Muted>
                  {STR.escScanned} {bnNum(sheet.paper.scannedCount)}/{bnNum(sheet.paper.rosterCount)} · {STR.escMissingCount}{" "}
                  {bnNum(sheet.paper.missingCount)} · {STR.escPendingCount} {bnNum(sheet.paper.pendingCount)}
                </Muted>
                {sheet.paper.archived ? <Badge text={STR.escArchived} tone="ok" /> : null}
                {sheet.paper.archived ? <Muted>{STR.escAlreadyFiled}</Muted> : null}
                {sheet.paper.complete && !sheet.paper.archived && !canArchive ? <Muted>{STR.escArchiveHint}</Muted> : null}
              </Card>
              {archivable ? (
                <Card>
                  {boxes.length === 0 ? (
                    <Muted>{STR.escNoBoxes}</Muted>
                  ) : (
                    <Select label={STR.escArchiveBox} value={boxId} options={boxes.map((b) => ({ value: b.id, label: b.boxCode }))} onChange={setBoxId} />
                  )}
                  <View style={{ marginTop: space(2) }}>
                    <Button
                      title={STR.escArchiveNow}
                      disabled={busy || !boxId || sheet.paper.scannedCount < 1}
                      onPress={() => void archiveNow()}
                    />
                  </View>
                </Card>
              ) : null}
              {note ? <Notice message={note.text} tone={note.tone} /> : null}
              {sheet.students.map((s) => {
                const editable = canScan && !sheet.paper.archived;
                return (
                  <Card key={s.studentId}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
                      <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary, width: 56 }}>
                        {s.schoolId ? bnNum(s.schoolId) : "—"}
                      </Text>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Body numberOfLines={2}>{personName(s)}</Body>
                      </View>
                      {s.hold ? (
                        <Badge text={STR.xspHeldBadge} tone="danger" />
                      ) : s.released ? (
                        <Badge text={STR.xspReleasedBadge} tone="ok" />
                      ) : null}
                      {s.missing ? (
                        <Badge text={STR.escMissingBadge} tone="muted" />
                      ) : s.pages.length === 0 ? (
                        <Badge text={STR.escPendingBadge} tone="warn" />
                      ) : null}
                    </View>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                      {s.pages.map((p, i) => (
                        <View
                          key={p.fileId}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: space(2),
                            borderWidth: 1,
                            borderColor: colors.border,
                            borderRadius: 6,
                            paddingHorizontal: space(2),
                            paddingVertical: space(1),
                          }}
                        >
                          <Pressable onPress={() => (FILE_VIEW_SUPPORTED ? void open(p.fileId) : undefined)}>
                            <Text style={{ ...typeScale.caption, color: colors.textPrimary }}>
                              {STR.escPage} {bnNum(i + 1)}
                            </Text>
                          </Pressable>
                          {editable ? (
                            <Pressable
                              hitSlop={8}
                              accessibilityLabel={STR.escRemovePage}
                              onPress={() => void run(removePage({ paperId, studentId: s.studentId, fileId: p.fileId }))}
                            >
                              <Text style={{ ...typeScale.caption, color: colors.error }}>✕</Text>
                            </Pressable>
                          ) : null}
                        </View>
                      ))}
                    </View>
                    {editable ? (
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
                        {!s.missing ? (
                          <Button title={STR.escAddPages} variant="secondary" disabled={busy} onPress={() => void addPagesFor(s)} />
                        ) : null}
                        {s.pages.length === 0 ? (
                          <Button
                            title={s.missing ? STR.escHasScript : STR.escMarkMissing}
                            variant="ghost"
                            disabled={busy}
                            onPress={() => void run(setMissing({ paperId, studentId: s.studentId, missing: !s.missing }))}
                          />
                        ) : null}
                      </View>
                    ) : null}
                    {s.hold ? (
                      <View style={{ marginTop: space(2) }}>
                        <Muted>
                          {STR.xspHoldWhy}: {s.hold.note}
                        </Muted>
                      </View>
                    ) : null}
                    {canHold && (s.hold || s.pages.length > 0) ? (
                      holding === s.studentId && !s.hold ? (
                        <View style={{ gap: space(2), marginTop: space(2) }}>
                          <Field label={STR.xspHoldReason} value={reason} onChangeText={setReason} maxLength={300} autoCapitalize="sentences" />
                          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
                            <Button
                              title={STR.xspHoldSave}
                              disabled={busy || !reason.trim()}
                              onPress={() => {
                                setHolding(null);
                                void run(setHold({ paperId, studentId: s.studentId, hold: true, note: reason.trim() }));
                              }}
                            />
                            <Button title={STR.cancel} variant="ghost" onPress={() => setHolding(null)} />
                          </View>
                        </View>
                      ) : (
                        <View style={{ flexDirection: "row", marginTop: space(2) }}>
                          <Button
                            title={s.hold ? STR.xspUnhold : STR.xspHold}
                            variant="ghost"
                            disabled={busy}
                            onPress={() => {
                              if (s.hold) void run(setHold({ paperId, studentId: s.studentId, hold: false }));
                              else {
                                setReason("");
                                setHolding(s.studentId);
                              }
                            }}
                          />
                        </View>
                      )
                    ) : null}
                  </Card>
                );
              })}
            </>
          ) : null}
        </QueryGate>
      </Screen>
    );
  }

  // ---- Step 1: the exam's papers --------------------------------------------------------------
  return (
    <Screen scroll>
      <Muted>{STR.escIntro}</Muted>
      {canPublish && rows.length > 0 ? <ExamScriptPublishCard examId={examId} onChanged={refetchAll} /> : null}
      <QueryGate result={queueQ} onRetry={refetchAll}>
        {rows.length === 0 ? (
          <EmptyState message={STR.escNoPapers} />
        ) : (
          rows.map((r) => (
            <Card key={r.paperId}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Body style={{ fontWeight: "700" }}>
                    {r.classLabelBn} · {r.subjectLabelBn}
                  </Body>
                  <Muted>
                    {STR.escScanned} {bnNum(r.scannedCount)}/{bnNum(r.rosterCount)} · {STR.escMissingCount} {bnNum(r.missingCount)} ·{" "}
                    {STR.escPendingCount} {bnNum(r.pendingCount)}
                  </Muted>
                </View>
                {r.archived ? (
                  <Badge text={STR.escArchived} tone="ok" />
                ) : r.complete ? (
                  <Badge text={STR.escComplete} tone="ok" />
                ) : null}
              </View>
              <View style={{ marginTop: space(2) }}>
                <Button title={STR.escOpen} variant="secondary" onPress={() => setPaperId(r.paperId)} />
              </View>
            </Card>
          ))
        )}
      </QueryGate>
    </Screen>
  );
}
