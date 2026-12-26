/**
 * Reading and sorting the school's game list. The class range, "বেশি মানায়:" and the
 * place ("কোথায়:") are free text the office types, so everything here tolerates text it
 * cannot read: such a game is marked and moved to the end, never silently left out.
 */
import { splitTextLinks } from "./textLinks";

/** নার্সারি = 0, কেজি = 1, ১ম = 2 … ৬ষ্ঠ = 7. */
export const GAME_LEVELS = [0, 1, 2, 3, 4, 5, 6, 7] as const;
export type GameSuits = "boys" | "girls";
export type GamePlace = "class" | "field";
export type GameSort = "class" | "name" | "newest" | "equipment";

export interface GameRow {
  id: string;
  nameBn: string;
  rulesBn: string;
  forClassesBn: string | null;
  equipment: { itemBn: string; qty: number }[];
}

export interface GameFilter {
  search: string;
  level: number | null;
  suits: GameSuits | null;
  place: GamePlace | null;
  sort: GameSort;
}

export const NO_GAME_FILTER: GameFilter = { search: "", level: null, suits: null, place: null, sort: "class" };

/** য় can be typed as one letter (U+09DF) or as য + nukta; both must match. */
const plain = (s: string): string => s.replace(/\u09df/g, "\u09af\u09bc").toLowerCase();

const CLASS_WORDS: [string, number][] = (
  [
    ["নার্সারি", 0], ["নার্সারী", 0], ["কেজি", 1],
    ["১ম", 2], ["২য়", 3], ["৩য়", 4], ["৪র্থ", 5], ["৫ম", 6], ["৬ষ্ঠ", 7],
  ] as [string, number][]
).map(([w, n]) => [plain(w), n]);

export interface GameClasses {
  /** null when the range cannot be read. */
  range: { from: number; to: number } | null;
  suits: GameSuits | null;
}

export function parseGameClasses(text: string | null | undefined): GameClasses {
  const [head = "", ...rest] = plain(text ?? "").split(/·|(?=বেশি মানা)/);
  const tail = rest.join(" ");
  const boys = tail.includes(plain("ছেলে"));
  const girls = tail.includes(plain("মেয়ে"));
  const suits: GameSuits | null = boys === girls ? null : boys ? "boys" : "girls";

  const range = head.replace(/শ্রেণি|শ্রেণী|ক্লাস/g, " ").trim();
  if (range === "সব" || range === "সকল") return { range: { from: 0, to: 7 }, suits };
  const levels = range.split(/\s*(?:[-‐‑‒–—―−]|থেকে)\s*/).map((part) => CLASS_WORDS.find(([w]) => w === part.trim())?.[1]);
  if (levels.length > 2 || levels.some((n) => n === undefined)) return { range: null, suits };
  const nums = levels as number[];
  return { range: { from: Math.min(...nums), to: Math.max(...nums) }, suits };
}

/** The places on the "কোথায়:" line of the rules; empty when there is no readable line. */
export function parseGamePlaces(rulesBn: string): GamePlace[] {
  const line = /^\s*কোথা[^\s:ঃ：]*\s*[:ঃ：]\s*([^।\n]*)/m.exec(plain(rulesBn))?.[1] ?? "";
  const places: GamePlace[] = [];
  if (line.includes("ক্লাস") || line.includes("শ্রেণি")) places.push("class");
  if (line.includes("মাঠ")) places.push("field");
  return places;
}

export interface ShownGame<G extends GameRow> {
  game: G;
  noClass: boolean;
  noPlace: boolean;
}

/** `games` arrives from the server already in name order; that order breaks every tie. */
export function arrangeGames<G extends GameRow>(games: G[], f: GameFilter): ShownGame<G>[] {
  const words = plain(f.search).trim();
  const rows = games.flatMap((game, index) => {
    const { range, suits } = parseGameClasses(game.forClassesBn);
    const places = parseGamePlaces(game.rulesBn);
    if (f.level !== null && range && (f.level < range.from || f.level > range.to)) return [];
    if (f.suits && suits && suits !== f.suits) return [];
    if (f.place && places.length > 0 && !places.includes(f.place)) return [];
    if (words) {
      const hay = [game.nameBn, splitTextLinks(game.rulesBn).text, ...game.equipment.map((e) => e.itemBn)];
      if (!hay.some((s) => plain(s).includes(words))) return [];
    }
    const noClass = range === null;
    const noPlace = places.length === 0;
    // Unread games go last, then the chosen side's own games before the ones for both.
    const group = [
      (f.level !== null && noClass) || (f.place !== null && noPlace) ? 1 : 0,
      f.suits && !suits ? 1 : 0,
    ];
    return [{ game, noClass, noPlace, index, group, range }];
  });

  const bySort = (a: (typeof rows)[number], b: (typeof rows)[number]): number => {
    switch (f.sort) {
      case "class":
        return (a.range?.from ?? 99) - (b.range?.from ?? 99) || (a.range?.to ?? 99) - (b.range?.to ?? 99);
      case "newest":
        // A MongoDB id begins with its creation time.
        return a.game.id < b.game.id ? 1 : a.game.id > b.game.id ? -1 : 0;
      case "equipment":
        return a.game.equipment.length - b.game.equipment.length;
      case "name":
        return 0;
    }
  };

  return rows
    .sort((a, b) => a.group[0] - b.group[0] || a.group[1] - b.group[1] || bySort(a, b) || a.index - b.index)
    .map(({ game, noClass, noPlace }) => ({ game, noClass, noPlace }));
}
