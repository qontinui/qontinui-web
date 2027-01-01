/**
 * How often each runner connected lately, counted from the newest rows of the
 * connection history. Pure, so the table and its tests read one rule.
 *
 * It counts connections that STARTED in the window. The route serves rows
 * newest-started first, so a page that reaches back past the window holds
 * every one of them. Connections that ended in the window would not be
 * complete: a long one that ended just now may be far down the list.
 */

import type { DeviceConnection, DeviceConnectionHistory } from "@/types/runner";

export const ACTIVITY_WINDOW_MS = 86_400_000;
/** The most rows `GET /devices/connections` serves in one page. */
export const ACTIVITY_LIMIT = 200;

const SHORT_SECONDS = 60;

export interface RunnerActivity {
  deviceId: string;
  /** Connections started in the window. */
  count: number;
  /** Those of them that ended within a minute. */
  short: number;
  /** When the newest of them that ended did so. */
  lastEnded: string | null;
}

export interface ConnectionActivity {
  /** One entry per device that connected, the busiest first. */
  runners: RunnerActivity[];
  total: number;
  /**
   * Null when the counts cover the whole window. Otherwise the rows ran out
   * first, and the counts only go back to this time.
   */
  since: string | null;
}

export function connectionActivity(
  { connections, total }: DeviceConnectionHistory,
  now: number
): ConnectionActivity {
  const from = now - ACTIVITY_WINDOW_MS;
  const started = connections.filter((c) => Date.parse(c.connected_at) >= from);
  const byDevice = new Map<string, RunnerActivity>();
  for (const c of started) {
    const entry = byDevice.get(c.device_id) ?? {
      deviceId: c.device_id,
      count: 0,
      short: 0,
      lastEnded: null,
    };
    entry.count += 1;
    if (c.duration_seconds !== null && c.duration_seconds < SHORT_SECONDS)
      entry.short += 1;
    if (
      c.disconnected_at &&
      (!entry.lastEnded ||
        Date.parse(c.disconnected_at) > Date.parse(entry.lastEnded))
    )
      entry.lastEnded = c.disconnected_at;
    byDevice.set(c.device_id, entry);
  }
  const coversWindow =
    started.length < connections.length || connections.length >= total;
  return {
    runners: [...byDevice.values()].sort(
      (a, b) => b.count - a.count || (a.deviceId < b.deviceId ? -1 : 1)
    ),
    total: started.length,
    since: coversWindow ? null : (connections.at(-1)?.connected_at ?? null),
  };
}

/**
 * The newest open row of each device, the only one the page may call live. An
 * older one can be a second runner on the same computer or a row whose end was
 * never written; the response does not say which.
 */
export function newestOpenRows(
  connections: readonly DeviceConnection[]
): ReadonlySet<number> {
  const newest = new Map<string, DeviceConnection>();
  for (const c of connections) {
    if (c.disconnected_at) continue;
    const seen = newest.get(c.device_id);
    if (!seen || Date.parse(c.connected_at) > Date.parse(seen.connected_at))
      newest.set(c.device_id, c);
  }
  return new Set([...newest.values()].map((c) => c.id));
}
