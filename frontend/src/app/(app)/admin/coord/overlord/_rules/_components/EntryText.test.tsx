import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entry, PROOF } from "../__fixtures__/documents";
import { entryOf, RULES_DOCUMENT } from "../_lib/ruleModel";
import { EntryText } from "./EntryText";

const rule = entryOf(PROOF);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 0, 5, 12) });
});
afterEach(() => void vi.useRealTimers());

/** Each label with the texts that stand beside it. */
const labelled = (place: HTMLElement) =>
  within(place)
    .queryAllByRole("term")
    .map((term) => [
      term.textContent,
      ...within(term.parentElement as HTMLElement)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ]);

describe("EntryText", () => {
  it("shows what a rule says, each part under its own name", () => {
    const { container } = render(
      <EntryText document={RULES_DOCUMENT} entry={rule} />
    );
    expect(labelled(container).map(([label]) => label)).toEqual([
      "When",
      "Then",
      "Except",
      "Why",
      "Your words",
      "Built in",
    ]);
    expect(container).toHaveTextContent(
      "“never call it done without proof” (17 October)"
    );
  });

  it("shows several exceptions as a list", () => {
    const two = entry("a", { anti_triggers: ["one", "two"] });
    render(<EntryText document={RULES_DOCUMENT} entry={two} />);
    expect(screen.getByRole("list")).toHaveClass("list-disc");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("takes no room when a rule says nothing but its title", () => {
    const { container } = render(
      <EntryText document={RULES_DOCUMENT} entry={entry("a")} />
    );
    expect(container).toBeEmptyDOMElement();
  });
});
