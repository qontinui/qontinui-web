import { DESK_NAMES, NEW_FINISH_DAY, type DeskName } from "../film/project";
import { figures, type Figures, type Role } from "./figures";
import { Kept } from "./kept";
import {
  HOME,
  canDoMore,
  change,
  copyOf,
  costOf,
  dueDay,
  isPossible,
  isStaying,
  keepByState,
  lookAhead,
  outlookAfter,
  outlookOf,
  runTo,
  start,
  teamOn,
  tick,
  waitingAt,
  type Change,
  type Outlook,
  type TeamState,
} from "./rules";

/**
 * The game around the rules: when the clock stops, which answers a stop offers, and what could have
 * gone better. A game is the list of its decisions; everything else is played again from that list.
 */

/** The days on which the clock can stop. */
export const STOPS: readonly number[] = [0, 14, 42, 70, 98, 126];
/** A game ends here at the latest. */
export const LAST_DAY = 700;
/** At most so many answers beside "Leave it as it is". */
export const MOST_ANSWERS = 3;

export type TeamId = "two" | "four" | "six";
/** The three first answers, and what each adds to the two developers who are there anyway. */
export const TEAMS: Readonly<Record<TeamId, readonly Change[]>> = {
  two: ["agent:check", "agent:test"],
  four: ["take:product", "take:tester"],
  six: ["take:product", "take:tester", "take:developer", "take:developer"],
};
export const TEAM_IDS = Object.keys(TEAMS) as readonly TeamId[];

/** What a visitor presses: a team on day 0, a change after that. */
export type Choice = TeamId | Change;
export const isTeam = (choice: Choice): choice is TeamId => choice in TEAMS;
/** "Leave it as it is" is a day without a choice. */
export type Decision = readonly [day: number, choices: readonly Choice[]];
export type Decisions = readonly Decision[];

const changesOf = (choice: Choice): readonly Change[] =>
  isTeam(choice) ? TEAMS[choice] : [choice];
/** Makes the changes of a day. */
export function decide(s: TeamState, choices: readonly Choice[]): void {
  for (const choice of choices) {
    for (const id of changesOf(choice)) change(s, id);
  }
}

// ---- playing a list

/** Whole states, so only a few: one game and its advice need about 80. */
export const PLAYED = new Kept<TeamState>(120);
/**
 * `s` on a later day if nothing more is decided before it. Two games with the same decisions so far are
 * the same game, so what is played once is kept.
 */
function playOn(s: TeamState, day: number): TeamState {
  return copyOf(
    PLAYED.get(s.f, `${day} ${s.made.join(" ")}`, () => runTo(s, day))
  );
}
/** The state on a day with the decisions up to it; `beforeDeciding` leaves out those of the day itself. */
export function stateAt(
  decisions: Decisions,
  day: number,
  f: Figures = figures(),
  { beforeDeciding = false } = {}
): TeamState {
  let s = start(f);
  for (const [on, choices] of decisions) {
    if (on > day || (beforeDeciding && on === day)) break;
    s = playOn(s, on);
    if (s.finishedOn !== null) break;
    decide(s, choices);
  }
  return playOn(s, day);
}
/** The end of a game. */
export const replay = (
  decisions: Decisions,
  f: Figures = figures()
): TeamState => stateAt(decisions, LAST_DAY, f);

/** One state for each day, for the clock and for what happened. Ends early when the program is done. */
export function daysBetween(
  decisions: Decisions,
  from: number,
  to: number,
  f: Figures = figures()
): TeamState[] {
  const s = stateAt(decisions, from, f);
  const days = [copyOf(s)];
  while (s.day < to && s.finishedOn === null) {
    // Decisions of the first day are in already; later ones count from the next morning.
    const today = decisions.find(([on]) => on === s.day && on > from);
    if (today) decide(s, today[1]);
    tick(s);
    days.push(copyOf(s));
  }
  return days;
}

/** The next day on which there is something to decide, or null when the clock runs to the end. */
export function nextStop(
  decisions: Decisions,
  f: Figures = figures()
): number | null {
  const last = decisions.at(-1)?.[0] ?? -1;
  for (const day of STOPS) {
    if (day <= last) continue;
    const s = stateAt(decisions, day, f);
    if (s.finishedOn !== null) return null;
    if (isWorthAStop(s)) return day;
  }
  return null;
}

// ---- the desks

/** Less work than this, in days, is not a pile. */
export const SMALL_PILE = 3;
const SHORT_PILE = 6;
/** What waits at each desk in two weeks if nothing changes, in days of work for the people of that desk. */
export function waitingInTwoWeeks(s: TeamState): Record<DeskName, number> {
  const c = runTo(lookAhead(s), s.day + 14);
  return {
    plan: waitingAt(c, "plan"),
    build: waitingAt(c, "build"),
    check: waitingAt(c, "check"),
    test: waitingAt(c, "test"),
  };
}
const byWaiting = (
  desks: readonly DeskName[],
  waiting: Readonly<Record<DeskName, number>>
) => [...desks].sort((a, b) => waiting[b] - waiting[a]);
/**
 * The desk that holds the team up: the one of Build, Check and Test where most work waits in two
 * weeks; Plan when Build runs dry and nothing much waits elsewhere.
 */
function slowestDesk(waiting: Readonly<Record<DeskName, number>>): DeskName {
  const [fullest = "build"] = byWaiting(["build", "check", "test"], waiting);
  const isDry =
    waiting.build < SMALL_PILE &&
    waiting[fullest] < SHORT_PILE &&
    waiting.plan > 2;
  return isDry ? "plan" : fullest;
}

// ---- the answers of a stop

/** An answer, and where it leads. The page shows where only after the tap. */
export interface Offer<Id extends Choice = Choice> extends Outlook {
  readonly id: Id;
  /** Somebody without whom the others finish almost as soon. */
  readonly spare?: true;
}
/** What one stop asks. `now` is where things lead if nothing changes. */
export type Card = { readonly now: Outlook } & (
  | { readonly kind: "team"; readonly offers: ReadonlyArray<Offer<TeamId>> }
  /** The player is late; `desk` is the one that holds the team up. */
  | {
      readonly kind: "late";
      readonly desk: DeskName;
      readonly offers: ReadonlyArray<Offer<Change>>;
    }
  /** The player is on time: what would cost less? */
  | { readonly kind: "cheaper"; readonly offers: ReadonlyArray<Offer<Change>> }
);
/** A desk that the player opened: everything that is possible there. */
export interface DeskCard {
  readonly kind: "opened";
  readonly desk: DeskName;
  readonly now: Outlook;
  readonly offers: ReadonlyArray<Offer<Change>>;
}

const WORTH_DAYS = 3;
const WORTH_SHARE = 0.03;
/** Dollars. */
const WORTH_LEAST = 1_000;
/** Somebody who came less than so many days ago is not suggested to leave. */
export const STAYS_DAYS = 28;
const ORGANISER_FROM = 6;

const ROLE_OF: Readonly<Record<DeskName, Role>> = {
  plan: "product",
  build: "developer",
  check: "senior",
  test: "tester",
};
/** What can be changed at a desk; `all` adds the people who could leave it, as behind an opened desk. */
export function changesAt(
  s: TeamState,
  desk: DeskName,
  { all = false } = {}
): Change[] {
  const role = ROLE_OF[desk];
  const ids = new Set<Change>([
    `agent:${desk}`,
    `take:${role}`,
    `freelance:${role}`,
  ]);
  if (all) {
    for (const person of teamOn(s)) {
      if (HOME[person.role] === desk && isStaying(person)) {
        ids.add(`less:${person.role}:${person.source}`);
      }
    }
  }
  return [...ids].filter((id) => isPossible(s, id));
}
const organiser = (s: TeamState): Change[] =>
  teamOn(s).length >= ORGANISER_FROM && !s.scrum ? ["scrum:on"] : [];

/** Everybody who could go, one of each job; not where the player has only just asked for somebody. */
function leavers(s: TeamState): Change[] {
  const justCame = (role: Role) =>
    s.people.some(
      (person) =>
        person.role === role &&
        isStaying(person) &&
        person.from > 0 &&
        s.day - person.from < STAYS_DAYS
    );
  const ids = new Set(
    teamOn(s)
      .filter((person) => isStaying(person) && !justCame(person.role))
      .map(({ role, source }): Change => `less:${role}:${source}`)
  );
  return [...ids].filter((id) => isPossible(s, id));
}
/** What could make a team that is on time cheaper. */
const savers = (s: TeamState): Change[] => [
  ...leavers(s),
  ...DESK_NAMES.filter((desk) => canDoMore(s, desk)).map(
    (desk): Change => `agent:${desk}`
  ),
  ...organiser(s),
];

/**
 * For a team that is late: on time after all, three days earlier, or clearly cheaper and no later. An
 * answer with which the program is never done helps nobody, even if it is never done now.
 */
const helps = (to: Outlook, now: Outlook, due: number): boolean =>
  Number.isFinite(to.day) &&
  (to.day <= due ||
    to.day <= now.day - WORTH_DAYS ||
    (to.day <= now.day && to.cost < now.cost * (1 - WORTH_SHARE)));
/** Somebody without whom the others finish almost as soon, for clearly less. */
const canSpare = (to: Outlook, now: Outlook): boolean =>
  Number.isFinite(to.day) &&
  to.day <= now.day + WORTH_DAYS &&
  to.cost < now.cost - WORTH_LEAST;
/** For a team that is on time: cheaper, and no later than now or with three days to spare. */
const saves = (to: Outlook, now: Outlook, due: number): boolean =>
  to.day <= Math.max(due - WORTH_DAYS, now.day) &&
  to.cost < now.cost - WORTH_LEAST;
const savesEnough = (to: Outlook, now: Outlook): boolean =>
  to.cost < now.cost * (1 - WORTH_SHARE);
/** No worse on day and bill, and better on one of them. */
const beats = (a: Outlook, b: Outlook): boolean =>
  a.day <= b.day && a.cost <= b.cost && (a.day < b.day || a.cost < b.cost);

/** Everything that one decision can change at a stop, whether the card suggests it or not. */
const everyChange = (s: TeamState): Change[] => [
  ...DESK_NAMES.flatMap((desk) => changesAt(s, desk, { all: true })),
  ...organiser(s),
];
/**
 * Who could go back to other projects, for a team that is late. Nobody is suggested while another
 * decision is better on day and bill, even one too small to stand on the card.
 */
function spares(s: TeamState, now: Outlook): Array<Offer<Change>> {
  const offers = leavers(s)
    .map((id) => offerOf(s, id))
    .filter((to) => canSpare(to, now));
  if (offers.length === 0) return [];
  const others = everyChange(s).map((id) => offerOf(s, id));
  return offers
    .filter((to) => !others.some((other) => beats(other, to)))
    .map((to) => ({ ...to, spare: true }));
}

const dayOf = (s: TeamState) => s.day;
const isFirstStop = (s: TeamState) => s.day === 0 && s.made.length === 0;

/** One game and its advice ask about 45 days, and for about 16 cards. */
export const WORTH = new Kept<boolean>(100);
/** Whether the clock stops: the rules of `cardOf`, but one answer worth deciding is enough. */
export const isWorthAStop = keepByState(
  WORTH,
  (s): boolean => {
    if (isFirstStop(s)) return true;
    const now = outlookOf(s);
    const due = dueDay(s.day, s.f);
    const some = (ids: readonly Change[], isWorth: (to: Outlook) => boolean) =>
      ids.some((id) => isWorth(outlookAfter(s, [id])));
    if (now.day <= due) {
      return some(
        savers(s),
        (to) => saves(to, now, due) && savesEnough(to, now)
      );
    }
    // Build first: it is the likeliest, and one answer is enough.
    const desks: readonly DeskName[] = ["build", "plan", "test", "check"];
    return (
      some(
        [...desks.flatMap((desk) => changesAt(s, desk)), ...organiser(s)],
        (to) => helps(to, now, due)
      ) || spares(s, now).length > 0
    );
  },
  dayOf
);

const KINDS = ["less", "take", "freelance", "agent", "scrum"];
const kindOf = ({ id }: Offer) => id.split(":")[0] ?? id;
/**
 * The answers stand in this order at every stop, never by day or bill: whoever always presses the
 * first button should not play well by it.
 */
const inOrder = <O extends Offer>(offers: readonly O[]): O[] =>
  [...offers].sort(
    (a, b) =>
      KINDS.indexOf(kindOf(a)) - KINDS.indexOf(kindOf(b)) || a.cost - b.cost
  );
const byCost = (a: Outlook, b: Outlook) => a.cost - b.cost;

const offerOf = (s: TeamState, id: Change): Offer<Change> => ({
  id,
  ...outlookAfter(s, [id]),
});

export const CARDS = new Kept<Card>(100);
/** The question of a stop. */
export const cardOf = keepByState(
  CARDS,
  (s): Card => {
    const now = outlookOf(s);
    if (isFirstStop(s)) {
      const offers = TEAM_IDS.map((id) => ({
        id,
        ...outlookAfter(s, TEAMS[id]),
      }));
      return { kind: "team", now, offers };
    }
    return now.day <= dueDay(s.day, s.f)
      ? { kind: "cheaper", now, offers: cheaperOffers(s, now) }
      : { kind: "late", now, ...lateOffers(s, now) };
  },
  dayOf
);

/** What can be changed at a desk that the player opened. */
export const deskCardOf = (s: TeamState, desk: DeskName): DeskCard => ({
  kind: "opened",
  desk,
  now: outlookOf(s),
  offers: inOrder(
    changesAt(s, desk, { all: true }).map((id) => offerOf(s, id))
  ),
});

/**
 * The cheapest answer of each kind first, so that there is a choice. Unlike for a late team, they are
 * not compared with everything else that can be decided: the question is "What would cost less?", and
 * an answer that saves money without being the best one is a fair choice.
 */
function cheaperOffers(s: TeamState, now: Outlook): Array<Offer<Change>> {
  const due = dueDay(s.day, s.f);
  const offers = savers(s)
    .map((id) => offerOf(s, id))
    .filter((to) => saves(to, now, due))
    .sort(byCost);
  if (!offers.some((to) => savesEnough(to, now))) return [];
  const first = offers.filter(
    (to, i) => offers.findIndex((other) => kindOf(other) === kindOf(to)) === i
  );
  const rest = offers.filter((to) => !first.includes(to));
  return inOrder([...first, ...rest].slice(0, MOST_ANSWERS));
}

/**
 * The cheapest and the quickest answer at whichever desk, as far as no other beats them on day and
 * bill; then what helps at the marked desk, the cheapest first.
 */
function lateOffers(
  s: TeamState,
  now: Outlook
): { desk: DeskName; offers: Array<Offer<Change>> } {
  const due = dueDay(s.day, s.f);
  const worth = (ids: readonly Change[]) =>
    ids.map((id) => offerOf(s, id)).filter((to) => helps(to, now, due));
  const at = {
    plan: worth(changesAt(s, "plan")),
    build: worth(changesAt(s, "build")),
    check: worth(changesAt(s, "check")),
    test: worth(changesAt(s, "test")),
  };
  const waiting = waitingInTwoWeeks(s);
  const slowest = slowestDesk(waiting);
  // Without a useful answer at that desk the next one is marked that has one.
  const desk =
    [slowest, ...byWaiting(DESK_NAMES, waiting)].find(
      (name) => at[name].length > 0
    ) ?? slowest;

  const all = [
    ...DESK_NAMES.flatMap((name) => at[name]),
    ...worth(organiser(s)),
    ...spares(s, now),
  ];
  const unbeaten = all
    .filter((to) => !all.some((other) => beats(other, to)))
    .sort(byCost);
  const quickest = [...unbeaten].sort((a, b) => a.day - b.day || byCost(a, b));
  const offers = new Set([
    ...unbeaten.slice(0, 1),
    ...quickest.slice(0, 1),
    ...[...at[desk]].sort(byCost),
    ...unbeaten,
  ]);
  return { desk, offers: inOrder([...offers].slice(0, MOST_ANSWERS)) };
}

// ---- what the page can play

/** Whether the page offers a change at this stop: on the card, or behind one of the four desks. */
export const canPress = (s: TeamState, id: Change): boolean =>
  isPossible(s, id) &&
  (DESK_NAMES.some((desk) => changesAt(s, desk, { all: true }).includes(id)) ||
    cardOf(s).offers.some((to) => to.id === id));

/**
 * A list as the page plays it, and its end. A decision of a day on which the clock does not stop is
 * left out, and so is one that cannot be pressed there. The first `played` decisions are taken as they
 * are: they are known to come from the page.
 */
export function follow(
  decisions: Decisions,
  f: Figures = figures(),
  played = 0
): { decisions: Decisions; end: TeamState } {
  const wanted = new Map(decisions);
  const followed: Decision[] = decisions.slice(0, played);
  const playedTo = followed.at(-1)?.[0] ?? -1;
  let s = playedTo < 0 ? start(f) : stateAt(followed, playedTo, f);
  for (const day of STOPS) {
    if (day <= playedTo) continue;
    s = playOn(s, day);
    if (s.finishedOn !== null) break;
    if (!isWorthAStop(s)) continue;
    const pressed: Choice[] = [];
    for (const choice of wanted.get(day) ?? []) {
      if (isTeam(choice) ? day > 0 : day === 0 || !canPress(s, choice)) {
        continue;
      }
      pressed.push(choice);
      decide(s, [choice]);
    }
    followed.push([day, pressed]);
  }
  return { decisions: followed, end: playOn(s, LAST_DAY) };
}

// ---- after the game

/** The cheapest game on time that we know, with several decisions at one stop. */
export const BEST: Decisions = [
  [0, ["two"]],
  [14, ["take:product", "agent:plan", "agent:build"]],
  [42, []],
  [70, ["less:product:own", "take:tester"]],
];
/** The cheapest game on time with one of the offered answers at every stop. */
export const TAPPED: Decisions = [
  [0, ["two"]],
  [14, ["freelance:product"]],
  [42, ["agent:build"]],
  [70, ["take:tester"]],
  [98, ["less:product:freelance"]],
];

/** In how many decisions two games differ; one that takes the place of another counts once. */
export function differences(a: Decisions, b: Decisions): number {
  const on = (decisions: Decisions, day: number) => [
    ...(decisions.find(([at]) => at === day)?.[1] ?? []),
  ];
  return STOPS.reduce((count, day) => {
    const mine = on(a, day);
    const theirs = on(b, day);
    for (const choice of [...mine]) {
      const same = theirs.indexOf(choice);
      if (same < 0) continue;
      theirs.splice(same, 1);
      mine.splice(mine.indexOf(choice), 1);
    }
    return count + Math.max(mine.length, theirs.length);
  }, 0);
}

/** A game with one decision changed. */
export interface BetterGame {
  /** The day of that decision, and what to choose; null is "Leave it as it is". */
  at: number;
  choice: Choice | null;
  decisions: Decisions;
  /** Some later decision is gone, because the clock no longer stops there or it cannot be pressed. */
  dropped: boolean;
  day: number;
  cost: number;
}
/** Less than this, in dollars, is no advice. */
const ADVICE_LEAST = 3_000;

/**
 * One decision that would have been better, among the answers that stood on the cards. For a game that
 * was late: the cheapest that is on time, otherwise one that is no later and cheaper. For one on time:
 * a cheaper one that still is. The later decisions stay as far as the page can still play them.
 */
export function betterGame(
  decisions: Decisions,
  f: Figures = figures()
): BetterGame | null {
  const end = replay(decisions, f);
  const wasDay = end.finishedOn ?? LAST_DAY;
  const wasCost = costOf(end);
  const isOnTime = (day: number) => day <= NEW_FINISH_DAY;
  const isBetter = ({ day, cost }: BetterGame) => {
    const isCheaper = cost <= wasCost - ADVICE_LEAST;
    return isOnTime(wasDay)
      ? isOnTime(day) && isCheaper
      : isOnTime(day) || (day <= wasDay && isCheaper);
  };
  const candidates = decisions.flatMap(([day, choices], i) => {
    const s = stateAt(decisions.slice(0, i), day, f);
    if (s.finishedOn !== null) return [];
    const others: Array<Choice | null> = [
      ...cardOf(s).offers.map(({ id }) => id),
      ...(day === 0 ? [] : [null]),
    ];
    return others
      .filter((choice) =>
        choice === null
          ? choices.length > 0
          : !(choices.length === 1 && choices[0] === choice)
      )
      .map((choice) => changedAt(decisions, i, choice, f));
  });
  return candidates.filter(isBetter).reduce<BetterGame | null>((best, game) => {
    if (!best) return game;
    if (isOnTime(game.day) !== isOnTime(best.day)) {
      return isOnTime(game.day) ? game : best;
    }
    return game.cost < best.cost ? game : best;
  }, null);
}
function changedAt(
  decisions: Decisions,
  i: number,
  choice: Choice | null,
  f: Figures
): BetterGame {
  const at = decisions[i]?.[0] ?? 0;
  const changed = decisions.map(
    (decision, j): Decision =>
      j === i ? [at, choice === null ? [] : [choice]] : decision
  );
  const { decisions: played, end } = follow(changed, f, i + 1);
  const left = new Map(played);
  return {
    at,
    choice,
    decisions: played,
    dropped: decisions
      .slice(i + 1)
      .some(([day, choices]) => choices.length > (left.get(day)?.length ?? 0)),
    day: end.finishedOn ?? LAST_DAY,
    cost: costOf(end),
  };
}
