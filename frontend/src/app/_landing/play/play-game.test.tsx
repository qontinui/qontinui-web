import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { FirstAnswer } from "./first-screen";
import { TYPICAL } from "./fixtures/typical";
import { TEAM_IDS, stateAt, type Decisions } from "./game";
import { PlayGame } from "./play-game";
import { costOf, inTens, outlookOf, ownDaysOf, start, sumsOf } from "./rules";
import { answerText, firstHint, teamMonth, teamMonthShort } from "./words";

const ANSWERS: FirstAnswer[] = TEAM_IDS.map((id) => ({
  id,
  ...answerText(start(), id),
  month: teamMonth(id),
  monthShort: teamMonthShort(id),
}));
const HINT = firstHint();
const open = () => render(<PlayGame answers={ANSWERS} hint={HINT} />);

const button = (name: RegExp | string) => screen.getByRole("button", { name });
const press = (name: RegExp | string) => {
  // As a browser does; `fireEvent` leaves the focus where it was.
  act(() => button(name).focus());
  fireEvent.click(button(name));
};
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
const text = (selector: string) =>
  document.querySelector(selector)?.textContent ?? "";
/** Starts with an answer and is at the next stop. */
const begin = (team: RegExp) => {
  open();
  press(team);
};
const usd = (amount: number) =>
  `$${(Math.round(amount / 10) * 10).toLocaleString("en-US")}`;

describe("a game", () => {
  it("shows at every stop the day, both numbers and the total that the rules give", () => {
    open();
    expect(heading()).toBe("Can your team keep up?");
    press(/^Four people/);
    const decisions: Decisions = TYPICAL.first;
    for (const [i, [day, choices]] of decisions.entries()) {
      if (i === 0) continue;
      expect(heading()).toBe(`Day ${day}`);
      const s = stateAt(decisions.slice(0, i), day);
      const { out } = inTens(sumsOf(s));
      const yours = text(".qp-co.qp-y");
      expect(yours).toContain(`${usd(out)} to others`);
      expect(yours).toContain(`${ownDaysOf(s)} days of your people`);
      expect(yours).toContain(`Bill so far: ${usd(costOf(s))}`);
      const now = outlookOf(s);
      expect(text(".qp-decide h2")).toContain(`finish on day ${now.day}, `);
      expect(text(".qp-decide h2")).toContain(`for ${usd(now.cost)} in all.`);
      const answer = document.querySelector(`[data-choice="${choices[0]}"]`);
      if (!answer) throw new Error(`${choices[0]} is not offered`);
      fireEvent.click(answer);
    }
  });
  it("takes back the last decision at a stop", () => {
    begin(/^Two people/);
    press("Leave it as it is");
    press("Undo the last decision");
    expect(heading()).toBe("Day 14");
    press("Undo the last decision");
    expect(heading()).toBe("Can your team keep up?");
    press(/^Two people/);
    for (const day of [14, 42, 70, 98, 126]) {
      expect(heading()).toBe(`Day ${day}`);
      if (day === 126) {
        expect(text(".qp-day")).toContain("your final decision");
        press("Undo the last decision");
        expect(heading()).toBe("Day 98");
        break;
      }
      press("Leave it as it is");
    }
  });
});

describe("several decisions at one stop", () => {
  it("are held, count everywhere at once, and are taken back first", () => {
    begin(/^Two people/);
    const box = () =>
      screen.getByLabelText("Make several decisions at this stop");
    fireEvent.click(box());
    press(/^Plan: /);
    press(/^Take a product manager/);
    expect(heading()).toBe("Day 14");
    expect(
      screen.getByText(
        "Decided for day 14: take a product manager from another project."
      )
    ).toBeInTheDocument();
    expect(
      button(/^Plan: product manager \(from day 29\)/)
    ).toBeInTheDocument();
    const s = stateAt(
      [
        [0, ["two"]],
        [14, ["take:product"]],
      ],
      14
    );
    expect(text(".qp-decide h2")).toContain(
      `for ${usd(outlookOf(s).cost)} in all.`
    );
    press("Undo the last decision");
    expect(screen.queryByText(/^Decided for day 14/)).toBeNull();
    expect(heading()).toBe("Day 14");
    press(/^Plan: /);
    press(/^Take a product manager/);
    press("That is all: let the clock run");
    expect(heading()).toBe("Day 42");
    expect(box()).not.toBeChecked();
  });
});

describe("a desk", () => {
  it("is a button that reads as one sentence, and opens and closes", () => {
    begin(/^Four people/);
    const build = () => button(/^Build: /);
    expect(build()).toHaveAccessibleName(
      "Build: developer, AI agent. In two weeks, 30 days of work wait here"
    );
    expect(build()).toHaveAttribute("aria-expanded", "false");
    press(/^Check: /);
    expect(button(/^Check: /)).toHaveAttribute("aria-expanded", "true");
    expect(text(".qp-why p")).toMatch(
      /^Check: somebody reads what was written and finds the mistakes\./
    );
    expect(button("Change nothing: let the clock run")).toBeInTheDocument();
    press(/^Check: /);
    expect(button(/^Check: /)).toHaveAttribute("aria-expanded", "false");
    press(/^Test: /);
    press("Back to the suggestions");
    expect(button("Leave it as it is")).toBeInTheDocument();
  });
});
