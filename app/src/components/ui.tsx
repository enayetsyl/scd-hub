/**
 * Shared UI primitives, styled per docs/ui-guidelines.md (D-#61): token colors
 * only (light + dark via useColors), Noto Sans Bengali type scale, 48dp touch
 * targets, 12dp radius, 1dp borders instead of shadows. Screens emphasise text
 * with the existing `fontWeight` idiom; the text primitives resolve that to the
 * matching font face (resolveTextStyle), so weight renders correctly on Android.
 */
import React from "react";
import {
  View,
  Text,
  TextInput,
  Pressable,
  ActivityIndicator,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  useWindowDimensions,
  type ViewStyle,
  type TextStyle,
  type StyleProp,
  type KeyboardTypeOptions,
  type TextInputProps,
} from "react-native";
import { StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useSidebar, DRAWER_PERMANENT_MIN_WIDTH } from "../state/SidebarContext";
import {
  makeStyles,
  resolveTextStyle,
  useColors,
  radius,
  space,
  typeScale,
  type ThemeColors,
} from "../theme";

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export function Screen({
  children,
  scroll = false,
  padded = true,
  wide = false,
  bleed = false,
  style,
  refreshControl,
}: {
  children: React.ReactNode;
  scroll?: boolean;
  padded?: boolean;
  /** Web/desktop: widen the centered frame for data-grid screens (master routine grid). */
  wide?: boolean;
  /** Full-bleed (no width cap) — for a screen with its OWN ScrollView that wants the
   *  scrollbar at the viewport's far edge. Content should cap its own width if needed. */
  bleed?: boolean;
  style?: StyleProp<ViewStyle>;
  /** UX-7: pull-to-refresh for scroll screens — passed through to the ScrollView. */
  refreshControl?: React.ReactElement;
}): React.ReactElement {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const { collapsed } = useSidebar();
  // When the web sidebar is collapsed (D-#258), the canvas is full-width — widen the
  // content frame to fill it, so the body expands/contracts with the sidebar.
  const expanded = collapsed && width >= DRAWER_PERMANENT_MIN_WIDTH;
  const inner = scroll ? (
    <ScrollView
      // Web: room below the last control so a mobile browser's bottom bar never sits
      // on a form's submit button (App.tsx sizes the root to 100dvh for the same reason).
      contentContainerStyle={[padded && styles.padded, Platform.OS === "web" && styles.webScrollTail, style]}
      keyboardShouldPersistTaps="handled"
      refreshControl={refreshControl}
    >
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.flex, padded && styles.padded, style]}>{children}</View>
  );
  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right"]}>
      {/* UX-7: bottom fields + Submit stay visible above the keyboard — one wrap,
          app-wide effect. No-op on web (the browser handles its own viewport). */}
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        enabled={Platform.OS !== "web"}
      >
        <View style={bleed ? styles.frameBleed : wide || expanded ? styles.frameWide : styles.frame}>{inner}</View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export function Card({
  children,
  onPress,
  style,
}: {
  children: React.ReactNode;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}): React.ReactElement {
  const styles = useStyles();
  if (onPress) {
    return (
      <Pressable
        onPress={onPress}
        style={({ pressed }) => [styles.card, styles.cardTappable, pressed && styles.pressed, style]}
      >
        {children}
      </Pressable>
    );
  }
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Divider(): React.ReactElement {
  const styles = useStyles();
  return <View style={styles.divider} />;
}

export function Row({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}): React.ReactElement {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      {typeof value === "string" || typeof value === "number" ? (
        <Text style={styles.rowValue}>{value}</Text>
      ) : (
        <View style={styles.rowValueBox}>{value}</View>
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Typography
// ---------------------------------------------------------------------------

export function H1({ children }: { children: React.ReactNode }): React.ReactElement {
  const styles = useStyles();
  return <Text style={styles.h1}>{children}</Text>;
}
export function H2({ children }: { children: React.ReactNode }): React.ReactElement {
  const styles = useStyles();
  return <Text style={styles.h2}>{children}</Text>;
}
export function Body({
  children,
  style,
  numberOfLines,
}: {
  children: React.ReactNode;
  style?: StyleProp<TextStyle>;
  /** Grapheme-safe clamp — prefer this over any substring truncation (ux-audit F15). */
  numberOfLines?: number;
}): React.ReactElement {
  const styles = useStyles();
  return (
    <Text
      style={resolveTextStyle(styles.body, StyleSheet.flatten(style) as TextStyle | undefined)}
      numberOfLines={numberOfLines}
    >
      {children}
    </Text>
  );
}
/** Lets a long unbroken token (a filename like `C3_ENG_VocabPool_U18_v2.xlsx.pdf`) wrap
 *  mid-word on web. Browsers only break at spaces, so without this the token sets the
 *  text's min-content width and shoves a sibling button off the card. Native already
 *  character-wraps an over-long word. Pair with `flex: 1, minWidth: 0` in a row. */
export const breakAnywhere = (Platform.OS === "web" ? { overflowWrap: "anywhere" } : {}) as TextStyle;
/** The text column of a WRAPPING row that also holds a badge and/or a button. `flex: 1,
 *  minWidth: 0` lets the fixed-width siblings squeeze the text to nothing on a phone —
 *  one Bangla letter per line (owner 2026-10-15, ক্লাস টেস্টের খাতা card). A real
 *  basis makes the badge/button wrap to the next line instead. The row needs
 *  `flexWrap: "wrap"`. */
export const wrapRowText: ViewStyle = { flexGrow: 1, flexShrink: 1, flexBasis: 180, minWidth: 160 };

export function Muted({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: StyleProp<TextStyle>;
}): React.ReactElement {
  const styles = useStyles();
  return (
    <Text style={resolveTextStyle(styles.muted, StyleSheet.flatten(style) as TextStyle | undefined)}>
      {children}
    </Text>
  );
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";

export function Button({
  title,
  onPress,
  variant = "primary",
  loading = false,
  disabled = false,
  style,
}: {
  title: string;
  onPress: () => void;
  variant?: ButtonVariant;
  loading?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}): React.ReactElement {
  const styles = useStyles();
  const colors = useColors();
  const isDisabled = disabled || loading;
  const v = buttonVariants(colors)[variant];
  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      hitSlop={4}
      style={({ pressed }) => [
        styles.btn,
        { backgroundColor: v.bg, borderColor: v.border },
        pressed && !isDisabled && { backgroundColor: v.pressedBg, borderColor: v.pressedBg },
        isDisabled && styles.btnDisabled,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={isDisabled ? colors.textDisabled : v.fg} size="small" />
      ) : (
        <Text style={[styles.btnText, breakAnywhere, { color: isDisabled ? colors.textDisabled : v.fg }]}>
          {title}
        </Text>
      )}
    </Pressable>
  );
}

function buttonVariants(
  c: ThemeColors,
): Record<ButtonVariant, { bg: string; fg: string; border: string; pressedBg: string }> {
  return {
    primary: { bg: c.primary, fg: c.onPrimary, border: c.primary, pressedBg: c.primaryPressed },
    secondary: { bg: "transparent", fg: c.primary, border: c.primary, pressedBg: c.primaryContainer },
    danger: { bg: c.error, fg: c.onPrimary, border: c.error, pressedBg: c.error },
    ghost: { bg: "transparent", fg: c.primary, border: "transparent", pressedBg: c.primaryContainer },
  };
}

export function Chip({
  label,
  selected = false,
  onPress,
}: {
  label: string;
  selected?: boolean;
  onPress: () => void;
}): React.ReactElement {
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={{ top: 6, bottom: 6, left: 0, right: 0 }}
      style={({ pressed }) => [
        styles.chip,
        selected ? styles.chipOn : styles.chipOff,
        pressed && styles.pressed,
      ]}
    >
      <Text style={selected ? styles.chipTextOn : styles.chipTextOff}>{label}</Text>
    </Pressable>
  );
}

export function ChipRow({ children }: { children: React.ReactNode }): React.ReactElement {
  const styles = useStyles();
  return <View style={styles.chipRow}>{children}</View>;
}

type BadgeTone = "brand" | "ok" | "warn" | "danger" | "muted" | "info" | "gold";

export function Badge({
  text,
  tone = "muted",
  /**
   * OPT-IN cap on the badge's width, as a % of its parent. Off by default, and it
   * must stay off by default: a percentage resolves against the PARENT, so whenever a
   * badge is wrapped in a Pressable or any box that is itself sized by the badge, "50%"
   * means "half of myself" — the badge collapses to half its natural width and its
   * label ellipsises to nothing. That is exactly what happened to the Today-screen stat
   * badges (measured 2026-08-15: a 77px button containing a 38px badge showing "উ…").
   *
   * A long badge is stopped from crushing its sibling text by making the SIBLING
   * flexible (`flex: 1`, which the rows already do) and the badge unshrinkable — not by
   * capping the badge against a container whose width the badge itself determines.
   * Only pass this when the badge is a direct child of a known-wide row.
   */
  maxWidthPct,
}: {
  text: string;
  tone?: BadgeTone;
  maxWidthPct?: number;
}): React.ReactElement {
  const styles = useStyles();
  const colors = useColors();
  const t = badgeTones(colors)[tone];
  return (
    <View
      style={[
        styles.badge,
        { backgroundColor: t.bg },
        maxWidthPct === undefined ? null : { maxWidth: `${maxWidthPct}%` },
      ]}
    >
      {/* ONE LINE, always. The badge is `flexShrink: 1` so a long label cannot crush
          the text column beside it — but a shrinkable box whose text may wrap at any
          character has a min-content width of ONE CHARACTER, so in a row of several
          badges they all collapsed into vertical letter-stacks ("Pre/sen/t: 0") instead
          of wrapping onto the next line. Pinning to a single line makes the badge's
          min-content its full label, so it keeps its shape and the 50% cap still
          protects its sibling; only a genuinely oversized label now ellipsizes. */}
      <Text style={[styles.badgeText, { color: t.fg }]} numberOfLines={1} ellipsizeMode="tail">
        {text}
      </Text>
    </View>
  );
}

/** §7 status-badge mapping: container fill + the matching `on…` text token. */
function badgeTones(c: ThemeColors): Record<BadgeTone, { bg: string; fg: string }> {
  return {
    brand: { bg: c.primaryContainer, fg: c.onPrimaryContainer },
    ok: { bg: c.primaryContainer, fg: c.onPrimaryContainer },
    warn: { bg: c.warningContainer, fg: c.warning },
    danger: { bg: c.errorContainer, fg: c.onErrorContainer },
    muted: { bg: c.surfaceAlt, fg: c.textSecondary },
    info: { bg: c.infoContainer, fg: c.info },
    gold: { bg: c.goldContainer, fg: c.onGoldContainer },
  };
}

export function Field({
  label,
  value,
  onChangeText,
  placeholder,
  secureTextEntry,
  secureToggle = false,
  keyboardType,
  autoComplete,
  multiline,
  maxLength,
  autoCapitalize = "none",
  editable = true,
  error,
  helper,
  onSubmitEditing,
  returnKeyType,
  inputStyle,
}: {
  label?: string;
  value: string;
  onChangeText: (t: string) => void;
  placeholder?: string;
  secureTextEntry?: boolean;
  /** UX-7: render a 👁 show/hide toggle on a secure field (password entry). */
  secureToggle?: boolean;
  keyboardType?: KeyboardTypeOptions;
  autoComplete?: TextInputProps["autoComplete"];
  multiline?: boolean;
  maxLength?: number;
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  editable?: boolean;
  error?: string;
  helper?: string;
  /** Fires on Enter (web) / keyboard submit (native) — e.g. submit a login form. */
  onSubmitEditing?: () => void;
  returnKeyType?: TextInputProps["returnKeyType"];
  /** Extra style for the input (e.g. a taller multiline box). */
  inputStyle?: StyleProp<TextStyle>;
}): React.ReactElement {
  const styles = useStyles();
  const colors = useColors();
  const [hidden, setHidden] = React.useState(true);
  const secure = secureToggle ? hidden : secureTextEntry;
  return (
    <View style={styles.fieldWrap}>
      {label ? <Text style={styles.fieldLabel}>{label}</Text> : null}
      <View>
        <TextInput
          style={[
            styles.input,
            multiline && styles.inputMultiline,
            !editable && styles.inputDisabled,
            !!error && styles.inputError,
            secureToggle && { paddingRight: space(10) },
            inputStyle,
          ]}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.textSecondary}
          secureTextEntry={secure}
          keyboardType={keyboardType}
          autoComplete={autoComplete}
          multiline={multiline}
          maxLength={maxLength}
          autoCapitalize={autoCapitalize}
          editable={editable}
          onSubmitEditing={onSubmitEditing}
          returnKeyType={returnKeyType}
        />
        {secureToggle ? (
          <Pressable
            onPress={() => setHidden((h) => !h)}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel={hidden ? "Show password" : "Hide password"}
            style={styles.secureToggle}
          >
            <Text style={{ fontSize: 18 }}>{hidden ? "👁️" : "🙈"}</Text>
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <Text style={styles.fieldError}>⚠ {error}</Text>
      ) : helper ? (
        <Text style={styles.fieldHelper}>{helper}</Text>
      ) : null}
    </View>
  );
}

/** Case/whitespace-insensitive match text (works for Bangla as a plain substring). */
const normalizeSearch = (s: string): string => s.toLowerCase().replace(/\s+/g, "");

/** A tap-to-expand dropdown styled like Field. Options list inline below the
 *  trigger (scrolls past ~9 rows); picking one closes the menu. `searchable`
 *  (UX-1 house rule R-Search — required beyond ~10 options) pins a filter input
 *  above the list that narrows by label + hint as the user types. */
export function Select<T extends string>({
  label,
  value,
  options,
  onChange,
  placeholder,
  emptyText,
  helper,
  error,
  searchable = false,
  foldSearch = (s) => s,
}: {
  label?: string;
  value: T | null;
  options: { label: string; value: T; hint?: string }[];
  onChange: (v: T) => void;
  placeholder?: string;
  emptyText?: string;
  helper?: string;
  error?: string;
  searchable?: boolean;
  /** Applied to the typed text and to the options before matching. */
  foldSearch?: (s: string) => string;
}): React.ReactElement {
  const styles = useStyles();
  const colors = useColors();
  const [open, setOpen] = React.useState(false);
  const [filter, setFilter] = React.useState("");
  const selected = options.find((o) => o.value === value) ?? null;
  const matchText = (s: string): string => normalizeSearch(foldSearch(s));
  const q = matchText(filter);
  const shown =
    searchable && q !== ""
      ? options.filter(
          (o) => matchText(o.label).includes(q) || (o.hint ? matchText(o.hint).includes(q) : false),
        )
      : options;
  function toggle(): void {
    setFilter("");
    setOpen((o) => !o);
  }
  return (
    <View style={styles.fieldWrap}>
      {label ? <Text style={styles.fieldLabel}>{label}</Text> : null}
      <Pressable
        onPress={toggle}
        hitSlop={4}
        style={({ pressed }) => [styles.select, !!error && styles.inputError, pressed && styles.pressed]}
      >
        <Text style={[styles.selectText, !selected && { color: colors.textSecondary }]} numberOfLines={1}>
          {selected ? selected.label : placeholder ?? ""}
        </Text>
        <Text style={styles.selectChevron}>{open ? "▴" : "▾"}</Text>
      </Pressable>
      {open ? (
        <View style={styles.selectMenu}>
          {searchable && options.length > 0 ? (
            <TextInput
              style={styles.selectSearch}
              value={filter}
              onChangeText={setFilter}
              placeholder="🔍"
              placeholderTextColor={colors.textSecondary}
              autoCapitalize="none"
              autoCorrect={false}
            />
          ) : null}
          {shown.length === 0 ? (
            <Text style={styles.selectEmpty}>{emptyText ?? placeholder ?? ""}</Text>
          ) : (
            <ScrollView style={styles.selectScroll} nestedScrollEnabled keyboardShouldPersistTaps="handled">
              {shown.map((o) => {
                const isSel = o.value === value;
                return (
                  <Pressable
                    key={o.value}
                    onPress={() => {
                      onChange(o.value);
                      setFilter("");
                      setOpen(false);
                    }}
                    style={({ pressed }) => [
                      styles.selectOption,
                      isSel && styles.selectOptionOn,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={[styles.selectOptionText, isSel && styles.selectOptionTextOn]} numberOfLines={1}>
                      {o.label}
                    </Text>
                    {o.hint ? (
                      <Text style={styles.selectOptionHint} numberOfLines={1}>
                        {o.hint}
                      </Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </View>
      ) : null}
      {error ? (
        <Text style={styles.fieldError}>⚠ {error}</Text>
      ) : helper ? (
        <Text style={styles.fieldHelper}>{helper}</Text>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------

export function Loader({ label }: { label?: string }): React.ReactElement {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View style={styles.center}>
      <ActivityIndicator size="large" color={colors.primary} />
      {label ? <Muted style={{ marginTop: space(3) }}>{label}</Muted> : null}
    </View>
  );
}

export function EmptyState({
  message,
  action,
}: {
  message: string;
  action?: React.ReactNode;
}): React.ReactElement {
  const styles = useStyles();
  return (
    <View style={styles.center}>
      <Muted style={{ textAlign: "center" }}>{message}</Muted>
      {action ? <View style={{ marginTop: space(4) }}>{action}</View> : null}
    </View>
  );
}

export function ErrorBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}): React.ReactElement {
  const styles = useStyles();
  return (
    <View style={styles.errorBanner}>
      <Text style={styles.errorText}>⚠ {message}</Text>
      {onRetry ? (
        <Pressable onPress={onRetry} style={styles.errorRetry} hitSlop={12} accessibilityLabel="আবার চেষ্টা করুন">
          <Text style={styles.errorRetryText}>↻</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function Notice({
  message,
  tone = "ok",
}: {
  message: string;
  tone?: "ok" | "warn" | "danger" | "info";
}): React.ReactElement {
  const styles = useStyles();
  const colors = useColors();
  const map = {
    ok: { bg: colors.primaryContainer, fg: colors.onPrimaryContainer },
    warn: { bg: colors.warningContainer, fg: colors.warning },
    danger: { bg: colors.errorContainer, fg: colors.onErrorContainer },
    info: { bg: colors.infoContainer, fg: colors.info },
  } as const;
  const t = map[tone];
  return (
    <View style={[styles.notice, { backgroundColor: t.bg }]}>
      <Text style={[styles.noticeText, { color: t.fg }]}>{message}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Styles (token-driven; created per color scheme)
// ---------------------------------------------------------------------------

const useStyles = makeStyles((colors) => ({
  screen: { flex: 1, backgroundColor: colors.bg },
  // §6 web/desktop: the phone layout centered at max 720dp, bg filling the rest.
  // Every screen now fills the available width on large screens (like the Question
  // bank) — the old 720/1400 centered caps are gone. `wide`/`bleed`/`expanded` all
  // resolve to full-width; the props stay for source compatibility.
  frame: { flex: 1, width: "100%" },
  frameWide: { flex: 1, width: "100%" },
  // Full-bleed: no width cap, so a self-scrolling screen's scrollbar sits at the
  // viewport's far edge (not inset at the centered frame's edge).
  frameBleed: { flex: 1, width: "100%" },
  flex: { flex: 1 },
  padded: { padding: space(4) },
  webScrollTail: { paddingBottom: space(16) },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: space(6) },
  pressed: { opacity: 0.7 },

  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space(4),
    marginBottom: space(3),
  },
  cardTappable: { minHeight: 56, justifyContent: "center" },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: space(3) },

  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: space(2),
    gap: space(3),
  },
  // flexShrink is 0 by default in RN, so a LONG label refused to give way and the
  // value — the only shrinkable child — was crushed to a few pixels and wrapped one
  // character per line, leaving a tall empty band with the label floating in its
  // middle (owner report 2026-08-06: observation detail, "Questioning & thinking
  // (Bloom, REF-18 §4)"). Both sides shrink now, and the value keeps a floor so it
  // can never degenerate into a vertical character column again.
  rowLabel: { ...typeScale.secondary, color: colors.textSecondary, flexShrink: 1 },
  rowValue: {
    ...typeScale.secondary,
    fontFamily: typeScale.bodyStrong.fontFamily,
    color: colors.textPrimary,
    flexShrink: 1,
    minWidth: 72,
    textAlign: "right",
  },
  /** Same floor for a NODE value (a Badge, a chip row) — it could not shrink at all. */
  rowValueBox: { flexShrink: 1, alignItems: "flex-end" },

  h1: { ...typeScale.pageTitle, color: colors.textPrimary, marginBottom: space(1) },
  h2: { ...typeScale.sectionTitle, color: colors.textPrimary, marginBottom: space(1) },
  body: { ...typeScale.body, color: colors.textPrimary },
  muted: { ...typeScale.secondary, color: colors.textSecondary },

  // maxWidth + flexShrink: a button with a long title (e.g. "Brief: <three children's names>")
  // kept its full one-line width and ran off the right edge of the card on a phone (owner
  // 2026-11-15, meeting list). Capped at its container, it shrinks and its title wraps.
  btn: {
    minHeight: 48,
    maxWidth: "100%",
    flexShrink: 1,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space(4),
    paddingVertical: space(2),
  },
  btnText: { ...typeScale.button, textAlign: "center", flexShrink: 1 },
  btnDisabled: { backgroundColor: colors.surfaceAlt, borderColor: colors.surfaceAlt },

  chip: {
    minHeight: 36,
    maxWidth: "100%", // a long chip label wraps inside the row instead of running off a phone screen
    flexShrink: 1,
    justifyContent: "center",
    borderRadius: radius.pill,
    borderWidth: 1,
    paddingHorizontal: space(3),
    paddingVertical: space(1),
    marginRight: space(2),
    marginBottom: space(2),
  },
  chipOn: { backgroundColor: colors.primaryContainer, borderColor: colors.primary },
  chipOff: { backgroundColor: colors.surface, borderColor: colors.border },
  chipTextOn: { ...typeScale.chip, color: colors.onPrimaryContainer },
  chipTextOff: { ...typeScale.chip, color: colors.textPrimary },
  chipRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center" },

  // A badge sits beside a text column all over this app. RN defaults flexShrink to
  // 0, so a long label (an English notification-kind sentence, a parent-facing
  // status) kept its full intrinsic width and the flexible column next to it
  // collapsed to a few pixels — the title then wrapped ONE CHARACTER PER LINE
  // (owner report, 2026-08-15, notification inbox). `flexShrink` + a maxWidth cap
  // makes the badge yield instead, and its own text wraps inside the cap.
  badge: {
    borderRadius: radius.sm,
    paddingHorizontal: space(2),
    paddingVertical: space(1),
    alignSelf: "flex-start",
    // NOT shrinkable: a badge is a fixed-meaning chip, and shrinking one only ever
    // produces an unreadable stub. Rows protect their text column with `flex: 1`
    // instead, so the long side gives way rather than the label.
    flexShrink: 0,
  },
  badgeText: typeScale.chip,

  fieldWrap: { marginBottom: space(4) },
  fieldLabel: { ...typeScale.secondary, color: colors.textSecondary, marginBottom: space(1) },
  fieldHelper: { ...typeScale.secondary, color: colors.textSecondary, marginTop: space(1) },
  fieldError: { ...typeScale.secondary, color: colors.error, marginTop: space(1) },
  input: {
    minHeight: 48,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: space(3),
    paddingVertical: space(2),
    ...typeScale.body,
    color: colors.textPrimary,
  },
  inputMultiline: { minHeight: 120, textAlignVertical: "top" },
  inputDisabled: { backgroundColor: colors.surfaceAlt, color: colors.textSecondary },
  inputError: { borderColor: colors.error },
  secureToggle: {
    position: "absolute",
    right: 0,
    top: 0,
    bottom: 0,
    width: 48,
    alignItems: "center",
    justifyContent: "center",
  },

  select: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: space(3),
    paddingVertical: space(2),
    gap: space(2),
  },
  selectText: { ...typeScale.body, color: colors.textPrimary, flex: 1 },
  selectChevron: { ...typeScale.body, color: colors.textSecondary },
  selectMenu: {
    marginTop: space(1),
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    overflow: "hidden",
  },
  selectScroll: { maxHeight: 420 },
  selectEmpty: { ...typeScale.secondary, color: colors.textSecondary, padding: space(3) },
  selectSearch: {
    minHeight: 44,
    paddingHorizontal: space(3),
    paddingVertical: space(2),
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    ...typeScale.body,
    color: colors.textPrimary,
  },
  selectOption: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: space(3),
    paddingVertical: space(2),
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  selectOptionOn: { backgroundColor: colors.primaryContainer },
  selectOptionText: { ...typeScale.body, color: colors.textPrimary },
  selectOptionTextOn: { color: colors.onPrimaryContainer, fontFamily: typeScale.bodyStrong.fontFamily },
  selectOptionHint: { ...typeScale.secondary, color: colors.textSecondary },

  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.errorContainer,
    borderRadius: radius.md,
    padding: space(3),
    marginBottom: space(3),
    gap: space(2),
  },
  errorText: { ...typeScale.secondary, color: colors.onErrorContainer, flex: 1 },
  errorRetry: { paddingHorizontal: space(2) },
  errorRetryText: { ...typeScale.sectionTitle, color: colors.onErrorContainer },

  notice: { borderRadius: radius.md, padding: space(3), marginBottom: space(3) },
  noticeText: { ...typeScale.secondary, fontFamily: typeScale.chip.fontFamily },
}));
