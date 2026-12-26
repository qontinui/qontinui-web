import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OfflineIndicator } from "./offline-indicator";

const go = (online: boolean) => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
  act(
    () => void window.dispatchEvent(new Event(online ? "online" : "offline"))
  );
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("OfflineIndicator", () => {
  it("announces the lost connection and its return, and then goes away", () => {
    render(<OfflineIndicator />);
    expect(screen.queryByRole("alert")).toBeNull();
    go(false);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "No internet connection"
    );
    go(true);
    expect(screen.getByRole("alert")).toHaveTextContent("Back online");
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("stands still: it can stay on screen for hours", () => {
    render(<OfflineIndicator />);
    go(false);
    expect(document.querySelector("[class*=animate-]")).toBeNull();
  });
});
