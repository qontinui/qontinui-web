import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TARGETS, largerLeft } from "./model";
import { TryIt } from "./try-it";

const field = () =>
  screen.getByLabelText<HTMLTextAreaElement>("What should change?");
const send = () =>
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
const notes = () =>
  within(screen.getByRole("list", { name: "Notes you sent" })).getAllByRole(
    "listitem"
  );
const figures = () =>
  [...document.querySelectorAll(".ql-try-figures dd")].map(
    (dd) => dd.textContent
  );
/** A note sets its next timer only once the page has shown the step before, so time passes in small steps. */
const later = (ms: number) => {
  for (let t = 0; t < ms; t += 100) act(() => vi.advanceTimersByTime(100));
};

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
    ],
  });
  // jsdom lays nothing out; the parts of the drawing need a size to be found.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 100, 20)
  );
  render(<TryIt />);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the live project page", () => {
  it("starts with a suggestion ready to send, and a button on every part of the screenshot", () => {
    expect(field().value).toBe(TARGETS.slides.suggestions[0]?.text);
    for (const { label } of Object.values(TARGETS)) {
      if (label !== TARGETS.project.label)
        expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByRole("list", { name: "Notes you sent" })).toBeNull();
  });

  it("takes no press before the page's script is there", async () => {
    const page = document.createElement("div");
    document.body.append(page);
    page.innerHTML = renderToString(<TryIt />);
    const demo = page.querySelector(".ql-try-page");
    expect(demo).toHaveAttribute("inert");
    const root = await act(async () => hydrateRoot(page, <TryIt />));
    expect(demo).not.toHaveAttribute("inert");
    await act(async () => root.unmount());
    page.remove();
  });

  it("carries a small note out and says so", () => {
    fireEvent.click(screen.getByRole("button", { name: "Sources" }));
    expect(document.querySelector(".ql-try-screen")?.textContent).not.toMatch(
      /2025/
    );
    send();
    expect(notes()).toHaveLength(1);
    later(5_000);
    expect(notes()[0]).toHaveTextContent(
      /Done\. Each source shows its year\.$/
    );
    expect(document.querySelector(".ql-try-screen")?.textContent).toMatch(
      /2025/
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Sources: Done. Each source shows its year."
    );
  });

  it("offers something larger once a note is sent, and writes it into the field when asked to", () => {
    const idea = largerLeft([]) ?? "";
    expect(screen.queryByRole("button", { name: idea })).toBeNull();
    send();
    fireEvent.click(screen.getByRole("button", { name: idea }));
    expect(field().value).toBe(idea);
    expect(
      screen.getByRole("heading", { name: TARGETS.project.label })
    ).toBeInTheDocument();
  });

  it("puts someone who works by keyboard into the field, and leaves a finger's focus alone", () => {
    const pick = (name: string, detail: number) => {
      const spot = screen.getByRole("button", { name });
      spot.focus();
      fireEvent.click(spot, { detail });
      later(100);
      return spot;
    };
    expect(pick("Sources", 1)).toHaveFocus();
    pick("Search", 0);
    expect(field()).toHaveFocus();
    // A suggestion leaves its list for the field when it is chosen, and the focus goes with it.
    fireEvent.click(
      screen.getByRole("button", { name: "Write about the whole project" }),
      { detail: 1 }
    );
    const other = screen.getByRole("button", {
      name: TARGETS.project.suggestions[1]?.text,
    });
    other.focus();
    fireEvent.click(other, { detail: 0 });
    expect(field()).toHaveFocus();
    expect(field().value).toBe(TARGETS.project.suggestions[1]?.text);
  });

  it("asks before a large change, and moves the figures only once it is agreed", () => {
    const before = figures();
    fireEvent.click(
      screen.getByRole("button", { name: "Write about the whole project" })
    );
    send();
    later(3_000);
    const heading = screen.getByRole("heading", {
      name: "This is a larger change",
    });
    expect(heading).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(figures()).toEqual(before);
    fireEvent.click(screen.getByRole("button", { name: "Go ahead" }));
    later(3_000);
    expect(figures()).toEqual(["Day 148", "$45,500"]);
    expect(notes()[0]).toHaveTextContent(/Agreed\. Days 88 to 128$/);
  });

  it("leaves someone alone who has gone on to another part of the page", () => {
    const elsewhere = document.body.appendChild(
      document.createElement("input")
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Write about the whole project" })
    );
    send();
    later(100);
    act(() => elsewhere.focus());
    later(3_000);
    expect(
      screen.getByRole("heading", { name: "This is a larger change" })
    ).not.toHaveFocus();
    expect(elsewhere).toHaveFocus();
    elsewhere.remove();
  });

  it("keeps the plan when the visitor says so", () => {
    const before = figures();
    fireEvent.click(
      screen.getByRole("button", { name: "Write about the whole project" })
    );
    send();
    later(3_000);
    fireEvent.click(screen.getByRole("button", { name: "Keep the plan" }));
    later(3_000);
    expect(figures()).toEqual(before);
    expect(notes()[0]).toHaveTextContent(
      /Declined\. The plan stays as it was\.$/
    );
    // The next idea is another one.
    expect(field().value).toBe(TARGETS.project.suggestions[1]?.text);
  });

  it("answers the visitor's own words honestly", () => {
    fireEvent.change(field(), { target: { value: "Paint it green" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    later(3_000);
    expect(notes()[0]).toHaveTextContent(
      /Paint it green.*can only carry out the suggested changes.*On your own project/s
    );
  });

  it("does not send an empty note, by button or by Enter", () => {
    fireEvent.change(field(), { target: { value: "   " } });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(screen.queryByRole("list", { name: "Notes you sent" })).toBeNull();
  });

  it("leaves Enter alone while a character is still being composed, and with Shift", () => {
    fireEvent.keyDown(field(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(field(), { key: "Enter", shiftKey: true });
    expect(screen.queryByRole("list", { name: "Notes you sent" })).toBeNull();
  });

  it("starts over", () => {
    const before = figures();
    fireEvent.click(
      screen.getByRole("button", { name: "Write about the whole project" })
    );
    send();
    later(3_000);
    fireEvent.click(screen.getByRole("button", { name: "Go ahead" }));
    later(3_000);
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    later(3_000);
    expect(screen.queryByRole("list", { name: "Notes you sent" })).toBeNull();
    expect(figures()).toEqual(before);
    expect(field().value).toBe(TARGETS.slides.suggestions[0]?.text);
  });

  it("never leaves the focus nowhere when the button that was pressed goes away", () => {
    screen.getByRole("button", { name: "Send" }).focus();
    send();
    later(100);
    expect(document.activeElement?.tagName).toBe("H3");
  });
});
