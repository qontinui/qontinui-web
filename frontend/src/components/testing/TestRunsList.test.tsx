/**
 * The list of runs, from the API's answer to the screen: only what that answer
 * holds, and one export at a time for each run.
 */

import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  api,
  OTHER_RUN_ID,
  renderWithQueries,
  RUN_ID,
} from "@/test/executionApiFixture";

const push = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("sonner", () => ({ toast }));

import { TestRunsList } from "./TestRunsList";

/** The row of a run, by its name. */
const row = async (name: string) =>
  within((await screen.findByText(name)).closest("tr")!);

beforeEach(() => {
  api.reset();
  vi.resetAllMocks();
  api.record({ run_name: "Order a book" }, [{}, {}]);
  api.record({ id: OTHER_RUN_ID, run_name: "Order a lamp" });
});

const showList = () =>
  renderWithQueries(<TestRunsList projectId="project-1" />);

describe("the list of runs", () => {
  it("has no column for a number that its answer does not hold", async () => {
    showList();
    await row("Order a book");

    expect(
      screen.getAllByRole("columnheader").map((head) => head.textContent)
    ).toEqual(["Status", "Workflow", "Started", "Duration", "Actions"]);
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it.each([
    ["completed", "Completed"],
    ["failed", "Failed"],
    ["timeout", "Timed out"],
    ["cancelled", "Cancelled"],
    ["running", "Running"],
    ["paused", "Paused"],
    ["pending", "Pending"],
  ] as const)("calls a run that was reported %s %s", async (status, word) => {
    api.record({ run_name: "Order a book", status });
    showList();

    const badge = (await row("Order a book")).getByText(word);
    expect(badge.className).not.toMatch(/green/);
  });

  it.each([
    [65, "1m 5s"],
    [null, "not finished"],
  ])("gives a duration of %s seconds as %s", async (seconds, text) => {
    api.record({ run_name: "Order a book", duration_seconds: seconds });
    showList();

    expect((await row("Order a book")).getByText(text)).toBeInTheDocument();
  });

  it.each([
    ["Completed", "completed"],
    ["Failed", "failed"],
    ["Running", "running"],
  ])("asks the API for the runs that are %s", async (option, status) => {
    showList();
    await row("Order a book");

    await userEvent.click(screen.getByRole("combobox"));
    await userEvent.click(await screen.findByRole("option", { name: option }));

    await waitFor(() =>
      expect(api.requests.at(-1)!.searchParams.get("status")).toBe(status)
    );
  });
});

describe("exporting a run of the list", () => {
  it("cannot be started twice, and leaves the other runs alone", async () => {
    showList();
    const book = (await row("Order a book")).getByRole("button");
    const lamp = (await row("Order a lamp")).getByRole("button");
    api.requests = [];
    api.waitsFor = () => new Promise(() => {});

    await userEvent.click(book);

    expect(book).toBeDisabled();
    expect(lamp).toBeEnabled();
    await userEvent.click(book);
    expect(api.requests.map(({ pathname }) => pathname)).toEqual([
      `/api/v1/execution/runs/${RUN_ID}`,
    ]);
    // A click on the button is no click on the row, which opens the run.
    expect(push).not.toHaveBeenCalled();
  });

  it("says when it failed", async () => {
    showList();
    const button = (await row("Order a book")).getByRole("button");
    api.failsWith = () => 500;

    await userEvent.click(button);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Couldn't export the run.",
        expect.objectContaining({
          description: expect.stringContaining("isn't responding right now"),
        })
      )
    );
    expect(button).toBeEnabled();
  });
});
