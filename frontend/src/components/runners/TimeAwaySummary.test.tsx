import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { DeviceConnection } from "@/types/runner";
import { TimeAwaySummary } from "./TimeAwaySummary";
import { timeAway } from "./timeAway";

const NOW = Date.parse("2027-01-01T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

/** A row by its start and end, in hours ago. */
function row(
  id: number,
  device_id: string,
  start: number,
  end: number | null
): DeviceConnection {
  return {
    id,
    device_id,
    user_id: "u",
    connected_at: ago(start),
    disconnected_at: end === null ? null : ago(end),
    duration_seconds: null,
    ip_address: null,
    project_id: null,
    session_id: null,
  };
}

function textOf(
  connections: DeviceConnection[],
  online: Record<string, boolean>,
  runner: string | null = null,
  total = connections.length
) {
  const listed = Object.entries(online).map(([id, isOnline]) => ({
    id,
    online: isOnline,
    lastHeartbeat: null,
  }));
  const { container } = render(
    <TimeAwaySummary
      away={timeAway({ connections, total }, listed, NOW)}
      runner={runner}
      labelOf={(id) => id}
      now={NOW}
      devicesFailed={false}
    />
  );
  return [...container.querySelectorAll("p")].map((p) => p.textContent);
}

const NORMAL =
  "Reconnecting every few hours and after each server update is normal.";

describe("TimeAwaySummary", () => {
  it("claims no gaps and no absence when nothing ever connected", () => {
    expect(textOf([], {})).toEqual([NORMAL]);
    expect(textOf([], { a: false }, "a")[0]).toBe("a has never connected.");
    expect(textOf([row(1, "b", 1, null)], { a: false }, "a", 999)[0]).toBe(
      "a is offline. None of the loaded connections is from it."
    );
  });

  it("does not deny a connection that is loaded but old", () => {
    const old = [row(1, "a", 30, null)];
    for (const total of [1, 999])
      expect(textOf(old, { a: false }, "a", total)[0]).toBe(
        "Away now: a, since an unknown time."
      );
  });

  it("keeps a chosen runner's own state and earlier gap apart", () => {
    const rows = [row(3, "b", 1, null), row(2, "a", 3, 1), row(1, "a", 9, 5)];
    const text = textOf(rows, { a: false, b: true }, "a");
    expect(text[0]).toMatch(/^Away now: a, for 1h, since /);
    expect(text[1]).toMatch(
      /^Earlier, away longer than 10 minutes in the last 24 hours: 2h at /
    );
  });

  it("says only since when for a chosen runner that was away all day", () => {
    const text = textOf([row(1, "a", 90, 80)], { a: false }, "a");
    expect(text[0]).toMatch(/^Away now: a, for 3d 8h, since /);
    expect(text.slice(1, -1)).toEqual([]);
  });

  it("keeps a runner away for 15 hours first when the rows reach 14", () => {
    const beat = { id: "a", online: false, lastHeartbeat: ago(15) };
    const away = timeAway(
      { connections: [row(1, "b", 14, null)], total: 999 },
      [beat, { id: "b", online: true, lastHeartbeat: null }],
      NOW
    );
    const { getByTestId } = render(
      <TimeAwaySummary
        away={away}
        runner={null}
        labelOf={(id) => id}
        now={NOW}
        devicesFailed={false}
      />
    );
    expect(getByTestId("time-away-now")).toHaveTextContent(
      /^Away now: a, for 15h/
    );
  });

  it("names three long gaps and counts the rest", () => {
    const rows = ["a", "b", "c", "d"].flatMap((id, i) => [
      row(10 + i, id, 1, null),
      row(i, id, 9, 2 + i),
    ]);
    const online = { a: true, b: true, c: true, d: true };
    expect(textOf(rows, online)[0]).toMatch(
      /: d, 4h at .+; c, 3h at .+; b, 2h at .+ and 1 more\.$/
    );
  });
});
