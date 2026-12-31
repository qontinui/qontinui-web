import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Opening } from "./opening";

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(window, "scrollY", {
    value: 0,
    configurable: true,
    writable: true,
  });
});
const calm = (matches: boolean) =>
  vi
    .spyOn(window, "matchMedia")
    .mockReturnValue({
      matches,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as MediaQueryList);
const open = () => {
  const { container } = render(
    <Opening next={<a href="#film">An example project</a>} />
  );
  return {
    phase: () =>
      container.querySelector<HTMLElement>(".ql-opening")?.dataset.phase,
    glass: () => container.querySelector(".ql-lens"),
  };
};

describe("the opening", () => {
  it("brings the glass to write the text", () => {
    calm(false);
    const { phase, glass } = open();
    expect(phase()).toBe("arriving");
    expect(glass()).not.toBeNull();
  });

  it("simply shows the text to someone who asked for less motion", () => {
    calm(true);
    const { phase, glass } = open();
    expect(phase()).toBe("read");
    expect(glass()).toBeNull();
  });

  it("leaves the words alone when the stylesheet has begun to show them already", () => {
    calm(false);
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) =>
      el.classList.contains("ql-w")
        ? ({ opacity: "0.6" } as CSSStyleDeclaration)
        : real(el, pseudo)
    );
    const { phase, glass } = open();
    expect(phase()).toBe("read");
    expect(glass()).toBeNull();
  });

  it("shows the whole text as soon as the visitor scrolls, and not at a scroll that goes nowhere", () => {
    calm(false);
    const { phase } = open();
    fireEvent.scroll(window);
    expect(phase()).toBe("arriving");
    Object.defineProperty(window, "scrollY", {
      value: 40,
      configurable: true,
      writable: true,
    });
    act(() => void fireEvent.scroll(window));
    expect(phase()).toBe("read");
  });
});
