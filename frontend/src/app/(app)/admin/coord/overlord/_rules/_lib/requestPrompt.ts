/**
 * "Ask for a change" on a rule that a program carries out: the session that
 * changes the program and then the rule, and why none could be started. Pure.
 */

import { buildSpawnRequestBody } from "@/components/admin/coord/spawnModel";
import { extractCoordRefusal } from "@/components/admin/coord/spawnPlacement";
import { isOutcomeUnknownStatus } from "@/components/admin/coord/writeOutcome";
import { messageFromErrorBody } from "@/lib/errors/backend-error-message";
import { ruleHref } from "../../_shared/links";
import { HOLDERS, RULES_DOCUMENT } from "./ruleModel";
import type { Entry, Holder } from "./ruleModel";

const REPOSITORIES: Record<Holder, string> = {
  runner: "qontinui/qontinui-runner",
  coord: "qontinui/qontinui-coord",
  script: "qontinui/qontinui-claude-config",
};

const RULES_SCRIPT = "qontinui-claude-config/scripts/overlord-rules.py";

/** A rule that names no program is carried out by the commands and their scripts. */
function holdersOf(rule: Entry): Holder[] {
  return rule.heldBy.length > 0 ? rule.heldBy : ["script"];
}

function ruleText(rule: Entry): string {
  return [
    rule.title,
    rule.when && `When: ${rule.when}`,
    rule.then && `Then: ${rule.then}`,
    ...rule.except.map((e) => `Except: ${e}`),
    rule.why && `Why: ${rule.why}`,
    rule.builtIn && `Built in: ${rule.builtIn}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** What the session is told. Agents read it, so it is written for them. */
export function requestPrompt(
  rule: Entry,
  wanted: string,
  reason: string
): string {
  const carriedOutBy = holdersOf(rule)
    .map((holder) => `${HOLDERS[holder]} (${REPOSITORIES[holder]})`)
    .join(" and ");
  return `The operator wants to change a rule of the overlord, and asked for it on the page ${ruleHref(rule.id)}. A program carries this rule out, so a new text alone changes nothing. Change the program first and the rule after it.

Rule: \`${rule.id}\` in policy/${RULES_DOCUMENT}
Carried out by: ${carriedOutBy}

How the rule reads today:
${ruleText(rule)}

What the operator wants:
${[wanted, reason && `Why: ${reason}`].filter(Boolean).join("\n\n")}

What to do:
1. Find the code that carries the rule out. Change it so that it does what the operator wants, with a test that fails without the change.
2. Land the change, as the policies of this project say. Until then the rule keeps its text, because it must say what the program really does.
3. Once the change has landed, bring the rule up to date. \`python3 ${RULES_SCRIPT} show ${rule.id}\` prints it. Save all of it, the first line too, write the new text, and store it with \`python3 ${RULES_SCRIPT} write --file <file> --request --reason "<what the program does now, and the pull request>"\`.

If the program does this already, only bring the rule up to date. If the change would break a limit that no rule can change (the text before the first rule names them), change nothing and say which limit in your last message: the operator opens this session from the rule.`;
}

/** The body of the spawn request. Coord chooses the computer. */
export function requestSpawnBody(
  rule: Entry,
  wanted: string,
  reason: string
): Record<string, unknown> {
  return buildSpawnRequestBody({
    deviceId: "",
    repos: holdersOf(rule).map((holder) => REPOSITORIES[holder]),
    intent: `Change what the overlord's rule ${rule.id} does`,
    initialPrompt: requestPrompt(rule, wanted, reason),
  });
}

/** Coord's refusals in plain words, by its `outcome` or else its `error`. */
const REFUSALS: Record<string, string> = {
  no_capable_device: "No computer is on that could take it.",
  all_capable_offline: "The computers that could take it are switched off.",
  all_capable_drained: "The computers that could take it take no new work now.",
  all_capable_role_closed:
    "The computers that could take it are set up to take no sessions.",
  all_capable_at_capacity:
    "The computers that could take it are busy with other sessions.",
  no_eligible_device: "No computer could take it.",
  device_drained: "The computer that was chosen takes no new work now.",
  drain_unreadable:
    "It is not known which computers take new work, so no session starts now.",
  allocation_refused:
    "The computer that was chosen has no room for another working copy.",
  repo_not_registered: "The code of this program is not part of this project.",
  spawn_vetoed: "Starting sessions from a page is switched off.",
};

export interface SpawnFailure {
  /** The request may have arrived all the same: a session may be running. */
  unknown: boolean;
  /** One plain sentence. */
  why: string;
}

/** What a refused spawn means to the person who asked. */
export function spawnFailure(status: number, text: string): SpawnFailure {
  const said = extractCoordRefusal(text);
  const known =
    REFUSALS[String(said?.outcome)] ?? REFUSALS[String(said?.error)];
  if (known) return { unknown: false, why: known };
  if (status < 500) {
    const why =
      status === 403
        ? "Only an administrator can start a session."
        : `The server refused it: ${messageFromErrorBody(text, status)}`;
    return { unknown: false, why };
  }
  const detail = said?.message ?? said?.detail;
  return isOutcomeUnknownStatus(status, String(detail))
    ? { unknown: true, why: "No clear answer came back." }
    : { unknown: false, why: "The request did not arrive." };
}
