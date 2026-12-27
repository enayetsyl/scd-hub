/**
 * Undo needs the Principal (owner 27 Dec 2026): a direct reversal by anybody else is refused in the
 * service and the API; others ask with a reason, the money stays counted while it waits, the
 * Principal approves (one reversing row, also on a double tap) or refuses, the asker may withdraw.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

const mockEmit = jest.fn().mockResolvedValue({ created: true });
jest.mock("../modules/notifications/services/NotificationService", () => ({ emit: (input: unknown) => mockEmit(input) }));

import { builder } from "../schema";
import "../modules/finance/resolvers/financePosting";
import "../modules/finance/resolvers/qardIou";
import "../modules/finance/resolvers/financeChange";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { QardIouEntry } from "../modules/finance/models/QardIouEntry";
import { FinanceParty } from "../modules/finance/models/FinanceParty";
import { FinanceChangeRequest } from "../modules/finance/models/FinanceChangeRequest";
import { Audit } from "../modules/platform/models/Audit";
import { User } from "../modules/foundation/models/User";
import { StaffMistakeNote } from "../modules/staff-mistakes/models/StaffMistakeNote";
import { recordPosting, reversePosting, dailySnapshot } from "../modules/finance/services/FinanceSnapshotService";
import { recordEntry, reverseEntry, dayEntriesPage } from "../modules/finance/services/QardIouService";
import { dayPostingsPage } from "../modules/finance/services/DayPostingsService";
import {
  requestUndo,
  withdrawUndoRequest,
  approveUndoRequest,
  refuseUndoRequest,
  openUndoRequestsPage,
} from "../modules/finance/services/FinanceChangeRequestService";

let mongo: MongoMemoryServer;
const officeId = new Types.ObjectId();
const headId = new Types.ObjectId();
const otherId = new Types.ObjectId();
const office = { userId: String(officeId), role: "OFFICE" };
const other = { userId: String(otherId), role: "OFFICE" };
const principal = { userId: String(headId), role: "PRINCIPAL" };
const DAY = "2026-12-03";
const date = new Date(`${DAY}T00:00:00.000Z`);

builder.mutationField("_financeUndoNoop", (t) => t.boolean({ resolve: () => true }));
const schema = builder.toSchema();
const gql = (source: string, who: { userId: string; role: string }, variableValues?: Record<string, unknown>): Promise<ExecutionResult> =>
  graphql({ schema, source, variableValues, contextValue: { auth: who } }) as Promise<ExecutionResult>;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([FinancePosting.init(), QardIouEntry.init(), FinanceChangeRequest.init()]);
  await User.collection.insertMany([
    { _id: officeId, name: "Sample Office", role: "OFFICE", active: true },
    { _id: headId, name: "Sample Head", role: "PRINCIPAL", active: true },
  ]);
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([
    FinancePosting.deleteMany({}),
    QardIouEntry.deleteMany({}),
    FinanceChangeRequest.deleteMany({}),
    StaffMistakeNote.deleteMany({}),
    Audit.collection.deleteMany({}),
  ]);
  mockEmit.mockClear();
});

const rent = () => recordPosting({ date, kind: "EXPENSE", mode: "CASH", expenseHead: "RENT", amount: 200 }, office);
async function loan() {
  const party = await FinanceParty.create({ name: "Sample Borrower", kind: "INDIVIDUAL", enteredByUserId: officeId });
  return recordEntry({ partyId: String(party._id), type: "IOU", direction: "NEW_DISBURSEMENT", amount: 100, date, mode: "CASH" }, office);
}
const cash = async () => (await dailySnapshot(DAY)).ledgers.find((l) => l.ledger === "CASH")!.closing;
const askPosting = (id: unknown, who = office) => requestUndo({ targetKind: "POSTING", targetId: String(id), reason: "wrong amount" }, who);
const kinds = async () => (await Audit.find({ eventKind: /^FINANCE_CHANGE/ }).lean()).map((a) => a.eventKind).sort();
const sent = () => mockEmit.mock.calls.map(([n]) => [n.kind, n.recipientUserId]);

describe("only the Principal reverses", () => {
  it("refuses anybody else, service and API, for both kinds of row", async () => {
    const p = await rent();
    const e = await loan();
    await expect(reversePosting(String(p._id), office)).rejects.toThrow(/প্রধান শিক্ষক/);
    await expect(reverseEntry(String(e._id), office)).rejects.toThrow(/প্রধান শিক্ষক/);
    const a = await gql("mutation($id: String!) { reverseFinancePosting(postingId: $id) { id } }", office, { id: String(p._id) });
    const b = await gql("mutation($id: String!) { reverseQardIouEntry(entryId: $id) { id } }", office, { id: String(e._id) });
    expect(a.errors?.[0].message).toMatch(/প্রধান শিক্ষক/);
    expect(b.errors?.[0].message).toMatch(/প্রধান শিক্ষক/);
    expect(await FinancePosting.countDocuments({})).toBe(1);
    expect(await QardIouEntry.countDocuments({})).toBe(1);
    await expect(reversePosting(String(p._id), principal)).resolves.toBeTruthy();
    await expect(reverseEntry(String(e._id), principal)).resolves.toBeTruthy();
  });

  it("approve, refuse and the list are refused to others too", async () => {
    const req = await askPosting((await rent())._id);
    await expect(approveUndoRequest(String(req._id), null, other)).rejects.toThrow(/প্রধান শিক্ষক/);
    await expect(refuseUndoRequest(String(req._id), null, other)).rejects.toThrow(/প্রধান শিক্ষক/);
    await expect(openUndoRequestsPage({}, other)).rejects.toThrow(/প্রধান শিক্ষক/);
    // Neither the reverse switch nor an extra Principal template makes an Office login the Principal.
    const granted = { ...office, grantedPermissions: ["finance_ledger:reverse"], additionalTemplates: ["PRINCIPAL"] };
    for (const who of [office, granted]) {
      for (const m of [
        "mutation($id: String!) { approveFinanceChangeRequest(requestId: $id) { id } }",
        "mutation($id: String!) { refuseFinanceChangeRequest(requestId: $id) { id } }",
      ]) {
        const res = await gql(m, who, { id: String(req._id) });
        expect(res.errors?.[0].message).toMatch(/প্রধান শিক্ষক/);
      }
      const list = await gql("query { financeChangeRequestsPage { total } }", who);
      expect(list.errors?.[0].message).toMatch(/প্রধান শিক্ষক/);
    }
    const p = String(req.targetId);
    const direct = await gql("mutation($id: String!) { reverseFinancePosting(postingId: $id) { id } }", granted, { id: p });
    expect(direct.errors?.[0].message).toMatch(/প্রধান শিক্ষক/);
    await expect(reversePosting(p, { userId: granted.userId, role: granted.role })).rejects.toThrow(/প্রধান শিক্ষক/);
    expect((await FinanceChangeRequest.findById(req._id))!.status).toBe("PENDING");
  });
});

describe("asking", () => {
  it("needs a reason; the money stays counted and the row shows the wait; the Principal is told", async () => {
    const p = await rent();
    await expect(requestUndo({ targetKind: "POSTING", targetId: String(p._id), reason: "  " }, office)).rejects.toThrow();
    const res = await gql('mutation($id: String!) { requestFinanceUndo(postingId: $id, reason: "typo") { status reason } }', office, { id: String(p._id) });
    expect(res.errors).toBeUndefined();
    expect(await cash()).toBe(-200);
    expect((await dayPostingsPage(DAY, {}, office.userId)).rows[0]).toMatchObject({ undoRequestMine: true, undoRequestId: expect.any(String) });
    expect((await dayPostingsPage(DAY, {}, other.userId)).rows[0].undoRequestMine).toBe(false);
    expect(sent()).toEqual([["FINANCE_CHANGE_REQUEST", principal.userId]]);
    expect(await kinds()).toEqual(["FINANCE_CHANGE_REQUESTED"]);
    const list = await openUndoRequestsPage({}, principal);
    expect(list.total).toBe(1);
    expect(list.rows[0]).toMatchObject({ amount: 200, enteredByName: "Sample Office", requestedByName: "Sample Office", head: "RENT", reversed: false });
  });

  it("keeps one open request per row, also for two sends at once; not for a reversed or reversing row", async () => {
    const p = await rent();
    const race = await Promise.allSettled([askPosting(p._id), askPosting(p._id, other)]);
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(askPosting(p._id)).rejects.toThrow(/আগেই/);
    expect(await FinanceChangeRequest.countDocuments({})).toBe(1);
    const q = await rent();
    const rev = await reversePosting(String(q._id), principal);
    await expect(askPosting(rev._id)).rejects.toThrow();
    await expect(askPosting(q._id)).rejects.toThrow(/আগেই/);
  });

  it("asking and withdrawing need finance_ledger:request_undo", async () => {
    const p = await rent();
    const m = 'mutation($id: String!) { requestFinanceUndo(postingId: $id, reason: "typo") { id } }';
    const off = { ...office, revokedPermissions: ["finance_ledger:request_undo"] };
    expect((await gql(m, off, { id: String(p._id) })).errors).toBeDefined();
    expect((await gql(m, { ...office, role: "TEACHER" }, { id: String(p._id) })).errors).toBeDefined();
    const req = await askPosting(p._id);
    const w = "mutation($id: String!) { withdrawFinanceChangeRequest(requestId: $id) { id } }";
    expect((await gql(w, off, { id: String(req._id) })).errors).toBeDefined();
    expect((await gql(w, office, { id: String(req._id) })).errors).toBeUndefined();
  });

  it("the Principal does not ask", async () => {
    await expect(askPosting((await rent())._id, principal)).rejects.toThrow(/সরাসরি/);
  });
});

describe("the answer", () => {
  it("approve reverses once (double tap too), names the entrant in the mistake record, tells the asker", async () => {
    const p = await rent();
    const req = await askPosting(p._id, other);
    mockEmit.mockClear();
    const race = await Promise.allSettled([
      approveUndoRequest(String(req._id), null, principal),
      approveUndoRequest(String(req._id), null, principal),
    ]);
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await FinancePosting.countDocuments({ reversesPostingId: p._id })).toBe(1);
    expect(await cash()).toBe(0);
    const done = await FinanceChangeRequest.findById(req._id);
    expect(done).toMatchObject({ status: "APPROVED" });
    expect(String(done!.decidedByUserId)).toBe(principal.userId);
    expect(done!.resultId).toBeTruthy();
    expect(String((await StaffMistakeNote.findOne({ kind: "FINANCE_REVERSAL" }))!.staffUserId)).toBe(office.userId);
    expect(sent()).toEqual([["FINANCE_CHANGE_DECIDED", other.userId]]);
    expect(await kinds()).toEqual(["FINANCE_CHANGE_APPROVED", "FINANCE_CHANGE_REQUESTED"]);
    await expect(approveUndoRequest(String(req._id), null, principal)).rejects.toThrow(/আগেই/);
  });

  it("approves a Qard/IOU request", async () => {
    const e = await loan();
    const req = await requestUndo({ targetKind: "QARD", targetId: String(e._id), reason: "twice" }, office);
    expect((await dayEntriesPage(DAY, {}, office.userId)).rows[0]).toMatchObject({ undoRequestMine: true });
    expect(await cash()).toBe(-100);
    await approveUndoRequest(String(req._id), "ok", principal);
    expect(await QardIouEntry.countDocuments({ reversesEntryId: e._id })).toBe(1);
    expect(await cash()).toBe(0);
  });

  it("refuse leaves the row, and a new request may follow", async () => {
    const p = await rent();
    const req = await askPosting(p._id);
    await refuseUndoRequest(String(req._id), "it is right", principal);
    expect(await FinancePosting.countDocuments({})).toBe(1);
    expect(await FinanceChangeRequest.findById(req._id)).toMatchObject({ status: "REFUSED", decisionNote: "it is right" });
    await expect(approveUndoRequest(String(req._id), null, principal)).rejects.toThrow(/আগেই/);
    await expect(askPosting(p._id)).resolves.toBeTruthy();
    expect(await kinds()).toContain("FINANCE_CHANGE_REFUSED");
  });

  it("only the asker withdraws", async () => {
    const req = await askPosting((await rent())._id);
    await expect(withdrawUndoRequest(String(req._id), other)).rejects.toThrow();
    await withdrawUndoRequest(String(req._id), office);
    expect((await FinanceChangeRequest.findById(req._id))!.status).toBe("WITHDRAWN");
    await expect(approveUndoRequest(String(req._id), null, principal)).rejects.toThrow(/আগেই/);
    expect(await kinds()).toEqual(["FINANCE_CHANGE_REQUESTED", "FINANCE_CHANGE_WITHDRAWN"]);
  });

  it("nobody approves their own request (an asker who later became Principal)", async () => {
    const req = await askPosting((await rent())._id);
    await expect(approveUndoRequest(String(req._id), null, { ...office, role: "PRINCIPAL" })).rejects.toThrow(/নিজের/);
  });

  it("a direct undo by the Principal closes the open request", async () => {
    const p = await rent();
    const req = await askPosting(p._id);
    await reversePosting(String(p._id), principal);
    expect((await FinanceChangeRequest.findById(req._id))!.status).toBe("APPROVED");
    expect((await openUndoRequestsPage({}, principal)).total).toBe(0);
  });

  it("a row already reversed counts as approved: the existing reversing row is recorded, the asker told", async () => {
    const p = await rent();
    const req = await askPosting(p._id);
    // A reversing row that did not close the request (the race between the two).
    const rev = await FinancePosting.create({ date, kind: "EXPENSE", mode: "CASH", expenseHead: "RENT", amount: 200, reversesPostingId: p._id, enteredByUserId: headId });
    mockEmit.mockClear();
    const done = await approveUndoRequest(String(req._id), null, principal);
    expect(done.status).toBe("APPROVED");
    expect(String(done.resultId)).toBe(String(rev._id));
    expect(await FinancePosting.countDocuments({ reversesPostingId: p._id })).toBe(1);
    expect(await kinds()).toEqual(["FINANCE_CHANGE_APPROVED", "FINANCE_CHANGE_REQUESTED"]);
    expect(sent()).toEqual([["FINANCE_CHANGE_DECIDED", office.userId]]);
  });
});

describe("races and failures", () => {
  it("withdraw against approve: one wins, and the money agrees with it", async () => {
    const p = await rent();
    const req = await askPosting(p._id);
    const [w, a] = await Promise.allSettled([withdrawUndoRequest(String(req._id), office), approveUndoRequest(String(req._id), null, principal)]);
    expect([w, a].filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const reversals = await FinancePosting.countDocuments({ reversesPostingId: p._id });
    expect((await FinanceChangeRequest.findById(req._id))!.status).toBe(a.status === "fulfilled" ? "APPROVED" : "WITHDRAWN");
    expect(reversals).toBe(a.status === "fulfilled" ? 1 : 0);
  });

  it("direct undo against approve: one reversing row, the request ends APPROVED pointing at it", async () => {
    const p = await rent();
    const req = await askPosting(p._id);
    await Promise.allSettled([reversePosting(String(p._id), principal), approveUndoRequest(String(req._id), null, principal)]);
    const rows = await FinancePosting.find({ reversesPostingId: p._id });
    expect(rows).toHaveLength(1);
    const done = await FinanceChangeRequest.findById(req._id);
    expect(done!.status).toBe("APPROVED");
    expect(String(done!.resultId)).toBe(String(rows[0]._id));
  });

  it("a reversal that fails leaves the request waiting, and it can be approved later", async () => {
    const p = await rent();
    const req = await askPosting(p._id);
    const fail = jest.spyOn(FinancePosting, "create").mockRejectedValueOnce(new Error("disk full"));
    await expect(approveUndoRequest(String(req._id), null, principal)).rejects.toThrow("disk full");
    fail.mockRestore();
    expect(await FinanceChangeRequest.findById(req._id)).toMatchObject({ status: "PENDING", decidedByUserId: null });
    await expect(approveUndoRequest(String(req._id), null, principal)).resolves.toMatchObject({ status: "APPROVED" });
  });

  it("if a newer request arrived meanwhile, the failed one is closed and the first error is returned", async () => {
    const p = await rent();
    const req = await askPosting(p._id);
    const fail = jest.spyOn(FinancePosting, "create").mockImplementationOnce((async () => {
      await askPosting(p._id, other);
      throw new Error("disk full");
    }) as never);
    await expect(approveUndoRequest(String(req._id), null, principal)).rejects.toThrow("disk full");
    fail.mockRestore();
    expect((await FinanceChangeRequest.findById(req._id))!.status).toBe("REFUSED");
    expect(await FinanceChangeRequest.countDocuments({ status: "PENDING" })).toBe(1);
  });

  it.each([false, true])("an unfinished approval stays listed and is finished by approving again (reversing row written: %s)", async (written) => {
    const p = await rent();
    const req = await askPosting(p._id);
    await FinanceChangeRequest.updateOne({ _id: req._id }, { $set: { status: "APPROVED", decidedByUserId: headId, decidedAt: new Date() } });
    if (written) await FinancePosting.create({ date, kind: "EXPENSE", mode: "CASH", expenseHead: "RENT", amount: 200, reversesPostingId: p._id, enteredByUserId: headId });
    const list = await openUndoRequestsPage({}, principal);
    expect(list.rows.map((r) => String(r.request._id))).toEqual([String(req._id)]);
    mockEmit.mockClear();
    const done = await approveUndoRequest(String(req._id), null, principal);
    expect(done.resultId).toBeTruthy();
    expect(await FinancePosting.countDocuments({ reversesPostingId: p._id })).toBe(1);
    expect(await kinds()).toContain("FINANCE_CHANGE_APPROVED");
    expect(sent()).toEqual([["FINANCE_CHANGE_DECIDED", office.userId]]);
    expect((await openUndoRequestsPage({}, principal)).total).toBe(0);
    await expect(approveUndoRequest(String(req._id), null, principal)).rejects.toThrow(/আগেই/);
  });
});
