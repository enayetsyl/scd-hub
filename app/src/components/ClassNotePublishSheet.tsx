/**
 * The check before a class note is sent: the note and homework as guardians will see them, the
 * teacher-addressed lines still in the homework, and an "I have read it" tick before পাঠান.
 */
import React, { useEffect, useState } from "react";
import { Modal, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Body, Muted, Button, Chip, ChipRow, Notice } from "./ui";
import { STR, bnNum, hwNilReasonLabel } from "../lib/labels";
import { teacherLines } from "../lib/lessonAutofill";
import { makeStyles, radius, space } from "../theme";
import type { ClassNoteHomeworkIn } from "../graphql/operations";

export interface PublishPreview {
  taught: string;
  homework: ClassNoteHomeworkIn | null;
  /** An already-declared item the note links to (no homework block on the card). */
  linkedHomework: string | null;
  /** The card asks for homework and neither আছে nor নেই is picked. */
  unanswered: boolean;
  /** The text already declared that day which this publish writes over. */
  replaces: string | null;
  attachmentCount: number;
}

export function ClassNotePublishSheet({
  preview,
  onBack,
  onSend,
}: {
  preview: PublishPreview | null;
  onBack: () => void;
  onSend: () => void;
}): React.ReactElement {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [read, setRead] = useState(false);
  // Every opening starts unticked.
  useEffect(() => setRead(false), [preview]);
  const hw = preview?.homework;
  const flagged = hw?.mode === "DECLARE" ? teacherLines(hw.description ?? "") : [];
  return (
    <Modal visible={!!preview} transparent animationType="fade" onRequestClose={onBack}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { paddingBottom: insets.bottom + space(4) }]}>
          <Body style={{ fontWeight: "700" }}>{STR.cnConfirmTitle}</Body>
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: space(2), paddingVertical: space(2) }}>
            <Body>{preview?.taught ?? ""}</Body>
            {hw?.mode === "DECLARE" ? (
              <View style={{ gap: 4 }}>
                <Body>
                  {STR.gpHomeworkOpen}: {hw.description}
                </Body>
                <Muted>
                  {[
                    hw.qCount != null ? `${bnNum(hw.qCount)} ${STR.questionsWord}` : null,
                    hw.timeDecl != null ? `${bnNum(hw.timeDecl)} ${STR.gpMinutes}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Muted>
              </View>
            ) : hw?.mode === "NIL" ? (
              <Muted>
                {STR.gpNoHomework} — {hwNilReasonLabel(hw.reason ?? "")}
              </Muted>
            ) : preview?.linkedHomework ? (
              <Body>
                {STR.gpHomeworkOpen}: {preview.linkedHomework}
              </Body>
            ) : preview?.unanswered ? (
              <Notice message={STR.cnHwUnanswered} tone="warn" />
            ) : null}
            {preview?.replaces ? <Notice message={`${STR.cnHwReplaces}\n${preview.replaces}`} tone="warn" /> : null}
            {preview && preview.attachmentCount > 0 ? (
              <Muted>
                {STR.cnAttachments}: {bnNum(preview.attachmentCount)}
              </Muted>
            ) : null}
            {flagged.length > 0 ? <Notice message={`${STR.cnTeacherLines}\n${flagged.join("\n")}`} tone="warn" /> : null}
          </ScrollView>
          <ChipRow>
            <Chip label={`${read ? "☑" : "☐"} ${STR.cnConfirmRead}`} selected={read} onPress={() => setRead((x) => !x)} />
          </ChipRow>
          <View style={{ flexDirection: "row", gap: space(2), marginTop: space(3) }}>
            <Button title={STR.cnConfirmBack} variant="secondary" onPress={onBack} style={{ flex: 1 }} />
            <Button title={STR.cnConfirmSend} onPress={onSend} disabled={!read} style={{ flex: 1 }} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const useStyles = makeStyles((colors) => ({
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.4)" },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.md,
    borderTopRightRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space(4),
    maxHeight: "85%",
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
  },
}));
