/** What the last look of `/next-move` at a session found, did and led to. */

import type { FlowUnchangedSession } from "@/lib/api/operations/overlordFlow";
import { atTime } from "../../_shared/atTime";

const FOUND = new Map([
  ["A", "work left"],
  ["B", "needed you"],
  ["E", "nothing left"],
  ["U", "could not be read"],
]);

/** What a look does to the session: carried out, not carried out, not recorded. */
interface Deed {
  done: string;
  notDone: string;
  notRecorded: string;
}

const MESSAGE: Deed = {
  done: ", and it told the session to go on.",
  notDone: ", but it sent no message.",
  notRecorded: ". Whether it sent a message is not recorded.",
};

const DEEDS = new Map<string, Deed>([
  ["nudge", MESSAGE],
  ["redirect", MESSAGE],
  ["gate-register-nudge", MESSAGE],
  [
    "finish+close",
    {
      done: ", and it marked the session finished.",
      notDone: ", but it did not mark the session finished.",
      notRecorded: ". Whether it marked the session finished is not recorded.",
    },
  ],
]);

const FOLLOWED = new Map([
  ["resumed", " The session went on."],
  ["did_work", " The session went on."],
  ["no_change", " Nothing changed after it."],
  ["queued", " The message is not delivered yet."],
  ["closed", " The session was closed."],
  ["reopened", " The session was opened again."],
]);

/**
 * Null when there is nothing to say: coord did not send the field, or the tab
 * has no known session, which the row says already.
 */
export function lastLookWords(
  row: FlowUnchangedSession,
  now: number
): string | null {
  const last = row.last_intervention;
  if (last === undefined || !row.claude_session_id) return null;
  if (last === null) {
    return "No look by /next-move is recorded for this session.";
  }
  const when = `Last look by /next-move ${atTime(last.observed_at, now)}`;
  const found = FOUND.get(last.stop_class);
  if (found === undefined) return `${when}.`;
  const deed = DEEDS.get(last.verb);
  // In shadow mode it only writes down what it would have done.
  const executed = last.mode === "shadow" ? false : last.executed;
  const did = !deed
    ? "."
    : executed === null
      ? deed.notRecorded
      : executed
        ? deed.done
        : deed.notDone;
  return `${when}: ${found}${did}${FOLLOWED.get(last.outcome ?? "") ?? ""}`;
}
