/**
 * GuardianExamScripts (D-#1750) — "পরীক্ষার খাতা" under the shown exam on the guardian's result screen:
 * one row per subject the school has shown. Nothing shown = no section.
 */
import React, { useState } from "react";
import { View } from "react-native";
import { useQuery } from "urql";
import { GUARDIAN_EXAM_SCRIPTS } from "../graphql/examScripts";
import { Body, Button, Card, Divider, Muted, Notice } from "./ui";
import { FILE_VIEW_SUPPORTED, fileOpenErrorText, openStoredFile } from "../lib/files";
import { friendlyError } from "../lib/errors";
import { paperPageButtons } from "../lib/examScriptPublish";
import { STR, bnNum } from "../lib/labels";
import { space } from "../theme/tokens";

export default function GuardianExamScripts({ studentId, examId }: { studentId: string; examId: string }): React.ReactElement | null {
  const [{ data, error }, refetch] = useQuery({
    query: GUARDIAN_EXAM_SCRIPTS,
    variables: { studentId, examId },
    requestPolicy: "cache-and-network",
  });
  const [opening, setOpening] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const papers = data?.guardianExamScripts ?? [];

  async function open(fileId: string): Promise<void> {
    setFailed(null);
    setOpening(fileId);
    try {
      await openStoredFile(fileId);
    } catch (e) {
      setFailed(fileOpenErrorText(e));
      // The school may have taken the paper back since the list was read.
      refetch({ requestPolicy: "network-only" });
    } finally {
      setOpening(null);
    }
  }

  if (error && !data) return <Notice message={friendlyError(error)} tone="danger" />;
  if (papers.length === 0) return failed ? <Notice message={failed} tone="danger" /> : null;

  return (
    <Card>
      <Body style={{ fontWeight: "700" }}>{STR.gpScripts}</Body>
      <Muted>{STR.gpScriptNote}</Muted>
      {!FILE_VIEW_SUPPORTED ? <Muted>{STR.gpScriptNoViewer}</Muted> : null}
      {failed ? <Notice message={failed} tone="danger" /> : null}
      {papers.map((paper, i) => (
        <View key={`${paper.subject}|${i}`} style={{ marginTop: space(2) }}>
          <Divider />
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2), marginTop: space(2) }}>
            {/* Several pages: the subject takes its own line, so the page buttons stay together. */}
            <Body style={{ flexGrow: 1, flexBasis: paper.pages.length > 1 ? "100%" : 120, fontWeight: "700" }}>{paper.subjectLabelBn}</Body>
            {FILE_VIEW_SUPPORTED
              ? paperPageButtons(paper.pages).map((b) => (
                  <Button
                    key={b.fileId}
                    title={b.page === null ? STR.gpScriptOpen : `${STR.gpScriptPage} ${bnNum(b.page)}`}
                    variant="secondary"
                    loading={opening === b.fileId}
                    disabled={opening !== null}
                    onPress={() => void open(b.fileId)}
                  />
                ))
              : null}
          </View>
        </View>
      ))}
    </Card>
  );
}
