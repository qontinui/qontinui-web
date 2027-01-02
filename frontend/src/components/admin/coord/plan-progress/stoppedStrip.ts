/** The coloured line over the stopped plans, and the small text under it. */

import { PLAN_LIST_WORDS, planListHref, type PlanListId } from "./planLists";
import type { OldestStopped } from "./oldestStopped";
import {
  leftOutWords,
  readStoppedPlans,
  type StoppedSectionId,
} from "./stoppedPlans";
import type { PlansProgressAnswer } from "./types";
import { counted } from "./words";

export type StoppedReading =
  | { kind: "reading" }
  | { kind: "not_read" }
  | { kind: "read"; answer: PlansProgressAnswer }
  | { kind: "oldest"; oldest: OldestStopped };

/** Words, and between them words that lead somewhere. */
export type Sentence = readonly (
  | string
  | {
      text: string;
      href: string;
      /** Its name for a screen reader: a number alone says nothing. */
      label?: string;
    }
)[];

export interface StoppedStrip {
  level: "red" | "amber" | "neutral";
  headline: Sentence;
  detail: readonly Sentence[];
}

const to = (list: PlanListId, text: string) => ({
  text,
  href: planListHref(list),
  label: `${text}: ${PLAN_LIST_WORDS[list].title}`,
});

function needsWords(needs: number | null): Sentence {
  if (needs === null) return ["How many plans wait for you is not known. "];
  if (needs === 0) return ["No plan waits for you. "];
  return needs === 1
    ? [to("needs_you", "1 plan"), " waits for you. "]
    : [to("needs_you", `${needs} plans`), " wait for you. "];
}

function stoppedWords(stopped: number, leftOut: number): Sentence {
  if (stopped === 0)
    return [
      leftOut > 0
        ? "Whether any has stopped is not known."
        : "None has stopped.",
    ];
  const atLeast = leftOut > 0 ? ["At least "] : [];
  return stopped === 1
    ? [
        ...atLeast,
        to("stopped", "1"),
        " has stopped, and nothing is set to start it.",
      ]
    : [
        ...atLeast,
        to("stopped", `${stopped}`),
        " have stopped, and nothing is set to start them.",
      ];
}

/** How many of them may need a check and no more work. */
function finishedWords(closing: number, say: number): Sentence[] {
  const need = closing === 1 ? "needs" : "need";
  if (closing > 0 && say > 0)
    return [
      [
        `${closing + say} of them may need no more work: `,
        to("needs_closing", `${closing} only ${need} closing`),
        ", and ",
        to(
          "say_finished",
          say === 1
            ? "1 says in its own text that it is finished or replaced"
            : `${say} say in their own text that they are finished or replaced`
        ),
        ".",
      ],
    ];
  if (closing > 0)
    return [
      [to("needs_closing", `${closing} of them`), ` only ${need} closing.`],
    ];
  if (say === 0) return [];
  return [
    [
      to("say_finished", `${say} of them`),
      say === 1
        ? " says in its own text that it is finished or replaced."
        : " say in their own text that they are finished or replaced.",
    ],
  ];
}

function ofTheStopped(answer: PlansProgressAnswer): {
  total: number;
  leftOut: number;
  detail: Sentence[];
} {
  const plans = readStoppedPlans(answer);
  const { total, stillReading, missing, leftOut } = plans;
  const more: Sentence[] =
    leftOut > 0
      ? [
          [
            leftOutWords(
              leftOut,
              total > 0 ? "more plan" : "plan",
              "have stopped"
            ),
          ],
        ]
      : [];
  if (total === 0) return { total, leftOut, detail: more };
  const held = (id: StoppedSectionId) =>
    plans.sections.find((s) => s.id === id)?.rows.length ?? 0;
  const detail = finishedWords(held("needs_closing"), held("say_finished"));
  if (!plans.libraryRead)
    detail.push([
      "Plans that say they are finished or replaced could not be told apart.",
    ]);
  const atWork = plans.rows.filter((row) => row.working_now === true).length;
  if (atWork > 0) detail.push([`A session is on ${atWork} of them.`]);
  const unread = held("could_not_read");
  if (unread > 0)
    detail.push([
      "What ",
      to("could_not_read", `${unread} of them`),
      ` ${unread === 1 ? "is" : "are"} missing could not be read.`,
    ]);
  if (stillReading > 0)
    detail.push([
      `Coord is still reading how far ${stillReading} of them ${stillReading === 1 ? "is" : "are"}. This page asks again every 30 seconds.`,
    ]);
  if (missing > 0)
    detail.push([`The lists below leave out ${missing} of them.`]);
  return { total, leftOut, detail: [...detail, ...more] };
}

/** A calm line vouches for what it says, so it must rest on fresh answers. */
export function stoppedStrip(
  reading: StoppedReading,
  /** How many plans ask the operator, when a newer answer says so. */
  needs: number | null = reading.kind === "read"
    ? reading.answer.counts.needs_operator
    : null,
  /** Something on this view is old or could not be read. */
  {
    old = false,
    unread = false,
    blockedUnread = false,
    /** How many blocked plans nothing is set to start; 0 when not known. */
    blocked = 0,
  } = {}
): StoppedStrip {
  const strip = stripOf(reading, needs);
  const calm = strip.level === "neutral" && reading.kind !== "reading";
  return {
    ...strip,
    // A blocked plan is red on its own page too: nothing will move it.
    level:
      blocked > 0 && strip.level !== "red"
        ? "red"
        : calm && (old || unread || blockedUnread)
          ? "amber"
          : strip.level,
    detail: [
      ...strip.detail,
      // After what is said "of them", which means the stopped plans.
      ...(blocked > 0
        ? [
            [
              to("blocked", counted(blocked, "plan")),
              ` ${blocked === 1 ? "is" : "are"} blocked, and nothing is set to start ${blocked === 1 ? "it" : "them"}.`,
            ],
          ]
        : []),
      ...(unread ? [["A list on this page could not be read."]] : []),
      ...(blockedUnread
        ? [["Whether plans are blocked could not be read."]]
        : []),
    ],
  };
}

function stripOf(reading: StoppedReading, needs: number | null): StoppedStrip {
  // Who waits for the operator comes from an answer of its own.
  const waiting = needs !== null && needs > 0;
  switch (reading.kind) {
    case "reading":
      return {
        level: waiting ? "red" : "neutral",
        headline: [
          ...(waiting ? needsWords(needs) : []),
          "Reading which plans have stopped…",
        ],
        detail: [],
      };
    case "not_read":
      return {
        level: waiting ? "red" : "amber",
        headline: [
          ...(waiting ? needsWords(needs) : []),
          "How many plans have stopped is not known: the list could not be read.",
        ],
        detail: [],
      };
    case "oldest": {
      const { total } = reading.oldest;
      return {
        level: total > 0 ? "red" : "neutral",
        headline:
          total === 0
            ? ["No plan has stopped."]
            : total === 1
              ? ["1 plan has stopped, and nothing is set to start it."]
              : [
                  `${total} plans have stopped, and nothing is set to start them.`,
                ],
        detail: [
          [
            "How many plans wait for you is not known here. Look at ",
            { text: "Gates", href: "/admin/coord/gates" },
            " and ",
            { text: "Questions", href: "/admin/coord/questions" },
            ".",
          ],
        ],
      };
    }
    case "read": {
      const { total, leftOut, detail } = ofTheStopped(reading.answer);
      if (needs === 0 && total === 0 && leftOut === 0)
        return {
          level: "neutral",
          headline: ["No plan waits for you, and none has stopped."],
          detail,
        };
      return {
        level: (needs ?? 0) > 0 || total > 0 ? "red" : "amber",
        headline: [...needsWords(needs), ...stoppedWords(total, leftOut)],
        detail,
      };
    }
  }
}
