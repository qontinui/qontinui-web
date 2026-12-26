import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getUsageSummary = vi.hoisted(() => vi.fn());
const user = { username: "ada", email: "ada@example.com" };

vi.mock("@/contexts/auth-context", () => ({ useAuth: () => ({ user }) }));
vi.mock("@/services/service-factory", () => ({
  analyticsService: { getUsageSummary },
}));

import AnalyticsPage from "./page";

describe("/analytics", () => {
  beforeEach(() => getUsageSummary.mockReset());

  it("shows the two recorded figures and nothing else", async () => {
    getUsageSummary.mockResolvedValue({
      projects_count: 3,
      storage_used: 2048,
    });
    render(<AnalyticsPage />);

    expect(await screen.findByText("3")).toBeInTheDocument();
    expect(screen.getByText("Total Projects")).toBeInTheDocument();
    expect(screen.getByText("Storage Used")).toBeInTheDocument();
    expect(screen.getByText("2 KB")).toBeInTheDocument();
    expect(
      screen.queryByText(/API Calls|Last Active|previous period/)
    ).toBeNull();
  });

  it("names a unit for storage past a gigabyte", async () => {
    getUsageSummary.mockResolvedValue({
      projects_count: 0,
      storage_used: 2 * 1024 ** 4,
    });
    render(<AnalyticsPage />);

    expect(await screen.findByText("2 TB")).toBeInTheDocument();
  });

  it("says the load failed instead of showing figures, and retries", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    getUsageSummary.mockRejectedValueOnce(new Error("down"));
    getUsageSummary.mockResolvedValue({ projects_count: 7, storage_used: 0 });
    render(<AnalyticsPage />);

    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
    expect(screen.queryByText("Total Projects")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("7")).toBeInTheDocument();
  });
});
