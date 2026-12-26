/**
 * The games page reads free text: class range, who it suits, place (`app/src/lib/gameList.ts`).
 */
// Typed here: the server project cannot import app source.
type GameListRow = { id: string; nameBn: string; rulesBn: string; forClassesBn: string | null; equipment: { itemBn: string; qty: number }[] };
type GameListFilter = { search: string; level: number | null; suits: "boys" | "girls" | null; place: "class" | "field" | null; sort: "class" | "name" | "newest" | "equipment" };
const { parseGameClasses, parseGamePlaces, arrangeGames, NO_GAME_FILTER } = require("../../../app/src/lib/gameList") as {
  parseGameClasses: (s: string | null | undefined) => { range: { from: number; to: number } | null; suits: GameListFilter["suits"] };
  parseGamePlaces: (rulesBn: string) => string[];
  arrangeGames: (games: GameListRow[], f: GameListFilter) => { game: GameListRow; noClass: boolean; noPlace: boolean }[];
  NO_GAME_FILTER: GameListFilter;
};

const range = (from: number, to: number) => ({ from, to });

describe("parseGameClasses", () => {
  it("reads the forms the office types", () => {
    expect(parseGameClasses("নার্সারি–১ম শ্রেণি")).toEqual({ range: range(0, 2), suits: null });
    expect(parseGameClasses("কেজি–৪র্থ শ্রেণি").range).toEqual(range(1, 5));
    expect(parseGameClasses("৫ম–৬ষ্ঠ শ্রেণি").range).toEqual(range(6, 7));
    expect(parseGameClasses("নার্সারি–কেজি").range).toEqual(range(0, 1));
    expect(parseGameClasses("৩য়–৬ষ্ঠ শ্রেণি · বেশি মানায়: ছেলেদের ক্লাস")).toEqual({ range: range(4, 7), suits: "boys" });
    expect(parseGameClasses("৩য়–৬ষ্ঠ শ্রেণি · বেশি মানায়: মেয়েদের ক্লাস").suits).toBe("girls");
  });

  it("reads one class, a hyphen, and both spellings of য়", () => {
    expect(parseGameClasses("৩য় শ্রেণি").range).toEqual(range(4, 4));
    expect(parseGameClasses("কেজি").range).toEqual(range(1, 1));
    expect(parseGameClasses("১ম - ৩য় শ্রেণি").range).toEqual(range(2, 4));
    expect(parseGameClasses("২\u09df–৩\u09af\u09bc শ্রেণি").range).toEqual(range(3, 4));
    expect(parseGameClasses("বেশি মানায়: মে\u09dfেদের ক্লাস").suits).toBeNull();
    expect(parseGameClasses("১ম শ্রেণি · বেশি মানা\u09df: মে\u09dfেদের ক্লাস").suits).toBe("girls");
    expect(parseGameClasses("সকল").range).toEqual(range(0, 7));
  });

  it("says nothing rather than guess", () => {
    for (const s of [null, undefined, "", "  ", "ছোটরা", "৭ম শ্রেণি", "১ম–৩য়–৫ম", "১ম, ২য়"]) {
      expect(parseGameClasses(s).range).toBeNull();
    }
  });
});

describe("parseGamePlaces", () => {
  it("reads the কোথায় line only", () => {
    expect(parseGamePlaces("১। খেলা।\nকোথায়: ক্লাসে। দল: ২ জন, মাঠে নয়।")).toEqual(["class"]);
    expect(parseGamePlaces("কোথা\u09df: মাঠে বা ক্লাসে। দল: ৪ জন।")).toEqual(["class", "field"]);
    expect(parseGamePlaces("কোথায়: মাঠে বা বড় ঘরে।")).toEqual(["field"]);
    expect(parseGamePlaces("মাঠে বৃত্ত করুন। কোথায় গেল খুঁজুন।")).toEqual([]);
  });
});

describe("arrangeGames", () => {
  const g = (id: string, nameBn: string, forClassesBn: string | null, place = "", items: string[] = []) => ({
    id,
    nameBn,
    forClassesBn,
    rulesBn: place ? `নিয়ম।\nকোথায়: ${place}।\nভিডিও: https://drive.google.com/x` : "নিয়ম।",
    equipment: items.map((itemBn) => ({ itemBn, qty: 1 })),
  });
  // Name order, as the server returns it.
  const games = [
    g("a1", "ক", "৩য়–৬ষ্ঠ শ্রেণি", "মাঠে", ["বল", "দড়ি"]),
    g("a5", "খ", null),
    g("a2", "গ", "নার্সারি–১ম শ্রেণি", "ক্লাসে"),
    g("a4", "ঘ", "কেজি–৪র্থ শ্রেণি · বেশি মানায়: ছেলেদের ক্লাস", "ক্লাসে বা মাঠে", ["রুমাল"]),
    g("a3", "ঙ", "১ম–৩য় শ্রেণি · বেশি মানায়: মেয়েদের ক্লাস", "মাঠে", ["চক"]),
  ];
  const names = (f: Partial<GameListFilter>) => arrangeGames(games, { ...NO_GAME_FILTER, ...f }).map((x) => x.game.nameBn).join("");

  it("sorts by class (youngest first), name, newest and least equipment", () => {
    expect(names({})).toBe("গঘঙকখ");
    expect(names({ sort: "name" })).toBe("কখগঘঙ");
    expect(names({ sort: "newest" })).toBe("খঘঙগক");
    expect(names({ sort: "equipment" })).toBe("খগঘঙক");
  });

  it("keeps a game it cannot read, at the end and marked", () => {
    expect(names({ level: 0, sort: "name" })).toBe("গখ");
    expect(names({ level: 7 })).toBe("কখ");
    expect(names({ place: "class", sort: "name" })).toBe("গঘখ");
    expect(arrangeGames(games, { ...NO_GAME_FILTER, level: 7 }).map((x) => x.noClass)).toEqual([false, true]);
  });

  it("puts the chosen side first, then the ones for both, without the other side", () => {
    expect(names({ suits: "boys", sort: "name" })).toBe("ঘকখগ");
    expect(names({ suits: "girls", sort: "name" })).toBe("ঙকখগ");
    expect(names({ suits: "boys", level: 2, place: "class" })).toBe("ঘগখ");
  });

  it("searches name, rules and equipment, not the link", () => {
    expect(names({ search: "রুমাল" })).toBe("ঘ");
    expect(names({ search: "ক", sort: "name" })).toContain("ক");
    expect(names({ search: "মাঠে", sort: "name" })).toBe("কঘঙ");
    expect(names({ search: "drive" })).toBe("");
  });
});
