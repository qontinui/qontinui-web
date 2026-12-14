import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ProductionTape, hourLabel, type TapeData } from "./production-tape";
import tapeData from "./tape-data.json";

const TAPE = tapeData as TapeData;

function slider(): HTMLElement {
  const el = document.querySelector('[role="slider"]');
  if (!(el instanceof HTMLElement)) throw new Error("no slider");
  return el;
}

// The tape is a keyboard slider: its spoken value always describes its own position, which only the
// keyboard moves (the pointer drives the visual tooltip alone).
describe("the production tape as a slider", () => {
  it("rests on a summary of the whole tape at its last position", () => {
    render(<ProductionTape />);
    expect(slider().getAttribute("aria-valuenow")).toBe("719");
    expect(slider().getAttribute("aria-valuetext")).toMatch(/^1,434 commits from 7 November to 6 December 2026/);
  });

  it("speaks the position the keyboard moves to, and returns to the summary on Escape and on blur", () => {
    render(<ProductionTape />);
    fireEvent.keyDown(slider(), { key: "Home" });
    expect(slider().getAttribute("aria-valuenow")).toBe("0");
    expect(slider().getAttribute("aria-valuetext")).toBe(`${hourLabel(TAPE, 0)}: ${TAPE.counts[0]} commits`);
    fireEvent.keyDown(slider(), { key: "ArrowRight" });
    expect(slider().getAttribute("aria-valuenow")).toBe("1");
    expect(slider().getAttribute("aria-valuetext")).toContain(hourLabel(TAPE, 1));
    fireEvent.keyDown(slider(), { key: "Escape" });
    expect(slider().getAttribute("aria-valuetext")).toMatch(/^1,434 commits/);
    fireEvent.keyDown(slider(), { key: "Home" });
    fireEvent.blur(slider());
    expect(slider().getAttribute("aria-valuenow")).toBe("719");
    expect(slider().getAttribute("aria-valuetext")).toMatch(/^1,434 commits/);
  });

  it("does not let pointer movement change the slider's value", () => {
    render(<ProductionTape />);
    fireEvent.keyDown(slider(), { key: "Home" });
    fireEvent.pointerMove(slider(), { clientX: 400 });
    expect(slider().getAttribute("aria-valuenow")).toBe("0");
  });
});
