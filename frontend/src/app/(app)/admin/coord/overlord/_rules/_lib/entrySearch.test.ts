import { describe, expect, it } from "vitest";
import { entry, RESTART_LEFT, RULES } from "../__fixtures__/documents";
import { foundIn, matches } from "./entrySearch";
import {
  COMMENTS_DOCUMENT,
  entriesOf,
  entryOf,
  RULES_DOCUMENT,
} from "./ruleModel";
import type { Entry } from "./ruleModel";

const NOW = new Date("2027-01-05T12:00:00Z");
const ALL = [...entriesOf(RULES), entryOf(RESTART_LEFT)];
const found = (query: string, entries: readonly Entry[] = ALL) =>
  entries
    .filter((e) => matches(RULES_DOCUMENT, e, query, NOW))
    .map((e) => e.id);

describe("matches", () => {
  it("finds the entries that hold every word, in any of their texts", () => {
    expect(found("PROOF runner")).toEqual(["finished-only-with-proof"]);
    expect(found("waits for me")).toEqual(["only-a-restart-was-left"]);
    expect(found("most-twice")).toEqual(["write-at-most-twice"]);
    expect(found("question needs")).toEqual(["finished-only-with-proof"]);
    expect(found("proof restart")).toEqual([]);
  });

  it("finds all for an empty search", () => {
    expect(found(" ")).toHaveLength(ALL.length);
  });

  it("takes the quotes of a phone for those of a keyboard, both ways", () => {
    const straight = entry("straight", { action: 'It doesn\'t say "done"' });
    const curly = entry("curly", { action: "It doesn’t say “done”" });
    for (const query of ['doesn\'t "done"', "doesn’t “done”"]) {
      expect(found(query, [straight, curly])).toEqual(["straight", "curly"]);
    }
  });

  it("finds a day as the page writes it, and no other day", () => {
    const on = (day: string) =>
      entry(day, { bounds: `The operator, ${day}: "ask once"` });
    const days = [on("2026-10-03"), on("2026-10-13"), on("2025-10-03")];
    expect(found("3 October", days)).toEqual(["2026-10-03", "2025-10-03"]);
    expect(found("ask 13 october", days)).toEqual(["2026-10-13"]);
    expect(found("3 October 2025", days)).toEqual(["2025-10-03"]);
  });

  it("finds a session, a decision, the last change and an open request", () => {
    const odd = entry("odd", {
      bounds: [
        "Changed 2027-01-04 by an agent: much shorter",
        "Asked 2027-01-05: close sooner",
      ].join("\n"),
      links: ["agent 2026-12-26", "session s-12", "decision d-34"],
    });
    for (const query of [
      "s-12",
      "d-34",
      "agent shorter",
      "4 January",
      "close sooner",
      "26 December",
    ]) {
      expect(found(query, [odd]), query).toEqual(["odd"]);
    }
  });
});

describe("foundIn", () => {
  const [proof] = ALL as [Entry];
  const where = (query: string) => foundIn(RULES_DOCUMENT, proof, query, NOW);

  it("names the part that holds what the title does not", () => {
    expect(where("judges")).toBe("in When");
    expect(where("proof loses")).toBe("in Why");
    expect(where("never")).toBe("in your words");
    expect(where("17 October")).toBe("in your words");
    expect(where("question")).toBe("in Except");
  });

  it("says nothing when the title has every word", () => {
    expect(where("finished proof")).toBeNull();
    expect(where("")).toBeNull();
  });

  it("calls the parts of a comment as the page does", () => {
    const comment = entryOf(RESTART_LEFT);
    expect(foundIn(COMMENTS_DOCUMENT, comment, "answered", NOW)).toBe(
      "in What happened"
    );
    expect(foundIn(COMMENTS_DOCUMENT, comment, "two", NOW)).toBe(
      "in the id of a decision"
    );
  });
});
