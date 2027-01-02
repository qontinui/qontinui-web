/** A new look at a session: why, and where it starts. */

import { buildSpawnRequestBody } from "@/components/admin/coord/spawnModel";
import { extractCoordRefusal } from "@/components/admin/coord/spawnPlacement";
import type { WrongFinish } from "@/lib/api/operations/overlordActivity";
import { spawnFailure, type SpawnFailure } from "../_rules/_lib/requestPrompt";
import { COMMENTS_DOCUMENT, type Entry } from "../_rules/_lib/ruleModel";
import { standingVerdict, type Line } from "./lists";

/** What the run is told when you said that a finish was wrong. */
function becauseYouSaid(right: "A" | "B", comment: Entry | null): string {
  const said =
    right === "B"
      ? "The operator says that this session needed a decision from them."
      : "The operator says that this session still had work to do.";
  return comment === null
    ? said
    : `${said} Read their comment \`${comment.id}\` in policy/${COMMENTS_DOCUMENT} first.`;
}

/** What the run is told when the daily check found the finish wrong. */
function becauseFoundWrong(missed: string | null): string {
  const says = missed ? ` It says: ${missed}` : "";
  return `The daily check found that this session still had work to do.${says}`;
}

const IT_MAY_WAIT =
  "An earlier look said that this session needs the operator. Find out whether it still does.";

/** The answer that you say was right in place of a finish; null: you blame none. */
function saidInstead(line: Line, comment: Entry | null): "A" | "B" | null {
  if (comment?.kind === "work-left") return "A";
  if (comment?.kind === "needs-operator") return "B";
  const verdict = standingVerdict(line);
  if (!verdict?.false_finish) return null;
  return verdict.right_answer === "B" ? "B" : "A";
}

/**
 * Why the session is worth a new look, in one sentence for the run that looks.
 * Null: nobody doubts the decision. Your word counts more than the daily check.
 */
export function reasonToLook(
  line: Line,
  /** Your comment on the decision. */
  comment: Entry | null
): string | null {
  if (line.group === "may_need_you") {
    return standingVerdict(line) === null ? IT_MAY_WAIT : null;
  }
  if (line.finish !== "done") return null;
  const instead = saidInstead(line, comment);
  if (instead !== null) return becauseYouSaid(instead, comment);
  return line.check?.wrong && standingVerdict(line) === null
    ? becauseFoundWrong(line.check.missed)
    : null;
}

/** The same for a finish in the list of the wrong ones. */
export function reasonToCheck(
  finish: WrongFinish,
  comment: Entry | null
): string | null {
  const { found_by, right_answer, said_right, looked_again_at } = finish;
  if (said_right || looked_again_at !== null) return null;
  return right_answer !== null || found_by === "operator"
    ? becauseYouSaid(right_answer ?? "A", comment)
    : becauseFoundWrong(finish.missed);
}

/** The order for a new look. */
export interface LookAgain {
  /** The decision in doubt: its record says where the session was judged. */
  decision: string;
  session: string;
  /** Why, in one sentence for the run that looks. */
  because: string;
}

/** What to type into any session to start the look by hand. */
export function lookAgainPrompt({ session, because }: LookAgain): string {
  return `/next-move ${session}\n\n${because}`;
}

/** Where the look runs. */
export interface Place {
  /** The computer that judged the session: its transcript is there. */
  device: string;
  /** Coord starts no session without one. */
  repository: string;
}

/**
 * What a record names is often only a folder. It counts when the project knows a
 * repository of this name; otherwise any repository of the project will do.
 */
export function repositoryFor(
  recorded: readonly string[],
  /** Of this project; empty when there are none, or when they could not be read. */
  registered: readonly string[]
): string | null {
  for (const name of recorded) {
    const known = registered.find(
      (slug) => slug === name || slug.endsWith(`/${name}`)
    );
    if (known) return known;
  }
  return registered[0] ?? recorded[0] ?? null;
}

export function lookAgainBody(
  order: LookAgain,
  { device, repository }: Place
): Record<string, unknown> {
  return buildSpawnRequestBody({
    deviceId: device,
    repos: [repository],
    intent: `Look again at session ${order.session}`,
    initialPrompt: lookAgainPrompt(order),
  });
}

const REFUSALS: Record<string, string> = {
  repo_not_registered:
    "This project does not know the repository the session worked in.",
  role_closes_agent_lane:
    "The computer that judged it is set up to take no sessions.",
  device_not_found_in_tenant:
    "The computer that judged it does not belong to this project any more.",
};

/** Why no new look was started, where one computer was asked for by name. */
export function lookAgainFailure(status: number, text: string): SpawnFailure {
  const said = extractCoordRefusal(text);
  if (said?.error === "pin_ineligible") {
    const why =
      said.reason === "offline"
        ? "The computer that judged it is switched off."
        : "The computer that judged it cannot take it now.";
    return { unknown: false, why };
  }
  const why = REFUSALS[String(said?.error)];
  return why ? { unknown: false, why } : spawnFailure(status, text);
}
