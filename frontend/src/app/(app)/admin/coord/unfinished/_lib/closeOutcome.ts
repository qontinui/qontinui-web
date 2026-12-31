/**
 * What became of "Close anyway" on one tab, in the words of its line. Every
 * way it can fail ends with what the operator can do next.
 */

import type { TerminalEndAnswer } from "@/lib/api/deviceTerminalEnd";
import { heldReason } from "./heldReasons";
import {
  sameStatus,
  sessionIn,
  type LeftOpenRead,
  type LeftOpenSession,
} from "./leftOpenRead";
import { clockTime } from "./words";

export type CloseState =
  | { kind: "closing" }
  /** The tab is gone; nothing more can be done from here. */
  | { kind: "closed"; text: string }
  /**
   * Whether anything is left there is for coord's list to say. While it names
   * the session the button is offered again; after that the text still stands.
   */
  | { kind: "unclear"; text: string }
  /** The tab is there; the button is offered again. */
  | { kind: "not_closed"; text: string };

function notClosed(why: string): CloseState {
  return { kind: "not_closed", text: `Not closed: ${why}` };
}

/** "the tab on spaceship, on the runner page “web”" */
function whichTab({ hostname, page }: LeftOpenSession): string {
  return page === null
    ? `the tab on ${hostname}`
    : `the tab on ${hostname}, on the runner page “${page.name}”`;
}

/** Why it was refused. A refusal this page has no sentence for is quoted. */
function refusal(
  code: string | null,
  message: string | null,
  hostname: string
): string {
  switch (code) {
    case "operator_stamp_required":
      return `the runner on ${hostname} did not take this for its owner's order`;
    case "remote_block_required":
      return `the runner on ${hostname} is too old to close tabs from here`;
    default: {
      const said = message ?? code;
      return said === null ? "it was refused" : `it was refused (${said})`;
    }
  }
}

/** The runner's own words, where they say more than this page can. */
function runnerSays(message: string, hostname: string): string {
  return `The runner on ${hostname} says: ${message.replace(/\.$/, "")}.`;
}

/** The words for the runner's answer, or for its absence. */
export function closeOutcome(
  answer: TerminalEndAnswer,
  session: LeftOpenSession,
  now: number
): CloseState {
  const { hostname } = session;
  const tab = whichTab(session);
  switch (answer.kind) {
    case "ended":
      return { kind: "closed", text: `Closed ${clockTime(now, now)}.` };
    case "gone":
      return {
        kind: "closed",
        text: `The runner on ${hostname} has no such tab any more. If you still see it there, close it there.`,
      };
    case "still_open":
      return {
        kind: "unclear",
        text:
          answer.message === null
            ? `Still open: it did not exit when asked. Close ${tab}.`
            : `Not ended. ${runnerSays(answer.message, hostname)} End it there.`,
      };
    case "unknown": {
      const unsure =
        answer.message === null
          ? `No answer from ${hostname}, so it may or may not have closed.`
          : `It may or may not have closed. ${runnerSays(answer.message, hostname)}`;
      return {
        kind: "unclear",
        text: `${unsure} If it is still open, close ${tab}.`,
      };
    }
    case "refused":
      return notClosed(
        `${refusal(answer.code, answer.message, hostname)}. Close ${tab}.`
      );
    case "not_sent":
      switch (answer.reason) {
        case "not_connected":
          return notClosed(
            `the runner on ${hostname} is not connected. Close ${tab}.`
          );
        case "not_owner":
          return notClosed(
            `only the owner of ${hostname} can close tabs there.`
          );
        case "not_signed_in":
          return notClosed(
            `you are no longer signed in. Sign in again, or close ${tab}.`
          );
        case "sign_in_unchecked":
          return notClosed(
            `your sign-in could not be checked just now. Try again, or close ${tab}.`
          );
        case "unreachable":
          return notClosed(`the server could not be reached. Close ${tab}.`);
      }
  }
}

/**
 * Why the tab must not be closed on what the dialog showed; null = go ahead.
 *
 * `shown` is the session as the dialog showed it, `fresh` coord's answer from
 * right after the confirmation. A session can go back to work, and something
 * new can start in its tab, while somebody reads the dialog.
 */
export function objectionToClosing(
  fresh: LeftOpenRead | null,
  shown: LeftOpenSession
): CloseState | null {
  const unchecked = notClosed(
    `whether the session is still finished could not be checked. Close ${whichTab(shown)}.`
  );
  if (fresh === null || fresh.kind !== "ok") return unchecked;
  const current = sessionIn(fresh, shown.sessionId);
  if (current === undefined) {
    return fresh.complete
      ? {
          kind: "unclear",
          text: "No longer left open: it has closed, it went back to work, or its user keeps it open now. Nothing was sent.",
        }
      : unchecked;
  }
  if (current.deviceId !== shown.deviceId) {
    return notClosed(
      `it is no longer on ${shown.hostname}. Look again before you close it.`
    );
  }
  if (current.finished === undefined) return unchecked;
  if (!sameStatus(current, shown)) {
    return notClosed(
      "it has worked again since then. Look again before you close it."
    );
  }
  if (current.held === undefined && shown.held !== undefined) {
    return notClosed(
      "what holds it now could not be read. Look again before you close it."
    );
  }
  // No reason any more means that its hold has ended, and nothing new began.
  // By the sentence, not by the word: two words can stand for the same thing.
  const seen = (shown.held?.reasons ?? []).map((word) => heldReason(word).says);
  const unseen = (current.held?.reasons ?? [])
    .map(heldReason)
    .find(({ says, endsWithTab }) => !seen.includes(says) && endsWithTab);
  return unseen === undefined
    ? null
    : notClosed(
        `something new is in the tab. ${unseen.says}. Look again before you close it.`
      );
}
