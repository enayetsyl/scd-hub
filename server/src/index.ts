// Deploy: CI/CD via GitHub Actions (.github/workflows) — push to dev/main runs
// the CI gate then scripts/deploy.sh on the VM (DEP-6).
import "dotenv/config";
// MON-2 (prd-observability.md §4): init `@sentry/node` FIRST — right after env load,
// before express/yoga — so unhandled errors are captured and http is instrumented.
// No-op unless SENTRY_DSN is set, so dev/jest are unchanged.
import { sentryYogaPlugin, sentryEnabled, Sentry } from "./observability/sentry";
// D-#256/#259 — surface deliberate domain-refusal messages instead of Yoga's flat
// "Unexpected error."; keyed off the SAME registry sentry.ts uses (see errorMask.ts).
import { maskErrorExposingDomain } from "./observability/errorMask";
import express from "express";
import { createYoga } from "graphql-yoga";
import { clientIpFrom } from "./clientIp";
import { graphqlDevToolsOptions } from "./graphqlDevTools";
import { connectDb } from "./db";
import { installDevClock, devClockState } from "./lib/devClockInstall";
import { refreshAiConfig } from "./modules/platform/services/AiSettingService";
import { seedAiPolicies } from "./modules/platform/services/AiPolicyService";
import { startWorkspaceQueue } from "./modules/ai-workspace/services/workspaceQueue";
import { failOrphanedDataAnswers } from "./modules/data-assistant/services/DataChatService";
import { oauthRouter } from "./modules/ai-workspace/mcp/oauth";
import { mcpRouter } from "./modules/ai-workspace/mcp/mcpRoute";
import { dataMcpRouter } from "./modules/data-assistant/mcp/dataMcpRoute";
import { loadRoleTemplateOverrides, startRoleTemplateRefresh } from "./modules/access-control/services/RoleTemplateService";
import { connectBookDb, BookDbNotConfiguredError } from "./bookDb";
import { buildContext, verifyTokenFromRequest } from "./context";
import { withActiveAccount } from "./sessionActive";
import { runWithAuditActor } from "./modules/platform/services/auditActor";

// Import all resolvers (side-effects: register on builder). One list, shared with the
// schema-validation gate — see registerResolvers.ts.
import "./registerResolvers";

import { builder } from "./schema";
import { pdfRouter } from "./routes/pdf";
import { syllabusPdfRouter } from "./modules/exams/routes/syllabusPdf";
import { staffLetterPdfRouter } from "./modules/hr/routes/staffLetterPdf";
import { paymentExportCsvRouter } from "./modules/hr/routes/paymentExportCsv";
import { payrollRegisterXlsxRouter } from "./modules/hr/routes/payrollRegisterXlsx";
import { paymentAdvicePdfRouter } from "./modules/hr/routes/paymentAdvicePdf";
import { salarySheetPdfRouter } from "./modules/hr/routes/salarySheetPdf";
import { setPdfRouter } from "./modules/assessment/routes/setPdf";
import { worksheetPdfRouter } from "./modules/worksheets/routes/worksheetPdf";
import { masteryAssignmentPdfRouter } from "./modules/mastery/routes/masteryAssignmentPdf";
import { masteryExtraPdfRouter } from "./modules/mastery/routes/masteryExtraPdf";
import { masteryHomeworkPdfRouter } from "./modules/mastery/routes/masteryHomeworkPdf";
import { examPaperPdfRouter } from "./modules/exam-papers/routes/examPaperPdf";
import { englishDrivePdfRouter } from "./modules/english-drive/routes/englishDrivePdf";
import { archiveCoverPdfRouter } from "./modules/archive/routes/archiveCoverPdf";
import { studentProfilePdfRouter } from "./modules/trackers/routes/studentProfilePdf";
import { meetingBriefPdfRouter } from "./modules/comments/routes/meetingBriefPdf";
import { monthlyReportPdfRouter } from "./modules/reports/routes/monthlyReportPdf";
import { monthlyCommentExportRouter } from "./modules/reports/routes/monthlyCommentExport";
import { scholarshipAnalysisExportRouter } from "./modules/scholarship/routes/scholarshipAnalysisExport";
import { reportCardPdfRouter } from "./modules/exams/routes/reportCardPdf";
import { filesRouter } from "./routes/files";
import { helpShotsRouter } from "./modules/help/routes/helpShots";
import { triggersRouter } from "./routes/triggers";
import { telegramWebhookRouter } from "./routes/telegramWebhook";
import { eventsRouter } from "./routes/events";
import { bookBuildStreamRouter } from "./routes/bookBuildStream";
import { registerExpoPushChannel } from "./modules/notifications/services/pushChannel";
import { registerWebPushChannel } from "./modules/notifications/services/webPushChannel";
import { setBackgroundDelivery, drainPendingDeliveries } from "./modules/notifications/services/NotificationService";
import { startNotificationTicker, getTickerHealth } from "./modules/notifications/services/SchedulerService";

const app = express();

/**
 * "View as" audit attribution (VA-1, D-#638). When the caller's token carries an
 * impersonator, every audit row this request writes names the PRINCIPAL and records the
 * borrowed account in `onBehalfOf`.
 *
 * It sits here, above GraphQL AND the REST routers, because both write audit rows; and it
 * works by wrapping the rest of the request rather than by touching `writeAudit`'s ~700
 * call sites, so a call site added tomorrow is attributed correctly without knowing this
 * feature exists. An ordinary request installs no store and is completely unaffected.
 */
app.use((req, _res, next) => {
  const auth = verifyTokenFromRequest(req);
  if (!auth?.impersonatorId) return next();
  return runWithAuditActor(
    {
      impersonatorId: auth.impersonatorId,
      impersonatorRole: auth.impersonatorRole ?? "PRINCIPAL",
      onBehalfOf: auth.userId,
    },
    next,
  );
});

// Health endpoints (thin HTTP surface, ADR-003)
app.get("/healthz", (_req, res) => res.json({ ok: true }));
app.get("/readyz", async (_req, res) => {
  const { mongoose } = await import("./db");
  const state = mongoose.connection.readyState;
  const { isBookDbReady } = await import("./bookDb");
  // The book plane is optional (D-#404): reported, never a reason to fail readiness.
  const book = isBookDbReady() ? "[book] plane connected" : "[book] plane not connected";
  // AL-1: outgoing switch + which secrets are PRESENT (booleans only). Extra fields only: deploy/CI health
  // checks use `curl -f` on the status code, never the body shape. The key list shows only while outgoing is
  // OFF (the dev site, behind its basic auth) — a public prod /readyz does not advertise which keys it holds.
  const { outgoingState, outgoingKeysPresent } = await import("./lib/outgoing");
  const outgoing = outgoingState().state;
  const keys = outgoing === "OFF" ? outgoingKeysPresent() : undefined;
  // AL-14: only while the dev clock is active; undefined (key dropped by JSON) everywhere else, so prod's body is unchanged.
  const clock = devClockState();
  const devClock = clock.active ? clock : undefined;
  if (state === 1) res.json({ ok: true, book, outgoing, keys, devClock });
  else res.status(503).json({ ok: false, dbState: state, book, outgoing, keys, devClock });
});
// MON-4: notification-ticker heartbeat (no PII). MON-5's off-box monitor watches
// `ageSeconds` and alerts when the ticker stalls (past ~2× the 60s interval).
app.get("/internal/ticker", (_req, res) => res.json(getTickerHealth()));

/**
 * The smoke test must throw a FAULT, not a plain `Error`.
 *
 * D-#287 made a plain `throw new Error(...)` an expected business denial — it is not
 * captured and never alerts. This route used to throw exactly that, so after D-#287 it
 * would have gone through the whole pipeline and reported NOTHING — and the next operator
 * would have concluded that error tracking was broken when it was working perfectly.
 *
 * A verification tool that fails silently is worse than no tool at all: it is how
 * D-#285 (the DSN was never set) went unnoticed for a month. So the smoke error is its
 * OWN CLASS — a subclass, exactly like the real faults it stands in for
 * (TypeError / CastError / MongoServerError).
 */
export class SentrySmokeError extends Error {}

// MON-2 verification aid (operator-only): set SENTRY_DEBUG_ROUTE=1 on a NON-production
// service to force a captured server fault, confirm it lands in GlitchTip (with the
// secrets scrubbed), then unset. Never registered on production.
if (process.env.SENTRY_DEBUG_ROUTE === "1" && process.env.NODE_ENV !== "production") {
  app.get("/debug/sentry", () => {
    throw new SentrySmokeError("MON-2 server smoke (debug route)");
  });
}

const schema = builder.toSchema();

// D-#766: GraphiQL + introspection only on a developer's machine (graphqlDevTools.ts).
const devTools = graphqlDevToolsOptions(process.env.NODE_ENV);

const yoga = createYoga({
  schema,
  maskedErrors: { maskError: maskErrorExposingDomain },
  graphiql: devTools.graphiql,
  // MON-2: capture real resolver faults (role + operation) into GlitchTip.
  plugins: [sentryYogaPlugin, ...devTools.plugins],
  context: async ({ request }) => {
    // Yoga delivers a WHATWG Request whose headers are a Fetch `Headers` object
    // (read via .get); the raw Node req is not reliably exposed as `.raw`, so
    // `req.headers.authorization` was always undefined and every authenticated
    // query failed. Normalise the auth header into what buildContext expects.
    const headers = request.headers as { get?: (k: string) => string | null; authorization?: string };
    const authorization =
      typeof headers.get === "function"
        ? headers.get("authorization") ?? ""
        : headers.authorization ?? "";
    const req = { headers: { authorization } } as unknown as express.Request;
    const ctx = buildContext(req, {} as express.Response);
    const clientIp = clientIpFrom((k) => (typeof headers.get === "function" ? headers.get(k) : null));
    // D-#708: 30-day sessions — a deactivated account's token stops working here.
    return { ...ctx, auth: await withActiveAccount(ctx.auth), clientIp };
  },
});

app.use(yoga.graphqlEndpoint, yoga as unknown as express.RequestHandler);

// CORS for the thin REST surface. The GraphQL endpoint gets CORS from Yoga, but
// the web app fetches PDFs cross-origin (e.g. :8081 -> :4000) with an Authorization
// header — that triggers a preflight the Express routes must answer, reflecting the
// origin. Scoped to /pdf so it never double-sets headers on the Yoga endpoint.
const corsForRest: express.RequestHandler = (req, res, next) => {
  const origin = req.headers.origin;
  if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  // `sentry-trace` + `baggage` are attached to every outgoing fetch by the app's
  // Sentry browser tracing. Omitting them failed the PREFLIGHT — so the request never
  // left the browser (net::ERR_FAILED) and the allowlist, not the route, was the
  // refusal. This affected /pdf, /files and /events too; the app's own
  // /events/stream has been failing this way in cross-origin dev.
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, sentry-trace, baggage");
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
};
app.use("/pdf", corsForRest);
app.use("/files", corsForRest);
app.use("/events", corsForRest);
// MR-8's comment pack is fetched with an Authorization header exactly like a PDF, so
// it needs the same preflight answer. Missing this, the browser blocked the request
// before it left (net::ERR_FAILED) — invisible in production, where app and API share
// an origin, and fatal anywhere they do not, which includes every local dev run.
app.use("/export", corsForRest);

// Thin HTTP surface — PDF export (ADR-003, ADR-009)
app.use("/pdf", pdfRouter);
app.use("/pdf/set", setPdfRouter);
// Generated Nursery/KG worksheets + answer keys (D-#747) — under the allowlisted /pdf prefix.
app.use("/pdf/worksheet", worksheetPdfRouter);
app.use("/pdf/english-drive", englishDrivePdfRouter);
app.use("/pdf/student-profile", studentProfilePdfRouter);
// Parents'-meeting brief (MC-2, D-#755) — under the allowlisted /pdf prefix.
app.use("/pdf/meeting-brief", meetingBriefPdfRouter);
app.use("/pdf/monthly-report", monthlyReportPdfRouter);
// Mastery weekly tailored assignment (M-4, D-#809) — under the allowlisted /pdf prefix.
app.use("/pdf/mastery-assignment", masteryAssignmentPdfRouter);
app.use("/pdf/mastery-extra", masteryExtraPdfRouter);
app.use("/pdf/mastery-homework", masteryHomeworkPdfRouter);
// FINAL exam paper as printed (EF-5, D-#1694) — under the allowlisted /pdf prefix.
app.use("/pdf/exam-paper", examPaperPdfRouter);
app.use("/export/monthly-comments", monthlyCommentExportRouter);
// Under the ALREADY-ALLOWLISTED /export prefix on the VM's Caddyfile — a new top-level
// prefix would have 200'd the SPA's index.html instead of reaching the server.
app.use("/export/payment", paymentExportCsvRouter);
app.use("/export/payment-advice", paymentAdvicePdfRouter);
app.use("/export/payroll-register", payrollRegisterXlsxRouter);
app.use("/export/salary-sheet", salarySheetPdfRouter);
app.use("/export/scholarship-analysis", scholarshipAnalysisExportRouter);
app.use("/pdf/archive-cover", archiveCoverPdfRouter);
app.use("/pdf/syllabus", syllabusPdfRouter);
app.use("/pdf/staff-letter", staffLetterPdfRouter);
app.use("/pdf/report-card", reportCardPdfRouter);

// Thin HTTP surface — homework files (GP-A, D-#70): server-in-the-middle
// upload/download; Drive is never exposed to a client.
// Help-guide screenshots (prd-help-centre HC-1) sit under /files so Caddy already routes them.
app.use("/files/help", helpShotsRouter);
app.use("/files", filesRouter);
app.use("/book-builds", bookBuildStreamRouter);

// Trigger endpoints (AT-4, D-#65): external scheduler → idempotent reminder
// dispatch (shared-secret auth, not a browser surface → no CORS).
// Telegram bot webhook (TB-1, D-#1666): secret-header auth, 503 while the bot is off. Before the /triggers router.
app.use("/triggers/telegram", telegramWebhookRouter);
app.use("/triggers", triggersRouter);

// Realtime push (D-#295): the authenticated SSE stream the app subscribes to —
// "something changed, refetch" nudges from the in-process bus (single-node, D-#73).
app.use("/events", eventsRouter);
// AI Workspace W-5 (D-#1214): the MCP bridge for Claude + its OAuth 2.1 (Hub login, Principal only).
// Caddy must pass /mcp*, /oauth* and /.well-known/oauth-* to the API.
app.use(oauthRouter);
// Data assistant DA-3 (D-#1535): read-only school data for Claude, data-bound tokens. Mounted
// BEFORE /mcp; Caddy's /mcp* already covers /mcp/data.
app.use("/mcp/data", dataMcpRouter);
app.use("/mcp", mcpRouter);

// MON-2: capture faults thrown by the thin REST surface (pdf/files/triggers) + the
// debug route into GlitchTip. Registered AFTER all routes (Express error-middleware
// contract); a no-op unless SENTRY_DSN is set.
if (sentryEnabled) Sentry.setupExpressErrorHandler(app);

const PORT = Number(process.env.PORT ?? 4000);

async function start() {
  await connectDb();
  // AL-14: the dev-site clock. Inert unless DEV_CLOCK_ALLOWED=1 AND the database name ends in `_dev` (never on prod).
  // First thing after the connection, before any route, ticker or service reads the time.
  await installDevClock();
  // PM (D-#792): publish the Principal's role-template edits before the first request.
  await loadRoleTemplateOverrides();
  startRoleTemplateRefresh();
  // D-#967: the Gemini key/model the Principal saved in the app (falls back to .env).
  await refreshAiConfig(true).catch((err) => console.error("[ai-settings] load failed — using .env:", err));
  // AI-3s (D-#1102): the proposed AI rules as INACTIVE v1 for any key with no version yet.
  await seedAiPolicies()
    .then((keys) => keys.length && console.log(`[ai-policy] seeded inactive v1: ${keys.join(", ")}`))
    .catch((err) => console.error("[ai-policy] seed failed (no AI rules loaded):", err));
  // The BOOK plane (D-#404) — a SECOND connection, opened here so the API can serve
  // book production once it is provisioned. Until this ran, setting BOOK_MONGODB_URI
  // did nothing at all: only the render worker opened the connection, so every
  // resolver kept answering "not configured" on a host that looked correctly set up.
  //
  // It is OPTIONAL and must stay optional. A school that does not produce books runs
  // without it, and — more importantly — a book-plane problem must NEVER stop
  // attendance and homework from booting. So a missing URI is a normal state, and
  // even a BROKEN one is logged rather than fatal.
  try {
    await connectBookDb();
    console.log("[book] plane connected");
  } catch (err) {
    if (err instanceof BookDbNotConfiguredError) {
      console.log("[book] plane not configured — book production is inert");
    } else {
      console.error("[book] plane failed to open (book production stays inert):", err);
    }
  }
  // N-4 (D-#75): Expo push fans out behind emit(). Registered here — not at
  // import time — so jest suites never touch a live transport.
  registerExpoPushChannel();
  // D-#296: the BROWSER half of push — no-op unless VAPID keys are set.
  registerWebPushChannel();
  // Channel delivery (push) runs after emit() returns so a mutation never waits on Expo/web-push.
  setBackgroundDelivery(true);
  // N-2 (D-#73): the 60s in-process trigger ticker (single-instance).
  startNotificationTicker();
  // AI Workspace W-2/W-3: answer off-peak chat turns and draft revisions once DeepSeek is off-peak (60s).
  startWorkspaceQueue();
  // Data chat answers left "running" by a restart become failed (DA-2).
  void failOrphanedDataAnswers().catch(() => undefined);
  const httpServer = app.listen(PORT, () => {
    console.log(`SCD Hub server listening on http://localhost:${PORT}/graphql`);
  });
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, () => {
      // Stop taking requests, let in-flight pushes finish (≤10 s), then exit.
      httpServer.close();
      void drainPendingDeliveries(10000).finally(() => process.exit(0));
    });
  }
}

// Only start when run directly (not imported by tests)
if (require.main === module) {
  start().catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
  });
}

export { app, schema };
