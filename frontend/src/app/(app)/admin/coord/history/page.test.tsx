/**
 * `/admin/coord/history` reads the envelope `list_coord_plans` actually
 * serves: `{ work_units: [...], limit, offset }`
 * (`backend/app/api/v1/endpoints/operations/__init__.py`). The page used to
 * read only the legacy `plans` key, so every answered section rendered as
 * "No shipped plans in the last 50." over a coord that had returned rows.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const get = vi.fn();

const spawnProps = vi.fn();
vi.mock("@/components/admin/coord/SpawnModal", () => ({
  SpawnModal: (props: unknown) => {
    spawnProps(props);
    return <div data-testid="spawn-modal" />;
  },
}));

vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin: true }),
}));

vi.mock("@/services/service-factory", async () => {
  // The plan reads go through `httpClient.fetch` (the typed /operations
  // client); `withVerbFetch` routes them through the `get` mock.
  const { withVerbFetch } = await import("@/test/verbFetch");
  return {
    httpClient: withVerbFetch({
      get: (...args: unknown[]) => get(...args),
    }),
  };
});

import CoordHistoryPage from "./page";

beforeEach(() => {
  get.mockReset();
  get.mockImplementation(async (url: string) => {
    const status = new URL(url, "http://x").searchParams.get("status");
    return {
      work_units: [
        {
          slug: `2026-10-01-a-${status}-unit`,
          title: `A ${status} unit`,
          status,
          updated_at: "2026-10-02T00:00:00Z",
        },
      ],
      limit: 50,
      offset: 0,
    };
  });
});

describe("/admin/coord/history", () => {
  it("lists the rows coord serves under work_units", async () => {
    render(<CoordHistoryPage />);

    await waitFor(() =>
      expect(screen.getByTestId("coord-history-health")).toHaveTextContent(
        "1 shipped, 1 archived"
      )
    );
    // The active (shipped) tab lists the one row coord served for it.
    expect(screen.getAllByTestId("coord-plan-card")).toHaveLength(1);
    expect(
      screen.getByTitle("2026-10-01-a-shipped-unit — A shipped unit")
    ).toBeInTheDocument();
    expect(
      screen.queryByText("No shipped plans in the last 50.")
    ).not.toBeInTheDocument();
    expect(get.mock.calls.map((c) => String(c[0])).sort()).toEqual([
      "/api/v1/operations/plans?status=archived&limit=50",
      "/api/v1/operations/plans?status=shipped&limit=50",
    ]);
  });

  it("opens the form here for the plan of the row, filled in", async () => {
    render(<CoordHistoryPage />);
    await userEvent.click(
      within(await screen.findByTestId("coord-plan-card")).getByRole("button")
    );
    await userEvent.click(screen.getByTestId("coord-plan-card-spawn-btn"));
    expect(screen.getByTestId("spawn-modal")).toBeInTheDocument();
    expect(spawnProps).toHaveBeenLastCalledWith(
      expect.objectContaining({
        planSlug: "2026-10-01-a-shipped-unit",
        workUnit: expect.objectContaining({ status: "shipped" }),
        instructions: expect.stringContaining("Finish only that"),
      })
    );
  });
});
