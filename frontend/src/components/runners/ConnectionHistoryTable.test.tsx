/**
 * ConnectionHistoryTable against the bodies the route has served or could
 * serve. The real RunnerService runs over a fake HTTP client, so the shape
 * check and the table are tested together: no body may throw during render.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const DEVICE = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const GONE = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";

const ONLINE = "cccccccc-3333-4333-8333-cccccccccccc";

let historyBody: unknown;
/** Served instead of `historyBody` for any page after the first. */
let laterBody: unknown;
const fetchMock = vi.fn(async (url: string) => ({
  ok: true,
  json: async () =>
    url.includes("/devices/connections")
      ? laterBody && !url.includes("&offset=0")
        ? laterBody
        : historyBody
      : [
          { id: DEVICE, name: "box-a", derivedStatus: "offline" },
          { id: ONLINE, name: "box-c", derivedStatus: "healthy" },
        ],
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
    <QueryClientProvider client={new QueryClient()}>
      <ConnectionHistoryTable />
    </QueryClientProvider>
  );
}

describe("ConnectionHistoryTable", () => {
  beforeEach(() => {
    fetchMock.mockClear();
    laterBody = undefined;
  });

  it("renders one named row per connection, and the id of an unpaired device", async () => {
    historyBody = {
      connections: [connection(1, DEVICE), connection(2, GONE)],
      total: 60,
    };
    renderTable();

    expect(await screen.findByText("box-a")).toBeInTheDocument();
    expect(screen.getByText(GONE)).toBeInTheDocument();
    expect(screen.getAllByText("1h")).toHaveLength(2);
    expect(screen.getByText("1–2 of 60")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Export these 2 (CSV)" })
    ).toBeInTheDocument();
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
      await screen.findByText("Failed to Load History")
    ).toBeInTheDocument();
    expect(
      screen.getByText(`The session history response is missing: ${missing}.`)
    ).toBeInTheDocument();
  });

  /** A connection that started `minutes` ago and lasted `seconds`, or is open. */
  function recent(
    id: number,
    device_id: string,
    minutes: number,
    seconds: number | null
  ) {
    const start = Date.now() - minutes * 60_000;
    return {
      ...connection(id, device_id),
      connected_at: new Date(start).toISOString(),
      disconnected_at:
        seconds === null
          ? null
          : new Date(start + seconds * 1000).toISOString(),
      duration_seconds: seconds,
    };
  }

  it("names the runner that connects most, and asks the server for one runner", async () => {
    historyBody = {
      connections: [
        recent(4, ONLINE, 1, null),
        recent(3, DEVICE, 5, 5),
        recent(2, DEVICE, 30, 600),
        recent(1, DEVICE, 3000, 60),
      ],
      total: 4,
    };
    renderTable();

    // The state needs the device list, which is read separately.
    expect(
      await screen.findByText(
        /^Most often: box-a \(offline\) connected 2 times in the last 24 hours\. 1 ended within a minute\. The last one to end did so at /
      )
    ).toBeInTheDocument();

    fireEvent.click(screen.getByTestId(`connection-runner-${ONLINE}`));
    expect(
      await screen.findByText(
        "box-c (online now) connected 1 time in the last 24 hours."
      )
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/devices/connections?limit=25&offset=0&device_id=${ONLINE}`
    );
  });

  it("calls a row with no end live only on an online runner's newest open row", async () => {
    historyBody = {
      connections: [
        recent(3, ONLINE, 1, null),
        recent(2, ONLINE, 50, null),
        recent(1, DEVICE, 60, null),
      ],
      total: 3,
    };
    renderTable();

    await screen.findByText("still connected");
    const [newest, older, offline] = screen.getAllByTestId("connection-row");
    expect(within(newest!).getByText("still connected")).toBeInTheDocument();
    expect(within(older!).getByText("no end recorded")).toBeInTheDocument();
    expect(within(offline!).getByText("no end recorded")).toBeInTheDocument();
  });

  it("never calls a row on a later page live when the newest rows lack that runner", async () => {
    historyBody = { connections: [recent(9, DEVICE, 1, 5)], total: 60 };
    renderTable();
    await screen.findByText("1–1 of 60");
    laterBody = { connections: [recent(1, ONLINE, 9000, null)], total: 60 };
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(await screen.findByText("no end recorded")).toBeInTheDocument();
    expect(screen.queryByText("still connected")).not.toBeInTheDocument();
  });

  it("returns to the first page when the opened one no longer exists", async () => {
    historyBody = { connections: [recent(9, DEVICE, 1, 5)], total: 60 };
    renderTable();
    await screen.findByText("1–1 of 60");
    laterBody = { connections: [], total: 1 };
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(await screen.findByText("1–1 of 60")).toBeInTheDocument();
    expect(
      screen.queryByText("No runner has connected yet.")
    ).not.toBeInTheDocument();
  });

  it("marks the counts as a floor when the rows do not reach back a day", async () => {
    historyBody = {
      connections: [recent(2, DEVICE, 1, 5), recent(1, DEVICE, 90, 5)],
      total: 24048,
    };
    renderTable();
    expect(
      await screen.findByText(/box-a \(offline\) connected 2 times since /)
    ).toBeInTheDocument();
    expect(screen.getByTestId("connection-runner-all")).toHaveTextContent("2+");
  });
});
