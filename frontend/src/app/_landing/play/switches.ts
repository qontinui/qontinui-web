import {
  AT_NIGHT,
  HIRE,
  MOST_ALONE,
  MOST_ALONE_MONTH,
  THREE_TIMES_AS_DEAR,
  figures,
  totalDays,
  usd,
  type Assumption,
} from "./figures";
import { replay, type Decisions } from "./game";
import { costOf, inTens, sumsOf } from "./rules";

/**
 * "What if our figures are wrong?" on the last screen: nine other assumptions, each tried on the
 * visitor's own decisions. Halvorn's side stays as it is.
 */

export interface Switch {
  id: string;
  label: string;
  instead: Assumption;
}

/** Working days of a program that two developers alone can build before Halvorn's is done. */
export const SMALL_DAYS = 50;
export const SMALL_PROGRAM: Assumption = {
  size: SMALL_DAYS / totalDays(figures()),
};
const LEAVES_ON = 84;

export const SWITCHES: readonly Switch[] = [
  {
    id: "no-other-projects",
    label: "Your people have no other projects to work on",
    instead: { paidAnyway: true },
  },
  {
    id: "two-without-projects",
    label:
      "Only the first two developers have no other projects; everybody else has, the IT manager too",
    instead: { twoPaidAnyway: true },
  },
  {
    id: "small",
    label: `The program is much smaller, ${SMALL_DAYS} days of work, and your team is the same`,
    instead: SMALL_PROGRAM,
  },
  {
    id: "agent-alone",
    label: `The AI agent does nine tenths of everything from day 0, planning, checking and testing included, for ${usd(MOST_ALONE_MONTH)} a month for each developer`,
    instead: MOST_ALONE,
  },
  {
    id: "agent-dear",
    label: "The AI agent costs three times as much",
    instead: THREE_TIMES_AS_DEAR,
  },
  {
    id: "agent-at-night",
    label:
      "The AI agent also writes at night and on weekends, at the same price for each piece of work",
    instead: AT_NIGHT,
  },
  {
    id: "us-pay",
    label: "Pay and contributions as in the US instead of Germany",
    instead: { place: "us" },
  },
  {
    id: "hire",
    label: `Nobody else is free: you have to hire everybody but the first two developers, ${HIRE.startAfter} days until they start`,
    instead: HIRE,
  },
  {
    id: "notice",
    label: `A developer gives notice on day ${LEAVES_ON}`,
    instead: { resigns: LEAVES_ON },
  },
];

/** The end of a game under another assumption. */
export interface Result {
  /** Null when the program is never done. */
  day: number | null;
  cost: number;
}
/** The same decisions under another assumption. */
export function resultUnder(decisions: Decisions, instead: Assumption): Result {
  const end = replay(decisions, figures(instead));
  return {
    day: end.finishedOn,
    // Only what others are paid counts then: the sum that the bill shows for it.
    cost: instead.paidAnyway
      ? inTens(sumsOf(replay(decisions))).out
      : costOf(end),
  };
}
/** The nine rows of the last screen, for a finished game. */
export const switchResults = (
  decisions: Decisions
): Array<Switch & { result: Result }> =>
  SWITCHES.map((row) => ({
    ...row,
    result: resultUnder(decisions, row.instead),
  }));
