// @vitest-environment node
import fs from "node:fs";
import path from "node:path";

import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

import {
  COST_RANGE,
  DESK_NAMES,
  FINISH_DAY,
  NEW_FINISH_DAY,
  NEW_HIGHEST_COST,
  NEW_TOTAL_COST,
  TOTAL_COST,
  halvornOn,
  type DeskName,
} from "../film/project";
import {
  FIGURES,
  GROUPS,
  MOST_ALONE,
  MOST_ALONE_MONTH,
  PARTS,
  figures,
  totalDays,
  usd,
  withOwnFigures,
  type FigureGroup,
  type Figures,
  type Role,
} from "./figures";
import {
  BEST,
  LAST_DAY,
  TAPPED,
  TEAMS,
  TEAM_IDS,
  cardOf,
  daysBetween,
  deskCardOf,
  replay,
  stateAt,
  type Choice,
  type Decisions,
  type TeamId,
} from "./game";
import {
  BILL_LINES,
  FAR,
  HOME,
  copyOf,
  costOf,
  groupsOf,
  inTens,
  lookAhead,
  outlookOf,
  ownDaysOf,
  partShares,
  partsOf,
  runTo,
  shareDone,
  start,
  sumsOf,
  teamOn,
  tick,
  waitingAt,
  type BillLine,
  type Change,
  type Outlook,
  type Person,
  type TeamState,
} from "./rules";
import { OWN_ROWS, understood } from "./own-numbers";
import { SWITCHES } from "./switches";
import {
  decisionsOf,
  everyGame,
  keyOf,
  type Game,
  type Stop,
} from "./fixtures/every-game";
import { TYPICAL } from "./fixtures/typical";
import * as words from "./words";

const LONG = 600_000;
const f = figures();
let stops: Stop[] = [];
let games: Game[] = [];

/** Every text in a value, however deep. */
function textsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value === null || typeof value !== "object") return [];
  return Object.values(value).flatMap(textsIn);
}
const dollarsIn = (text: string) =>
  [...text.matchAll(/-?\$([\d,]+)/g)].map(([, amount = ""]) =>
    Number(amount.replaceAll(",", ""))
  );

/** What a stop says without the answers and the bill. */
function stopTexts({ s, card, decisions }: Stop): string[] {
  const from = decisions.at(-1)?.[0] ?? 0;
  const { day } = s;
  return textsIn([
    words.halvornHead(day),
    words.yourHead(s),
    words.stopSpoken(s),
    words.standingText(card.now, s),
    words.whyText(s, card),
    words.daysSoFarText(s),
    words.happened(decisions, from, day, f),
    words.otherProjects("you", words.missingElsewhere(s)),
    words.underDesks(s).name + words.underDesks(s).text,
    DESK_NAMES.flatMap((desk) => [
      words.deskPeople(s, desk),
      words.deskRoles(s, desk),
      words.markText(s, desk),
      words.openedText(s, desk),
      words.halvornDesk(day, desk),
    ]),
    day === f.askDay ? words.requestText(s) : [],
    from > 0
      ? [words.sinceTexts, words.sinceSentence].map((text) =>
          text(
            words.sinceLastStop(
              stateAt(decisions, from, f, { beforeDeciding: true }),
              s
            )
          )
        )
      : [],
  ]);
}
const answersAt = (
  s: TeamState,
  offers: ReadonlyArray<{ id: Choice; spare?: true }>,
  mark: Parameters<typeof words.answerText>[2] = {}
) => offers.map(({ id, spare }) => words.answerText(s, id, { ...mark, spare }));
const answerTexts = ({ s, card }: Stop): string[] =>
  textsIn([
    answersAt(s, card.offers, {
      mark: card.kind === "late" ? card.desk : null,
    }),
    s.day === 0
      ? TEAM_IDS.flatMap((team) => [
          words.teamMonth(team),
          words.teamMonthShort(team),
        ])
      : DESK_NAMES.map((desk) =>
          answersAt(s, deskCardOf(s, desk).offers, { mark: desk })
        ),
  ]);
/** Every decision of every game, once, and the outlook before and after it. */
interface Tap {
  decisions: Decisions;
  /** After the decision. */
  s: TeamState;
  /** Before it; nothing before there is a team. */
  was: Outlook | null;
  now: Outlook;
}
let taps: Tap[] = [];
function everyTap(): Tap[] {
  const found = new Map<string, Tap>();
  for (const { decisions } of games) {
    for (const [i, [day]] of decisions.entries()) {
      const until = decisions.slice(0, i + 1);
      const key = keyOf(until);
      if (found.has(key)) continue;
      const s = stateAt(until, day, f);
      const was =
        i > 0 ? outlookOf(stateAt(decisions.slice(0, i), day, f)) : null;
      found.set(key, { decisions: until, s, was, now: outlookOf(s) });
    }
  }
  return [...found.values()];
}
function ledText({ decisions, was, now }: Tap): string {
  if (was) return words.ledTo(was, now);
  const team = TEAM_IDS.find((id) => id === decisions[0]?.[1][0]) ?? "two";
  return words.teamLedTo(team, now);
}
/** What the last screen says about the result, without the bills and the list. */
const endTexts = ({ decisions, end }: Game): string[] =>
  textsIn([
    words.resultLines(end),
    words.perDayTexts(end),
    words.scoreText(decisions),
    words.scoreText(decisions, { isOwnGame: false }),
    words.whereDaysWentText(end),
    words.decisionsText(decisions, end),
    words.lastTime({ day: end.finishedOn, cost: costOf(end) }),
  ]);
/** Two changes at one stop, a late game with none, and the games of the pictures. */
const ADVISED: readonly Decisions[] = [
  ...Object.values(TYPICAL),
  decisionsOf("0 two | 14 agent:build | 42 take:tester | 70 -"),
  decisionsOf(
    "0 six | 14 agent:check | 42 less:developer:own | 70 agent:build | 98 freelance:tester+less:product:own"
  ),
];
const fixedTexts = () =>
  textsIn(Object.values(words).filter((value) => typeof value !== "function"));
const firstScreen = () => [
  ...textsIn(words.FIRST),
  words.firstHint(),
  words.figuresCount(),
];

let atStops: string[] = [];
let answers: string[] = [];
let led: string[] = [];
let atEnd: string[] = [];
let advice: string[] = [];
let bills: string[] = [];
let other: string[] = [];
/** Everything but the list of figures. */
let all: string[] = [];
const list = FIGURES.flatMap(({ label, shown, basis, whatIf }) =>
  textsIn([label, shown, basis, whatIf?.label])
).concat(Object.values(GROUPS));

beforeAll(() => {
  ({ stops, games } = everyGame(f));
  const later = stops.filter(({ s }) => s.day > 0);
  const unique = (texts: string[]) => [...new Set(texts)];
  atStops = unique(later.flatMap(stopTexts));
  answers = unique(stops.flatMap(answerTexts));
  taps = everyTap();
  led = unique(taps.map(ledText));
  atEnd = unique(games.flatMap(endTexts));
  advice = unique(
    ADVISED.flatMap((decisions) =>
      textsIn([
        words.adviceText(decisions, f).text,
        words.decidesTexts(decisions, f),
      ])
    )
  );
  bills = unique(
    [...later.map(({ s }) => s), ...games.map(({ end }) => end)].flatMap((s) =>
      textsIn(words.yourBill(s))
    )
  );
  other = unique([
    ...fixedTexts(),
    ...firstScreen(),
    ...SWITCHES.map(({ label }) => label),
    words.bestGameText(),
    words.smallProgramText(),
    words.figuresIntro(),
    ...FIGURES.flatMap((row) => [words.originText(row), words.readText(row)]),
    ...Object.keys(GROUPS).map((id) => words.groupText(id as FigureGroup)),
    ...OWN_ROWS.flatMap((row) => [
      words.ownRangeText(row),
      ...["", "x", "1", "-1", "1.5", "999999"].map((text) =>
        words.ownFieldText(row, understood(row, text))
      ),
    ]).filter((text) => !text.includes("%")),
    words.ownResultText(
      { day: 141, cost: 253_650 },
      { day: null, cost: 400_000 }
    ),
    words.ownResultText({ day: 141, cost: 253_650 }, null),
    words.heldText(14, ["take:tester", "agent:plan"]),
    words.backToDay(42),
    words.happenedSince(14),
    words.betterButton(true),
    words.betterButton(false),
    words.copyYourself("https://qontinui.io/play"),
    ...[0, 20, 148].map(words.ownerSoFar),
  ]);
  all = unique([
    ...atStops,
    ...answers,
    ...led,
    ...atEnd,
    ...advice,
    ...bills,
    ...other,
  ]);
}, LONG);

const matching = (texts: readonly string[], pattern: RegExp) =>
  texts.filter((text) => pattern.test(text));
const sentencesOf = (texts: readonly string[]) =>
  texts.flatMap((text) => text.split(/(?<=[.?!:])\s+/));

describe("every sentence", () => {
  it("is found", () => {
    for (const texts of [atStops, answers, led, atEnd, advice, bills, other]) {
      expect(texts.length).toBeGreaterThan(10);
    }
  });
  it("is whole: no gap where a number or a word is missing", () => {
    expect(
      matching(
        [...all, ...list],
        /undefined|null|NaN|Infinity|\[object|\$\{| {2}|\s[.,;:]|\b1 (days|weeks|months|tasks|people|problems)\b/
      )
    ).toEqual([]);
  });
  it("makes none of the promises that an advertiser has to prove", () => {
    expect(
      matching([...all, ...list], /\b(save|guarantee|proven|benchmark)\b/i)
    ).toEqual([]);
  });
  it("says what somebody was saved only below the result", () => {
    expect(matching(atEnd, /saved you/).length).toBeGreaterThan(0);
    const elsewhere = [atStops, answers, led, advice, bills, other, list];
    expect(matching(elsewhere.flat(), /saved you/i)).toEqual([]);
    for (const { end } of games) {
      expect(words.resultLines(end).join(" ")).not.toMatch(/saved/i);
      expect(words.perDayTexts(end).rest).not.toMatch(/saved/i);
    }
  });
  it("has a percent sign only for the share done, in the bill, and for more use of the agent", () => {
    const isDone = (text: string) => /^\d+% done$/.test(text);
    const isMoreUse = (text: string) =>
      text.replace("the AI agent costs 20% more", "").includes("%") === false;
    expect(
      [...atStops, ...led, ...atEnd, ...advice, ...other].filter(
        (text) => text.includes("%") && !isDone(text)
      )
    ).toEqual([]);
    expect(answers.filter((text) => !isMoreUse(text))).toEqual([]);
  });
  it("leaves it to nobody to think that no people work at Qontinui", () => {
    const sentences = sentencesOf([...all, ...list]);
    expect(
      sentences.filter(
        (text) =>
          /\b(nobody|no one|no (people|person|human|humans))\b|without (any )?(people|humans)\b/i.test(
            text
          ) && /Qontinui|\bour (side|agents)\b/i.test(text)
      )
    ).toEqual([]);
    expect(matching([...all, ...list], /People at Qontinui/).length).toBe(2);
  });
  it("calls no price invented", () => {
    // Clause by clause: "its price is ours, and its days are invented" is fine.
    const clauses = [...all, ...list].flatMap((text) => text.split(/[.,;:?!]/));
    expect(matching(clauses, /\bprice\b/i).length).toBeGreaterThan(10);
    expect(
      clauses.filter((text) => /\bprice/i.test(text) && /invent/i.test(text))
    ).toEqual([]);
  });
  it("claims for no price that nothing comes on top", () => {
    expect(
      matching([...all, ...list], /\b(every|all)[\s-]*(thing\s+)?inclu/i)
    ).toEqual([]);
  });
  it("speaks of hiring only where everybody would have to be hired", () => {
    const hired = matching([...all, ...list], /\bhir(e|es|ed)\b/i);
    const hiring = FIGURES.find(({ id }) => id === "hiring");
    expect(hired.sort()).toEqual(
      [
        SWITCHES.find(({ id }) => id === "hire")?.label ?? "",
        hiring?.whatIf?.label ?? "",
      ].sort()
    );
    expect(hiring?.label).toBe("Hiring");
  });
});

describe("the price", () => {
  it("is the one we ask, on the first and on the last screen", () => {
    const { advertising, price, halvorn } = words.FIRST;
    expect(advertising).toMatch(/^Advertising\b.*\bfor businesses only\./);
    expect(price.first).toBe(
      `About ${usd(TOTAL_COST)} plus VAT is the price we really ask`
    );
    expect(price.rest).toMatch(/^, from businesses only: an estimate,/);
    expect(price.rest).toContain(`never above ${usd(COST_RANGE[1])}`);
    for (const text of [halvorn.narrow, halvorn.wide]) {
      expect(text).toContain(`for about ${usd(TOTAL_COST)} plus VAT`);
    }
    expect(words.OUR_PRICE).toMatch(
      /^\$45,500 plus VAT is the price we ask for building this program, as an estimate:/
    );
    expect(textsIn(words.TERMS).join(" ")).toContain(
      `${usd(COST_RANGE[1])} as first ordered, ${usd(NEW_HIGHEST_COST)} with the two languages`
    );
  });
  it("goes to us, and every stop and every day of the clock says so", () => {
    for (let day = 0; day <= NEW_FINISH_DAY; day++) {
      const { paid, ownDays, inAll, inAllShort } = words.halvornHead(day);
      expect(paid).toEqual({ amount: usd(halvornOn(day).bill), whom: "to us" });
      expect(ownDays).toEqual({ amount: "0 days", whose: "of its people" });
      const price = usd(day < f.askDay ? TOTAL_COST : NEW_TOTAL_COST);
      expect(inAllShort).toBe(`Price: ${price} plus VAT`);
      expect(inAll).toMatch(/ in all, plus VAT$/);
      expect(inAll).toContain(price);
    }
    for (const { s } of stops) expect(words.stopSpoken(s)).toContain(" to us,");
  });
});

describe("the two companies", () => {
  it("have the same head at every stop: what others are paid, and the days of the own people", () => {
    for (const { s } of stops) {
      const you = words.yourHead(s);
      const out = usd(inTens(sumsOf(s)).out);
      const ownDays = words.days(ownDaysOf(s));
      expect(Object.keys(you)).toEqual(Object.keys(words.halvornHead(s.day)));
      expect(you.paid).toEqual({ amount: out, whom: "to others" });
      expect(you.ownDays).toEqual({ amount: ownDays, whose: "of your people" });
      expect(you.inAll).toBe(`Bill so far: ${usd(costOf(s))}`);
      expect(words.stopSpoken(s)).toContain(
        `You: ${out} to others, and ${ownDays} of your people.`
      );
    }
  });
  it("have the same form of result, whoever was first", () => {
    const lines = games.map(
      ({ end }) => [end.finishedOn ?? NaN, words.resultLines(end)[1]] as const
    );
    const template = (text: string) =>
      text.replace(/^(You were|Halvorn was) /, "… ").replace(/\d+/g, "N");
    const notBoth = lines.filter(([day]) => day !== NEW_FINISH_DAY);
    expect(new Set(notBoth.map(([, text]) => template(text)))).toEqual(
      new Set(["… done first: day N against day N."])
    );
    for (const [day, text] of notBoth) {
      const isFirst = day < NEW_FINISH_DAY;
      expect(text.startsWith(isFirst ? "You were" : "Halvorn was")).toBe(true);
      const [first, second] = [...text.matchAll(/\d+/g)].map(Number);
      expect([first, second]).toEqual(
        [day, NEW_FINISH_DAY].sort((a, b) => a - b)
      );
    }
  });
  it("have bills with the same two sums", () => {
    const end = replay(TYPICAL.first);
    const yours = words.yourBill(end);
    expect(yours.map(({ sum }) => sum)).toEqual(
      words.HALVORN_BILL.map(({ sum }) => sum)
    );
    expect(yours.map(({ name }) => name)).toEqual([
      "Paid to others",
      "Time of your own people",
    ]);
    expect(words.HALVORN_BILL.map(({ name }) => name)).toEqual([
      "Paid to others",
      "Time of its own people",
    ]);
    const [out, own] = words.HALVORN_BILL;
    expect([out?.amount, own?.amount]).toEqual([NEW_TOTAL_COST, 0]);
    expect(out?.lines.reduce((sum, { amount }) => sum + amount, 0)).toBe(
      NEW_TOTAL_COST
    );
  });
  it("are compared by what they paid others, and by the days of the player's people", () => {
    const forms = new Set<string>();
    for (const { end } of games) {
      const [, , money] = words.resultLines(end);
      const { bold, rest } = words.perDayTexts(end);
      const less = NEW_TOTAL_COST - inTens(sumsOf(end)).out;
      const given = `gave ${words.days(ownDaysOf(end))} of your people`;
      if (Math.abs(less) < 500) {
        forms.add("same");
        expect(money).toBe(
          `You paid about as much as Halvorn, and ${given} on top.`
        );
        expect(bold).toContain("unless your people had nothing else to do");
      } else if (less > 0) {
        forms.add("less");
        expect(money).toBe(
          `You paid ${usd(less)} less than Halvorn, but ${given}.`
        );
        expect(bold).toContain(
          `saved you $${Math.round(less / ownDaysOf(end))}.`
        );
      } else {
        forms.add("more");
        expect(money).toBe(
          `You paid ${usd(-less)} more than Halvorn, and ${given} on top.`
        );
        expect(bold).toContain("even if your people had nothing else to do");
      }
      const { own } = sumsOf(end);
      expect(rest).toContain(`about ${usd(own / end.time.own)}: `);
      expect(rest).toContain(
        `${usd(groupsOf(end).people / end.time.own)} for pay, days off and contributions`
      );
      expect(rest).toContain(
        `your program cost ${usd(costOf(end))}, and Halvorn's ${usd(NEW_TOTAL_COST)}.`
      );
    }
    expect(forms).toEqual(new Set(["same", "less", "more"]));
  });
});

describe("an answer", () => {
  it("names neither the day nor the total it leads to", () => {
    expect(
      matching(answers, /\bday \d|in all\b|\bon time\b|finish on/i)
    ).toEqual([]);
    for (const { s, card } of stops) {
      for (const offer of card.offers) {
        const text = textsIn(words.answerText(s, offer.id)).join(" ");
        expect(dollarsIn(text)).not.toContain(dollarsIn(usd(offer.cost))[0]);
      }
    }
  });
  it("says what it costs, and a person's answer also when they start", () => {
    for (const { s, card } of stops) {
      if (card.kind === "team") continue;
      for (const { id } of card.offers) {
        const { details } = words.answerText(s, id);
        expect(details, id).toMatch(/\$[\d,]+ |\d+% more/);
        if (/^(take|freelance)/.test(id)) {
          expect(details, id).toMatch(/\. Here (in|tomorrow)\b.*full speed in/);
        }
      }
    }
  });
  it("leads first to a day, the whole amount, the amount paid to others and the days of the own people", () => {
    for (const team of TEAM_IDS) {
      const now = outlookOf(stateAt([[0, [team]]], 0, f));
      const text = words.teamLedTo(team, now);
      expect(text).toContain(`you finish on day ${now.day}, `);
      expect(text).toContain(
        `${Math.abs(now.day - FINISH_DAY)} days ${now.day > FINISH_DAY ? "after" : "before"} Halvorn, for ${usd(now.cost)} in all: `
      );
      expect(text).toContain(`: ${usd(now.out)} to others (`);
      expect(text).toContain(`the rest is ${now.days} days of your people.`);
    }
  });
  it(
    "leads later to a day and a total, and to the difference of the two totals the page shows",
    () => {
      let named = 0;
      for (const { s, was, now } of taps) {
        if (!was) continue;
        const text = words.ledTo(was, now);
        if (!Number.isFinite(was.day + now.day)) {
          expect(text).toContain(Number.isFinite(now.day) ? "Now" : "not done");
          continue;
        }
        expect(text).toContain(
          `on day ${now.day}, for ${usd(now.cost)} in all`
        );
        const [before = NaN] = dollarsIn(words.standingText(was, s));
        const [total = NaN, difference = 0] = dollarsIn(text);
        expect(Math.abs(total - before), text).toBe(difference);
        const short = dollarsIn(words.ledToShort(was, now));
        expect(short).toEqual(difference ? [difference] : []);
        named++;
      }
      expect(named).toBeGreaterThan(1_000);
    },
    LONG
  );
  it("says at another desk than the marked one how it helps there", () => {
    const s = stateAt(TYPICAL.first, 14, f, { beforeDeciding: true });
    const at = (id: Choice) =>
      words.answerText(s, id, { mark: "build" }).details;
    expect(at("agent:check")).toMatch(/^So your people can write\. /);
    expect(at("freelance:senior")).toMatch(
      /^Checks code, so others can write\. You pay /
    );
    expect(at("take:developer")).toMatch(
      /^Your third developer\. Their time: /
    );
  });
});

describe("a number in a sentence", () => {
  /** What a reader sees of digits that no state gives: facts of the outside world. */
  const TYPED = [/about 100 people/, /from day 0, planning/];
  it.each(["words.ts", "switches.ts"])(
    "is never typed by hand in %s",
    (file) => {
      const source = ts.createSourceFile(
        file,
        fs.readFileSync(path.resolve(__dirname, file), "utf8"),
        ts.ScriptTarget.Latest,
        true
      );
      const typed: string[] = [];
      let seen = 0;
      const visit = (node: ts.Node) => {
        if (
          ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) ||
          ts.isTemplateTail(node)
        ) {
          seen++;
          if (
            /\d/.test(node.text) &&
            !TYPED.some((known) => known.test(node.text))
          ) {
            typed.push(node.text);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      expect(seen).toBeGreaterThan(20);
      expect(typed).toEqual([]);
    }
  );

  /** A number that rounding may move by less than one, because it has to add up with others. */
  interface About {
    about: number;
  }
  type Shown = string | number | About;
  const about = (value: number): About => ({ about: value });
  const SMALL = ["two", "three", "four", "five", "six", "seven", "eight"];
  const WORDS = [...SMALL, "nine", "ten", "eleven", "twelve"];
  const ORDINALS = [
    ...["second", "third", "fourth", "fifth", "sixth", "seventh"],
    ...["eighth", "ninth", "tenth", "eleventh", "twelfth"],
  ];
  /** Every number of a text in order, written in digits or as a word: "$1,230", "12%", "28", "number 3". */
  const NUMBER = new RegExp(
    `\\$\\d+(?:,\\d+)*|\\d[\\d,.]*%|\\d+|\\b(${[...WORDS, ...ORDINALS].join("|")})\\b(?! of a post)`,
    "gi"
  );
  const numbersIn = (text: string): string[] =>
    (text.match(NUMBER) ?? []).map((found) => {
      const word = WORDS.indexOf(found.toLowerCase());
      const ordinal = ORDINALS.indexOf(found.toLowerCase());
      if (word >= 0) return String(word + 2);
      return ordinal >= 0 ? nth(ordinal + 2) : found;
    });
  /** "third", as `numbersIn` returns it. */
  const nth = (n: number) => `number ${n}`;
  /** "no" and "one" are words in other places, too, so they do not count as numbers. */
  const inWords = (n: number): Shown[] => (n > 1 ? [n] : []);
  const isShown = (text: string, expected: readonly Shown[]) => {
    const found = numbersIn(text);
    return (
      found.length === expected.length &&
      expected.every((wanted, i) =>
        typeof wanted === "object"
          ? Math.abs(Number(found[i]) - wanted.about) < 1
          : found[i] === String(wanted)
      )
    );
  };
  /** For what is compared a hundred thousand times: `expect` would take most of the time. */
  const must = (isTrue: boolean, what: string) => {
    if (!isTrue) throw new Error(what);
  };
  /** A sentence and the numbers that belong in it, worked out from the state without `words.ts`. */
  type Said = readonly [text: string, numbers: readonly Shown[]];

  const hundreds = (amount: number) => usd(Math.round(amount / 100) * 100);
  const tens = (amount: number) => Math.round(amount / 10) * 10;
  /** Whole weeks, or days. */
  const span = (n: number) => (n % 7 ? n : n / 7);
  const percent = (share: number) =>
    `${Math.min(100, Math.floor(100 * share))}%`;
  const halvornsDay = (day: number) =>
    day < f.askDay ? FINISH_DAY : NEW_FINISH_DAY;
  const readyOf = (shares: readonly number[]) =>
    shares.filter((share) => share > 0.98).length;
  /** What waits at a desk in two weeks, in days of work for its people. */
  const waitingSoon = (s: TeamState, desk: DeskName) =>
    waitingAt(runTo(lookAhead(s), s.day + 14), desk);
  const comingTo = (s: TeamState, desk: DeskName) =>
    s.people.filter(
      ({ role, from, until }) =>
        HOME[role] === desk && from >= Math.max(1, s.day) && until > from
    );
  const atDesk = (s: TeamState, desk: DeskName) =>
    s.people.filter(
      ({ role, from, until }) =>
        HOME[role] === desk &&
        from < Math.max(1, s.day) &&
        until >= Math.max(1, s.day)
    );
  /** The first later day on which somebody is not on vacation. */
  function backAgain(s: TeamState, person: Person): number {
    const i = s.people.indexOf(person);
    const then = copyOf(s);
    do tick(then);
    while (then.people[i]?.at === "vacation");
    // A vacation begins on a Monday and lasts a week.
    must(then.day % 7 === 1, `back on day ${then.day}`);
    return then.day;
  }
  const isCoder = ({ role }: { role: Role }) =>
    role === "developer" || role === "senior";

  /** A month of somebody's time: the lines of the bill that grow with them. */
  function monthOf(own: Figures, role: Role): number {
    const manager = (own.year.manager / 12) * own.managerShare;
    const desk = own.office + own.laptop + own.courses + own.applications;
    return (
      (own.year[role] / 12 + manager) * (1 + own.onTop) +
      desk +
      own.hr +
      own.support +
      own.trip * own.tripsPerMonth
    );
  }
  const freelanceMonth = (own: Figures, role: Role) =>
    (own.freelance[role] * 260) / 12 +
    own.applications +
    own.trip * own.tripsPerMonth;
  /** Which one the next of them is; nothing for the first. */
  function nextOf(s: TeamState, isSame: (person: Person) => boolean): Shown[] {
    const staying = s.people.filter(
      (person) => person.until === Infinity && isSame(person)
    );
    return staying.length > 0 ? [nth(staying.length + 1)] : [];
  }
  function answerNumbers(s: TeamState, id: Change): Shown[] {
    const { f: own } = s;
    const parts = partsOf(id);
    switch (parts.what) {
      case "take":
        return [
          ...nextOf(s, ({ role }) =>
            parts.role === "developer" ? isCoder({ role }) : role === parts.role
          ),
          hundreds(monthOf(own, parts.role)),
          ...(own.startAfter ? [span(own.startAfter)] : []),
          ...(own.settle ? [span(own.startAfter + own.settle)] : []),
        ];
      case "freelance":
        return [
          ...nextOf(
            s,
            ({ role, source }) => role === parts.role && source === "freelance"
          ),
          hundreds(freelanceMonth(own, parts.role)),
          ...(own.freelanceSettle ? [span(own.freelanceSettle)] : []),
        ];
      case "less":
        return parts.source === "freelance"
          ? [hundreds(freelanceMonth(own, parts.role))]
          : [span(own.leaveAfter), hundreds(monthOf(own, parts.role))];
      case "scrum":
        return [
          hundreds(((own.year.scrum * (1 + own.onTop)) / 12) * own.scrumPost),
        ];
      case "agent": {
        if (parts.desk !== "build") {
          const more = `${Math.round(100 * own.extraUse)}%`;
          const servers = parts.desk === "test" ? [usd(own.testSystem)] : [];
          return [own.setup, more, ...servers];
        }
        const [now, next] = own.build.slice(s.level.build);
        const writers = s.people.filter(
          (person) =>
            isCoder(person) && person.from <= s.day && person.until > s.day
        ).length;
        return [
          usd(next?.month ?? NaN),
          usd(now?.month ?? NaN),
          ...inWords(writers),
        ];
      }
    }
  }
  function ledNumbers(was: Outlook, now: Outlook): Shown[] {
    if (!Number.isFinite(now.day)) return [FAR];
    if (!Number.isFinite(was.day)) return [now.day, usd(now.cost)];
    const moved = Math.abs(now.day - was.day);
    const more = Math.abs(tens(now.cost) - tens(was.cost));
    return [
      ...(moved ? [moved] : []),
      now.day,
      usd(now.cost),
      ...(more ? [usd(more)] : []),
    ];
  }

  function headSaid(s: TeamState): Said[] {
    const head = words.yourHead(s);
    return [
      [
        head.done,
        [s.finishedOn === null ? percent(shareDone(s)) : s.finishedOn],
      ],
      [
        head.doneShort,
        [s.finishedOn === null ? percent(shareDone(s)) : "100%"],
      ],
      [head.partsReady, [readyOf(partShares(s)), PARTS.length]],
      [head.paid.amount, [usd(inTens(sumsOf(s)).out)]],
      [head.ownDays.amount, [ownDaysOf(s)]],
      [head.inAll, [usd(costOf(s))]],
      [head.inAllShort, [usd(costOf(s))]],
    ];
  }
  /**
   * Each amount of the bill is its own, to the $10 in which it is shown; the largest of a group takes
   * what rounding leaves, so that the rows add up.
   */
  function checkAmounts(s: TeamState): void {
    const near = (shown: number, exact: number, name: string, by = 10) =>
      must(Math.abs(shown - exact) <= by, `${name}: ${shown}, not ${exact}`);
    const bill = words.yourBill(s);
    const groups = bill.flatMap((sum) => sum.groups);
    const lines = groups.flatMap((group) => group.lines);
    for (const { sum, amount } of bill) near(amount, sumsOf(s)[sum], sum);
    for (const group of groups) {
      const largest = Math.max(...group.lines.map(({ line }) => s.bill[line]));
      for (const { line, name, amount } of group.lines) {
        const exact = s.bill[line];
        must(name === words.LINE_NAME[line], `${line} is called ${name}`);
        near(amount, exact, line, exact === largest ? 20 : 10);
      }
    }
    const shown = lines.map(({ line }) => line).sort();
    const due = BILL_LINES.filter((line) => s.bill[line] > 1).sort();
    must(shown.join() === due.join(), `the lines ${shown.join()}`);
  }
  /** How far Halvorn is, by the days of work in its parts. */
  function halvornSaid(day: number): Said[] {
    const head = words.halvornHead(day);
    const { bill, parts } = halvornOn(day);
    let all = 0;
    let done = 0;
    PARTS.forEach(({ name, pieces, days }, i) => {
      const work = pieces * (days.plan + days.build + days.check + days.test);
      must(parts[i]?.name === name, `${parts[i]?.name} is not ${name}`);
      all += work;
      done += work * (parts[i]?.done ?? NaN);
    });
    const isDone = day >= NEW_FINISH_DAY;
    const price = usd(day < f.askDay ? TOTAL_COST : NEW_TOTAL_COST);
    return [
      [head.done, [isDone ? NEW_FINISH_DAY : percent(done / all)]],
      [head.doneShort, [isDone ? "100%" : percent(done / all)]],
      [head.partsReady, [readyOf(parts.map((part) => part.done)), 7]],
      [head.paid.amount, [usd(bill)]],
      [head.ownDays.amount, [0]],
      [head.inAll, isDone ? [price] : [usd(bill), price]],
      [head.inAllShort, [price]],
    ];
  }
  /** As `ledNumbers`, without the day and the total. */
  function ledShortNumbers(was: Outlook, now: Outlook): Shown[] {
    if (!Number.isFinite(now.day)) return [FAR];
    if (!Number.isFinite(was.day)) return [now.day];
    const moved = Math.abs(now.day - was.day);
    const more = Math.abs(tens(now.cost) - tens(was.cost));
    return [...(moved ? [moved] : []), ...(more ? [usd(more)] : [])];
  }
  /** The numbers in the explanation of a line. */
  function lineNumbers(own: Figures, line: BillLine): Shown[] {
    const trips = Math.round(12 * own.tripsPerMonth);
    const ofLine: Partial<Record<BillLine, Shown[]>> = {
      laptops: [3],
      courses: [usd(own.courses)],
      travel: inWords(trips),
      itManager:
        own.managerShare === 0.1
          ? []
          : [`${Math.round(100 * own.managerShare)}%`],
      agentCourse: [usd(own.course), own.courseDays],
      servers: [
        usd(own.servers),
        ...(own.testSystem === own.servers ? [] : [usd(own.testSystem)]),
      ],
    };
    return ofLine[line] ?? [];
  }
  function billSaid(s: TeamState): Said[] {
    checkAmounts(s);
    const each = usd(sumsOf(s).own / s.time.own);
    return words
      .yourBill(s)
      .flatMap(({ sum, text, groups }): Said[] => [
        [
          text,
          sum === "out"
            ? []
            : [ownDaysOf(s), ...(s.finishedOn === null ? [] : [each])],
        ],
        ...groups.flatMap(({ lines }) =>
          lines.map((row): Said => [row.text, lineNumbers(s.f, row.line)])
        ),
      ]);
  }
  function deskSaid(s: TeamState, desk: DeskName): Said[] {
    const starts = comingTo(s, desk).map(({ from }) => from + 1);
    const here = atDesk(s, desk);
    const gone = here.filter(({ at }) => at === "vacation");
    const back = gone.map((person) => backAgain(s, person));
    const dates = [...new Set(back)];
    const countOf = (source: Person["source"], people = here) =>
      people.filter((person) => person.source === source).length;
    const there = here.filter(({ at }) => at !== "vacation");
    const roles = words.deskRoles(s, desk);
    const tasks = Math.round(
      desk === "plan"
        ? s.queue.plan.reduce((all, pieces) => all + pieces, 0)
        : waitingSoon(s, desk)
    );
    const isPile = desk === "plan" || waitingSoon(s, desk) >= 3;
    const mark = words.markText(s, desk);
    return [
      // Nobody who is there already starts later, so the days back come first.
      [words.deskPeople(s, desk).join(", "), [...back, ...starts]],
      [
        roles.short,
        [
          ...[countOf("own", there), countOf("freelance", there)].filter(
            (n) => n > 1
          ),
          ...(there.length === 0 && gone.length ? [gone.length] : []),
          ...(starts.length ? [starts.length] : []),
        ],
      ],
      [
        roles.long,
        [
          ...[countOf("own"), countOf("freelance")].filter((n) => n > 1),
          ...(gone.length && here.length > 1 ? [gone.length] : []),
          ...(starts.length ? [starts.length] : []),
        ],
      ],
      [roles.away, dates],
      [words.openedText(s, desk), back],
      [mark.short, isPile ? (desk === "plan" ? [tasks] : [2, tasks]) : []],
      [mark.long, isPile ? (desk === "plan" ? [tasks] : [2, tasks]) : []],
      ...deskCardOf(s, desk).offers.flatMap(({ id }): Said[] => {
        const answer = words.answerText(s, id, { mark: desk });
        return [
          [answer.title, []],
          [answer.details, answerNumbers(s, id)],
        ];
      }),
    ];
  }
  function daysSaid(s: TeamState): Said[] {
    const { program, talk, settling, agent, waiting } = s.time;
    const sum = program + talk + settling + agent + waiting;
    const whole = Math.round(sum + 1e-9);
    if (s.finishedOn === null) {
      return [[words.daysSoFarText(s), [whole, about(program)]]];
    }
    const text = words.whereDaysWentText(s);
    const named = [
      ["the AI agent (training and setup)", agent],
      ["meetings and questions", talk],
      ["getting to know the program", settling],
      ["waiting for work", waiting],
    ] as const;
    const numbers = numbersIn(text).map(Number);
    const shown = named.map(([name, exact]) => {
      const [, days = "0"] = text.split(`${name} `)[1]?.match(/^(\d+)/) ?? [];
      expect(Math.abs(Number(days) - exact), name).toBeLessThan(1);
      return Number(days);
    });
    const inProgram = numbers[1] ?? NaN;
    expect(shown.reduce((all, days) => all + days, inProgram)).toBe(whole);
    const size = Math.round(totalDays(s.f));
    return [
      [
        text,
        [
          whole,
          about(program),
          ...shown.filter((days) => days > 0).sort((a, b) => b - a),
          ...(inProgram > size ? [inProgram, size] : []),
        ],
      ],
    ];
  }
  /** What a stop says, before or after a decision of its day. */
  function stopSaid(s: TeamState): Said[] {
    const card = cardOf(s);
    const { now } = card;
    const out = usd(inTens(sumsOf(s)).out);
    const price = usd(halvornOn(s.day).bill);
    const late = Math.abs(now.day - halvornsDay(s.day));
    const coming = card.kind === "late" ? comingTo(s, card.desk) : [];
    const why = words.whyText(s, card);
    const said: Said[] = [
      ...headSaid(s),
      ...billSaid(s),
      ...daysSaid(s),
      ...DESK_NAMES.flatMap((desk) => deskSaid(s, desk)),
      [words.stopSpoken(s), [s.day, price, out, ownDaysOf(s)]],
      [
        words.standingText(now, s),
        Number.isFinite(now.day)
          ? [now.day, ...(late ? [late] : []), usd(now.cost)]
          : [FAR],
      ],
      [
        why,
        /people catch up/.test(why)
          ? inWords(teamOn(s).length)
          : coming.slice(0, 1).map(({ from }) => from + 1),
      ],
      ...(card.kind === "team" ? [] : card.offers).flatMap((offer): Said[] => [
        [
          words.answerText(s, offer.id, { spare: offer.spare }).details,
          answerNumbers(s, offer.id),
        ],
        [words.ledTo(now, offer), ledNumbers(now, offer)],
      ]),
    ];
    if (s.day === s.f.askDay && s.languages === "ahead") {
      const without = outlookOf({ ...s, languages: "unknown" });
      const more = now.day - without.day;
      said.push([
        words.requestText(s).rest,
        [
          NEW_FINISH_DAY - FINISH_DAY,
          usd(NEW_TOTAL_COST - TOTAL_COST),
          usd(NEW_TOTAL_COST),
          ...(Number.isFinite(more)
            ? [more, usd(now.cost - without.cost)]
            : []),
        ],
      ]);
    }
    return said;
  }
  /** What the last screen says. */
  function endSaid(s: TeamState, decisions: Decisions): Said[] {
    const { f: own } = s;
    const day = s.finishedOn;
    const ownDays = ownDaysOf(s);
    // What was decided before the program was ready.
    const made = decisions
      .filter(([on]) => on < (day ?? Infinity))
      .flatMap(([, choices]) => choices);
    const exact = NEW_TOTAL_COST - inTens(sumsOf(s)).out;
    const less = Math.abs(exact) < 500 ? 0 : exact;
    const [, first, money] = words.resultLines(s);
    const { bold, rest } = words.perDayTexts(s);
    const saved = Math.round(less / ownDays);
    const aYear = 260 * (1 - 1 / own.vacationEvery) * (1 - own.sick);
    const months = Math.round(ownDays / (aYear / 12));
    const spent = [usd(costOf(s)), usd(NEW_TOTAL_COST)];
    const alone = replay(decisions, { ...own, ...MOST_ALONE });
    const [price, agent, people, size] = words.decidesTexts(decisions, own);
    return [
      ...headSaid(s),
      ...billSaid(s),
      ...daysSaid(s),
      [
        first,
        day === null
          ? [NEW_FINISH_DAY, LAST_DAY]
          : day === NEW_FINISH_DAY
            ? [day]
            : [day, NEW_FINISH_DAY].sort((a, b) => a - b),
      ],
      [money, [...(less ? [usd(Math.abs(less))] : []), ownDays]],
      [
        bold,
        day === null ? [LAST_DAY] : less / ownDays >= 1 ? [`$${saved}`] : [],
      ],
      [
        rest,
        [
          usd(sumsOf(s).own / s.time.own),
          usd(groupsOf(s).people / s.time.own),
          ...spent,
          months,
        ],
      ],
      [words.decisionsText(decisions, s), [...inWords(made.length), 2]],
      [
        price?.rest ?? "",
        day !== null && costOf(s) > NEW_TOTAL_COST ? [usd(costOf(s))] : [],
      ],
      [
        agent?.rest ?? "",
        [
          ...(alone.finishedOn === null
            ? []
            : [9, usd(MOST_ALONE_MONTH), usd(costOf(alone))]),
          2,
        ],
      ],
      [people?.rest ?? "", [usd(inTens(sumsOf(s)).out)]],
      [size?.rest ?? "", [Math.round(totalDays(own))]],
    ];
  }
  const groupsIn = (people: readonly Person[]) => {
    const groups = new Map<string, Person[]>();
    for (const person of people) {
      const key = `${person.source} ${person.role}`;
      groups.set(key, [...(groups.get(key) ?? []), person]);
    }
    return [...groups.values()];
  };
  /** What the clock tells: who comes, who is on vacation, how far behind the other projects are. */
  function newsSaid(
    decisions: Decisions,
    from: number,
    to: number,
    own: Figures
  ): Said[] {
    const states = daysBetween(decisions, from, to, own);
    const { you } = words.happened(decisions, from, to, own);
    return states.slice(1).flatMap((s, i): Said[] => {
      const before = states[i];
      const told = (pattern: RegExp) =>
        you.flatMap(([day, text]) =>
          day === s.day && pattern.test(text) ? [text] : []
        );
      const come = s.people.filter(
        (person) => person.from === s.day - 1 && person.until > person.from
      );
      const gone = s.people.filter(
        (person, at) =>
          person.at === "vacation" && before?.people[at]?.at !== "vacation"
      );
      const expected = {
        starts:
          s.day === 1
            ? [inWords(come.length)]
            : groupsIn(come).map((group) => inWords(group.length)),
        vacations: groupsIn(gone).map((group): Shown[] => {
          const [first] = group;
          const team = teamOn(s, s.day).filter(
            ({ role, source }) =>
              role === first?.role && source === first.source
          );
          // "The tester", "One of your testers", "Both", "All", or "Two of your testers".
          return team.length === group.length ? [] : inWords(group.length);
        }),
        behind:
          Math.floor(s.time.own / 100) >
          Math.floor((before?.time.own ?? 0) / 100)
            ? [[100 * Math.floor(s.time.own / 100)]]
            : [],
      };
      return [
        [told(/ (people start|starts?|comes? from .*)[.,]/), expected.starts],
        [told(/on vacation this week/), expected.vacations],
        [told(/working days behind/), expected.behind],
      ].flatMap(([texts = [], numbers = []]) => {
        must(
          texts.length === numbers.length,
          `day ${s.day}: ${numbers.length} expected, ${texts.join(" ")}`
        );
        return texts.map(
          (text, at): Said => [String(text), numbers[at] as Shown[]]
        );
      });
    });
  }
  /** What both companies paid and gave since the last stop. */
  function sinceSaid(from: TeamState, to: TeamState): Said[] {
    const weeks = to.day - from.day;
    const time = weeks % 7 ? [weeks] : inWords(weeks / 7);
    // The difference of the two amounts that the page shows.
    const outOf = (s: TeamState) => inTens(sumsOf(s)).out;
    const halvorn = usd(halvornOn(to.day).bill - halvornOn(from.day).bill);
    const out = usd(outOf(to) - outOf(from));
    const ownDays =
      Math.round(to.time.own + 1e-9) - Math.round(from.time.own + 1e-9);
    const since = words.sinceLastStop(from, to);
    const texts = words.sinceTexts(since);
    return [
      [texts.halvorn, [halvorn, ...time]],
      [texts.out, [out, ...time]],
      [texts.days, [ownDays, ...time]],
      [words.sinceSentence(since), [...time, halvorn, out, ownDays]],
    ];
  }
  /** The cost that a stop explains: the largest that no stop from the third on has explained. */
  function costSaid(decisions: Decisions, s: TeamState): Said[] {
    const text = words.newCostText(decisions, s);
    if (s.day <= 14) return [[text || "nothing", []]];
    const seen = new Set<BillLine>();
    const largestAt = (at: TeamState) =>
      BILL_LINES.filter(
        (line) => line !== "pay" && !seen.has(line) && at.bill[line] > 1
      ).sort((a, b) => at.bill[b] - at.bill[a])[0];
    for (const [day] of decisions) {
      if (day <= 14 || day >= s.day) continue;
      const told = largestAt(
        stateAt(decisions, day, s.f, { beforeDeciding: true })
      );
      if (told) seen.add(told);
    }
    const line = largestAt(s);
    if (!line) return [[text, []]];
    const [amount = NaN] = dollarsIn(text);
    must(Math.abs(amount - s.bill[line]) <= 20, text);
    return [[text, [usd(amount), ...lineNumbers(s.f, line)]]];
  }
  /** From one stop to the next, or to the end. */
  function waySaid(decisions: Decisions, s: TeamState): Said[] {
    const from = decisions.filter(([day]) => day < s.day).at(-1)?.[0] ?? 0;
    const missing = s.people.filter(
      (person) =>
        person.source === "own" &&
        person.from < Math.max(1, s.day) &&
        person.until >= Math.max(1, s.day)
    ).length;
    const other = words.otherProjects("you", words.missingElsewhere(s));
    expect(other.missing).toMatch(
      missing === 0 ? /^nobody / : missing === 1 ? /^one person / : / people /
    );
    const before = stateAt(decisions, from, s.f, { beforeDeciding: true });
    return [
      [other.missing, inWords(missing)],
      [
        words.underDesks(s).text,
        [
          ...(missing ? [missing] : []),
          ...new Set(
            DESK_NAMES.flatMap((desk) => atDesk(s, desk))
              .filter(({ at }) => at === "vacation")
              .map((person) => backAgain(s, person))
          ),
        ],
      ],
      ...sinceSaid(before, s),
      ...newsSaid(decisions, from, s.day, s.f),
      ...(s.finishedOn === null ? costSaid(decisions, s) : []),
    ];
  }
  const late = (day: number) => Math.max(0, day - NEW_FINISH_DAY);
  function adviceSaid(decisions: Decisions, own: Figures): Said {
    const { game, text } = words.adviceText(decisions, own);
    if (!game) return [text, []];
    const better = replay(game.decisions, own);
    const day = better.finishedOn ?? LAST_DAY;
    const more = tens(costOf(better)) - tens(costOf(replay(decisions, own)));
    const team = { two: 2, four: 4, six: 6 };
    const choice = game.decisions.find(([on]) => on === game.at)?.[1][0];
    return [
      text,
      [
        game.at > 0 ? game.at : team[choice as TeamId],
        day,
        usd(costOf(better)),
        ...(more > 500 ? [usd(more)] : []),
        ...(late(day) ? [late(day)] : []),
      ],
    ];
  }
  /** With our own figures: how good the game was. */
  function scoreSaid({ decisions, end }: Game): Said[] {
    const day = end.finishedOn;
    const isBest = keyOf(decisions) === keyOf(BEST);
    const numbers = [
      ...["$193,850", 4, "$164,060", usd(costOf(end))],
      ...(day !== null && late(day) ? [late(day)] : []),
    ];
    return [true, false].map(
      (isOwnGame): Said => [
        words.scoreText(decisions, { isOwnGame }),
        isBest ? [] : numbers,
      ]
    );
  }
  const lastTimeSaid = (s: TeamState): Said => [
    words.lastTime({ day: s.finishedOn, cost: costOf(s) }),
    [s.finishedOn ?? LAST_DAY, usd(costOf(s))],
  ];
  const teamSaid = (own: Figures): Said[] =>
    TEAM_IDS.flatMap((team): Said[] => {
      const taken = TEAMS[team].flatMap((id) => {
        const parts = partsOf(id);
        return parts.what === "take" ? [parts.role] : [];
      });
      const month = (["developer", "senior", ...taken] as const).reduce(
        (all, role) => all + monthOf(own, role),
        0
      );
      const shown = usd(Math.round(month / 1_000) * 1_000);
      return [
        [words.teamMonth(team, own), [shown]],
        [words.teamMonthShort(team, own), [shown]],
      ];
    });
  const wrong = (said: readonly Said[]) =>
    said
      .filter(
        ([text, numbers]) =>
          !isShown(text, numbers) ||
          /undefined|null|NaN|Infinity|-\$|: \.|\b1 (days|weeks|months|tasks|trips)\b|\bone (trips|weeks|people)\b/.test(
            text
          )
      )
      .map(([text, numbers]) => `${text} — ${JSON.stringify(numbers)}`);
  function wrongWith(own: Figures): string[] {
    const decisions = TYPICAL.first;
    const before = { beforeDeciding: true };
    return [
      ...[14, 70].flatMap((day) =>
        stopSaid(stateAt(decisions, day, own, before))
      ),
      // Somebody is on the way, and the agent is being set up.
      ...[14, 42].flatMap((day) => stopSaid(stateAt(decisions, day, own))),
      ...[14, 42, 70, 98].flatMap((day) =>
        waySaid(decisions, stateAt(decisions, day, own, before))
      ),
      ...endSaid(replay(decisions, own), decisions),
      ...waySaid(decisions, replay(decisions, own)),
      ...newsSaid(decisions, 0, LAST_DAY, own),
      ...teamSaid(own),
      lastTimeSaid(replay(decisions, own)),
      adviceSaid(decisions, own),
    ].flatMap((said) => wrong([said]));
  }

  it(
    "is the one that the state gives, at every stop of every game",
    () => {
      const said = stops
        .filter(({ s }) => s.day > 0)
        .flatMap(({ decisions, s }) => [
          ...stopSaid(s),
          ...waySaid(decisions, s),
        ]);
      expect(said.length).toBeGreaterThan(10_000);
      expect([...new Set(wrong(said))]).toEqual([]);
    },
    LONG
  );
  it(
    "is the one that the state gives, at the end of every game",
    () => {
      const said = games.flatMap((game) => [
        ...endSaid(game.end, game.decisions),
        ...waySaid(game.decisions, game.end),
        ...scoreSaid(game),
        lastTimeSaid(game.end),
        adviceSaid(game.decisions, f),
      ]);
      expect(said.length).toBeGreaterThan(10_000);
      expect([...new Set(wrong(said))]).toEqual([]);
    },
    LONG
  );
  it("is the one that the state gives, on the way and after the first answer", () => {
    const first = TEAM_IDS.map((team): Said => {
      const now = outlookOf(stateAt([[0, [team]]], 0, f));
      const people =
        2 + TEAMS[team].filter((id) => id.startsWith("take")).length;
      const late = Math.abs(now.day - FINISH_DAY);
      return [
        words.teamLedTo(team, now),
        [people, now.day, late, usd(now.cost), usd(now.out), now.days],
      ];
    });
    const later = taps.flatMap(({ was, now }): Said[] =>
      was
        ? [
            [words.ledTo(was, now), ledNumbers(was, now)],
            [words.ledToShort(was, now), ledShortNumbers(was, now)],
          ]
        : []
    );
    // Every stop is one of these days.
    const halvorn = Array.from({ length: 141 }, (_, day) =>
      halvornSaid(day)
    ).flat();
    // So many people that two with the same job, but not all, are on vacation at once.
    const many = decisionsOf(
      "0 six | 14 take:developer | 42 take:developer | 70 take:developer"
    );
    expect(
      words.happened(many, 0, LAST_DAY).you.map(([, text]) => text)
    ).toContain("Two of your developers are on vacation this week.");
    const way = [...Object.values(TYPICAL), many].flatMap((game) => [
      ...newsSaid(game, 0, LAST_DAY, f),
      ...scoreSaid({ decisions: game, end: replay(game) }),
    ]);
    expect(
      wrong([...first, ...later, ...halvorn, ...way, ...teamSaid(f)])
    ).toEqual([]);
  });
  it.each(
    FIGURES.flatMap(({ id, least, most }) =>
      least === undefined || most === undefined
        ? []
        : [[id, least] as const, [id, most] as const]
    )
  )(
    "is the one that the state gives, with %s = %d",
    (id, value) => {
      expect(wrongWith(withOwnFigures({ [id]: value }))).toEqual([]);
    },
    120_000
  );
});

describe("who and what is at a desk", () => {
  const at = (day: number, decisions: Decisions, isBefore = false) =>
    stateAt(decisions, day, f, { beforeDeciding: isBefore });
  const four: Decisions = [[0, ["four"]]];

  /** With plain spaces instead of those at which no line breaks. */
  const rolesOf = (s: TeamState, desk: DeskName) =>
    Object.values(words.deskRoles(s, desk)).map((text: string) =>
      text.replaceAll("\u00a0", " ")
    );

  it("names people, those on their way, and the AI agent", () => {
    const s = at(14, [
      ...four,
      [14, ["take:developer", "freelance:senior", "agent:check"]],
    ]);
    expect(words.deskPeople(s, "plan")).toEqual(["product manager"]);
    expect(words.deskPeople(s, "build")).toEqual([
      "developer",
      "developer (from day 29)",
      "AI agent",
    ]);
    expect(words.deskPeople(s, "check")).toEqual([
      "senior developer",
      "freelance senior developer (from day 15)",
      "AI agent (being set up)",
    ]);
    expect(rolesOf(s, "build")).toEqual([
      "Dev + 1 soon + AI",
      "developer + 1 soon + AI agent",
      "",
    ]);
    expect(rolesOf(s, "check")).toEqual([
      "Senior dev + 1 soon + AI soon",
      "senior developer + 1 soon + AI agent soon",
      "",
    ]);
    const six = at(14, [[0, ["six"]]]);
    expect(rolesOf(six, "build")).toEqual([
      "3 devs + AI",
      "3 developers + AI agent",
      "",
    ]);
    expect(rolesOf(at(14, [[0, ["two"]]]), "plan")).toEqual([
      "Nobody",
      "nobody",
      "",
    ]);
    expect(words.deskPeople(at(14, [[0, ["two"]]]), "plan")).toEqual([
      "nobody",
    ]);
  });
  it("says who is on vacation, and until when", () => {
    const s = daysBetween(four, 0, 200).find(({ people }) =>
      people.some(
        ({ role, at: desk }) => role === "tester" && desk === "vacation"
      )
    );
    if (!s) throw new Error("nobody is ever on vacation");
    // A vacation begins on a Monday and lasts a week: back on the Monday after it.
    const back = s.day + 7;
    expect(words.deskPeople(s, "test")).toEqual([
      `tester (on vacation, back on day ${back})`,
    ]);
    expect(rolesOf(s, "test")).toEqual([
      "1 off",
      "tester, off",
      `on vacation, back on day ${back}`,
    ]);
    expect(words.underDesks(s)).toEqual({
      name: "You",
      text: `: 4 missing in other projects. Tester back on day ${back}.`,
    });
    expect(words.openedText(s, "test")).toContain(
      `The tester is on vacation, back on day ${back}.`
    );
  });
  it("calls the absent senior under the desks as the desk does", () => {
    const s = at(42, [...four, [14, ["take:developer"]]], true);
    const off = s.people.filter(({ at: desk }) => desk === "vacation");
    expect(off.map(({ role }) => role)).toEqual(["senior"]);
    // The week ends with the weekend before day 43, a Monday.
    expect(words.underDesks(s).text).toBe(
      ": 5 missing in other projects. Senior\u00a0dev back on day 43."
    );
  });
  it("says of two with the same job which one is there", () => {
    const s = at(70, [...four, [14, ["take:developer"]]], true);
    const off = s.people.filter(({ at: desk }) => desk === "vacation");
    expect(off.map(({ role }) => role)).toEqual(["developer"]);
    const [short, long] = rolesOf(s, "build");
    expect(short).toBe("Dev + AI");
    expect(long).toBe("2 developers, 1 off + AI agent");
    expect(words.openedText(s, "build")).toMatch(
      /^Build: somebody writes the program\. One of your developers is on vacation, back on day \d+\. Work waits there on: /
    );
  });
  it("names under an opened desk the parts that wait there", () => {
    for (const { s } of stops.filter(({ s: { day } }) => day > 0)) {
      for (const desk of DESK_NAMES) {
        const waiting = PARTS.filter(
          (_, i) => (s.queue[desk][i] ?? 0) > 0.05
        ).map(({ name }) => name);
        const text = words.openedText(s, desk);
        expect(PARTS.filter(({ name }) => text.includes(name))).toHaveLength(
          waiting.length
        );
        expect(text).toContain(
          waiting.length
            ? `Work waits there on: ${waiting.join(", ")}.`
            : "No work waits there now."
        );
      }
    }
  });
  it("marks a desk with the work that waits there in two weeks", () => {
    const marks = (day: number) =>
      DESK_NAMES.map((desk) =>
        words.markText(at(day, TYPICAL.first, true), desk)
      );
    const little = {
      short: "more help speeds it up",
      long: "More help would speed this up",
    };
    expect(marks(14)).toEqual([
      { short: "58 tasks to plan", long: "58 tasks still to plan" },
      {
        short: "In 2 weeks: 30\u00a0days’ work waiting",
        long: "In two weeks, 30 days of work wait here",
      },
      little,
      little,
    ]);
    expect(marks(98)).toEqual([
      { short: "24 tasks to plan", long: "24 tasks still to plan" },
      {
        short: "In 2 weeks: 8\u00a0days’ work waiting",
        long: "In two weeks, 8 days of work wait here",
      },
      little,
      {
        short: "In 2 weeks: 4\u00a0days’ work waiting",
        long: "In two weeks, 4 days of work wait here",
      },
    ]);
  });
  it("gives the reason, and the help that is on its way", () => {
    const why = (s: TeamState, desk: DeskName) =>
      words.whyText(s, { kind: "late", desk, now: outlookOf(s), offers: [] });
    const s = at(98, TYPICAL.first, true);
    expect(DESK_NAMES.map((desk) => why(s, desk))).toEqual([
      "Too little is planned: your developers have to do it, and they are slow at it.",
      "Work piles up at Build: more is planned than your developers can build.",
      "Little waits now, but more help would still speed up Check.",
      "Work piles up at Test: finished parts wait for somebody to try them out.",
    ]);
    const helped = at(14, [
      ...four,
      [14, ["freelance:senior", "take:tester", "agent:plan"]],
    ]);
    expect(why(helped, "check")).toMatch(
      / A freelance senior developer starts on day 15\.$/
    );
    expect(why(helped, "test")).toMatch(/ A tester starts on day 29\.$/);
    expect(why(helped, "plan")).toMatch(
      / Your AI agent is still being set up there\.$/
    );
    expect(why(helped, "build")).not.toMatch(/start|set up/);
  });
  it("gives a reason for being on time although Halvorn is further", () => {
    const why = (s: TeamState) => words.whyText(s, cardOf(s));
    const reasons = new Set(
      stops.flatMap(({ s, card }) =>
        card.kind === "cheaper"
          ? [why(s).replace(/\d+|\b(two|four|six)\b/, "N")]
          : []
      )
    );
    expect([...reasons].sort()).toEqual([
      "Halvorn did more at first, but now the people you added know the program and your AI agent does more of the work. What would cost less?",
      "Halvorn did more at first, but now the people you added know the program. What would cost less?",
      "Halvorn did more at first, but now your AI agent does more of the work. What would cost less?",
      "Halvorn did more at first, but your N people catch up. What would cost less?",
      "What would cost less?",
    ]);
  });
});

describe("a stop", () => {
  it("explains a cost with the amount that stands in the bill beside it", () => {
    let explained = 0;
    for (const { s } of stops) {
      const lines = words
        .yourBill(s)
        .flatMap(({ groups }) => groups.flatMap(({ lines: rows }) => rows));
      const seen = new Set<BillLine>();
      for (
        let cost = words.explainedCost(s, seen);
        cost;
        cost = words.explainedCost(s, seen)
      ) {
        const { line, text } = cost;
        const row = lines.find((shown) => shown.line === line);
        expect(text).toContain(`, ${usd(row?.amount ?? NaN)} so far; `);
        seen.add(line);
        explained++;
      }
      // All that the bill shows but the pay itself, each once.
      expect(seen.size).toBe(lines.filter(({ line }) => line !== "pay").length);
    }
    expect(explained).toBeGreaterThan(stops.length);
    expect(Object.keys(words.LINE_NAME).sort()).toEqual([...BILL_LINES].sort());
  });
  it("explains at every stop from the third on the largest cost that is still new", () => {
    const nameIn = (text: string) =>
      /^Already in your bill: ([^$]+), \$/.exec(text)?.[1]?.toLowerCase() ?? "";
    let told = 0;
    for (const { decisions, s } of stops) {
      if (s.day <= f.askDay) continue;
      const earlier = decisions
        .filter(([day]) => day > f.askDay)
        .map(([day]) =>
          nameIn(
            words.newCostText(
              decisions,
              stateAt(decisions, day, f, { beforeDeciding: true })
            )
          )
        );
      const left = BILL_LINES.filter(
        (line) =>
          line !== "pay" &&
          s.bill[line] > 1 &&
          !earlier.includes(words.LINE_NAME[line].toLowerCase())
      ).sort((a, b) => s.bill[b] - s.bill[a]);
      const [largest] = left;
      expect(new Set(earlier).size).toBe(earlier.length);
      expect(nameIn(words.newCostText(decisions, s))).toBe(
        largest ? words.LINE_NAME[largest].toLowerCase() : ""
      );
      told++;
    }
    expect(told).toBeGreaterThan(400);
  });
  it("explains no cost before that: on day 14 the request takes its place", () => {
    const early = stops.filter(({ s }) => s.day === 14);
    expect(early).toHaveLength(3);
    for (const { decisions, s } of early) {
      expect(words.explainedCost(s, new Set())).not.toBeNull();
      expect(words.newCostText(decisions, s)).toBe("");
    }
  });
  it("explains the training for the AI agent, too", () => {
    const decisions = decisionsOf(
      "0 two | 14 agent:plan | 42 take:developer | 70 take:tester | 98 take:developer"
    );
    const s = stateAt(decisions, 126, f, { beforeDeciding: true });
    expect(words.newCostText(decisions, s)).toBe(
      `Already in your bill: training for the AI agent, ${usd(s.bill.agentCourse)} so far; ${usd(f.course)} and ${f.courseDays} days for each developer.`
    );
  });
  it("gives the page's own words for the day of the request", () => {
    const s = stateAt([[0, ["four"]]], 14, f);
    expect(words.requestText(s)).toEqual({
      first: "New for both: customers also write German and French.",
      rest: "For Halvorn, 12 days and $3,500 more, so $45,500. For you, 21 days and $27,390 more.",
    });
  });
});

describe("what happened", () => {
  it("is told for both companies, in order, and says where the clock ran on", () => {
    const whole = words.happened(TYPICAL.four, 0, NEW_FINISH_DAY, f);
    for (const news of [whole.halvorn, whole.you]) {
      const on = news.map(([day]) => day);
      expect(on).toEqual([...on].sort((a, b) => a - b));
    }
    expect(whole.halvorn.at(-1)?.[1]).toBe(
      "Its owner tries the program out: it is good enough."
    );
    expect(whole.you[0]).toEqual([
      1,
      "Your four people start. Your other projects now have to do without them.",
    ]);
    expect(whole.you.at(-1)).toEqual([138, "Your program is ready."]);
    // The clock stopped on days 14 and 42 and ran on after that.
    expect(whole.you.filter(([, text]) => /runs on/.test(text))).toHaveLength(
      3
    );
    expect(whole.you).toContainEqual([
      70,
      "You are on time, so the clock runs on.",
    ]);
  });
});

describe("the last screen", () => {
  it("names our own best game, and the cheapest with the offered answers", () => {
    const [best, tapped] = [BEST, TAPPED].map((decisions) =>
      usd(costOf(replay(decisions)))
    );
    expect(words.firstHint()).toContain(`in time for ${best} in all`);
    expect(words.scoreText(TYPICAL.first)).toContain(`costs ${tapped} in all`);
    expect(words.scoreText(TYPICAL.first)).toContain(`got down to ${best}.`);
    expect(words.scoreText(BEST)).toBe("This is our own best game.");
    expect(words.bestGameText()).toContain(
      `done on day ${replay(BEST).finishedOn}, for ${best} in all`
    );
  });
  it("promises with its advice the day and the total of the game it shows", () => {
    for (const decisions of ADVISED) {
      const { game, text } = words.adviceText(decisions, f);
      if (!game) {
        expect(text).toMatch(/^None of the other decisions/);
        continue;
      }
      const end = replay(game.decisions);
      expect(text).toContain(
        `done on day ${end.finishedOn}, for ${usd(costOf(end))} in all`
      );
    }
    expect(advice.some((text) => text.includes("make only one decision"))).toBe(
      true
    );
  });
  it("names with each thing that decides the result the game it means", () => {
    const end = replay(TYPICAL.first);
    const [price, agent, people, size] = words.decidesTexts(TYPICAL.first);
    expect(price?.rest).toContain(usd(costOf(end)));
    expect(agent?.rest).toContain(
      usd(costOf(replay(TYPICAL.first, figures(MOST_ALONE))))
    );
    expect(people?.rest).toContain(
      usd(costOf(replay(TYPICAL.first, figures({ paidAnyway: true }))))
    );
    expect(size?.rest).toContain("328 days of work");
  });
  it("names the other way of a small program as the rules play it", () => {
    const small = SWITCHES.find(({ id }) => id === "small")?.instead;
    const end = replay([], figures(small));
    const cost = usd(Math.round(costOf(end) / 100) * 100);
    expect(words.smallProgramText()).toContain(
      `of about 50 days of work by day ${end.finishedOn}, for about ${cost}. `
    );
  });
});

describe("the last screen, of what is real", () => {
  it("names the two products with the days that `/work` gives", () => {
    expect(words.REAL_WORK.text).toContain(
      "a first version from June to August 2026, then three weeks of main work in September."
    );
    expect(words.REAL_WORK.text).toContain(
      "Planning began on 16 October 2026, the code was written from 7 November to 6 December, and no supplier uses it yet."
    );
  });
  it("promises of repairs what the terms say: one year after acceptance", () => {
    const repairs = [
      ...textsIn([words.TERMS, words.FIRST]),
      ...FIGURES.map(({ basis }) => basis),
    ]
      .flatMap((text) => text?.split(/(?<=[.;:])\s|, /) ?? [])
      .filter((text) => /\brepair/i.test(text) && /\byear\b/i.test(text));
    expect(repairs).toEqual([
      "and the repair of faults for one year after that.",
      "repairs for a year.",
      "and the repair of faults for one year after that.",
      "repairs after the first year.",
    ]);
  });
});
describe("the list of figures", () => {
  const row = (id: string) => {
    const found = FIGURES.find((one) => one.id === id);
    if (!found) throw new Error(`no row ${id}`);
    return found;
  };
  it("says where each comes from, and whom it makes look better", () => {
    expect(
      [
        "halvorn-price",
        "halvorn-day",
        "size",
        "sick",
        "pay-developer",
        "left-check",
      ].map((id) => words.originText(row(id)))
    ).toEqual([
      "Our price; makes Halvorn look better.",
      "Invented; makes Halvorn look better.",
      "Set by us; makes Halvorn look better.",
      "Worked out from a source; makes Halvorn look better.",
      "From a source.",
      "Set by us; makes your team look better.",
    ]);
    expect(words.readText(row("trip"))).toBe("Read on 28 December 2026.");
    expect(words.readText(row("own-people"))).toBe("Read on 29 December 2026.");
    expect(words.readText(row("size"))).toBe("");
  });
  it("counts the rows of its groups, all of them together", () => {
    const titles = Object.keys(GROUPS).map((id) =>
      words.groupText(id as FigureGroup)
    );
    expect(titles).toEqual([
      "These four decide the result (4)",
      "Halvorn (7)",
      "The program (5)",
      "People (25)",
      "What people need (11)",
      "The AI agent (14)",
      "Left out (5)",
    ]);
  });
  it("writes a value with its unit", () => {
    expect(
      [
        "halvorn-price",
        "size",
        "pay-developer",
        "sick",
        "trip",
        "manager-share",
        "halvorn-waits",
      ].map((id) => words.valueText(row(id)))
    ).toEqual([
      "$42,000",
      "328 days",
      "€75,250 a year",
      "5.5%",
      "€418",
      "10",
      "not calculated",
    ]);
    expect(words.valueText({ value: 1, unit: "days" })).toBe("1 day");
    expect(words.valueText({ value: -5, unit: "€ a year" })).toBe("-€5 a year");
  });
});

describe("with the visitor's own figures", () => {
  const own = (id: string, text: string) => {
    const row = OWN_ROWS.find((one) => one.id === id);
    if (!row) throw new Error(`${id} cannot be changed`);
    return words.ownFieldText(row, understood(row, text));
  };
  it("says which number was understood, or what is wrong with it", () => {
    expect(own("pay-developer", "80.000")).toBe("We read: €80,000 a year.");
    expect(own("speed-large", "2,5")).toBe("We read: 2.5 times as fast.");
    expect(own("speed-large", "3.400")).toBe(
      "We read: 3,400 times as fast. Possible: 1 to 20 times as fast. Until then, our figure counts."
    );
    expect(own("talk", "-1")).toBe(
      "We read: -1%. Possible: 0% to 15%. Until then, our figure counts."
    );
    expect(own("settle", "10.5")).toBe(
      "We read: 10.5 days. The game counts in whole days. Until then, our figure counts."
    );
    expect(own("settle", "two weeks")).toMatch(
      /^We cannot read this as a number\. .* Until then, our figure counts\.$/
    );
    expect(own("settle", " ")).toBe("Nothing typed: our figure counts.");
  });
  it("calls the result an estimate from them, and keeps ours beside it", () => {
    const ours = { day: 141, cost: 253_647 };
    expect(words.ownResultText(ours, null)).toBe(
      "With our figures: done on day 141, for $253,650."
    );
    expect(words.ownResultText(ours, { day: 150, cost: 300_004 })).toBe(
      "Estimate from your own figures: done on day 150, for $300,000. With ours: done on day 141, for $253,650."
    );
    expect(words.OWN_FIGURES.note).toContain(
      "change 39 of the figures here. Your decisions stay the same, and so does Halvorn's side: done on day 148, for $45,500."
    );
  });
});

describe("a game that the player did not play", () => {
  const own = decisionsOf("0 four | 14 - | 42 take:tester | 70 -");
  it.each<[string, string, string]>([
    ["our own best game", keyOf(BEST), words.SHOWN_GAME.best],
    [
      "one answer more",
      "0 four | 14 agent:build | 42 take:tester | 70 -",
      words.SHOWN_GAME.one,
    ],
    [
      "one answer for another",
      "0 four | 14 - | 42 agent:check | 70 -",
      words.SHOWN_GAME.one,
    ],
    [
      "a later decision gone, too",
      "0 four | 14 agent:build | 42 - | 70 -",
      words.SHOWN_GAME.several,
    ],
  ])("is called what it is: %s", (_, shown, text) => {
    expect(words.shownGameText(own, decisionsOf(shown))).toBe(text);
  });
  it("has more than one decision changed when one takes the place of two", () => {
    const two = decisionsOf("0 two | 14 agent:build+take:tester | 42 -");
    const one = decisionsOf("0 two | 14 take:product | 42 -");
    expect(words.shownGameText(two, one)).toBe(words.SHOWN_GAME.several);
  });
});

describe("the floors", () => {
  it("say of Halvorn's that it is an illustration without the work that waits", () => {
    const { halvorn, halvornNarrow } = words.DESKS_TEXT;
    for (const text of [halvorn, halvornNarrow]) {
      expect(text).toMatch(
        /^Halvorn: .*illustration.* waits is not calculated\.$/
      );
    }
    expect(words.WHAT_AMOUNTS_MEAN).toMatch(
      /our own people, who work behind the scenes, are not drawn/
    );
  });
  it("name both finishing days on the track", () => {
    expect(words.trackLabel("halvorn", 148)).toBe("Halvorn 148");
    expect(words.trackLabel("you", 227)).toBe("You 227");
  });
});

describe("the first screen", () => {
  it("says once how long a game takes and that every decision can be taken back", () => {
    expect(words.FIRST.length).toBe(
      "About five minutes. You can undo every decision."
    );
    expect(matching(firstScreen(), /minutes|take back|undo/)).toEqual([
      words.FIRST.length,
    ]);
  });
  it("says how many figures there are, and where they come from", () => {
    expect(words.figuresCount()).toBe(
      "71 figures and rules: 23 from sources or worked out from them, read on 28 and 29 December 2026; 44 set by us; 3 invented; 1 our price."
    );
  });
  it("names the time of the people who start, to the thousand", () => {
    for (const team of TEAM_IDS) {
      const s = start(f);
      const people =
        2 + TEAMS[team].filter((id) => id.startsWith("take")).length;
      expect(s.people).toHaveLength(2);
      expect(words.titleOf(team)).toBe(
        `${{ 2: "Two", 4: "Four", 6: "Six" }[people]} people`
      );
      expect(words.teamMonthShort(team)).toBe(
        `Their time: ${words.teamMonth(team)}`
      );
    }
    expect(TEAM_IDS.map((team) => words.teamMonth(team))).toEqual([
      "$22,000 a month",
      "$39,000 a month",
      "$59,000 a month",
    ]);
  });
});
