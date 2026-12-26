/**
 * ConnectionHistoryTable against the bodies the route has served or could
 * serve. The real RunnerService runs over a fake HTTP client, so the shape
 * check and the table are tested together: no body may throw during render.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { retryQuery } from "@/lib/providers/query-retry";

const DEVICE = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const GONE = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";

let historyBody: unknown;
const fetchMock = vi.fn(async (url: string) => ({
  ok: true,
  json: async () =>
    url.includes("/devices/connections")
      ? historyBody
      : [{ id: DEVICE, name: "box-a", derivedStatus: "offline" }],
}));
vi.mock("@/services/service-factory", async () => {
  const { RunnerService } = await import("@/services/runner-service");
  return {
    runnerService: new RunnerService({
      fetch: (url: string) => fetchMock(url),
    } as never),
  };
});

import { ConnectionHistoryTable } from "./ConnectionHistoryTable";

function connection(id: number, device_id: string) {
  return {
    id,
    device_id,
    user_id: "33333333-3333-3333-3333-333333333333",
    connected_at: "2026-12-01T00:00:00Z",
    disconnected_at: "2026-12-01T01:00:00Z",
    duration_seconds: 3600,
    ip_address: "10.0.0.1",
    project_id: null,
    session_id: null,
  };
}

function renderTable() {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: retryQuery } } })
      }
    >
      <ConnectionHistoryTable />
    </QueryClientProvider>
  );
}

const SETTLE = { timeout: 5000 };

describe("ConnectionHistoryTable", () => {
  beforeEach(() => fetchMock.mockClear());

  it("renders one named row per connection, and the id of an unpaired device", async () => {
    historyBody = {
      connections: [connection(1, DEVICE), connection(2, GONE)],
      total: 60,
    };
    renderTable();

    expect(await screen.findByText("box-a", {}, SETTLE)).toBeInTheDocument();
    expect(screen.getByText(GONE)).toBeInTheDocument();
    expect(screen.getAllByText("1h")).toHaveLength(2);
    expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/devices/connections?limit=25&offset=0"
    );
  });

  it.each([
    ["a bare array", [connection(1, DEVICE)], "connections, total"],
    ["an empty object", {}, "connections, total"],
    ["a null row", { connections: [null], total: 1 }, "connections"],
    ["a body with no total", { connections: [] }, "total"],
  ])("shows the error card for %s", async (_name, body, missing) => {
    historyBody = body;
    renderTable();

    expect(
      await screen.findByText("Failed to Load History", {}, SETTLE)
    ).toBeInTheDocument();
    expect(
      screen.getByText(`The session history response is missing: ${missing}.`)
    ).toBeInTheDocument();
  });
});
