import { describe, expect, it } from "vitest";
import {
  LINE_ENDS,
  ONCE,
  PROOF,
  RESTART_LEFT,
} from "../__fixtures__/documents";
import { draftOf, entryOf } from "./ruleModel";
import {
  boundsOf,
  draftProblems,
  readBounds,
  storable,
  storedDraft,
  withLink,
  withoutLastChange,
} from "./storedText";

const SESSION = "11111111-2222-4333-8444-555555555555";
const draft = draftOf(entryOf(PROOF));

describe("a typed text, as coord can store it", () => {
  it.each([
    ["a blank line", "one\n\n \ntwo", "one\ntwo"],
    ["a label", "- **action:** nothing", "**action:** nothing"],
    ["a label behind spaces", "  - **links:** a, b", "**links:** a, b"],
    ["the start of another entry", "## clause: other", "clause: other"],
    ["such a start behind spaces", "   ## clause: other", "clause: other"],
    ["spaces at the end of a line", "one  \ntwo\t", "one\ntwo"],
  ])("changes %s", (_what, text, stored) => {
    expect(storable(text)).toBe(stored);
  });

  it.each(LINE_ENDS)("ends a line at every sign that does: $name", (told) => {
    const typed = ["one ", "", "- **action:** two", " ## clause: three"];
    expect(storable(typed.join(told.end))).toBe(
      "one\n**action:** two\nclause: three"
    );
    expect(
      storedDraft({
        ...draft,
        title: `one${told.end}two`,
        except: [`three${told.end}${told.end}four`],
        why: `five${told.end}six`,
      })
    ).toMatchObject({
      title: "one two",
      except: ["three four"],
      why: "five six",
    });
  });

  it("keeps lists, other headings and colons", () => {
    const text = "1. first\n- second: this\n## a heading\n**bold:** yes";
    expect(storable(text)).toBe(text);
  });

  it("shows the form what will be stored", () => {
    expect(
      storedDraft({
        title: " two\nlines ",
        when: "a\n\nb",
        then: "- **action:** c",
        except: ["d\ne", "", "  "],
        why: "f\ng",
        question: null,
      })
    ).toEqual({
      title: "two lines",
      when: "a\nb",
      then: "**action:** c",
      except: ["d e"],
      why: "f g",
      question: null,
    });
  });

  it("takes no form without a sentence, and no endless one", () => {
    expect(draftProblems(draft)).toEqual([]);
    expect(draftProblems({ ...draft, title: " \n " })).toEqual([
      "Write one sentence that says what it does.",
    ]);
    expect(draftProblems({ ...draft, title: "x".repeat(201) })).toEqual([
      "The first sentence is longer than 200 characters.",
    ]);
  });

  it("keeps a comma out of a link, where it would end it", () => {
    expect(withLink(["question:a", "plan b"], "question:", "c, d")).toEqual([
      "plan b",
      "question:c d",
    ]);
    expect(withLink(["question:a"], "question:", null)).toEqual([]);
  });
});

describe("the lines that coord holds as one field", () => {
  it("name the reason, the last change and an open request", () => {
    const bounds = [
      "Why: first line",
      "a line nobody labelled",
      "Changed 2027-01-04 by an agent: it was: too long",
      `Asked 2027-01-05, session ${SESSION}: close after 5 minutes`,
    ].join("\n");
    expect(readBounds(bounds)).toMatchObject({
      why: "first line\na line nobody labelled",
      changed: { date: "2027-01-04", by: "an agent", text: "it was: too long" },
      request: {
        date: "2027-01-05",
        session: SESSION,
        text: "close after 5 minutes",
      },
    });
    expect(readBounds("Asked 2027-01-05: close sooner").request).toEqual({
      date: "2027-01-05",
      session: null,
      text: "close sooner",
    });
  });

  it.each(LINE_ENDS.slice(2))(
    "end only where coord ends a line, not at $name",
    ({ end }) => {
      const bounds = [
        `The operator, 2026-10-17: "never${end}ever"`,
        `Changed 2027-01-04 by an agent: too${end}long`,
        `Asked 2027-01-05: close${end}sooner`,
      ].join("\n");
      expect(readBounds(bounds)).toMatchObject({
        why: "",
        words: [{ date: "2026-10-17", text: `never${end}ever` }],
        changed: { by: "an agent", text: `too${end}long` },
        request: { text: `close${end}sooner` },
      });
    }
  );

  it("are read whole: what stands on two lines is joined", () => {
    const read = readBounds(
      [
        "Built in: the runner checks it.",
        "Built in: coord counts it too.",
        `Asked 2027-01-05, session ${SESSION}: close sooner`,
        "Asked 2027-01-06: and ask first",
      ].join("\n")
    );
    expect(read.builtIn).toBe("the runner checks it. coord counts it too.");
    expect(read.request).toEqual({
      date: "2027-01-06",
      session: SESSION,
      text: "close sooner and ask first",
    });
    expect(boundsOf(read)).toContain("coord counts it too.");
    expect(boundsOf(read)).toContain("close sooner and ask first");
  });

  it("are written as they were read, and hold the last change apart", () => {
    const changed = "Changed 2027-01-04 by an agent: too long";
    for (const { bounds } of [PROOF, ONCE, RESTART_LEFT]) {
      expect(boundsOf(readBounds(bounds))).toBe(bounds);
      expect(withoutLastChange(`${bounds}\n${changed}`)).toBe(bounds);
    }
  });
});
