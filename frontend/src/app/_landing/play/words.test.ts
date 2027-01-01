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
} from "../film/project";
import {
  FIGURES,
  GROUPS,
  MOST_ALONE,
  ROLES,
  figures,
  usd,
  withOwnFigures,
  type Figures,
} from "./figures";
import {
  BEST,
  STOPS,
  TAPPED,
  TEAMS,
  TEAM_IDS,
  cardOf,
  deskCardOf,
  replay,
  stateAt,
  type Choice,
  type Decisions,
} from "./game";
import {
  BILL_LINES,
  costOf,
  groupsOf,
  inTens,
  outlookAfter,
  outlookOf,
  ownDaysOf,
  start,
  sumsOf,
  type BillLine,
  type Outlook,
  type TeamState,
} from "./rules";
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
    DESK_NAMES.flatMap((desk) => [
      words.deskPeople(s, desk),
      words.deskPeopleShort(s, desk),
      words.markText(s, desk),
      words.openedText(desk),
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
    words.heldText(14, ["take:tester", "agent:plan"]),
    words.backToDay(42),
    words.happenedSince(14),
    words.betterButton(true),
    words.betterButton(false),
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
  it("leads first to a day, the amount paid to others and the days of the own people", () => {
    for (const team of TEAM_IDS) {
      const now = outlookOf(stateAt([[0, [team]]], 0, f));
      const text = words.teamLedTo(team, now);
      expect(text).toContain(`you finish on day ${now.day}, `);
      expect(text).toContain(
        `${Math.abs(now.day - FINISH_DAY)} days ${now.day > FINISH_DAY ? "after" : "before"} Halvorn.`
      );
      expect(text).toContain(`You pay others ${usd(now.out)} (`);
      expect(text).toContain(`your people give ${now.days} days.`);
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
  const TYPED = [
    /about 100 people/,
    /from day 0, planning/,
    /^Two products so far/,
  ];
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

  /** Every amount that a state, its figures and the price can put into a sentence, as shown. */
  function amountsOf(s: TeamState, decisions: Decisions): Set<number> {
    const { f: own } = s;
    const sums = sumsOf(s);
    const groups = groupsOf(s);
    const tens = (amount: number) => Math.round(Math.abs(amount) / 10) * 10;
    const hundreds = (amount: number) => Math.round(amount / 100) * 100;
    const changes = DESK_NAMES.flatMap((desk) =>
      deskCardOf(s, desk).offers.map(({ id }) => id)
    );
    const now = outlookOf(s);
    const later = changes.map((id) => outlookAfter(s, [id]));
    const unknown = outlookOf({ ...s, languages: "unknown" });
    const perPerson =
      own.office +
      own.hr +
      own.courses +
      own.laptop +
      own.support +
      own.applications +
      own.trip * own.tripsPerMonth +
      (own.year.manager * own.managerShare * (1 + own.onTop)) / 12;
    const alone = replay(decisions, { ...own, ...MOST_ALONE });
    const less = NEW_TOTAL_COST - inTens(sums).out;
    return new Set([
      0,
      ...[NEW_TOTAL_COST, TOTAL_COST, NEW_TOTAL_COST - TOTAL_COST],
      halvornOn(s.day).bill,
      ...[now, ...later].flatMap(({ cost, out }) => [
        tens(cost),
        tens(out),
        Math.abs(tens(cost) - tens(now.cost)),
      ]),
      tens(now.cost - unknown.cost),
      ...[costOf(s), sums.out, sums.own, costOf(alone)].map(tens),
      inTens(sums).out,
      Math.abs(less),
      Math.round(less / ownDaysOf(s)),
      tens(sums.own / s.time.own),
      tens(groups.people / s.time.own),
      ...ROLES.flatMap((role) => [
        hundreds((own.year[role] * (1 + own.onTop)) / 12 + perPerson),
        hundreds(
          (own.freelance[role] * 260) / 12 +
            own.applications +
            own.trip * own.tripsPerMonth
        ),
      ]),
      hundreds((own.year.scrum * (1 + own.onTop) * own.scrumPost) / 12),
      ...own.build.map(({ month }) => tens(month)),
      ...[own.testSystem, own.servers, own.courses, own.course].map(tens),
      ...(MOST_ALONE.build ?? []).map(({ month }) => month),
    ]);
  }
  /** Everything that is said about one state with its own figures; the bill's rows are checked apart. */
  function said(s: TeamState, decisions: Decisions): string[] {
    const card = cardOf(s);
    const isEnd = s.finishedOn !== null;
    return textsIn([
      words.yourHead(s),
      words
        .yourBill(s)
        .map(({ text, groups }) => [
          text,
          groups.flatMap(({ lines }) => lines.map((line) => line.text)),
        ]),
      isEnd
        ? [
            words.resultLines(s),
            words.perDayTexts(s),
            words.whereDaysWentText(s),
            words.decidesTexts(decisions, s.f),
          ]
        : [
            words.stopSpoken(s),
            words.standingText(card.now, s),
            words.whyText(s, card),
            words.daysSoFarText(s),
            s.day === s.f.askDay ? words.requestText(s) : [],
            card.offers.flatMap((offer) => [
              words.answerText(s, offer.id, { spare: offer.spare }),
              "id" in offer ? words.ledTo(card.now, offer) : [],
            ]),
            DESK_NAMES.flatMap((desk) => [
              answersAt(s, deskCardOf(s, desk).offers, { mark: desk }),
              words.markText(s, desk),
              words.deskPeople(s, desk),
            ]),
          ],
    ]);
  }
  const strange = (own: Figures): string[] => {
    const decisions = TYPICAL.first;
    return [
      stateAt(decisions, 14, own, { beforeDeciding: true }),
      stateAt(decisions, 70, own, { beforeDeciding: true }),
      replay(decisions, own),
    ].flatMap((s) => {
      const amounts = amountsOf(s, decisions);
      const lines = words
        .yourBill(s)
        .flatMap(({ groups }) => groups.flatMap(({ lines: rows }) => rows));
      expect(lines.reduce((sum, { amount }) => sum + amount, 0)).toBe(
        dollarsIn(usd(costOf(s)))[0]
      );
      return said(s, decisions).filter(
        (text) =>
          /undefined|null|NaN|Infinity|: \.|\b1 (days|weeks|months)\b|\bone trips\b/.test(
            text
          ) || dollarsIn(text).some((amount) => !amounts.has(amount))
      );
    });
  };

  it("comes from the state", () => {
    expect(strange(f)).toEqual([]);
  });
  it.each(
    FIGURES.flatMap(({ id, least, most }) =>
      least === undefined || most === undefined
        ? []
        : [[id, least] as const, [id, most] as const]
    )
  )(
    "comes from the state with %s = %d",
    (id, value) => {
      expect(strange(withOwnFigures({ [id]: value }))).toEqual([]);
    },
    120_000
  );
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
  it("explains another cost each time", () => {
    const told = STOPS.filter((day) => day >= 42 && day < 140).map((day) =>
      words.newCostText(
        TYPICAL.first,
        stateAt(TYPICAL.first, day, f, { beforeDeciding: true })
      )
    );
    const names = told.map(
      (text) => /^Already in your bill: ([^$]+),/.exec(text)?.[1]
    );
    expect(names.every(Boolean)).toBe(true);
    expect(new Set(names).size).toBe(names.length);
  });
  it("gives the page's own words for the day of the request", () => {
    const s = stateAt([[0, ["four"]]], 14, f);
    expect(words.requestText(s)).toEqual({
      first:
        "New for both companies: customers write in German and French, too.",
      rest: "For Halvorn that is 12 days and $3,500 more, so $45,500. For you, 21 days and $27,390 more.",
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
      "Halvorn's owner tries the program out: it is good enough."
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
    expect(words.smallProgramText()).toContain(`by day ${end.finishedOn},`);
  });
});

describe("the first screen", () => {
  it("says how many figures there are, and where they come from", () => {
    expect(words.figuresCount()).toBe(
      "70 figures and rules: 23 from sources or worked out from them, read on 28 and 29 December 2026; 43 set by us; 3 invented; 1 our price."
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
