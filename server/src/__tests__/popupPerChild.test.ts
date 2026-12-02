/**
 * Pop-up notices — one answer PER CHILD (owner, 2026-12-02: picnic / winter-clothes).
 *
 *   validation   guardians only, at least two CHOICE buttons
 *   publish      childIds + each child's own class label are frozen on the guardian's row
 *   answer       refuses a child outside the family, a bad button, another guardian's row,
 *                the whole-notice ACTED event; partial answers leave the row open, every child
 *                answered = ACTED + done; the change rule; ✕ does not finish a half-answered one
 *   report       counts are per child, unreachable families are listed, copy-friendly list
 *   old notices  no perChild: the same behaviour as before
 *
 * In-memory MongoDB, real services.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { AppContext } from "../context";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";
import { Guardian } from "../modules/foundation/models/Guardian";
import { GuardianLink } from "../modules/foundation/models/GuardianLink";
import { User } from "../modules/foundation/models/User";
import { PopupNotice } from "../modules/popup-notices/models/PopupNotice";
import { PopupNoticeRecipient } from "../modules/popup-notices/models/PopupNoticeRecipient";
import {
  PopupNoticeError,
  answerPopupChild,
  editLiveNotice,
  myPopupHistoryPage,
  myPopupQueue,
  popupNoticeReport,
  popupRecipientsPage,
  publishPopupNotice,
  recordPopupEvent,
  savePopupDraft,
  type PopupNoticeInput,
} from "../modules/popup-notices/services/PopupNoticeService";

jest.setTimeout(120_000);

let mongo: MongoMemoryServer;
const NOW = new Date("2026-12-03T04:00:00.000Z"); // 10:00 Dhaka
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

async function office(): Promise<AppContext> {
  seq += 1;
  const r = await User.collection.insertOne({
    name: "Office",
    role: "OFFICE",
    phone: `88017000${String(seq).padStart(5, "0")}`,
    passwordHash: "x",
    active: true,
    additionalTemplates: [],
    grantedPermissions: [],
    revokedPermissions: [],
  });
  return ctxOf(r.insertedId.toString(), "OFFICE");
}

async function klass(level: number): Promise<Types.ObjectId> {
  const r = await Class.collection.insertOne({ level, nameBn: `L${level}`, academicYearId: new Types.ObjectId(), active: true });
  return r.insertedId;
}
async function section(classId: Types.ObjectId, code: string, nameBn: string): Promise<Types.ObjectId> {
  const r = await Section.collection.insertOne({ classId, code, nameBn, active: true });
  return r.insertedId;
}
async function student(name: string, classId: Types.ObjectId, sectionId: Types.ObjectId): Promise<Types.ObjectId> {
  seq += 1;
  const r = await Student.collection.insertOne({ schoolId: `S-${seq}`, name, classId, sectionId, active: true });
  return r.insertedId;
}
async function guardian(name: string, kids: Types.ObjectId[], loginEnabled = true): Promise<string> {
  seq += 1;
  const r = await Guardian.collection.insertOne({ identifierKind: "phone", identifier: `0190000${seq}`, name, phone: `8801900000${seq}`, loginEnabled, active: true });
  for (const k of kids) await GuardianLink.collection.insertOne({ guardianId: r.insertedId, studentId: k, relation: "mother", active: true });
  return r.insertedId.toString();
}

const GO_STAY = [
  { kind: "CHOICE", labelBn: "যাবে" },
  { kind: "CHOICE", labelBn: "যাবে না" },
];

function input(over: Partial<PopupNoticeInput> = {}): PopupNoticeInput {
  return {
    titleBn: "১৩ ডিসেম্বর — পিকনিক",
    bodyBn: "{সন্তান} ({শ্রেণি}) — যাবে কি?",
    audience: { guardian: { classLevels: [] } },
    rules: { allowSnooze: true, maxSnooze: 5 },
    actions: GO_STAY,
    endsOn: "2026-12-10",
    repeat: "daily",
    perChild: true,
    ...over,
  };
}

/** Class 1 (Main) + Class 3 (Boys); a two-child family, a one-child family, a family with no login, a child with no guardian. */
async function school() {
  const c1 = await klass(1);
  const c3 = await klass(3);
  const s1 = await section(c1, "Main", "প্রধান");
  const s3 = await section(c3, "Boys", "বালক");
  const amina = await student("Amina", c1, s1);
  const babu = await student("Babu", c3, s3);
  const chaya = await student("Chaya", c3, s3);
  const dina = await student("Dina", c1, s1);
  const orphan = await student("Orphan", c1, s1);
  const mum = await guardian("Two Kids Mum", [amina, babu]);
  const solo = await guardian("Chaya Dad", [chaya]);
  const nologin = await guardian("No Login Mum", [dina], false);
  const stranger = await guardian("Stranger", []);
  return { amina, babu, chaya, dina, orphan, mum, solo, nologin, stranger };
}

async function published(over: Partial<PopupNoticeInput> = {}) {
  const sender = await office();
  const draft = await savePopupDraft(sender, null, input(over));
  const n = await publishPopupNotice(sender, draft.id, NOW);
  return { sender, n };
}

const showFor = async (g: string, noticeId: string) => (await myPopupQueue(ctxOf(g, "GUARDIAN"), NOW)).find((s) => s.noticeId === noticeId)!;
const answer = (g: string, noticeId: string, studentId: Types.ObjectId | string, choiceId: string, at = NOW) =>
  answerPopupChild(ctxOf(g, "GUARDIAN"), { noticeId, studentId: studentId.toString(), choiceId }, at);

describe("per-child pop-ups: validation", () => {
  test("guardians only, and at least two CHOICE buttons", async () => {
    const sender = await office();
    await expect(savePopupDraft(sender, null, input({ audience: { staff: { roles: ["TEACHER"] } } }))).rejects.toThrow(/শুধু অভিভাবকদের/);
    await expect(savePopupDraft(sender, null, input({ audience: { guardian: {}, staff: { roles: ["TEACHER"] } } }))).rejects.toThrow(PopupNoticeError);
    await expect(savePopupDraft(sender, null, input({ actions: [GO_STAY[0]] }))).rejects.toThrow(/অন্তত দুটি/);
    await expect(
      savePopupDraft(sender, null, input({ actions: [{ kind: "ACK", labelBn: "ঠিক আছে" }, GO_STAY[0]] })),
    ).rejects.toThrow(/অন্তত দুটি/);
    const ok = await savePopupDraft(sender, null, input());
    expect(ok.perChild).toBe(true);
  });

  test("a re-save without perChild keeps it; an old draft stays false", async () => {
    const sender = await office();
    const d = await savePopupDraft(sender, null, input());
    const { perChild: _p, ...rest } = input({ titleBn: "Edited" });
    const again = await savePopupDraft(sender, d.id, rest);
    expect(again.perChild).toBe(true);
    const old = await savePopupDraft(sender, null, input({ perChild: undefined }));
    expect(old.perChild).toBe(false);
  });
});

describe("per-child pop-ups: publish snapshot", () => {
  test("childIds and each child's own class label are frozen, in step with the names", async () => {
    const s = await school();
    const { n } = await published();
    expect(n.perChild).toBe(true);
    const row = await PopupNoticeRecipient.findOne({ noticeId: n.id, recipientId: new Types.ObjectId(s.mum) }).lean();
    const ids = (row!.vars.childIds ?? []).map(String);
    expect(ids.sort()).toEqual([s.amina, s.babu].map(String).sort());
    const byName = new Map(row!.vars.childNames.map((name, i) => [name, { id: String(row!.vars.childIds![i]), label: row!.vars.childClassLabels![i] }]));
    expect(byName.get("Amina")).toEqual({ id: String(s.amina), label: "প্রথম শ্রেণি" });
    expect(byName.get("Babu")!.id).toBe(String(s.babu));
    expect(byName.get("Babu")!.label).toMatch(/তৃতীয়/);
    // The family with no guardian row is a STUDENT row, unreachable, with its one child.
    const orphan = await PopupNoticeRecipient.findOne({ noticeId: n.id, recipientKind: "STUDENT" }).lean();
    expect(orphan!.reachable).toBe(false);
    expect((orphan!.vars.childIds ?? []).map(String)).toEqual([String(s.orphan)]);
  });

  test("the queue lists the caller's children with no answers yet", async () => {
    const s = await school();
    const { n } = await published();
    const show = await showFor(s.mum, n.id);
    expect(show.perChild).toBe(true);
    expect(show.children.map((c) => c.name).sort()).toEqual(["Amina", "Babu"]);
    expect(show.children.every((c) => c.choiceId === null)).toBe(true);
    expect(show.children.find((c) => c.name === "Amina")!.classLabel).toBe("প্রথম শ্রেণি");
  });
});

describe("per-child pop-ups: answering", () => {
  test("refuses a child outside the family, a bad button, another guardian's row, a non-recipient, and the whole-notice answer", async () => {
    const s = await school();
    const { n } = await published();
    await expect(answer(s.mum, n.id, s.chaya, "a1")).rejects.toThrow(/তালিকায় নেই/);
    await expect(answer(s.mum, n.id, "not-an-id", "a1")).rejects.toThrow(/তালিকায় নেই/);
    await expect(answer(s.mum, n.id, s.amina, "a9")).rejects.toThrow(/উত্তরটি বার্তায় নেই/);
    // Chaya's father cannot answer for the two-children family's child.
    await expect(answer(s.solo, n.id, s.amina, "a1")).rejects.toThrow(/তালিকায় নেই/);
    // A guardian who is not a recipient at all.
    await expect(answer(s.stranger, n.id, s.amina, "a1")).rejects.toThrow(/আপনার জন্য নয়/);
    // The family with no login has no usable row.
    await expect(answer(s.nologin, n.id, s.dina, "a1")).rejects.toThrow(/আপনার জন্য নয়/);
    await expect(recordPopupEvent(ctxOf(s.mum, "GUARDIAN"), { noticeId: n.id, kind: "ACTED", choiceId: "a1" }, NOW)).rejects.toThrow(/প্রতিটি সন্তানের/);
    const row = await PopupNoticeRecipient.findOne({ noticeId: n.id, recipientId: new Types.ObjectId(s.mum) }).lean();
    expect(row!.childChoices ?? []).toHaveLength(0);
  });

  test("a partial answer leaves the row open; the last child makes it ACTED and done", async () => {
    const s = await school();
    const { n } = await published();
    const first = await answer(s.mum, n.id, s.amina, "a1");
    expect(first!.state).toBe("READ");
    expect(first!.children.find((c) => c.name === "Amina")!.choiceId).toBe("a1");
    expect(first!.children.find((c) => c.name === "Babu")!.choiceId).toBeNull();
    let row = await PopupNoticeRecipient.findOne({ noticeId: n.id, recipientId: new Types.ObjectId(s.mum) }).lean();
    expect(row!.doneAt ?? null).toBeNull();
    expect(row!.state).toBe("READ");
    // Still in the queue on the next day: half-answered.
    const nextDay = new Date(NOW.getTime() + 24 * 3600 * 1000);
    expect((await myPopupQueue(ctxOf(s.mum, "GUARDIAN"), nextDay)).map((x) => x.noticeId)).toContain(n.id);

    const last = await answer(s.mum, n.id, s.babu, "a2");
    expect(last!.state).toBe("ACTED");
    row = await PopupNoticeRecipient.findOne({ noticeId: n.id, recipientId: new Types.ObjectId(s.mum) }).lean();
    expect(row!.doneAt).toBeTruthy();
    expect(row!.closeMethod).toBe("action");
    expect(row!.childChoices).toHaveLength(2);
    // Done = off the daily queue.
    expect((await myPopupQueue(ctxOf(s.mum, "GUARDIAN"), nextDay)).map((x) => x.noticeId)).not.toContain(n.id);
  });

  test("the same answer twice is harmless", async () => {
    const s = await school();
    const { n } = await published();
    await answer(s.mum, n.id, s.amina, "a1");
    await answer(s.mum, n.id, s.amina, "a1");
    const row = await PopupNoticeRecipient.findOne({ noticeId: n.id, recipientId: new Types.ObjectId(s.mum) }).lean();
    expect(row!.childChoices).toHaveLength(1);
  });

  test("change rule: free until every child is answered, then only if the sender allowed it", async () => {
    const s = await school();
    const { n } = await published();
    await answer(s.mum, n.id, s.amina, "a1");
    // Not complete yet: changing is fine.
    await answer(s.mum, n.id, s.amina, "a2");
    await answer(s.mum, n.id, s.babu, "a1");
    // Complete, changes not allowed.
    await expect(answer(s.mum, n.id, s.amina, "a1")).rejects.toThrow(/আর বদলানো যাবে না/);
    const row = await PopupNoticeRecipient.findOne({ noticeId: n.id, recipientId: new Types.ObjectId(s.mum) }).lean();
    expect(row!.childChoices!.find((c) => String(c.studentId) === String(s.amina))!.choiceId).toBe("a2");

    // The sender allowed changes: a complete row may still change.
    const allowed = await published({ titleBn: "Allowed", rules: { allowAnswerChange: true } });
    await answer(s.mum, allowed.n.id, s.amina, "a1");
    await answer(s.mum, allowed.n.id, s.babu, "a1");
    const changed = await answer(s.mum, allowed.n.id, s.amina, "a2");
    expect(changed!.children.find((c) => c.name === "Amina")!.choiceId).toBe("a2");
    expect(changed!.canChangeAnswer).toBe(true);
  });

  test("✕ on a half-answered notice does not finish it", async () => {
    const s = await school();
    const { n } = await published({ rules: { closeButton: true } });
    await answer(s.mum, n.id, s.amina, "a1");
    await recordPopupEvent(ctxOf(s.mum, "GUARDIAN"), { noticeId: n.id, kind: "CLOSED", method: "button" }, NOW);
    let row = await PopupNoticeRecipient.findOne({ noticeId: n.id, recipientId: new Types.ObjectId(s.mum) }).lean();
    expect(row!.doneAt ?? null).toBeNull();
    // A one-child family with nothing left: ✕ after answering is fine (answering already finished it).
    await answer(s.solo, n.id, s.chaya, "a2");
    row = await PopupNoticeRecipient.findOne({ noticeId: n.id, recipientId: new Types.ObjectId(s.solo) }).lean();
    expect(row!.doneAt).toBeTruthy();
  });

  test("a withdrawn or ended notice takes no answers", async () => {
    const s = await school();
    const { n } = await published();
    await expect(answer(s.mum, n.id, s.amina, "a1", new Date("2026-12-11T04:00:00.000Z"))).rejects.toThrow(/আর চলছে না/);
  });

  test("history shows each child's answer; the person list does too", async () => {
    const s = await school();
    const { sender, n } = await published();
    await answer(s.mum, n.id, s.amina, "a1");
    const hist = await myPopupHistoryPage(ctxOf(s.mum, "GUARDIAN"), {}, NOW);
    expect(hist.rows[0].choiceLabel).toBe("Amina: যাবে");
    const people = await popupRecipientsPage(n.id, "choice:a1", {});
    expect(people.rows.map((r) => r.name)).toEqual(["Two Kids Mum"]);
    expect(people.rows[0].choiceLabel).toBe("Amina: যাবে");
    // Reshow clears every child's answer, so the family can answer again.
    await editLiveNotice(sender, n.id, { titleBn: "Edited", bodyBn: "Changed", endsOn: "2026-12-10", reshow: true }, NOW);
    const row = await PopupNoticeRecipient.findOne({ noticeId: n.id, recipientId: new Types.ObjectId(s.mum) }).lean();
    expect(row!.childChoices ?? []).toHaveLength(0);
  });
});

describe("per-child pop-ups: report", () => {
  test("counts children, lists every child by class, flags families with no login", async () => {
    const s = await school();
    const { n } = await published();
    await answer(s.mum, n.id, s.amina, "a1");
    await answer(s.mum, n.id, s.babu, "a2");
    await answer(s.solo, n.id, s.chaya, "a1");
    const r = await popupNoticeReport(n.id);
    expect(r.perChild).toBe(true);
    // Reachable children: Amina, Babu, Chaya. Unreachable: Dina (no login) and Orphan (no guardian).
    expect(r.childTotal).toBe(3);
    expect(r.childAnswered).toBe(3);
    expect(r.childUnanswered).toBe(0);
    expect(r.childUnreachable).toBe(2);
    expect(r.choices).toEqual([
      { id: "a1", label: "যাবে", count: 2 },
      { id: "a2", label: "যাবে না", count: 1 },
    ]);
    const by = new Map(r.children.map((c) => [c.name, c]));
    expect(by.get("Amina")).toMatchObject({ choiceLabel: "যাবে", guardianName: "Two Kids Mum", reachable: true, classLabel: "প্রথম শ্রেণি" });
    expect(by.get("Dina")).toMatchObject({ choiceId: null, reachable: false });
    expect(by.get("Orphan")!.reachable).toBe(false);
    // Sorted by class label, so each class is one run.
    const labels = r.children.map((c) => c.classLabel);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
  });

  test("a child with no answer yet counts as waiting", async () => {
    const s = await school();
    const { n } = await published();
    await answer(s.mum, n.id, s.amina, "a2");
    const r = await popupNoticeReport(n.id);
    expect(r.childAnswered).toBe(1);
    expect(r.childUnanswered).toBe(2);
    expect(r.choices.find((c) => c.id === "a2")!.count).toBe(1);
  });
});

describe("old notices keep working", () => {
  test("no perChild: one answer per recipient, no children, the per-child call is refused", async () => {
    const s = await school();
    const { n } = await published({ perChild: false, titleBn: "Old style" });
    expect(n.perChild).toBe(false);
    const show = await showFor(s.mum, n.id);
    expect(show.perChild).toBe(false);
    expect(show.children).toEqual([]);
    await expect(answer(s.mum, n.id, s.amina, "a1")).rejects.toThrow(/প্রতি সন্তানের আলাদা উত্তর নেই/);
    const acted = await recordPopupEvent(ctxOf(s.mum, "GUARDIAN"), { noticeId: n.id, kind: "ACTED", choiceId: "a1" }, NOW);
    expect(acted!.state).toBe("ACTED");
    const r = await popupNoticeReport(n.id);
    expect(r.perChild).toBe(false);
    expect(r.children).toEqual([]);
    expect(r.choices.find((c) => c.id === "a1")!.count).toBe(1);
  });
});
