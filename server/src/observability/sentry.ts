/**
 * Observability — server error capture (MON-2, prd-observability.md §4 / D-#252/#253).
 *
 * GlitchTip (self-hosted, Sentry-API-compatible) is the NEW telemetry plane (D-#252):
 * a THIRD plane, isolated from the ADR-005 corpus firewall, that MAY carry identity
 * for debugging only. This module is the server's ingest seam:
 *   - init `@sentry/node` — a NO-OP when `SENTRY_DSN` is unset, so local dev, jest, and
 *     any environment without the secret are byte-for-byte unchanged (the standing gate
 *     stays green; jest is unaffected);
 *   - a `beforeSend` scrub that strips credentials EVEN THOUGH PII-for-debugging is
 *     allowed (D-#252 §6 — a leaked Authorization header / JWT / token is a breach,
 *     not a debug aid);
 *   - the Yoga plugin (`sentryYogaPlugin`) that reports REAL resolver faults with the
 *     caller role + GraphQL operation, while skipping the app's expected/business error
 *     classes (`EXPECTED_ERROR_NAMES`) so deliberate validation/authz denials don't
 *     flood the dashboard (the §6 per-project quota backs this up as the hard ceiling).
 *
 * `@sentry/node` auto-captures `uncaughtException` + `unhandledRejection` via its default
 * integrations once `init()` runs ([server/src/index.ts] imports this module FIRST, right
 * after `dotenv/config` so `SENTRY_DSN` is already populated).
 */
import * as Sentry from "@sentry/node";
import type { Plugin } from "graphql-yoga";
import { GraphQLError } from "graphql";
import type { AppContext } from "../context";

/**
 * The app's expected/business error classes (server-wide grep, 2026-06-15). These are
 * deliberate validation / authorization / business-rule denials — NOT faults — so they
 * are NOT sent to GlitchTip. Add new domain error classes here as modules grow.
 */
export const EXPECTED_ERROR_NAMES: ReadonlySet<string> = new Set([
  // SCD Phonics staff study course (D-#1716): a Bangla refusal (empty or too-long note, unknown chapter).
  "StaffCourseError",
  // Giving out books and supplies: a Bangla refusal for the person (no plan, record changed, bad number).
  "DistributionError",
  // Telegram bot (TB-1, D-#1666): a Bangla refusal for the person (bot off, cap reached, guardian switch OFF), and an
  // outside service (Telegram / Gemini / GitHub) answering with an error status — both caught inside the bot, never a fault.
  "TelegramBotError",
  "TelegramHttpError",
  // Book lifecycle (docs/prd-book-lifecycle.md): a refused upload / transition / validator rule,
  // and a write to an immutable version. Bangla sentences for the person, never faults.
  "BookLcError",
  "BookMarkdownError",
  "ImmutableVersionError",
  // Book PDF pages (D-#1661): a second upload while one is still rendering → 409, a Bangla sentence.
  "BookPdfBusyError",
  // pdftotext absent on a host: the page map falls back to "set by hand" — never a fault.
  "PopplerMissingError",
  // An AI feature that is switched off (AI-1, D-#1122): "এই এআই সুবিধাটি এখন বন্ধ আছে".
  // The Principal's switch working, never a fault; callers fail open (D-#1100).
  "AiFeatureOffError",
  // An AI call refused by a cap (AI-2, D-#1092): a person's daily limit, a session's turns,
  // a feature's or the school's monthly budget. A Bangla sentence; callers fail open.
  "AiCapError",
  // A refused enrolment write (YC-1, D-#1464): bad date key, a move into another year or
  // into the same section. A plain sentence back to the caller, never a fault.
  "EnrolmentError",
  "GroupMembershipError",
  // The year-change engine refused (YC-4/YC-6, YC-5): every reason is a Bangla sentence the
  // Principal reads on the dry run - a refusal, never a fault.
  "YearChangeRefusal",
  "SupportProfileRefusal",
  "SafeguardingRefusal",
  "ScheduleCopyRefusal",
  // The de-identification gate refused to send (AI-4, D-#1130): a known name was still in
  // the text. A Bangla sentence; the caller marks the comment "not checked" (fail-open).
  "DeidentifyError",
  // The AI assistant could not answer (AI-6, D-#1096): rules off, a cap, the AI down, a name
  // left after de-identification. A Bangla sentence for the teacher, never a fault.
  "AiAssistError",
  // AI Workspace (W-1): a Bangla sentence for the person — no permission in the project, a
  // name too short, a file too big or of an unknown type, the context limit.
  "AiWorkspaceError",
  "DataChatError", // the data chat's refusals (DA-2): off, no door, busy, empty question, wrong model
  // AI Workspace (W-1): a file could not be read (a tool not installed, an empty scan, Gemini
  // switched off). Written onto the file row as its reason; never a fault.
  "FileReadError",
  // AI Workspace (W-2): a chat asked for a model the route does not allow (a Bangla sentence).
  "AiModelOverrideError",
  // A login refused by the lockout (D-#765): too many wrong passwords on the account or
  // from the network. A Bangla sentence telling the person how long to wait — the lockout
  // working, not a fault.
  "LoginBlockedError",
  // A guardian work-claim refusal (GC-2, D-#553): the record is not at DUE/CHASE, a
  // claim is already open, the family has used its one re-claim, the 7-school-day
  // window has passed, or the guardian is not linked to that child. Every one is a
  // Bangla sentence written for the parent to read — a refusal, never a fault.
  "WorkClaimError",
  // A staff-record write refusal (D-#526): a missing required field, an invalid
  // category/date, or a staff/biometric ID that already belongs to someone else. Every
  // one is a sentence the Principal is meant to read and act on, not a fault to page
  // anyone about.
  "StaffProfileError",
  // A malformed support-book patch envelope (SB-1) — someone uploaded the wrong file
  // or a truncated one. A person's mistake to correct, not a fault to page anyone
  // about. (A validator RED is not an error at all: it is RETURNED, never thrown.)
  "PatchShapeError",
  // A support-book review rule denial (SB-3): self-review, a second open round, an
  // incomplete checklist, an unresolved escalation. Deliberate refusals the caller
  // is meant to see — not faults.
  "ReviewRuleError",
  // A per-item review-note denial (SB-3b): an empty body, a note that is already
  // resolved, a missing id. Deliberate refusals the caller is meant to read.
  "CommentRuleError",
  // The SB-4 assembly gate refusing a doomed render (stale artifacts, an unresolved
  // escalation, an empty scope). The refusal IS the feature.
  "BuildGateError",
  // The in-app authoring chat refusing a turn (SB-6): no provider configured, the
  // monthly token ceiling reached, an unknown book, a closed session. All deliberate
  // refusals the author is meant to read. A provider fault (a 5xx, a truncated
  // answer, unparseable JSON) also surfaces as this class — accepted, because the
  // alternative is a second error type whose only job is to page someone about an
  // external API that the caller already sees fail.
  "AuthorChatError",
  // A malformed monthly-comment envelope pasted back from Desktop (MR-8): unparseable
  // JSON, a wrong period, a duplicate or missing reportId. The operator pasted the
  // wrong thing — their mistake to correct, and the message tells them how.
  "CommentImportError",
  "ForbiddenError",
  "AccessControlError",
  "AttendanceError",
  "AttendanceImportError",
  "AttendanceParseError",
  "AttendanceReminderError",
  "ChatAttachmentError",
  "ChatError",
  "ClassTestResultError",
  "ClassroomObservationError",
  // Improvement actions (SP-2..SP-4, D-#735..#737): a refused create/tick/assign — no part,
  // a day not on the schedule, a tick by someone not responsible today. A sentence for
  // the person, not a fault.
  "ImprovementError",
  // CO-14 (D-#426): a refused rota is a DELIBERATE outcome — the model broke a rule the
  // user set and the violations are shown to them. Not a fault to page anyone about.
  "ObservationRotaError",
  // Owner ask 2026-10-12: a refused review-target setting (bad date/count) — a Bangla
  // message for the Principal, not a fault.
  "ReviewQuotaError",
  // D-#739: a refused result-backlog target setting — a Bangla message for the Principal.
  "ResultEntryTargetError",
  "DriveUnavailableError",
  "FinanceError",
  "StatementParseError", // bank statement file unreadable (S2) — always re-thrown to the person as a FinanceError
  "LeaveError",
  // A staff-letter refusal (SH-1, D-#542): no designation to print in clause 6, a paid
  // letter with no salary set, an unknown kind, a void with no reason. Each is a
  // sentence the Office is meant to read and fix before a document goes out — the
  // refusal is the feature, since the alternative is a wrong letter someone signs.
  // Lesson-plan progress (LP-1, D-#821): a session not in the plan, a duplicate pick, a
  // period answered with neither a session nor a reason — sentences for the teacher.
  "LessonProgressError",
  "LetterError",
  "LibraryError",
  // Activity sheets (AS-1..AS-4, D-#988): a CSV with no sheets, a level the bank lacks, a
  // child over the weekly limit, a copy already in another child's hands — sentences for
  // the Office or the guardian.
  "ActivityError",
  // Mastery tracker catalogue (M-0, D-#775–#787): an import that would re-code a locked
  // outcome, a routing tag whose strand is missing, an inconsistent policy — sentences for
  // the Principal, never faults.
  "MasteryCatalogueError",
  // Mastery M-2: a sheet outside the caller's routine, an unlocked outcome, marks above the
  // item, a tag that does not apply — sentences for the teacher.
  "MasteryWorkError",
  // Homework-honesty flag (GH-3, D-#1522): a case not found, an outcome already recorded - sentences for the Office.
  "IntegrityError",
  // Parents'-meeting comment chain (MC-1..MC-4, D-#752..#756): a note by the wrong teacher,
  // a summary before every subject note is in, a frozen layer — sentences for the person.
  "MeetingBriefError",
  "MeetingChainError",
  "MeetingCommentError",
  // A refused meeting release (draft/future meeting, not the Principal, not a linked guardian) — D-#1633–#1635.
  "MeetingReleaseError",
  "MessageTemplateError",
  // Monthly report (MR-1..MR-4): all three are deliberate denials, not faults — a
  // release refused because the month is provisional, a config whose hard lock
  // precedes its window, a facts object carrying a name (which is the privacy guard
  // firing as designed, D-#399).
  "MonthlyCommentError",
  "MonthlyReportConfigError",
  "MonthlyReportError",
  // Own sidebar arrangement (D-#920): an unknown item key or a save while viewing as someone.
  "NavPreferenceError",
  // Class-test block (AL-3, D-#1667, R19): "এই প্রশ্ন গত ৪ সপ্তাহে বাড়ির কাজ / অ্যাসাইনমেন্টে ছিল" — a refusal for the teacher.
  "CtBlockError",
  "OffboardingError",
  "ParentMeetingError",
  "PayrollError",
  "PerformanceError",
  // Pop-up notices (D-#852): an audience that matches nobody, an auto-close combined with
  // a lock, an answer that may not be changed — the sender's input, never a fault.
  "PopupNoticeError",
  // Registered 2026-07-29 alongside the constructor.name fix: pure input validation
  // ("A SET request needs a setId", "One strength is required"), never a fault.
  "PrintRequestError",
  "Ref11ValidationError",
  "PushDeviceError",
  // Quran oral exam (D-#873): a mark out of range, an overlapping sitting, a locked exam —
  // the Office's or examiner's input, never a fault.
  "QuranExamError",
  // Nursery & KG oral exam (D-#1080): a mark out of range, a locked paper, not your child.
  "VivaError",
  // Exam routine (D-#883): a bad date/time or a duplicate slot — the Office's input.
  "ExamRoutineError",
  // Exam duty roster (D-#1660): a sitting not in the routine, a swap without a reason — the Office's input.
  "ExamDutyError",
  // Exam flow EF-1/EF-3/EF-5 (D-#1690/#1692/#1694): a bad seat move, a script page for the wrong
  // student, a paper PDF that is not final yet — a person's input, never a fault.
  "ExamSeatPlanError",
  "ExamScriptError",
  "ExamPaperPdfError",
  // Exam-day area পরীক্ষা কেন্দ্র (D-#1732): not your room, a future day, a bad count or time — a person's input.
  "ExamCentreError",
  // Exam cycle EX-1..EX-9 (D-#375–#382): components not summing to 100, a locked paper, not on
  // duty, a custody count that does not balance — a person's input, never a fault.
  "ExamError",
  // Staff mistake record (D-#936–#939): not your entry, decided already, bad reason.
  "StaffMistakeError",
  // Warning ladder (D-#940–#942): not your warning, bad meeting time/place.
  "StaffWarningError",
  // Daily school report (D-#1050–#1055): no part visible, bad date range, bad share/settings input.
  "DailyReportError",
  "QuranValidationError",
  "ReviewError",
  "RevisionError",
  "SectionMergeError",
  "StudentCommentError",
  "VocabError",
  // Worksheet generator (D-#744): no published syllabus, a class/subject it does not
  // cover yet, a bad preset count — input the teacher can fix, never a fault.
  "WorksheetError",
]);

/** The Pothos scope-auth plugin denials surface as "Not authorized ..." text — also expected. */
const EXPECTED_MESSAGE_RE = /not authori[sz]ed|unauthenticated|forbidden/i;

/**
 * The marker a resolver stamps on a `GraphQLError` it raises DELIBERATELY, to show a
 * person a refusal they are meant to read and act on.
 *
 * Why a marker is needed at all. Several resolvers CATCH a registered domain error and
 * re-throw it as a `GraphQLError` so the message survives Yoga's mask — `mapReviewError`,
 * `mapEditError`, `mapStaffError`. That re-wrap THREW AWAY the classification: the class
 * the registry knows (`ReviewError`, `StaffProfileError`) is gone by the time the Yoga
 * plugin looks, and what it sees is a bare `GraphQLError` — not a registered name, not a
 * plain `Error`, no "not authorized" text — so every one of them was reported as a real
 * fault. Prod, 2026-08-27: ReviewError("This question is already assigned to a reviewer —
 * cancel that round before reassigning") — the D-#569 refusal, working exactly as designed
 * — paged the maintainer.
 *
 * This is the SAME hole as the 2026-07-29 `constructor.name` bug one layer up: the registry
 * was right, the lookup could not reach it. Hence `expectedGraphQLError` below — the only
 * way a resolver should build a refusal, so the classification travels with the error.
 */
export const EXPECTED_DOMAIN_ERROR_CODE = "EXPECTED_DOMAIN_ERROR";

/**
 * Build a client-facing refusal that is NOT reported as a fault.
 *
 * Use this — never a bare `new GraphQLError(...)` — whenever a resolver turns a caught
 * domain error into a message for the caller. The `extensions.code` marker rides along on
 * the error graphql-js hands the Yoga plugin, so `isExpectedError` can still tell a
 * deliberate denial from a crash. Masking is unaffected: the error still reaches the
 * client with its message intact, exactly as a bare `GraphQLError` did.
 */
export function expectedGraphQLError(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: EXPECTED_DOMAIN_ERROR_CODE } });
}

/** True ⇒ a deliberate business/validation/authz denial (skip), not a fault worth capturing. */
export function isExpectedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; message?: string };
  const ctorName = Object.getPrototypeOf(err)?.constructor?.name as string | undefined;

  // A refusal a resolver built with `expectedGraphQLError` (see above). Checked FIRST and
  // by extensions rather than by class, because the class is precisely what the re-wrap
  // destroyed. graphql-js re-wraps a resolver's throw in a located `GraphQLError` whose
  // `originalError` is ours, and the plugin below tests BOTH, so the marker is reachable
  // from either link.
  const code = (err as { extensions?: { code?: unknown } }).extensions?.code;
  if (code === EXPECTED_DOMAIN_ERROR_CODE) return true;

  // Match on BOTH the instance `.name` and the CONSTRUCTOR name.
  //
  // `class ClassTestResultError extends Error {}` — the codebase's dominant pattern —
  // never assigns `this.name`, so instances inherit `Error.prototype.name === "Error"`
  // and the `.name` lookup below can never match the class name they were listed under.
  // Every empty-bodied domain error class was therefore reported as a real fault despite
  // sitting in EXPECTED_ERROR_NAMES (prod, 2026-07-29: "No results entered for this exam"
  // paged the maintainer). Only classes that happen to set `name` in a constructor —
  // ForbiddenError and friends — ever worked, which is why this went unnoticed.
  //
  // constructor.name is safe here: the server ships as `tsc` output, never minified, and
  // the plain-Error check below already depends on it.
  if (e.name && EXPECTED_ERROR_NAMES.has(e.name)) return true;
  if (ctorName && EXPECTED_ERROR_NAMES.has(ctorName)) return true;
  if (e.message && EXPECTED_MESSAGE_RE.test(e.message)) return true;

  // A PLAIN `new Error("...")` is this codebase's convention for a deliberate business
  // denial — "Teacher already booked at SUN P2", "Section not found", "A break period
  // takes no teacher" (263 of them across the modules). D-#259 ALREADY trusts them enough
  // to show the message straight to the user: `isExposableDomainError` (index.ts) exposes
  // an error iff `constructor.name === "Error"`. So the rule is one rule, applied twice:
  //
  //     if we are willing to SHOW the message to a teacher, it is NOT a server fault.
  //
  // Without this, an Office user hitting a routine conflict — routine business as usual —
  // pages the maintainer. A dashboard full of "Teacher already booked" is worse than
  // useless: it trains people to ignore the alert that matters (see D-#285: an unread
  // channel is the same as no channel).
  //
  // Real faults arrive as SUBCLASSES and still report: TypeError, RangeError, CastError,
  // MongoServerError (the one that took Lesson Plans down, D-#284) — all keep their own
  // constructor.name, so none of them are swallowed here.
  if (ctorName === "Error") return true;

  return false;
}

/** Telegram puts the bot token IN the URL path (/bot<TOKEN>/method, /file/bot<TOKEN>/path). */
const BOT_PATH_RE = /\/bot[^/\s?"]+\//g;
export const scrubBotPath = (v: string): string => v.replace(BOT_PATH_RE, "/bot***/");

/** Rewrite the bot token out of a breadcrumb (fetch/http breadcrumbs keep the URL path). Mutates and returns it. */
export function scrubBreadcrumb<T extends { message?: string; data?: Record<string, unknown> }>(b: T): T {
  if (typeof b.message === "string") b.message = scrubBotPath(b.message);
  if (b.data) for (const [k, v] of Object.entries(b.data)) if (typeof v === "string") b.data[k] = scrubBotPath(v);
  return b;
}

const dsn = process.env.SENTRY_DSN;

/** True once `init()` ran with a real DSN — guards the capture helpers + the Express hook. */
export const sentryEnabled = Boolean(dsn);

if (sentryEnabled) {
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? "development",
    release: process.env.GIT_SHA, // set per-deploy in CI (the git sha) — ties events to a build
    tracesSampleRate: 0, // errors only — GlitchTip tracing is light (PRD §2)
    // Do NOT auto-attach cookies/headers/request body; we add SAFE context explicitly below.
    sendDefaultPii: false,
    // Scrub credentials even though PII-for-debugging is allowed (D-#252 §6):
    beforeBreadcrumb: (b) => scrubBreadcrumb(b),
    beforeSend(event) {
      if (event.breadcrumbs) event.breadcrumbs.forEach((b) => scrubBreadcrumb(b));
      const headers = event.request?.headers as Record<string, string> | undefined;
      if (headers) {
        for (const key of Object.keys(headers)) {
          if (/^(authorization|cookie|x-auth-token|x-api-key)$/i.test(key)) delete headers[key];
        }
      }
      scrubSecrets(event.extra);
      scrubSecrets(event.contexts);
      return event;
    },
  });
}

/** Recursively delete obvious credential keys from an attached data bag (defence in depth). */
function scrubSecrets(bag: unknown): void {
  if (!bag || typeof bag !== "object") return;
  for (const [key, value] of Object.entries(bag as Record<string, unknown>)) {
    if (/pass(word)?|token|secret|jwt|authorization|cookie/i.test(key)) {
      delete (bag as Record<string, unknown>)[key];
    } else if (value && typeof value === "object") {
      scrubSecrets(value);
    }
  }
}

/**
 * Capture a notification-delivery failure (MON-4) — the silent-failure path. Expo push
 * ticket errors throw no exception, so without this they are dropped unseen. A no-op
 * when Sentry is disabled.
 */
export function capturePushDeliveryFailure(info: {
  kind?: string;
  errorCode?: string;
  recipientCount?: number;
}): void {
  if (!sentryEnabled) return;
  Sentry.captureMessage("expo_push_delivery_failed", {
    level: "warning",
    tags: { kind: info.kind ?? "unknown" },
    extra: { errorCode: info.errorCode, recipientCount: info.recipientCount },
  });
}

/** Capture a real server fault with caller context; a no-op when Sentry is disabled. */
export function captureServerError(
  err: unknown,
  context: { operation?: string; role?: string; userId?: string } = {},
): void {
  if (!sentryEnabled) return;
  Sentry.captureException(err, {
    tags: { operation: context.operation ?? "anonymous" },
    extra: { role: context.role ?? "anon", userId: context.userId },
  });
}

/**
 * Yoga/Envelop plugin: report real GraphQL resolver faults with role + operation.
 * Yoga masks errors to the client, so this is where the true cause is recorded.
 * Expected business/authz errors (`isExpectedError`) are skipped to keep signal high.
 */
export const sentryYogaPlugin: Plugin = {
  onExecute({ args }) {
    if (!sentryEnabled) return;
    const operation = args.operationName ?? "anonymous";
    const auth = (args.contextValue as unknown as AppContext | undefined)?.auth ?? null;
    return {
      onExecuteDone({ result }) {
        // Streamed (@defer/@stream) results are async-iterable; we don't use them.
        if (!result || typeof (result as { errors?: unknown }).errors === "undefined") return;
        const errors = (result as { errors?: readonly GraphQLError[] }).errors;
        if (!errors?.length) return;
        for (const err of errors) {
          const original = (err as GraphQLError).originalError ?? err;
          if (isExpectedError(original) || isExpectedError(err)) continue;
          captureServerError(original, {
            operation,
            role: auth?.role,
            userId: auth?.userId,
          });
        }
      },
    };
  },
};

export { Sentry };
