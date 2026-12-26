/**
 * The school's games as their own page: they are played in lessons as well as on trips.
 * Search, filter by class / who it suits / place, and sort. Reads the same `tripGames`
 * query as the trip program; `trip:manage` may add and edit.
 */
import React, { useState } from "react";
import { RefreshControl, View } from "react-native";
import { useQuery } from "urql";
import { TRIP_GAMES_QUERY } from "../../graphql/tripProgram";
import { Button, Chip, ChipRow, Field, Muted, Notice, Screen } from "../../components/ui";
import { QueryGate } from "../../components/QueryGate";
import { usePullRefresh } from "../../lib/useRefresh";
import { friendlyError } from "../../lib/errors";
import { arrangeGames, GAME_LEVELS, NO_GAME_FILTER, type GameFilter } from "../../lib/gameList";
import { STR, bnNum } from "../../lib/labels";
import { useAuth } from "../../auth/AuthContext";
import { space } from "../../theme";
import { GameLibrary } from "../trips/GameLibrary";
import type { Run } from "../trips/tripProgramParts";

type Msg = { tone: "ok" | "danger"; text: string };

/** One group of choices; wraps, so none is hidden off the side of a phone. */
function Choices<T>({ options, value, onPick }: { options: [T, string][]; value: T; onPick: (v: T) => void }): React.ReactElement {
  return (
    <ChipRow>
      {options.map(([v, label]) => (
        <Chip key={label} label={label} selected={v === value} onPress={() => onPick(v)} />
      ))}
    </ChipRow>
  );
}

export default function GamesScreen(): React.ReactElement {
  const { can } = useAuth();
  const canManage = can("trip:manage");
  const [q, refetch] = useQuery({ query: TRIP_GAMES_QUERY, variables: { activeOnly: !canManage }, requestPolicy: "cache-and-network" });
  const games = q.data?.tripGames ?? [];
  const reload = (): void => refetch({ requestPolicy: "network-only" });
  const { refreshing, onRefresh } = usePullRefresh(q.fetching, reload);

  const [filter, setFilter] = useState<GameFilter>(NO_GAME_FILTER);
  const pick = (patch: Partial<GameFilter>): void => setFilter((f) => ({ ...f, ...patch }));
  const changed = (Object.keys(NO_GAME_FILTER) as (keyof GameFilter)[]).some((k) => filter[k] !== NO_GAME_FILTER[k]);
  const shown = arrangeGames(games, filter);
  const byId = new Map(shown.map((s) => [s.game.id, s]));

  const [msg, setMsg] = useState<Msg | null>(null);
  const [busy, setBusy] = useState(false);
  const run: Run = async (fn, ok) => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fn();
      if (res.error) {
        setMsg({ tone: "danger", text: friendlyError(res.error) });
        return false;
      }
      if (ok) setMsg({ tone: "ok", text: ok });
      reload();
      return true;
    } catch (e) {
      setMsg({ tone: "danger", text: e instanceof Error ? e.message : String(e) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const classLabels = [
    STR.gamesClassNursery, STR.gamesClassKg, STR.gamesClass1, STR.gamesClass2,
    STR.gamesClass3, STR.gamesClass4, STR.gamesClass5, STR.gamesClass6,
  ];

  const header = (
    <View style={{ gap: space(1) }}>
      <Field label={STR.gamesSearch} value={filter.search} onChangeText={(search) => pick({ search })} />
      <Choices<GameFilter["level"]>
        value={filter.level}
        onPick={(level) => pick({ level })}
        options={[[null, STR.gamesAllClasses], ...GAME_LEVELS.map((n): [number, string] => [n, classLabels[n]])]}
      />
      <Choices<GameFilter["suits"]>
        value={filter.suits}
        onPick={(suits) => pick({ suits })}
        options={[[null, STR.gamesBoth], ["boys", STR.gamesBoys], ["girls", STR.gamesGirls]]}
      />
      <Choices<GameFilter["place"]>
        value={filter.place}
        onPick={(place) => pick({ place })}
        options={[[null, STR.gamesAllPlaces], ["class", STR.gamesInClass], ["field", STR.gamesInField]]}
      />
      <Muted>{STR.gamesSortBy}</Muted>
      <Choices<GameFilter["sort"]>
        value={filter.sort}
        onPick={(sort) => pick({ sort })}
        options={[["class", STR.gamesSortClass], ["name", STR.gamesSortName], ["newest", STR.gamesSortNewest], ["equipment", STR.gamesSortEquipment]]}
      />
      <Muted>{STR.gamesCount.replace("{total}", bnNum(games.length)).replace("{shown}", bnNum(shown.length))}</Muted>
      {changed ? (
        <View style={{ alignItems: "flex-start" }}>
          <Button title={STR.gamesClear} variant="ghost" onPress={() => setFilter(NO_GAME_FILTER)} />
        </View>
      ) : null}
    </View>
  );

  return (
    <Screen scroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      <QueryGate results={[q]} onRetry={reload} loaderLabel={STR.loading}>
        {msg ? <Notice tone={msg.tone} message={msg.text} /> : null}
        <GameLibrary
          games={shown.map((s) => s.game)}
          canManage={canManage}
          run={run}
          busy={busy}
          header={header}
          emptyMessage={games.length > 0 ? STR.gamesNoneFound : undefined}
          marks={(g) => {
            const s = byId.get(g.id);
            return [
              ...(s?.noClass ? [STR.gamesNoClass] : []),
              ...(s?.noPlace && filter.place ? [STR.gamesNoPlace] : []),
            ];
          }}
        />
      </QueryGate>
    </Screen>
  );
}
