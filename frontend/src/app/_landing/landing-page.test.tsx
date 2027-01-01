import { render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: null, loading: false }),
}));

import { CHAPTERS } from "./film/chapters";
import { LandingPage } from "./landing-page";
import { STATEMENT, STATEMENT_TEXT } from "./statement";

/** What the server sends, before any script runs. */
function serverPage(): HTMLElement {
  const page = document.createElement("div");
  page.innerHTML = renderToStaticMarkup(<LandingPage />);
  return page;
}
const textOf = (el: Element | null) =>
  (el?.textContent ?? "").replace(/\s+/g, " ").trim();
/** The text of a part of the page as it is without the elements that match. */
function textWithout(el: Element | null, selector: string): string {
  const copy = el?.cloneNode(true) as Element | undefined;
  copy?.querySelectorAll(selector).forEach((part) => part.remove());
  return textOf(copy ?? null);
}
const NOT_SEEN = ".ql-visually-hidden";
const NOT_SPOKEN = "[aria-hidden=true]";

describe("the landing page as the server sends it", () => {
  const page = serverPage();

  it("starts with the statement: every word, in order, once, before anything else in the main part", () => {
    const main = page.querySelector("main");
    // The words stand there one by one for the eye, and sentence by sentence for a screen reader.
    for (const others of [NOT_SEEN, NOT_SPOKEN]) {
      const text = textWithout(main, others);
      expect(text.startsWith(STATEMENT_TEXT), others).toBe(true);
      for (const sentence of STATEMENT)
        expect(text.split(sentence.text), sentence.text).toHaveLength(2);
      expect(textWithout(page.querySelector("h1"), others)).toBe(
        STATEMENT[0]?.text
      );
    }
    expect(page.querySelectorAll("h1")).toHaveLength(1);
  });

  it("gives a screen reader each sentence of the statement in one piece", () => {
    const pieces = [...page.querySelectorAll(".ql-spoken")];
    expect(pieces.map((piece) => piece.textContent)).toEqual(
      STATEMENT.map(({ text }) => text)
    );
    for (const piece of pieces) expect(piece.closest(NOT_SPOKEN)).toBeNull();
    for (const word of page.querySelectorAll(".ql-w"))
      expect(word.closest(NOT_SPOKEN)).not.toBeNull();
  });

  it("tells the customer's seven steps in writing, for those who do not watch the film", () => {
    const words = page.querySelector("details.ql-words");
    for (const { title, text } of CHAPTERS) {
      expect(textOf(words)).toContain(title);
      expect(textOf(words)).toContain(text);
    }
    expect(words?.querySelectorAll("li")).toHaveLength(7);
  });

  it("shows the seven steps in one film with controls, and does not ask for its player yet", () => {
    const film = page.querySelector(".ql-film");
    const chapters = [
      ...(film?.querySelectorAll(".ql-film-chapters button") ?? []),
    ];
    expect(
      chapters.map((button) => textOf(button.querySelector("span")))
    ).toEqual(CHAPTERS.map(({ title }) => title));
    expect(
      chapters.map((button) => button.getAttribute("aria-current"))
    ).toEqual(CHAPTERS.map((_, i) => (i === 0 ? "step" : null)));
    // A phone shows the title of the chapter that plays over the time; a screen reader has it on the button.
    const title = film?.querySelector(".ql-film-time b");
    expect(textOf(title ?? null)).toBe(CHAPTERS[0]?.title);
    expect(title?.getAttribute("aria-hidden")).toBe("true");
    expect(film?.querySelector(".ql-film-play")).not.toBeNull();
    expect(film?.querySelector(".ql-film-player")).toBeNull();
    // The film must follow the statement: it is what the visitor scrolls into.
    const order = [
      ...page.querySelectorAll(
        "#ql-hero-title, #film, #try, #ql-own-title, #ql-built-title, #start"
      ),
    ];
    expect(order.map(({ id }) => id)).toEqual([
      "ql-hero-title",
      "film",
      "try",
      "ql-own-title",
      "ql-built-title",
      "start",
    ]);
  });

  it("leads to the game with one link, and names no amount there", () => {
    const own = page.querySelector(".ql-own");
    expect(textOf(own)).toBe(
      "What would it take with your own team?Two companies need the same program: Halvorn orders it from us, you build it with your own people.Play it: about five minutes"
    );
    const links = [...page.querySelectorAll('a[href="/play"]')];
    expect(links).toHaveLength(1);
    expect(links[0]?.closest(".ql-own")).toBe(own);
  });

  it("puts money only in the example, and says whose price it is and what is extra", () => {
    // Its own page, because the example is taken out of it below.
    const page = serverPage();
    const money = /\$\s?\d|€\s?\d|\d\s?€/;
    const example = page.querySelector(".ql-try-page");
    expect(textOf(example)).toMatch(money);
    expect(textOf(page.querySelector(".ql-film-note"))).toBe(
      "An example project. The company, the people and the days are invented. The price is ours, for businesses only: an estimate, plus VAT, with our own time, the AI models and the computers we use in it; running the program afterwards is extra. We have not finished a project at this price yet. Some of what you see is still being built."
    );
    expect(textOf(page.querySelector("#try"))).toMatch(
      /This is the project from the film.*with the same figures\..*The example can carry out only the changes it suggests/
    );
    expect(textOf(page.querySelector(".ql-try-tag"))).toBe(
      "Example project. The price is ours, plus VAT; company, people and days are invented."
    );
    // The price is Qontinui's own, and tax and running the program are extra.
    expect(textOf(page)).not.toMatch(
      /invented (figures|price)|figures are invented|everything included|inclusive/i
    );
    example?.remove();
    expect(textOf(page)).not.toMatch(money);
    expect(textOf(page)).not.toMatch(/hours saved/i);
  });
});

describe("the landing page in the browser", () => {
  it("offers the film and nothing else on the first screen, and keeps the Q's second copy of the words to itself", () => {
    render(<LandingPage />);
    expect(
      screen.getByRole("link", { name: "An example project" })
    ).toHaveAttribute("href", "#film");
    const opening = document.querySelector(".ql-opening");
    expect(opening?.querySelectorAll("a, button")).toHaveLength(1);
    expect(document.querySelector("header a[href='/signup']")).toBeNull();
    // The blueprint under the glass repeats the statement; only the first copy may be read out.
    const copies = [...document.querySelectorAll(".ql-statement")];
    expect(copies).toHaveLength(2);
    expect(
      copies.map((copy) => copy.closest("[aria-hidden=true]") !== null)
    ).toEqual([false, true]);
    expect(textOf(copies[1] ?? null)).toBe(
      textWithout(copies[0] ?? null, NOT_SEEN)
    );
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("lets someone with an account sign in from here", () => {
    render(<LandingPage />);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });
});
