/**
 * Review screens show the passage a question is built on (stimulus_ref → stimulus artifact).
 * DB-free: ContentArtifact.find is mocked; asserts ONE batched query per call.
 */
const mockFind = jest.fn();

jest.mock("../modules/content/models/ContentArtifact", () => ({
  ContentArtifact: {
    find: (f: unknown) => ({
      select: () => ({ lean: () => Promise.resolve(mockFind(f)) }),
    }),
  },
}));

import { loadPassages, passageFor } from "../modules/content/services/StimulusLookup";

const stim = (id: string, title: string, content: string) => ({
  envelopeJson: { payload: { stimulus_id: id, title, content, stimulus_type: "passage" } },
});

describe("passage for a question", () => {
  beforeEach(() => mockFind.mockReset());

  test("a question with stimulus_ref gets passageTitle/passageText, via ONE query", async () => {
    mockFind.mockReturnValue([stim("STIM-1", "Rafi's Day", "Rafi went to school."), stim("STIM-2", "T2", "Text two.")]);
    const payloads = [{ stimulus_ref: "STIM-1" }, { stimulus_ref: "STIM-1" }, { stimulus_ref: "STIM-2" }, {}];
    const map = await loadPassages(payloads);
    expect(mockFind).toHaveBeenCalledTimes(1);
    expect(mockFind.mock.calls[0][0]).toMatchObject({
      docType: "stimulus",
      current: true,
      "envelopeJson.payload.stimulus_id": { $in: ["STIM-1", "STIM-2"] },
    });
    expect(passageFor(payloads[0], map)).toEqual({ title: "Rafi's Day", text: "Rafi went to school." });
    expect(passageFor(payloads[2], map)).toEqual({ title: "T2", text: "Text two." });
  });

  test("no stimulus_ref, or an unknown one, gives nulls", async () => {
    mockFind.mockReturnValue([]);
    const payloads = [{}, { stimulus_ref: "STIM-MISSING" }];
    const map = await loadPassages(payloads);
    expect(passageFor(payloads[0], map)).toEqual({ title: null, text: null });
    expect(passageFor(payloads[1], map)).toEqual({ title: null, text: null });
  });

  test("a page with no refs runs no query", async () => {
    const map = await loadPassages([{}, { question_text: "x" }]);
    expect(mockFind).not.toHaveBeenCalled();
    expect(map.size).toBe(0);
  });
});
