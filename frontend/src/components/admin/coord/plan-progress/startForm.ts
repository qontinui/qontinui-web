/**
 * What the form "Start a session" opens with when it is opened from a plan's
 * page: what to do, the plan, how it stands, and the phases that nothing
 * confirms. The operator reads and changes the text in the form; nothing is
 * sent before its button is pressed.
 */

import {
  planInstructions,
  startInstructions,
} from "@/components/admin/coord/spawnModel";
import { phaseWords } from "./phaseLabels";
import type { PhaseLine } from "./phaseState";
import { stateWords } from "./planState";
import type { PlanProgress } from "./readPlanProgress";
import { valueOf } from "./types";
import { repoName, shortened } from "./words";

const CHECK =
  "Check whether this plan is finished. If it is, record the proof and close it. If something is missing, say what, and set the plan going again.";

/** A plan can name very many phases. The session reads the plan anyway. */
const MOST_PHASES = 20;
const LONGEST_NAME = 120;

/** A time that means the same to the operator and to a session elsewhere. */
function utcWords(ms: number): string {
  const day = new Date(ms).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return `${day} at ${new Date(ms).toISOString().slice(11, 16)} UTC`;
}

function foundWords({ state, reason }: PhaseLine): string {
  if (state === "needs_you") return "waits for the operator";
  if (state === "waiting") return `waits for this: ${reason}`;
  if (state === "worked_on") return `worked on ${reason}`;
  return reason ?? "nothing is recorded for it";
}

function phasesLeft({ lines, confirmed }: PlanProgress["phases"]): string[] {
  if (confirmed === null)
    return ["Which of its phases are confirmed could not be read."];
  const left = lines.filter((l) => l.state !== "confirmed");
  if (left.length === 0) return [];
  const more = left.length - MOST_PHASES;
  return [
    "Nothing confirms these phases. They may still be done:",
    ...left.slice(0, MOST_PHASES).map((l) => {
      const name = l.name ? `: ${shortened(l.name, LONGEST_NAME)}` : "";
      return `- ${`Phase ${l.number}`.trim()} (${foundWords(l)})${name}`;
    }),
    ...(more > 0 ? [`- and ${more} more`] : []),
  ];
}

const MOST_WAITS = 10;

/** Each open wait with the phases it is for. */
function waitsLeft(waits: PlanProgress["waits"]): string[] {
  const reading = valueOf(waits);
  const open = (reading?.waits ?? []).filter((w) => w.impossible === null);
  const more = open.length - MOST_WAITS;
  return [
    ...open.slice(0, MOST_WAITS).map(({ line, phases }) => {
      const named = phaseWords(phases);
      return `- ${line}${named ? ` (for ${named})` : ""}`;
    }),
    ...(more > 0 ? [`- and ${more} more`] : []),
    ...(open.length > 0 && reading?.complete === false
      ? ["- and maybe more: not all of it could be read"]
      : []),
  ];
}

/** The sentences hold times of this browser; the session is elsewhere. */
const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function startText(
  plan: { slug: string; status: string | null | undefined; now: number },
  { title, state, phases, waits }: PlanProgress
): string {
  const named = {
    slug: plan.slug,
    title: title === plan.slug ? null : title,
    status: plan.status,
  };
  const left = phasesLeft(phases);
  const open = waitsLeft(waits);
  return [
    state.action === "check_and_close"
      ? planInstructions({ ...named, opening: CHECK })
      : startInstructions(named),
    "",
    `What was known about it on ${utcWords(plan.now)} (times below are those of ${here()}):`,
    [stateWords(state), ...state.detail].join(" "),
    ...(open.length > 0 ? ["", "It waits until:", ...open] : []),
    ...(left.length > 0 ? ["", ...left] : []),
  ].join("\n");
}

/** The repositories that a plan names, without their owner. */
export function reposNamedBy(metadata: unknown): string[] {
  const { repos, repo } = (metadata ?? {}) as Record<string, unknown>;
  const names = [...(Array.isArray(repos) ? repos : []), repo].flatMap((r) =>
    typeof r === "string" && r.trim() !== "" ? [repoName(r.trim())] : []
  );
  return [...new Set(names)];
}
