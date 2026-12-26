import { describe, expect, it } from "vitest";
import { manifest } from "../resolve";
import { NO_PART_SENTENCE, PRESENTED_PARTS, presentedPart } from "./parts";
import { operatorWords } from "./operator";
import { presentedWords } from "./presented";

const entries = Object.entries(PRESENTED_PARTS);

/** The internal terms of plan D8 that could stand in a name or a sentence. */
const INTERNAL =
  /[Ξλτ⋈]|\b(?:sub-?spaces?|manifest|taxonomy|coord|observers?|(?:live-|un)?prob(?:e|es|ed|ing)|verdicts?|envelopes?|drift(?:ed)?|credibility|honesty|blind|cov|cred|work[- ]units?|tenants?|not askable|ask it|runners?|slugs?|prs?|[a-z0-9]+_[a-z0-9_]+|[\w-]+\.rs)\b/i;

describe("presented part names and sentences (plan D7)", () => {
  it("holds at least the 70 parts of the plan's table", () => {
    expect(entries.length).toBeGreaterThanOrEqual(70);
  });

  it.each(entries)(
    "%s fits its cell and says nothing internal",
    (_id, part) => {
      expect(part.name.length).toBeLessThanOrEqual(22);
      expect(part.name).toMatch(/^[A-Z]/);
      expect(part.sentence.length).toBeLessThanOrEqual(100);
      expect(part.sentence).toMatch(/^[A-Z].*\.$/);
      expect(part.name).not.toMatch(INTERNAL);
      expect(part.sentence).not.toMatch(INTERNAL);
    }
  );

  it("gives no two parts one name", () => {
    const names = entries.map(([, part]) => part.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });

  it("names only parts the manifest lists", () => {
    const listed = new Set(manifest.subspaces.map((row) => row.id));
    expect(
      Object.keys(PRESENTED_PARTS).filter((id) => !listed.has(id))
    ).toEqual([]);
  });

  // Another session's new row must not turn its pull request red, so a
  // missing entry is reported and does not fail.
  it("prints the manifest rows no entry is written for", () => {
    const missing = manifest.subspaces
      .map((row) => row.id)
      .filter((id) => !(id in PRESENTED_PARTS));
    if (missing.length > 0) {
      console.warn(`parts.ts has no entry for: ${missing.join(", ")}`);
    }
    for (const id of missing) {
      expect(presentedPart(id).sentence).toBe(NO_PART_SENTENCE);
    }
  });

  it("falls back to the id in words and says that no sentence is written", () => {
    expect(presentedPart("a_part_added_later")).toEqual({
      name: "a part added later",
      sentence: "No plain description is written for this part yet.",
    });
  });
});

describe("a part in each view's words", () => {
  it("is the id in words and the manifest's description for the operator", () => {
    expect(operatorWords.parts.name("merge_train")).toBe("merge train");
    expect(operatorWords.parts.sentence("schema", "Ξ of the database")).toBe(
      "Ξ of the database"
    );
  });

  it("is the plain name and sentence while presenting", () => {
    expect(presentedWords.parts.name("coord")).toBe("Agent coordination");
    expect(presentedWords.parts.sentence("coord", "Ξ_coord's claims")).toBe(
      "Who has claimed which files, what each agent said it would do, and on which machine."
    );
  });
});
