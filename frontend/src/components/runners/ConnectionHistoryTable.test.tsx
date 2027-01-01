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
let devicesOk = true;
let historyOk = true;
/** One clock reading per test, so that gaps between rows are exact. */
let testStart = 0;
/** Whether box-a is offline, as in most tests. */
let boxA = "offline";
const fetchMock = vi.fn(async (url: string) => ({
  ok: url.includes("/devices/connections") ? historyOk : devicesOk,
  status: 500,
  statusText: "down",
  text: async () => "down",
  json: async () =>
    url.includes("/devices/connections")
      ? laterBody && !url.includes("&offset=0")
        ? laterBody
        : historyBody
      : [
          { id: DEVICE, name: "box-a", derivedStatus: boxA },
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
    devicesOk = true;
    historyOk = true;
    testStart = Date.now();
    boxA = "offline";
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
    const start = testStart - minutes * 60_000;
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

  const summary = () => screen.getByTestId("time-away-summary");
  const buttonIds = () =>
    screen
      .getAllByTestId(/^connection-runner-/)
      .map((b) => b.dataset.testid!.replace("connection-runner-", ""));

  it("calls a day of many short reconnects normal, and names the longest gap", async () => {
    boxA = "healthy";
    historyBody = {
      connections: [
        recent(5, DEVICE, 10, null),
        recent(4, ONLINE, 12, null),
        recent(3, DEVICE, 60, 47 * 60), // away 3 minutes
        recent(2, ONLINE, 120, 107 * 60), // away 1 minute
        recent(1, DEVICE, 180, 119 * 60), // away 1 minute
      ],
      total: 5,
    };
    renderTable();

    await screen.findAllByText("still connected");
    expect(summary()).toHaveTextContent(
      /^No runner was away longer than 10 minutes in the last 24 hours\. Longest: box-a, 3m at .+\. ?Reconnecting every few hours and after each server update is normal\.$/
    );
    expect(screen.queryByTestId("time-away-now")).not.toBeInTheDocument();
    expect(buttonIds()).toEqual(["all", DEVICE, ONLINE]);
    expect(screen.getByTestId(`connection-runner-${DEVICE}`)).toHaveTextContent(
      "3m"
    );

    fireEvent.click(screen.getByTestId(`connection-runner-${ONLINE}`));
    expect(summary()).toHaveTextContent(
      /^box-c is connected now\. ?box-c was not away longer than 10 minutes in the last 24 hours\. Longest: 1m at /
    );
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/devices/connections?limit=25&offset=0&device_id=${ONLINE}`
    );
  });

  it("puts a runner that is away now first, and marks it once that is long", async () => {
    historyBody = {
      connections: [
        recent(3, ONLINE, 30, null),
        recent(2, DEVICE, 60, 20 * 60), // ended 40 minutes ago
        recent(1, ONLINE, 180, 60 * 60), // away 90 minutes
      ],
      total: 3,
    };
    renderTable();

    const now = await screen.findByTestId("time-away-now");
    expect(now).toHaveTextContent(/^Away now: box-a, for 40m.*, since .+\.$/);
    expect(now).toHaveAttribute("data-long");
    expect(summary()).toHaveTextContent(
      /Earlier, away longer than 10 minutes in the last 24 hours: box-c, 1h 30m at /
    );
    expect(buttonIds()).toEqual(["all", DEVICE, ONLINE]);
  });

  it("does not mark a runner that only just went away", async () => {
    historyBody = {
      connections: [recent(1, DEVICE, 60, 58 * 60)],
      total: 1,
    };
    renderTable();
    const now = await screen.findByTestId("time-away-now");
    expect(now).toHaveTextContent(/^Away now: box-a, for 2m/);
    expect(now).not.toHaveAttribute("data-long");
  });

  it("only counts a runner that has been offline for days", async () => {
    historyBody = {
      connections: [recent(2, ONLINE, 30, null), recent(1, DEVICE, 9000, 60)],
      total: 2,
    };
    renderTable();
    expect(
      await screen.findByText(
        /1 runner has been offline for more than 24 hours, or never connected: see Devices\./
      )
    ).toBeInTheDocument();
    expect(summary()).toHaveTextContent(
      /^Of the runners connected in the last 24 hours, none was away longer than 10 minutes\./
    );
    expect(screen.queryByTestId("time-away-now")).not.toBeInTheDocument();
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

  it("says how far back it looked when the rows do not reach back a day", async () => {
    historyBody = {
      connections: [recent(2, DEVICE, 1, 5), recent(1, DEVICE, 90, 5)],
      total: 24048,
    };
    renderTable();
    await screen.findByTestId("time-away-now");
    expect(summary()).toHaveTextContent(
      /longer than 10 minutes since .+: box-a, 1h 28m at .+do not reach back 24 hours/
    );
    expect(summary()).not.toHaveTextContent("in the last 24 hours");
  });

  it("does not claim everyone is connected when the device list fails", async () => {
    devicesOk = false;
    historyBody = { connections: [recent(1, DEVICE, 60, 60)], total: 1 };
    renderTable();
    expect(
      await screen.findByText(
        "Which runners are away now could not be read.",
        {},
        { timeout: 10_000 }
      )
    ).toBeInTheDocument();
    expect(summary()).toHaveTextContent(
      /No runner is known to have been away longer .+A gap may be missing for /
    );
  }, 15_000);

  it("lists a runner whose last end is missing as away, for an unknown time", async () => {
    historyBody = {
      connections: [recent(2, ONLINE, 30, null), recent(1, DEVICE, 60, null)],
      total: 2,
    };
    renderTable();
    expect(await screen.findByTestId("time-away-now")).toHaveTextContent(
      "Away now: box-a, since an unknown time."
    );
    expect(screen.getByTestId(`connection-runner-${DEVICE}`)).toHaveTextContent(
      "–"
    );
  });

  it("marks a time away as a minimum when a longer one may be missing", async () => {
    boxA = "healthy";
    historyBody = {
      connections: [
        recent(3, DEVICE, 30, null),
        recent(2, DEVICE, 90, 57 * 60), // away 3 minutes
        recent(1, ONLINE, 2000, 60),
      ],
      total: 999,
    };
    renderTable();
    await screen.findByText(/A gap may be missing for 2 runners/);
    expect(screen.getByTestId(`connection-runner-${DEVICE}`)).toHaveTextContent(
      "3m+"
    );
    expect(summary()).toHaveTextContent(
      /^No runner is known to have been away longer than 10 minutes/
    );
  });

  it("reads the times away again every minute, and says when that fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      boxA = "healthy";
      const first = recent(1, DEVICE, 60, null);
      historyBody = { connections: [first], total: 1 };
      renderTable();
      await screen.findByText(/^No runner was away/);

      historyBody = {
        connections: [recent(2, DEVICE, 5, null), recent(1, DEVICE, 60, 600)],
        total: 2,
      };
      await vi.advanceTimersByTimeAsync(61_000);
      expect(
        await screen.findByText(
          /^Away longer than 10 minutes .+ box-a, 45m at /
        )
      ).toBeInTheDocument();

      historyOk = false;
      await vi.advanceTimersByTimeAsync(65_000);
      expect(
        await screen.findByText(/^The times away could not be read again\./)
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
