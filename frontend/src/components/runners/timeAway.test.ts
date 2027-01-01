import { describe, expect, it } from "vitest";
import type { DeviceConnection } from "@/types/runner";
import { newestOpenRows, timeAway, type RunnerState } from "./timeAway";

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

const MIN = 60_000;
const HOUR = 60 * MIN;

function state(id: string, online: boolean | null = true): RunnerState {
  return { id, online, lastHeartbeat: null };
}

/** The result for runner "a"; the history holds every row unless told not to. */
function awayOf(
  rows: DeviceConnection[],
  listed: RunnerState[] = [state("a")],
  total = rows.length
) {
  const result = timeAway({ connections: rows, total }, listed, NOW);
  return { ...result, a: result.runners.find((r) => r.deviceId === "a")! };
}

describe("timeAway", () => {
  it("measures from one end to the same runner's next start, longest first", () => {
    const { a, fullDay } = awayOf([
      row(4, "a", 1, null),
      row(9, "b", 1.5, 60),
      row(3, "a", 3, 2 * 3600 - 240), // ends 4 minutes before row 4
      row(2, "a", 5, 2 * 3600 - 1200), // ends 20 minutes before row 3
    ]);
    expect(a.gaps.map((g) => g.ms)).toEqual([20 * MIN, 4 * MIN]);
    expect(a.gaps[0]!.start).toBe(NOW - 3 * HOUR - 20 * MIN);
    expect(a).toMatchObject({ now: null, incomplete: false, active: true });
    expect(fullDay).toBe(true);
  });

  it("sees no gap while another connection of the same runner is open", () => {
    const { a } = awayOf([
      row(3, "a", 1, null),
      row(2, "a", 4, 60), // inside row 1
      row(1, "a", 5, 5 * 3600 - 3600 + 30), // ends after row 3 starts
    ]);
    expect(a.gaps).toEqual([]);
  });

  it("counts a gap by when it ended, and drops one that was over before", () => {
    const { a } = awayOf([
      row(3, "a", 23, null),
      row(2, "a", 26, 3600), // ends 2 hours before row 3
      row(1, "a", 40, 3600),
    ]);
    expect(a.gaps.map((g) => g.ms)).toEqual([2 * HOUR]);
  });

  it("claims no gap after a row with no end, and says one may be missing", () => {
    const { a } = awayOf([row(2, "a", 1, null), row(1, "a", 5, null)]);
    expect(a.gaps).toEqual([]);
    expect(a.incomplete).toBe(true);
  });

  it("keeps an older open row in mind after a later row has closed", () => {
    const { a } = awayOf([
      row(3, "a", 1, null),
      row(2, "a", 5, 3600), // closed 3 hours before row 3
      row(1, "a", 10, null), // may be open all along
    ]);
    expect(a.gaps).toEqual([]);
    expect(a.incomplete).toBe(true);
  });

  it("takes an end that is not a date as missing", () => {
    const bad = { ...row(2, "a", 3, 60), disconnected_at: "bad" };
    const { a } = awayOf([row(3, "a", 1, null), bad, row(1, "a", 5, 2 * 3600)]);
    expect(a.gaps).toEqual([]);
    expect(a.incomplete).toBe(true);
  });

  it("does not pass over the time since the last end while the state is unknown", () => {
    const ended = [row(1, "a", 3, 60)];
    expect(awayOf(ended, [state("a", null)]).a.incomplete).toBe(true);
    expect(awayOf(ended, [state("a", false)]).a.incomplete).toBe(false);
  });

  it("is incomplete when the runner's earlier rows were not loaded", () => {
    const rows = [
      row(3, "a", 2, null),
      row(2, "b", 3, 60),
      row(1, "b", 30, 60),
    ];
    expect(awayOf(rows, [state("a")], 999).a.incomplete).toBe(true);
    // Every row there is: it is a new runner, nothing is missing.
    expect(awayOf(rows).a.incomplete).toBe(false);
  });

  it("starts the window at the oldest row when the rows run out first", () => {
    const rows = [row(2, "a", 1, 5), row(1, "a", 14, 5)];
    expect(awayOf(rows, [state("a")], 24048)).toMatchObject({
      fullDay: false,
      from: NOW - 14 * HOUR,
    });
    expect(awayOf(rows)).toMatchObject({
      fullDay: true,
      from: NOW - 24 * HOUR,
    });
  });

  it("says since when an offline runner is away, or that it is not known", () => {
    const ended = [row(1, "a", 2, 3600)];
    expect(awayOf(ended, [state("a", false)]).a.now).toEqual({
      since: NOW - HOUR,
    });
    expect(awayOf(ended, [state("a", null)]).a.now).toBeNull();

    const open = [row(2, "a", 1, null), row(1, "a", 5, 60)];
    expect(awayOf(open, [state("a", false)]).a.now).toEqual({ since: null });
    const beat = new Date(NOW - 30 * MIN).toISOString();
    expect(
      awayOf(open, [{ ...state("a", false), lastHeartbeat: beat }]).a.now
    ).toEqual({ since: NOW - 30 * MIN });
    // Listed, but it never connected.
    expect(awayOf([], [state("a", false)]).a).toMatchObject({
      now: { since: null },
      active: false,
    });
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
