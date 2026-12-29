/**
 * The comparison of two runs and the list of deficiencies, opened by their
 * addresses, as a person opens them.
 */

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
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams(address.query),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    data: [{ id: "project-1" }],
    isLoading: false,
    error: null,
  }),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: null, states: [] }),
}));

import QaComparePage from "@/app/(app)/qa-dashboard/compare/page";
import DeficienciesPage from "@/app/(app)/testing/deficiencies/page";

const coverage = (coverage_percentage: number, states_total: number) => ({
  coverage_percentage,
  states_covered: 8,
  states_total,
  transitions_covered: 0,
  transitions_total: 0,
});

beforeEach(() => {
  api.reset();
  vi.resetAllMocks();
});

it("compares two whole runs, each with the coverage it recorded", async () => {
  const steps = Array.from({ length: 501 }, () => ({}));
  api.record(
    { run_name: "Order a book", coverage: coverage(80, 10) },
    steps,
    Array.from({ length: 101 }, () => ({}))
  );
  api.record(
    {
      id: OTHER_RUN_ID,
      run_name: "Order a lamp",
      coverage: coverage(0, 0),
    },
    steps
  );
  address.query = `project_id=project-1&run1=${RUN_ID}&run2=${OTHER_RUN_ID}`;

  renderWithQueries(<QaComparePage />);

  await screen.findByText("Order a book");
  expect(screen.getByText("Order a lamp")).toBeInTheDocument();
  expect(screen.getByText("80.0%")).toBeInTheDocument();
  expect(
    screen.getByText("States visited: 8 (total not recorded)")
  ).toBeInTheDocument();
});

it("offers the runs of the project without a coverage nobody sent", async () => {
  api.record({ run_name: "Order a book" });
  api.record({ id: OTHER_RUN_ID, run_name: "Order a lamp" });
  address.query = "project_id=project-1";
  renderWithQueries(<QaComparePage />);
  await screen.findByRole("button", { name: "Compare with Previous" });

  await userEvent.click(screen.getAllByRole("combobox")[0]!);

  expect(
    screen.getByRole("option", { name: /Order a book/ })
  ).toHaveTextContent(/^Order a book - [A-Z][a-z]{2} \d\d, \d{4} \d\d:\d\d$/);
});

it("lists the deficiencies, and says when they cannot be exported", async () => {
  api.record({}, [], [{ title: "Cart is empty" }]);
  address.query = "project=project-1";
  renderWithQueries(<DeficienciesPage />);
  await screen.findByText("Cart is empty");
  api.failsWith = () => 500;

  await userEvent.click(screen.getByRole("button", { name: "Export" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "Couldn't export the deficiencies.",
      expect.anything()
    )
  );
});
