/** What "Clear filters" leaves of the controls. */
import { expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { VERDICT_ALL } from "../gatesList";
import { useGatesFilters } from "./useGatesFilters";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("view=needs-operator"),
}));

it("showEverything drops every filter but the search, and shows archived gates too", () => {
  // Break: leave out any one of its four settings; the gate an id search found
  // outside the filters can then stay hidden.
  const { result } = renderHook(() => useGatesFilters());
  act(() => {
    result.current.setSearchText("00000001");
    result.current.setVerdict("failed");
    result.current.setWouldReap(true);
  });
  act(() => result.current.showEverything());
  expect(result.current).toMatchObject({
    view: "all",
    verdict: VERDICT_ALL,
    wouldReap: false,
    includeArchived: true,
    searchText: "00000001",
  });
});
