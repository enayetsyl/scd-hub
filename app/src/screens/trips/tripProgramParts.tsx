/** Small pieces shared by the trip program tabs and the game library. */
import React from "react";
import { Text, View } from "react-native";
import type { ViewStyle } from "react-native";
import type { CombinedError } from "urql";
import { Button } from "../../components/ui";
import { STR } from "../../lib/labels";
import { space, typeScale, useColors } from "../../theme";

export type Run = (fn: () => Promise<{ error?: CombinedError | undefined }>, ok?: string) => Promise<boolean>;

export const small: ViewStyle = { minHeight: 36, paddingHorizontal: space(2) };
export const rowWrap: ViewStyle = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(1) };

export const toInt = (s: string, fallback: number): number => {
  const n = parseInt(s.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const patchAt = <T,>(arr: T[], i: number, p: Partial<T>): T[] => arr.map((x, k) => (k === i ? { ...x, ...p } : x));

export function SaveBar({ busy, onSave, onCancel }: { busy: boolean; onSave: () => void; onCancel: () => void }): React.ReactElement {
  return (
    <View style={[rowWrap, { marginTop: space(2) }]}>
      <Button title={STR.tripProgSave} loading={busy} onPress={onSave} />
      <Button title={STR.tripProgCancel} variant="secondary" disabled={busy} onPress={onCancel} />
    </View>
  );
}

export function SectionHead({ text }: { text: string }): React.ReactElement {
  const colors = useColors();
  return <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary, marginBottom: space(2) }}>{text}</Text>;
}
