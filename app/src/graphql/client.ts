import { AppState, Platform } from "react-native";
import { createClient, type Client, cacheExchange, fetchExchange, mapExchange, getOperationName } from "urql";
import { getToken } from "../lib/tokenStore";
import { isKnownOffline } from "../lib/netStatus";
import { stripTypename } from "../lib/stripTypename";
import { countFailure } from "../observability/dailyCounts";

// On WEB the app is served same-origin behind the reverse proxy (Caddy serves
// the static bundle and proxies /graphql, /pdf, /files), so a RELATIVE URL is
// resolved against the page origin — works for prod AND dev with no per-env
// config and no domain baked into the bundle. NATIVE has no same-origin, so it
// needs an absolute URL from EXPO_PUBLIC_API_URL (else the local dev default).
//
// 15 Dec 2026: the app moved from scdhub.shafayet.me (not the school's domain; it went dark
// on 14 Dec) to scdhub.scdsyl.org. A build whose env still names the old host is rewritten
// here, so a stale env file or EAS variable can never ship a dead server address again.
// Keep `env ?? fallback` as ONE expression: with the env inlined as a string the bundler folds it
// and the localhost fallback is dropped from the phone bundle (the OTA bundle check refuses a
// bundle that still holds "localhost:4000").
const RAW_API_URL =
  process.env.EXPO_PUBLIC_API_URL ?? (Platform.OS === "web" ? "/graphql" : "http://localhost:4000/graphql");
export const API_URL = RAW_API_URL.replace("://scdhub.shafayet.me", "://scdhub.scdsyl.org");

/** Base for the thin REST surface (PDF export), derived from the GraphQL URL. */
export const REST_BASE = API_URL.replace(/\/graphql\/?$/, "");

// MON-3 (prd-observability.md §4): capture transport/network failures into GlitchTip.
// We report ONLY networkError — those never reach the server, so MON-2 can't see them
// (CORS, offline, a 5xx with no body). Pure GraphQL resolver faults are already captured
// server-side by MON-2, and the expected business/authz ones are normal flow, so we do
// NOT re-capture graphQLErrors here (avoids flooding the dashboard).
//
// The captured error itself is USELESS for locating the caller: RN's fetch polyfill
// builds the rejection inside a setTimeout, so `TypeError: Network request failed`
// arrives with a stack of nothing but whatwg-fetch and the RN bridge — byte-identical
// for every failed request in the app (GlitchTip, 2026-08-07). `onError` is handed the
// OPERATION as well, and that is the part worth keeping: the query/mutation NAME turns
// "a request failed" into "ChildHomework failed", which is the difference between noise
// and a lead. `url` distinguishes a phone that cannot reach the API from a web session
// hitting the same-origin proxy.
// Network errors that are NOT app faults and must not reach the dashboard.
//
// urql's fetch source throws `Error("No Content")` when a response carries no body —
// which is what an in-flight request looks like when it is cut short: the phone is
// backgrounded, the screen unmounts, the connection drops mid-response. The app already
// handles it (the query surfaces an error state and retries), so reporting it competes
// with real faults for attention. This is the same rule the server applies in
// `sentry.ts` (D-#387): if we are willing to SHOW it to a user, it is not a fault.
//
// `TypeError: Network request failed` is deliberately NOT in this list — it is the
// signal that told us the ErrorBoundary crash was an offline-resume incident. It is
// gated on connectivity instead; see `isKnownOffline` below.
const EXPECTED_NETWORK_ERRORS = [/^No Content$/i];

const stripTypenameExchange = mapExchange({
  onOperation(operation) {
    const vars = operation.variables;
    if (!vars) return operation;
    const clean = stripTypename(vars);
    return clean === vars ? operation : { ...operation, variables: clean };
  },
});

const errorReportExchange = mapExchange({
  onError(error, operation) {
    if (!error.networkError) return;
    const msg = error.networkError.message ?? "";
    if (EXPECTED_NETWORK_ERRORS.some((re) => re.test(msg))) return;
    // A phone with NO network link is not a fault (GlitchTip, 2026-08-27: a release-APK
    // issue that was nothing but `TypeError: Network request failed`, one event per query
    // per lost signal). Every request in flight when the signal drops raises this, and the
    // app already handles it — QueryGate shows the offline banner and the query retries.
    //
    // We keep reporting it while the device HAS a link, because that is the case the
    // earlier decision cared about: online-but-cannot-reach-the-API is a real outage
    // signal (DNS, the proxy, a down server), and it is the one that diagnosed the
    // offline-resume ErrorBoundary crash. Unknown connectivity still reports (tri-state).
    if (isKnownOffline()) return;
    // Nor is a request a BACKGROUNDED native app made (GlitchTip, 2026-10-18: 23 of 77
    // retained network events carried `in_foreground: false`, most of them the
    // notification-badge poll). Android suspends a background app's network, so the
    // request dies with a link up — `isKnownOffline` cannot see it — and no one is
    // looking at the screen it would have filled. An outage still reports from every
    // phone that is in use. Web is left alone: a hidden tab keeps its network.
    if (Platform.OS !== "web" && AppState.currentState !== "active") return;
    const operationName = getOperationName(operation.query) ?? "unknown";
    // D-#1657: no per-failure event. The failure is only COUNTED (by operation name); one
    // daily message per device carries the counts (observability/dailyCounts.ts). A failure
    // here has no usable stack (the fetch polyfill's) and an outage shows as a count spike.
    countFailure(operationName);
  },
});

function makeClient(): Client {
  return createClient({
    url: API_URL,
    exchanges: [stripTypenameExchange, cacheExchange, errorReportExchange, fetchExchange],
    // Token is read synchronously per request from the in-memory holder, which is
    // hydrated from SecureStore/localStorage at boot (see lib/tokenStore).
    fetchOptions: () => {
      const token = getToken();
      return token ? { headers: { Authorization: `Bearer ${token}` } } : {};
    },
  });
}

/**
 * The client is REPLACED, not reused, whenever the signed-in identity changes (login,
 * logout, entering or leaving "View as").
 *
 * The document cache is keyed by query + variables, never by who asked. With one client
 * for the app's lifetime, a borrowed session answered `myScopes`, the workspace lists and
 * every other already-seen query from the PREVIOUS account's cache: the Principal viewing
 * as the English teacher still got their own teaching grants back, so the English cards
 * rendered folded and read-only and nothing could be entered (owner report, 2026-09-28).
 * urql exposes no cache reset, so a fresh client is the reset; `App` re-provides it and
 * every mounted query re-runs against it.
 */
let current = makeClient();
const listeners = new Set<() => void>();

export function getUrqlClient(): Client {
  return current;
}

export function resetUrqlClient(): void {
  current = makeClient();
  listeners.forEach((l) => l());
}

export function subscribeUrqlClient(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
