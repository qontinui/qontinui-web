"use client";

import { useCallback, useRef, useState } from "react";
import { endTerminalSession } from "@/lib/api/deviceTerminalEnd";
import {
  closeOutcome,
  objectionToClosing,
  type CloseState,
} from "../_lib/closeOutcome";
import {
  sameStatus,
  sessionIn,
  type LeftOpenSession,
} from "../_lib/leftOpenRead";
import { readLeftOpenNow } from "./useLeftOpen";

/** One order to close a tab, and how it went. */
export interface CloseAttempt {
  /** The session as the dialog showed it. */
  session: LeftOpenSession;
  /** The same as coord had it right after the confirmation, if it did. */
  checked: LeftOpenSession | undefined;
  state: CloseState;
}

/** The last order for each session id, the one with the latest news last. */
export type CloseAttempts = ReadonlyMap<string, CloseAttempt>;

/**
 * The order that speaks about this session as it is listed now. One given
 * before the session worked and finished again says nothing about it, unless
 * that is what the check after the confirmation found: then the line says so.
 * A tab that was closed on one computer says nothing about the same session on
 * another. That the check found it there does.
 */
export function attemptFor(
  attempts: CloseAttempts,
  session: LeftOpenSession
): CloseAttempt | undefined {
  const attempt = attempts.get(session.sessionId);
  if (attempt === undefined) return undefined;
  if (attempt.session.deviceId !== session.deviceId) {
    const { checked, state } = attempt;
    const foundThere =
      checked?.deviceId === session.deviceId && sameStatus(checked, session);
    return foundThere && state.kind === "not_closed" ? attempt : undefined;
  }
  const speaks =
    attempt.state.kind === "closing" ||
    sameStatus(attempt.session, session) ||
    (attempt.checked !== undefined && sameStatus(attempt.checked, session));
  return speaks ? attempt : undefined;
}

/**
 * "Close anyway": ends one tab on its owner's order.
 *
 * Between the confirmation and the order the session is looked up once more.
 * The order carries `force`, so a session that has gone back to work would be
 * ended in the middle of it. One order per session at a time.
 */
export function useCloseAnyway(onSettled: () => void) {
  const [attempts, setAttempts] = useState<CloseAttempts>(new Map());
  const inFlight = useRef(new Set<string>());

  const closeAnyway = useCallback(
    async (session: LeftOpenSession) => {
      const { sessionId, deviceId } = session;
      if (inFlight.current.has(sessionId)) return;
      inFlight.current.add(sessionId);
      const say = (state: CloseState, checked?: LeftOpenSession) =>
        setAttempts((all) => {
          const next = new Map(all);
          next.delete(sessionId);
          return next.set(sessionId, { session, checked, state });
        });

      say({ kind: "closing" });
      const fresh = await readLeftOpenNow().catch(() => null);
      const state =
        objectionToClosing(fresh, session) ??
        closeOutcome(
          await endTerminalSession(deviceId, sessionId),
          session,
          Date.now()
        );
      say(state, sessionIn(fresh, sessionId));
      inFlight.current.delete(sessionId);
      onSettled();
    },
    [onSettled]
  );

  return { attempts, closeAnyway };
}
