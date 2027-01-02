/** What coord would tell a new session of a group, in plain sentences. */

import { kindWords } from "@/components/admin/coord/plan-progress/conditionWords";
import { phaseWords } from "@/components/admin/coord/plan-progress/phaseLabels";
import {
  afterWhen,
  repoName,
  reasonWords,
  withoutMarks,
} from "@/components/admin/coord/plan-progress/words";
import type {
  SubprojectDetailResponse,
  SubprojectNextStep,
} from "@/lib/api/operations/coordSubprojects";
import { partReadWords, wasRead } from "./groupMembers";
import {
  LOST_START,
  linksOf,
  reasonAlone,
  type ReasonLink,
} from "./groupReasons";

export interface NextStep {
  /** What the step comes from, or what it asks for. */
  kind: string;
  words: string;
  links: ReasonLink[];
  /** Coord's own text, where the words are not the same. */
  raw: string | null;
}

export interface NextSteps {
  /** Null when coord did not send them. */
  steps: NextStep[] | null;
  /** Coord makes them from the gates and the plans, and could not read all. */
  mayMiss: boolean;
}

/** What stands in place of an empty list. */
export const noStepsWords = ({ mayMiss }: NextSteps): string =>
  mayMiss
    ? "None is known. Not everything they come from could be read."
    : "Coord has none.";

const COMES_FROM: Readonly<Record<string, string | undefined>> = {
  note: "From the note",
  gate: "From a gate",
  unit_phase: "From a plan",
  remedy: "To get it going",
};

const ASKS_FOR: Readonly<Record<string, string | undefined>> = {
  spawn_to_adopt_pr: "Start a session that takes over the pull request",
  spawn_to_resume_unit: "Start a session that goes on with the plan",
  rearm_gate: "Set the gate again",
  answer_question: "Answer the question",
};

const named = (
  words: Readonly<Record<string, string | undefined>>,
  key: string
) => (Object.hasOwn(words, key) ? words[key] : undefined);

const GATE_STEP = /^when (.+) → (.+)$/;
const LANDS = /^(\S+)#(\d+) lands$/;
const HOLDS = /^its (\w+) condition holds$/;

function gateWords(
  step: SubprojectNextStep,
  detail: SubprojectDetailResponse
): string | null {
  const [, when = "", then = ""] = GATE_STEP.exec(step.text) ?? [];
  if (when === "") return null;
  const id = step.refs.find((r) => r.type === "gate")?.id;
  const gate = detail.gates?.find((g) => g.gate_id === id);
  const [, repo, number] = LANDS.exec(when) ?? [];
  const kind = gate?.predicate_kind ?? HOLDS.exec(when)?.[1];
  const until =
    repo && number
      ? `#${number} in ${repoName(repo)} lands`
      : kind
        ? afterWhen(kindWords(kind).line)
        : "something has happened";
  const lost = named(LOST_START, gate?.continuation_state ?? "");
  const follows = then.startsWith("nothing runs")
    ? "Nothing starts by itself after it."
    : lost
      ? "The session that should follow will not start."
      : "A session is set to start after it.";
  return `Waits until ${until}. ${follows}`;
}

const PHASES_LEFT = /^unit \S+: phases ([\d, ]+) remain$/;
const PHASES_UNKNOWN = /^unit \S+: remaining phases unknown$/;

function planWords(step: SubprojectNextStep, name: string): string | null {
  const phases = PHASES_LEFT.exec(step.text)?.[1];
  if (phases)
    return `Nothing confirms ${phaseWords(phases.split(", "))} of ${name} yet.`;
  return PHASES_UNKNOWN.test(step.text)
    ? `Which phases of ${name} are left is not known.`
    : null;
}

function wordsOf(
  step: SubprojectNextStep,
  links: readonly ReasonLink[],
  detail: SubprojectDetailResponse
): string | null {
  switch (step.source) {
    case "gate":
      return gateWords(step, detail);
    case "unit_phase":
      return planWords(step, links[0] ? `“${links[0].words}”` : "its plan");
    case "remedy": {
      // Coord repeats the reason that it gives for the whole group.
      const reason = detail.verdict?.reasons?.find(
        (r) => r.summary === step.text
      );
      return reason ? reasonAlone(reason, detail) : null;
    }
    default:
      return null;
  }
}

/** All of it is JSON: nothing that a person reads. */
const FOR_PROGRAMS = /^\s*[{[]["'{[\s\d]/;

export function nextStepsOf(detail: SubprojectDetailResponse): NextSteps {
  return {
    mayMiss:
      !wasRead(detail, "gates") ||
      !wasRead(detail, "work_units") ||
      partReadWords(detail) !== null,
    steps: !Array.isArray(detail.next_steps)
      ? null
      : detail.next_steps.map((step) => {
          const links = linksOf(step.refs, detail).filter(
            (l, i, all) => all.findIndex((o) => o.href === l.href) === i
          );
          const words = wordsOf(step, links, detail);
          const plain = reasonWords(step.text);
          return {
            kind:
              named(ASKS_FOR, step.remedy_kind ?? "") ??
              named(COMES_FROM, step.source) ??
              "From coord",
            words:
              words ??
              (FOR_PROGRAMS.test(plain)
                ? "Coord's note on it has no plain words."
                : plain),
            links,
            raw:
              words === null && plain === withoutMarks(step.text)
                ? FOR_PROGRAMS.test(plain)
                  ? step.text
                  : null
                : step.text,
          };
        }),
  };
}
