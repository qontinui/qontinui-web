import { describe, expect, it } from "vitest";
import { entry } from "../__fixtures__/documents";
import { changeWords, earlierText, lastChangeWords } from "./changeWords";
import { NO_REASON, NOT_SAID, RESTORED } from "./entryUpdates";
import { rejection, takeOver } from "./suggestions";

/** Monday, 4 January 2027, 14:05 on the clock of whoever runs the test. */
const NOW = new Date(2027, 0, 4, 14, 5).getTime();
const ON = new Date(2027, 0, 2, 9, 30).toISOString();

describe("the words about a change", () => {
  const words = (by: string | null, note: string | null) =>
    changeWords("Changed", { on: ON, by, note }, NOW);

  it("name the time, who made it and why", () => {
    expect(words("an agent", "too long")).toBe(
      "Changed on 2 January at 09:30 by an agent: too long."
    );
    expect(words("the operator", "why not?")).toBe(
      "Changed on 2 January at 09:30 by you: why not?"
    );
  });

  it("leave out what nobody wrote down", () => {
    const nothing = { on: null, by: null, note: null };
    expect(changeWords("Changed", nothing, NOW)).toBe("Changed.");
    expect(words(null, null)).toBe("Changed on 2 January at 09:30.");
  });

  it("say nothing for a reason that only the page noted", () => {
    expect(words("the operator", NO_REASON)).toBe(words("the operator", null));
    expect(words("the operator", RESTORED)).toBe(words("the operator", null));
    expect(words("the operator", NOT_SAID)).toBe(
      "Changed on 2 January at 09:30 by you: you did not say this."
    );
  });
});

describe("the last change of an entry", () => {
  const told = (
    by: string,
    why: string,
    fields: Parameters<typeof entry>[1] = {}
  ) =>
    lastChangeWords(
      entry("rule", {
        bounds: `Changed 2027-01-02 by ${by}: ${why}`,
        ...fields,
      }),
      NOW
    );
  const YOU = "the operator";

  it("is told by what became of it", () => {
    expect(told(YOU, "too long")).toBe(
      "Last changed on 2 January by you: too long."
    );
    expect(told(YOU, "too long", { status: "retired" })).toBe(
      "Deleted on 2 January by you: too long."
    );
    expect(told(YOU, RESTORED)).toBe("Restored on 2 January by you.");
  });

  it("is told of a suggestion that ended, without a name that only programs use", () => {
    const ended = (why: string) =>
      told(YOU, why, {
        status: "retired",
        links: ["agent 2026-12-29", "replaces one"],
      });
    expect(ended(rejection("we never do this"))).toBe(
      "Rejected on 2 January by you: we never do this."
    );
    expect(ended(rejection(""))).toBe("Rejected on 2 January by you.");
    expect(ended(takeOver("one"))).toBe(
      "Taken over into a rule on 2 January by you."
    );
  });

  it("is said to be unknown, or never to have been", () => {
    expect(lastChangeWords(entry("rule"), NOW)).toBe(
      "Not changed since it was written down."
    );
    expect(lastChangeWords(entry("rule", { status: "retired" }), NOW)).toBe(
      "Who deleted it, and when, is not noted."
    );
  });
});

describe("who suggested an entry", () => {
  const told = (bounds: string, ...links: string[]) =>
    lastChangeWords(entry("rule", { status: "proposed", bounds, links }), NOW);
  const AGENT = "agent 2026-12-29";

  it("is told with the reason given then", () => {
    expect(told("", AGENT)).toBe("Suggested on 29 December by an agent.");
    expect(
      told("Changed 2026-12-29 by an agent: it happened twice", AGENT)
    ).toBe("Suggested on 29 December by an agent: it happened twice.");
    expect(told("Changed 2027-01-02 by an agent: it happened twice")).toBe(
      "Suggested on 2 January by an agent: it happened twice."
    );
  });

  it("stays the agent when you rejected and restored it", () => {
    expect(told("Changed 2027-01-04 by the operator: restored", AGENT)).toBe(
      "Suggested on 29 December by an agent, restored on 4 January."
    );
  });

  it("stays the agent when somebody changed its text", () => {
    expect(told("Changed 2027-01-04 by the operator: shorter", AGENT)).toBe(
      "Suggested on 29 December by an agent. Last changed on 4 January by you: shorter."
    );
  });

  it("is not guessed", () => {
    expect(told("")).toBe("Who suggested it, and when, is not noted.");
  });
});

describe("an earlier text", () => {
  it("is called by the time until which it stood", () => {
    expect(earlierText(ON, NOW)).toBe(
      "the text that stood until 2 January at 09:30"
    );
    expect(earlierText(null, NOW)).toBe("the text before");
  });
});
