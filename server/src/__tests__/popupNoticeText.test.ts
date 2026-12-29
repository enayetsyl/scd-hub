/**
 * Pop-up notices — a written comment with an answer (needsText / answerText).
 *
 *   button       needsText is kept for CHOICE only, survives a live edit and a copy, and reads
 *                false on a pop-up stored without it; refused with one answer per child
 *   answer       text is trimmed; no text (old app) is accepted; over 1000 is refused; ignored on
 *                a button without needsText; follows a changed answer; cleared by a re-show
 *   reading      the sender's per-person list (popup_notice:view) and the writer's own pop-up
 *
 * In-memory MongoDB, real services and schema.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql } from "graphql";
import type { AppContext } from "../context";
import { User } from "../modules/foundation/models/User";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";
import { Guardian } from "../modules/foundation/models/Guardian";
import { GuardianLink } from "../modules/foundation/models/GuardianLink";
import { PopupNotice } from "../modules/popup-notices/models/PopupNotice";
import { PopupNoticeRecipient } from "../modules/popup-notices/models/PopupNoticeRecipient";
import {
  duplicatePopupNotice,
  editLiveNotice,
  myPopupQueue,
  popupRecipientsPage,
  publishPopupNotice,
  recordPopupEvent,
  savePopupDraft,
  type PopupNoticeInput,
} from "../modules/popup-notices/services/PopupNoticeService";
import { builder } from "../schema";
import "../modules/popup-notices/resolvers/popupNotice";

jest.setTimeout(120_000);

let mongo: MongoMemoryServer;
const NOW = new Date("2026-10-26T04:00:00.000Z"); // 10:00 Dhaka
let seq = 0;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await Promise.all(
    [User, Class, Section, Student, Guardian, GuardianLink, PopupNotice, PopupNoticeRecipient].map((m) => (m as unknown as mongoose.Model<unknown>).deleteMany({})),
  );
});

const ctxOf = (userId: string, role: string): AppContext => ({ auth: { userId, role } } as unknown as AppContext);

async function user(name: string, role: string): Promise<string> {
  seq += 1;
  const r = await User.collection.insertOne({
    name, role, phone: `88017000${String(seq).padStart(5, "0")}`, passwordHash: "x", active: true,
    additionalTemplates: [], grantedPermissions: [], revokedPermissions: [],
  });
  return r.insertedId.toString();
}

async function guardian(name: string, kids: Types.ObjectId[] = []): Promise<string> {
  seq += 1;
  const r = await Guardian.collection.insertOne({ identifierKind: "phone", identifier: `0190000${seq}`, name, phone: `8801900000${seq}`, loginEnabled: true, active: true });
  for (const k of kids) await GuardianLink.collection.insertOne({ guardianId: r.insertedId, studentId: k, relation: "mother", active: true });
  return r.insertedId.toString();
}

const BUTTONS = [
  { kind: "CHOICE", labelBn: "সব ঠিক আছে" },
  { kind: "CHOICE", labelBn: "বদলাতে হবে", needsText: true },
];

function input(over: Partial<PopupNoticeInput> = {}): PopupNoticeInput {
  return {
    titleBn: "পরিকল্পনা",
    bodyBn: "দেখে উত্তর দিন।",
    audience: { staff: { roles: ["TEACHER"] } },
    rules: { mustAct: true },
    actions: BUTTONS,
    endsOn: "2026-11-02",
    ...over,
  };
}

/** A published notice to two teachers. */
async function published(over: Partial<PopupNoticeInput> = {}) {
  const office = await user("Office", "OFFICE");
  const teacher = await user("Teacher One", "TEACHER");
  const other = await user("Teacher Two", "TEACHER");
  const sender = ctxOf(office, "OFFICE");
  const draft = await savePopupDraft(sender, null, input(over));
  const n = await publishPopupNotice(sender, draft.id, NOW);
  return { office, sender, teacher, other, n };
}

const answer = (teacher: string, noticeId: string, choiceId: string, text?: string) =>
  recordPopupEvent(ctxOf(teacher, "TEACHER"), { noticeId, kind: "ACTED", choiceId, text }, NOW);

const stored = async (noticeId: string, recipientId: string) =>
  (await PopupNoticeRecipient.findOne({ noticeId, recipientId: new Types.ObjectId(recipientId), test: false }).lean())!;

const change = { rules: { mustAct: true, allowAnswerChange: true } };

describe("the button", () => {
  test("needsText: CHOICE only, default false, kept by a live edit and by a copy", async () => {
    const { sender, n } = await published({ actions: [{ kind: "ACK", labelBn: "ঠিক আছে", needsText: true }, ...BUTTONS] });
    expect(n.actions.map((a) => a.needsText)).toEqual([false, false, true]);
    const edited = await editLiveNotice(sender, n.id, { titleBn: "New", bodyBn: "New", endsOn: "2026-11-02" }, NOW);
    expect(edited.actions.map((a) => a.needsText)).toEqual([false, false, true]);
    const copy = await duplicatePopupNotice(sender, n.id, NOW);
    expect(copy.actions.map((a) => a.needsText)).toEqual([false, false, true]);
  });

  test("a pop-up stored without needsText still reads, as false", async () => {
    const { teacher, n } = await published();
    await PopupNotice.collection.updateOne({ _id: new Types.ObjectId(n.id) }, { $unset: { "actions.0.needsText": "", "actions.1.needsText": "" } });
    const shown = await graphql({
      schema: builder.toSchema(),
      source: "mutation($input: PopupEventInput!) { recordPopupEvent(input: $input) { actions { needsText } } }",
      variableValues: { input: { noticeId: n.id, kind: "SEEN" } },
      contextValue: ctxOf(teacher, "TEACHER"),
    });
    expect(shown.errors).toBeUndefined();
    expect(JSON.parse(JSON.stringify(shown.data)).recordPopupEvent.actions).toEqual([{ needsText: false }, { needsText: false }]);
  });

  test("refused with one answer per child", async () => {
    const sender = ctxOf(await user("Office", "OFFICE"), "OFFICE");
    await expect(savePopupDraft(sender, null, input({ audience: { guardian: {} }, perChild: true }))).rejects.toThrow(/one answer per child/);
  });
});

describe("the answer", () => {
  test("text is trimmed and saved on the writer's row only", async () => {
    const { teacher, other, n } = await published();
    const show = await answer(teacher, n.id, "a2", "  Page 3 is wrong  ");
    expect(show!.answerText).toBe("Page 3 is wrong");
    expect((await stored(n.id, teacher)).answerText).toBe("Page 3 is wrong");
    expect((await stored(n.id, other)).answerText ?? null).toBeNull();
  });

  test("an old app sends no text: the answer is accepted", async () => {
    const { teacher, other, n } = await published();
    await answer(teacher, n.id, "a2");
    await answer(other, n.id, "a2", "   ");
    for (const id of [teacher, other]) {
      const row = await stored(n.id, id);
      expect(row).toMatchObject({ choiceId: "a2", state: "ACTED" });
      expect(row.answerText ?? null).toBeNull();
    }
  });

  test("over 1000 characters is refused and nothing is saved; 1000 is accepted", async () => {
    const { teacher, n } = await published();
    await expect(answer(teacher, n.id, "a2", "a".repeat(1001))).rejects.toThrow(/too long/);
    expect((await stored(n.id, teacher)).choiceId ?? null).toBeNull();
    await answer(teacher, n.id, "a2", "a".repeat(1000));
    expect((await stored(n.id, teacher)).answerText).toHaveLength(1000);
  });

  test("a button without needsText ignores the text", async () => {
    const { teacher, n } = await published();
    await answer(teacher, n.id, "a1", "a".repeat(1001));
    const row = await stored(n.id, teacher);
    expect(row.choiceId).toBe("a1");
    expect(row.answerText ?? null).toBeNull();
  });

  test("the text follows a changed answer and never stays behind", async () => {
    const { teacher, n } = await published(change);
    await answer(teacher, n.id, "a2", "first");
    await answer(teacher, n.id, "a2", "second");
    expect((await stored(n.id, teacher)).answerText).toBe("second");
    await answer(teacher, n.id, "a1");
    expect((await stored(n.id, teacher)).answerText).toBeNull();
    await answer(teacher, n.id, "a2", "third");
    await answer(teacher, n.id, "a2");
    expect((await stored(n.id, teacher)).answerText).toBeNull();
  });

  test("when changes are off, a repeat of the answer leaves the text alone", async () => {
    const { teacher, n } = await published();
    await answer(teacher, n.id, "a2", "first");
    await answer(teacher, n.id, "a2");
    await answer(teacher, n.id, "a2", "rewritten");
    expect((await stored(n.id, teacher)).answerText).toBe("first");
    await expect(answer(teacher, n.id, "a1")).rejects.toThrow(/বদলানো যাবে না/);
  });

  test("a re-show clears the old text with the old answer", async () => {
    const { sender, teacher, n } = await published();
    await answer(teacher, n.id, "a2", "old words");
    await editLiveNotice(sender, n.id, { titleBn: "New", bodyBn: "New", endsOn: "2026-11-02", reshow: true }, NOW);
    expect((await stored(n.id, teacher)).answerText).toBeNull();
  });
});

describe("who reads the text", () => {
  const Q = `query($id: String!) { popupRecipientsPage(id: $id) { rows { name answerText } } }`;

  test("the office sees it in the per-person list", async () => {
    const { office, teacher, n } = await published();
    await answer(teacher, n.id, "a2", "Page 3 is wrong");
    expect((await popupRecipientsPage(n.id, "done", {})).rows.map((r) => r.answerText)).toEqual(["Page 3 is wrong"]);
    const res = await graphql({ schema: builder.toSchema(), source: Q, variableValues: { id: n.id }, contextValue: ctxOf(office, "OFFICE") });
    expect(res.errors).toBeUndefined();
    expect(JSON.parse(JSON.stringify(res.data)).popupRecipientsPage.rows).toEqual([
      { name: "Teacher One", answerText: "Page 3 is wrong" },
      { name: "Teacher Two", answerText: null },
    ]);
  });

  test("teachers and guardians cannot read the list; another recipient's pop-up has no text", async () => {
    const { teacher, other, n } = await published();
    await answer(teacher, n.id, "a2", "private words");
    const mum = await guardian("Mum");
    for (const ctx of [ctxOf(other, "TEACHER"), ctxOf(teacher, "TEACHER"), ctxOf(mum, "GUARDIAN")]) {
      const res = await graphql({ schema: builder.toSchema(), source: Q, variableValues: { id: n.id }, contextValue: ctx });
      expect(res.errors).toBeDefined();
      expect(JSON.stringify(res.data)).not.toContain("private words");
    }
    const theirs = await myPopupQueue(ctxOf(other, "TEACHER"), NOW);
    expect(theirs.map((s) => s.answerText)).toEqual([null]);
  });
});

describe("a pop-up read again keeps its page and link buttons", () => {
  const app = (p: string) => require("fs").readFileSync(require("path").resolve(__dirname, "../../../app/src", p), "utf8") as string;
  it("the sheet offers them again without recording, and My messages opens the target", () => {
    const sheet = app("components/PopupSheet.tsx");
    expect(sheet).toContain("reread ? [...(show.canChangeAnswer ? choices : []), ...pages] : show.actions");
    expect(sheet).toMatch(/if \(reread && opensPage\(a\)\) \{\s*onOpenAgain\?\.\(a\);\s*return;/);
    const mine = app("screens/popup/MyPopupsScreen.tsx");
    expect(mine).toMatch(/onOpenAgain=\{\(action\) => \{/);
    expect(mine).toContain("Linking.openURL(action.target)");
  });
});
