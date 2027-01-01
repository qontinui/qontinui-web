/**
 * agentHandover — the text "copy for agent" puts on the clipboard, on
 * `/admin/coord/prs` and `/admin/coord/pipeline` alike. Everything said about a
 * pull request is read from its row, so both pages say the same about it.
 */

import { redactSecrets } from "./mergeTypes";
import { actionLabel, ownerReading, parseNextStep } from "./nextStepStatus";
import {
  alsoWords,
  landingOf,
  landingProblemLabel,
  landingReason,
  landingSummary,
  type LandingInput,
} from "./prLanding";

/** One change of the list, in words. */
export interface HandoverItem {
  /** A link, or what the change is called when it has no pull request. */
  name: string;
  status: string;
  reason?: string | null;
  failingChecks?: readonly string[];
  /** The session coord names as the one that has it. */
  ownerSession?: string | null;
}

export function handoverItemOf(
  pr: LandingInput & { repo: string; pr_number: number }
): HandoverItem {
  const landing = landingOf(pr);
  const step = parseNextStep(pr.next_step);
  const owner = step ? ownerReading(step) : null;
  const label = step
    ? actionLabel(step.action)
    : landing.problem !== null
      ? landingProblemLabel(landing.problem, pr)
      : (pr.merge_status ?? "unknown").replace(/-/g, " ");
  return {
    name: `https://github.com/${pr.repo}/pull/${pr.pr_number}`,
    status: [label, alsoWords(landing)].filter(Boolean).join(", "),
    reason:
      landing.problem !== null
        ? landingReason(landing.problem, pr)
        : (step?.summary ?? landingSummary(pr)),
    failingChecks: pr.failing_contexts,
    ownerSession: owner?.state === "held" ? owner.owner.session_id : null,
  };
}

function handoverLine(item: HandoverItem): string {
  const failing = item.failingChecks ?? [];
  return [
    `- ${item.name} (${item.status}${item.reason ? `: ${redactSecrets(item.reason)}` : ""})`,
    failing.length > 0 ? `; failing checks: ${failing.join(", ")}` : "",
    item.ownerSession ? `; session ${item.ownerSession} works on it` : "",
  ].join("");
}

/** The listed changes as a task an agent can start on. */
export function handoverText(items: readonly HandoverItem[]): string {
  return [
    `${items.length === 1 ? "This change does" : `These ${items.length} changes do`} not land without somebody's work. Before you start on one, check that no other session already works on it, and read its current state: the reasons below were true when this was copied. Then bring it into its base branch, or close it and say why.`,
    "",
    ...items.map(handoverLine),
  ].join("\n");
}
