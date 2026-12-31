/**
 * End one session's tab on a computer the signed-in person owns.
 *
 * The owner's socket to that computer is `/api/v1/devices/{device_id}/terminal`
 * (`backend/app/api/v1/endpoints/runner_terminal_ws.py`), addressed with coord's
 * device id. This client sends one `terminal_end` with coord's session id and
 * waits for the runner's `terminal_ended`. The backend stamps the frame as the
 * owner's own; nothing a client sends can claim that, so there is no field for
 * it here.
 *
 * It never rejects: every way this can go is one of {@link TerminalEndAnswer}.
 * The line that matters is whether the order was sent. Before that, nothing
 * happened on the computer. After it, a missing answer means the tab may or may
 * not have ended, and the answer says so.
 */

import { openBearerWebSocket } from "@/lib/ws-bearer";
import { ApiConfig } from "@/services/api-config";
import { httpClient } from "@/services/service-factory";

/** How long to wait for the backend's `connected` frame. */
export const CONNECT_TIMEOUT_MS = 20_000;

/**
 * How long to wait for the runner's answer. The backend gives up after 75
 * seconds (`PENDING_END_TTL_SECONDS`), so its own "no answer" arrives before
 * this runs out.
 */
export const ANSWER_TIMEOUT_MS = 90_000;

export type NotSentReason =
  /** The runner there has no connection to the backend. */
  | "not_connected"
  /** The computer belongs to somebody else. */
  | "not_owner"
  /** The backend did not accept the sign-in. */
  | "not_signed_in"
  /** The backend could not check the sign-in just now. */
  | "sign_in_unchecked"
  /** The socket to the backend did not open. */
  | "unreachable";

export type TerminalEndAnswer =
  /** The runner ended the tab. */
  | { kind: "ended" }
  /** The runner has no such tab any more. */
  | { kind: "gone" }
  | { kind: "not_sent"; reason: NotSentReason }
  /** The runner or the backend refused. `code` is its word, when it gave one. */
  | { kind: "refused"; code: string | null; message: string | null }
  /** The runner tried, and something of the session still runs there. */
  | { kind: "still_open"; message: string | null }
  /**
   * The order was sent, or may have been, and what it did is not known.
   * `message` is the runner's word for why, when it gave one.
   */
  | { kind: "unknown"; message: string | null };

type Frame = Record<string, unknown>;

/** Connect-time refusals, as the backend's codes name them. */
const CONNECT_REFUSALS: Readonly<Record<string, NotSentReason>> = {
  authentication_required: "not_signed_in",
  authentication_failed: "not_signed_in",
  authentication_unavailable: "sign_in_unchecked",
  runner_not_owned: "not_owner",
};

function parseFrame(data: unknown): Frame | null {
  if (typeof data !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(data);
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? (parsed as Frame)
      : null;
  } catch {
    return null;
  }
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** Split `code: message`, the form both sides give a reason in. */
function splitReason(reason: string | null): {
  code: string | null;
  message: string | null;
} {
  if (reason === null) return { code: null, message: null };
  const match = /^([a-z][a-z0-9_]*)(?::\s*(.*))?$/s.exec(reason);
  if (match === null) return { code: null, message: reason };
  return { code: match[1] ?? null, message: text(match[2]) };
}

/** What a `terminal_ended` frame says. An outcome this does not know is unknown. */
function answerFromEnded(frame: Frame): TerminalEndAnswer {
  const reason = text(frame.reason);
  const { code, message } = splitReason(reason);
  switch (frame.outcome) {
    case "ended":
      return { kind: "ended" };
    case "not_found":
      return { kind: "gone" };
    case "refused":
      return { kind: "refused", code, message };
    case "still_running":
      return { kind: "still_open", message: message ?? reason };
    default:
      return { kind: "unknown", message: message ?? reason };
  }
}

/**
 * The backend's codes for an order that may have reached the runner without an
 * answer coming back.
 */
const NO_ANSWER: ReadonlySet<string> = new Set([
  "end_reply_timeout",
  "runner_send_failed",
]);

/** What an `error` frame that names this request says. */
function answerFromError(frame: Frame): TerminalEndAnswer {
  const code = text(frame.code);
  const message = text(frame.message);
  if (code === "runner_not_connected") {
    return { kind: "not_sent", reason: "not_connected" };
  }
  if (code !== null && NO_ANSWER.has(code)) {
    return { kind: "unknown", message: null };
  }
  return { kind: "refused", code, message };
}

export async function endTerminalSession(
  deviceId: string,
  sessionId: string
): Promise<TerminalEndAnswer> {
  let requestId: string;
  let socket: WebSocket;
  try {
    requestId = crypto.randomUUID();
    const token = await httpClient.getWebSocketToken();
    socket = openBearerWebSocket(
      `${ApiConfig.resolveWebSocketBaseUrl()}/api/v1/devices/${encodeURIComponent(deviceId)}/terminal`,
      token
    );
  } catch {
    return { kind: "not_sent", reason: "unreachable" };
  }

  return new Promise<TerminalEndAnswer>((resolve) => {
    let sent = false;
    let refusal: NotSentReason | null = null;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const settle = (answer: TerminalEndAnswer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // An open socket keeps every terminal's output flowing to this page.
      socket.close();
      resolve(answer);
    };
    const noAnswer = (): TerminalEndAnswer =>
      sent
        ? { kind: "unknown", message: null }
        : { kind: "not_sent", reason: refusal ?? "unreachable" };

    timer = setTimeout(() => settle(noAnswer()), CONNECT_TIMEOUT_MS);

    socket.onmessage = (event) => {
      const frame = parseFrame(event.data);
      if (frame === null) return;

      if (!sent) {
        if (frame.type === "error") {
          refusal = CONNECT_REFUSALS[text(frame.code) ?? ""] ?? refusal;
          return;
        }
        if (frame.type !== "connected") return;
        if (frame.runner_connected === false) {
          settle({ kind: "not_sent", reason: "not_connected" });
          return;
        }
        clearTimeout(timer);
        timer = setTimeout(() => settle(noAnswer()), ANSWER_TIMEOUT_MS);
        // Marked first: a send that throws half way may still have gone out.
        sent = true;
        try {
          socket.send(
            JSON.stringify({
              type: "terminal_end",
              session_id: sessionId,
              force: true,
              request_id: requestId,
            })
          );
        } catch {
          settle(noAnswer());
        }
        return;
      }

      // The socket also carries every other terminal's frames, and errors that
      // answer somebody else's request.
      if (frame.request_id !== requestId) return;
      if (frame.type === "terminal_ended") settle(answerFromEnded(frame));
      else if (frame.type === "error") settle(answerFromError(frame));
    };

    socket.onclose = (event) => {
      // The close reason repeats the code of a connect-time refusal, and can
      // arrive when the error frame did not.
      const { code } = splitReason(text(event.reason));
      refusal = CONNECT_REFUSALS[code ?? ""] ?? refusal;
      settle(noAnswer());
    };
  });
}
