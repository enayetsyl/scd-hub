/* Trip RSVP — see the describe block below. */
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
  answerPopupChild,
  myPopupQueue,
  publishPopupNotice,
  savePopupDraft,
  type PopupNoticeInput,
} from "../modules/popup-notices/services/PopupNoticeService";
import { Trip, TripPerson } from "../modules/trips/models";
import { Audit } from "../modules/platform/models/Audit";
import { createTrip } from "../modules/trips/services/TripPlannerService";
import { TRIP_RSVP_ERRORS_BN, addTripStudentsFromRsvp, linkTripPopup, tripPopupOptions, tripRsvp } from "../modules/trips/services/TripRsvpService";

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
    [User, Class, Section, Student, Guardian, GuardianLink, PopupNotice, PopupNoticeRecipient, Trip, TripPerson, Audit].map((m) => (m as unknown as mongoose.Model<unknown>).deleteMany({})),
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

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const showFor = async (g: string, noticeId: string) => (await myPopupQueue(ctxOf(g, "GUARDIAN"), NOW)).find((s) => s.noticeId === noticeId)!;
const answer = (g: string, noticeId: string, studentId: Types.ObjectId | string, choiceId: string, at = NOW) =>
  answerPopupChild(ctxOf(g, "GUARDIAN"), { noticeId, studentId: studentId.toString(), choiceId }, at);


/**
 * Trip RSVP (picnic planner P1): link a per-child pop-up to a trip, read each child's answer,
 * add everyone who answered "going". In-memory MongoDB, real services, made-up names.
 */
describe("trip RSVP from a per-child pop-up", () => {
  test("link, read answers, add the children who are going; refusals", async () => {
    const s = await school();
    const { sender, n } = await published();
    await myPopupQueue(ctxOf(s.mum, "GUARDIAN"), NOW);
    await answer(s.mum, n.id, s.amina, "a1"); // going
    await answer(s.mum, n.id, s.babu, "a2"); // not going
    await answer(s.solo, n.id, s.chaya, "a1"); // going

    const trip = await createTrip(sender, { nameBn: "নমুনা পিকনিক", dateKey: "2027-01-10", placeBn: "নমুনা মাঠ" });
    expect(await tripRsvp(sender, trip.id)).toBeNull();

    // A teacher cannot see guardians' answers; a whole-family notice cannot be linked.
    const teacher = ctxOf(new Types.ObjectId().toString(), "TEACHER");
    await expect(tripRsvp(teacher, trip.id)).rejects.toThrow(TRIP_RSVP_ERRORS_BN.forbidden);
    const tripOnly = { auth: { userId: new Types.ObjectId().toString(), role: "TEACHER", grantedPermissions: ["trip:manage"] } } as unknown as AppContext;
    await expect(tripRsvp(tripOnly, trip.id)).rejects.toThrow(TRIP_RSVP_ERRORS_BN.forbidden);
    const plain = await published({ perChild: false, actions: [{ kind: "ACK", labelBn: "ঠিক আছে" }], audience: { guardian: { classLevels: [] } } });
    await expect(linkTripPopup(sender, trip.id, plain.n.id)).rejects.toThrow(TRIP_RSVP_ERRORS_BN.notPerChild);

    expect((await tripPopupOptions(sender)).map((o) => o.id)).toEqual([n.id]);
    await linkTripPopup(sender, trip.id, n.id);

    const rsvp = (await tripRsvp(sender, trip.id))!;
    expect(rsvp.titleBn).toBe("১৩ ডিসেম্বর — পিকনিক");
    expect(rsvp.choices.find((c) => c.choiceId === "a1")!.count).toBe(2);
    expect(rsvp.choices.find((c) => c.choiceId === "a2")!.count).toBe(1);
    const byName = new Map(rsvp.children.map((c) => [c.nameBn, c]));
    expect(byName.get("Amina")!.choiceId).toBe("a1");
    expect(byName.get("Dina")!.reachable).toBe(false); // family has no login
    expect(rsvp.children.every((c) => !c.onTrip)).toBe(true);

    const added = await addTripStudentsFromRsvp(sender, trip.id, ["a1"]);
    expect(added.map((p) => p.nameBn).sort()).toEqual(["Amina", "Chaya"]);
    // Running it again adds nobody; the RSVP now shows them on the trip.
    expect(await addTripStudentsFromRsvp(sender, trip.id, ["a1"])).toHaveLength(0);
    const after = (await tripRsvp(sender, trip.id))!;
    expect(after.children.filter((c) => c.onTrip).map((c) => c.nameBn).sort()).toEqual(["Amina", "Chaya"]);

    // Unlink.
    await linkTripPopup(sender, trip.id, null);
    expect(await tripRsvp(sender, trip.id)).toBeNull();
    await expect(addTripStudentsFromRsvp(sender, trip.id, ["a1"])).rejects.toThrow(TRIP_RSVP_ERRORS_BN.noPopup);
    expect(await Audit.countDocuments({ eventKind: "TRIP_PLAN_CHANGED", "meta.action": { $in: ["linkPopup", "unlinkPopup"] } })).toBe(2);
  });
});
