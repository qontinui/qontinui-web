/** The tabs of a page: a strip, and on a phone one select with the same text. */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { FilterTab } from "./FilterTabs";
import { PageTabs } from "./PageTabs";

type Id = "overview" | "waiting" | "stopped" | "groups" | "unread";
const TABS: FilterTab<Id>[] = [
  { id: "overview", label: "Overview", uncounted: true },
  { id: "waiting", label: "Waiting", count: 3, countNote: "from 9:00" },
  { id: "stopped", label: "Stopped", count: 500, countIsFloor: true },
  { id: "groups", label: "Groups", count: "12 stalled" },
  { id: "unread", label: "Unread", count: null, countNote: "not read" },
];

function open(active: Id, onChange = vi.fn()) {
  render(
    <PageTabs
      tabs={TABS}
      active={active}
      onChange={onChange}
      label="Which plans"
      testIdPrefix="page-tab"
    />
  );
  return onChange;
}

describe("PageTabs", () => {
  it("shows each count in the strip, and none for a view that counts nothing", () => {
    open("overview");
    expect(
      ["overview", "waiting", "stopped", "groups", "unread"].map(
        (id) => screen.getByTestId(`page-tab-${id}`).textContent
      )
    ).toEqual([
      "Overview",
      "Waiting3* (from 9:00)",
      "Stopped500+",
      "Groups12 stalled",
      "Unread– (not read)",
    ]);
  });

  it("says the same in the select of a phone, and changes the view", () => {
    const onChange = open("overview");
    const select = screen.getByRole("combobox", { name: "Which plans" });
    expect(select).toBe(screen.getByTestId("page-tab-select"));
    expect(select).toHaveTextContent(/^Overview$/);
    fireEvent.keyDown(select, { key: "ArrowDown" });
    const options = within(screen.getByRole("listbox")).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "Overview",
      "Waiting (3*)",
      "Stopped (500+)",
      "Groups (12 stalled)",
      "Unread (–)",
    ]);
    fireEvent.keyDown(options[2]!, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("stopped");
  });

  it("writes the note of the chosen count under the select", () => {
    open("waiting");
    expect(screen.getByText("* from 9:00")).toBeInTheDocument();
  });

  it("has no note where there is no number that it could be about", () => {
    open("unread");
    expect(screen.queryByText(/^\* /)).toBeNull();
  });
});
