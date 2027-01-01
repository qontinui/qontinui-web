import type { Figures } from "../figures";
import {
  LAST_DAY,
  STOPS,
  cardOf,
  decide,
  type Card,
  type Choice,
  type Decision,
  type Decisions,
} from "../game";
import { copyOf, runTo, start, type TeamState } from "../rules";

/** A stop with its question, and the decisions that led to it. */
export interface Stop {
  decisions: Decisions;
  card: Card;
  /** Before the decision of the day. */
  s: TeamState;
}
export interface Game {
  decisions: Decisions;
  end: TeamState;
}

/**
 * Every game with one of the offered answers, or none, at every stop. A stop stands in the list once,
 * however many games lead through it.
 */
export function everyGame(f: Figures): { stops: Stop[]; games: Game[] } {
  const stops: Stop[] = [];
  const games: Game[] = [];
  const playOn = (s: TeamState, decisions: Decisions) => {
    for (const day of STOPS) {
      if (day < s.day || decisions.some(([on]) => on === day)) continue;
      runTo(s, day);
      if (s.finishedOn !== null) break;
      const card = cardOf(s);
      if (card.offers.length === 0) continue;
      stops.push({ decisions, card, s: copyOf(s) });
      const choices: Choice[][] = card.offers.map(({ id }) => [id]);
      if (card.kind !== "team") choices.push([]);
      for (const chosen of choices) {
        const next = copyOf(s);
        decide(next, chosen);
        playOn(next, [...decisions, [day, chosen]]);
      }
      return;
    }
    games.push({ decisions, end: runTo(s, LAST_DAY) });
  };
  playOn(start(f), []);
  return { stops, games };
}

/** "0 four | 14 take:developer | 42 -": how `games.json` names a game. */
export const keyOf = (decisions: Decisions): string =>
  decisions
    .map(([day, choices]) => `${day} ${choices.join("+") || "-"}`)
    .join(" | ");
export const decisionsOf = (key: string): Decisions =>
  key.split(" | ").map((part): Decision => {
    const [day = "", choices = "-"] = part.split(" ");
    return [
      Number(day),
      choices === "-" ? [] : (choices.split("+") as Choice[]),
    ];
  });
