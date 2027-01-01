import { FINISH_DAY, NEW_FINISH_DAY, halvornOn } from "../../film/project";
import { VERSION, figures } from "../figures";
import { STOPS, replay, stateAt, type Decisions } from "../game";
import {
  BILL_LINES,
  costOf,
  ownDaysOf,
  partShares,
  shareDone,
  sumsOf,
  type BillLine,
  type TeamState,
} from "../rules";
import { answerText, requestText, standingText, whyText } from "../words";
import { everyGame, keyOf, type Stop } from "./every-game";
import { TYPICAL } from "./typical";

/** The four numbers of a team on a day; money to the cent. */
export interface FourNumbers {
  day: number;
  bill: number;
  out: number;
  days: number;
}
export interface GameInFull extends FourNumbers {
  lines: Record<BillLine, number>;
  /** Every stop before the decision of the day. */
  at: Array<FourNumbers & { done: number; parts: number[] }>;
}
/** What `games.json` holds. */
export interface GamesRecord {
  note: string;
  version: number;
  halvorn: Record<string, number>;
  inFull: Record<string, GameInFull>;
  longest: string[];
  games: Record<string, [day: number, bill: number, out: number, days: number]>;
}

const cents = (amount: number) => Math.round(amount * 100) / 100;
const shortened = (share: number) => Number(share.toFixed(6));

export const numbersOf = (s: TeamState): FourNumbers => ({
  day: s.finishedOn ?? s.day,
  bill: cents(costOf(s)),
  out: cents(sumsOf(s).out),
  days: ownDaysOf(s),
});
export function inFull(decisions: Decisions): GameInFull {
  const end = replay(decisions);
  return {
    ...numbersOf(end),
    lines: Object.fromEntries(
      BILL_LINES.map((line) => [line, cents(end.bill[line])])
    ) as GameInFull["lines"],
    at: STOPS.filter(
      (day) => day > 0 && day < (end.finishedOn ?? Infinity)
    ).map((day) => {
      const s = stateAt(decisions, day, end.f, { beforeDeciding: true });
      return {
        ...numbersOf(s),
        done: shortened(shareDone(s)),
        parts: partShares(s).map(shortened),
      };
    }),
  };
}

/** How much a phone has to show at a stop before the last answer ends. */
function textLength({ s, card }: Stop): number {
  const mark = card.kind === "late" ? card.desk : null;
  const request = s.day === s.f.askDay ? Object.values(requestText(s)) : [];
  return [
    ...request,
    standingText(card.now, s),
    whyText(s, card),
    ...card.offers.flatMap(({ id, spare }) =>
      Object.values(answerText(s, id, { mark, spare }))
    ),
  ].join(" ").length;
}

/** Plays everything that `games.json` records. */
export function recordGames(): GamesRecord {
  const { stops, games } = everyGame(figures());
  const halvornDays = [...STOPS.slice(1), FINISH_DAY, NEW_FINISH_DAY];
  return {
    note: "Written by write-games.ts. Do not edit by hand. games: [last day, bill, paid to others, days of the own people]. longest: the stops with the most text",
    version: VERSION,
    halvorn: Object.fromEntries(
      halvornDays.map((day) => [day, halvornOn(day).bill])
    ),
    inFull: Object.fromEntries(
      Object.values(TYPICAL).map((decisions) => [
        keyOf(decisions),
        inFull(decisions),
      ])
    ),
    longest: stops
      .filter(({ s }) => s.day > 0)
      .map((stop) => ({
        length: textLength(stop),
        name: `${keyOf(stop.decisions)} | ${stop.s.day}`,
      }))
      .sort((a, b) => b.length - a.length)
      .slice(0, 8)
      .map(({ name }) => name),
    games: Object.fromEntries(
      games.map(({ decisions, end }) => {
        const { day, bill, out, days } = numbersOf(end);
        return [keyOf(decisions), [day, bill, out, days]];
      })
    ),
  };
}
