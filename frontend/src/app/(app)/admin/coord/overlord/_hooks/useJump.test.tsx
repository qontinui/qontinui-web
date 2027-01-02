import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useJump } from "./useJump";

const scrolled = () =>
  vi
    .mocked(Element.prototype.scrollIntoView)
    .mock.contexts.map((element) => (element as HTMLElement).id);

/** A page that draws the elements `ids`. */
function page(...first: string[]) {
  let jump: (id: string) => void = () => {};
  function Page({ ids }: { ids: string[] }) {
    jump = useJump();
    return ids.map((id) => <p key={id} id={id} />);
  }
  const { rerender } = render(<Page ids={first} />);
  return {
    jumpTo: (id: string) => act(() => jump(id)),
    draw: (...ids: string[]) => rerender(<Page ids={ids} />),
  };
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

describe("useJump", () => {
  it("scrolls to an element that is there, once for each jump", () => {
    const { jumpTo, draw } = page("one", "two");
    jumpTo("two");
    expect(scrolled()).toEqual(["two"]);
    draw("one", "two");
    expect(scrolled()).toEqual(["two"]);
    jumpTo("two");
    expect(scrolled()).toEqual(["two", "two"]);
  });

  it("waits for an element that is drawn only later", () => {
    const { jumpTo, draw } = page();
    jumpTo("one");
    draw("two");
    expect(scrolled()).toEqual([]);
    draw("two", "one");
    expect(scrolled()).toEqual(["one"]);
    draw("one");
    expect(scrolled()).toEqual(["one"]);
  });

  it("moves nobody who has gone on reading meanwhile", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const { jumpTo, draw } = page();
    jumpTo("one");
    clock.mockReturnValue(3001);
    draw("two");
    draw("one");
    expect(scrolled()).toEqual([]);
    clock.mockRestore();
  });
});
