// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest";

import {
  DESK_NAMES,
  NEW_FINISH_DAY,
  NEW_TOTAL_COST,
  halvornOn,
  type DeskName,
} from "../film/project";
import { MOST_ALONE, figures, usd } from "./figures";
import {
  BEST,
  LAST_DAY,
  MOST_ANSWERS,
  STAYS_DAYS,
  STOPS,
  TAPPED,
  TEAMS,
  TEAM_IDS,
  betterGame,
  cardOf,
  changesAt,
  decide,
  follow,
  isWorthAStop,
  replay,
  stateAt,
  waitingInTwoWeeks,
  type BetterGame,
  type Decisions,
  type Offer,
  type TeamId,
} from "./game";
import {
  BILL_LINES,
  costOf,
  dueDay,
  isPossible,
  outlookAfter,
  outlookOf,
  partsOf,
  runTo,
  start,
  sumsOf,
  type Change,
  type Outlook,
  type TeamState,
} from "./rules";
import { everyGame, keyOf, type Game, type Stop } from "./fixtures/every-game";
import { TYPICAL } from "./fixtures/typical";
import { yourBill } from "./words";

/**
 * What makes the game a fair one, checked in every game that a visitor can play with one answer at a
 * stop. Nothing here is a sample: all games are played once, and each rule reads all of them.
 */

// Playing every game takes about ten seconds of a quiet machine, and a loaded one is many times
// slower; the rules that play all of them again get the same limit.
const LONG = 600_000;

const f = figures();
let stops: Stop[] = [];
let games: Game[] = [];
beforeAll(() => {
  ({ stops, games } = everyGame(f));
}, LONG);

const dayOf = ({ end }: Game) => end.finishedOn ?? LAST_DAY;
const isOnTime = (game: Game) => dayOf(game) <= NEW_FINISH_DAY;
const teamOf = ({ decisions }: { decisions: Decisions }) =>
  decisions[0]?.[1][0];
const startingWith = (team: TeamId) =>
  games.filter((game) => teamOf(game) === team);
const cheapest = (list: readonly Game[]) =>
  list
    .filter(isOnTime)
    .reduce((a, b) => (costOf(b.end) < costOf(a.end) ? b : a));
const share = (some: readonly unknown[], all: readonly unknown[]) => {
  expect(all.length).toBeGreaterThan(0);
  return some.length / all.length;
};
const namesOf = (list: ReadonlyArray<{ decisions: Decisions }>) =>
  list.map(({ decisions }) => keyOf(decisions));
/** The stops of one kind. */
const late = () =>
  stops.flatMap(({ card, ...stop }) =>
    card.kind === "late" ? [{ ...stop, card }] : []
  );
const onTimeStops = () => stops.filter(({ card }) => card.kind === "cheaper");
const whatOf = ({ id }: Offer) => id.split(":")[0];

const isNoWorse = (a: Outlook, b: Outlook) =>
  a.day <= b.day && a.cost <= b.cost;
const isBetter = (a: Outlook, b: Outlook) =>
  isNoWorse(a, b) && (a.day < b.day || a.cost < b.cost);
/** Everything that one decision can change at a stop: at the four desks, or with an organiser. */
const possibleAt = (s: TeamState): Change[] =>
  [
    ...DESK_NAMES.flatMap((desk) => changesAt(s, desk, { all: true })),
    "scrum:on" as const,
  ].filter((id) => isPossible(s, id));
/** What a team that is late can call help: on time after all, three days, or three percent for no more days. */
const isHelp = (to: Outlook, now: Outlook, due: number) =>
  Number.isFinite(to.day) &&
  (to.day <= due ||
    to.day <= now.day - 3 ||
    (to.day <= now.day && to.cost < now.cost * 0.97));

describe("who can win", () => {
  it("each of the three starts can be on time", () => {
    for (const team of TEAM_IDS) {
      expect(startingWith(team).filter(isOnTime).length, team).toBeGreaterThan(
        0
      );
    }
  });

  it("between 20% and 40% of all games are on time", () => {
    const onTime = share(games.filter(isOnTime), games);
    expect(onTime).toBeGreaterThanOrEqual(0.2);
    expect(onTime).toBeLessThanOrEqual(0.4);
  });

  it("any answer at every stop is not enough with two people", () => {
    const pressed = startingWith("two").filter(({ decisions }) =>
      decisions.every(([, choices]) => choices.length > 0)
    );
    expect(share(pressed.filter(isOnTime), pressed)).toBeLessThanOrEqual(0.7);
    // Whoever presses each answer as often as any other: the chance to come along each game.
    const offered = new Map(
      stops.map(({ decisions, card }) => [keyOf(decisions), card.offers.length])
    );
    const chance = ({ decisions }: Game) =>
      decisions
        .slice(1)
        .reduce(
          (all, _, i) =>
            all / (offered.get(keyOf(decisions.slice(0, i + 1))) ?? NaN),
          1
        );
    const total = (list: readonly Game[]) =>
      list.reduce((all, game) => all + chance(game), 0);
    expect(total(pressed)).toBeCloseTo(1);
    expect(total(pressed.filter(isOnTime))).toBeLessThanOrEqual(0.7);
  });

  it("the cheapest game on time starts with at most four people", () => {
    const best = cheapest(games);
    expect(["two", "four"]).toContain(teamOf(best));
    expect(keyOf(best.decisions)).toBe(keyOf(TAPPED));
    expect(usd(costOf(best.end))).toBe("$193,850");
    expect(costOf(cheapest(startingWith("six")).end)).toBeGreaterThan(
      costOf(best.end)
    );
    // With several decisions at one stop there is a cheaper one still.
    const several = replay(BEST, f);
    expect(several.finishedOn).toBeLessThanOrEqual(NEW_FINISH_DAY);
    expect(costOf(several)).toBeLessThan(costOf(best.end));
    for (const team of ["four", "six"] as const) {
      expect(keyOf(cheapest(startingWith(team)).decisions)).toContain(
        keyOf(TYPICAL[team])
      );
    }
  });

  it("no game costs less than Halvorn pays", () => {
    expect(
      namesOf(games.filter(({ end }) => costOf(end) <= NEW_TOTAL_COST))
    ).toEqual([]);
    expect(costOf(replay(BEST, f))).toBeGreaterThan(NEW_TOTAL_COST);
  });

  it(
    "with one assumption changed the team can win on day and bill",
    () => {
      const wins = (instead: Parameters<typeof figures>[0]) => {
        const other = figures(instead);
        return games.filter(({ decisions }) => {
          const end = replay(decisions, other);
          return (
            (end.finishedOn ?? LAST_DAY) <= NEW_FINISH_DAY &&
            costOf(end) < NEW_TOTAL_COST
          );
        }).length;
      };
      expect(wins({ paidAnyway: true })).toBe(159);
      expect(wins(MOST_ALONE)).toBe(1_043);
    },
    LONG
  );
});

describe("the two numbers", () => {
  it(
    "what others are paid is the whole bill of a team without other projects",
    () => {
      const without = figures({ paidAnyway: true });
      expect(
        namesOf(
          games.filter(
            ({ decisions, end }) =>
              Math.abs(costOf(replay(decisions, without)) - sumsOf(end).out) >=
              0.005
          )
        )
      ).toEqual([]);
    },
    LONG
  );

  it("where others are paid less than Halvorn's price, a day of the own people saved less than a fifth of what it costs", () => {
    const less = games.filter(({ end }) => sumsOf(end).out < NEW_TOTAL_COST);
    expect(less.length).toBeGreaterThan(0);
    expect(
      namesOf(
        less.filter(({ end }) => {
          const { out, own } = sumsOf(end);
          return NEW_TOTAL_COST - out >= own / 5;
        })
      )
    ).toEqual([]);
  });

  it("the lines add up to the bill, also as rounded on the screen", () => {
    expect(BILL_LINES).toHaveLength(17);
    const total = (rows: ReadonlyArray<{ amount: number }>) =>
      rows.reduce((all, { amount }) => all + amount, 0);
    const states = [
      ...games.map(({ end }) => end),
      ...stops.flatMap(({ s }) => (s.day > 0 ? [s] : [])),
    ];
    for (const s of states) {
      const lines = BILL_LINES.reduce((all, line) => all + s.bill[line], 0);
      const { out, own } = sumsOf(s);
      expect(out + own).toBeCloseTo(lines, 6);
      const bill = yourBill(s);
      expect(usd(total(bill))).toBe(usd(out + own));
      for (const sum of bill) {
        expect(total(sum.groups)).toBe(sum.amount);
        for (const group of sum.groups) {
          expect(total(group.lines)).toBe(group.amount);
        }
      }
    }
  });

  it("every working day is accounted for, the half days of a scrum master too", () => {
    const organised = replay(
      [
        [0, ["six"]],
        [14, ["scrum:on"]],
      ],
      f
    );
    expect(organised.bill.scrumMaster).toBeGreaterThan(0);
    for (const { time, people } of [
      organised,
      ...games.map(({ end }) => end),
    ]) {
      const there =
        time.program + time.talk + time.settling + time.agent + time.waiting;
      expect(there + time.away).toBeCloseTo(time.paid, 6);
      if (people.every(({ source }) => source === "own")) {
        expect(there).toBeCloseTo(time.own, 6);
      }
    }
  });
});

describe("the answers of a stop", () => {
  it("on at least a third of the late stops the quickest is not the cheapest", () => {
    const isSplit = ({ card: { offers } }: Stop) =>
      !offers.some((to) => offers.every((other) => isNoWorse(to, other)));
    expect(share(late().filter(isSplit), late())).toBeGreaterThanOrEqual(1 / 3);
  });

  it(
    "no single answer at another desk beats the whole card on day and bill",
    () => {
      const beaten = late().filter(({ s, card }) =>
        DESK_NAMES.filter((desk) => desk !== card.desk)
          .flatMap((desk) => changesAt(s, desk, { all: true }))
          .map((id) => outlookAfter(s, [id]))
          .some((to) => card.offers.every((offer) => isBetter(to, offer)))
      );
      expect(namesOf(beaten)).toEqual([]);
    },
    LONG
  );

  it("the first button is best on day and bill on a quarter of the stops at most", () => {
    const several = stops.filter(
      ({ card }) => card.kind !== "team" && card.offers.length > 1
    );
    const isFirstBest = ({ card: { offers } }: Stop) =>
      offers.every((other) => isNoWorse(offers[0] ?? other, other));
    expect(share(several.filter(isFirstBest), several)).toBeLessThanOrEqual(
      0.25
    );
  });

  it("a job handed to the agent never makes the bill dearer", () => {
    const jobs = stops.flatMap(({ card, decisions }) =>
      card.offers
        .filter((offer) => whatOf(offer) === "agent")
        .map(({ cost }) => ({ decisions, isDearer: cost > card.now.cost }))
    );
    expect(jobs.length).toBeGreaterThan(0);
    expect(namesOf(jobs.filter(({ isDearer }) => isDearer))).toEqual([]);
  });

  it("on at least two thirds of the stops on time there are answers of more than one kind", () => {
    const isMixed = ({ card }: Stop) =>
      new Set(card.offers.map(whatOf)).size > 1;
    expect(
      share(onTimeStops().filter(isMixed), onTimeStops())
    ).toBeGreaterThanOrEqual(2 / 3);
  });

  it("the card of a team on time always holds an answer that nothing else beats", () => {
    expect(onTimeStops().length).toBeGreaterThan(0);
    const beaten = onTimeStops().filter(({ s, card }) => {
      const possible = possibleAt(s).map((id) => outlookAfter(s, [id]));
      return card.offers.every((offer) =>
        possible.some((to) => isBetter(to, offer))
      );
    });
    expect(namesOf(beaten)).toEqual([]);
  });

  it("the larger budget for the agent is offered in at least two thirds of the games of each start", () => {
    const offering = new Set(
      stops
        .filter(({ card }) =>
          card.offers.some(({ id }) => id === "agent:build")
        )
        .map(({ decisions }) => keyOf(decisions))
    );
    const isOffered = ({ decisions }: Game) =>
      decisions.some((_, i) => offering.has(keyOf(decisions.slice(0, i))));
    for (const team of TEAM_IDS) {
      const all = startingWith(team);
      expect(share(all.filter(isOffered), all), team).toBeGreaterThanOrEqual(
        2 / 3
      );
    }
  });

  it(
    "the marked desk is the one where most work waits, or the next one with a useful answer",
    () => {
      const wrong = late().filter(({ s, card }) => {
        const waiting = waitingInTwoWeeks(s);
        const due = dueDay(s.day, f);
        const isUseful = (desk: DeskName) =>
          changesAt(s, desk).some((id) =>
            isHelp(outlookAfter(s, [id]), card.now, due)
          );
        const byWaiting = (desks: readonly DeskName[]) =>
          [...desks].sort((a, b) => waiting[b] - waiting[a]);
        const [most = "build"] = byWaiting(["build", "check", "test"]);
        const isDry =
          waiting.build < 3 && waiting.plan > 2 && waiting[most] < 6;
        const first = isDry ? "plan" : most;
        const expected =
          [first, ...byWaiting(DESK_NAMES)].find(isUseful) ?? first;
        return card.desk !== expected;
      });
      expect(namesOf(wrong)).toEqual([]);
    },
    LONG
  );

  it("none of the four desks is marked on more than half of the late stops, and each on one in twenty", () => {
    for (const desk of DESK_NAMES) {
      const marked = share(
        late().filter(({ card }) => card.desk === desk),
        late()
      );
      expect(marked, desk).toBeLessThanOrEqual(0.5);
      expect(marked, desk).toBeGreaterThanOrEqual(0.05);
    }
  });

  it("somebody can go back to other projects at some late stops, for clearly less and hardly later", () => {
    expect(STAYS_DAYS).toBe(28);
    const spares = late().flatMap(({ s, card }) =>
      card.offers
        .filter(({ spare }) => spare)
        .map((offer) => ({ s, card, offer }))
    );
    expect(spares.length).toBeGreaterThan(0);
    for (const { s, card, offer } of spares) {
      expect(offer.cost).toBeLessThanOrEqual(card.now.cost - 1_000);
      expect(offer.day).toBeLessThanOrEqual(card.now.day + 3);
      // Nothing that could be decided is better, whether it stands on the card or not.
      const better = possibleAt(s).filter((id) =>
        isBetter(outlookAfter(s, [id]), offer)
      );
      expect(better).toEqual([]);
      const parts = partsOf(offer.id);
      if (parts.what !== "less")
        throw new Error(`${offer.id} sends nobody back`);
      for (const { role, from } of s.people) {
        if (role !== parts.role || from === 0) continue;
        expect(s.day - from).toBeGreaterThanOrEqual(STAYS_DAYS);
      }
    }
  });

  it("nobody is taken from another project while a colleague with the same job is on the way back", () => {
    const swapped = stops.filter(({ s }) =>
      DESK_NAMES.flatMap((desk) => changesAt(s, desk, { all: true })).some(
        (id) => {
          const parts = partsOf(id);
          return (
            parts.what === "take" &&
            s.people.some(
              ({ role, source, until }) =>
                role === parts.role &&
                source === "own" &&
                until !== Infinity &&
                until >= s.day
            )
          );
        }
      )
    );
    expect(namesOf(swapped)).toEqual([]);
    // With several decisions at one stop it could be tried.
    const s = stateAt(TYPICAL.first, 14, f, { beforeDeciding: true });
    expect(isPossible(s, "take:tester")).toBe(true);
    decide(s, ["less:tester:own"]);
    expect(isPossible(s, "take:tester")).toBe(false);
    expect(isPossible(s, "freelance:tester")).toBe(true);
    runTo(s, 29);
    expect(isPossible(s, "take:tester")).toBe(true);
  });

  it("at most three answers beside leaving it as it is, and at most six decisions", () => {
    expect(MOST_ANSWERS).toBe(3);
    expect(Math.max(...stops.map(({ card }) => card.offers.length))).toBe(3);
    expect(Math.max(...games.map(({ decisions }) => decisions.length))).toBe(6);
  });
});

describe("what the page promises", () => {
  it("after day 14 the day and the total after a tap come true if nothing else is decided", () => {
    for (const { decisions, end } of games) {
      const [day] = decisions.at(-1) ?? [0];
      if (day < 14) continue;
      const promised = outlookOf(stateAt(decisions, day, f));
      // A forecast looks less far than a game can go.
      if (!Number.isFinite(promised.day)) {
        expect(dayOf({ decisions, end })).toBeGreaterThan(520);
        continue;
      }
      expect(promised.day).toBe(end.finishedOn);
      expect(promised.cost).toBeCloseTo(costOf(end), 6);
    }
  });

  let advised: Array<{ game: Game; better: BetterGame }> | null = null;
  const adviceOfAll = () =>
    (advised ??= games.flatMap((game) => {
      const better = betterGame(game.decisions, f);
      return better ? [{ game, better }] : [];
    }));

  it(
    "the advice of the last screen comes true in every game",
    () => {
      expect(adviceOfAll().length).toBeGreaterThan(0);
      for (const { game, better } of adviceOfAll()) {
        const end = replay(better.decisions, f);
        expect(end.finishedOn ?? LAST_DAY).toBe(better.day);
        expect(costOf(end)).toBeCloseTo(better.cost, 6);
        const isCheaper = better.cost < costOf(game.end);
        const keeps = better.day <= NEW_FINISH_DAY;
        expect(
          isOnTime(game)
            ? keeps && isCheaper
            : keeps || (better.day <= dayOf(game) && isCheaper),
          keyOf(game.decisions)
        ).toBe(true);
      }
    },
    LONG
  );

  it(
    "the page can play every game that it names",
    () => {
      const named: Decisions[] = [
        BEST,
        TAPPED,
        ...Object.values(TYPICAL),
        ...games.map(({ decisions }) => decisions),
        ...adviceOfAll().map(({ better }) => better.decisions),
      ];
      expect(
        named
          .map((decisions) => [
            keyOf(follow(decisions, f).decisions),
            keyOf(decisions),
          ])
          .filter(([played, wanted]) => played !== wanted)
      ).toEqual([]);
    },
    LONG
  );
});

describe("when the clock stops", () => {
  /** Every day on which the clock could stop in one of the games, each once. */
  const possibleStops = () => {
    const all = new Map<
      string,
      { decisions: Decisions; s: TeamState; stopped: boolean }
    >();
    for (const { decisions } of games) {
      for (const day of STOPS) {
        const before = decisions.filter(([on]) => on < day);
        const key = `${day} after ${keyOf(before)}`;
        if (all.has(key)) continue;
        const s = stateAt(before, day, f);
        if (s.finishedOn !== null) break;
        all.set(key, {
          decisions: before,
          s,
          stopped: decisions.some(([on]) => on === day),
        });
      }
    }
    return [...all.values()];
  };

  it(
    "it stops exactly on the days on which some answer is worth deciding",
    () => {
      const days = possibleStops();
      expect(days.filter(({ stopped }) => !stopped).length).toBeGreaterThan(0);
      expect(
        namesOf(
          days.filter(
            ({ s, stopped }) =>
              isWorthAStop(s) !== stopped ||
              cardOf(s).offers.length > 0 !== stopped
          )
        )
      ).toEqual([]);
    },
    LONG
  );

  it(
    "at no stop that it passes would one decision still bring a late team in on time",
    () => {
      const passed = possibleStops().filter(
        ({ s, stopped }) => !stopped && outlookOf(s).day > dueDay(s.day, f)
      );
      expect(passed.length).toBeGreaterThan(0);
      expect(
        namesOf(
          passed.filter(({ s }) =>
            DESK_NAMES.flatMap((desk) =>
              changesAt(s, desk, { all: true })
            ).some((id) => outlookAfter(s, [id]).day <= dueDay(s.day, f))
          )
        )
      ).toEqual([]);
    },
    LONG
  );

  it(
    "a team that would never be done has an answer, and every answer leads to an end",
    () => {
      // Somebody who sends people away, several at a stop: 120 games from a fixed seed.
      let seed = 7;
      const random = () =>
        (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
      let never = 0;
      for (let game = 0; game < 120; game++) {
        const s = start(f);
        decide(s, TEAMS[TEAM_IDS[game % 3] ?? "two"]);
        for (const day of STOPS.slice(1)) {
          runTo(s, day);
          if (s.finishedOn !== null) break;
          if (!Number.isFinite(outlookOf(s).day)) {
            never++;
            const days = cardOf(s).offers.map((offer) => offer.day);
            expect(days.length).toBeGreaterThan(0);
            expect(days.every(Number.isFinite)).toBe(true);
          }
          for (let away = Math.floor(random() * 4); away > 0; away--) {
            const leavers = DESK_NAMES.flatMap((desk) =>
              changesAt(s, desk, { all: true })
            ).filter((id): id is Change => id.startsWith("less"));
            if (leavers.length === 0) continue;
            const leaver = leavers[Math.floor(random() * leavers.length)];
            if (leaver) decide(s, [leaver]);
          }
        }
      }
      expect(never).toBe(284);
    },
    LONG
  );
});

it("Halvorn's bill never falls and grows by $500 a day at most", () => {
  for (let day = 1; day <= NEW_FINISH_DAY; day++) {
    const more = halvornOn(day).bill - halvornOn(day - 1).bill;
    expect(more, `day ${day}`).toBeGreaterThanOrEqual(0);
    expect(more, `day ${day}`).toBeLessThanOrEqual(500);
  }
});
