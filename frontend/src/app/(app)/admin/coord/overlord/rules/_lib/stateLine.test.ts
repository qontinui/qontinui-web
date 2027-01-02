import { describe, expect, it } from "vitest";
import { activityOf, minutesAgo, NOW } from "../../__fixtures__/activity";
import {
  entry,
  ONCE,
  PROOF,
  TAB_CLOSES,
} from "../../_rules/__fixtures__/documents";
import { entryOf } from "../../_rules/_lib/ruleModel";
import { casesSentence, stateLine } from "./stateLine";
import type { Known } from "./stateLine";

const DAY = 24 * 60;
const FRIDAY = minutesAgo(3 * DAY);
const SINCE = "since Friday 14:05";

const changed = (...byAgent: boolean[]): Known["changes"] => ({
  state: "ready",
  writtenDown: null,
  changes: byAgent.map((agent, i) => ({
    id: `rule-${i}`,
    what: "changed",
    before: entry("before"),
    now: entry("now"),
    on: null,
    by: agent ? "an agent" : "the operator",
    note: null,
    several: false,
    byAgent: agent,
    onlyOnPage: false,
    until: null,
  })),
});
const answered = (state: "loading" | "failed") => ({ ...changed(), state });

const run = (ago: number, rules: number | null) => ({
  at: minutesAgo(ago),
  rules,
  comments: null,
});
const ranAs = (
  runs: ReturnType<typeof run>[],
  over: Parameters<typeof activityOf>[1] = {}
): Known["use"] => ({
  activity: activityOf([], { hours: 720, runs, ...over }),
  failed: false,
});
const missing = (id: string, words = "A session waits for a person.") => ({
  id,
  session: { id: null, coord_id: null, title: null },
  at: minutesAgo(60),
  missing: words,
});

const IN_USE: Known["notRead"] = { state: "ready", ids: new Set() };
/** Version 7 was written three minutes ago, and every run since has read it. */
const GOOD: Known = {
  rules: {
    state: "ready",
    error: null,
    entries: [entryOf(PROOF)],
    changedAt: minutesAgo(3),
    readAt: minutesAgo(5),
  },
  waiting: [],
  requestsUnknown: false,
  use: ranAs([run(1, 7), run(2, 7)]),
  notRead: IN_USE,
  cases: [],
  changes: changed(),
  since: FRIDAY,
};
const line = (over: Partial<Known> = {}) =>
  stateLine({ ...GOOD, ...over }, NOW);
/** Every sentence of the line, in the order in which they are read. */
const said = (over: Partial<Known> = {}) => {
  const { headline, detail } = line(over);
  return [headline, ...detail].join(" ");
};

describe("the first sentences: is something held up?", () => {
  it("is calm when nothing is, and the runs follow the rules", () => {
    expect(line()).toEqual({
      level: "green",
      headline: "Nothing is held up.",
      detail: [
        `No rule changed ${SINCE}.`,
        "Followed by both runs since the last change.",
        "No case is left without a rule.",
        "Last run 1 minute ago.",
      ],
    });
  });

  it("counts what was suggested, without an alarm", () => {
    const suggested = (...n: number[]) => ({
      ...GOOD.rules,
      entries: n.map((i) => entryOf({ ...ONCE, clause_id: `s-${i}` })),
    });
    expect(line({ rules: suggested(1) })).toMatchObject({
      level: "green",
      headline:
        "Nothing is held up. 1 suggestion waits for your yes or no; until then today's rules hold.",
    });
    expect(line({ rules: suggested(1, 2, 3) }).headline).toMatch(
      / 3 suggestions wait for your yes or no; /
    );
  });

  it("is red only when no session has taken a change you asked for", () => {
    const asked = entryOf(TAB_CLOSES);
    expect(line({ waiting: [asked] })).toMatchObject({
      level: "red",
      headline:
        "1 rule waits for you: no session has taken the change you asked for yet.",
    });
    expect(line({ waiting: [asked, asked] }).headline).toBe(
      "2 rules wait for you: no session has taken the changes you asked for yet."
    );
  });

  it("does not know it when the session could not be looked up", () => {
    expect(line({ requestsUnknown: true })).toMatchObject({
      level: "amber",
      headline:
        "Nothing is held up. Not known whether a session has taken the change you asked for.",
    });
  });

  it("says since when it does not know the rules any more", () => {
    const rules = { ...GOOD.rules, error: "coord is busy" };
    expect(line({ rules })).toMatchObject({
      level: "amber",
      headline: "Not known since 14:00. Nothing was held up then.",
      detail: expect.arrayContaining([
        "The last refresh failed: this is how the rules stood at 14:00.",
      ]),
    });
    expect(line({ rules, waiting: [entryOf(TAB_CLOSES)] }).level).toBe("red");
  });

  it("says what it knows when there are no rules to show", () => {
    const without = (state: Known["rules"]["state"]) =>
      line({ rules: { ...GOOD.rules, state } });
    expect(without("loading")).toEqual({
      level: "amber",
      headline: "Reading the rules…",
      detail: [],
    });
    expect(without("failed").headline).toBe(
      "Not known whether something is held up."
    );
    expect(without("absent").headline).toBe(
      "This project has no rules for the overlord."
    );
  });
});

describe("what changed", () => {
  it("says how many rules changed, and how many of them by agents", () => {
    const words = (...byAgent: boolean[]) =>
      line({ changes: changed(...byAgent) }).headline;
    expect(words(true, true, true, false)).toBe(
      `Nothing is held up. 4 rules changed ${SINCE}, 3 by agents.`
    );
    expect(words(true, false)).toMatch(/2 rules changed .*, 1 by an agent\.$/);
    expect(words(true, true)).toMatch(/2 rules changed .*, all by agents\.$/);
    expect(words(true)).toMatch(/1 rule changed since .*, by an agent\.$/);
    expect(words(false, false)).toMatch(/2 rules changed since [^,]*\.$/);
  });

  it("does not take a failed read for no change", () => {
    expect(line({ changes: answered("failed") })).toMatchObject({
      level: "amber",
      headline: `Nothing is held up. What changed ${SINCE} is not known.`,
    });
    expect(said({ changes: answered("loading") })).not.toMatch(/changed since/);
  });

  it("says so when the rules are younger than your last visit", () => {
    const changes = { ...changed(false), writtenDown: minutesAgo(DAY * 2) };
    expect(said({ changes })).toContain(
      "1 rule changed since the rules were written down on 2 January."
    );
  });

  it("says on your first visit when a rule last changed, whatever was suggested or asked", () => {
    const entries = [
      entry("old", { links: ["operator 2026-10-17"] }),
      entry("changed", {
        bounds:
          "Changed 2026-12-28 by an agent: shorter\nAsked 2027-01-03: wait longer",
      }),
      entry("suggested", { status: "proposed", links: ["agent 2027-01-02"] }),
    ];
    const first = { since: null, changes: { ...changed(), state: "idle" } };
    expect(
      said({ ...first, rules: { ...GOOD.rules, entries } } as Partial<Known>)
    ).toContain("The rules last changed on 28 December.");
    expect(
      said({
        ...first,
        rules: { ...GOOD.rules, entries: [entry("without a day")] },
      } as Partial<Known>)
    ).not.toMatch(/last changed/);
  });
});

describe("whether runs follow the rules", () => {
  const NONE: Known["notRead"] = { state: "none", ids: new Set() };
  const unread = (...ids: string[]): Known["notRead"] => ({
    state: "ready",
    ids: new Set(ids),
  });

  it("says that every run since the last change followed them", () => {
    const words = (...runs: ReturnType<typeof run>[]) =>
      said({ use: ranAs(runs) });
    expect(words(run(1, 7), run(2, 7), run(3, 7), run(9, 6))).toContain(
      "Followed by all 3 runs since the last change."
    );
    expect(words(run(1, 7))).toContain(
      "Followed by the one run since the last change."
    );
    const many = Array.from({ length: 200 }, () => run(1, 7));
    expect(words(...many)).toContain(
      "Followed by each of the newest 200 runs since the last change."
    );
  });

  it("says that the last changes are not in use yet", () => {
    const use = ranAs([run(9, 6)]);
    expect(line({ use, notRead: unread("a", "b", "c") })).toMatchObject({
      level: "green",
      detail: expect.arrayContaining([
        "3 changes are not in use yet: the next run reads them.",
      ]),
    });
    expect(said({ use, notRead: unread("a") })).toContain(
      "1 change is not in use yet: the next run reads it."
    );
  });

  it("is amber when runs read an older text, and says so first", () => {
    expect(
      line({ use: ranAs([run(1, 6), run(2, 6)]), notRead: unread("a") })
    ).toMatchObject({
      level: "amber",
      headline:
        "Nothing is held up. 1 change is not in use yet: the 2 runs since then read an older text.",
    });
    expect(
      line({ use: ranAs([run(1, 7), run(2, 6), run(3, 7), run(9, 6)]) })
    ).toMatchObject({
      level: "amber",
      headline:
        "Nothing is held up. 1 of 3 runs since the last change read an older text.",
    });
  });

  it("does not know it of runs that recorded nothing", () => {
    const use = ranAs([run(1, null)]);
    expect(line({ use, notRead: NONE })).toMatchObject({
      level: "amber",
      headline:
        "Nothing is held up. Not known yet: whether runs follow these rules, and which cases had no rule. No run has recorded it so far.",
    });
    expect(
      line({ use: ranAs([run(1, 7), run(2, null), run(3, 7)]) })
    ).toMatchObject({
      level: "amber",
      headline:
        "Nothing is held up. Followed by 2 of 3 runs since the last change; the other did not record it.",
    });
  });

  it("speaks of the cases alone once a run has recorded one", () => {
    const use = ranAs([run(1, null)], { no_rule: [missing("one")] });
    expect(line({ use, notRead: NONE, cases: [missing("one")] })).toMatchObject(
      {
        headline:
          "Nothing is held up. Not known yet whether runs follow these rules: no run has recorded it so far.",
        detail: expect.arrayContaining([
          "1 case had no rule: “A session waits for a person.”",
        ]),
      }
    );
  });

  it("knows when there was no run at all", () => {
    expect(said({ use: ranAs([]), notRead: NONE })).toContain(
      "Not known whether runs follow these rules: there was no run in the last 30 days."
    );
  });

  it("is not green while it reads what the runs did, or when it could not", () => {
    const nothing = { activity: null, failed: false };
    const reading = {
      level: "amber",
      headline: "Nothing is held up. Reading what the runs read…",
    };
    expect(line({ use: nothing })).toMatchObject(reading);
    const { ids } = IN_USE;
    expect(line({ notRead: { state: "loading", ids } })).toMatchObject(reading);
    expect(line({ use: { ...nothing, failed: true } })).toMatchObject({
      level: "amber",
      headline:
        "Nothing is held up. Not known whether runs follow these rules, or which cases had no rule: the records could not be read.",
    });
    expect(line({ notRead: { state: "failed", ids } })).toMatchObject({
      level: "amber",
      headline:
        "Nothing is held up. Not known whether runs follow these rules: the version that they read could not be read.",
    });
  });

  it("tells an older answer from a new one", () => {
    const { activity } = GOOD.use;
    expect(line({ use: { activity, failed: true } })).toMatchObject({
      level: "amber",
      headline: expect.stringMatching(
        / What the runs did could not be read again since 1\d:\d\d\.$/
      ),
      detail: expect.arrayContaining([
        "Followed by both runs since the last change.",
      ]),
    });
  });

  it("is amber when only a part of the records could be read", () => {
    const gap = "The records of the last hour could not be read.";
    const part = ranAs([run(1, 7), run(2, 7)], { complete: false, gap });
    expect(line({ use: part })).toMatchObject({
      level: "amber",
      headline:
        "Nothing is held up. Followed by both runs since the last change, in what could be read.",
      detail: expect.arrayContaining([
        "No case is left without a rule, in what could be read.",
        gap,
      ]),
    });
    const before = ranAs([run(9, 6)], { complete: false });
    expect(line({ use: before, notRead: unread("a") })).toMatchObject({
      level: "amber",
      headline:
        "Nothing is held up. 1 change is not in use yet, in what could be read: the next run reads it.",
    });
    const silent = ranAs([run(1, null)], { complete: false });
    expect(line({ use: silent, notRead: NONE }).headline).toMatch(
      /No run has recorded it so far, in what could be read\.$/
    );
  });

  it("leaves the doubts for later while a rule waits for you", () => {
    const waiting = [entryOf(TAB_CLOSES)];
    const { headline, detail } = line({
      waiting,
      use: ranAs([run(1, null)]),
      notRead: NONE,
    });
    expect(headline).not.toMatch(/Not known/);
    expect(detail).toContainEqual(expect.stringMatching(/^Not known yet: /));
  });
});

describe("the cases without a rule", () => {
  const two = [missing("one", "Two sessions own one branch."), missing("two")];

  it("names the newest in the line", () => {
    expect(said({ cases: two })).toContain(
      "2 cases had no rule, the newest: “Two sessions own one branch.”"
    );
  });

  it("does not take a part of them for all", () => {
    const use = ranAs([run(1, 7)], { complete: false, no_rule: two });
    expect(said({ use, cases: two })).toContain("At least 2 cases had no rule");
    const many = Array.from({ length: 200 }, (_, i) => missing(`${i}`));
    const newest = ranAs([run(1, 7)], { no_rule: many });
    expect(said({ use: newest, cases: many })).toContain(
      "At least 200 cases had no rule"
    );
    expect(casesSentence(many, newest)).toBe(
      "No rule fitted these cases, so a run decided them by its own judgement. Only the newest 200 are known."
    );
    expect(casesSentence(two, use)).toMatch(/there may be more\.$/);
  });

  it("says above the list why it is empty", () => {
    const sentence = (use: Known["use"]) => casesSentence([], use);
    expect(sentence(GOOD.use)).toBe("No case is left without a rule.");
    expect(sentence(ranAs([run(1, 7)], { complete: false }))).toBe(
      "No case is left without a rule, in what could be read."
    );
    expect(sentence(ranAs([run(1, null)]))).toBe(
      "Not known yet: no run has recorded so far whether a case had no rule."
    );
    expect(sentence({ activity: null, failed: true })).toBe(
      "The cases without a rule could not be read."
    );
    expect(sentence({ activity: null, failed: false })).toBe(
      "Reading the cases without a rule…"
    );
  });
});
