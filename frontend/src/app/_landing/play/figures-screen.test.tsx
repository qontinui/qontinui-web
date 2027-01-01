import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FIGURES, usd } from "./figures";
import { TYPICAL } from "./fixtures/typical";
import { BEST, replay, type Decisions } from "./game";
import { remember } from "./memory";
import { OWN_ROWS } from "./own-numbers";
import { PlayGame } from "./play-game";
import { costOf, start } from "./rules";
import { SWITCHES, resultUnder, switchResults } from "./switches";
import {
  BUTTONS,
  OWN_FIGURES,
  answerText,
  figuresIntro,
  originText,
  resultText,
  smallProgramText,
  teamMonth,
  teamMonthShort,
  valueText,
} from "./words";

const rest = () => act(() => vi.advanceTimersByTime(450));
/** jsdom opens a fold without telling the page; a browser does both. */
const openBox = (box: HTMLDetailsElement) => {
  act(() => {
    box.open = true;
    box.dispatchEvent(new Event("toggle"));
  });
  return box;
};
const foldOf = (title: string | RegExp) => {
  const box = screen
    .getByText(title, { selector: "summary" })
    .closest("details");
  if (!box) throw new Error(`${title} does not open`);
  return box;
};
const open = (title: string | RegExp) => openBox(foldOf(title));
const openAll = (box: HTMLElement) =>
  box.querySelectorAll("details").forEach(openBox);
const FOUR = {
  id: "four" as const,
  ...answerText(start(), "four"),
  month: teamMonth("four"),
  monthShort: teamMonthShort("four"),
};
const at = (decisions: Decisions) => {
  if (decisions.length > 0) remember(decisions);
  render(<PlayGame answers={[FOUR]} hint="" />);
  rest();
};
const press = (name: string, in_: HTMLElement = document.body) => {
  rest();
  fireEvent.click(within(in_).getByRole("button", { name }));
};
const result = () =>
  document.querySelector(".qp-own-result p")?.textContent ?? "";
const field = (id: string) => {
  const input = document.getElementById(`qp-own-${id}`);
  if (!(input instanceof HTMLInputElement)) throw new Error(`no field ${id}`);
  return input;
};
const type = (id: string, value: string) =>
  fireEvent.change(field(id), { target: { value } });
const openOwn = () => {
  const box = open(OWN_FIGURES.title);
  openAll(box);
  return box;
};

beforeEach(() => {
  sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("How we chose the figures", () => {
  it("has every row with its value, its origin, its reason and its source, from the first screen", () => {
    at([]);
    const box = open(BUTTONS.figures);
    expect(box.querySelector("p")?.textContent).toBe(figuresIntro());
    // The four that decide the result stand open; the others are six groups.
    expect(box.querySelectorAll("dt")).toHaveLength(4);
    expect(box.querySelectorAll("details:not([open])")).toHaveLength(6);
    openAll(box);
    const rows = [...box.querySelectorAll(".qp-rows > div")];
    expect(rows).toHaveLength(FIGURES.length);
    const shown = new Map(
      rows.map((row) => [row.querySelector("dt")?.textContent, row])
    );
    for (const row of FIGURES) {
      const one = shown.get(row.label);
      const text = one?.textContent ?? "";
      for (const part of [valueText(row), originText(row), row.basis ?? ""]) {
        expect(text, row.id).toContain(part);
      }
      expect(one?.querySelector("a")?.getAttribute("href") ?? undefined).toBe(
        row.url
      );
      if (row.source) expect(text).toContain(row.source);
      if (row.read) expect(text).toMatch(/Read on 2[89] December 2026\.$/);
    }
    // Nothing was played yet that another value could change.
    expect(box.querySelector(".qp-what-if")).toBeNull();
  });
  it("is there at a stop, directly below the bill", () => {
    at([[0, ["four"]]]);
    const box = foldOf(BUTTONS.figures);
    expect(box.previousElementSibling).toBe(foldOf(BUTTONS.bill));
    openAll(openBox(box));
    expect(box.querySelectorAll("dt")).toHaveLength(FIGURES.length);
  });
  it("opens from the line under the player's bill on the last screen", () => {
    at(TYPICAL.first);
    const box = foldOf(BUTTONS.figures);
    expect(box.open).toBe(false);
    press(BUTTONS.figures);
    expect(box.open).toBe(true);
    expect(box.querySelectorAll("dt")).toHaveLength(4);
    expect(document.activeElement).toBe(box.querySelector("summary"));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });
  it("says on the last screen what another value would do to the player's game", () => {
    at(TYPICAL.first);
    const box = open(BUTTONS.figures);
    openAll(box);
    const told = [...box.querySelectorAll(".qp-what-if")].map(
      (one) => one.textContent
    );
    expect(told).toEqual(
      FIGURES.flatMap(({ whatIf }) =>
        whatIf
          ? [
              `${whatIf.label}: ${resultText(resultUnder(TYPICAL.first, whatIf.instead))}.`,
            ]
          : []
      )
    );
    expect(told).toContain(
      "Three times as much: done on day 141, for $270,790."
    );
  });
});

describe("Nine examples", () => {
  const rowsOf = (box: HTMLElement) =>
    [...box.querySelectorAll("[data-switch]")].map((row) => [
      row.querySelector("dt")?.textContent,
      row.querySelector("dd")?.textContent,
    ]);
  const expected = (decisions: Decisions) =>
    switchResults(decisions).map(({ label, result: one }) => [
      label,
      resultText(one),
    ]);
  it("show what the player's own decisions then lead to", () => {
    at(TYPICAL.first);
    const box = open(BUTTONS.switches);
    const [played, ...nine] = rowsOf(box);
    expect(played).toEqual(["As you played", "done on day 141, for $253,650"]);
    expect(nine).toHaveLength(SWITCHES.length);
    expect(nine).toEqual(expected(TYPICAL.first));
    expect(box.textContent).toContain("and so does Halvorn's side");
    expect(box.textContent).toContain(smallProgramText());
  });
  it("stay with the player's own game while the page shows another one", () => {
    at(TYPICAL.first);
    open("How could you have spent less?");
    rest();
    const best = screen.getAllByRole("button", { name: BUTTONS.showGame })[1];
    if (best) fireEvent.click(best);
    rest();
    expect(document.querySelector(".qp-shown")).not.toBeNull();
    expect(rowsOf(open(BUTTONS.switches)).slice(1)).toEqual(
      expected(TYPICAL.first)
    );
    expect(expected(BEST)).not.toEqual(expected(TYPICAL.first));
    // So do the examples in the list of figures.
    const box = open(BUTTONS.figures);
    openAll(box);
    const all = FIGURES.flatMap(({ whatIf }) => (whatIf ? [whatIf] : []));
    expect(all.length).toBeGreaterThan(1);
    expect(
      [...box.querySelectorAll(".qp-what-if")].map((line) => line.textContent)
    ).toEqual(
      all.map(
        ({ label, instead }) =>
          `${label}: ${resultText(resultUnder(TYPICAL.first, instead))}.`
      )
    );
  });
});

describe("With your own figures", () => {
  it("has a field for each of the 39 rows, and none of their names looks like a secret", () => {
    at(TYPICAL.first);
    const fields = within(openOwn()).getAllByRole("textbox");
    expect(fields).toHaveLength(39);
    expect(fields.map(({ id }) => id).sort()).toEqual(
      OWN_ROWS.map(({ id }) => `qp-own-${id}`).sort()
    );
    for (const one of document.querySelectorAll("[id], [name]")) {
      expect(`${one.id} ${one.getAttribute("name")}`).not.toMatch(/token/i);
    }
    for (const row of OWN_ROWS) {
      expect(field(row.id)).toHaveAccessibleName(
        [row.label, row.unit].filter(Boolean).join(" ")
      );
      expect(field(row.id)).toHaveAccessibleDescription(/^Ours: /);
    }
  });
  it("plays the game again with them, and says what it understood", () => {
    at(TYPICAL.first);
    openOwn();
    expect(result()).toBe("With our figures: done on day 141, for $253,650.");
    type("agent-small", "600");
    type("agent-large", "6.000");
    // As the example with an agent three times as dear.
    expect(result()).toBe(
      "Estimate from your own figures: done on day 141, for $270,790. With ours: done on day 141, for $253,650."
    );
    expect(field("agent-large")).toHaveAccessibleDescription(
      /We read: \$6,000 a month for each developer\.$/
    );
    fireEvent.blur(field("agent-large"));
    expect(screen.getByRole("status").textContent).toBe(result());
  });
  it("keeps what was typed when it is wrong, says why, and calculates with ours", () => {
    at(TYPICAL.first);
    openOwn();
    type("talk", "a lot");
    expect(field("talk")).toHaveValue("a lot");
    expect(field("talk")).toBeInvalid();
    expect(field("talk")).toHaveAccessibleDescription(
      /We cannot read this as a number/
    );
    type("sick", "31");
    expect(field("sick")).toHaveValue("31");
    expect(field("sick")).toHaveAccessibleDescription(
      /We read: 31%\. Possible: 0% to 30%\./
    );
    expect(result()).toMatch(/^With our figures: /);
    type("sick", "30");
    expect(field("sick")).toBeValid();
    expect(result()).toMatch(/^Estimate from your own figures: /);
  });
  it("goes back to ours with one press", () => {
    at(TYPICAL.first);
    const box = openOwn();
    type("talk", "15");
    type("sick", "x");
    press(OWN_FIGURES.reset, box);
    expect(screen.getByRole("status")).toHaveTextContent(
      "With our figures: done on day 141, for $253,650."
    );
    expect(result()).toBe("With our figures: done on day 141, for $253,650.");
    expect(field("talk")).toHaveValue("5");
    expect(field("sick")).toHaveValue("5.5");
    expect(field("sick")).toBeValid();
  });
  it("changes nothing but its own result, and keeps nothing in the tab", () => {
    at(TYPICAL.first);
    const before = document.querySelector(".qp-bills")?.textContent;
    const kept = JSON.stringify({ ...sessionStorage });
    openOwn();
    type("pay-developer", "100000");
    expect(result()).toMatch(/^Estimate/);
    expect(document.querySelector(".qp-bills")?.textContent).toBe(before);
    expect(JSON.stringify({ ...sessionStorage })).toBe(kept);
  });
  it("is still there after a look at another game, and gone with the next game", () => {
    at(TYPICAL.first);
    openOwn();
    type("talk", "15");
    const own = result();
    open("How could you have spent less?");
    rest();
    const show = screen.getAllByRole("button", { name: BUTTONS.showGame })[0];
    if (show) fireEvent.click(show);
    openOwn();
    // Still about the game that was played.
    expect(result()).toBe(own);
    press(BUTTONS.again);
    expect(document.querySelector(".qp-first")?.textContent).toContain(
      `done on day 141, for ${usd(costOf(replay(TYPICAL.first)))}`
    );
    expect(screen.queryByText(OWN_FIGURES.title)).toBeNull();
    // At the end of the next game our figures count again.
    rest();
    fireEvent.click(screen.getByRole("button", { name: /^Four people/ }));
    press(BUTTONS.skip);
    press(BUTTONS.toTheEnd);
    openOwn();
    expect(field("talk")).toHaveValue("5");
    expect(result()).toMatch(/^With our figures: /);
  });
});
