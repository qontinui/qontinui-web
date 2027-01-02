import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { SEARCH_SETTLE_MS, SearchBox } from "./SearchBox";

const box = (applied: string, onSearch: (q: string) => void) => (
  <SearchBox
    applied={applied}
    onSearch={onSearch}
    placeholder="Search"
    label="Search things"
    data-testid="box"
  />
);

describe("SearchBox", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("applies the trimmed text once, after typing settles", () => {
    const onSearch = vi.fn();
    render(box("", onSearch));
    for (const value of ["m", "me", "merge "]) {
      fireEvent.change(screen.getByTestId("box"), { target: { value } });
      act(() => void vi.advanceTimersByTime(SEARCH_SETTLE_MS - 1));
    }
    expect(onSearch).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(onSearch.mock.calls).toEqual([["merge"]]);
  });

  it("follows a search that changes from outside", () => {
    const { rerender } = render(box("", vi.fn()));
    rerender(box("merge", vi.fn()));
    expect(screen.getByTestId("box")).toHaveValue("merge");
  });

  it("keeps an edit that was not applied yet", () => {
    const { rerender } = render(box("", vi.fn()));
    fireEvent.change(screen.getByTestId("box"), { target: { value: "half" } });
    rerender(box("merge", vi.fn()));
    expect(screen.getByTestId("box")).toHaveValue("half");
  });

  it("clears at once and keeps the focus in the box", () => {
    const onSearch = vi.fn();
    render(box("merge", onSearch));
    fireEvent.click(screen.getByTestId("box-clear"));
    expect(onSearch.mock.calls).toEqual([[""]]);
    expect(screen.getByTestId("box")).toHaveFocus();
  });
});
