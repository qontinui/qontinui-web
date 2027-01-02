"use client";

/** Where the sessions stand that took the requests for a change. */

import { useCallback } from "react";
import { httpStatusOf } from "@/components/admin/coord/httpStatus";
import { useVisiblePoll } from "@/components/admin/coord/useVisiblePoll";
import { fetchSpawnedAgent } from "@/lib/api/operations/agents";
import type { ProjectPin } from "@/services/http-client";
import { sessionHref, startedHref } from "../../_shared/links";
import type { Entry, Request } from "../_lib/ruleModel";
import { useAnswer } from "./useAnswer";

const MINUTE = 60_000;

export interface RequestSession {
  /**
   * `idle`: no session took it. `starting`: a computer has it, and its session is
   * not known yet. `not_started`: the start was given up, no session runs. `gone`:
   * coord keeps nothing about it any more.
   */
  state:
    | "idle"
    | "loading"
    | "failed"
    | "starting"
    | "not_started"
    | "gone"
    | "ready";
  /** The page of the session, or of its start; null when neither is known. */
  href: string | null;
}

export interface RequestSessions {
  /** Where the session of one of the requests stands. */
  of: (request: Request | null) => RequestSession;
  again: () => Promise<void>;
}

async function startOf(
  taken: string,
  pin: ProjectPin
): Promise<RequestSession> {
  try {
    const { worktrees = [] } = await fetchSpawnedAgent(taken, pin);
    const session = worktrees.find((w) => w.agent_session_id);
    if (session?.agent_session_id) {
      return { state: "ready", href: sessionHref(session.agent_session_id) };
    }
    const givenUp =
      worktrees.length > 0 &&
      worktrees.every(({ status }) => status === "abandoned");
    return {
      state: givenUp ? "not_started" : "starting",
      href: startedHref(taken),
    };
  } catch (err) {
    return { state: httpStatusOf(err) === 404 ? "gone" : "failed", href: null };
  }
}

/**
 * A request notes the id coord gave when it started the session. The session gets
 * an id of its own on its computer a little later, and coord then knows both: until
 * then it is asked again every minute.
 */
export function useRequestSessions(entries: readonly Entry[]): RequestSessions {
  const taken = entries.flatMap(({ request }) => request?.session ?? []);
  const { value, again } = useAnswer(
    taken.length > 0 ? `requests ${taken.join(" ")}` : null,
    (pin) => Promise.all(taken.map((id) => startOf(id, pin)))
  );
  const open = value?.some(
    ({ state }) => state === "starting" || state === "failed"
  );
  useVisiblePoll(
    useCallback(() => (open ? again() : undefined), [open, again]),
    MINUTE
  );
  return {
    of: (request) =>
      request === null || request.session === null
        ? { state: "idle", href: null }
        : (value?.[taken.indexOf(request.session)] ?? {
            state: "loading",
            href: null,
          }),
    again,
  };
}
