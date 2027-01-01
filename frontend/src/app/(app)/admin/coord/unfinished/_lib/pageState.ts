/**
 * What the page knows after its reads, in the shapes the first sentence and
 * the lists share. A read that failed keeps the last answer and its time.
 */

import type {
  ResumeUnfinishedView,
  UnfinishedSessionsView,
} from "@/lib/api/operations/unfinished";
import type { BackendErrorReading } from "@/lib/errors/backend-error-message";
import { isPile } from "./closingStatus";
import { viewComputers } from "./computerView";
import type {
  ClosedWorkState,
  LeftOpenState,
  ResumingState,
} from "./firstSentence";
import type { LeftOpenRead, LeftOpenSession } from "./leftOpenRead";

/** One polled read: the last good answer, its time, and the last failure. */
interface Polled {
  readAt: number | null;
  /** Null when the last read succeeded, or none has ended yet. */
  error: string | BackendErrorReading | null;
}

export function leftOpenState(
  { read, readAt, error }: Polled & { read: LeftOpenRead | null },
  owned: ReadonlySet<string> | null,
  now: number
): LeftOpenState {
  if (read?.kind === "ok") {
    return {
      kind: "read",
      computers: viewComputers(read, owned, now),
      complete: read.complete,
      last30Days: read.last30Days,
      staleSince: error === null ? null : readAt,
    };
  }
  if (error !== null) return { kind: "failed" };
  return { kind: read === null ? "reading" : "too_old" };
}

/**
 * The same without the sessions that were closed from here since. Until coord
 * is read again its list still names them, and they ask nothing of anybody.
 * A pile keeps coord's number: that it is one, and what coord says of it, was
 * worked out from that number.
 */
export function withoutClosed(
  state: LeftOpenState,
  isClosed: (session: LeftOpenSession) => boolean
): LeftOpenState {
  if (state.kind !== "read") return state;
  return {
    ...state,
    computers: state.computers.map((view) => {
      const sessions = view.sessions.filter((session) => !isClosed(session));
      const { leftOpen } = view.computer;
      if (leftOpen === undefined || isPile(view.computer)) {
        return { ...view, sessions };
      }
      const closed = view.sessions.length - sessions.length;
      return {
        ...view,
        computer: {
          ...view.computer,
          leftOpen: Math.max(0, leftOpen - closed),
        },
        sessions,
      };
    }),
  };
}

export function closedWorkState({
  view,
  readAt,
  error,
}: Polled & { view: UnfinishedSessionsView | null }): ClosedWorkState {
  if (view === null) return { kind: error === null ? "reading" : "unknown" };
  if (view.state === "unknown" || view.sessions === null) {
    return { kind: "unknown" };
  }
  return {
    kind: "read",
    count: view.sessions.length,
    atLeast: view.truncated,
    staleSince: error === null ? null : readAt,
  };
}

export function resumingState({
  policy,
  error,
  readbackError,
}: {
  policy: ResumeUnfinishedView | null;
  error: string | null;
  /** Set when the setting was changed and its new value could not be read. */
  readbackError: string | null;
}): ResumingState {
  // What it was before a read that failed is not what it is now.
  if (error !== null || readbackError !== null) return "unknown";
  if (policy === null) return "reading";
  switch (policy.resume_unfinished_enabled) {
    case true:
      return "on";
    case false:
      return "off";
    default:
      return "unknown";
  }
}

/** The older of the two reads: what the page says is at least that fresh. */
export function readSince(...times: (number | null)[]): number | null {
  const known = times.filter((time) => time !== null);
  return known.length === 0 ? null : Math.min(...known);
}
