/**
 * শিক্ষার্থী তালিকা — every child on roll, for any staff member with `students:directory` (owner 2 Jan 2027).
 * Read only: class chips → list → a small card; the card opens the profile when the caller may read it.
 * The screen stays mounted under the profile, so class, section, search words and page are still there on the way back.
 */
import React, { useEffect, useRef, useState } from "react";
import { Modal, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuery } from "urql";
import {
  STUDENT_LIST_CARD_QUERY,
  STUDENT_LIST_CLASSES_QUERY,
  STUDENT_LIST_PAGE_QUERY,
  type StudentListCardT,
  type StudentListRowT,
} from "../../graphql/operations";
import { Screen, Card, Body, Muted, H2, Button, Chip, ChipRow, Divider, Field, Loader, ErrorBanner, Row } from "../../components/ui";
import { Pager } from "../../components/Pager";
import { STR, bnNum, classLevelLabel, genderLabel, getActiveLang, groupGenderLabel } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { personName, personNameAlt } from "../../lib/personName";
import { makeStyles, radius, space } from "../../theme";
import type { StudentListStackParamList } from "../../navigation/types";

type Props = NativeStackScreenProps<StudentListStackParamList, "StudentListHome">;

const DASH = "—";

const groupText = (nameBn: string | null, level: string | null, gender: string | null): string => {
  if (!nameBn) return DASH;
  return getActiveLang() === "en" && level ? `${level} (${groupGenderLabel(gender)})` : nameBn;
};

export default function StudentListScreen({ navigation }: Props): React.ReactElement {
  const styles = useStyles();
  const [classId, setClassId] = useState<string | null>(null);
  const [sectionId, setSectionId] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      const next = typed.trim();
      if (next === search) return;
      setSearch(next);
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [typed, search]);

  const [classesQ, reloadClasses] = useQuery({ query: STUDENT_LIST_CLASSES_QUERY, requestPolicy: "cache-and-network" });
  const [listQ, reloadList] = useQuery({
    query: STUDENT_LIST_PAGE_QUERY,
    variables: { classId, sectionId, search: search || null, page },
    requestPolicy: "cache-and-network",
  });
  const classes = classesQ.data?.studentListClasses ?? [];
  const sections = classes.find((c) => c.classId === classId)?.sections ?? [];
  // urql keeps the last answer while the next one loads (or fails) — never show it under another class or search.
  const list = listQ.fetching || listQ.error ? null : listQ.data?.studentListPage;
  const rows = list?.rows ?? [];
  const error = listQ.error ?? classesQ.error;
  const reload = (): void => {
    reloadClasses({ requestPolicy: "network-only" });
    reloadList({ requestPolicy: "network-only" });
  };

  const pickClass = (id: string | null): void => {
    setClassId(id);
    setSectionId(null);
    setPage(1);
  };
  const pickSection = (id: string | null): void => {
    setSectionId(id);
    setPage(1);
  };

  return (
    <Screen scroll refreshControl={<RefreshControl refreshing={listQ.fetching && !!listQ.data} onRefresh={reload} />}>
      <Card>
        <ChipRow>
          <Chip label={classes.length > 0 ? `${STR.stlAll} (${bnNum(classes.reduce((n, c) => n + (c.count ?? 0), 0))})` : STR.stlAll} selected={!classId} onPress={() => pickClass(null)} />
          {classes.map((c) => (
            <Chip
              key={c.classId}
              label={`${classLevelLabel(c.level ?? 0)} (${bnNum(c.count ?? 0)})`}
              selected={c.classId === classId}
              onPress={() => pickClass(c.classId)}
            />
          ))}
        </ChipRow>
        {sections.length > 1 ? (
          <View style={styles.gap}>
            <ChipRow>
              <Chip label={STR.stlAllSections} selected={!sectionId} onPress={() => pickSection(null)} />
              {sections.map((s) => (
                <Chip key={s.sectionId} label={s.nameBn ?? ""} selected={s.sectionId === sectionId} onPress={() => pickSection(s.sectionId)} />
              ))}
            </ChipRow>
          </View>
        ) : null}
        <View style={styles.gap}>
          <Field label={STR.stlSearch} value={typed} onChangeText={setTyped} placeholder={STR.stlSearchHint} />
        </View>
      </Card>

      {error ? <ErrorBanner message={friendlyError(error)} onRetry={reload} /> : null}
      {listQ.fetching ? <Loader label={STR.loading} /> : null}

      {list ? (
        <Card>
          <Muted>{STR.stlCount.replace("{n}", bnNum(list.total))}</Muted>
          {rows.length === 0 ? <Muted style={styles.gap}>{STR.stlNone}</Muted> : null}
          {rows.map((r, i) => (
            <View key={r.id}>
              {i > 0 ? <Divider /> : null}
              <StudentRow row={r} onPress={() => setOpenId(r.id)} />
            </View>
          ))}
          <Pager page={page} pageSize={list.pageSize} total={list.total} onPage={setPage} />
        </Card>
      ) : null}

      <StudentCardSheet
        studentId={openId}
        onClose={() => setOpenId(null)}
        onProfile={(studentId, studentName) => {
          setOpenId(null);
          navigation.navigate("StudentProfile", { studentId, studentName });
        }}
      />
    </Screen>
  );
}

function StudentRow({ row, onPress }: { row: StudentListRowT; onPress: () => void }): React.ReactElement {
  const styles = useStyles();
  const name = personName(row);
  const alt = personNameAlt(row);
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.listRow}>
      <View style={styles.circle}>
        <Text style={styles.letter}>{Array.from(name)[0] ?? ""}</Text>
      </View>
      <View style={styles.grow}>
        <Body style={styles.bold}>{name}</Body>
        {alt ? <Muted>{alt}</Muted> : null}
        <Muted>
          {STR.studentId} {row.schoolId} · {classLevelLabel(row.classLevel ?? 0)} · {row.sectionNameBn ?? DASH}
        </Muted>
      </View>
      <Muted>›</Muted>
    </Pressable>
  );
}

function StudentCardSheet({
  studentId,
  onClose,
  onProfile,
}: {
  studentId: string | null;
  onClose: () => void;
  onProfile: (studentId: string, studentName: string) => void;
}): React.ReactElement {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  // The sheet fades out after `studentId` is cleared: keep drawing the same child until it is gone.
  const lastId = useRef(studentId);
  if (studentId) lastId.current = studentId;
  const shownId = lastId.current;
  const [q, reload] = useQuery({
    query: STUDENT_LIST_CARD_QUERY,
    variables: { studentId: shownId ?? "" },
    pause: !studentId,
    requestPolicy: "cache-and-network",
  });
  // urql keeps the last answer while the next child's loads — never show it as this child's.
  const card: StudentListCardT | null = q.data?.studentListCard?.id === shownId ? q.data.studentListCard : null;

  return (
    <Modal visible={!!studentId} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdropWrap}>
        <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={STR.close} />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + space(4) }]}>
          {q.error && !q.fetching ? (
            <ErrorBanner message={friendlyError(q.error)} onRetry={() => reload({ requestPolicy: "network-only" })} />
          ) : card ? (
            <ScrollView style={styles.scroll}>
              <H2>{personName(card)}</H2>
              {personNameAlt(card) ? <Muted>{personNameAlt(card)}</Muted> : null}
              <Row label={STR.studentId} value={card.schoolId ?? DASH} />
              <Row label={STR.stlClass} value={classLevelLabel(card.classLevel ?? 0)} />
              <Row label={STR.stlSection} value={card.sectionNameBn ?? DASH} />
              <Row label={STR.stlGender} value={genderLabel(card.gender)} />
              <Row label={STR.stlClassTeacher} value={card.classTeacherName ?? DASH} />
              <Row label={STR.stlQuranGroup} value={groupText(card.quranGroupNameBn, card.quranGroupLevel, card.quranGroupGender)} />
              <Row label={STR.stlArabicGroup} value={groupText(card.arabicGroupNameBn, card.arabicGroupLevel, card.arabicGroupGender)} />
              {card.canOpenProfile === true ? (
                <View style={styles.gap}>
                  <Button title={STR.stlOpenProfile} onPress={() => onProfile(card.id, personName(card))} />
                </View>
              ) : null}
            </ScrollView>
          ) : q.fetching ? (
            <Loader label={STR.loading} />
          ) : (
            <Muted>{STR.stlNone}</Muted>
          )}
          <Button title={STR.close} variant="secondary" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

const useStyles = makeStyles((colors) => ({
  gap: { marginTop: space(3) },
  listRow: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: space(3) },
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "700" },
  circle: {
    width: 40,
    height: 40,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceAlt,
    alignItems: "center",
    justifyContent: "center",
  },
  letter: { color: colors.textPrimary, fontSize: 18, fontWeight: "700" },
  backdropWrap: { flex: 1, justifyContent: "flex-end" },
  backdrop: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.4)" },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.md,
    borderTopRightRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space(4),
    gap: space(3),
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    maxHeight: "88%",
  },
  scroll: { flexGrow: 0 },
}));
