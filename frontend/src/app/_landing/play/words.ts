import {
  COMPANY,
  COST_RANGE,
  DESK_NAMES,
  FINISH_DAY,
  LANGUAGES,
  NEW_FINISH_DAY,
  NEW_HIGHEST_COST,
  NEW_TOTAL_COST,
  PARTS_WITH_LANGUAGES,
  TOTAL_COST,
  halvornOn,
  type DeskName,
} from "../film/project";
import { BUILT, TAPE_FIGURES, longDate, longMonth } from "../tape-stats";
import {
  FIGURES,
  MOST_ALONE,
  MOST_ALONE_MONTH,
  PARTS,
  figures,
  totalDays,
  usd,
  GROUPS,
  type FigureGroup,
  type FigureKind,
  type FigureRow,
  type Figures,
  type Role,
} from "./figures";
import {
  BEST,
  LAST_DAY,
  SMALL_PILE,
  STOPS,
  TAPPED,
  TEAMS,
  betterGame,
  daysBetween,
  differences,
  isTeam,
  replay,
  stateAt,
  waitingInTwoWeeks,
  type BetterGame,
  type Card,
  type Choice,
  type Decisions,
  type TeamId,
} from "./game";
import {
  BILL,
  BILL_LINES,
  FAR,
  HOME,
  SUMS,
  change,
  copyOf,
  costOf,
  dueDay,
  groupsOf,
  halvornShareDone,
  inSteps,
  inTens,
  isStaying,
  outlookOf,
  ownDaysOf,
  partShares,
  partsOf,
  shareDone,
  start,
  sumsOf,
  teamOn,
  tick,
  type BillGroup,
  type BillLine,
  type BillSum,
  type Change,
  type Outlook,
  type Person,
  type Source,
  type TeamState,
} from "./rules";
import { OWN_ROWS, type OwnRow, type Understood } from "./own-numbers";
import { SMALL_DAYS, SMALL_PROGRAM, type Result } from "./switches";

/**
 * Every sentence of the game that a visitor reads, apart from the list of figures (`figures.ts`) and
 * the other assumptions (`switches.ts`). A number in a sentence comes from the state or the figures,
 * never from the keyboard.
 */

// ---- small words

const NUMBERS = [
  "no",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
];
const inWords = (n: number) => NUMBERS[n] ?? String(n);
const upperFirst = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);
/** Inside a sentence; "AI agent" and "IT manager" keep their capitals. */
const lowerFirst = (text: string) =>
  /^[A-Z]{2}/.test(text) ? text : text.charAt(0).toLowerCase() + text.slice(1);
const withArticle = (noun: string) =>
  `${/^[aeiou]/.test(noun) ? "an" : "a"} ${noun}`;
const listed = (items: readonly string[], word = "and") =>
  items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} ${word} ${items.at(-1)}`;
const counted = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;
export const days = (n: number): string => counted(n, "day");
/** "two weeks", or "10 days" where the weeks are not whole. */
const weeks = (n: number) =>
  n % 7 ? days(n) : `${inWords(n / 7)} ${n === 7 ? "week" : "weeks"}`;
/** "2 weeks", as on an answer. */
const shortWeeks = (n: number) => (n % 7 ? days(n) : counted(n / 7, "week"));
const toHundreds = (amount: number) => usd(Math.round(amount / 100) * 100);
const toTens = (amount: number) => Math.round(amount / 10) * 10;
/** The difference of two amounts as they are shown, so that whoever subtracts them finds the same. */
const gap = (a: number, b: number) => toTens(a) - toTens(b);

const ROLE_NAME: Readonly<Record<Role, string>> = {
  product: "product manager",
  developer: "developer",
  senior: "senior developer",
  tester: "tester",
};
const nameOf = ({ role, source }: { role: Role; source: Source }) =>
  `${source === "freelance" ? "freelance " : ""}${ROLE_NAME[role]}`;
export const DESK_LABEL: Readonly<Record<DeskName, string>> = {
  plan: "Plan",
  build: "Build",
  check: "Check",
  test: "Test",
};
/** On a wide screen under the name of a desk. */
export const DESK_DOES: Readonly<Record<DeskName, string>> = {
  plan: "what comes next",
  build: "writing the program",
  check: "reading the code",
  test: "trying it out",
};

// ---- the page

export const TITLE = "Can your team keep up?";
export const PAGE = {
  title: `${TITLE} | Qontinui`,
  description:
    "Advertising by Qontinui: a short game. Keep up with a company that orders its software from us. Companies and days are invented, the price is ours.",
  loading: "The game is loading.",
  noScript: "The game needs JavaScript.",
  /** Left out when the browser keeps nothing. */
  kept: "Your game is kept in this browser tab until you close it.",
  corrected: "The figures have been corrected since this game was played.",
  wentWrong: "This went wrong. Your decisions are still here.",
  /** The same decisions could not be drawn twice; the button then begins without them. */
  wentWrongAgain: "This went wrong again. You can start a new game.",
  startAgain: "Start again",
};

export const BUTTONS = {
  undo: "Undo the last decision",
  suggestions: "Back to the suggestions",
  several: "Make several decisions at this stop",
  toTheEnd: "Skip to the end",
  bill: "See the bill",
  skip: "Skip",
  again: "Play again",
  copy: "Copy the link",
  order: "Describe your own project",
  figures: "How we chose the figures",
  whereDaysWent: "Where did the days of your people go?",
  switches: "What if our figures are wrong? Nine examples",
  products: "See both products",
  showGame: "Show that game",
  ownGame: "Back to your own game",
};
export const LINK_COPIED = "The link is copied.";
/** Where the browser does not let the page copy. */
export const copyYourself = (address: string): string =>
  `Your browser did not copy it. This is the link: ${address}`;
export const betterButton = (wasLate: boolean): string =>
  wasLate
    ? "How could you have been in time?"
    : "How could you have spent less?";
export const backToDay = (day: number): string => `Back to day ${day}`;
export const happenedSince = (day: number): string =>
  `What happened since day ${day}`;

// ---- the first screen

/** A company introduces itself; `narrow` where the player stands first, `wide` where Halvorn does. */
interface Introduction {
  name: string;
  narrow: string;
  wide: string;
}
const halvornOrders = ` from us, Qontinui, for about ${usd(TOTAL_COST)} plus VAT. Our AI agents do most of the work. In this game that takes ${FINISH_DAY} days.`;
const youBuild =
  " and have developers of your own. They build it, helped by an AI agent.";
export const FIRST = {
  advertising:
    "Advertising game by Qontinui, for businesses only. Companies and days are invented, your costs estimated.",
  task: "Two companies of about 100 people each need a program that answers questions like “What did we promise this customer?” from their own files.",
  /** Below 360 px. */
  taskShort:
    "Two companies of about 100 people each need the same program: it answers questions from their own files.",
  you: {
    name: "You",
    narrow: ` run one of them${youBuild}`,
    wide: ` run the other company${youBuild}`,
  } satisfies Introduction,
  halvorn: {
    name: COMPANY,
    narrow: `, the other company, orders it${halvornOrders}`,
    wide: ` orders it${halvornOrders}`,
  } satisfies Introduction,
  goal: `Be done no later than ${COMPANY}. Spend as little money, and as few days of your people, as you can.`,
  question: "Whom do you take from other projects?",
  /** Directly under the question at every width: three players did not know either before the first tap. */
  length: "About five minutes. You can undo every decision.",
  why: "You pay them anyway, so this is no extra money. But their other projects wait from today, so we count their time. They work at full speed at once. Extra: the AI agent, training, servers.",
  price: {
    first: `About ${usd(TOTAL_COST)} plus VAT is the price we really ask`,
    rest: `, from businesses only: an estimate, and never above ${usd(COST_RANGE[1])} without the customer's yes. In it: our time, AI, computers, repairs for a year. Extra, without a price yet: running and changing it later. We have not finished a project at this price yet.`,
  },
  favours: `What makes ${COMPANY} look better here: its AI agents do most of the work, while yours only helps. We count your people as if other projects needed them. And we chose the size of the program.`,
};
/** In small type below the answers. Names the goal to beat. */
export const firstHint = (): string =>
  `You will see how long they need once you have chosen. Our own best game, with several decisions at one stop, was done in time for ${usd(costOf(replay(BEST)))} in all, including the time of its people. Can you beat it?`;

export const doneOn = (day: number | null): string =>
  day === null || day >= LAST_DAY
    ? `not done after ${LAST_DAY} days`
    : `done on day ${day}`;
/** After "Play again". */
export const lastTime = ({ day, cost }: Result): string =>
  `Last time: ${doneOn(day)}, for ${usd(cost)} in all.`;
/** What a changed figure or assumption does to the player's game. */
export const resultText = ({ day, cost }: Result): string =>
  `${doneOn(day)}, for ${usd(cost)}`;

// ---- the answers

/** An answer: what it is called, and what it costs. Where it leads is shown after the tap (`ledTo`). */
export interface AnswerText {
  title: string;
  details: string;
}
const TEAM_TEXT: Readonly<Record<TeamId, AnswerText>> = {
  two: {
    title: "Two people",
    details:
      "Two developers, one of them senior; the AI agent helps check and test",
  },
  four: {
    title: "Four people",
    details: "Two developers, product manager, tester",
  },
  six: {
    title: "Six people",
    details: "Four developers, product manager, tester",
  },
};
const AGENT_TITLE: Readonly<Record<DeskName, string>> = {
  plan: "Let the AI agent prepare the plans",
  build: "Let the AI agent write most of the code",
  check: "Let the AI agent check before your people do",
  test: "Let the AI agent run the tests",
};
/** What an answer is called, in a button and in a sentence about a decision. */
export function titleOf(choice: Choice): string {
  if (isTeam(choice)) return TEAM_TEXT[choice].title;
  const parts = partsOf(choice);
  switch (parts.what) {
    case "agent":
      return AGENT_TITLE[parts.desk];
    case "take":
      return `Take ${withArticle(ROLE_NAME[parts.role])} from another project`;
    case "freelance":
      return `Bring in a freelance ${ROLE_NAME[parts.role]}`;
    case "scrum":
      return "Add a scrum master for half days";
    case "less":
      return parts.source === "freelance"
        ? `Let the freelance ${ROLE_NAME[parts.role]} go`
        : `Send ${withArticle(ROLE_NAME[parts.role])} back to other projects`;
  }
}

/** What one colleague's time costs a month: pay and contributions, and what the bill adds for everybody. */
export const monthOfColleague = (f: Figures, role: Role): number =>
  ((f.year[role] + f.year.manager * f.managerShare) * (1 + f.onTop)) / 12 +
  f.office +
  f.hr +
  f.courses +
  f.laptop +
  f.support +
  f.applications +
  f.trip * f.tripsPerMonth;
/** What a freelancer is paid a month, as in that line of the bill. */
export const monthOfFreelancer = (f: Figures, role: Role): number =>
  (f.freelance[role] * 260) / 12 + f.applications + f.trip * f.tripsPerMonth;
/** A month of the time of the people who start, as on the first answers. */
export function teamMonth(team: TeamId, f: Figures = figures()): string {
  const s = start(f);
  for (const id of TEAMS[team]) change(s, id);
  const month = s.people.reduce(
    (all, { role }) => all + monthOfColleague(f, role),
    0
  );
  return `${usd(Math.round(month / 1000) * 1000)} a month`;
}
/** The same below 360 px, where the lines under the question stand after the answers. */
export const teamMonthShort = (team: TeamId, f?: Figures): string =>
  `Their time: ${teamMonth(team, f)}`;

const writesCode = ({ role }: { role: Role }) =>
  role === "developer" || role === "senior";
/** Each of them uses the AI agent at Build and costs its monthly amount. */
const writersOf = (s: TeamState) => teamOn(s).filter(writesCode).length;

/** What somebody does, where the name of the job does not say it to a business owner. */
const JOB: Readonly<Record<Role, string>> = {
  product: "Plans what to build. ",
  developer: "",
  senior: "Checks the code. ",
  tester: "Tries out what is finished. ",
};
const DOES: Readonly<Record<Role, string>> = {
  product: "Plans",
  developer: "Writes code",
  senior: "Checks code",
  tester: "Tests",
};
/** What others get to do when somebody helps at another desk. */
const THEN: Readonly<Record<DeskName, string>> = {
  plan: "plan",
  build: "write",
  check: "check",
  test: "test",
};
const NTH = [
  "",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
  "ninth",
  "tenth",
  "eleventh",
  "twelfth",
];
/** "Your third developer", counting those on their way; whoever writes code counts as a developer. */
function nthOf(s: TeamState, source: Source, role: Role): string {
  const staying = s.people.filter(isStaying);
  const same =
    source === "freelance"
      ? staying.filter(
          (person) => person.source === source && person.role === role
        )
      : staying.filter((person) =>
          role === "developer" ? writesCode(person) : person.role === role
        );
  const nth = NTH[same.length];
  return nth ? `Your ${nth} ${nameOf({ source, role })}` : "";
}
/** When somebody starts, and when they are up to speed. */
function beginning(startsAfter: number, settle: number): string {
  const here = startsAfter ? `in ${shortWeeks(startsAfter)}` : "tomorrow";
  if (!settle) return `Here ${here}`;
  const full = startsAfter + settle;
  const isSameUnit = startsAfter > 0 && startsAfter % 7 === 0 && full % 7 === 0;
  return `Here ${here}, full speed in ${isSameUnit ? full / 7 : shortWeeks(full)}`;
}

/**
 * An answer at a stop. At another desk than `mark`, the one whose need stands above the answers, it
 * says how it helps there. `spare`: somebody without whom the others finish almost as soon.
 */
export function answerText(
  s: TeamState,
  choice: Choice,
  {
    mark = null,
    spare = false,
  }: { mark?: DeskName | null; spare?: boolean } = {}
): AnswerText {
  if (isTeam(choice)) return TEAM_TEXT[choice];
  return {
    title: titleOf(choice),
    details: detailsOf(s, choice, mark, spare),
  };
}
function detailsOf(
  s: TeamState,
  choice: Change,
  mark: DeskName | null,
  spare: boolean
): string {
  const { f } = s;
  const parts = partsOf(choice);
  switch (parts.what) {
    case "agent": {
      if (mark === null || mark === parts.desk) {
        return agentDetails(s, parts.desk, true);
      }
      return `So your people can ${THEN[mark]}. ${agentDetails(s, parts.desk, false)}`;
    }
    case "take":
    case "freelance": {
      const { role } = parts;
      const isOwn = parts.what === "take";
      const nth = nthOf(s, isOwn ? "own" : "freelance", role);
      const isElsewhere = mark !== null && mark !== HOME[role];
      const job = isElsewhere
        ? `${nth || DOES[role]}, so others can ${THEN[mark]}. `
        : nth
          ? `${nth}. `
          : JOB[role];
      return isOwn
        ? `${job}Their time: ${toHundreds(monthOfColleague(f, role))} a month. ${beginning(f.startAfter, f.settle)}`
        : `${job}You pay ${toHundreds(monthOfFreelancer(f, role))} a month. ${beginning(0, f.freelanceSettle)}`;
    }
    case "scrum": {
      const month = (f.year.scrum * (1 + f.onTop) * f.scrumPost) / 12;
      return `Organizes the work of the team. Their time: ${toHundreds(month)} a month. Your people spend less time in meetings`;
    }
    case "less": {
      const enough = spare
        ? "The others finish almost as soon without them. "
        : "";
      return parts.source === "freelance"
        ? `${enough}You pay ${toHundreds(monthOfFreelancer(f, parts.role))} a month less`
        : `${enough}In ${shortWeeks(f.leaveAfter)}. Their time: ${toHundreds(monthOfColleague(f, parts.role))} a month less`;
    }
  }
}
function agentDetails(s: TeamState, desk: DeskName, isAtMark: boolean): string {
  const { f } = s;
  if (desk === "build") {
    const now = f.build[s.level.build];
    const next = f.build[s.level.build + 1];
    const writers = writersOf(s);
    const whom =
      writers > 1
        ? `each of your ${inWords(writers)} developers`
        : writers === 1
          ? "your developer"
          : "each developer";
    const small =
      isAtMark && s.level.build === 0 ? "Until now only small parts. " : "";
    return `${small}${usd(next?.month ?? 0)} instead of ${usd(now?.month ?? 0)} a month for ${whom}`;
  }
  const servers =
    desk === "test" ? `, servers ${usd(f.testSystem)} a month more` : "";
  return `${days(f.setup)} of your developers' time, once. Then the AI agent costs ${Math.round(100 * f.extraUse)}% more${servers}`;
}

/** The last button of a stop. With a desk open it must not sound like closing that desk. */
export const LEAVE = {
  card: "Leave it as it is",
  desk: "Change nothing: let the clock run",
  /** When decisions are held already. */
  held: "That is all: let the clock run",
};
/** What was chosen while the clock is held. */
export const heldText = (day: number, choices: readonly Choice[]): string =>
  `Decided for day ${day}: ${listed(choices.map((id) => lowerFirst(titleOf(id))))}.`;

// ---- where a decision led

const against = (late: number) =>
  late === 0
    ? `the same day as ${COMPANY}`
    : `${days(Math.abs(late))} ${late > 0 ? "after" : "before"} ${COMPANY}`;

/** With the last answer of a game, while the clock runs to the end. */
export const NO_MORE =
  "That was your final decision: the clock now runs to the end.";
/** Beside the day of the last stop. */
export const FINAL = "your final decision";

/** Where the first answer led: the whole amount, and both of the numbers that each company shows. */
export function teamLedTo(team: TeamId, now: Outlook): string {
  const people = `With ${lowerFirst(TEAM_TEXT[team].title)} you`;
  return Number.isFinite(now.day)
    ? `${people} finish on day ${now.day}, ${against(now.day - FINISH_DAY)}, for ${usd(now.cost)} in all: ${usd(now.out)} to others (AI agent, training, servers), and the rest is ${days(now.days)} of your people.`
    : `${people} are not done by day ${FAR}.`;
}
const differenceText = (was: Outlook, now: Outlook) => {
  const more = gap(now.cost, was.cost);
  return more === 0
    ? ""
    : `${usd(Math.abs(more))} ${more < 0 ? "less" : "more"}`;
};
const movedText = (moved: number) =>
  `${days(Math.abs(moved))} ${moved < 0 ? "earlier" : "later"}`;
/** Where a later decision led: the end as it stood before it, and as it stands after it. */
export function ledTo(was: Outlook, now: Outlook): string {
  if (!Number.isFinite(now.day)) return `You are not done by day ${FAR}.`;
  const inAll = `for ${usd(now.cost)} in all`;
  if (!Number.isFinite(was.day))
    return `Now you finish on day ${now.day}, ${inAll}.`;
  const moved = now.day - was.day;
  const difference = differenceText(was, now);
  if (moved === 0 && !difference) {
    return `You changed nothing: you finish on day ${now.day}, ${inAll}.`;
  }
  const finish =
    moved === 0
      ? `You still finish on day ${now.day}`
      : `You finish ${movedText(moved)}, on day ${now.day}`;
  return `${finish}, ${inAll}${difference ? `: ${difference}` : ""}.`;
}
/** The same in short, at the next stop. Empty when nothing was changed. */
export function ledToShort(was: Outlook, now: Outlook): string {
  if (!Number.isFinite(now.day)) return `You are not done by day ${FAR}.`;
  if (!Number.isFinite(was.day)) {
    return `Last decision: now done by day ${now.day}.`;
  }
  const moved = now.day - was.day;
  const difference = differenceText(was, now);
  if (moved === 0 && !difference) return "";
  return `Last decision: ${moved === 0 ? "same day" : movedText(moved)}${difference ? `, ${difference}` : ""}.`;
}

// ---- both companies, at a stop and while the clock runs

export const doneText = (share: number): string =>
  `${Math.min(100, Math.floor(share * 100))}% done`;
export const partsReady = (shares: readonly number[]): string =>
  `${shares.filter((share) => share > 0.98).length} of ${shares.length} parts ready`;

/** How far a company is, and its two numbers; below them both together. */
export interface CompanyHead {
  name: string;
  /** "52% done", or the day on which it was done. */
  done: string;
  /** "52% done" to the end: on a phone the finishing day has no room here, and it is on the track. */
  doneShort: string;
  share: number;
  parts: readonly number[];
  partsReady: string;
  /** What others are paid, and the working days of its own people. */
  paid: { amount: string; whom: string };
  ownDays: { amount: string; whose: string };
  inAll: string;
  /** The same on a phone. */
  inAllShort: string;
}
export function halvornHead(day: number): CompanyHead {
  const { bill, parts } = halvornOn(day);
  const shares = parts.map(({ done }) => done);
  const price = usd(day >= figures().askDay ? NEW_TOTAL_COST : TOTAL_COST);
  const isDone = day >= NEW_FINISH_DAY;
  return {
    name: COMPANY,
    done: isDone ? doneOn(NEW_FINISH_DAY) : doneText(halvornShareDone(day)),
    doneShort: doneText(isDone ? 1 : halvornShareDone(day)),
    share: halvornShareDone(day),
    parts: shares,
    partsReady: partsReady(shares),
    paid: { amount: usd(bill), whom: "to us" },
    ownDays: { amount: days(0), whose: "of its people" },
    inAll: `${isDone ? price : `${usd(bill)} of ${price}`} in all, plus VAT`,
    inAllShort: `Price: ${price} plus VAT`,
  };
}
export function yourHead(s: TeamState): CompanyHead {
  const shares = partShares(s);
  const bill = `${s.finishedOn === null ? "Bill so far" : "Bill"}: ${usd(costOf(s))}`;
  return {
    name: "You",
    done: s.finishedOn === null ? doneText(shareDone(s)) : doneOn(s.finishedOn),
    doneShort: doneText(s.finishedOn === null ? shareDone(s) : 1),
    share: shareDone(s),
    parts: shares,
    partsReady: partsReady(shares),
    paid: { amount: usd(inTens(sumsOf(s)).out), whom: "to others" },
    ownDays: { amount: days(ownDaysOf(s)), whose: "of your people" },
    inAll: bill,
    inAllShort: bill,
  };
}

/** What both companies paid and gave since the last stop. */
export interface Since {
  from: number;
  to: number;
  halvorn: number;
  out: number;
  days: number;
}
export function sinceLastStop(from: TeamState, to: TeamState): Since {
  return {
    from: from.day,
    to: to.day,
    halvorn: halvornOn(to.day).bill - halvornOn(from.day).bill,
    out: inTens(sumsOf(to)).out - inTens(sumsOf(from)).out,
    days: ownDaysOf(to) - ownDaysOf(from),
  };
}
/** Beside each number on a wide screen: "+$9,350 in four weeks". */
export function sinceTexts(
  since: Since
): Record<"halvorn" | "out" | "days", string> {
  const time = weeks(since.to - since.from);
  return {
    halvorn: `+${usd(since.halvorn)} in ${time}`,
    out: `+${usd(since.out)} in ${time}`,
    days: `+${days(since.days)} in ${time}`,
  };
}
/** The same in one sentence on a phone. */
export const sinceSentence = (since: Since): string =>
  `In these ${weeks(since.to - since.from)}: ${COMPANY} ${usd(since.halvorn)} to us and no days of its people, you ${usd(since.out)} to others and ${days(since.days)} of your people.`;

/** Read out when the clock stops. `s` is the state before the decision. */
export const stopSpoken = (s: TeamState): string =>
  `Day ${s.day}. ${COMPANY}: ${usd(halvornOn(s.day).bill)} to us, and no days of its people. You: ${usd(inTens(sumsOf(s)).out)} to others, and ${days(ownDaysOf(s))} of your people.${s.day === STOPS.at(-1) ? " This is your final decision." : ""}`;

// ---- what a stop says

/** "As things stand you finish on day 205, 57 days after Halvorn, for $300,000 in all." */
export function standingText(now: Outlook, s: TeamState): string {
  if (!Number.isFinite(now.day)) {
    return `As things stand you are not done by day ${FAR}.`;
  }
  // On the day of the request, the request above it is the reason.
  const lead = s.day === s.f.askDay ? "You now" : "As things stand you";
  return `${lead} finish on day ${now.day}, ${against(now.day - dueDay(s.day, s.f))}, for ${usd(now.cost)} in all.`;
}

/** What the request of day 14 does to both. `s` is the state of that day, before any answer. */
export function requestText(s: TeamState): { first: string; rest: string } {
  const without = outlookOf({ ...copyOf(s), languages: "unknown" });
  const withThem = outlookOf(s);
  // A team that is not done by day `FAR` has no total that could be compared.
  const more = Number.isFinite(withThem.day - without.day)
    ? `For you, ${days(withThem.day - without.day)} and ${usd(withThem.cost - without.cost)} more.`
    : "For you it is more work, too.";
  return {
    first: "New for both: customers also write German and French.",
    rest: `For ${COMPANY}, ${days(NEW_FINISH_DAY - FINISH_DAY)} and ${usd(NEW_TOTAL_COST - TOTAL_COST)} more, so ${usd(NEW_TOTAL_COST)}. ${more}`,
  };
}

/** Help that is on its way to a desk. */
const onTheWay = (s: TeamState, desk: DeskName): Person[] =>
  s.people.filter(
    (person) =>
      HOME[person.role] === desk &&
      person.from >= Math.max(1, s.day) &&
      person.until > person.from
  );
function comingText(s: TeamState, desk: DeskName): string {
  const [next] = onTheWay(s, desk);
  if (next) {
    return ` ${upperFirst(withArticle(nameOf(next)))} starts on day ${next.from + 1}.`;
  }
  return s.setup.some((job) => job.desk === desk)
    ? " Your AI agent is still being set up there."
    : "";
}
/** Where work piles up in two weeks, and why: without the AI agent's help there, and with it. */
const PILES: Readonly<
  Record<DeskName, readonly [without: string, withAgent: string]>
> = {
  plan: [
    "Too little is planned: your developers have to do it, and they are slow at it.",
    "Too little is planned: your developers have to finish the AI agent's plans.",
  ],
  build: [
    "Work piles up at Build: more is planned than your developers can build.",
    "Work piles up at Build: too much for your developers, even with the AI agent.",
  ],
  check: [
    "Work piles up at Check: finished code waits for somebody to read it.",
    "Work piles up at Check: the AI agent writes faster than your people can read.",
  ],
  test: [
    "Work piles up at Test: finished parts wait for somebody to try them out.",
    "Work piles up at Test: even with the AI agent, people have to try things out.",
  ],
};
function slowText(s: TeamState, desk: DeskName): string {
  if (desk === "build" && writersOf(s) === 0) {
    return "Work waits at Build: nobody is left who writes the program.";
  }
  if (desk !== "plan" && waitingInTwoWeeks(s)[desk] < SMALL_PILE) {
    return `Little waits now, but more help would still speed up ${DESK_LABEL[desk]}.`;
  }
  // What piles up at Check is what the AI agent writes at Build.
  const level = s.level[desk === "check" ? "build" : desk];
  return PILES[desk][level > 0 ? 1 : 0];
}
const LESS = "What would cost less?";
/** On time although Halvorn is further today: what makes the player's team quicker from now on. */
function catchingUpText(s: TeamState): string {
  const added = s.people.filter(({ from }) => from > 0 && from < s.day);
  const reasons: string[] = [];
  if (added.length > 0) {
    reasons.push(
      added.some(({ full }) => full <= s.day)
        ? "the people you added know the program"
        : "the people you added are getting to know the program"
    );
  }
  if (s.setup.length > 0 || DESK_NAMES.some((desk) => s.level[desk] > 0)) {
    reasons.push("your AI agent does more of the work");
  }
  const why = reasons.length
    ? `now ${listed(reasons)}`
    : `your ${inWords(teamOn(s).length)} people catch up`;
  return `${COMPANY} did more at first, but ${why}. ${LESS}`;
}
/** The reason or the question between where things stand and the answers. `s` may hold decisions of today. */
export function whyText(s: TeamState, card: Card): string {
  switch (card.kind) {
    case "team":
      return "";
    case "late":
      return slowText(s, card.desk) + comingText(s, card.desk);
    case "cheaper": {
      const isBehind = shareDone(s) < halvornShareDone(s.day) - 0.05;
      return card.offers.length === 0
        ? ""
        : isBehind
          ? catchingUpText(s)
          : LESS;
    }
  }
}
/** The same when the reason stood at the last stop already: it is given once. */
export const WHY_AGAIN = LESS;

const DESK_TASK: Readonly<Record<DeskName, string>> = {
  plan: "somebody settles in detail what is built next",
  build: "somebody writes the program",
  check: "somebody reads what was written and finds the mistakes",
  test: "somebody tries out what is finished",
};
/** Above the answers of a desk that the player opened. */
export function openedText(s: TeamState, desk: DeskName): string {
  const parts = PARTS.filter((_, i) => (s.queue[desk][i] ?? 0) > 0.05).map(
    ({ name }) => name
  );
  return [
    `${DESK_LABEL[desk]}: ${DESK_TASK[desk]}.`,
    ...awayFrom(s, desk).map(
      (person) =>
        `${oneOf(s, person)} is on vacation, back on day ${backOn(s, person)}.`
    ),
    parts.length
      ? `Work waits there on: ${parts.join(", ")}.`
      : "No work waits there now.",
  ].join(" ");
}

/** Below the answers of every stop. */
export const WHAT_AMOUNTS_MEAN = `“To others” is what you pay for the AI agent, the training for it, servers and freelancers. Your own hours as the owner are not counted, and neither are those of ${COMPANY}’s owner. The clock counts weekends, too; days of your people are working days. Amounts a month run until the program is done, or until somebody leaves. Check is reading the code, Test is trying the program out. Everybody does their own work first, then helps where most work waits. Press ${listed(Object.values(DESK_LABEL), "or")} to see what you can change there. More people can cost less in all: the sooner this is done, the sooner everybody is back on other projects. The floor of ${COMPANY} is an illustration: our own people, who work behind the scenes, are not drawn, and how much work waits there is not calculated.`;

// ---- the desks

/** Who is at one of the player's desks. */
export const deskPeople = (s: TeamState, desk: DeskName): string[] => {
  const here = teamOn(s, Math.max(1, s.day))
    .filter(({ role }) => HOME[role] === desk)
    .map(
      (person) =>
        `${nameOf(person)}${person.at === "vacation" ? ` (on vacation, back on day ${backOn(s, person)})` : ""}`
    );
  const coming = onTheWay(s, desk).map(
    (person) => `${nameOf(person)} (from day ${person.from + 1})`
  );
  const agent = agentAt(s, desk);
  const all = [
    ...here,
    ...coming,
    ...(agent === "no"
      ? []
      : agent === "yes"
        ? ["AI agent"]
        : ["AI agent (being set up)"]),
  ];
  return all.length ? all : ["nobody"];
};
/** The first day on which somebody works again after a vacation. */
function backOn(s: TeamState, person: Person): number {
  const i = s.people.indexOf(person);
  const ahead = copyOf(s);
  do tick(ahead);
  while (ahead.people[i]?.at === "vacation");
  return ahead.day;
}
const awayFrom = (s: TeamState, desk: DeskName): Person[] =>
  teamOn(s, Math.max(1, s.day)).filter(
    ({ role, at }) => HOME[role] === desk && at === "vacation"
  );
const SHORT_ROLE: Readonly<
  Record<DeskName, readonly [one: string, many: string]>
> = {
  plan: ["Product\u00a0mgr", "product\u00a0mgrs"],
  build: ["Dev", "devs"],
  check: ["Senior\u00a0dev", "senior\u00a0devs"],
  test: ["Tester", "testers"],
};
/** Who is at a desk, as it stands under it. */
export interface DeskRoles {
  /** On a phone only who is there now: "Dev + AI"; `underDesks` says when the others are back. */
  short: string;
  /** "2 developers, 1 off + AI agent", and since when that changes again. */
  long: string;
  away: string;
}
/** Freelancers are named apart from the company's own people. */
export function deskRoles(s: TeamState, desk: DeskName): DeskRoles {
  const crew = teamOn(s, Math.max(1, s.day)).filter(
    ({ role }) => HOME[role] === desk
  );
  const away = awayFrom(s, desk);
  const own = crew.filter(({ source }) => source === "own").length;
  const hired = crew.length - own;
  const soon = onTheWay(s, desk).length;
  const agent = agentAt(s, desk);
  const many = (n: number, one: string, more: string) =>
    n === 0 ? [] : [n === 1 ? one : `${n} ${more}`];
  const rest = (ai: string) => [
    ...(soon ? [`${soon} soon`] : []),
    ...(agent === "no" ? [] : [agent === "yes" ? ai : `${ai} soon`]),
  ];
  const isPresent = ({ at }: Person) => at !== "vacation";
  const ownHere = crew.filter(
    (person) => person.source === "own" && isPresent(person)
  ).length;
  const hiredHere = crew.filter(isPresent).length - ownHere;
  const short = [
    ...many(ownHere, ...SHORT_ROLE[desk]),
    ...many(hiredHere, "freelancer", "freelancers"),
    ...(away.length > 0 && away.length === crew.length
      ? [`${away.length} off`]
      : []),
    ...rest("AI"),
  ];
  const name = crew[0] ? ROLE_NAME[crew[0].role] : "";
  const isOff = away.length
    ? [`, ${crew.length > 1 ? `${away.length} ` : ""}off`]
    : [];
  const people = [
    ...many(own, name, `${name}s`),
    ...many(hired, `freelance ${name}`, `freelance ${name}s`),
  ].join(" + ");
  const back = [...new Set(away.map((person) => backOn(s, person)))];
  return {
    short: upperFirst(short.join(" +\u00a0")) || "Nobody",
    long:
      [...(people ? [people + isOff.join("")] : []), ...rest("AI agent")].join(
        " +\u00a0"
      ) || "nobody",
    away: back.length
      ? `on vacation, back on day ${listed(back.map(String))}`
      : "",
  };
}
/**
 * Under the player's desks on a phone: who is missing elsewhere, as a fact about the player and not
 * about the person above it, and when somebody absent is back. As short as the names above it, so that
 * on the smallest phone the first answer stays on the screen.
 */
export function underDesks(s: TeamState): { name: string; text: string } {
  const back = DESK_NAMES.flatMap((desk) => awayFrom(s, desk)).map(
    (person) =>
      ` ${upperFirst(nameOf(person)).replace(" developer", "\u00a0dev")} back on day ${backOn(s, person)}.`
  );
  return {
    name: FIRST.you.name,
    text: `: ${missingElsewhere(s) || "nobody"} missing in other projects.${[...new Set(back)].join("")}`,
  };
}
/** At the two finishing days on the track. */
export const trackLabel = (company: "halvorn" | "you", day: number): string =>
  `${company === "you" ? FIRST.you.name : COMPANY} ${day}`;

/** At Build the AI agent helps from the first day. */
const agentAt = (s: TeamState, desk: DeskName): "no" | "soon" | "yes" =>
  desk === "build" || s.level[desk] > 0
    ? "yes"
    : s.setup.some((job) => job.desk === desk)
      ? "soon"
      : "no";

/** At the marked desk: what will wait there in two weeks, in days of work for its people. */
export function markText(
  s: TeamState,
  desk: DeskName
): { short: string; long: string } {
  if (desk === "plan") {
    const waits = s.queue.plan.reduce((all, pieces) => all + pieces, 0);
    const tasks = counted(Math.round(waits), "task");
    return { short: `${tasks} to plan`, long: `${tasks} still to plan` };
  }
  const waiting = waitingInTwoWeeks(s)[desk];
  if (waiting < SMALL_PILE) {
    return {
      short: "more help speeds it up",
      long: "More help would speed this up",
    };
  }
  const n = Math.round(waiting);
  return {
    short: `In ${shortWeeks(14)}: ${n}\u00a0days’ work waiting`,
    long: `In two weeks, ${days(n)} of work wait here`,
  };
}

/** So many waiting tasks are drawn at most. */
export const MOST_DRAWN = 48;
export const DESKS_TEXT = {
  /** Halvorn's desks are an illustration: only the parts and their days are the film's. */
  halvorn: `${COMPANY}: Qontinui's AI agents (illustration). Work that waits is not calculated.`,
  /** The same in one line of the smallest phone. */
  halvornNarrow: `${COMPANY}: illustration. What waits is not calculated.`,
  halvornShort: "AI agents",
  you: "You: each square is a task that waits now at Build, Check or Test; + means more.",
  youNarrow: "You: each square is a task waiting now",
  /** While the clock runs there is work on its way, too. */
  youRuns:
    "You: each square is a task that waits now, each round dot is work on its way.",
  youRunsNarrow: "You: square tasks wait, round ones are on their way.",
  /** Beside the day, while the people are drawn pale. */
  weekend: "Weekend",
};
/** The parts that stand at one of Halvorn's desks. */
export const halvornDesk = (day: number, desk: DeskName): string[] =>
  halvornOn(day)
    .parts.filter(({ desks }) => desks.includes(desk))
    .map(({ name }) => name);

// ---- the other projects

/** Empty seats at the player's other projects: everybody who is on this one instead. */
export const missingElsewhere = (s: TeamState): number =>
  teamOn(s, Math.max(1, s.day)).filter(({ source }) => source === "own").length;
/** Below both teams while the clock runs; Halvorn misses nobody. */
export const otherProjects = (
  company: "halvorn" | "you",
  missing: number
): { whose: string; missing: string } => ({
  whose:
    company === "you" ? "Your other projects:" : `${COMPANY}'s other projects:`,
  missing:
    missing === 0
      ? "nobody missing"
      : `${inWords(missing)} ${missing === 1 ? "person" : "people"} missing`,
});
/** What they do without, an example each: after 100, 200 and 300 working days, and later. */
const WAITS = [
  "The new web shop has to wait.",
  "Customers ask when the new web shop will come.",
  "An old program needs repair, and nobody is free.",
  "The new web shop still has to wait.",
];
/** How long one person would work for so many days. */
function asMonths(ownDays: number, f: Figures): string {
  const aYear = 260 * (1 - 1 / f.vacationEvery) * (1 - f.sick);
  const months = counted(Math.round((12 * ownDays) / aYear), "month");
  return `about ${months} of work for one person, days off included`;
}

// ---- the bill

export const LINE_NAME: Readonly<Record<BillLine, string>> = {
  pay: "Pay for days worked",
  contributions: "Contributions",
  vacation: "Vacation and public holidays",
  sick: "Sick days",
  office: "Offices",
  laptops: "Laptops",
  applications: "Applications",
  courses: "Other training",
  travel: "Travel",
  itManager: "IT manager",
  scrumMaster: "Scrum master",
  support: "IT support",
  hr: "Payroll and contracts",
  agent: "AI agent",
  agentCourse: "Training for the AI agent",
  freelancers: "Freelancers",
  servers: "Servers",
};
const GROUP_NAME: Readonly<Record<BillGroup, string>> = {
  people: "Pay, days off, contributions",
  desk: "Desk, computer, training, travel",
  around: "IT manager, IT support, payroll",
  agent: "AI agent and the training for it",
  freelancers: "Freelancers",
  servers: "Servers",
};
/** What each line stands for. */
function lineText(line: BillLine, f: Figures): string {
  switch (line) {
    case "pay":
      return "what your people get for the days they work";
    case "contributions":
      return "health and pension, on top of the pay";
    case "vacation":
      return "your people are paid on their days off, too";
    case "sick":
      return "paid as well";
    case "office":
      return "one desk for each person";
    case "laptops":
      return "one for each employee, used for three years";
    case "applications":
      return "programs for code, tasks, chat, design and office";
    case "courses":
      return `about ${usd(f.courses)} a month for each person`;
    case "travel": {
      const trips = Math.round(f.tripsPerMonth * 12);
      return `${inWords(trips)} ${trips === 1 ? "trip" : "trips"} a year for each person`;
    }
    case "itManager":
      return `${f.managerShare === 0.1 ? "a tenth" : `${Math.round(100 * f.managerShare)}%`} of a post for each person on the project, freelancers too`;
    case "scrumMaster":
      return "half a post";
    case "support":
      return "an outside provider whom your people call when something fails";
    case "hr":
      return "somebody pays the wages and writes the contracts";
    case "agent":
      return "the more it writes, the more it costs";
    case "agentCourse":
      return `${usd(f.course)} and ${days(f.courseDays)} for each developer`;
    case "freelancers":
      return "paid by the day, and more than employees; with their programs and trips";
    case "servers": {
      const later =
        f.testSystem === f.servers ? "twice that" : `${usd(f.testSystem)} more`;
      return `where the program runs while it is built, ${usd(f.servers)} a month; ${later} once the AI agent runs the tests`;
    }
  }
}
const SUM_NAME: Readonly<Record<BillSum, string>> = {
  out: "Paid to others",
  own: "Time of your own people",
};
/** What a working day of the company's own people costs it in this game. */
const costOfOwnDay = (s: TeamState) =>
  `about ${usd(sumsOf(s).own / s.time.own)}`;
function sumText(sum: BillSum, s: TeamState): string {
  if (sum === "out") {
    return "This money leaves your company because of this project.";
  }
  const each = s.finishedOn === null ? "" : `, ${costOfOwnDay(s)} each`;
  return `${counted(ownDaysOf(s), "working day")} that your other projects do without${each}. Counted like an hourly rate for a customer: with days off, desk, computer and IT.`;
}

export interface BillRow {
  name: string;
  /** In dollars, as shown: the rows of a bill add up to the sum above them. */
  amount: number;
  text: string;
}
export interface YourBillGroup extends Omit<BillRow, "text"> {
  group: BillGroup;
  lines: ReadonlyArray<BillRow & { line: BillLine }>;
}
export interface YourBillSum extends BillRow {
  sum: BillSum;
  groups: readonly YourBillGroup[];
}
/** Amounts in steps of $10 that add up to a sum shown already; what rounding leaves goes to the largest. */
function addingUpTo<K extends string>(
  sum: number,
  amounts: Readonly<Record<K, number>>
): Record<K, number> {
  const shown = inTens(amounts);
  const keys = Object.keys(shown) as K[];
  const off = sum - keys.reduce((all, key) => all + shown[key], 0);
  if (off !== 0) {
    shown[keys.reduce((a, b) => (shown[b] > shown[a] ? b : a))] += off;
  }
  return shown;
}
const pick = <K extends string>(
  keys: readonly K[],
  from: Readonly<Record<K, number>>
) =>
  Object.fromEntries(keys.map((key) => [key, from[key]])) as Record<K, number>;
/** The player's bill as it is shown. Lines and groups without an amount are left out. */
export function yourBill(s: TeamState): YourBillSum[] {
  const sums = inTens(sumsOf(s));
  const groups = groupsOf(s);
  return (["out", "own"] as const).map((sum) => {
    const inSum: readonly BillGroup[] = SUMS[sum];
    const groupAmounts = addingUpTo(sums[sum], pick(inSum, groups));
    return {
      sum,
      name: SUM_NAME[sum],
      amount: sums[sum],
      text: sumText(sum, s),
      groups: inSum
        .filter((group) => groups[group] > 1)
        .map((group) => {
          const inGroup: readonly BillLine[] = BILL[group];
          const amounts = addingUpTo(
            groupAmounts[group],
            pick(inGroup, s.bill)
          );
          return {
            group,
            name: GROUP_NAME[group],
            amount: groupAmounts[group],
            lines: inGroup
              .filter((line) => s.bill[line] > 1)
              .map((line) => ({
                line,
                name: LINE_NAME[line],
                amount: amounts[line],
                text: lineText(line, s.f),
              })),
          };
        }),
    };
  });
}
/** Below the player's bill. */
export const BILL_NOTE =
  "Calculated from published pay and our own assumptions; nobody has offered or paid it. Pay as in Germany, where we work; in dollars, like every amount here. In the US pay is higher.";
export const IN_ALL = { halvorn: "In all, plus VAT", you: "In all" };

/** Halvorn's bill in the same form: what was ordered first, and what was asked for later. */
export const HALVORN_BILL: ReadonlyArray<
  BillRow & { sum: BillSum; lines: ReadonlyArray<Omit<BillRow, "text">> }
> = [
  {
    sum: "out",
    name: SUM_NAME.out,
    amount: NEW_TOTAL_COST,
    text: "To us, Qontinui.",
    lines: [
      { name: "The program as first ordered", amount: TOTAL_COST },
      { name: LANGUAGES.name, amount: NEW_TOTAL_COST - TOTAL_COST },
    ],
  },
  {
    sum: "own",
    name: "Time of its own people",
    amount: 0,
    text: "Its people stayed on their other projects; that is our assumption. Its owner's hours are not counted, and neither are yours.",
    lines: [],
  },
];
/** Under Halvorn's bill: what the price covers, and what it does not. */
export const TERMS: ReadonlyArray<{ name: string; text: string }> = [
  {
    name: "In it",
    text: "our own time, the AI models and the computers we use, until the program is accepted; and the repair of faults for one year after that.",
  },
  {
    name: "Extra",
    text: "VAT, and running and changing the program afterwards.",
  },
  {
    name: "At most",
    text: `${usd(COST_RANGE[1])} as first ordered, ${usd(NEW_HIGHEST_COST)} with the two languages. The price is an estimate; we go above that only if the customer agrees.`,
  },
  {
    name: "If they do not agree",
    text: "either side can stop. The customer then pays for the work done, at most that amount, and keeps it as it is, finished or not.",
  },
  {
    name: "Payment",
    text: "for the work done, by credit card. The offer says when.",
  },
  { name: "For", text: "businesses only, not for consumers." },
];

/** One cost that has not been explained yet, the largest; null when there is none. */
export function explainedCost(
  s: TeamState,
  seen: ReadonlySet<BillLine>
): { line: BillLine; text: string } | null {
  const [line] = BILL_LINES.filter(
    (name) => name !== "pay" && !seen.has(name) && s.bill[name] > 1
  ).sort((a, b) => s.bill[b] - s.bill[a]);
  const row = yourBill(s)
    .flatMap(({ groups }) => groups.flatMap(({ lines }) => lines))
    .find((shown) => shown.line === line);
  return row
    ? {
        line: row.line,
        text: `Already in your bill: ${lowerFirst(row.name)}, ${usd(row.amount)} so far; ${row.text}.`,
      }
    : null;
}
/**
 * The cost that a stop explains: one that is new to the player at every stop from the third on. Empty
 * before that: at the second stop the request of `askDay` takes its place.
 */
export function newCostText(decisions: Decisions, s: TeamState): string {
  if (s.day <= s.f.askDay) return "";
  const seen = new Set<BillLine>();
  for (const [day] of decisions) {
    if (day <= s.f.askDay || day >= s.day) continue;
    const at = stateAt(decisions, day, s.f, { beforeDeciding: true });
    const told = explainedCost(at, seen);
    if (told) seen.add(told.line);
  }
  return explainedCost(s, seen)?.text ?? "";
}

// ---- where the days of the player's people went

type Elsewhere = "talk" | "settling" | "agent" | "waiting";
const ELSEWHERE: Readonly<Record<Elsewhere, string>> = {
  talk: "meetings and questions",
  settling: "getting to know the program",
  agent: "the AI agent (training and setup)",
  waiting: "waiting for work",
};
/** Whole days that add up; without freelancers their sum is what the other projects missed. */
function daysSplit(s: TeamState) {
  const { program, talk, settling, agent, waiting, own } = s.time;
  const spent = { program, talk, settling, agent, waiting };
  const all = Object.values(spent).reduce((sum, part) => sum + part, 0);
  const whole = Math.round(all + 1e-9);
  const shown = inSteps(spent, 1, whole);
  return {
    whole,
    program: shown.program,
    elsewhere: (Object.keys(ELSEWHERE) as Elsewhere[])
      .map((name) => ({ name: ELSEWHERE[name], days: shown[name] }))
      .filter((part) => part.days > 0)
      .sort((a, b) => b.days - a.days),
    who: all > own + 0.5 ? "your people and the freelancers" : "your people",
  };
}
/** At a stop, from the third on. */
export function daysSoFarText(s: TeamState): string {
  const { whole, program, elsewhere, who } = daysSplit(s);
  const most = elsewhere.slice(0, 2).map(({ name }) => name);
  const others = most.length
    ? `, the others mostly into ${most.join(", and into ")}`
    : "";
  return `Of the ${days(whole)} that ${who} spent on this project so far, ${program} went into the program${others}.`;
}
/** On the last screen; says why when more days went into the program than it has. */
export function whereDaysWentText(s: TeamState): string {
  const { whole, program, elsewhere, who } = daysSplit(s);
  const others = elsewhere.length
    ? ` The others: ${listed(elsewhere.map((part) => `${part.name} ${part.days}`))}.`
    : "";
  const size = Math.round(totalDays(s.f));
  const reasons = [
    ...(s.f.comesBack > 0
      ? ["some of what is tested comes back to be fixed"]
      : []),
    "people are slower at work that is not their own",
  ];
  const more =
    program > size
      ? ` ${program} is more than the ${size} days that the program has for one person, because ${reasons.join(", and ")}.`
      : "";
  return `Of the ${counted(whole, "working day")} that ${who} spent on this project, ${program} went into the program.${others} Vacation and sick days are not in this number: your other projects would have missed those, too.${more}`;
}
/** How many decisions the player made about the team, the first one included. */
export function decisionsText(decisions: Decisions, end: TeamState): string {
  const [team] = decisions[0]?.[1] ?? [];
  const ofTeam = team && isTeam(team) ? TEAMS[team].length : 0;
  const made = 1 + end.made.length - ofTeam;
  return `You made ${inWords(made)} ${made === 1 ? "decision" : "decisions"} about your team. What the program must do, how it is planned, the two languages, and whether it is good enough: that was the same in both companies, so the game did not ask you.`;
}

// ---- what happened

export type News = readonly [day: number, sentence: string];
const partReady = (name: string) => `The part “${name}” is ready.`;
/** Halvorn's events are the film's. They stand under or behind its name. */
const HALVORN_NEWS: readonly News[] = [
  [
    0,
    "Its owner says what the program must do, and agrees to the plan.",
  ] as const,
  ...halvornOn(NEW_FINISH_DAY).found.map(
    ({ day, problems }) =>
      [
        day,
        `A check found ${counted(problems, "problem")}. Repaired and checked again.`,
      ] as const
  ),
  [figures().askDay, "Its owner asks for German and French, too."] as const,
  ...PARTS_WITH_LANGUAGES.map(({ name, to }) => [to, partReady(name)] as const),
  [
    NEW_FINISH_DAY,
    "Its owner tries the program out: it is good enough.",
  ] as const,
].sort(([a], [b]) => a - b);

/** "The tester", or "One of your testers" where there are more. */
function oneOf(s: TeamState, person: Person): string {
  return sameJob(s, person) > 1
    ? `One of your ${nameOf(person)}s`
    : `The ${nameOf(person)}`;
}
const sameJob = (s: TeamState, { role, source }: Person): number =>
  s.people.filter(
    (person) =>
      person.role === role &&
      person.source === source &&
      person.from < s.day &&
      person.until >= s.day - 1
  ).length;
const byName = (people: readonly Person[]) => {
  const groups = new Map<string, Person[]>();
  for (const person of people) {
    const name = nameOf(person);
    groups.set(name, [...(groups.get(name) ?? []), person]);
  }
  return [...groups];
};
const AGENT_NOW: Readonly<Record<DeskName, string>> = {
  plan: "prepares the plans",
  build: "writes most of the code",
  check: "checks first",
  test: "runs the tests",
};

function arrivals(s: TeamState): string[] {
  const come = s.people.filter(
    ({ from, until }) => from === s.day - 1 && until > from
  );
  if (s.day === 1 && come.length > 0) {
    return [
      `Your ${inWords(come.length)} people start. Your other projects now have to do without them.`,
    ];
  }
  return byName(come).map(([name, people]) => {
    const isFreelance = people[0]?.source === "freelance";
    const isOne = people.length === 1;
    const whom = isOne
      ? upperFirst(withArticle(name))
      : `${upperFirst(inWords(people.length))} ${name}s`;
    if (isFreelance) return `${whom} ${isOne ? "starts" : "start"}.`;
    return isOne
      ? `${whom} comes from another project, which now has to do without them.`
      : `${whom} come from other projects, which now have to do without them.`;
  });
}
const departures = (s: TeamState) =>
  s.people
    .filter(({ from, until }) => until === s.day - 1 && until > from)
    .map(
      (person) =>
        `${oneOf(s, person)} ${person.source === "own" ? "is back on other projects" : "has left"}.`
    );
function vacations(before: TeamState, s: TeamState): string[] {
  const gone = s.people.filter(
    ({ at }, i) => at === "vacation" && before.people[i]?.at !== "vacation"
  );
  return byName(gone).flatMap(([name, people]) => {
    const [first] = people;
    if (!first) return [];
    if (people.length === 1)
      return [`${oneOf(s, first)} is on vacation this week.`];
    const all = people.length === 2 ? "Both" : "All";
    const whom =
      sameJob(s, first) === people.length
        ? all
        : `${upperFirst(inWords(people.length))} of`;
    return [`${whom} your ${name}s are on vacation this week.`];
  });
}
/** What one day brought to the player's company, read off the states before and after it. */
function newsOfDay(before: TeamState, s: TeamState): string[] {
  const hundreds = Math.floor(s.time.own / 100);
  const wait = WAITS[Math.min(hundreds, WAITS.length) - 1];
  const sharesBefore = partShares(before);
  const shares = partShares(s);
  return [
    ...arrivals(s),
    ...departures(s),
    ...vacations(before, s),
    ...DESK_NAMES.filter((desk) => s.level[desk] > before.level[desk]).map(
      (desk) => `The AI agent now ${AGENT_NOW[desk]}.`
    ),
    ...(hundreds > Math.floor(before.time.own / 100)
      ? [
          `Your other projects are now ${100 * hundreds} working days behind. ${wait}`,
        ]
      : []),
    ...PARTS.filter(
      (_, i) => (shares[i] ?? 0) > 0.98 && (sharesBefore[i] ?? 0) <= 0.98
    ).map(({ name }) => partReady(name)),
    ...(s.finishedOn === s.day ? ["Your program is ready."] : []),
  ];
}
/** What happened in both companies after one day, up to and including another. */
export function happened(
  decisions: Decisions,
  from: number,
  to: number,
  f: Figures = figures()
): { halvorn: News[]; you: News[] } {
  const states = daysBetween(decisions, from, to, f);
  const you = states.slice(1).flatMap((s, i): News[] => {
    const before = states[i];
    // Once the program is ready, its team is no news any more.
    return before && before.finishedOn === null
      ? newsOfDay(before, s).map((sentence) => [s.day, sentence] as const)
      : [];
  });
  const end = states.at(-1)?.finishedOn ?? Infinity;
  // A stop at which nothing is worth deciding is passed, and the page says so.
  const isPassed = (day: number) =>
    day > from &&
    day < Math.min(to, end) &&
    !decisions.some(([on]) => on === day);
  const passed = STOPS.filter(isPassed).map((day): News => {
    const s = stateAt(decisions, day, f, { beforeDeciding: true });
    return [
      day,
      outlookOf(s).day <= dueDay(day, f)
        ? "You are on time, so the clock runs on."
        : "No decision would help much now, so the clock runs on.",
    ];
  });
  return {
    halvorn: HALVORN_NEWS.filter(
      ([day]) => (day > from || (from === 0 && day === 0)) && day <= to
    ),
    you: [...you, ...passed].sort(([a], [b]) => a - b),
  };
}
export const NOTHING_HAPPENED = "Nothing to report.";
/** Between the days on which something happens at Halvorn. */
export const ownerSoFar = (day: number): string =>
  day >= NEW_FINISH_DAY
    ? `${COMPANY}'s owner made four decisions in all.`
    : `${COMPANY}'s owner has made ${day < figures().askDay ? "two" : "three"} decisions so far.`;

// ---- the last screen: the result

/** What others were paid less than Halvorn pays; 0 within $500, where the page calls it about the same. */
function paidLess(s: TeamState): number {
  const less = NEW_TOTAL_COST - inTens(sumsOf(s)).out;
  return Math.abs(less) < 500 ? 0 : less;
}
/** One sentence for both companies, whoever was first. */
const wasFirst = (first: string, day: number, other: string) =>
  `${first} done first: day ${day} against ${other}.`;
function whoWasFirst(day: number | null): string {
  const halvorn = `${COMPANY} was`;
  if (day === null) {
    return `${halvorn} done on day ${NEW_FINISH_DAY}. Your team is not done after ${LAST_DAY} days.`;
  }
  if (day === NEW_FINISH_DAY) return `You were both done on day ${day}.`;
  return day < NEW_FINISH_DAY
    ? wasFirst("You were", day, `day ${NEW_FINISH_DAY}`)
    : wasFirst(halvorn, NEW_FINISH_DAY, `day ${day}`);
}
/** The heading: whether the player kept up, who was first, and the two numbers against Halvorn's. */
export function resultLines(s: TeamState): [string, string, string] {
  const { finishedOn } = s;
  const isOnTime = finishedOn !== null && finishedOn <= NEW_FINISH_DAY;
  const less = paidLess(s);
  const given = `${days(ownDaysOf(s))} of your people`;
  const more = less ? `${usd(-less)} more than` : "about as much as";
  return [
    `You ${isOnTime ? "kept" : "did not keep"} up with ${COMPANY}.`,
    whoWasFirst(finishedOn),
    less > 0
      ? `You paid ${usd(less)} less than ${COMPANY}, but gave ${given}.`
      : `You paid ${more} ${COMPANY}, and gave ${given} on top.`,
  ];
}
/**
 * Directly below the result: what one of those days brought, which needs no assumption about pay; then
 * what such a day costs, and what both bills come to with it.
 */
export function perDayTexts(s: TeamState): { bold: string; rest: string } {
  const less = paidLess(s);
  const ownDays = ownDaysOf(s);
  const payOfDay = usd(groupsOf(s).people / s.time.own);
  const each = `costs you ${costOfOwnDay(s)}: ${payOfDay} for pay, days off and contributions, the rest for everything around that, from the desk to a share of an IT manager.`;
  const missed = `Your other projects had to do without ${asMonths(ownDays, s.f)}; ${COMPANY}'s people stayed on theirs. Not counted, for both: the hours in which the owner explains things, collects the files and tries the program out.`;
  if (s.finishedOn === null) {
    return {
      bold: `You have no program after ${LAST_DAY} days, so nothing was saved.`,
      rest: `A day of your people ${each} With their time counted, you have spent ${usd(costOf(s))}; ${COMPANY} paid ${usd(NEW_TOTAL_COST)} and has its program. ${missed}`,
    };
  }
  const saved = less / ownDays;
  const perDay = saved < 1 ? "less than a dollar" : `$${Math.round(saved)}`;
  return {
    bold:
      less > 0
        ? `So each of those days saved you ${perDay}. If a day of your people is worth more than that on another project, ${COMPANY} got its program for less.`
        : `So ${COMPANY} got its program for less, ${less ? "even if" : "unless"} your people had nothing else to do.`,
    rest: `Such a day ${each} With that time counted, your program cost ${usd(costOf(s))}, and ${COMPANY}'s ${usd(NEW_TOTAL_COST)}. ${missed}`,
  };
}

/** What is real about Halvorn's side and what is not, and what is still being built. */
export const OUR_PRICE = `${usd(NEW_TOTAL_COST)} plus VAT is the price we ask for building this program, as an estimate: our first price, and a low one. We have not finished a project at it yet. Running the program afterwards is extra, and we have not set a price for that yet. ${COMPANY} is invented, and so are its ${NEW_FINISH_DAY} days: ${FINISH_DAY}, and ${NEW_FINISH_DAY - FINISH_DAY} for German and French.`;
export const STILL_BUILT =
  "Still being built: the web page on which a customer follows the work, the date and the cost. Until it is ready, all of that comes by email.";
const { first: FIRST_VERSION, main: MAIN_WORK } = BUILT.portofino;
/** The two products of `/work`, with the days that page gives. */
export const REAL_WORK = {
  title: "What has Qontinui really built?",
  text: `Two products so far, both before we set this price. Portofino, the ordering site of a pizzeria, is live: a first version from ${longMonth(FIRST_VERSION.from, false)} to ${longMonth(FIRST_VERSION.to)}, then ${MAIN_WORK.weeksInWords} weeks of main work in ${longMonth(MAIN_WORK.from, false)}. The other is a showcase on sample data: a portal on which building firms can order from their supplier. Planning began on ${longDate(BUILT.portal.planningFrom)}, the code was written from ${longDate(TAPE_FIGURES.firstCommit, false)} to ${longDate(TAPE_FIGURES.lastCommit, false)}, and no supplier uses it yet. They show what we can build, not what it costs; please ask us about that. We have not compared their size with the program of this game.`,
  products: {
    pizzeria: {
      name: "Portofino Pizzeria, Essen.",
      text: "Guests order and pay online; the owner changes menu and opening hours without a developer.",
      picture: "A page of the pizzeria's ordering site",
      link: { text: "Open the live site", url: "https://portofino-essen.com/" },
    },
    portal: {
      name: "Trade portal.",
      text: "Building firms order from their supplier, follow the costs of each building site and find their invoices. A showcase on sample data: no supplier uses it yet.",
      picture: "A page of the trade portal",
    },
  },
};
/** Beside "Describe your own project". */
export const ORDER_NOTE =
  "One text field. If we can take it on, you get a timeline and a cost estimate by email before you pay anything. We cannot name a date for the reply yet.";

// ---- the last screen: how good the game was

/** Against our own best game and the cheapest one with an offered answer at every stop. */
export function scoreText(
  decisions: Decisions,
  { isOwnGame = true } = {}
): string {
  const end = replay(decisions);
  const cost = costOf(end);
  const best = costOf(replay(BEST));
  const late = (end.finishedOn ?? Infinity) - NEW_FINISH_DAY;
  if (late <= 0 && cost < best - 5) {
    return `You beat us: our own best game was done in time for ${usd(best)} in all.`;
  }
  if (late <= 0 && cost < best + 5) return "This is our own best game.";
  const missed = Number.isFinite(late)
    ? ` and was ${days(late)} late`
    : " and was not done";
  return `With the decisions that we offer, one at every stop, the cheapest way to be done in time costs ${usd(costOf(replay(TAPPED)))} in all. With several decisions at one stop, also behind the four desks, we got down to ${usd(best)}. ${isOwnGame ? "Yours" : "This one"} cost ${usd(cost)}${late > 0 ? missed : ""}.`;
}
/** Our own best game as a recipe: whoever presses the same buttons gets the same end. */
export function bestGameText(): string {
  const end = replay(BEST);
  const steps = BEST.filter(([day, choices]) => day > 0 && choices.length > 0)
    .map(
      ([day, choices]) =>
        `Day ${day}: ${listed(choices.map((id) => lowerFirst(titleOf(id))))}.`
    )
    .join(" ");
  const [first = "two"] = BEST[0]?.[1] ?? [];
  return `Our own best game starts with ${lowerFirst(titleOf(first))}. ${steps} It is ${doneOn(end.finishedOn)}, for ${usd(costOf(end))} in all. To do the same, tick “${BUTTONS.several}” and press ${listed(Object.values(DESK_LABEL), "or")}.`;
}
/** One other decision from the cards that would have been better. `game` is that game, for the button. */
export function adviceText(
  decisions: Decisions,
  f: Figures = figures()
): { game: BetterGame | null; text: string } {
  const game = betterGame(decisions, f);
  const end = replay(decisions, f);
  const wasLate = (end.finishedOn ?? LAST_DAY) > NEW_FINISH_DAY;
  if (!game) {
    const several =
      costOf(end) > costOf(replay(BEST, f)) + 5
        ? "; several together would have"
        : "";
    return {
      game,
      text: `None of the other decisions that we offered you would have ${wasLate ? "brought you in on time" : "kept you on time for clearly less"}${several}.`,
    };
  }
  const isStillLate = game.day > NEW_FINISH_DAY;
  const dearer = gap(game.cost, costOf(end));
  const later = game.dropped ? ", as far as the clock still stops there" : "";
  const more = dearer > 500 ? `, ${usd(dearer)} more` : "";
  const still = isStillLate
    ? ` That is still ${days(game.day - NEW_FINISH_DAY)} late: none of the other decisions that we offered you would have brought you in on time.`
    : "";
  return {
    game,
    text: `${wasLate && !isStillLate ? "To be done in time" : "For less"}: ${changedText(decisions, game)}. With your later decisions as they were${later}, you would have been ${doneOn(game.day)}, for ${usd(game.cost)} in all${more}.${still}`,
  };
}
function changedText(decisions: Decisions, { at, choice }: BetterGame): string {
  if (choice === null) return `on day ${at}, leave it as it is`;
  const what = lowerFirst(titleOf(choice));
  if (at === 0) return `start with ${what}`;
  const chosen = decisions.find(([day]) => day === at)?.[1] ?? [];
  const only = chosen.length > 1 ? "make only one decision: " : "";
  return `on day ${at}, ${only}${what}`;
}
/** Above a game that the page shows and the player did not play. */
export const SHOWN_GAME = {
  best: "This is our own best game, not yours.",
  one: "This is your game with one decision changed, not the one you played.",
  several:
    "This is your game with more than one decision changed, not the one you played.",
};
/** Which of the three it is. `own` is the game that the player played. */
export function shownGameText(own: Decisions, shown: Decisions): string {
  if (differences(BEST, shown) === 0) return SHOWN_GAME.best;
  return differences(own, shown) > 1 ? SHOWN_GAME.several : SHOWN_GAME.one;
}

// ---- the last screen: why it came out this way

export const WHY_NO_TEAM = {
  title: `Why does ${COMPANY} need no team?`,
  texts: [
    `${COMPANY} took nobody from another project. Its owner said what the program must do, agreed to the plan, asked for two more languages and tried the result out. Qontinui's AI agents did most of the rest. They plan, write, check and test at the same time, also at night and on weekends. Each works on its own part. Agents try every part out the way a user would, and a failed check goes back to an agent to repair it. People at Qontinui work behind the scenes, too, and their time is in the price.`,
    "Your AI agent helps, too. But somebody has to give it each task, look at the result and put the parts together. In this game that is always one of your people, as at most companies today, so work waits until somebody has time.",
  ],
};
export const DECIDES_TITLE = "We set four things that decide this result";
/** What each of the four would change in a finished game. */
export function decidesTexts(
  decisions: Decisions,
  f: Figures = figures()
): Array<{ first: string; rest: string }> {
  const end = replay(decisions, f);
  const cost = costOf(end);
  const alone = replay(decisions, { ...f, ...MOST_ALONE });
  const higher =
    end.finishedOn !== null && cost > NEW_TOTAL_COST
      ? ` If it were higher than ${usd(cost)}, your team would have been cheaper.`
      : "";
  const byItself =
    alone.finishedOn === null
      ? ""
      : ` If it did nine tenths of all work without them, for ${usd(MOST_ALONE_MONTH)} a month for each developer, you would spend ${usd(costOf(alone))} in all.`;
  return [
    {
      first: `What ${COMPANY} pays.`,
      rest: `It is our price, and for later orders it can change.${higher}`,
    },
    {
      first: "How much your AI agent does alone.",
      rest: `We assumed that your people give it every task and look at every result, as at most companies today.${byItself} This is the main difference between the two companies: at Qontinui, agents check and repair the work of agents, largely without a person taking part in each step.`,
    },
    {
      first: "What your people would do otherwise.",
      rest: `We assumed that they would work on your other projects, and count their time as you would for a customer. If they had nothing else to do, only the ${usd(inTens(sumsOf(end)).out)} that you paid to others would count.`,
    },
    {
      first: "How big the program is.",
      rest: `We assumed ${Math.round(totalDays(f))} days of work for one person without an AI agent, so that a small team can just be on time. How much work such a program really is, we have not measured.`,
    },
  ];
}
/** Beside the nine other assumptions: a program that two developers could build alone. */
export function smallProgramText(): string {
  const end = replay([], figures(SMALL_PROGRAM));
  return `Small programs are another matter: two developers alone, without the AI agent at Check and Test, could build one of about ${SMALL_DAYS} days of work by day ${end.finishedOn}, for about ${toHundreds(costOf(end))}. What Qontinui would charge for that one, this game cannot tell.`;
}
/** The line above the nine: what they are compared with. */
export const AS_PLAYED = "As you played";
export const SWITCHES_NOTE = `Your decisions stay the same, and so does ${COMPANY}'s side. Each amount is what you would spend in all.`;
export const LEFT_OUT = `Not compared here: a finished program that you rent for a monthly price per person, or hiring an agency. Left out for both companies: the owners' own hours, and running and changing the program afterwards. That makes ${COMPANY} look better. Also left out: what the wait costs your other projects, and faults that only your customers find. All amounts are without VAT.`;
export const NOT_A_FORECAST =
  "Not a forecast. The price is for this program; your own project gets its own estimate.";

// ---- the list of figures

const KIND_TEXT: Readonly<Record<FigureKind, string>> = {
  sourced: "from a source",
  derived: "worked out from a source",
  chosen: "set by us",
  film: "invented",
  price: "our price",
};
const FAVOURS_TEXT: Readonly<Record<FigureRow["favours"], string>> = {
  us: `makes ${COMPANY} look better`,
  you: "makes your team look better",
  neither: "",
};
/** "Set by us; makes Halvorn look better." */
export const originText = ({ kind, favours }: FigureRow): string =>
  `${upperFirst(KIND_TEXT[kind])}${favours === "neither" ? "" : `; ${FAVOURS_TEXT[favours]}`}.`;
/** A group, with the number of its rows. */
export const groupText = (
  group: FigureGroup,
  n: number = FIGURES.filter((row) => row.group === group).length
): string => `${GROUPS[group]} (${n})`;
export const numberText = (value: number): string =>
  value.toLocaleString("en-US", { maximumFractionDigits: 4 });
/** The value of a row with its unit: "$42,000", "€75,250 a year", "12%", "328 days". */
export function valueText({
  value,
  shown = "",
  unit = "",
}: Pick<FigureRow, "value" | "shown" | "unit">): string {
  if (value === null) return shown;
  const number = numberText(Math.abs(value));
  const sign = value < 0 ? "-" : "";
  if (/^[$€]/.test(unit)) {
    return `${sign}${unit.charAt(0)}${number}${unit.slice(1)}`;
  }
  if (unit.startsWith("%") || !unit) return `${sign}${number}${unit}`;
  const one = Math.abs(value) === 1 ? unit.replace(/^days\b/, "day") : unit;
  return `${sign}${number} ${one}`;
}
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** "28 and 29 December 2026", from the days on which the sources were read. */
function readOn(rows: readonly FigureRow[]): string {
  const byMonth = new Map<string, number[]>();
  for (const date of [
    ...new Set(rows.flatMap(({ read }) => read ?? [])),
  ].sort()) {
    const [year = "", month = "", day = ""] = date.split("-");
    const name = `${MONTHS[Number(month) - 1]} ${year}`;
    byMonth.set(name, [...(byMonth.get(name) ?? []), Number(day)]);
  }
  return listed(
    [...byMonth].map(([month, on]) => `${listed(on.map(String))} ${month}`)
  );
}
/** Behind the name of a source. */
export const readText = (row: FigureRow): string =>
  row.read ? `Read on ${readOn([row])}.` : "";
const ofKind = (rows: readonly FigureRow[], ...kinds: FigureKind[]) =>
  rows.filter(({ kind }) => kinds.includes(kind)).length;
/** Under "How we chose the figures" on the first screen. */
export const figuresCount = (rows: readonly FigureRow[] = FIGURES): string =>
  `${rows.length} figures and rules: ${ofKind(rows, "sourced", "derived")} from sources or worked out from them, read on ${readOn(rows)}; ${ofKind(rows, "chosen")} set by us; ${ofKind(rows, "film")} invented; ${ofKind(rows, "price")} our price.`;
/** Above the list. */
export const figuresIntro = (rows: readonly FigureRow[] = FIGURES): string =>
  `What people and tools cost comes mostly from published sources, how fast a team works is mostly our own guess, ${COMPANY}'s price is ours, and its days are invented. ${figuresCount(rows)} Where one makes ${COMPANY} or your team look better, it says so. The studies among these sources cover the tools of several vendors, the one behind the ${figures().build.at(-1)?.speed} times only two. The AI agent of this game stands for none of them in particular.`;

/** "With your own figures", on the last screen. */
export const OWN_FIGURES = {
  title: "With your own figures",
  note: `You can change ${OWN_ROWS.length} of the figures here. Your decisions stay the same, and so does ${COMPANY}'s side: ${doneOn(NEW_FINISH_DAY)}, for ${usd(NEW_TOTAL_COST)}. Nothing of it is sent or kept.`,
  result: "Estimate from your own figures",
  reset: "Set back",
};
/** What the player's game comes to, with our figures or with theirs. */
export const ownResultText = (ours: Result, own: Result | null): string =>
  own
    ? `${OWN_FIGURES.result}: ${resultText(own)}. With ours: ${resultText(ours)}.`
    : `With our figures: ${resultText(ours)}.`;

/** "€20,000 to €400,000 a year", "1 to 20 times as fast" */
function rangeText({ least, most, unit = "" }: OwnRow): string {
  const sign = /^[$€%]/.exec(unit)?.[0] ?? "";
  return `${valueText({ value: least, unit: sign })} to ${valueText({ value: most, unit })}`;
}
export const ownRangeText = (row: OwnRow): string =>
  `Ours: ${valueText(row)}. Possible: ${rangeText(row)}.`;
/** Under a field in which somebody has typed: the number that the page understood, or what is wrong. */
export function ownFieldText(row: OwnRow, read: Understood): string {
  const until = "Until then, our figure counts.";
  if (read.kind === "ours") return "Nothing typed: our figure counts.";
  if (read.kind === "unreadable") {
    return `We cannot read this as a number. Use digits, and a comma or a point before decimals. ${until}`;
  }
  const understood = `We read: ${valueText({ ...row, value: read.value })}.`;
  if (read.kind === "outside") {
    return `${understood} Possible: ${rangeText(row)}. ${until}`;
  }
  return read.kind === "parts"
    ? `${understood} The game counts in whole days. ${until}`
    : understood;
}
