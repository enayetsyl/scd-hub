/**
 * The school's game list: card, add / edit form. Used by the games page and by the
 * trip program's খেলার তালিকা tab.
 */
import React, { useState } from "react";
import { Linking, View } from "react-native";
import { useMutation } from "urql";
import { UPSERT_TRIP_GAME, type TripGameT } from "../../graphql/tripProgram";
import { Badge, Body, Button, Card, Chip, EmptyState, Field, Muted } from "../../components/ui";
import { STR, bnNum } from "../../lib/labels";
import { splitTextLinks } from "../../lib/textLinks";
import { useToast } from "../../state/ToastContext";
import { space } from "../../theme";
import { SaveBar, SectionHead, patchAt, rowWrap, small, toInt, type Run } from "./tripProgramParts";

type GameDraft = {
  gameId?: string;
  nameBn: string;
  rulesBn: string;
  items: { itemBn: string; qty: string }[];
  minPlayers: string;
  forClassesBn: string;
  active: boolean;
};

/** The rules as staff read them: each video link is a button, not a URL. */
function GameRules({ rulesBn }: { rulesBn: string }): React.ReactElement {
  const toast = useToast();
  const { text, links } = splitTextLinks(rulesBn);
  const open = (url: string): void => {
    Linking.openURL(url).catch(() => toast.show(STR.tripProgVideoFailed, "danger"));
  };
  return (
    <>
      {text ? <Body>{text}</Body> : null}
      {links.map((url, i) => (
        <View key={url} style={{ marginVertical: space(1), alignItems: "flex-start" }}>
          <Button
            title={links.length > 1 ? STR.tripProgWatchVideoN.replace("{n}", bnNum(i + 1)) : STR.tripProgWatchVideo}
            variant="secondary"
            style={small}
            onPress={() => open(url)}
          />
        </View>
      ))}
    </>
  );
}

export function GameLibrary({
  games,
  canManage,
  run,
  busy,
  header,
  emptyMessage,
  marks,
}: {
  games: TripGameT[];
  canManage: boolean;
  run: Run;
  busy: boolean;
  /** Shown above the list, not above the edit form. */
  header?: React.ReactNode;
  emptyMessage?: string;
  /** Extra badges on a card. */
  marks?: (g: TripGameT) => string[];
}): React.ReactElement {
  const [, upsertGame] = useMutation(UPSERT_TRIP_GAME);
  const [draft, setDraft] = useState<GameDraft | null>(null);

  const fromGame = (g: TripGameT): GameDraft => ({
    gameId: g.id,
    nameBn: g.nameBn,
    rulesBn: g.rulesBn,
    items: g.equipment.map((e) => ({ itemBn: e.itemBn, qty: String(e.qty) })),
    minPlayers: g.minPlayers ? String(g.minPlayers) : "",
    forClassesBn: g.forClassesBn ?? "",
    active: g.active,
  });
  const send = (d: GameDraft, ok: string): Promise<boolean> => {
    const items = d.items.filter((x) => x.itemBn.trim() !== "");
    const mp = d.minPlayers.trim() === "" ? undefined : toInt(d.minPlayers, 1);
    return run(
      () => upsertGame({
        gameId: d.gameId,
        nameBn: d.nameBn,
        rulesBn: d.rulesBn,
        itemBns: items.map((x) => x.itemBn),
        qtys: items.map((x) => toInt(x.qty, 1)),
        minPlayers: mp,
        forClassesBn: d.forClassesBn.trim() === "" ? undefined : d.forClassesBn,
        active: d.active,
      }),
      ok,
    );
  };
  const save = async (): Promise<void> => {
    if (!draft) return;
    if (await send(draft, STR.tripProgGameSaved)) setDraft(null);
  };

  if (draft) {
    return (
      <View style={{ gap: space(2) }}>
        <Card>
          <Field label={STR.tripProgGameName} value={draft.nameBn} placeholder={STR.tripProgGameNamePlaceholder} autoCapitalize="sentences" onChangeText={(v) => setDraft({ ...draft, nameBn: v })} />
          <Field label={STR.tripProgGameRules} value={draft.rulesBn} placeholder={STR.tripProgGameRulesPlaceholder} multiline autoCapitalize="sentences" onChangeText={(v) => setDraft({ ...draft, rulesBn: v })} />
          <View style={rowWrap}>
            <View style={{ flexGrow: 1, flexBasis: 120 }}>
              <Field label={STR.tripProgMinPlayers} value={draft.minPlayers} keyboardType="numeric" onChangeText={(v) => setDraft({ ...draft, minPlayers: v })} />
            </View>
            <View style={{ flexGrow: 1, flexBasis: 120 }}>
              <Field label={STR.tripProgForClasses} value={draft.forClassesBn} autoCapitalize="sentences" onChangeText={(v) => setDraft({ ...draft, forClassesBn: v })} />
            </View>
          </View>
          <SectionHead text={STR.tripProgGameEquipment} />
          {draft.items.map((it, i) => (
            <View key={i} style={{ marginBottom: space(1) }}>
              <View style={rowWrap}>
                <View style={{ flexGrow: 3, flexBasis: 140 }}>
                  <Field label={STR.tripProgItemName} value={it.itemBn} placeholder={STR.tripProgItemNamePlaceholder} autoCapitalize="sentences" onChangeText={(v) => setDraft({ ...draft, items: patchAt(draft.items, i, { itemBn: v }) })} />
                </View>
                <View style={{ flexGrow: 1, flexBasis: 80 }}>
                  <Field label={STR.tripProgQty} value={it.qty} keyboardType="numeric" onChangeText={(v) => setDraft({ ...draft, items: patchAt(draft.items, i, { qty: v }) })} />
                </View>
              </View>
              <Button title={STR.tripProgDelete} variant="ghost" style={small} onPress={() => setDraft({ ...draft, items: draft.items.filter((_, k) => k !== i) })} />
            </View>
          ))}
          <Button title={STR.tripProgAddEquipmentRow} variant="secondary" onPress={() => setDraft({ ...draft, items: [...draft.items, { itemBn: "", qty: "1" }] })} />
          <View style={{ marginTop: space(2), alignItems: "flex-start" }}>
            <Chip label={STR.tripProgActive} selected={draft.active} onPress={() => setDraft({ ...draft, active: !draft.active })} />
          </View>
        </Card>
        <SaveBar busy={busy} onSave={save} onCancel={() => setDraft(null)} />
      </View>
    );
  }

  return (
    <View style={{ gap: space(2) }}>
      {canManage ? (
        <Button title={STR.tripProgAddGame} variant="secondary" onPress={() => setDraft({ nameBn: "", rulesBn: "", items: [], minPlayers: "", forClassesBn: "", active: true })} />
      ) : null}
      {header}
      {games.length === 0 ? <EmptyState message={emptyMessage ?? STR.tripProgNoGames} /> : null}
      {games.map((g) => (
        <Card key={g.id}>
          <View style={rowWrap}>
            <Body style={{ fontWeight: "700" }}>{g.nameBn}</Body>
            {!g.active ? <Badge text={STR.tripProgInactive} tone="muted" /> : null}
            {marks?.(g).map((m) => <Badge key={m} text={m} tone="warn" />)}
          </View>
          {g.rulesBn ? <GameRules rulesBn={g.rulesBn} /> : null}
          {g.minPlayers ? <Muted>{STR.tripProgMinPlayers}: {bnNum(g.minPlayers)}</Muted> : null}
          {g.forClassesBn ? <Muted>{STR.tripProgForClasses}: {g.forClassesBn}</Muted> : null}
          {g.equipment.length > 0 ? <Muted>{STR.tripProgGameEquipment}: {g.equipment.map((e) => `${e.itemBn} × ${bnNum(e.qty)}`).join(", ")}</Muted> : null}
          {canManage ? (
            <View style={[rowWrap, { marginTop: space(1) }]}>
              <Button title={STR.tripProgEdit} variant="ghost" style={small} onPress={() => setDraft(fromGame(g))} />
              <Button
                title={g.active ? STR.tripProgDeactivate : STR.tripProgActivate}
                variant="ghost"
                style={small}
                onPress={() => { void send({ ...fromGame(g), active: !g.active }, g.active ? STR.tripProgGameDeleted : STR.tripProgGameSaved); }}
              />
            </View>
          ) : null}
        </Card>
      ))}
    </View>
  );
}
