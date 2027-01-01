/**
 * Which machines coord has an open sustained-CPU alert for, and who is on it
 * (plan
 * `2027-01-01-devops-a-host-at-full-cpu-reads-headroom-ok-because-the-computer-model-and-alerts-skip-cpu-busy`
 * Phase 4). Pure; `useSustainedCpu` fetches and `SustainedCpuLine` renders.
 *
 * Coord decides. Its `device_resource_headroom_breach` alert row carries one
 * instance per breached axis in `detail.breaches[]`; sustained CPU is axis
 * `s13` (qontinui-coord `resource_headroom_cpu.rs`). This module keeps no
 * threshold and no duration: every figure shown is that instance's evidence.
 */

import {
  parseAlertClaim,
  type CoordAlertRow,
} from "@/components/admin/coord/RedMainBanner";

/** The `coord.alerts.kind` that carries every resource-headroom instance. */
export const HEADROOM_ALERT_KIND = "device_resource_headroom_breach";
/** Coord's axis for sustained CPU. Never shown to a person. */
const SUSTAINED_CPU_AXIS = "s13";

/**
 * Coord re-writes a firing row on every 300 s pass and writes nothing for a row
 * whose instances are ALL held: such a row never gains a `held_since`, its
 * `last_seen_at` just stops moving. Three missed passes is that state.
 */
export const UNCONFIRMED_AFTER_MS = 3 * 300_000;

/** `unsteady` = coord's `warn`: no longer at the limit throughout its window. */
export type SustainedCpuState = "at_limit" | "unsteady" | "held";
export type SustainedCpuHandling = "agent" | "someone" | "unknown" | "nobody";

export interface SustainedCpuEntry {
  deviceId: string | null;
  state: SustainedCpuState;
  /** Coord's last grade: what a `held` instance was before it went dark. */
  grade: "breach" | "warn";
  /** Permille; `null` when the instance carried none. */
  thresholdPermille: number | null;
  /** The lowest and the newest reading of coord's window, in permille. */
  minPermille: number | null;
  latestPermille: number | null;
  /** When coord graded it. */
  evaluatedAt: string | null;
  /** When the alert opened; `null` when coord sent no readable time. */
  openedAt: string | null;
  /** When the machine was last readable; only while `held`. */
  lastReadAt: string | null;
  /**
   * When coord last confirmed the row; only when the answer carried no server
   * time, so nothing here can say whether that is recent.
   */
  confirmedAt: string | null;
  handling: SustainedCpuHandling;
}

export interface SustainedCpuReading {
  entries: SustainedCpuEntry[];
  /** The device of each row that could not be read: UNKNOWN, not fine. */
  unreadable: (string | null)[];
  /** Coord holds more rows than it sent. */
  incomplete: boolean;
}

function record(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function instant(v: unknown): string | null {
  return typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null;
}

function finite(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Both coord shapes: `{alerts: [...]}` and the older bare list. */
function alertRows(body: unknown): unknown[] | null {
  const rows = Array.isArray(body) ? body : record(body)?.alerts;
  return Array.isArray(rows) ? rows : null;
}

/** Why an answer says nothing about full CPU, or `null` when it does. */
export function unusableAnswer(body: unknown): string | null {
  if (alertRows(body) === null) return "coord's answer holds no list of alerts";
  const unknown = record(body)?.unknown_kinds;
  return Array.isArray(unknown) && unknown.includes(HEADROOM_ALERT_KIND)
    ? "this coord does not know the resource alert"
    : null;
}

/** Who holds the lease: an `operator:` principal is a person, not an agent. */
function handlingOf(
  row: CoordAlertRow,
  claimsScrapeUp: false | null
): SustainedCpuHandling {
  const claim = parseAlertClaim(row, claimsScrapeUp);
  if (claim.kind === "unclaimed") return "nobody";
  if (claim.kind === "unknown") return "unknown";
  return /^(agent|device|session):/.test(claim.claimedBy ?? "")
    ? "agent"
    : "someone";
}

const HANDLING_RANK: Record<SustainedCpuHandling, number> = {
  agent: 0,
  someone: 1,
  unknown: 2,
  nobody: 3,
};

/**
 * Read a usable alerts answer. `servedAtMs` is the server's time for THIS
 * answer, never the ticking clock: an answer kept through failed polls goes on
 * saying what it said. Rows of other kinds are dropped because an older coord
 * ignores the `kind` filter.
 *
 * A device bound to two tenants has one row in each, leased separately. Where
 * the acting tenant has a row, the other's is left out; otherwise every row
 * counts and the best-known handling speaks.
 */
export function readSustainedCpu(
  body: unknown,
  servedAtMs: number | null,
  tenantId: string | null = null
): SustainedCpuReading {
  const envelope = record(body);
  const claimsScrapeUp = envelope?.claims_scrape_up === false ? false : null;
  const unreadable: (string | null)[] = [];
  const rows: CoordAlertRow[] = [];
  for (const raw of alertRows(body) ?? []) {
    const row = record(raw) as CoordAlertRow | null;
    if (row === null) unreadable.push(null);
    else if (row.kind === HEADROOM_ALERT_KIND && !row.resolved_at)
      rows.push(row);
  }
  const acting = new Set(
    rows
      .filter((r) => tenantId !== null && r.detail?.tenant_id === tenantId)
      .map((r) => r.device_id)
  );

  const entries: SustainedCpuEntry[] = [];
  for (const row of rows) {
    const deviceId = row.device_id ?? null;
    if (acting.has(row.device_id) && row.detail?.tenant_id !== tenantId) {
      continue;
    }
    const breaches = row.detail?.breaches;
    const lastSeen = instant(row.last_seen_at);
    const handling = handlingOf(row, claimsScrapeUp);
    let readable = Array.isArray(breaches);
    for (const raw of Array.isArray(breaches) ? breaches : []) {
      const b = record(raw);
      if (typeof b?.axis !== "string") {
        readable = false;
        continue;
      }
      if (b.axis !== SUSTAINED_CPU_AXIS) continue;
      if ((b.grade !== "breach" && b.grade !== "warn") || lastSeen === null) {
        readable = false;
        continue;
      }
      const evidence = record(b.evidence);
      const held =
        b.held_since != null ||
        (servedAtMs !== null &&
          servedAtMs - Date.parse(lastSeen) > UNCONFIRMED_AFTER_MS);
      entries.push({
        deviceId,
        state: held ? "held" : b.grade === "warn" ? "unsteady" : "at_limit",
        grade: b.grade,
        thresholdPermille: finite(evidence?.threshold_permille),
        minPermille: finite(evidence?.cpu_busy_permille_min),
        latestPermille: finite(evidence?.cpu_busy_permille_latest),
        evaluatedAt: instant(row.detail?.evaluated_at),
        openedAt: instant(b.opened_at),
        // A `held_since` coord sent but nobody can read is not replaced: the
        // row is re-written while another axis fires.
        lastReadAt: !held
          ? null
          : b.held_since != null
            ? instant(b.held_since)
            : lastSeen,
        confirmedAt: !held && servedAtMs === null ? lastSeen : null,
        handling,
      });
    }
    if (!readable) unreadable.push(deviceId);
  }

  const best = new Map<string, SustainedCpuHandling>();
  for (const e of entries) {
    if (e.deviceId === null) continue;
    const kept = best.get(e.deviceId);
    if (kept === undefined || HANDLING_RANK[e.handling] < HANDLING_RANK[kept]) {
      best.set(e.deviceId, e.handling);
    }
  }
  return {
    entries: entries.map((e) => ({
      ...e,
      handling: best.get(e.deviceId ?? "") ?? e.handling,
    })),
    unreadable,
    incomplete: envelope?.next_cursor != null,
  };
}

const openedMs = (e: SustainedCpuEntry) =>
  e.openedAt === null ? Number.POSITIVE_INFINITY : Date.parse(e.openedAt);
const STATE_RANK: Record<SustainedCpuState, number> = {
  at_limit: 0,
  unsteady: 1,
  held: 2,
};

/**
 * One entry per machine, longest-open first. `machineOf` names the machine a
 * device belongs to: one computer can carry several devices, and each raises
 * its own alert. The worst state speaks for the machine, then the oldest.
 */
export function onePerMachine(
  entries: readonly SustainedCpuEntry[],
  machineOf: (deviceId: string) => string
): SustainedCpuEntry[] {
  const byMachine = new Map<string, SustainedCpuEntry>();
  entries.forEach((e, i) => {
    const key =
      e.deviceId === null ? `unnamed:${i}` : `m:${machineOf(e.deviceId)}`;
    const kept = byMachine.get(key);
    const worse =
      kept === undefined ||
      STATE_RANK[e.state] < STATE_RANK[kept.state] ||
      (e.state === kept.state && openedMs(e) < openedMs(kept));
    if (worse) byMachine.set(key, e);
  });
  return [...byMachine.values()].sort((a, b) => {
    const [x, y] = [openedMs(a), openedMs(b)];
    return x === y ? 0 : x - y;
  });
}

/** `16:53`, or `Dec 30, 16:53` when that was not today. Viewer's own zone. */
export function clockTime(iso: string, nowMs: number): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
  return at.toDateString() === new Date(nowMs).toDateString()
    ? time
    : `${at.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
}

const HANDLING_TEXT: Record<SustainedCpuHandling, string> = {
  agent: "an agent is on it",
  someone: "someone is on it",
  nobody: "no agent has taken it",
  unknown: "handling unknown",
};

const percent = (permille: number) => `${permille / 10} %`;

function measured(e: SustainedCpuEntry, nowMs: number): string {
  const limit =
    e.thresholdPermille === null
      ? "at its limit"
      : `at ${percent(e.thresholdPermille)} or more`;
  if (e.state === "held") {
    const was =
      e.grade === "warn"
        ? "CPU was at its limit, last read"
        : "CPU last measured at its limit";
    return `${was} ${
      e.lastReadAt === null
        ? "at an unknown time"
        : `at ${clockTime(e.lastReadAt, nowMs)}`
    }, not readable now`;
  }
  if (e.state === "at_limit") return `CPU ${limit}`;
  // Coord also steps down to `warn` when the CPU never left its limit but work
  // stopped queueing for it. "Not steadily" would be false there.
  const neverLeft =
    e.thresholdPermille !== null &&
    e.minPermille !== null &&
    e.minPermille >= e.thresholdPermille;
  const what = neverLeft
    ? `CPU still ${limit}, but work is not steadily waiting for it`
    : "CPU was at its limit, not steadily now";
  if (e.latestPermille === null) return what;
  const busy = `${percent(e.latestPermille)} busy`;
  return e.evaluatedAt === null
    ? `${what} (latest reading ${busy})`
    : `${what} (${busy} at coord's ${clockTime(e.evaluatedAt, nowMs)} check)`;
}

/** What the line says after the machine's name. */
export function sustainedCpuText(e: SustainedCpuEntry, nowMs: number): string {
  const since =
    e.openedAt === null
      ? "alert opened at an unknown time"
      : `alert open since ${clockTime(e.openedAt, nowMs)}`;
  const confirmed =
    e.confirmedAt === null
      ? ""
      : `, last confirmed by coord at ${clockTime(e.confirmedAt, nowMs)}`;
  return `${measured(e, nowMs)}, ${since}${confirmed} · ${HANDLING_TEXT[e.handling]}`;
}
