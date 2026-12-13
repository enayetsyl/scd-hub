/**
 * Trip board maths (app/src/screens/trips/tripStats.ts is pure, so it is tested from here):
 * class order, "no care group" ignoring children who ride with an adult, absent people leaving vehicle counts.
 * Made-up names only.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { classLevelRank, computeTripStats, sortByClassLevel, absentLeaderGroupIds, vehicleOptionsForGroup } = require("../../../app/src/screens/trips/tripStats") as {
  classLevelRank: (label: string) => number | null;
  computeTripStats: (people: never[], groups: never[]) => { noCareGroup: number; leaderAbsentChildren: number; absent: number; left: number; vehicles: { capacity: number | null; occupants: { nameBn: string }[] }[]; careGroups: { leaderAbsent: boolean; orphans: number }[] };
  absentLeaderGroupIds: (people: never[], groups: never[]) => Set<string>;
  vehicleOptionsForGroup: (people: never[], careGroupId: string, movingIds: string[]) => { single: string | null; options: string[] };
  sortByClassLevel: <T extends { label: string }>(rows: T[]) => T[];
};

export {};
const person = (o: Record<string, unknown>) =>
  ({ id: String(o.nameBn), kind: "STUDENT", nameBn: "x", classLabelBn: null, gender: "M", careGroupId: null, gameGroupId: null, vehicleGroupId: null, seatLabelBn: null, withPersonId: null, noteBn: null, absent: false, staffId: null, leftAt: null, leftWithBn: null, ...o }) as never;
const grp = (o: Record<string, unknown>) => ({ id: "g", kind: "VEHICLE", code: "L", nameBn: "গাড়ি", order: 1, helperNames: [], helperStaffIds: [], ...o }) as never;

describe("trip board stats", () => {
  test("class order: nursery, KG, then 1st, 2nd … ; unknown last in first-seen order", () => {
    const labels = ["৬ষ্ঠ শ্রেণি", "২য় শ্রেণি", "কেজি", "নার্সারি", "৩য় শ্রেণি", "অজানা ক", "১ম শ্রেণি", "অজানা খ", "৫ম", "৪র্থ"];
    expect(sortByClassLevel(labels.map((label) => ({ label }))).map((r) => r.label)).toEqual([
      "নার্সারি", "কেজি", "১ম শ্রেণি", "২য় শ্রেণি", "৩য় শ্রেণি", "৪র্থ", "৫ম", "৬ষ্ঠ শ্রেণি", "অজানা ক", "অজানা খ",
    ]);
    expect(classLevelRank("")).toBeNull();
    expect(classLevelRank("Class 7")).toBe(9);
  });

  test("a child riding with an adult is not 'no care group'; absent people do not take a seat", () => {
    const people: never[] = [
      person({ nameBn: "মা", kind: "GUEST", vehicleGroupId: "v1" }),
      person({ nameBn: "শিশু", kind: "CHILD", withPersonId: "মা", vehicleGroupId: "v1" }),
      person({ nameBn: "একা শিশু", kind: "CHILD" }),
      person({ nameBn: "অতিথি", kind: "GUEST", vehicleGroupId: "v1", absent: true }),
      person({ nameBn: "চলে গেছে", kind: "STUDENT", careGroupId: "c1", vehicleGroupId: "v1", absent: true, leftAt: "2026-12-13T05:00:00Z" }),
    ];
    const s = computeTripStats(people as never[], [grp({ id: "v1", capacity: 10 }), grp({ id: "c1", kind: "CARE" })] as never[]);
    expect(s.noCareGroup).toBe(1);
    expect(s.vehicles[0].occupants.map((p) => p.nameBn)).toEqual(["মা", "শিশু"]);
    expect(s.absent).toBe(1);
    expect(s.left).toBe(1);
  });

  test("an absent teacher's care group: children count as unassigned until the group is handed over", () => {
    const groups = [grp({ id: "c1", kind: "CARE", leaderStaffId: "t1" }), grp({ id: "c2", kind: "CARE", leaderStaffId: "t2", order: 2 })] as never[];
    const people = [
      person({ nameBn: "শিক্ষিকা ক", kind: "STAFF", staffId: "t1", absent: true }),
      person({ nameBn: "শিক্ষক খ", kind: "STAFF", staffId: "t2" }),
      person({ nameBn: "ছাত্র ১", careGroupId: "c1" }),
      person({ nameBn: "ছাত্র ২", careGroupId: "c1" }),
      person({ nameBn: "শিশু", kind: "CHILD", careGroupId: "c1", withPersonId: "মা" }),
      person({ nameBn: "ছাত্র ৩", careGroupId: "c2" }),
      person({ nameBn: "ছাত্র ৪" }),
    ] as never[];
    expect([...absentLeaderGroupIds(people, groups)]).toEqual(["c1"]);
    const s = computeTripStats(people, groups);
    expect(s.careGroups.map((r) => [r.leaderAbsent, r.orphans])).toEqual([[true, 2], [false, 0]]);
    expect(s.leaderAbsentChildren).toBe(2);
    expect(s.noCareGroup).toBe(3); // ছাত্র ৪ has no group, plus the two under the absent teacher
    // handed over to teacher খ: nothing left unassigned by the absent teacher
    const handed = [grp({ id: "c1", kind: "CARE", leaderStaffId: "t2" }), groups[1]] as never[];
    expect(computeTripStats(people, handed).noCareGroup).toBe(1);
  });

  test("an absent child in an absent teacher's group is not 'no teacher'; a present helper covers the group; capacity 0 = unset", () => {
    const groups = [grp({ id: "c1", kind: "CARE", leaderStaffId: "t1" }), grp({ id: "v1", capacity: 0 })] as never[];
    const people = [
      person({ nameBn: "শিক্ষিকা ক", kind: "STAFF", staffId: "t1", absent: true }),
      person({ nameBn: "ছাত্র ১", careGroupId: "c1" }),
      person({ nameBn: "ছাত্র ২", careGroupId: "c1", absent: true }),
      person({ nameBn: "ছাত্র ৩", careGroupId: "c1", absent: true, leftAt: "2026-12-13T05:00:00Z" }),
    ] as never[];
    const s = computeTripStats(people, groups);
    expect(s.careGroups[0].orphans).toBe(1);
    expect(s.leaderAbsentChildren).toBe(1);
    expect(s.vehicles[0].capacity).toBeNull();
    // a helper on the trip who is present is in charge
    const withHelper = [grp({ id: "c1", kind: "CARE", leaderStaffId: "t1", helperStaffIds: ["t9"] })] as never[];
    const helperPresent = [...people, person({ nameBn: "সহকারী", kind: "STAFF", staffId: "t9" })] as never[];
    expect([...absentLeaderGroupIds(helperPresent, withHelper)]).toEqual([]);
    const helperAbsent = [...people, person({ nameBn: "সহকারী", kind: "STAFF", staffId: "t9", absent: true })] as never[];
    expect([...absentLeaderGroupIds(helperAbsent, withHelper)]).toEqual(["c1"]);
  });

  test("vehicle offer after a move: one clear vehicle is applied by the server; several are offered", () => {
    const people = [
      person({ nameBn: "ক", careGroupId: "c2", vehicleGroupId: "L3" }),
      person({ nameBn: "খ", careGroupId: "c2", vehicleGroupId: "L3" }),
      person({ nameBn: "গ", careGroupId: "c3", vehicleGroupId: "L3" }),
      person({ nameBn: "ঘ", careGroupId: "c3", vehicleGroupId: "L4" }),
      person({ nameBn: "ঙ", careGroupId: "c1", vehicleGroupId: "L4" }),
    ] as never[];
    expect(vehicleOptionsForGroup(people, "c2", ["ঙ"])).toEqual({ single: "L3", options: ["L3"] });
    const tie = vehicleOptionsForGroup(people, "c3", ["ঙ"]);
    expect(tie.single).toBeNull();
    expect([...tie.options].sort()).toEqual(["L3", "L4"]);
    expect(vehicleOptionsForGroup(people, "none", [])).toEqual({ single: null, options: [] });
  });
});
