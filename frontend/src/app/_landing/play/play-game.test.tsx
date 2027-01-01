import { StrictMode } from "react";

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NEW_FINISH_DAY } from "../film/project";
import { pace } from "./clock-screen";
import type { FirstAnswer } from "./first-screen";
import { TYPICAL } from "./fixtures/typical";
import { LAST_DAY, TEAM_IDS, replay, stateAt, type Decisions } from "./game";
import { PlayGame } from "./play-game";
import { costOf, inTens, outlookOf, ownDaysOf, start, sumsOf } from "./rules";
import { answerText, firstHint, teamMonth, teamMonthShort } from "./words";

const broken = vi.hoisted(() => ({ isBroken: false }));
vi.mock("./stop-screen", async (original) => {
  const real = await original<typeof import("./stop-screen")>();
  return {
    StopScreen: (props: Parameters<typeof real.StopScreen>[0]) => {
      if (broken.isBroken) throw new Error("cannot be drawn");
      return real.StopScreen(props);
    },
  };
});

const ANSWERS: FirstAnswer[] = TEAM_IDS.map((id) => ({
  id,
  ...answerText(start(), id),
  month: teamMonth(id),
  monthShort: teamMonthShort(id),
}));
const HINT = firstHint();
const open = () => render(<PlayGame answers={ANSWERS} hint={HINT} />);

/** Long enough that a press counts again. */
const rest = () => act(() => vi.advanceTimersByTime(450));
const later = (ms: number, step = 20) => {
  for (let t = 0; t < ms; t += step) act(() => vi.advanceTimersByTime(step));
};
const button = (name: RegExp | string) => screen.getByRole("button", { name });
const press = (name: RegExp | string) => {
  rest();
  // As a browser does; `fireEvent` leaves the focus where it was.
  act(() => button(name).focus());
  fireEvent.click(button(name));
};
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
const text = (selector: string) =>
  document.querySelector(selector)?.textContent ?? "";
const status = () => screen.getByRole("status").textContent ?? "";
/** Starts with an answer and is at the next stop. */
const begin = (team: RegExp) => {
  open();
  press(team);
  press("Skip");
};
const withMotion = (isLess: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: isLess && query.includes("reduced-motion"),
  }));
const usd = (amount: number) =>
  `$${(Math.round(amount / 10) * 10).toLocaleString("en-US")}`;

let isHidden = false;
const hide = (value: boolean) => {
  isHidden = value;
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
};

beforeEach(() => {
  sessionStorage.clear();
  broken.isBroken = false;
  isHidden = false;
  withMotion(false);
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(document, "hidden", "get").mockImplementation(() => isHidden);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a game", () => {
  it("shows at every stop the day, both numbers and the total that the rules give", () => {
    open();
    expect(heading()).toBe("Can your team keep up?");
    press(/^Four people/);
    const decisions: Decisions = TYPICAL.first;
    for (const [i, [day, choices]] of decisions.entries()) {
      if (i === 0) continue;
      press("Skip");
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
      rest();
      const answer = document.querySelector(`[data-choice="${choices[0]}"]`);
      if (!answer) throw new Error(`${choices[0]} is not offered`);
      fireEvent.click(answer);
    }
    // The last answer says so, and the clock runs to the end.
    expect(text(".qp-led")).toContain(
      "That was your final decision: the clock now runs to the end."
    );
    press("Skip");
    const end = replay(decisions);
    expect(heading()).toContain("You kept up with Halvorn.");
    expect(heading()).toContain(
      `You were done first: day ${end.finishedOn} against day 148.`
    );
    expect(heading()).toContain(`gave ${ownDaysOf(end)} days of your people`);
    expect(
      screen.getByText(/^So each of those days saved you \$62\./)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Describe your own project" })
    ).toHaveAttribute("href", "/#start");
  });
  it("names where the first answer leads, with the whole amount", () => {
    open();
    press(/^Four people/);
    expect(text(".qp-led")).toBe(
      "With four people you finish on day 206, 70 days after Halvorn, for $273,030 in all: $11,450 to others (AI agent, training, servers), and the rest is 481 days of your people."
    );
  });
  it("says at the next stop in short where the last decision led", () => {
    begin(/^Four people/);
    expect(document.querySelector(".qp-told")).toBeNull();
    press(/^Take a developer/);
    expect(text(".qp-led")).toMatch(
      /^You finish 55 days earlier, on day 172, for \$278,180 in all: \$22,230 less\./
    );
    press("Skip");
    expect(text(".qp-told")).toBe(
      "Last decision: 55 days earlier, $22,230 less."
    );
  });
  it("takes back the last decision at a stop, while the clock runs, and on the last screen", () => {
    begin(/^Two people/);
    press("Leave it as it is");
    press("Undo the last decision");
    expect(heading()).toBe("Day 14");
    press("Undo the last decision");
    expect(heading()).toBe("Can your team keep up?");
    press(/^Two people/);
    press("Skip");
    for (const day of [14, 42, 70, 98, 126]) {
      expect(heading()).toBe(`Day ${day}`);
      if (day === 126) {
        expect(text(".qp-day")).toContain("your final decision");
      }
      press("Leave it as it is");
      press("Skip");
    }
    expect(heading()).toContain("You did not keep up with Halvorn.");
    press("Undo the last decision");
    expect(heading()).toBe("Day 126");
  });
  it("goes to the end without another decision, and back to the same stop", () => {
    begin(/^Four people/);
    press("Skip to the end");
    expect(heading()).toContain(
      "Halvorn was done first: day 148 against day 227."
    );
    press("Back to day 14");
    expect(heading()).toBe("Day 14");
  });
  it("starts anew with how the last one ended", () => {
    begin(/^Four people/);
    press("Skip to the end");
    press("Play again");
    expect(heading()).toBe("Can your team keep up?");
    expect(
      screen.getByText("Last time: done on day 227, for $300,410 in all.")
    ).toBeInTheDocument();
    expect(sessionStorage).toHaveLength(0);
  });
});

describe("several decisions at one stop", () => {
  it("are held, count everywhere at once, and are taken back first", () => {
    begin(/^Two people/);
    const box = () =>
      screen.getByLabelText("Make several decisions at this stop");
    rest();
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
    press("Skip");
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
    expect(button(/^Test: /)).toHaveFocus();
  });
});

describe("the clock", () => {
  const day = () => Number(/^Day (\d+)/.exec(heading() ?? "")?.[1]);

  it("shows a day every 280 ms and stops at the next question, with the focus on the day", () => {
    open();
    press(/^Four people/);
    expect(button("Skip")).toHaveFocus();
    later(280 * 3 + 20);
    expect(day()).toBe(3);
    later(280 * 11);
    expect(heading()).toBe("Day 14");
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });
  it("moves neither Skip nor Undo out of the place above what changes", () => {
    open();
    press(/^Four people/);
    const all = [...document.querySelectorAll(".qp-stop > *")];
    const at = (selector: string) =>
      all.findIndex(
        (part) => part.matches(selector) || part.querySelector(selector)
      );
    expect(at(".qp-skip")).toBe(0);
    expect(all[2]).toHaveTextContent("Undo the last decision");
    expect(at(".qp-totals")).toBe(3);
  });
  it("waits while nobody looks at the tab", () => {
    open();
    press(/^Four people/);
    later(600);
    expect(day()).toBe(2);
    hide(true);
    later(5_000, 100);
    expect(day()).toBe(2);
    hide(false);
    later(300);
    expect(day()).toBe(3);
  });
  it("ends with Escape as with Skip", () => {
    open();
    press(/^Four people/);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(heading()).toBe("Day 14");
  });
  describe("behind a box over the page, as the one for signing in", () => {
    /** As the site's own box: in the body, beside the page. */
    const cover = async () => {
      const box = document.createElement("div");
      box.setAttribute("role", "dialog");
      box.dataset.state = "open";
      const change = async (to: () => void) => {
        // The page hears of it a moment later.
        await act(async () => to());
      };
      await change(() => document.body.append(box));
      return () => change(() => box.remove());
    };
    it("waits, and goes on afterwards", async () => {
      open();
      press(/^Four people/);
      later(600);
      expect(day()).toBe(2);
      const uncover = await cover();
      later(5_000, 100);
      expect(day()).toBe(2);
      await uncover();
      later(300);
      expect(day()).toBe(3);
    });
    it("is not ended by the Escape that belongs to the box", async () => {
      open();
      press(/^Four people/);
      const uncover = await cover();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(day()).toBe(0);
      await uncover();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(heading()).toBe("Day 14");
    });
  });
  it("is not ended by an Escape that something else has used", () => {
    open();
    press(/^Four people/);
    const use = (event: Event) => event.preventDefault();
    document.addEventListener("keydown", use, { once: true });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(day()).toBe(0);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(heading()).toBe("Day 14");
  });
  it("takes at most six seconds once Halvorn is done", () => {
    for (const to of [150, 227, 306, LAST_DAY]) {
      let ms = 0;
      for (let on = NEW_FINISH_DAY; on < to; ) {
        const step = pace(on, to);
        expect(step.ms).toBeGreaterThanOrEqual(50);
        ms += step.ms;
        on += step.days;
      }
      expect(ms).toBeLessThanOrEqual(6_100);
    }
    expect(pace(0, 14)).toEqual({ ms: 280, days: 1 });
  });
  it("tells what happens in both companies, and says where nothing was worth a stop", () => {
    open();
    press(/^Four people/);
    later(280 * 2 + 20);
    const [halvorn, you] = [...document.querySelectorAll(".qp-event")];
    expect(halvorn).toHaveTextContent(
      "Halvorn, day 0: Its owner says what the program must do, and agrees to the plan."
    );
    expect(you).toHaveTextContent(
      "You, day 1: Your four people start. Your other projects now have to do without them."
    );
    expect(text(".qp-y .qp-others")).toContain("four people missing");
    expect(document.querySelectorAll(".qp-y .qp-empty i")).toHaveLength(4);
  });
  it("does not run for somebody who asked for less motion; the stop says where the answer led", () => {
    withMotion(true);
    open();
    press(/^Four people/);
    expect(heading()).toBe("Day 14");
    expect(text(".qp-told")).toMatch(/^With four people you finish on day 206/);
    expect(status()).toMatch(/^With four people .* Day 14\. Halvorn: \$4,090/);
  });
  it("keeps what moves out of the UI Bridge", () => {
    open();
    press(/^Four people/);
    later(280 * 5);
    for (const moving of document.querySelectorAll(".qp-moves")) {
      expect(moving).toHaveAttribute("data-ui-bridge-inspector", "");
    }
    expect(document.querySelectorAll(".qp-moves i").length).toBeGreaterThan(0);
  });
});

describe("a double-click", () => {
  it("counts once: on an answer, on Skip and on a desk", () => {
    open();
    rest();
    const twice = (name: RegExp | string) => {
      const pressed = button(name);
      const at = pressed.parentElement;
      fireEvent.click(pressed);
      // The second press lands on whatever lies there now.
      const now = pressed.isConnected
        ? pressed
        : (screen.queryAllByRole("button", { name: /^(Skip|Undo)/ })[0] ?? at);
      if (now) fireEvent.click(now);
    };
    twice(/^Four people/);
    expect(button("Skip")).toBeInTheDocument();
    rest();
    twice("Skip");
    expect(heading()).toBe("Day 14");
    rest();
    twice(/^Check: /);
    expect(button(/^Check: /)).toHaveAttribute("aria-expanded", "true");
    press(/^Check: /);
    expect(button(/^Check: /)).toHaveAttribute("aria-expanded", "false");
  });
});

describe("a reload", () => {
  it("leads back to the same stop", () => {
    begin(/^Four people/);
    press(/^Take a developer/);
    press("Skip");
    const before = text(".qp-stop");
    document.body.innerHTML = "";
    open();
    expect(heading()).toBe("Day 42");
    expect(text(".qp-stop")).toBe(before);
    expect(
      screen.getByText(
        "Your game is kept in this browser tab until you close it."
      )
    ).toBeInTheDocument();
  });
  it.each([
    ["", false],
    [", also where React starts every screen twice", true],
  ])(
    "starts anew, and says why, when the figures have changed since%s",
    (_, isStrict) => {
      sessionStorage.setItem(
        "qontinui:play",
        JSON.stringify({ version: 0, decisions: [[0, ["four"]]] })
      );
      const game = <PlayGame answers={ANSWERS} hint={HINT} />;
      render(isStrict ? <StrictMode>{game}</StrictMode> : game);
      expect(heading()).toBe("Can your team keep up?");
      expect(
        screen.getByText(
          "The figures have been corrected since this game was played."
        )
      ).toBeInTheDocument();
      // The old game is gone, so the next reload has nothing more to say.
      expect(sessionStorage).toHaveLength(0);
    }
  );
  it("is not promised when the browser keeps nothing; the game goes on", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("switched off", "SecurityError");
    });
    begin(/^Four people/);
    expect(heading()).toBe("Day 14");
    expect(screen.queryByText(/is kept in this browser tab/)).toBeNull();
  });
  it("finds nothing of the game in the address", () => {
    const address = window.location.href;
    begin(/^Four people/);
    expect(window.location.href).toBe(address);
  });
});

describe("with a keyboard and a screen reader", () => {
  it("has one main heading, and only buttons, links and fields to press, on every screen", () => {
    const check = () => {
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      for (const control of document.querySelectorAll("[tabindex='0']")) {
        expect(control.tagName).toMatch(/^(BUTTON|A|INPUT|SUMMARY)$/);
      }
      for (const control of screen.getAllByRole("button")) {
        expect(control.tagName).toBe("BUTTON");
        expect(control).toHaveAccessibleName();
      }
    };
    open();
    check();
    press(/^Four people/);
    check();
    press("Skip");
    check();
    press("Skip to the end");
    check();
  });
  it("reads out where an answer led, and at a stop the numbers of both", () => {
    open();
    press(/^Four people/);
    expect(status()).toMatch(/^With four people you finish on day 206/);
    press("Skip");
    expect(status()).toBe(
      "Day 14. Halvorn: $4,090 to us, and no days of its people. You: $3,870 to others, and 38 days of your people."
    );
  });
  it("gives each bar its share as text", () => {
    begin(/^Four people/);
    for (const company of document.querySelectorAll<HTMLElement>(".qp-co")) {
      for (const share of within(company).getAllByText(/^\d+% done/)) {
        expect(share).not.toHaveAttribute("aria-hidden");
      }
      for (const bar of company.querySelectorAll(".qp-bar")) {
        expect(bar).toHaveAttribute("aria-hidden", "true");
      }
    }
  });
});

describe("when something goes wrong", () => {
  it("keeps the decisions and the page", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    begin(/^Four people/);
    press("Leave it as it is");
    broken.isBroken = true;
    press("Skip");
    expect(heading()).toBe("This went wrong. Your decisions are still here.");
    broken.isBroken = false;
    fireEvent.click(button("Start again"));
    expect(heading()).toBe("Day 42");
  });
  it("starts a new game when the same decisions cannot be drawn twice", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    sessionStorage.setItem(
      "qontinui:play",
      JSON.stringify({ version: 1, decisions: [[0, ["four"]]] })
    );
    broken.isBroken = true;
    open();
    expect(heading()).toBe("This went wrong. Your decisions are still here.");
    fireEvent.click(button("Start again"));
    // The next press deletes them, so the page no longer promises them.
    expect(heading()).toBe("This went wrong again. You can start a new game.");
    fireEvent.click(button("Start again"));
    expect(heading()).toBe("Can your team keep up?");
    expect(sessionStorage).toHaveLength(0);
  });
  it("reports an error in a handler, and the screen stays", () => {
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    open();
    const error = new Error("no media queries");
    vi.stubGlobal("matchMedia", () => {
      throw error;
    });
    press(/^Four people/);
    expect(reportError).toHaveBeenCalledWith(error);
    expect(button(/^Four people/)).toBeInTheDocument();
  });
});
