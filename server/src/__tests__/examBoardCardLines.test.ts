/** Closed paper card: a finished round-1 line stays beside the round-2 line (20 Dec 2026). */
const { cardBatches, holderText } = require("../../../app/src/lib/examBoardView") as {
  cardBatches: (row: never) => never[];
  holderText: (b: never) => string;
};

const b = (round: number, stage: string, left: string | null) =>
  ({ batchId: `b${round}`, round, teacherName: `T${round}`, students: 12, saved: 12, stage, left }) as never;

describe("cardBatches", () => {
  it("keeps the finished 1st round with ✔ and the 2nd round still out, in order", () => {
    const row = { batches: [b(2, "ACCEPTED", "CHECK"), b(1, "BACK", null)] } as never;
    const lines = cardBatches(row).map(holderText);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("✔");
    expect(lines[0]).toContain("T1");
    expect(lines[1]).toContain("T2");
    expect(lines[1]).not.toContain("✔");
  });
});
