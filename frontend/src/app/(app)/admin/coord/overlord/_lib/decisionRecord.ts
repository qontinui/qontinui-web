/**
 * The full record of the overlord's looks at one session, as coord's ledger holds
 * it. The page reads it when a line is opened. An answer that does not have the
 * form of the ledger is an error, never a session without looks.
 */

import type {
  ActivityAnswer,
  ActivitySession,
  FollowUpResult,
} from "@/lib/api/operations/overlordActivity";
import {
  listOverlordInterventions,
  type OverlordInterventionsQuery,
} from "@/lib/api/operations/overlordInterventions";
import type { ProjectPin } from "@/services/http-client";
import { isObj, str } from "../flow/_lib/overlordFlowStatus";
import { followUpResult, itemsOf, type RecordedItem } from "./recordedItems";
import {
  decidedByOf,
  isHandedOn,
  notFinishedOf,
  notesOf,
  ownNoteOf,
  repositoriesOf,
  type DecidedBy,
} from "./recordedEvidence";
import { fieldsOf, firstText, listOf, type Fields } from "./recordFields";
import { timeOf } from "./words";

/** One look at the session. */
export interface Look {
  /** The decision, as the verdict route and the ledger name it. */
  id: string;
  /** When it looked. The daily check puts its own time on the row it adds. */
  at: string | null;
  answer: ActivityAnswer | null;
  /** What became of marking the session finished; null: it was not tried. */
  finish: "done" | "already" | "not_marked" | null;
  /** Why it was not marked, as the run wrote it down. */
  notFinished: string | null;
  /** What became of it; null: the look was no follow-up. */
  followUp: FollowUpResult | null;
  /** It told the session to go on. */
  told: boolean;
  /** Its message in full, or a note of the run on where the message is. */
  message: string | null;
  /** It was in the session itself and did the work there, without a message. */
  wentOn: boolean;
  /** Why, in one plain sentence. */
  reason: string | null;
  /** The run's own note on it, written for other runs. */
  note: string | null;
  items: RecordedItem[];
  /** What it did in the session itself. */
  deeds: RecordedItem[];
  /** The notes in which open work is written down, by their ids or the start of these. */
  notes: string[];
  /** Null: the run did not write down which rules and comments decided. */
  decidedBy: DecidedBy | null;
  /** The version of the rules that it followed. */
  rulesVersion: number | null;
  /** The id of the computer that looked. */
  device: string | null;
  /** Where the session worked; the repositories of its pull requests first. */
  repositories: string[];
  /**
   * "Wrong" is then a verdict on a finish, not only on the answer. True also when
   * the finish may stand in the oldest rows, which coord no longer sends.
   */
  judgesFinish: boolean;
}

function isCarriedOut(row: Fields): boolean {
  const executed = row.executed ?? fieldsOf(row.evidence).executed;
  return executed === true || executed === "true";
}

/** Coord counts finishes by the same test (`overlord_false_finish_metrics.rs`). */
function isFinish(row: Fields): boolean {
  return (
    row.stop_class === "E" &&
    row.verb === "finish+close" &&
    row.mode === "live" &&
    isCarriedOut(row)
  );
}

function answerOf(row: Fields): ActivityAnswer | null {
  const answer = row.mapped_class;
  return answer === "A" || answer === "B" || answer === "E" || answer === "U"
    ? answer
    : null;
}

/**
 * The computer that judged the session. Later rows can come from another one, or
 * from this page; an older coord names it only on the first row.
 */
function deviceOf(row: Fields): string | null {
  const first = fieldsOf(listOf(row.history)[0] ?? row);
  return (
    str(row.judged_by_device_id) ??
    (row.history_truncated === true ? null : str(first.recorded_by_device_id))
  );
}

const TELLS_TO_GO_ON = ["nudge", "redirect", "gate-register-nudge"];

/** Where a few runs named one thing that was to do, and made no list. */
const NAMED_WORK = ["owed_item", "owed_work", "owed"];

const MARKED_BEFORE = /^(?:already-finished|finish-already-declared)/i;

function finishOf(row: Fields): Look["finish"] {
  if (row.verb !== "finish+close") return null;
  if (isCarriedOut(row)) return "done";
  const bound = str(fieldsOf(row.evidence).bound) ?? "";
  return MARKED_BEFORE.test(bound) ? "already" : "not_marked";
}

function isFollowUp(evidence: Fields): boolean {
  const blocker =
    fieldsOf(evidence.regrade_of).blocker_key ?? evidence.blocker_key;
  return str(blocker)?.startsWith("obligation-") ?? false;
}

function lookOf(value: unknown): Look | null {
  const row = fieldsOf(value);
  const id = str(row.intervention_id);
  if (!id || typeof row.verb !== "string") return null;
  const evidence = fieldsOf(row.evidence);
  const answer = answerOf(row);
  const listed = itemsOf(evidence.owed_items);
  const deeds = itemsOf(evidence.self_action);
  const rulesVersion = fieldsOf(evidence.rules_read).rules;
  const checked = fieldsOf(evidence.audit);
  const goOn = TELLS_TO_GO_ON.includes(row.verb) && isCarriedOut(row);
  const inside = evidence.door === "self";
  const finish = finishOf(row);
  return {
    id,
    at: str(checked.finish_observed_at) ?? str(row.observed_at),
    answer,
    finish,
    notFinished: finish === "not_marked" ? notFinishedOf(evidence) : null,
    followUp: isFollowUp(evidence)
      ? followUpResult(
          answer,
          listed.length > 0 ? listed : deeds,
          isHandedOn(evidence)
        )
      : null,
    told: goOn && !inside && deeds.length === 0,
    message: str(evidence.drafted_text),
    wentOn: deeds.length > 0 && (inside || goOn),
    reason: firstText(evidence, ["plain_reason"]),
    note: ownNoteOf(evidence),
    items:
      listed.length > 0 ? listed : itemsOf(firstText(evidence, NAMED_WORK)),
    deeds,
    notes: notesOf(evidence),
    decidedBy: decidedByOf(evidence.decided_by),
    rulesVersion: typeof rulesVersion === "number" ? rulesVersion : null,
    device: deviceOf(row),
    repositories: repositoriesOf(evidence),
    judgesFinish:
      [row, ...listOf(row.history).map(fieldsOf)].some(isFinish) ||
      (row.history_truncated === true && row.stop_class === "E"),
  };
}

/** The looks at a session, newest first; null when this is not coord's answer. */
export function looksOf(body: unknown): Look[] | null {
  if (!isObj(body) || !Array.isArray(body.interventions)) return null;
  const looks = body.interventions.map(lookOf);
  if (!looks.every((look) => look !== null)) return null;
  const time = (look: Look) => timeOf(look.at) ?? 0;
  return looks.sort((a, b) => time(b) - time(a));
}

/** The one id by which coord finds a session; null when the record names none. */
export function sessionQuery(
  session: ActivitySession
): Pick<
  OverlordInterventionsQuery,
  "claude_code_session_id" | "session_id"
> | null {
  if (session.id) return { claude_code_session_id: session.id };
  return session.coord_id ? { session_id: session.coord_id } : null;
}

const MOST_LOOKS = 50;

/** Every look at the session, newest first. Throws when they cannot be read. */
export async function readLooks(
  session: ActivitySession,
  pin: ProjectPin
): Promise<Look[]> {
  const query = sessionQuery(session);
  if (query === null) return [];
  const looks = looksOf(
    await listOverlordInterventions({ ...query, limit: MOST_LOOKS }, pin)
  );
  if (looks === null) throw new Error("The answer has an unknown form.");
  return looks;
}
