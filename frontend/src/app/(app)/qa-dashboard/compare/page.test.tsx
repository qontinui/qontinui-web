/** Two runs compared on the page, opened by its address. */

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import {
  api,
  OTHER_RUN_ID,
  renderWithQueries,
  RUN_ID,
} from "@/test/executionApiFixture";

const address = vi.hoisted(() => ({ query: "" }));
const push = vi.hoisted(() => vi.fn());

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams(address.query),
}));

import ComparePage from "./page";

const coverage = (coverage_percentage: number, states_total: number) => ({
  coverage_percentage,
  states_covered: 8,
  states_total,
  transitions_covered: 0,
  transitions_total: 0,
});

/** What the two boxes say, a run without its start. */
const boxes = () =>
  screen
    .getAllByRole("combobox")
    .map((box) => box.textContent?.replace(/ - .*/, ""));

beforeEach(() => {
  api.reset();
  push.mockReset();
});

it("compares two whole runs, each with the coverage it recorded", async () => {
  const steps = Array.from({ length: 501 }, (_, index) => ({
    from_state: `State ${index}`,
    to_state: `State ${index + 1}`,
  }));
  // The last step stands on the second page of the list.
  const broken = steps.map((step, index) =>
    index === 500 ? { ...step, status: "failed" as const } : step
  );
  const issues = Array.from({ length: 101 }, () => ({}));
  api.record(
    { run_name: "Order a book", coverage: coverage(80, 10) },
    steps,
    issues
  );
  api.record(
    { id: OTHER_RUN_ID, run_name: "Order a lamp", coverage: coverage(0, 0) },
    broken
  );
  address.query = `project_id=project-1&run1=${RUN_ID}&run2=${OTHER_RUN_ID}`;

  renderWithQueries(<ComparePage />);

  await screen.findByText("Order a book");
  expect(screen.getByText("Order a lamp")).toBeInTheDocument();
  expect(screen.getByText("State 501")).toBeInTheDocument();
  expect(screen.getByText("80.0%")).toBeInTheDocument();
  expect(
    screen.getByText("States visited: 8 (total not recorded)")
  ).toBeInTheDocument();
});

it("shows the pair of the address, also after the browser's own Back", async () => {
  const THIRD_RUN_ID = "3c2b1a09-8f7e-4d6c-8b5a-49382716f5e4";
  api.record({ run_name: "Order a book" });
  api.record({ id: OTHER_RUN_ID, run_name: "Order a lamp" });
  api.record({ id: THIRD_RUN_ID, run_name: "Order a chair" });
  const open = (second: string) =>
    (address.query = `project_id=project-1&run1=${RUN_ID}&run2=${second}`);
  open(THIRD_RUN_ID);
  const { rerender } = renderWithQueries(<ComparePage />);
  await screen.findByText("Order a chair");
  await waitFor(() =>
    expect(boxes()).toEqual(["Order a book", "Order a chair"])
  );

  open(OTHER_RUN_ID);
  rerender(<ComparePage />);

  expect(await screen.findByText("Order a lamp")).toBeInTheDocument();
  expect(screen.queryByText("Order a chair")).not.toBeInTheDocument();
  expect(boxes()).toEqual(["Order a book", "Order a lamp"]);
});

it("says in a box that its run is not offered, once the list is read", async () => {
  api.record({ run_name: "Order a book" });
  let answer = () => {};
  const read = new Promise<void>((resolve) => (answer = resolve));
  api.waitsFor = (path) => (path.endsWith("/runs") ? read : undefined);
  const unknown = "00000000-0000-4000-8000-000000000000";
  address.query = `project_id=project-1&run1=${RUN_ID}&run2=${unknown}`;
  renderWithQueries(<ComparePage />);
  await screen.findByRole("alert");
  expect(boxes()).toEqual(["Select baseline run", "Select comparison run"]);

  answer();

  await waitFor(() =>
    expect(boxes()).toEqual(["Order a book", "Not among the newest 50 runs"])
  );
  expect(screen.getByRole("button", { name: "Compare Runs" })).toBeDisabled();
});

it("offers the runs of the project without a coverage nobody sent", async () => {
  api.record({ run_name: "Order a book" });
  api.record({ id: OTHER_RUN_ID, run_name: "Order a lamp" });
  address.query = "project_id=project-1";
  renderWithQueries(<ComparePage />);
  await screen.findByRole("button", { name: "Compare with Previous" });
  expect(boxes()).toEqual(["Select baseline run", "Select comparison run"]);

  await userEvent.click(screen.getAllByRole("combobox")[0]!);

  expect(
    screen.getByRole("option", { name: /Order a book/ })
  ).toHaveTextContent(/^Order a book - [A-Z][a-z]{2} \d\d, \d{4} \d\d:\d\d$/);
});

it("leads back to the runs of the project", async () => {
  address.query = "project_id=project-1";
  renderWithQueries(<ComparePage />);

  await userEvent.click(
    await screen.findByRole("button", { name: "Back to Runs" })
  );

  expect(push).toHaveBeenCalledWith("/qa-dashboard/runs?project=project-1");
});
