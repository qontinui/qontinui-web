import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PROOF } from "../__fixtures__/documents";
import type { Texts } from "../_lib/entryParts";
import { draftOf, entryOf, RULES_DOCUMENT } from "../_lib/ruleModel";
import { EntryCompare } from "./EntryCompare";

const rule = entryOf(PROOF);

/** Shows both texts, and gives each part by its label. */
function compare(now: Partial<Texts>) {
  render(
    <EntryCompare
      document={RULES_DOCUMENT}
      before={rule}
      now={{ ...draftOf(rule), ...now }}
      names={(id) => `“${id}”`}
      beforeHeading="Until 4 January"
      nowHeading="Today"
    />
  );
  return (label: string) => {
    const terms = screen.getAllByRole("term");
    const term = terms.find(({ textContent }) => textContent === label);
    if (!term) throw new Error(`no part is called ${label}`);
    return term.parentElement as HTMLElement;
  };
}
/** What stands under one of the two headings of a part. */
const side = (part: HTMLElement, heading: string) =>
  within(part).getByText(heading).parentElement as HTMLElement;
const marked = (place: HTMLElement, tag: "del" | "ins") =>
  [...place.querySelectorAll(tag)].map((e) => e.textContent);

describe("EntryCompare", () => {
  it("shows a part that differs in both texts, with the words marked", () => {
    const then = compare({
      then: "It checks each item against its proof.",
    })("Then changed");
    const before = side(then, "Until 4 January");
    expect(marked(before, "del")).toEqual([
      "An item without proof is work left.",
    ]);
    expect(marked(before, "ins")).toEqual([]);
    const now = side(then, "Today");
    expect(now).toHaveTextContent("It checks each item against its proof.");
    expect([...marked(now, "del"), ...marked(now, "ins")]).toEqual([]);
  });

  it("shows what is the same once, so that the eye finds what is not", () => {
    const part = compare({ then: "It stops." });
    for (const label of ["In one sentence", "When", "Except", "Why"]) {
      expect(within(part(label)).queryByText("Today")).toBeNull();
      expect(marked(part(label), "ins")).toEqual([]);
    }
    expect(screen.getAllByText(rule.why)).toHaveLength(1);
  });

  it("says so where one of the two says nothing", () => {
    const why = compare({ why: "" })("Why changed");
    expect(side(why, "Until 4 January")).toHaveTextContent(rule.why);
    expect(side(why, "Today")).toHaveTextContent("Nothing");
  });
});
