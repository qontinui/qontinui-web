/**
 * How long each runner was away: from the end of one connection to the start of
 * the same runner's next one. Pure, so the table and its tests read one rule.
 *
 * The number of connections says little. A runner renews its sign-in every few
 * hours and a web deploy closes every socket, so 20 or more a day are normal.
 */

import type { DeviceConnection, DeviceConnectionHistory } from "@/types/runner";

export const AWAY_WINDOW_MS = 86_400_000;
/** The most rows `GET /devices/connections` serves in one page. */
export const AWAY_ROW_LIMIT = 200;
/**
 * A gap this long is worth a look. A web deploy takes every runner away for 1
 * to 5 minutes (measured 2027-01-01), so twice that is not a deploy.
 */
export const LONG_AWAY_MS = 10 * 60_000;

/** A runner as the device list has it. */
export interface RunnerState {
  id: string;
  /** Null when its state is not known. */
  online: boolean | null;
  lastHeartbeat: string | null;
}

/** A finished time away. */
export interface Gap {
  start: number;
  ms: number;
}

export interface RunnerAway {
  deviceId: string;
  /** Null when its state is not known. */
  online: boolean | null;
  /** Set while the runner is offline; `since` is null when its last connection has no recorded end. */
  now: { since: number | null } | null;
  /** Gaps that ended in the window, the longest first. */
  gaps: Gap[];
  /** A long gap could be missing: a row, the end of one or the state is. */
  incomplete: boolean;
  /** It started a connection in the window. */
  active: boolean;
  /** At least one of its connections is loaded. */
  hasRows: boolean;
}

export interface TimeAway {
  /** Every runner that is listed or has a loaded row. */
  runners: RunnerAway[];
  /** Where the window starts: a day ago, or later when the rows run out. */
  from: number;
  dayAgo: number;
  /** The rows reach back the whole day. */
  fullDay: boolean;
  /** Every connection ever recorded is loaded. */
  allLoaded: boolean;
}

/** Away now, and not for longer than a day as far as is known. */
export function isAwayRecently(runner: RunnerAway, dayAgo: number): boolean {
  if (!runner.now) return false;
  return runner.now.since === null ? runner.active : runner.now.since >= dayAgo;
}

/** `connections` must be the newest rows of every runner. */
export function timeAway(
  history: DeviceConnectionHistory,
  listed: readonly RunnerState[],
  now: number
): TimeAway {
  const dayAgo = now - AWAY_WINDOW_MS;
  const allLoaded = history.connections.length >= history.total;
  const connections = history.connections.filter(
    (c) => !Number.isNaN(Date.parse(c.connected_at))
  );
  const oldest = Math.min(
    ...connections.map((c) => Date.parse(c.connected_at))
  );
  const fullDay = allLoaded || oldest < dayAgo;
  const from = fullDay ? dayAgo : oldest;

  const rowsOf = new Map<string, DeviceConnection[]>();
  for (const c of connections)
    rowsOf.set(c.device_id, [...(rowsOf.get(c.device_id) ?? []), c]);
  const live = newestOpenRows(connections);
  const states = new Map(listed.map((r) => [r.id, r]));

  const runners = [...new Set([...states.keys(), ...rowsOf.keys()])].map(
    (deviceId): RunnerAway => {
      const state = states.get(deviceId);
      const rows = (rowsOf.get(deviceId) ?? []).sort(
        (a, b) => Date.parse(a.connected_at) - Date.parse(b.connected_at)
      );
      const gaps: Gap[] = [];
      const first = rows[0] && Date.parse(rows[0].connected_at);
      let incomplete =
        !allLoaded && first !== undefined && first - from > LONG_AWAY_MS;
      /** Connected until here, as far as the rows say. */
      let until: number | null = null;
      /** A row so far has no end, so it may have lasted past `until`. */
      let endMissing = false;
      for (const row of rows) {
        const start = Date.parse(row.connected_at);
        if (until !== null && start > until && start > from) {
          if (!endMissing) gaps.push({ start: until, ms: start - until });
          else if (start - until > LONG_AWAY_MS) incomplete = true;
        }
        const isLive = live.has(row.id) && state?.online === true;
        const end = isLive ? Infinity : Date.parse(row.disconnected_at ?? "");
        if (Number.isNaN(end)) endMissing = true;
        until = Math.max(until ?? start, Number.isNaN(end) ? start : end);
      }
      // Not known to be offline, yet nothing shows it connected until now.
      if (
        state?.online !== false &&
        until !== null &&
        now - until > LONG_AWAY_MS
      )
        incomplete = true;

      const lastStart = Math.max(
        0,
        ...rows.map((r) => Date.parse(r.connected_at))
      );
      const lastSign = Math.max(
        -1,
        ...[...rows.map((r) => r.disconnected_at), state?.lastHeartbeat]
          .map((at) => Date.parse(at ?? ""))
          .filter((at) => !Number.isNaN(at))
      );
      return {
        deviceId,
        online: state?.online ?? null,
        now:
          state?.online === false
            ? { since: lastSign >= lastStart ? lastSign : null }
            : null,
        gaps: gaps.sort((a, b) => b.ms - a.ms || b.start - a.start),
        incomplete,
        hasRows: rows.length > 0,
        active: rows.some((r) => Date.parse(r.connected_at) >= from),
      };
    }
  );
  return { runners, from, dayAgo, fullDay, allLoaded };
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
