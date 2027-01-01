/**
 * Reopening a homework after a save: the edit form must be filled from the sheet as it is NOW. The save returns only
 * the HomeworkItem, so urql keeps the old MasteryPaper in its cache. Real urql client + cache, fake server.
 */
import { cacheExchange, createClient, fetchExchange, gql } from "@urql/core";
import { ForbiddenError as ScopeRefusal } from "@pothos/plugin-scope-auth";
import { GraphQLError } from "graphql";
import { maskErrorExposingDomain } from "../observability/errorMask";
import { MasteryWorkError } from "../modules/mastery/services/MasteryWorkService";

const { readSheet } = require("../../../app/src/lib/homeworkSheet") as {
  readSheet: (client: unknown, query: unknown, paperId: string) => Promise<{ detail?: Detail; error?: Error }>;
};
const { homeworkFormGate } = require("../../../app/src/lib/homeworkSheet") as {
  homeworkFormGate: (setting: object, needsSheet: boolean, sheet: object | null) => { show: string; of?: string; picker?: boolean };
};
const { takeNewParams, registerUnsavedForm } = require("../../../app/src/lib/unsavedForm") as {
  takeNewParams: (samePress: boolean, ask: () => Promise<boolean>, show: () => void) => Promise<void>;
  registerUnsavedForm: (isDirty: () => boolean) => () => void;
};
const { MASTERY_PAPER_QUERY } = require("../../../app/src/graphql/mastery") as { MASTERY_PAPER_QUERY: any };
const picker = require("../../../app/src/lib/homeworkPicker") as {
  emptyPicker: (carry: null, saved: string) => object;
  pickerReducer: (s: object, a: object) => object;
  saveArgs: (s: object) => { freeLines: Line[] };
};

interface Line { kind: string; textBn: string; estMinutes: number }
interface Detail { paper: { paperId: string }; freeLines: Line[] }

const SAVE = gql`
  mutation Save($description: String!) {
    updateHomeworkItem(description: $description) { __typename id description }
  }
`;

function fakeServer() {
  const server = { text: "line A", offline: false, fail: null as Error | null };
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    if (server.offline) throw new TypeError("Network request failed");
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, string> };
    if (server.fail) {
      // The error as the real server sends it: wrapped by graphql-js, then through the mask.
      const sent = maskErrorExposingDomain(new GraphQLError(server.fail.message, { originalError: server.fail }), "Unexpected error.") as GraphQLError;
      return new Response(JSON.stringify({ errors: [sent.toJSON()], data: null }), { headers: { "content-type": "application/json" } });
    }
    let data: object;
    if (query.includes("mutation")) {
      server.text = variables.description!;
      data = { updateHomeworkItem: { __typename: "HomeworkItem", id: "1", description: server.text } };
    } else {
      data = {
        masteryPaper: {
          __typename: "MasteryPaperDetail",
          paper: { __typename: "MasteryPaper", id: "p1", paperId: "MP-1", locked: false, items: [] },
          freeLines: [{ __typename: "HomeworkFreeLine", kind: "TEXTBOOK", textBn: server.text, estMinutes: 20 }],
        },
      };
    }
    return new Response(JSON.stringify({ data }), { headers: { "content-type": "application/json" } });
  };
  const client = createClient({ url: "http://fake.test/graphql", exchanges: [cacheExchange, fetchExchange], fetch: fetch as typeof globalThis.fetch, preferGetMethod: false });
  return { server, client };
}

describe("reopening a saved homework", () => {
  it("open, save a new text, open again: the sheet has the new line, and a further save keeps it", async () => {
    const { client } = fakeServer();
    const first = await readSheet(client, MASTERY_PAPER_QUERY, "MP-1");
    expect(first.detail!.freeLines[0]!.textBn).toBe("line A");
    await client.mutation(SAVE, { description: "line B" }).toPromise();

    // The fault: a cache-first read still answers with the sheet from before the save.
    const cached = await client.query(MASTERY_PAPER_QUERY, { paperId: "MP-1" }).toPromise();
    expect(cached.data.masteryPaper.freeLines[0].textBn).toBe("line A");

    const again = await readSheet(client, MASTERY_PAPER_QUERY, "MP-1");
    expect(again.detail!.freeLines[0]!.textBn).toBe("line B");
    const state = picker.pickerReducer(picker.emptyPicker(null, "line B"), { type: "load", items: [], freeLines: again.detail!.freeLines });
    expect(picker.saveArgs(state).freeLines.map((l) => l.textBn)).toEqual(["line B"]);
  });

  it("offline: an error and no sheet, never the copy read earlier", async () => {
    const { server, client } = fakeServer();
    await readSheet(client, MASTERY_PAPER_QUERY, "MP-1");
    server.offline = true;
    const answer = await readSheet(client, MASTERY_PAPER_QUERY, "MP-1");
    expect(answer.error).toBeTruthy();
    expect(answer.detail).toBeUndefined();
  });
});

describe("what the edit form draws", () => {
  const known = { data: { masteryPolicy: {} }, fetching: false };
  const answerFor = async (fail: Error | null, offline = false) => {
    const { server, client } = fakeServer();
    Object.assign(server, { fail, offline });
    return readSheet(client, MASTERY_PAPER_QUERY, "MP-1");
  };

  it.each([
    ["no mastery:view", new ScopeRefusal("Not authorized to resolve Query.masteryPaper", {} as never)],
    ["not the routine's teacher", new MasteryWorkError("অন্য কোনো কথা", "FORBIDDEN")],
  ])("refused (%s): the form without the picker, and no sheet to send", async (_why, fail) => {
    const answer = await answerFor(fail);
    expect(answer.detail).toBeUndefined(); // the screen sends a sheet only once `detail` is there
    expect(homeworkFormGate(known, true, answer)).toEqual({ show: "form", picker: false });
  });

  it("network or server failure: error and retry", async () => {
    for (const answer of [await answerFor(null, true), await answerFor(new Error("sheet read broke")), await answerFor(new MasteryWorkError("এই কাজটি পাওয়া যায়নি।"))]) {
      expect(homeworkFormGate(known, true, answer)).toMatchObject({ show: "error", of: "sheet" });
    }
  });

  it("the switch setting: a missing policy is never read as off", async () => {
    const failed = (await answerFor(new Error("policy read broke"))).error; // the server's own failure
    const offline = (await answerFor(null, true)).error;
    for (const [data, error] of [[null, failed], [{ masteryPolicy: null }, failed], [undefined, offline]] as const) {
      expect(homeworkFormGate({ data, error, fetching: false }, false, null)).toMatchObject({ show: "error", of: "setting" });
    }
    for (const academicLoop2027On of [false, true]) {
      const data = { masteryPolicy: { resolved: { academicLoop2027On } } };
      expect(homeworkFormGate({ data, fetching: false }, false, null)).toEqual({ show: "form", picker: true });
    }
  });

  it("the switch setting: loader while pending, error and retry on failure, the form if it is not theirs to read", async () => {
    expect(homeworkFormGate({ fetching: true }, false, null)).toEqual({ show: "loader" });
    const failed = (await answerFor(null, true)).error;
    expect(homeworkFormGate({ fetching: false, error: failed }, false, null)).toMatchObject({ show: "error", of: "setting" });
    expect(homeworkFormGate({ fetching: true, error: failed }, false, null)).toEqual({ show: "loader" }); // retrying
    const refused = (await answerFor(new ScopeRefusal("Not authorized", {} as never))).error;
    expect(homeworkFormGate({ fetching: false, error: refused }, false, null)).toEqual({ show: "form", picker: true }); // switch reads as off
    expect(homeworkFormGate(known, true, null)).toEqual({ show: "loader" });
  });
});

describe("the class-note button on an open form", () => {
  it("asks when the form is dirty and keeps it on 'stay'; no question when clean or on the same press", async () => {
    let dirty = true;
    const off = registerUnsavedForm(() => dirty);
    const ask = jest.fn(async () => false);
    const show = jest.fn();
    await takeNewParams(false, ask, show);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(show).not.toHaveBeenCalled();
    await takeNewParams(true, ask, show);
    dirty = false;
    await takeNewParams(false, ask, show);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledTimes(2);
    off();
  });
});
