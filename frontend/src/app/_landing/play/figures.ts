import {
  COMPANY,
  COST_RANGE,
  FINISH_DAY,
  FINISH_RANGE,
  LANGUAGES,
  NEW_FINISH_DAY,
  NEW_HIGHEST_COST,
  NEW_TOTAL_COST,
  TOTAL_COST,
  type DeskName,
} from "../film/project";
import { freezeDeep } from "./kept";

/**
 * Every figure the game assumes: the numbers the rules calculate with (`figures()`), and beside them
 * the list a visitor can read (`FIGURES`), which says for each where it comes from and whose side it
 * makes look better. `figures.test.ts` holds the two together.
 */

/**
 * Goes up whenever a number or a rule of the calculation changes: a game kept in a browser tab belongs
 * to one version. A row of the list that changes no result leaves it as it is.
 */
export const VERSION = 1;

/** An amount as the page shows it, in steps of $10. */
export function usd(amount: number): string {
  const rounded = Math.abs(Math.round(amount / 10) * 10);
  return `${amount < 0 ? "-$" : "$"}${rounded.toLocaleString("en-US")}`;
}

export type Role = "product" | "developer" | "senior" | "tester";

// ---- the program, as work for people

/** A part of the program: its pieces, and the working days one piece takes at each desk without an agent. */
export interface ProgramPart {
  name: string;
  pieces: number;
  days: Readonly<Record<DeskName, number>>;
  /** Comes with the request of day 14. */
  asked?: true;
}
/** 81 pieces, and 9 more on day 14. We set the size so that a small team can just be on time. */
export const PARTS: readonly ProgramPart[] = [
  {
    name: "Sign-in and access",
    pieces: 7,
    days: { plan: 0.5, build: 1.6, check: 0.65, test: 0.45 },
  },
  {
    name: "Your files, searchable",
    pieces: 14,
    days: { plan: 0.5, build: 2.0, check: 0.55, test: 0.5 },
  },
  {
    name: "Chat with a project",
    pieces: 21,
    days: { plan: 0.55, build: 2.1, check: 0.6, test: 0.55 },
  },
  {
    name: "Slides and reports",
    pieces: 22,
    days: { plan: 0.6, build: 2.25, check: 0.6, test: 0.55 },
  },
  {
    name: "Company knowledge",
    pieces: 11,
    days: { plan: 0.5, build: 2.0, check: 0.55, test: 0.55 },
  },
  {
    name: LANGUAGES.name,
    pieces: 9,
    days: { plan: 0.25, build: 1.2, check: 0.4, test: 0.95 },
    asked: true,
  },
  {
    name: "Final checks",
    pieces: 6,
    days: { plan: 0.25, build: 0.85, check: 0.95, test: 1.8 },
  },
];
/** Working days of one piece at all four desks. */
export const daysOfPiece = ({ days }: ProgramPart): number =>
  days.plan + days.build + days.check + days.test;
/** Working days of each part as we set them, for one person without an agent. */
export const PART_DAYS: readonly number[] = PARTS.map(
  (part) => part.pieces * daysOfPiece(part)
);
const ALL_DAYS = PART_DAYS.reduce((all, days) => all + days, 0);
const WHOLE_DAYS = Math.round(ALL_DAYS);

// ---- the figures of the rules

/** How the agent works at Build. */
export interface AgentLevel {
  /** Dollars a month for each developer. */
  readonly month: number;
  /** How many times faster writing gets. */
  readonly speed: number;
  /** How many times longer the result takes to check. */
  readonly load: number;
}
type ByRole = Readonly<Record<Role, number>>;

export interface Figures {
  /** Pay a year, in dollars. */
  readonly year: ByRole & Readonly<{ manager: number; scrum: number }>;
  /** Contributions on top of pay. */
  readonly onTop: number;
  /** One week off in so many. */
  readonly vacationEvery: number;
  readonly sick: number;
  /** Dollars a month for each person, like the next ones unless they say otherwise. */
  readonly office: number;
  /** Dollars for one trip. */
  readonly trip: number;
  readonly courses: number;
  /** Dollars a day for a freelancer. */
  readonly freelance: ByRole;
  /** How large the program is; 1 as we set it. */
  readonly size: number;
  /** The day on which both companies ask for the two languages. */
  readonly askDay: number;
  /** The developers who are on the project from day 0, whatever the player chooses. */
  readonly crew: readonly Role[];
  /** A colleague hands over the work on another project first. */
  readonly startAfter: number;
  /** The days at reduced speed after that, and how much gets done on them. */
  readonly settle: number;
  readonly settleShare: number;
  /** What finding one person costs: nothing, because everybody comes from the company's other projects. */
  readonly find: number;
  /** When the people of day 0 start. */
  readonly firstTeamAfter: number;
  readonly freelanceSettle: number;
  readonly freelanceMin: number;
  /** A colleague goes back to other projects so many days after the decision. */
  readonly leaveAfter: number;
  /** Of a senior developer's time for every newcomer. */
  readonly mentor: number;
  /** Of everybody's time for every colleague. */
  readonly talk: number;
  /** The share of a post that a scrum master takes, and what it takes off the time for talk. */
  readonly scrumPost: number;
  readonly scrumTakes: number;
  /** Of an IT manager's post for every person. */
  readonly managerShare: number;
  readonly support: number;
  readonly applications: number;
  readonly laptop: number;
  readonly hr: number;
  readonly tripsPerMonth: number;
  /** Dollars a month for the project. */
  readonly servers: number;
  readonly testSystem: number;
  /** The course in the agent, for everybody who writes code. */
  readonly course: number;
  readonly courseDays: number;
  /** The share of their time in which developers write code: what the agent's monthly price pays for. */
  readonly writes: number;
  /** The agent at Build, from the small budget to the large one. */
  readonly build: readonly AgentLevel[];
  /** The agent at the other desks: the share of the work that people still do, without it and with it. */
  readonly left: Readonly<
    Record<Exclude<DeskName, "build">, readonly number[]>
  >;
  /** Working days of a developer to hand one more job to the agent. */
  readonly setup: number;
  /** More agent use for every job outside Build. */
  readonly extraUse: number;
  /** Of what is tested goes back to Build. */
  readonly comesBack: number;
  /** Pieces planned ahead of Build at most. */
  readonly ahead: number;
  /** How fast each role works at each desk. */
  readonly help: Readonly<Record<Role, Readonly<Record<DeskName, number>>>>;
  /** People on the project at the same time. */
  readonly mostPeople: number;
  /** Nobody has other projects: only what others are paid counts. */
  readonly paidAnyway: boolean;
  /** The same for the two developers of day 0 only. */
  readonly twoPaidAnyway: boolean;
  /** The day on which a developer gives notice. */
  readonly resigns: number | null;
}

/** Dollars for one euro: reference rate of the European Central Bank, 24 December 2026. */
export const EUR = 1.0695;
const inDollars = (euros: number) => euros * EUR;
const HOURS = 8;

const GERMANY = {
  year: {
    product: inDollars(76_750),
    developer: inDollars(75_250),
    senior: inDollars(90_250),
    tester: inDollars(46_600),
    manager: inDollars(80_750),
    scrum: inDollars(79_000),
  },
  onTop: 0.213,
};
/** Only pay and contributions, because only these have a good US source. */
const US: Pick<Figures, "year" | "onTop"> = {
  year: {
    product: 146_500,
    developer: 135_980,
    senior: 179_000,
    tester: 104_300,
    manager: 128_000,
    scrum: 125_250,
  },
  onTop: 0.275,
};

/** What can be assumed instead. */
export type Assumption = Partial<Figures> & { place?: "us" };

function assume({ place, ...instead }: Assumption): Figures {
  return {
    ...GERMANY,
    ...(place === "us" ? US : {}),
    vacationEvery: 6,
    sick: 0.055,
    office: inDollars(308),
    trip: inDollars(418),
    courses: 120,
    freelance: {
      product: 95 * HOURS * EUR,
      developer: 90 * HOURS * EUR,
      senior: 110 * HOURS * EUR,
      tester: 70 * HOURS * EUR,
    },
    size: 1,
    askDay: 14,
    crew: ["senior", "developer"],
    startAfter: 14,
    settle: 14,
    settleShare: 0.5,
    find: 0,
    firstTeamAfter: 0,
    freelanceSettle: 14,
    freelanceMin: 14,
    leaveAfter: 14,
    mentor: 0.1,
    talk: 0.05,
    scrumPost: 0.5,
    scrumTakes: 0.3,
    managerShare: 0.1,
    support: 85,
    applications: 103,
    laptop: 2_500 / 36,
    hr: 120,
    tripsPerMonth: 1 / 3,
    servers: 750,
    testSystem: 750,
    course: inDollars(1_580),
    courseDays: 2,
    writes: 0.4,
    build: [
      { month: 200, speed: 1.4, load: 1.15 },
      { month: 2_000, speed: 3.4, load: 1.6 },
    ],
    left: { plan: [1, 0.5], check: [1, 0.4], test: [1, 0.5] },
    setup: 10,
    extraUse: 0.2,
    comesBack: 0.12,
    ahead: 20,
    help: {
      product: { plan: 1, build: 0, check: 0, test: 0.5 },
      developer: { plan: 0.5, build: 1, check: 0.6, test: 0.5 },
      senior: { plan: 0.6, build: 1, check: 1, test: 0.5 },
      tester: { plan: 0.3, build: 0, check: 0, test: 1 },
    },
    mostPeople: 12,
    paidAnyway: false,
    twoPaidAnyway: false,
    resigns: null,
    ...instead,
  };
}
const OURS = freezeDeep(assume({}));
/**
 * Every number the rules use, with what is assumed instead. Our own are one object, because what was
 * played with it once is kept (`kept.ts`), and nobody can change it.
 */
export const figures = (instead?: Assumption): Figures =>
  instead ? assume(instead) : OURS;

/** Working days of the whole program, for one person without an agent. */
export const totalDays = ({ size }: Figures): number =>
  PART_DAYS.reduce((all, days) => all + days * size, 0);

// ---- other assumptions, which the last screen and the list try out

const WEEK_AT_NIGHT = 168 / 40;
/** The agent also writes at night and on weekends, and costs as much for each piece as before. */
export const AT_NIGHT: Assumption = {
  build: figures().build.map(({ month, speed, load }) => ({
    month: month * WEEK_AT_NIGHT,
    speed: speed * WEEK_AT_NIGHT,
    load,
  })),
};
/** The agent costs three times as much. */
export const THREE_TIMES_AS_DEAR: Assumption = {
  build: figures().build.map((level) => ({ ...level, month: level.month * 3 })),
};
/** Dollars a month for each developer when the agent does nine tenths of every step from day 0. */
export const MOST_ALONE_MONTH = 2_000;
export const MOST_ALONE: Assumption = {
  build: [{ month: MOST_ALONE_MONTH, speed: 10, load: 1 }],
  left: { plan: [0.1], check: [0.1], test: [0.1] },
};
/**
 * Everybody but the two developers would have to be hired first: 75 days to find somebody, two weeks
 * until they come, six weeks at half speed, and what finding one costs.
 */
export const HIRE: Assumption = {
  startAfter: 89,
  firstTeamAfter: 89,
  settle: 42,
  find: inDollars(1_577),
};

// ---- the list

export type FigureKind = "sourced" | "derived" | "chosen" | "film" | "price";
export type FigureGroup =
  | "decide"
  | "halvorn"
  | "program"
  | "people"
  | "needs"
  | "agent"
  | "out";
export interface FigureRow {
  id: string;
  group: FigureGroup;
  label: string;
  /** In the unit that is shown; null where `shown` has words instead. */
  value: number | null;
  shown?: string;
  unit?: string;
  /** sourced: the value of a source. derived: worked out from one. chosen: set by us. film: invented for the example project. price: what Qontinui charges. */
  kind: FigureKind;
  /** How it was worked out, or why it was set. */
  basis?: string;
  source?: string;
  url?: string;
  /** The day on which the source was read. */
  read?: string;
  /** Whose side it makes look better: Halvorn's (`us`), the player's (`you`) or neither. */
  favours: "us" | "you" | "neither";
  /** The smallest and the largest value a visitor can give it, in the unit shown. */
  least?: number;
  most?: number;
  /** The number it sets: a path in `Figures`, or `halvorn.price` and `halvorn.day` in the film's project. */
  at?: string;
  /** From the unit shown to the unit of the rules, where they differ. */
  toRule?: (shown: number) => number;
  /** Another value, as an example of what it does to the result. */
  whatIf?: { label: string; instead: Assumption };
}

export const GROUPS: Readonly<Record<FigureGroup, string>> = {
  decide: "These four decide the result",
  halvorn: COMPANY,
  program: "The program",
  people: "People",
  needs: "What people need",
  agent: "The AI agent",
  out: "Left out",
};

const READ = "2026-12-28";
const READ_LATER = "2026-12-29";
const percent = (shown: number) => shown / 100;
const PAY_TABLES = "Robert Half, German salary pages for 2027";
const PAY_TABLES_URL = "https://www.roberthalf.com/de/de/job-details/";
const FIRMS_655 = {
  source:
    "Chen and Stratton, Harvard working paper, 16 December 2026 (655 firms)",
  url: "https://fion.ac/jellyfish.pdf",
  read: READ,
};
const TRENDS = {
  source: "Jellyfish, AI engineering trends, December 2026",
  url: "https://jellyfish.co/ai-engineering-trends/",
  read: READ,
};
const AGENT_COURSE = {
  source: "Global Knowledge, dates of January to March 2027",
  url: "https://www.globalknowledge.com/en-be/courses/data_and_ai/artificial_intelligence/sfi-genai200devaug",
  read: READ,
};
const PAY_RANGE = { least: 20_000, most: 400_000 };
const PIECES = PARTS.reduce((all, { pieces }) => all + pieces, 0);
const PIECE_DAYS = PARTS.map(daysOfPiece);
const DAYS_BY_PART = PARTS.map(
  ({ name }, part) => `${name} ${Math.round(PART_DAYS[part] ?? 0)}`
).join(", ");

/** All of them, in the order in which the page lists them. */
export const FIGURES: readonly FigureRow[] = [
  // ---- what moves the result most
  {
    id: "halvorn-price",
    group: "decide",
    label: `What ${COMPANY} pays`,
    value: TOTAL_COST,
    unit: "$",
    at: "halvorn.price",
    kind: "price",
    basis: `The price we ask for this program: sign-in, searchable files, a chat, slides and reports, company knowledge, for a company of 100 people. In it: our own time, the AI models and the computers we use, until the program is accepted, and the repair of faults for one year after that. Extra: VAT, and running and changing the program afterwards. It is an estimate: ${usd(COST_RANGE[0])} to ${usd(COST_RANGE[1])} as first ordered; ${usd(NEW_TOTAL_COST)} with both languages, at most ${usd(NEW_HIGHEST_COST)}. We do not go above the highest amount unless the customer agrees. It is our first price, and a low one; for later orders it can change. We have not finished a project at it yet. Still being built: the web page on which a customer follows the work.`,
    favours: "us",
  },
  {
    id: "size",
    group: "decide",
    label: "Work in the program, for one person without an AI agent",
    value: WHOLE_DAYS,
    unit: "days",
    at: "size",
    toRule: (days) => days / WHOLE_DAYS,
    kind: "chosen",
    basis: `We set this so that a small team can just be on time. How much work such a program really is, we have not measured. ${DAYS_BY_PART}.`,
    favours: "us",
    least: 20,
    most: 1_000,
    whatIf: { label: "Half of it", instead: { size: 0.5 } },
  },
  {
    id: "own-people",
    group: "decide",
    label: "Your own people",
    value: null,
    shown: "come from your other projects, and this one pays for their time",
    at: "paidAnyway",
    kind: "chosen",
    basis:
      "You pay them anyway. But while they work on this, your other projects do without them. So each of their days counts with everything that belongs to it, as in the hourly rate that you ask from a customer. The British finance ministry has government projects counted in the same way: the time of employees at its full cost, and what is already paid for by what else it could be used for.",
    source: "HM Treasury, The Green Book 2026",
    url: "https://www.gov.uk/government/publications/the-green-book-appraisal-and-evaluation-in-central-government/the-green-book-2026",
    read: READ_LATER,
    favours: "us",
    whatIf: {
      label: "If they had nothing else to do",
      instead: { paidAnyway: true },
    },
  },
  {
    id: "agent-rests",
    group: "decide",
    label: "Your AI agent",
    value: null,
    shown: "needs one of your people at every step, and rests when they do",
    kind: "chosen",
    basis:
      'How much it does at each desk stands below, under "The AI agent". If it also wrote at night and on weekends, your team would be done earlier and for less in every game we tried.',
    favours: "us",
    whatIf: {
      label: "It also writes at night and on weekends",
      instead: AT_NIGHT,
    },
  },
  // ---- the company with Qontinui
  {
    id: "halvorn-day",
    group: "halvorn",
    label: "Halvorn is done on day",
    value: FINISH_DAY,
    at: "halvorn.day",
    kind: "film",
    basis: `Invented for the example project on our home page: between day ${FINISH_RANGE[0]} and day ${FINISH_RANGE[1]}. After the request of day 14 it is day ${NEW_FINISH_DAY}.`,
    favours: "us",
  },
  {
    id: "request-day",
    group: "halvorn",
    label: "Both companies ask for German and French on day",
    value: 14,
    at: "askDay",
    kind: "film",
    basis: "As in that example project.",
    favours: "neither",
  },
  {
    id: "halvorn-repairs",
    group: "halvorn",
    label: "Problems that checks find at Halvorn",
    value: null,
    shown: "are repaired at once, and no day slips",
    kind: "film",
    basis: "As in that example project.",
    favours: "us",
  },
  {
    id: "owner-answers",
    group: "halvorn",
    label: "Halvorn's owner answers",
    value: null,
    shown: "the same day",
    kind: "chosen",
    basis: "In a real order the day moves when an answer comes late.",
    favours: "us",
  },
  {
    id: "qontinui-people",
    group: "halvorn",
    label: "People at Qontinui",
    value: null,
    shown: "not shown",
    kind: "chosen",
    basis:
      "The AI agents work largely without a person taking part in each step. Our people work behind the scenes, too, and the price covers their time. How many hours that is, we have not counted yet.",
    favours: "us",
  },
  {
    id: "halvorn-desks",
    group: "halvorn",
    label: "Halvorn's four desks",
    value: null,
    shown: "an illustration",
    kind: "chosen",
    basis:
      "The parts and their days are from that example project. At which desk a part is on which day is drawn, not calculated.",
    favours: "neither",
  },
  {
    id: "halvorn-waits",
    group: "halvorn",
    label: "Work that waits at Halvorn",
    value: null,
    shown: "not calculated",
    kind: "chosen",
    basis:
      "At your desks the game shows how much work waits. At Halvorn's it shows none, because we do not calculate it. In a real order work can wait there, too.",
    favours: "us",
  },
  // ---- the program
  {
    id: "days-per-piece",
    group: "program",
    label: `Working days for one of the ${PIECES} pieces`,
    value: null,
    shown: `from ${Math.min(...PIECE_DAYS).toFixed(1)} to ${Math.max(...PIECE_DAYS).toFixed(1)} days`,
    kind: "chosen",
    basis:
      "A bit more than half of it is building, the rest is planning, checking and testing.",
    favours: "neither",
  },
  {
    id: "comes-back",
    group: "program",
    label: "Of what is tested, this goes back to be fixed",
    value: 12,
    unit: "%",
    at: "comesBack",
    toRule: percent,
    kind: "chosen",
    basis:
      "Between the 8% and 16% of releases that need an urgent fix at a typical team.",
    source: "DORA report 2025",
    url: "https://dora.dev/research/2025/dora-report/",
    read: READ,
    favours: "neither",
    least: 0,
    most: 50,
  },
  {
    id: "ahead",
    group: "program",
    label: "Pieces that are planned ahead at most",
    value: 20,
    at: "ahead",
    kind: "chosen",
    basis: "Nobody plans the whole program before the first piece is built.",
    favours: "neither",
  },
  {
    id: "helping-out",
    group: "program",
    label: "People also help at desks that are not their own",
    value: null,
    shown: "half as fast in most cases",
    at: "help",
    kind: "chosen",
    basis:
      "Developers do not test their own work at full speed, a tester does not build.",
    favours: "neither",
  },
  {
    id: "limits",
    group: "program",
    label: "Limits in the calculation",
    value: null,
    shown:
      "meetings take 60% of a day at most, showing newcomers around half of a day, a job for the AI agent 70%",
    kind: "chosen",
    basis: "And nobody takes vacation in their first three weeks.",
    favours: "neither",
  },
  // ---- people
  {
    id: "place",
    group: "people",
    label: "Pay",
    value: null,
    shown: "as in Germany, shown in dollars",
    kind: "chosen",
    basis:
      "In the US a year costs $135,980 for a developer, $179,000 for a senior developer, $146,500 for a product manager, $104,300 for a tester, $128,000 for an IT manager and $125,250 for a scrum master, and 27.5% on top.",
    source:
      "US Bureau of Labor Statistics, May 2025, and Robert Half, US salary pages for 2027",
    url: "https://www.bls.gov/ooh/computer-and-information-technology/software-developers.htm",
    read: READ,
    favours: "you",
    whatIf: {
      label: "Pay and contributions as in the US",
      instead: { place: "us" },
    },
  },
  {
    id: "pay-developer",
    group: "people",
    label: "Pay of a developer",
    value: 75_250,
    unit: "€ a year",
    at: "year.developer",
    toRule: inDollars,
    kind: "sourced",
    source: PAY_TABLES,
    url: `${PAY_TABLES_URL}produktmanager`,
    read: READ,
    favours: "neither",
    ...PAY_RANGE,
  },
  {
    id: "pay-senior",
    group: "people",
    label: "Pay of a senior developer",
    value: 90_250,
    unit: "€ a year",
    at: "year.senior",
    toRule: inDollars,
    kind: "derived",
    basis: "The upper quarter of the same pay table.",
    source: PAY_TABLES,
    url: `${PAY_TABLES_URL}produktmanager`,
    read: READ,
    favours: "neither",
    ...PAY_RANGE,
  },
  {
    id: "pay-product",
    group: "people",
    label: "Pay of a product manager",
    value: 76_750,
    unit: "€ a year",
    at: "year.product",
    toRule: inDollars,
    kind: "sourced",
    source: PAY_TABLES,
    url: `${PAY_TABLES_URL}produktmanager`,
    read: READ,
    favours: "neither",
    ...PAY_RANGE,
  },
  {
    id: "pay-tester",
    group: "people",
    label: "Pay of a tester",
    value: 46_600,
    unit: "€ a year",
    at: "year.tester",
    toRule: inDollars,
    kind: "sourced",
    source: "StepStone, software tester, 2026",
    url: "https://www.stepstone.de/gehalt/Softwaretester-in.html",
    read: READ,
    favours: "neither",
    ...PAY_RANGE,
  },
  {
    id: "pay-manager",
    group: "people",
    label: "Pay of an IT manager",
    value: 80_750,
    unit: "€ a year",
    at: "year.manager",
    toRule: inDollars,
    kind: "sourced",
    source: PAY_TABLES,
    url: `${PAY_TABLES_URL}it-teamleiter`,
    read: READ,
    favours: "neither",
    ...PAY_RANGE,
  },
  {
    id: "pay-scrum",
    group: "people",
    label: "Pay of a scrum master",
    value: 79_000,
    unit: "€ a year",
    at: "year.scrum",
    toRule: inDollars,
    kind: "sourced",
    source: PAY_TABLES,
    url: `${PAY_TABLES_URL}scrum-master`,
    read: READ,
    favours: "neither",
    ...PAY_RANGE,
  },
  {
    id: "exchange",
    group: "people",
    label: "One euro",
    value: EUR,
    unit: "$",
    kind: "sourced",
    source: "European Central Bank, reference rate of 24 December 2026",
    url: "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html",
    read: READ,
    favours: "neither",
  },
  {
    id: "on-top",
    group: "people",
    label: "Contributions on top of pay",
    value: 21.3,
    unit: "%",
    at: "onTop",
    toRule: percent,
    kind: "derived",
    basis: "The employer's share from 1 January 2027, at a developer's pay.",
    source:
      "AOK, contribution rates; German federal government, ceilings for 2027",
    url: "https://www.bundesregierung.de/breg-de/aktuelles/beitragsbemessungsgrenzen-2027-2454638",
    read: READ,
    favours: "neither",
    least: 0,
    most: 100,
  },
  {
    id: "vacation",
    group: "people",
    label: "One week off in every",
    value: 6,
    unit: "weeks",
    at: "vacationEvery",
    kind: "derived",
    basis:
      "31 days of vacation and about 11 public holidays in 261 weekdays, taken in whole weeks.",
    source: "Destatis, vacation taken, 23 July 2026",
    url: "https://www.destatis.de/DE/Themen/Arbeit/Arbeitsmarkt/Qualitaet-Arbeit/Dimension-2/genommene-Urlaubstage.html",
    read: READ,
    favours: "neither",
  },
  {
    id: "sick",
    group: "people",
    label: "Of all weekdays in a year, sick",
    value: 5.5,
    unit: "%",
    at: "sick",
    toRule: percent,
    kind: "derived",
    basis:
      "14.6 working days a year, all jobs, spread evenly. In IT it is about a third less.",
    source: "Destatis, sickness, 23 July 2026",
    url: "https://www.destatis.de/DE/Themen/Arbeit/Arbeitsmarkt/Indikatoren-Qualitaet-Arbeit/Dimension-2/krankenstand.html",
    read: READ,
    favours: "us",
    least: 0,
    most: 30,
  },
  {
    id: "talk",
    group: "people",
    label:
      "Of everybody's time, meetings and questions take for each colleague",
    value: 5,
    unit: "%",
    at: "talk",
    toRule: percent,
    kind: "chosen",
    basis:
      "With six people a quarter of the week. In 655 firms meetings, planning and management together took 41.5%; another published model assumes half of our figure.",
    ...FIRMS_655,
    favours: "us",
    least: 0,
    most: 15,
  },
  {
    id: "most-people",
    group: "people",
    label: "People on the project at the same time, at most",
    value: 12,
    at: "mostPeople",
    kind: "chosen",
    basis: "More would need a second team.",
    favours: "neither",
  },
  {
    id: "first-team",
    group: "people",
    label: "The people of day 0 start after",
    value: 0,
    unit: "days",
    at: "firstTeamAfter",
    kind: "chosen",
    basis:
      "So that the game can begin. In truth they first hand over their other work. They work at full speed at once, because there is no program yet that they would have to get to know.",
    favours: "you",
    least: 0,
    most: 200,
  },
  {
    id: "start-after",
    group: "people",
    label: "Somebody who comes later from another project starts after",
    value: 14,
    unit: "days",
    at: "startAfter",
    kind: "chosen",
    basis:
      "Two weeks to hand over their work there. One large university asks for two weeks to a month when somebody changes departments.",
    source: "MIT, transfer policies, section 2.8.3",
    url: "https://policies.mit.edu/node/330",
    read: READ_LATER,
    favours: "you",
    least: 0,
    most: 200,
  },
  {
    id: "hiring",
    group: "people",
    label: "Hiring",
    value: null,
    shown: "left out: everybody comes from your other projects",
    at: "find",
    kind: "chosen",
    basis:
      "It would take longer. In one recruiting system it takes about 75 days to find somebody for a technical job, and then they have to give notice. Adverts, interviews and contracts cost €1,577 for each person (BIBB Report 2/2025), and new employees need longer to get to know the work.",
    source: "Ashby, recruiting benchmarks 2026",
    url: "https://www.ashbyhq.com/talent-trends-report/reports/recruiting-operations-benchmarks-talent-trends?view=full",
    read: READ,
    favours: "you",
    whatIf: {
      label:
        "If you had to hire everybody but the first two developers, with 89 days until they start and six weeks at half speed",
      instead: HIRE,
    },
  },
  {
    id: "settle",
    group: "people",
    label: "They then work at half speed for",
    value: 14,
    unit: "days",
    at: "settle",
    kind: "chosen",
    basis:
      "They know your company, but not the program. We found no measurement for people who only change the project. For new employees one vendor measured 49 days to the tenth finished change with daily use of AI, and 91 without.",
    source: "DX, 9 April 2026",
    url: "https://newsletter.getdx.com/p/developer-ramp-up-time-continues",
    read: READ,
    favours: "you",
    least: 0,
    most: 200,
  },
  {
    id: "settle-share",
    group: "people",
    label: "Half speed means",
    value: 50,
    unit: "%",
    at: "settleShare",
    toRule: percent,
    kind: "chosen",
    basis: "See the line above.",
    favours: "neither",
  },
  {
    id: "mentor",
    group: "people",
    label: "Of a senior developer's time, each newcomer takes",
    value: 10,
    unit: "%",
    at: "mentor",
    toRule: percent,
    kind: "chosen",
    basis:
      "Somebody has to show them around, freelancers too, as long as they work at half speed.",
    favours: "neither",
  },
  {
    id: "freelance-rates",
    group: "people",
    label: "Freelancers, an hour",
    value: null,
    shown:
      "€90 for a developer, €110 for a senior developer, €95 for a product manager, €70 for a tester",
    at: "freelance",
    kind: "derived",
    basis:
      "€90 is the survey median for software work, €95 the one for all IT, which we took for the product manager; we set the other two around them. Their programs and trips stand in the same line of the bill; they also need a share of the IT manager and the IT support.",
    source: "freelancermap, 2 July 2026",
    url: "https://www.freelancermap.de/blog/stundensatz-it-freelancer/",
    read: READ,
    favours: "neither",
  },
  {
    id: "freelance-settle",
    group: "people",
    label: "A freelancer works at half speed for",
    value: 14,
    unit: "days",
    at: "freelanceSettle",
    kind: "chosen",
    basis: "They know the trade, not the program.",
    favours: "you",
  },
  {
    id: "freelance-min",
    group: "people",
    label: "A freelancer stays at least",
    value: 14,
    unit: "days",
    at: "freelanceMin",
    kind: "chosen",
    basis: "Nobody comes for a day.",
    favours: "neither",
  },
  {
    id: "leave-after",
    group: "people",
    label: "Somebody goes back to other projects after",
    value: 14,
    unit: "days",
    at: "leaveAfter",
    kind: "chosen",
    basis:
      "Two weeks to hand over their work, as when they came. From then on another project pays for them.",
    favours: "neither",
  },
  {
    id: "scrum-post",
    group: "people",
    label: "A scrum master for one team",
    value: 50,
    unit: "% of a post",
    at: "scrumPost",
    toRule: percent,
    kind: "chosen",
    basis: "One scrum master usually looks after more than one team.",
    favours: "neither",
  },
  {
    id: "scrum-takes",
    group: "people",
    label: "With a scrum master, meetings take less by",
    value: 30,
    unit: "%",
    at: "scrumTakes",
    toRule: percent,
    kind: "chosen",
    basis: "We found no measurement.",
    favours: "neither",
  },
  // ---- what people need
  {
    id: "training",
    group: "needs",
    label: "Other training, for each person",
    value: 1_347,
    unit: "€ a year",
    at: "courses",
    toRule: (euros) => inDollars(euros) / 12,
    kind: "sourced",
    source: "IW Köln, 27 April 2024 (data of 2022)",
    url: "https://www.iwkoeln.de/studien/susanne-seyda-sabine-koehne-finster-thomas-schleiermacher-investitionsvolumen-auf-hoechststand.html",
    read: READ,
    favours: "neither",
    least: 0,
    most: 20_000,
  },
  {
    id: "manager-share",
    group: "needs",
    label: "People that one IT manager leads",
    value: 10,
    at: "managerShare",
    toRule: (people) => 1 / people,
    kind: "chosen",
    basis:
      "Across 257,000 managers it is about five, which would cost you more.",
    source: "Pave, March 2026",
    url: "https://www.pave.com/blog-posts/what-is-the-average-span-of-control-benchmark",
    read: READ,
    favours: "you",
    least: 1,
    most: 100,
  },
  {
    id: "support",
    group: "needs",
    label: "Outside IT support, for each person",
    value: 85,
    unit: "$ a month",
    at: "support",
    kind: "sourced",
    basis:
      "A provider that shares the work with your own IT manager. A help desk alone costs $52, a provider that runs everything $145.",
    source: "Best IT MSPs, 18 June 2026 (US and Canada)",
    url: "https://www.bestitmsps.com/reports/2026-msp-pricing-benchmark/",
    read: READ,
    favours: "neither",
    least: 0,
    most: 1_000,
  },
  {
    id: "hr",
    group: "needs",
    label: "Payroll and contracts, for each person",
    value: 120,
    unit: "$ a month",
    at: "hr",
    kind: "chosen",
    basis:
      "A payroll run costs up to €30 at a tax adviser; the rest is an hour or two of somebody's time.",
    source: "German fee rules for tax advisers, section 34",
    url: "https://www.gesetze-im-internet.de/stbgebv/__34.html",
    read: READ,
    favours: "us",
    least: 0,
    most: 1_000,
  },
  {
    id: "office",
    group: "needs",
    label: "A desk in an office",
    value: 308,
    unit: "€ a month",
    at: "office",
    toRule: inDollars,
    kind: "sourced",
    basis:
      "A fixed desk in a shared office. A private office costs €463; working at home would cost you nothing.",
    source: "coworkingguide.de, 2026",
    url: "https://coworkingguide.de/coworking/coworking-preise",
    read: READ,
    favours: "neither",
    least: 0,
    most: 3_000,
  },
  {
    id: "trip",
    group: "needs",
    label: "One business trip",
    value: 418,
    unit: "€",
    at: "trip",
    toRule: inDollars,
    kind: "sourced",
    source: "VDR business travel report 2026",
    url: "https://www.vdr-service.de/aktuelles/einzelnews/vdr-geschaeftsreiseanalyse-2026",
    read: READ,
    favours: "neither",
    least: 0,
    most: 10_000,
  },
  {
    id: "trips",
    group: "needs",
    label: "Trips for each person",
    value: 4,
    unit: "a year",
    at: "tripsPerMonth",
    toRule: (trips) => trips / 12,
    kind: "chosen",
    basis: "We found no figure for developers.",
    favours: "us",
    least: 0,
    most: 60,
  },
  {
    id: "laptop",
    group: "needs",
    label: "A laptop, used for three years",
    value: 2_500,
    unit: "$",
    at: "laptop",
    toRule: (price) => price / 36,
    kind: "derived",
    basis:
      "The price for a developer, rounded; you pay for the months of the project.",
    source: "Thurrott, 25 June 2026",
    url: "https://www.thurrott.com/a-i/337871/apple-announces-price-increases-macs-ipads-and-other-products-due-to-rising-memory-costs",
    read: READ,
    favours: "neither",
    least: 0,
    most: 20_000,
  },
  {
    id: "applications",
    group: "needs",
    label: "Applications, for each person",
    value: 103,
    unit: "$ a month",
    at: "applications",
    kind: "chosen",
    basis:
      "About what programs for code, tasks, chat, design and office cost in their business versions. In the smaller versions it is about $47.",
    favours: "us",
    least: 0,
    most: 3_000,
  },
  {
    id: "servers",
    group: "needs",
    label: "Servers",
    value: 750,
    unit: "$ a month",
    at: "servers",
    kind: "sourced",
    basis:
      "List prices for a program run by three engineers, between $700 and $850, for building, trying out and customers. Your program is still being built.",
    source: "Ten Invent, September 2026",
    url: "https://teninvent.ai/en/blog/aws-bill-of-a-three-person-startup",
    read: READ,
    favours: "us",
    least: 0,
    most: 50_000,
  },
  {
    id: "test-system",
    group: "needs",
    label: "A second test system when the AI agent runs the tests",
    value: 750,
    unit: "$ a month",
    at: "testSystem",
    kind: "chosen",
    basis: "As much as the servers above.",
    favours: "us",
    least: 0,
    most: 50_000,
  },
  // ---- the AI agent
  {
    id: "agent-small",
    group: "agent",
    label: "The AI agent helps with the writing",
    value: 200,
    unit: "$ a month for each developer",
    at: "build.0.month",
    kind: "derived",
    basis:
      "Across all tools the average was $248 in May 2026, and more than half of the users stayed under $100.",
    source: "Jellyfish, The State of AI, 23 June 2026",
    url: "https://jellyfishresearch.substack.com/p/the-state-of-ai-h1-2026",
    read: READ,
    favours: "neither",
    least: 0,
    most: 50_000,
  },
  {
    id: "agent-large",
    group: "agent",
    label: "The AI agent writes most of the code",
    value: 2_000,
    unit: "$ a month for each developer",
    at: "build.1.month",
    kind: "sourced",
    basis:
      "Many companies pay $200 to $500, those that use it a lot more than $2,000. One forecast expects more than the pay of a developer by 2028.",
    source: "Gartner, quoted by ITPro, 26 June 2026",
    url: "https://www.itpro.com/software/development/surging-ai-costs-could-exceed-developer-salaries-by-2028-analysts-say-context-engineering-could-be-the-key-to-optimizing-token-consumption",
    read: READ,
    favours: "neither",
    least: 0,
    most: 50_000,
    whatIf: { label: "Three times as much", instead: THREE_TIMES_AS_DEAR },
  },
  {
    id: "writes",
    group: "agent",
    label: "Share of their time in which developers write code",
    value: 40,
    unit: "%",
    at: "writes",
    toRule: percent,
    kind: "derived",
    basis:
      "This is what the monthly price pays for: who writes more, pays more. It was 40.8% in 655 firms and 16% in a survey.",
    ...FIRMS_655,
    favours: "you",
    least: 5,
    most: 100,
  },
  {
    id: "speed-small",
    group: "agent",
    label: "With its help, writing is",
    value: 1.4,
    unit: "times as fast",
    at: "build.0.speed",
    kind: "chosen",
    basis: "In 655 firms AI agents went along with 36% more changes.",
    ...FIRMS_655,
    favours: "neither",
    least: 1,
    most: 20,
  },
  {
    id: "speed-large",
    group: "agent",
    label: "When it writes most of the code, writing is",
    value: 3.4,
    unit: "times as fast",
    at: "build.1.speed",
    kind: "derived",
    basis:
      "Ten times the use went along with 2.4 times the finished changes, across 1,300 companies; on top of the 1.4 times above, that makes about 3.4. It does not prove a cause.",
    ...TRENDS,
    favours: "you",
    least: 1,
    most: 20,
  },
  {
    id: "load-small",
    group: "agent",
    label: "With its help, checking takes",
    value: 1.15,
    unit: "times as long",
    at: "build.0.load",
    kind: "chosen",
    basis: "Less than in the next line, because people still write most of it.",
    favours: "neither",
    least: 1,
    most: 5,
  },
  {
    id: "load-large",
    group: "agent",
    label: "When it writes most of the code, checking takes",
    value: 1.6,
    unit: "times as long",
    at: "build.1.load",
    kind: "chosen",
    basis:
      "Our guess. In 655 firms the days from the first comment to the merge rose by 58.5%; how long people read was not measured.",
    ...FIRMS_655,
    favours: "us",
    least: 1,
    most: 5,
  },
  {
    id: "left-plan",
    group: "agent",
    label: "If it prepares the plans, people still do",
    value: 50,
    unit: "%",
    at: "left.plan.1",
    toRule: percent,
    kind: "chosen",
    basis: "Our guess. We found no measurement.",
    favours: "neither",
    least: 0,
    most: 100,
  },
  {
    id: "left-check",
    group: "agent",
    label: "If it checks first, people still do",
    value: 40,
    unit: "%",
    at: "left.check.1",
    toRule: percent,
    kind: "chosen",
    basis:
      "Generous. At leading companies 13% of the changes are read by an AI agent alone, at a middle one 1%.",
    ...TRENDS,
    favours: "you",
    least: 0,
    most: 100,
  },
  {
    id: "left-test",
    group: "agent",
    label: "If it runs the tests, people still do",
    value: 50,
    unit: "%",
    at: "left.test.1",
    toRule: percent,
    kind: "chosen",
    basis: "Our guess. We found no measurement.",
    favours: "neither",
    least: 0,
    most: 100,
  },
  {
    id: "setup",
    group: "agent",
    label: "Handing one more job to it takes",
    value: 10,
    unit: "days of your developers",
    at: "setup",
    kind: "chosen",
    basis:
      "Writing down the rules and what one has to know about the program, trying it out, correcting it. We found no measurement.",
    favours: "us",
    least: 0,
    most: 60,
  },
  {
    id: "extra-use",
    group: "agent",
    label: "Every such job adds to its use",
    value: 20,
    unit: "%",
    at: "extraUse",
    toRule: percent,
    kind: "chosen",
    basis: "Our guess. We found no measurement.",
    favours: "neither",
    least: 0,
    most: 500,
  },
  {
    id: "course",
    group: "agent",
    label: "The training for the AI agent, for each developer",
    value: 1_580,
    unit: "€",
    at: "course",
    toRule: inDollars,
    kind: "sourced",
    basis:
      "A course of two days, without value added tax. That every developer takes it is our assumption; there are cheaper ones online.",
    ...AGENT_COURSE,
    favours: "us",
    least: 0,
    most: 10_000,
  },
  {
    id: "course-days",
    group: "agent",
    label: "This training takes",
    value: 2,
    unit: "days",
    at: "courseDays",
    kind: "sourced",
    basis: "The same course.",
    ...AGENT_COURSE,
    favours: "neither",
    least: 0,
    most: 30,
  },
  // ---- left out
  {
    id: "owner-hours",
    group: "out",
    label: "The owners' own hours",
    value: null,
    shown: "left out for both companies",
    kind: "chosen",
    basis:
      "A customer of Qontinui sets the goals, decides, answers questions and tests the result. We assumed that at Halvorn the owner does all of this alone, so none of its people lose a day. In a real order others often have to help.",
    favours: "us",
  },
  {
    id: "afterwards",
    group: "out",
    label: "Running the program after it is delivered",
    value: null,
    shown: "left out for both companies",
    kind: "chosen",
    basis: "Servers for customers, new wishes, repairs after the first year.",
    favours: "us",
  },
  {
    id: "faults",
    group: "out",
    label: "Faults that reach customers",
    value: null,
    shown: "left out for both companies",
    kind: "chosen",
    basis:
      "In one published model they cost about as much as the team for a small web product, and more for larger ones, at assumed prices.",
    source:
      "Herbold, University of Passau, arXiv 2610.20394, 14 October 2026 (not yet reviewed)",
    url: "https://arxiv.org/abs/2610.20394",
    read: READ,
    favours: "neither",
  },
  {
    id: "wait",
    group: "out",
    label: "What the wait costs your other projects",
    value: null,
    shown: "left out",
    kind: "chosen",
    basis:
      "A customer who gets something later, an order that goes elsewhere. We found no figure for it. The game only counts the time of your people.",
    favours: "you",
  },
  {
    id: "other-ways",
    group: "out",
    label: "Other ways to get the program",
    value: null,
    shown: "left out",
    kind: "chosen",
    basis: "Renting or buying a finished one, or giving the job to an agency.",
    favours: "us",
  },
];

// ---- what a visitor changes

/** The rows that a visitor can change, by id. */
const CHANGEABLE = new Map(
  FIGURES.filter((row) => row.at && row.least !== undefined).map((row) => [
    row.id,
    row,
  ])
);

/** A copy of `value` in which the number at `path` is another one. */
function replaceAt(
  value: unknown,
  [key, ...rest]: readonly string[],
  number: number
): unknown {
  if (key === undefined) return number;
  if (Array.isArray(value)) {
    return value.map((entry, i) =>
      String(i) === key ? replaceAt(entry, rest, number) : entry
    );
  }
  const fields = value as Readonly<Record<string, unknown>>;
  return { ...fields, [key]: replaceAt(fields[key], rest, number) };
}

/**
 * The figures with a visitor's own numbers: row id to value, in the unit the list shows. A row that
 * cannot be changed, or a value outside its range, throws: the field that took it has to refuse it.
 */
export function withOwnFigures(
  own: Readonly<Record<string, number>>,
  f: Figures = figures()
): Figures {
  return Object.entries(own).reduce<Figures>((changed, [id, value]) => {
    const row = CHANGEABLE.get(id);
    if (!row?.at) throw new RangeError(`${id} cannot be changed`);
    if (!(value >= (row.least ?? value) && value <= (row.most ?? value))) {
      throw new RangeError(`${id} cannot be ${value}`);
    }
    return replaceAt(
      changed,
      row.at.split("."),
      row.toRule ? row.toRule(value) : value
    ) as Figures;
  }, f);
}
