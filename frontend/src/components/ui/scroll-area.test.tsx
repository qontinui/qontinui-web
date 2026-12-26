/**
 * jsdom has no layout, so these pin what does the work: the class that lays the
 * content out at the pane's width, that the pane can be scrolled sideways, and
 * the `title` a shortened text gets. That a row fits is read in a browser.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ScrollArea } from "./scroll-area";

function viewportOf(container: HTMLElement) {
  const viewport = container.querySelector<HTMLElement>(
    '[data-slot="scroll-area-viewport"]'
  );
  if (!viewport) throw new Error("no viewport rendered");
  return viewport;
}

/** Gives an element the widths jsdom lacks. */
function layOut(element: HTMLElement, content: number, box: number) {
  Object.defineProperty(element, "scrollWidth", {
    configurable: true,
    value: content,
  });
  Object.defineProperty(element, "clientWidth", {
    configurable: true,
    value: box,
  });
}

describe("ScrollArea", () => {
  it("lays its content out at the pane's width", () => {
    const { container } = render(<ScrollArea>content</ScrollArea>);
    const viewport = viewportOf(container);
    expect(viewport.className).toContain("[&>div]:!block");
    // The inline style the class has to beat: if a Radix upgrade drops this
    // wrapper, the selector above stops matching anything.
    expect((viewport.firstElementChild as HTMLElement).style.display).toBe(
      "table"
    );
  });

  it("can be scrolled sideways", () => {
    const { container } = render(<ScrollArea>content</ScrollArea>);
    const viewport = viewportOf(container);
    expect(viewport.className).not.toContain("overflow-x-hidden");
    // Radix sets this once a horizontal scrollbar is mounted.
    expect(viewport.style.overflowX).toBe("scroll");
  });

  it("offers the whole of a shortened text while the pointer is on it", async () => {
    const rows = (name: string, title?: string) => (
      <ScrollArea>
        <span data-testid="cut" className="truncate" title={title}>
          {name}
        </span>
        <span data-testid="whole" className="truncate">
          short
        </span>
        <span data-testid="own" className="truncate" title="its own">
          a long name with a title
        </span>
      </ScrollArea>
    );
    const { container, rerender } = render(rows("a long name"));
    const cut = screen.getByTestId("cut");
    const whole = screen.getByTestId("whole");
    const own = screen.getByTestId("own");
    layOut(cut, 200, 100);
    layOut(whole, 100, 100);
    layOut(own, 200, 100);

    fireEvent.mouseOver(cut);
    expect(cut).toHaveAttribute("title", "a long name");
    fireEvent.mouseOver(whole);
    expect(cut).not.toHaveAttribute("title");
    expect(whole).not.toHaveAttribute("title");
    fireEvent.mouseOver(own);
    expect(own).toHaveAttribute("title", "its own");
    fireEvent.mouseLeave(viewportOf(container));
    expect(own).toHaveAttribute("title", "its own");

    // The text changes under the pointer, and no mouse event says so.
    fireEvent.mouseOver(cut);
    await act(async () => rerender(rows("another long name")));
    expect(cut).toHaveAttribute("title", "another long name");

    // It changes again, and the pointer moves on it.
    await act(async () => rerender(rows("a third long name")));
    fireEvent.mouseOver(cut);
    expect(cut).toHaveAttribute("title", "a third long name");

    // React gives it a title of its own meanwhile: that one stays.
    await act(async () => rerender(rows("a third long name", "from React")));
    fireEvent.mouseLeave(viewportOf(container));
    expect(cut).toHaveAttribute("title", "from React");

    // So does one that says the same as the one offered here.
    await act(async () => rerender(rows("a third long name")));
    fireEvent.mouseOver(cut);
    await act(async () =>
      rerender(rows("a third long name", "a third long name"))
    );
    fireEvent.mouseLeave(viewportOf(container));
    expect(cut).toHaveAttribute("title", "a third long name");
  });

  it("takes its title back though a child's title changes meanwhile", async () => {
    const row = (title: string) => (
      <ScrollArea>
        <div data-testid="cut" className="truncate">
          a long name <b title={title}>and more</b>
        </div>
      </ScrollArea>
    );
    const { container, rerender } = render(row("one"));
    const cut = screen.getByTestId("cut");
    layOut(cut, 200, 100);
    fireEvent.mouseOver(cut);
    await act(async () => rerender(row("two")));
    expect(cut).toHaveAttribute("title", "a long name and more");
    fireEvent.mouseLeave(viewportOf(container));
    expect(cut).not.toHaveAttribute("title");
  });

  it("takes nothing away that the title of a parent says", () => {
    render(
      <ScrollArea>
        <button title="press to open">
          <span data-testid="more" className="truncate">
            a long name
          </span>
        </button>
        <button title="a long name, in full">
          <span data-testid="said" className="truncate">
            a long name
          </span>
        </button>
      </ScrollArea>
    );
    const more = screen.getByTestId("more");
    const said = screen.getByTestId("said");
    layOut(more, 200, 100);
    layOut(said, 200, 100);

    fireEvent.mouseOver(more);
    expect(more).toHaveAttribute("title", "a long name\npress to open");
    fireEvent.mouseOver(said);
    expect(said).not.toHaveAttribute("title");
  });
});
