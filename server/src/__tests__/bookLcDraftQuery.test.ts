/**
 * GlitchTip #69 — the S11 draft query (the app's exact selection) on a draft built the MCP way
 * (openEditDraft source "mcp" → applyChapterEdit + putChapter with change rows → submitDraft) returns
 * every change row with its refs, and every notApplied item as { code, textBn }.
 */
jest.mock("../modules/platform/services/DriveStore", () => require("./bookLcFixtures").driveMock);
import { graphql, type ExecutionResult } from "graphql";
import { setupLc, teardownLc, resetBooks, importSample, item, type LcFx } from "./bookLcFixtures";
import { applyChapterEdit, openEditDraft, putChapter, submitDraft, draftChapterText } from "../modules/book-lifecycle/services/draftService";
import { BookEditDraft } from "../modules/book-lifecycle/models/BookEditDraft";
import { acceptDraft, decideDraftChapter } from "../modules/book-lifecycle/services/versionService";
import { builder } from "../schema";
import "../registerResolvers";

jest.setTimeout(120_000);
let fx: LcFx;
beforeAll(async () => {
  fx = await setupLc();
});
afterAll(async () => teardownLc(fx));
beforeEach(async () => resetBooks());

// Same selection as app/src/graphql/bookLifecycle.ts BL_DRAFT.
const CHANGE = `chapterKey where page beforeExcerpt afterExcerpt reason refs route sacred`;
const DRAFT = `id bookId status source baseVersionId baseLabel newChapters missingChapters rekeyConfirmed protectedChanged protectedConfirmed
  chapters { key newSha title status mode isNew removed opsCount findings { code level messageBn } unexplained { index beforeText afterText runHash acked } notApplied { code textBn } }
  changes { ${CHANGE} } blocking { code level messageBn } warnings { code level messageBn } acceptedVersionId createdAt`;
const Q = `query BookLcDraft($id: String!) { bookLcDraft(id: $id) { ${DRAFT} } }`;

const run = (id: string) =>
  graphql({ schema: builder.toSchema(), source: Q, variableValues: { id }, contextValue: { auth: fx.auth.principal } }) as Promise<ExecutionResult<{ bookLcDraft: { changes: { refs: string[] | null; page: string | null; sacred: boolean }[]; chapters: { notApplied: { code: string; textBn: string }[] }[] } }>>;

it("an MCP-built draft reads back complete: refs on every change row, page null, sacred false, notApplied as code/textBn", async () => {
  const P = fx.auth.principal;
  const { book } = await importSample(P);
  const f = await item(P, book._id.toString(), "direct_fix");
  const d = await openEditDraft(P, book._id.toString(), { source: "mcp", baseVersion: "v7.4", feedback: [f.code], instructions: [], origin: "claude" } as never);
  const base1 = d.chapters.find((c) => c.key === "ch-001")!.baseSha;
  await applyChapterEdit(P, d._id.toString(), { schema: "book-chapter-edit/v1", draft: d._id.toString(), chapter: "ch-001", baseSha: base1, ops: [{ op: "replace", before: "1টি নৌকা", after: "একটি নৌকা", refs: [f.code] }] }, "claude");
  const t2 = (await draftChapterText(d, "ch-002"))!;
  await putChapter(P, d._id.toString(), "ch-002", t2.replace("calm today", "quiet today"), [{ chapterKey: "ch-002", beforeExcerpt: "calm today", afterExcerpt: "quiet today", reason: "শব্দ", refs: [f.code] }], "claude");
  // The prod draft carries a chapter-level notApplied item written as { ref, reasonBn }.
  await BookEditDraft.updateOne({ _id: d._id, "chapters.key": "ch-001" }, { $set: { "chapters.$.notApplied": [{ ref: f.code, reasonBn: "পাওয়া যায়নি" }] } });
  await submitDraft(P, d._id.toString(), { summaryBn: "সংখ্যা কথায়", bump: "minor" }, "claude");

  const r = await run(d._id.toString());
  expect(r.errors).toBeUndefined();
  const out = r.data!.bookLcDraft;
  expect(out.changes.length).toBeGreaterThanOrEqual(2);
  for (const c of out.changes) {
    expect(Array.isArray(c.refs)).toBe(true);
    expect(c.refs).toContain(f.code);
    expect(c.page).toBeNull();
    expect(c.sacred).toBe(false);
  }
  const ch1 = out.chapters.find((c) => (c as unknown as { key: string }).key === "ch-001")!;
  expect(ch1.notApplied).toEqual([{ code: f.code, textBn: "পাওয়া যায়নি" }]);

  // The owner's path: accept chapter by chapter, then the new version's change list reads back too.
  await decideDraftChapter(P, d._id.toString(), "ch-001", true);
  await decideDraftChapter(P, d._id.toString(), "ch-002", true);
  const v = await acceptDraft(P, d._id.toString(), { summaryBn: "সংখ্যা কথায়", bump: "minor" });
  const vr = (await graphql({ schema: builder.toSchema(), source: `query($id: String!) { bookLcVersion(id: $id) { changes { ${CHANGE} } } }`, variableValues: { id: v._id.toString() }, contextValue: { auth: P } })) as ExecutionResult<{ bookLcVersion: { changes: { chapterKey: string; refs: string[] }[] } }>;
  expect(vr.errors).toBeUndefined();
  expect(vr.data!.bookLcVersion.changes.length).toBeGreaterThanOrEqual(2);
  for (const c of vr.data!.bookLcVersion.changes) {
    expect(c.chapterKey).toMatch(/^ch-00[12]$/);
    expect(c.refs).toContain(f.code);
  }
});
