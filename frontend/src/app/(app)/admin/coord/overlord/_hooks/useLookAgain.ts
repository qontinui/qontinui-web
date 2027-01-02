"use client";

/** Starts a new look at a session, on the computer that judged it before. */

import { useCallback, useMemo, useState } from "react";
import { isWriteFailureUnknown } from "@/components/admin/coord/writeOutcome";
import { spawnAgent } from "@/lib/api/operations/agents";
import { fetchRepos } from "@/lib/api/operations/repos";
import type { ProjectPin } from "@/services/http-client";
import { pinForWrite } from "../../prompt-documents/_hooks/usePageWriteGuard";
import { usePageSendGuard } from "../../prompt-documents/_hooks/usePageWriteGuardContext";
import { readLooks, type Look } from "../_lib/decisionRecord";
import { shortId } from "../_lib/lineWords";
import {
  lookAgainBody,
  lookAgainFailure,
  repositoryFor,
  type LookAgain,
  type Place,
} from "../_lib/lookAgain";
import {
  keepStarted,
  startedLooks,
  type StartedLook,
} from "../_lib/startedLooks";
import { NO_CONNECTION } from "../_shared/readFailure";
import { useProject } from "../_shared/useProject";

type NewLook =
  | StartedLook
  | { state: "starting" }
  /** `computer`: where it can be started by hand, as far as that is known. */
  | { state: "failed"; why: string; computer: string | null };

export interface LookAgainView {
  /** What became of a new look for this decision; null when none was asked for. */
  of: (decision: string) => NewLook | null;
  start: (order: LookAgain) => Promise<void>;
}

const failed = (why: string, device: string | null = null): NewLook => ({
  state: "failed",
  why,
  computer: device && shortId(device),
});

const PROJECT_CHANGED = failed(
  "The project of this page changed. Reload the page."
);

/** Where the session was judged, as the record of the decision says it. */
async function recordedLook(
  { session, decision }: LookAgain,
  pin: ProjectPin
): Promise<Look | null> {
  const asked = { id: session, coord_id: null, title: null };
  const looks = await readLooks(asked, pin);
  return looks.find(({ id }) => id === decision) ?? null;
}

async function registeredRepositories(pin: ProjectPin): Promise<string[]> {
  try {
    return (await fetchRepos(pin)).repos.map(({ repo }) => repo);
  } catch {
    return [];
  }
}

async function startSession(
  order: LookAgain,
  place: Place,
  pin: ProjectPin
): Promise<NewLook> {
  try {
    const answer = await spawnAgent(lookAgainBody(order, place), pin);
    const text = await answer.text();
    if (!answer.ok) {
      const failure = lookAgainFailure(answer.status, text);
      return failure.unknown
        ? { state: "perhaps" }
        : failed(failure.why, place.device);
    }
    const { agent_id } = JSON.parse(text) as { agent_id?: string };
    return { state: "started", agent: agent_id ?? null };
  } catch (err) {
    return isWriteFailureUnknown(err)
      ? { state: "perhaps" }
      : failed(NO_CONNECTION, place.device);
  }
}

export function useLookAgain(): LookAgainView {
  const { writeAllowed, resolvePin } = usePageSendGuard();
  const project = useProject().pin?.tenant ?? null;
  const [looks, setLooks] = useState<Record<string, NewLook>>({});
  const before = useMemo(
    () => (project === null ? {} : startedLooks(project, Date.now())),
    [project]
  );

  const start = useCallback(
    async (order: LookAgain): Promise<void> => {
      const keep = (look: NewLook) =>
        setLooks((all) => ({ ...all, [order.decision]: look }));
      const pin = pinForWrite(writeAllowed, resolvePin);
      if (pin === undefined) return keep(PROJECT_CHANGED);
      keep({ state: "starting" });
      let look: Look | null;
      try {
        look = await recordedLook(order, pin);
      } catch {
        return keep(failed("The record of the session could not be read."));
      }
      const device = look?.device ?? null;
      if (device === null) {
        return keep(
          failed("The record does not say which computer judged it.")
        );
      }
      const registered = await registeredRepositories(pin);
      const repository = repositoryFor(look?.repositories ?? [], registered);
      if (repository === null) {
        const why =
          "No repository of this project is known, and no session starts without one.";
        return keep(failed(why, device));
      }
      // The project may have changed meanwhile.
      if (!writeAllowed()) return keep(PROJECT_CHANGED);
      const now = await startSession(order, { device, repository }, pin);
      keep(now);
      if (now.state === "started" || now.state === "perhaps") {
        keepStarted(pin.tenant, order.decision, now, Date.now());
      }
    },
    [writeAllowed, resolvePin]
  );

  return {
    of: (decision) => looks[decision] ?? before[decision]?.look ?? null,
    start,
  };
}
