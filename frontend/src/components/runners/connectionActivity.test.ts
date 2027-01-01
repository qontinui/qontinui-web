import { describe, expect, it } from "vitest";
import type { DeviceConnection } from "@/types/runner";
import { connectionActivity, newestOpenRows } from "./connectionActivity";

const NOW = Date.parse("2027-01-01T12:00:00Z");

function row(
  id: number,
  device_id: string,
  hoursAgo: number,
  seconds: number | null
): DeviceConnection {
  const start = NOW - hoursAgo * 3_600_000;
  return {
    id,
    device_id,
    user_id: "u",
    connected_at: new Date(start).toISOString(),
    disconnected_at:
      seconds === null ? null : new Date(start + seconds * 1000).toISOString(),
    duration_seconds: seconds,
    ip_address: null,
    project_id: null,
    session_id: null,
  };
}

describe("connectionActivity", () => {
  it("counts starts in the last 24 hours, the busiest runner first", () => {
    const rows = [
      row(5, "b", 1, 30),
      row(4, "a", 2, null),
      row(3, "b", 3, 3600),
      row(2, "b", 23, 59),
      row(1, "a", 30, 60),
    ];
    expect(connectionActivity({ connections: rows, total: 999 }, NOW)).toEqual({
      runners: [
        {
          deviceId: "b",
          count: 3,
          short: 2,
          lastEnded: rows[0]!.disconnected_at,
        },
        { deviceId: "a", count: 1, short: 0, lastEnded: null },
      ],
      total: 4,
      since: null,
    });
  });

  it("says how far back the counts go when the rows run out first", () => {
    const rows = [row(2, "a", 1, 5), row(1, "a", 14, 5)];
    expect(
      connectionActivity({ connections: rows, total: 24048 }, NOW).since
    ).toBe(rows[1]!.connected_at);
    // Every row there is: nothing older was left out.
    expect(
      connectionActivity({ connections: rows, total: 2 }, NOW).since
    ).toBeNull();
  });
});

describe("newestOpenRows", () => {
  it("keeps one open row per runner, the newest", () => {
    expect([
      ...newestOpenRows([
        row(4, "a", 1, 10),
        row(3, "a", 2, null),
        row(2, "a", 9, null),
        row(1, "b", 9, null),
      ]),
    ]).toEqual([3, 1]);
  });
});
