/**
 * ExpoPush (AT-4, §9.3 / D-#65) — the server-side Expo push transport. Push is
 * the ONLY automatic notification channel for attendance reminders (D-#65);
 * WhatsApp stays a manual `wa.me` click (ADR-003).
 *
 * No SDK dependency: a plain HTTPS POST to the Expo push service (same posture
 * as DriveStore's plain-fetch Drive REST). Best-effort — a transport failure is
 * logged and swallowed, never propagated to the caller (a push must never block
 * the attendance flow or the trigger endpoint). Tokens Expo reports as
 * `DeviceNotRegistered` are returned so the caller can prune them (stale install).
 *
 * In jest this module is mocked — no live Expo in CI (§9.3 / tests).
 */
import { capturePushDeliveryFailure } from "../../../observability/sentry";
import { outgoingAllowed } from "../../../lib/outgoing";

const EXPO_PUSH_ENDPOINT = "https://exp.host/--/api/v2/push/send";
const CHUNK_SIZE = 100; // Expo accepts up to 100 messages per request.

export interface ExpoPushMessage {
  to: string; // ExponentPushToken[...]
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

export interface ExpoPushResult {
  /** Messages accepted by Expo (ticket status "ok"). */
  okCount: number;
  /** Tokens Expo rejected as DeviceNotRegistered — caller should deactivate. */
  deadTokens: string[];
}

interface ExpoTicket {
  status: "ok" | "error";
  message?: string;
  details?: { error?: string };
}

/** Pure: split tickets back to dead tokens, aligned to the sent order. */
export function deadTokensFromTickets(
  sentTokens: string[],
  tickets: ExpoTicket[],
): string[] {
  const dead: string[] = [];
  tickets.forEach((ticket, i) => {
    if (ticket.status === "error" && ticket.details?.error === "DeviceNotRegistered") {
      const token = sentTokens[i];
      if (token) dead.push(token);
    }
  });
  return dead;
}

/**
 * Pure (MON-4): error codes worth SURFACING to GlitchTip — every error ticket EXCEPT
 * the routine `DeviceNotRegistered` prune (already handled by `deadTokensFromTickets`,
 * a normal stale-install signal that would only flood the dashboard). These are the
 * genuinely silent failures (e.g. `MessageTooBig`, `MessageRateExceeded`,
 * `InvalidCredentials`) that today are dropped with no exception and no log.
 */
export function deliveryFailureCodes(tickets: ExpoTicket[]): string[] {
  return tickets
    .filter((t) => t.status === "error" && t.details?.error !== "DeviceNotRegistered")
    .map((t) => t.details?.error ?? t.message ?? "unknown");
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Best-effort send. Never throws — returns counts + dead tokens to prune. */
export async function sendExpoPush(messages: ExpoPushMessage[]): Promise<ExpoPushResult> {
  const result: ExpoPushResult = { okCount: 0, deadTokens: [] };
  if (messages.length === 0) return result;
  if (!outgoingAllowed("expo")) return result; // AL-1: dev database — nothing goes out

  for (const batch of chunk(messages, CHUNK_SIZE)) {
    try {
      const res = await fetch(EXPO_PUSH_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(8000),
      });
      const json = (await res.json()) as { data?: ExpoTicket[] };
      const tickets = json.data ?? [];
      result.okCount += tickets.filter((t) => t.status === "ok").length;
      result.deadTokens.push(
        ...deadTokensFromTickets(batch.map((m) => m.to), tickets),
      );
      // MON-4: surface the silent delivery failures (non-DeviceNotRegistered errors).
      for (const code of deliveryFailureCodes(tickets)) {
        capturePushDeliveryFailure({ errorCode: code, recipientCount: 1 });
      }
    } catch (err) {
      // Expo unreachable — log and move on; the reminder is best-effort (D-#65).
      // MON-4: a transport failure is also a silent delivery gap worth surfacing.
      console.error("[ExpoPush] send failed:", err);
      capturePushDeliveryFailure({ errorCode: "transport_unreachable", recipientCount: batch.length });
    }
  }
  return result;
}
