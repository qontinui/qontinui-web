import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NEW_TOTAL_COST } from "../film/project";
import { YourBill } from "./bill";
import { TYPICAL } from "./fixtures/typical";
import { BEST, replay, stateAt, type Decisions } from "./game";
import { remember } from "./memory";
import { PlayGame } from "./play-game";
import { costOf, start, sumsOf } from "./rules";
import {
  BUTTONS,
  SHOWN_GAME,
  TERMS,
  adviceText,
  answerText,
  bestGameText,
} from "./words";

const LATE: Decisions = [
  [0, ["two"]],
  [14, ["agent:build"]],
  [42, ["take:tester"]],
  [70, ["agent:plan"]],
  [98, ["take:developer"]],
  [126, []],
];

const money = (text: string | null | undefined) =>
  Number(/\$([\d,]+)/.exec(text ?? "")?.[1]?.replaceAll(",", ""));
const rest = () => act(() => vi.advanceTimersByTime(450));
const press = (name: RegExp | string, within_: HTMLElement = document.body) => {
  rest();
  fireEvent.click(within(within_).getByRole("button", { name }));
};
/** jsdom opens a fold without telling the page; a browser does both. */
const open = (title: string) => {
  const box = screen.getByText(title).closest("details");
  if (!box) throw new Error(`${title} does not open`);
  act(() => {
    box.open = true;
    box.dispatchEvent(new Event("toggle"));
  });
  return box;
};
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
const status = () => screen.getByRole("status").textContent ?? "";
/** The last screen of a game, as after a reload. */
const atEnd = (decisions: Decisions) => {
  remember(decisions);
  render(
    <PlayGame
      answers={[
        {
          id: "four",
          ...answerText(start(), "four"),
          month: "",
          monthShort: "",
        },
      ]}
      hint=""
    />
  );
  rest();
};
const yourTotal = () =>
  money(document.querySelector(".qp-bills .qp-y .qp-total")?.textContent);
const tens = (amount: number) => Math.round(amount / 10) * 10;

beforeEach(() => {
  sessionStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the bill", () => {
  it.each<[string, Decisions]>([
    ["the typical first game", TYPICAL.first],
    ["our own best game", BEST],
    ["a late game", LATE],
  ])(
    "adds up as it is shown, in lines, groups, sums and all: %s",
    (_, game) => {
      const end = replay(game);
      const { container } = render(<YourBill s={end} />);
      const sums = [...container.querySelectorAll(".qp-sum")];
      expect(sums).toHaveLength(2);
      const shown = sums.map((sum) => {
        const all = money(sum.querySelector("h3")?.textContent);
        let inGroups = 0;
        for (const part of sum.querySelectorAll(
          ":scope > :is(details, .qp-line)"
        )) {
          const amount = money(part.querySelector(".qp-row")?.textContent);
          inGroups += amount;
          if (part.tagName !== "DETAILS") continue;
          const lines = [...part.querySelectorAll(".qp-line")];
          // Only what has something more to show carries the mark of a fold.
          expect(lines.length).toBeGreaterThan(1);
          expect(
            lines.reduce((total, line) => total + money(line.textContent), 0)
          ).toBe(amount);
        }
        expect(inGroups).toBe(all);
        return all;
      });
      const exact = sumsOf(end);
      expect(Math.abs((shown[0] ?? 0) - exact.out)).toBeLessThan(10);
      expect((shown[0] ?? 0) + (shown[1] ?? 0)).toBe(tens(costOf(end)));
      expect(money(container.querySelector(".qp-total")?.textContent)).toBe(
        tens(costOf(end))
      );
    }
  );
  it("stands at a stop, as it was before the decisions held there", () => {
    remember(TYPICAL.first.slice(0, 2));
    render(<PlayGame answers={[]} hint="" />);
    rest();
    expect(heading()).toBe("Day 42");
    const box = screen.getByText(BUTTONS.bill).closest("details");
    if (!box) throw new Error("no bill");
    expect(box.open).toBe(false);
    const scroll = vi.fn();
    box.scrollIntoView = scroll;
    press(/^Bill so far/);
    expect(box.open).toBe(true);
    expect(scroll).toHaveBeenCalled();
    expect(document.activeElement).toBe(box.querySelector("summary"));
    // Every line at once: nobody has to open a group, too.
    for (const group of box.querySelectorAll("details")) {
      expect(group.open).toBe(true);
    }
    const total = () => money(box.querySelector(".qp-total")?.textContent);
    const before = tens(costOf(stateAt(TYPICAL.first.slice(0, 2), 42)));
    expect(total()).toBe(before);
    rest();
    fireEvent.click(screen.getByLabelText(/several decisions/i));
    const answer = document.querySelector('[data-choice="agent:check"]');
    if (!answer) throw new Error("not offered");
    rest();
    fireEvent.click(answer);
    expect(total()).toBe(before);
  });
});

describe("the last screen", () => {
  it("has every part once, in the order of what a visitor asks", () => {
    atEnd(TYPICAL.first);
    const page = document.querySelector(".qp-end")?.textContent ?? "";
    const parts = [
      "You kept up with Halvorn.",
      "So each of those days saved you $62.",
      "is the price we ask for building this program",
      "Still being built:",
      "What has Qontinui really built?",
      BUTTONS.products,
      BUTTONS.order,
      "HalvornPaid to others",
      ...TERMS.map(({ text }) => text),
      "YouPaid to others",
      BUTTONS.again,
      BUTTONS.undo,
      BUTTONS.copy,
      "How could you have spent less?",
      BUTTONS.whereDaysWent,
    ];
    let at = -1;
    for (const part of parts) {
      const next = page.indexOf(part, at + 1);
      expect(next, part).toBeGreaterThan(at);
      at = next;
    }
  });
  it("shows both bills: Halvorn's adds up to our price, yours to the cost of the game", () => {
    atEnd(TYPICAL.first);
    const halvorn = document.querySelector(".qp-bills .qp-bill.qp-h");
    const lines = [...(halvorn?.querySelectorAll(".qp-line") ?? [])];
    expect(lines.reduce((sum, line) => sum + money(line.textContent), 0)).toBe(
      NEW_TOTAL_COST
    );
    expect(money(halvorn?.querySelector(".qp-total")?.textContent)).toBe(
      NEW_TOTAL_COST
    );
    expect(yourTotal()).toBe(tens(costOf(replay(TYPICAL.first))));
  });
  it("shows both products with a picture, a sentence, and the way to the one that is live", () => {
    atEnd(TYPICAL.first);
    expect(document.querySelector(".qp-end img")).toBeNull();
    const box = open(BUTTONS.products);
    expect(within(box).getAllByRole("img")).toHaveLength(2);
    for (const picture of within(box).getAllByRole("img")) {
      expect(picture).toHaveAccessibleName();
    }
    expect(
      within(box)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href"))
    ).toEqual(["https://portofino-essen.com/"]);
  });
  it("says where the days went, and lists the decisions", () => {
    atEnd(TYPICAL.first);
    const box = open(BUTTONS.whereDaysWent);
    const [days, decisions] = box.querySelectorAll("p");
    expect(days?.textContent).toMatch(
      /^Of the \d+ working days that your people spent/
    );
    expect(decisions?.textContent).toContain("You made five decisions");
  });
});

describe("another game on the last screen", () => {
  it.each<[string, Decisions, string]>([
    ["late", LATE, "How could you have been in time?"],
    ["on time", TYPICAL.first, "How could you have spent less?"],
  ])("keeps what the advice promises: %s", (_, own, title) => {
    atEnd(own);
    const result = heading();
    const kept = sessionStorage.getItem("qontinui:play");
    const { text, game } = adviceText(own);
    if (!game) throw new Error("no advice for this game");
    const box = open(title);
    const [show, best] = within(box).getAllByRole("button", {
      name: BUTTONS.showGame,
    });
    expect(show).toHaveAccessibleDescription(text);
    expect(best).toHaveAccessibleDescription(bestGameText());
    rest();
    if (show) fireEvent.click(show);
    rest();
    const promised = /done on day (\d+), for (\$[\d,]+) in all/.exec(text);
    expect(heading()).toMatch(new RegExp(`done .*day ${promised?.[1]}\\b`));
    expect(yourTotal()).toBe(money(promised?.[2]));
    const said = document.querySelector(".qp-shown")?.textContent;
    expect(said).toMatch(/^This is your game with/);
    expect(status()).toBe(said?.replace(BUTTONS.ownGame, ""));
    expect(document.activeElement?.tagName).toBe("H1");
    // It is not the game that was played, and the page does not call it that.
    expect(sessionStorage.getItem("qontinui:play")).toBe(kept);
    const top = document.querySelector<HTMLElement>(".qp-shown");
    if (!top) throw new Error("no way back");
    press(BUTTONS.ownGame, top);
    rest();
    expect(heading()).toBe(result);
    expect(document.querySelector(".qp-shown")).toBeNull();
  });
  it("is our own best, which does not offer itself again", () => {
    atEnd(LATE);
    const box = open("How could you have been in time?");
    rest();
    const best = within(box).getAllByRole("button", {
      name: BUTTONS.showGame,
    })[1];
    if (best) fireEvent.click(best);
    rest();
    expect(document.querySelector(".qp-shown")?.textContent).toContain(
      SHOWN_GAME.best
    );
    expect(yourTotal()).toBe(tens(costOf(replay(BEST))));
    const again = open("How could you have spent less?");
    const described = within(again)
      .queryAllByRole("button", { name: BUTTONS.showGame })
      .map((button) => button.getAttribute("aria-describedby"));
    expect(
      described.map((id) => document.getElementById(id ?? "")?.textContent)
    ).not.toContain(bestGameText());
  });
  it("leaves Play again with the game that was really played", () => {
    atEnd(LATE);
    open("How could you have been in time?");
    rest();
    const show = screen.getAllByRole("button", { name: BUTTONS.showGame })[0];
    if (show) fireEvent.click(show);
    press(BUTTONS.again);
    const own = replay(LATE);
    expect(own.finishedOn).toBe(158);
    const hint = document.querySelector(".qp-first")?.textContent ?? "";
    expect(hint).toContain("158");
    expect(hint).toContain(`$${tens(costOf(own)).toLocaleString("en-US")}`);
  });
  it("leaves the way back to the stop from which the player skipped to the end", () => {
    remember(LATE.slice(0, 2));
    render(<PlayGame answers={[]} hint="" />);
    press("Skip to the end");
    rest();
    expect(
      screen.getByRole("button", { name: "Back to day 42" })
    ).toBeVisible();
    open("How could you have been in time?");
    rest();
    const show = screen.getAllByRole("button", { name: BUTTONS.showGame })[0];
    if (show) fireEvent.click(show);
    rest();
    expect(screen.queryByRole("button", { name: /^Back to day/ })).toBeNull();
    const more = document.querySelector<HTMLElement>(".qp-more");
    if (!more) throw new Error("no row of buttons");
    press(BUTTONS.ownGame, more);
    press("Back to day 42");
    rest();
    expect(heading()).toBe("Day 42");
  });
});

describe("Copy the link", () => {
  const copyWith = async (writeText: (text: string) => Promise<void>) => {
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    window.history.replaceState(null, "", "/play?utm_source=letter#top");
    atEnd(TYPICAL.first);
    rest();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: BUTTONS.copy }));
      await Promise.resolve();
    });
  };
  const address = `${window.location.origin}/play`;
  it("copies the bare address and says so", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    await copyWith(writeText);
    expect(writeText.mock.calls).toEqual([[address]]);
    expect(status()).toBe("The link is copied.");
    expect(document.querySelector(".qp-copied")?.textContent).toBe(status());
  });
  it("shows the address where the browser refuses", async () => {
    await copyWith(() => Promise.reject(new Error("not allowed")));
    expect(document.querySelector(".qp-copied")?.textContent).toContain(
      address
    );
    expect(status()).toContain(address);
  });
});
