import {
  DESK_NAMES,
  FINISH_DAY,
  NEW_FINISH_DAY,
  halvornOn,
  type DeskName,
} from "../film/project";
import {
  PARTS,
  PART_DAYS,
  daysOfPiece,
  figures,
  type Figures,
  type ProgramPart,
  type Role,
} from "./figures";

/**
 * The rules of the game: how a company's own team builds the program, day by day, and what it costs.
 * No chance, no clock, no request: the same decisions always give the same game. One tick is one
 * calendar day; day 1 is a Monday; the bill grows every day, people work Monday to Friday.
 */

/** The day to keep up with: another one once the request of day 14 is known. */
export const dueDay = (day: number, f: Figures): number =>
  day < f.askDay ? FINISH_DAY : NEW_FINISH_DAY;

// ---- the bill

/** Group by group, its lines in the order in which they are shown. */
export const BILL = {
  people: ["pay", "contributions", "vacation", "sick"],
  desk: ["office", "laptops", "applications", "courses", "travel"],
  around: ["itManager", "scrumMaster", "support", "hr"],
  agent: ["agent", "agentCourse"],
  freelancers: ["freelancers"],
  servers: ["servers"],
} as const;
export type BillGroup = keyof typeof BILL;
export type BillLine = (typeof BILL)[BillGroup][number];
export const BILL_GROUPS = Object.keys(BILL) as readonly BillGroup[];
export const BILL_LINES: readonly BillLine[] = Object.values(BILL).flat();

/** What others are paid, and the time of the company's own people with all that belongs to it. */
export const SUMS = {
  out: ["agent", "freelancers", "servers"],
  own: ["people", "desk", "around"],
} as const satisfies Record<string, readonly BillGroup[]>;
export type BillSum = keyof typeof SUMS;

// ---- the state of a team

export type Source = "own" | "freelance";
export interface Person {
  role: Role;
  /** `own`: a colleague who would work on other projects otherwise. */
  source: Source;
  /** One of the developers who are there whatever the player chooses. */
  first: boolean;
  /** Own people take their vacation one after the other, in this order. */
  seat: number;
  /** Starts the day after this one, and works at full speed from the day after `full`. */
  from: number;
  full: number;
  /** The last day; `Infinity` while nobody has asked them to leave. */
  until: number;
  trained: boolean;
  /** Days of the agent's course still to come. */
  courseDays: number;
  /** Where the last working day went. */
  at: DeskName | "vacation" | "course" | null;
}

/** Where the working days went. All but `paid` and `own` add up to `paid`. */
export interface TimeSpent {
  paid: number;
  /** Days of the company's own people, without vacation and sick days. */
  own: number;
  program: number;
  away: number;
  talk: number;
  settling: number;
  agent: number;
  waiting: number;
}

export type Change =
  | `take:${Role}`
  | `freelance:${Role}`
  | `agent:${DeskName}`
  | "scrum:on"
  | `less:${Role}:${Source}`;

export interface TeamState {
  readonly f: Figures;
  day: number;
  people: Person[];
  /** Pieces of each part that wait at each desk. */
  queue: Record<DeskName, number[]>;
  /** Finished pieces of each part, and how many pieces there are. */
  done: number[];
  pieces: number;
  /** The two languages: not asked for yet, asked for, or left out of a forecast because nobody knows of them yet. */
  languages: "ahead" | "asked" | "unknown";
  /** How much the agent does at each desk; 0 is where it starts. */
  level: Record<DeskName, number>;
  /** Jobs that are being handed to the agent, in working days that are left. */
  setup: Array<{ desk: DeskName; days: number }>;
  scrum: boolean;
  bill: Record<BillLine, number>;
  time: TimeSpent;
  finishedOn: number | null;
  made: Array<readonly [day: number, change: Change]>;
}

const add = (amounts: readonly number[]): number => {
  let all = 0;
  for (const amount of amounts) all += amount;
  return all;
};
const noPieces = () => PARTS.map(() => 0);

/** Day 0: the developers who are there anyway, and the whole program still to plan. */
export function start(f: Figures = figures()): TeamState {
  const s: TeamState = {
    f,
    day: 0,
    people: [],
    queue: {
      plan: noPieces(),
      build: noPieces(),
      check: noPieces(),
      test: noPieces(),
    },
    done: noPieces(),
    pieces: 0,
    languages: "ahead",
    level: { plan: 0, build: 0, check: 0, test: 0 },
    setup: [],
    scrum: false,
    bill: Object.fromEntries(
      BILL_LINES.map((line) => [line, 0])
    ) as TeamState["bill"],
    time: {
      paid: 0,
      own: 0,
      program: 0,
      away: 0,
      talk: 0,
      settling: 0,
      agent: 0,
      waiting: 0,
    },
    finishedOn: null,
    made: [],
  };
  for (const role of f.crew) join(s, role, "own", 0, true);
  order(s, (part) => !part.asked);
  return s;
}

/** Whoever is there on day 0 has no program to get to know yet. */
function join(
  s: TeamState,
  role: Role,
  source: Source,
  from: number,
  first = false
): void {
  const settle = source === "own" ? s.f.settle : s.f.freelanceSettle;
  s.people.push({
    role,
    source,
    first,
    seat:
      source === "own"
        ? s.people.filter((person) => person.source === "own").length
        : 0,
    from,
    full: from === 0 ? 0 : from + settle,
    until: Infinity,
    trained: source === "freelance",
    courseDays: 0,
    at: null,
  });
}

/** Adds parts of the program to what has to be planned. */
function order(s: TeamState, which: (part: ProgramPart) => boolean): void {
  PARTS.forEach((part, i) => {
    if (!which(part)) return;
    const pieces = part.pieces * s.f.size;
    s.queue.plan[i] = (s.queue.plan[i] ?? 0) + pieces;
    s.pieces += pieces;
  });
}

export const copyOf = (s: TeamState): TeamState => ({
  ...s,
  people: s.people.map((person) => ({ ...person })),
  queue: {
    plan: [...s.queue.plan],
    build: [...s.queue.build],
    check: [...s.queue.check],
    test: [...s.queue.test],
  },
  done: [...s.done],
  level: { ...s.level },
  setup: s.setup.map((job) => ({ ...job })),
  bill: { ...s.bill },
  time: { ...s.time },
  made: [...s.made],
});

// ---- reading a state

/** Who works on the project on a day; the next one unless another is named. */
export const teamOn = (s: TeamState, day: number = s.day + 1): Person[] =>
  s.people.filter((person) => person.from < day && person.until >= day);
/** Nobody has asked them to leave. */
export const isStaying = (person: Person): boolean => person.until === Infinity;
/** The desk whose work is a role's own. */
export const HOME: Readonly<Record<Role, DeskName>> = {
  product: "plan",
  developer: "build",
  senior: "check",
  tester: "test",
};

export const costOf = (s: TeamState): number =>
  add(BILL_LINES.map((line) => s.bill[line]));
export const groupsOf = (s: TeamState): Record<BillGroup, number> =>
  Object.fromEntries(
    BILL_GROUPS.map((group) => [
      group,
      add(BILL[group].map((line) => s.bill[line])),
    ])
  ) as Record<BillGroup, number>;
export const sumsOf = (s: TeamState): Record<BillSum, number> => {
  const groups = groupsOf(s);
  return {
    out: add(SUMS.out.map((group) => groups[group])),
    own: add(SUMS.own.map((group) => groups[group])),
  };
};
/** Working days of the company's own people on this project: no vacation and no sick days. */
export const ownDaysOf = (s: TeamState): number =>
  Math.round(s.time.own + 1e-9);

const DESKS_BEFORE: Readonly<Record<DeskName, readonly DeskName[]>> = {
  plan: [],
  build: ["plan"],
  check: ["plan", "build"],
  test: ["plan", "build", "check"],
};
/** How much of each part is done, from 0 to 1: work at all four desks counts. */
export const partShares = (s: TeamState): number[] =>
  PARTS.map((part, i) => {
    let worked = (s.done[i] ?? 0) * daysOfPiece(part);
    for (const desk of DESK_NAMES) {
      const before = add(DESKS_BEFORE[desk].map((past) => part.days[past]));
      worked += (s.queue[desk][i] ?? 0) * before;
    }
    return Math.min(1, worked / (part.pieces * s.f.size * daysOfPiece(part)));
  });
const shareOfWork = (shares: readonly number[]): number =>
  add(shares.map((share, i) => share * (PART_DAYS[i] ?? 0))) / add(PART_DAYS);
export const shareDone = (s: TeamState): number => shareOfWork(partShares(s));
/** The same measure for Halvorn, whose parts run as in the film. */
export const halvornShareDone = (day: number): number =>
  shareOfWork(halvornOn(day).parts.map(({ done }) => done));
/** Tasks that wait at a desk, in whole pieces. */
export const piecesAt = (s: TeamState, desk: DeskName): number =>
  Math.round(add(s.queue[desk]));

/** Amounts in whole steps that add up to `total`, so that nobody finds a sum that does not work out. */
export function inSteps<K extends string>(
  amounts: Readonly<Record<K, number>>,
  step: number,
  total: number
): Record<K, number> {
  const parts = (Object.keys(amounts) as K[]).map((key) => {
    const steps = amounts[key] / step;
    return { key, whole: Math.floor(steps), rest: steps - Math.floor(steps) };
  });
  let open = Math.round(total / step) - add(parts.map(({ whole }) => whole));
  for (const part of [...parts].sort((a, b) => b.rest - a.rest)) {
    if (open <= 0) break;
    part.whole++;
    open--;
  }
  return Object.fromEntries(
    parts.map(({ key, whole }) => [key, whole * step])
  ) as Record<K, number>;
}
/** Amounts in steps of $10 that add up to their total as it is shown. */
export const inTens = <K extends string>(
  amounts: Readonly<Record<K, number>>
): Record<K, number> =>
  inSteps(amounts, 10, add(Object.values<number>(amounts)));

// ---- what the player can change

/** What a change is made of. */
export type ChangeParts =
  | { what: "take" | "freelance"; role: Role }
  | { what: "agent"; desk: DeskName }
  | { what: "scrum" }
  | { what: "less"; role: Role; source: Source };
export function partsOf(change: Change): ChangeParts {
  const [what, of, source] = change.split(":");
  switch (what) {
    case "take":
    case "freelance":
      return { what, role: of as Role };
    case "agent":
      return { what, desk: of as DeskName };
    case "less":
      return { what, role: of as Role, source: source as Source };
    default:
      return { what: "scrum" };
  }
}

/** Whether the agent can do more at a desk than it does, or is about to. */
export const canDoMore = (s: TeamState, desk: DeskName): boolean => {
  const levels = desk === "build" ? s.f.build : s.f.left[desk];
  const coming = s.setup.filter((job) => job.desk === desk).length;
  return s.level[desk] + coming < levels.length - 1;
};

export function isPossible(s: TeamState, change: Change): boolean {
  const parts = partsOf(change);
  const staying = s.people.filter(isStaying);
  switch (parts.what) {
    case "agent":
      return canDoMore(s, parts.desk);
    case "scrum":
      return !s.scrum;
    case "take":
      // Nobody is swapped for a colleague with the same job.
      return (
        staying.length < s.f.mostPeople &&
        !s.people.some(
          (person) =>
            person.role === parts.role &&
            person.source === "own" &&
            !isStaying(person) &&
            person.until >= s.day
        )
      );
    case "freelance":
      return staying.length < s.f.mostPeople;
    case "less":
      return (
        staying.length > 1 &&
        staying.some(
          ({ role, source }) => role === parts.role && source === parts.source
        )
      );
  }
}

/** Makes a change on the state's day. One that is not possible changes nothing. */
export function change(s: TeamState, id: Change): void {
  if (!isPossible(s, id)) return;
  const { f } = s;
  const parts = partsOf(id);
  s.made.push([s.day, id]);
  switch (parts.what) {
    case "take":
      join(
        s,
        parts.role,
        "own",
        s.day + (s.day === 0 ? f.firstTeamAfter : f.startAfter)
      );
      s.bill.hr += f.find;
      break;
    case "freelance":
      join(s, parts.role, "freelance", s.day);
      break;
    case "agent":
      // At Build a larger budget is enough; every other job has to be set up first.
      if (parts.desk === "build") s.level.build++;
      else s.setup.push({ desk: parts.desk, days: f.setup });
      break;
    case "scrum":
      s.scrum = true;
      break;
    case "less": {
      const leaver = s.people.findLast(
        (person) =>
          isStaying(person) &&
          person.role === parts.role &&
          person.source === parts.source
      );
      if (leaver) leaver.until = lastDayOf(leaver, s);
    }
  }
}
function lastDayOf({ source, from }: Person, { day, f }: TeamState): number {
  if (source === "freelance") return Math.max(day, from + f.freelanceMin);
  // Whoever has not come yet stays where they are.
  return from > day ? from : day + f.leaveAfter;
}

// ---- one day

/**
 * The company's own people take vacation and public holidays in whole weeks, one after the other, and
 * nobody in their first three weeks.
 */
function isOnVacation(f: Figures, person: Person, day: number): boolean {
  if (person.source !== "own") return false;
  const week = Math.floor((day - 1) / 7);
  if (week - Math.floor(person.from / 7) < 3) return false;
  return (week + 5 * person.seat) % f.vacationEvery === f.vacationEvery - 1;
}

/** Working days that one piece of a part takes at a desk today. */
function daysForPiece(s: TeamState, part: number, desk: DeskName): number {
  const days = PARTS[part]?.days[desk] ?? 0;
  const agent = s.f.build[s.level.build];
  if (!agent) return days;
  if (desk === "build") return days / agent.speed;
  const byPeople = days * (s.f.left[desk][s.level[desk]] ?? 1);
  return desk === "check" ? byPeople * agent.load : byPeople;
}

/** Working days of work that wait at a desk, for the people whose desk it is. */
export function waitingAt(
  s: TeamState,
  desk: DeskName,
  crew: readonly Person[] = teamOn(s)
): number {
  let days = 0;
  s.queue[desk].forEach((pieces, part) => {
    if (pieces > 1e-9) days += pieces * daysForPiece(s, part, desk);
  });
  const own = crew.filter(({ role }) => HOME[role] === desk).length;
  return days / (own || 0.5);
}

/** What the day costs, weekends included. */
function chargeDay(
  s: TeamState,
  crew: readonly Person[],
  isWorkday: boolean
): void {
  const { f, bill } = s;
  const ofMonth = 12 / 365;
  const vacation = 1 / f.vacationEvery;
  const trips = f.trip * f.tripsPerMonth;
  for (const { role, source, first } of crew) {
    const counts = !(f.paidAnyway || (f.twoPaidAnyway && first));
    if (source === "freelance") {
      // With their programs and trips.
      bill.freelancers +=
        (isWorkday ? f.freelance[role] : 0) +
        (f.applications + trips) * ofMonth;
    } else if (counts) {
      const pay = f.year[role] / 365;
      bill.pay += pay * (1 - vacation - f.sick);
      bill.vacation += pay * vacation;
      bill.sick += pay * f.sick;
      bill.contributions += pay * f.onTop;
      bill.office += f.office * ofMonth;
      bill.hr += f.hr * ofMonth;
      bill.courses += f.courses * ofMonth;
      bill.laptops += f.laptop * ofMonth;
      bill.applications += f.applications * ofMonth;
      bill.travel += trips * ofMonth;
    }
    if (counts) {
      bill.itManager += (f.year.manager * (1 + f.onTop) * f.managerShare) / 365;
      bill.support += f.support * ofMonth;
    }
  }
  if (s.scrum && !f.paidAnyway) {
    bill.scrumMaster += (f.year.scrum * (1 + f.onTop) * f.scrumPost) / 365;
  }
  bill.servers += (f.servers + (s.level.test > 0 ? f.testSystem : 0)) * ofMonth;
}

/** How much of the day each of the crew has for the program, after everything else. */
function timeForProgram(s: TeamState, crew: readonly Person[]): number[] {
  const { f, time } = s;
  if (s.scrum) {
    // Half a post that the other projects miss, too.
    const here = f.scrumPost * (1 - 1 / f.vacationEvery) * (1 - f.sick);
    time.paid += f.scrumPost;
    time.away += f.scrumPost - here;
    time.own += here;
    time.talk += here;
  }
  const perColleague = f.talk * (s.scrum ? 1 - f.scrumTakes : 1);
  const talk = Math.min(0.6, Math.max(0, crew.length - 1) * perColleague);
  const newcomers = crew.filter(({ full }) => full >= s.day).length;
  const seniors = crew.filter(({ role }) => role === "senior").length;
  return crew.map((person) => {
    const { role, source } = person;
    person.at = null;
    if (!person.trained && (role === "developer" || role === "senior")) {
      person.trained = true;
      person.courseDays += f.courseDays;
      s.bill.agentCourse += f.course;
    }
    time.paid++;
    if (isOnVacation(f, person, s.day)) {
      time.away++;
      person.at = "vacation";
      return 0;
    }
    const here = source === "freelance" ? 1 : 1 - f.sick;
    time.away += 1 - here;
    if (source === "own") time.own += here;
    if (person.courseDays > 0) {
      person.courseDays--;
      time.agent += here;
      person.at = "course";
      return 0;
    }
    time.talk += here * talk;
    const full = here * (1 - talk);
    let left = full;
    if (person.full >= s.day) left *= f.settleShare;
    if (role === "senior") {
      left *= 1 - Math.min(0.5, (f.mentor * newcomers) / seniors);
    }
    time.settling += full - left;
    return left;
  });
}

/** Handing a job to the agent comes before the day's work; developers do it, one job after the other. */
function setUpAgent(s: TeamState, crew: readonly Person[], left: number[]) {
  for (let job = s.setup[0]; job; job = s.setup[0]) {
    for (const role of ["developer", "senior"] as const) {
      for (const [i, person] of crew.entries()) {
        const free = left[i] ?? 0;
        if (job.days <= 1e-9 || person.role !== role || free <= 0) continue;
        const used = Math.min(free * 0.7, job.days);
        job.days -= used;
        left[i] = free - used;
        s.time.agent += used;
      }
    }
    if (job.days > 1e-9) return;
    s.level[job.desk]++;
    s.setup.shift();
  }
}

/** Lets one person work at a desk until their time or the work there is used up. Returns the days spent. */
function workAt(
  s: TeamState,
  desk: DeskName,
  person: Person,
  free: number
): number {
  const speed = s.f.help[person.role][desk];
  if (!speed || free <= 1e-9) return 0;
  const queue = s.queue[desk];
  let left = free;
  let spent = 0;
  for (let part = 0; part < queue.length && left > 1e-9; part++) {
    const waits = queue[part] ?? 0;
    if (waits <= 1e-9) continue;
    if (desk === "plan" && add(s.queue.build) >= s.f.ahead) break;
    const perPiece = daysForPiece(s, part, desk) / speed;
    const pieces = Math.min(waits, left / perPiece);
    queue[part] = waits - pieces;
    left -= pieces * perPiece;
    spent += pieces * perPiece;
    person.at ??= desk;
    passOn(s, desk, part, pieces);
  }
  return spent;
}
/** Finished work goes to the next desk; some of what is tested goes back to Build. */
function passOn(s: TeamState, desk: DeskName, part: number, pieces: number) {
  const put = (queue: number[], more: number) => {
    queue[part] = (queue[part] ?? 0) + more;
  };
  switch (desk) {
    case "plan":
      return put(s.queue.build, pieces);
    case "build":
      return put(s.queue.check, pieces);
    case "check":
      return put(s.queue.test, pieces);
    case "test":
      put(s.done, pieces * (1 - s.f.comesBack));
      put(s.queue.build, pieces * s.f.comesBack);
  }
}

const FROM_THE_END: readonly DeskName[] = ["test", "check", "build", "plan"];
/** Everybody works at their own desk first, then helps where most work waits. Returns the days spent writing. */
function workDay(s: TeamState, crew: readonly Person[], left: number[]) {
  let wrote = 0;
  const work = (desk: DeskName, i: number, person: Person) => {
    const spent = workAt(s, desk, person, left[i] ?? 0);
    left[i] = (left[i] ?? 0) - spent;
    if (desk === "build") wrote += spent;
  };
  for (const desk of FROM_THE_END) {
    crew.forEach((person, i) => {
      if (HOME[person.role] === desk) work(desk, i, person);
    });
  }
  for (let round = 0; round < 3 && add(left) > 1e-6; round++) {
    const byWaiting = DESK_NAMES.map((desk) => ({
      desk,
      days: waitingAt(s, desk, crew),
    })).sort((a, b) => b.days - a.days);
    for (const { desk } of byWaiting) {
      crew.forEach((person, i) => work(desk, i, person));
    }
  }
  return wrote;
}

/** Plays one day. */
export function tick(s: TeamState): void {
  const { f } = s;
  if (s.languages === "ahead" && s.day >= f.askDay) {
    s.languages = "asked";
    order(s, (part) => part.asked === true);
  }
  if (s.day === f.resigns && s.languages !== "unknown") {
    const leaver = s.people.find(
      (person) =>
        person.role === "developer" &&
        person.source === "own" &&
        isStaying(person) &&
        person.from <= s.day
    );
    if (leaver) leaver.until = s.day + 14;
  }
  s.day++;
  const isWorkday = (s.day - 1) % 7 < 5;
  const crew = teamOn(s, s.day);
  chargeDay(s, crew, isWorkday);
  if (!isWorkday) return;

  const left = timeForProgram(s, crew);
  setUpAgent(s, crew, left);
  const free = add(left);
  const wrote = workDay(s, crew, left);
  const idle = add(left);
  s.time.waiting += idle;
  s.time.program += free - idle;
  const perDay = ((f.build[s.level.build]?.month ?? 0) * 12) / 260 / f.writes;
  const otherJobs = s.level.plan + s.level.check + s.level.test;
  s.bill.agent += perDay * wrote * (1 + f.extraUse * otherJobs);
  if (
    s.finishedOn === null &&
    s.languages !== "ahead" &&
    s.pieces - add(s.done) < 0.5
  ) {
    s.finishedOn = s.day;
  }
}

/** Plays on to a day, or to the end if that comes first. */
export function runTo(s: TeamState, day: number): TeamState {
  while (s.day < day && s.finishedOn === null) tick(s);
  return s;
}

// ---- looking ahead

/** A forecast looks no further than this day. */
export const FAR = 520;
/** Where things lead if nothing more is decided. */
export interface Outlook {
  /** `Infinity` when the program is not done by day `FAR`. */
  day: number;
  cost: number;
  /** What others are paid, and the days of the company's own people. */
  out: number;
  days: number;
}
/** A copy to look ahead with. Before the request of day 14 nobody knows of it. */
export function lookAhead(s: TeamState): TeamState {
  const c = copyOf(s);
  if (c.languages === "ahead" && s.day < s.f.askDay) c.languages = "unknown";
  return c;
}
/**
 * Keeps the answer of a question that plays a game on. A state follows from its figures and the
 * changes made so far, and `keyOf` adds what else the answer depends on. What is kept goes with the
 * figures.
 */
export function keepByState<T>(
  question: (s: TeamState) => T,
  keyOf: (s: TeamState) => string | number
): (s: TeamState) => T {
  const kept = new WeakMap<Figures, Map<string, T>>();
  return (s) => {
    const answers = kept.get(s.f) ?? new Map<string, T>();
    kept.set(s.f, answers);
    const key = `${keyOf(s)} ${s.made.join(" ")}`;
    const known = answers.get(key);
    if (known !== undefined) return known;
    const answer = question(s);
    answers.set(key, answer);
    return answer;
  };
}
/**
 * Without another change the end is the same on whichever day it is looked up, except that before the
 * request nobody knows of it.
 */
export const outlookOf = keepByState(
  (s): Readonly<Outlook> => {
    const c = runTo(lookAhead(s), FAR);
    return {
      day: c.finishedOn ?? Infinity,
      cost: costOf(c),
      out: sumsOf(c).out,
      days: ownDaysOf(c),
    };
  },
  (s) =>
    s.day > FAR
      ? s.day
      : s.languages === "unknown" ||
          (s.languages === "ahead" && s.day < s.f.askDay)
        ? "unknown"
        : "known"
);
/** The same after one or more changes made today. */
export function outlookAfter(
  s: TeamState,
  changes: readonly Change[]
): Outlook {
  const c = copyOf(s);
  for (const id of changes) change(c, id);
  return outlookOf(c);
}
