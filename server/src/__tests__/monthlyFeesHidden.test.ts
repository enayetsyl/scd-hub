/**
 * Guardians get no fee figure from a monthly report (D-#1740), and taking the two fee totals out of
 * the printed figures is silent for reports already stored. Real in-memory MongoDB. Synthetic data only.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

const mockAuth = { role: "GUARDIAN", userId: "" };
jest.mock("../context", () => ({ buildContext: () => ({ auth: mockAuth }) }));
const mockMarkdown: string[] = [];
jest.mock("../routes/pdfRenderer", () => ({
  ...jest.requireActual("../routes/pdfRenderer"),
  markdownToPdf: (md: string) => {
    mockMarkdown.push(md);
    return Promise.resolve(Buffer.from("pdf"));
  },
}));

import { builder } from "../schema";
import "../modules/reports/resolvers/monthlyReport";
import { monthlyReportPdfRouter } from "../modules/reports/routes/monthlyReportPdf";
import { buildMonthlyReport } from "../modules/reports/services/MonthlyReportService";
import { MonthlyReport } from "../modules/reports/models/MonthlyReport";
import { FinancePosting } from "../modules/finance/models/FinancePosting";
import { Student } from "../modules/foundation/models/Student";
import { Guardian } from "../modules/foundation/models/Guardian";
import { GuardianLink } from "../modules/foundation/models/GuardianLink";

let mongo: MongoMemoryServer;
const guardianId = new Types.ObjectId();
let studentId = "";
const PERIOD = "2026-12";
const now = new Date("2026-12-20T06:00:00.000Z");

builder.mutationField("_feesHiddenNoop", (t) => t.boolean({ resolve: () => true }));
const schema = builder.toSchema();

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  studentId = String(
    (await Student.create({ classId: new Types.ObjectId(), sectionId: new Types.ObjectId(), schoolId: "T010", name: "Sample Child" }))._id,
  );
  mockAuth.userId = String(guardianId);
  await Guardian.collection.insertOne({ _id: guardianId, name: "Sample Parent", active: true });
  await GuardianLink.collection.insertOne({ guardianId, studentId: new Types.ObjectId(studentId), active: true });
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const pay = (amount: number) =>
  FinancePosting.create({
    date: new Date("2026-12-05T00:00:00.000Z"),
    kind: "FEE_COLLECTION",
    mode: "CASH",
    amount,
    studentId: new Types.ObjectId(studentId),
    feeLines: [{ head: "TUITION", amount }],
    enteredByUserId: new Types.ObjectId(),
  });

it("a new fee entry and a rebuild change nothing on a stored report", async () => {
  await pay(500);
  const first = await buildMonthlyReport(studentId, PERIOD, { now });
  expect((first.report.snapshot as any).metrics.fees.paidTotal).toBe(500);

  for (const status of ["DRAFT", "RELEASED"]) {
    const reviewedAt = new Date("2026-12-21T00:00:00.000Z");
    await MonthlyReport.updateOne({ _id: first.report._id }, { $set: { status, reviewedAt } });
    await pay(700);
    const again = await buildMonthlyReport(studentId, PERIOD, { now });
    expect(again.created).toBe(false);
    expect(again.changes).toEqual([]);
    expect(await MonthlyReport.countDocuments({ studentId })).toBe(1);
    const stored = (await MonthlyReport.findById(first.report._id))!;
    expect(stored.reviewedAt).toEqual(reviewedAt);
    expect(stored.status).toBe(status);
    expect((stored.snapshot as any).metrics.fees.paidTotal).toBe(500);
  }
  const notices = await mongoose.connection.db!.collection("notifications").countDocuments();
  expect(notices).toBe(0);
});

it("the guardian's app data and PDF carry no fee figure, from a row stored with them", async () => {
  await MonthlyReport.updateOne(
    { studentId },
    {
      $set: {
        status: "RELEASED",
        "snapshot.previous": { fees: { paidTotal: 111 } },
        changeLog: [
          { field: "fees.paidTotal", before: "111", after: "500" },
          { field: "attendance.present", before: "1", after: "2" },
        ],
      },
    },
  );
  const res = (await graphql({
    schema,
    source: `query { childMonthlyReports(studentId: "${studentId}") { id snapshotJson changeLog } }`,
    contextValue: { auth: mockAuth },
  })) as ExecutionResult<{ childMonthlyReports: Array<{ id: string; snapshotJson: string; changeLog: string[] }> }>;
  expect(res.errors).toBeUndefined();
  const [row] = res.data!.childMonthlyReports;
  const snap = JSON.parse(row.snapshotJson);
  expect(snap.metrics.attendance).toBeDefined();
  expect(snap.metrics.fees).toBeUndefined();
  expect(snap.previous.fees).toBeUndefined();
  expect(row.changeLog).toEqual(["attendance.present: 1 → 2"]);

  const handler = (monthlyReportPdfRouter as any).stack[0].route.stack[0].handle;
  await new Promise<void>((done) => {
    const out: any = { status: () => out, json: () => done(), setHeader: () => out, send: () => done() };
    void handler({ params: { reportId: row.id } }, out);
  });
  expect(mockMarkdown).toHaveLength(1);
  expect(mockMarkdown[0]).toContain("attendance.present: 1 → 2");
  expect(mockMarkdown[0]).not.toContain("fees.");
});
