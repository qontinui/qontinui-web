/**
 * `sessionConsoleStatus` — the pure half of the consolidated sessions console.
 *
 * Plan `2026-08-26-sessions-console-consolidation.md` Phase 1, D1/D2.
 *
 * The palette↔attention agreement (R3) is audited cross-surface in
 * `console/attention.test.ts` and is NOT re-asserted here. What is asserted
 * here is the thing that audit cannot see: that a missing join half comes back
 * as UNKNOWN and never as `false`, `0` or `"closed"`.
 */

import { describe, expect, it } from "vitest";

import type { BoundedReadMeta } from "@/components/admin/coord/cursorPager";
import {
  SESSION_ATTENTION_BY_KIND,
  SESSION_GROUPS,
  agentOnlyStat,
  agentSessionId,
  ceilingDisclosure,
  countBasis,
  isSessionFinished,
  compareSessionRows,
  deriveSessionStatus,
  deriveSessionsHealth,
  fleetCount,
  halfExtent,
  halfMayBeIncomplete,
  hasAgentHalf,
  hasLifecycleHalf,
  isCapped,
  linkedCount,
  lifecycleOnlyCount,
  lastHeartbeatAt,
  rowClassExplanation,
  rowTimestamp,
  sessionGroup,
  isPlainTerminal,
  sessionsCeiling,
  type ConsolidatedSessionRow,
} from "./sessionConsoleStatus";

/** A fixed clock, so the heartbeat bands are deterministic. */
const NOW = Date.parse("2026-08-26T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function linked(
  over: Partial<ConsolidatedSessionRow> = {}
): ConsolidatedSessionRow {
  return {
    id: "s-linked",
    device_id: "dev-a",
    row_class: "linked",
    session_kind: "terminal_claude",
    state: "active",
    started_at: ago(600_000),
    last_heartbeat_at: ago(5_000),
    provider: "claude",
    agent_session: { id: "agent-1", status: "live", last_seen: ago(5_000) },
    ...over,
  };
}

function lifecycleOnly(
  over: Partial<ConsolidatedSessionRow> = {}
): ConsolidatedSessionRow {
  return {
    id: "s-shell",
    device_id: "dev-a",
    row_class: "lifecycle_only",
    session_kind: "terminal_shell",
    state: "active",
    started_at: ago(600_000),
    last_heartbeat_at: ago(5_000),
    agent_session: null,
    ...over,
  };
}

function agentOnly(
  over: Partial<ConsolidatedSessionRow> = {}
): ConsolidatedSessionRow {
  // NOTE the shape: the lifecycle keys are ABSENT, not null — that is what the
  // backend emits, because there is no `coord.sessions` row to have written
  // one. Anything reading them must not turn absence into a value.
  return {
    id: "agent-2",
    device_id: "dev-b",
    row_class: "agent_only",
    agent_session: { id: "agent-2", status: "live", last_seen: ago(20_000) },
    ...over,
  };
}

function unresolved(
  over: Partial<ConsolidatedSessionRow> = {}
): ConsolidatedSessionRow {
  return {
    id: "s-unknown",
    device_id: "dev-a",
    row_class: null,
    session_kind: "terminal_claude",
    state: "active",
    last_heartbeat_at: ago(5_000),
    agent_session: null,
    ...over,
  };
}

// ---------------------------------------------------------------------------
// D2 — absence is not zero
// ---------------------------------------------------------------------------

describe("D2 — a missing join half is UNKNOWN, never a value", () => {
  it("an agent_only row has no lifecycle half, and is not called ended for it", () => {
    expect(hasLifecycleHalf(agentOnly())).toBe(false);
    expect(deriveSessionStatus(agentOnly(), { now: NOW }).kind).toBe("working");
  });

  it("an agent_only row reports NO heartbeat — not 0, not false", () => {
    const beat = lastHeartbeatAt(agentOnly());
    expect(beat).toBeNull();
    expect(beat).not.toBe(0);
    expect(beat).not.toBe(false);
  });

  it("a lifecycle_only row reports NO agent half — and that is a POSITIVE claim", () => {
    // `claude_code_session_id IS NULL` means no `coord.agent_sessions` row CAN
    // exist. This is the one absence the surface is entitled to call an answer,
    // so it is `false` rather than `null` — and the copy says "not applicable",
    // never "no transcript".
    expect(hasAgentHalf(lifecycleOnly())).toBe(false);
    expect(agentSessionId(lifecycleOnly())).toBeNull();
  });

  it("an unresolved row (row_class null) reports UNKNOWN for BOTH halves", () => {
    const row = unresolved();
    expect(hasLifecycleHalf(row)).toBeNull();
    expect(hasAgentHalf(row)).toBeNull();
  });

  // Was pinned the other way round: 188 production rows read "unknown" while
  // coord served the state and a heartbeat of seconds ago on each of them. The
  // missing half is the AGENT's; the row's own state is not in doubt.
  it("an unresolved row still has the state and heartbeat coord served on it", () => {
    const row = unresolved();
    expect(lastHeartbeatAt(row)).toBe(ago(5_000));
    expect(deriveSessionStatus(row, { now: NOW }).kind).toBe("working");
    expect(
      deriveSessionStatus(unresolved({ state: "closed" }), { now: NOW }).kind
    ).toBe("ended");
  });

  it("an unresolved row coord served NO state on is unknown", () => {
    const status = deriveSessionStatus(unresolved({ state: undefined }), {
      now: NOW,
    });
    expect(status.kind).toBe("unknown");
    expect(status.attention).toBe("waiting");
  });

  it("an agent_only row with no coord status word is unknown, not closed", () => {
    const status = deriveSessionStatus(
      agentOnly({ agent_session: { id: "agent-2" } }),
      { now: NOW }
    );
    expect(status.kind).toBe("unknown");
    expect(status.label).not.toBe("ended");
  });
});

// ---------------------------------------------------------------------------
// The status ladder
// ---------------------------------------------------------------------------

describe("deriveSessionStatus", () => {
  const kindOf = (over: Partial<ConsolidatedSessionRow>) =>
    deriveSessionStatus(linked(over), { now: NOW }).kind;

  it("an active session heard from recently is working", () => {
    const s = deriveSessionStatus(linked(), { now: NOW });
    expect(s.kind).toBe("working");
    expect(s.attention).toBe("none");
  });

  it("a session with no heartbeat yet is judged by when it started", () => {
    const silent = { last_heartbeat_at: null, agent_session: null };
    expect(kindOf({ ...silent, started_at: ago(30_000) })).toBe("working");
    expect(kindOf({ ...silent, started_at: ago(600_000) })).toBe("quiet");
  });

  // The runner reports every 60 s and coord calls a session stale at 600 s.
  // The old limits (45 s, 180 s) called healthy sessions late.
  it("is quiet from coord's own 10 minutes on, and not before", () => {
    expect(kindOf({ last_heartbeat_at: ago(60_000) })).toBe("working");
    expect(kindOf({ last_heartbeat_at: ago(599_000) })).toBe("working");
    expect(kindOf({ last_heartbeat_at: ago(600_000) })).toBe("quiet");
    expect(kindOf({ state: "stale" })).toBe("quiet");
    expect(SESSION_ATTENTION_BY_KIND.quiet).toBe("waiting");
  });

  it("is red exactly where a person must act: a conflict to settle, or a question", () => {
    for (const over of [
      { state: "pending_resolution" },
      { session_status: "waiting_human" },
    ]) {
      const s = deriveSessionStatus(linked(over), { now: NOW });
      expect(s.kind).toBe("needs-you");
      expect(s.attention).toBe("author");
      expect(s.reason).toBeTruthy();
    }
    expect(
      Object.entries(SESSION_ATTENTION_BY_KIND)
        .filter(([, attention]) => attention === "author")
        .map(([kind]) => kind)
    ).toEqual(["needs-you"]);
  });

  it("a question still waits when its session went silent, but not once it ended", () => {
    const asked = { session_status: "waiting_human" };
    expect(kindOf({ ...asked, state: "stale" })).toBe("needs-you");
    expect(kindOf({ ...asked, last_heartbeat_at: ago(3_600_000) })).toBe(
      "needs-you"
    );
    expect(kindOf({ ...asked, state: "closed" })).toBe("ended");
  });

  it("blocked and stuck are the session's own report, and a silent one is quiet", () => {
    expect(kindOf({ session_status: "blocked" })).toBe("stuck");
    expect(kindOf({ session_status: "stalled" })).toBe("stuck");
    expect(kindOf({ session_status: "blocked", state: "stale" })).toBe("quiet");
  });

  it("a session coord expects is not started — not unknown", () => {
    expect(kindOf({ state: "expected", last_heartbeat_at: null })).toBe(
      "not-started"
    );
  });

  it("an ended session says so when it never said it was finished", () => {
    const ended = (over: Partial<ConsolidatedSessionRow> = {}) =>
      deriveSessionStatus(linked({ state: "closed", ...over }), { now: NOW });
    expect(ended().reason).toBe("did not say it was finished");
    expect(ended({ session_status: "finished" }).reason).toBeUndefined();
    // An agent-only row carries no work report at all: not known, and not
    // counted among those that stopped unfinished.
    const agentEnded = agentOnly({
      agent_session: { id: "agent-2", status: "closed" },
    });
    expect(deriveSessionStatus(agentEnded, { now: NOW }).reason).toBe(
      "not known whether it finished"
    );
    expect(sessionGroup(agentEnded, { now: NOW })).toBe("ended");
  });

  it("a session state this console does not know floors at unknown, never calm", () => {
    const s = deriveSessionStatus(linked({ state: "teleporting" }), {
      now: NOW,
    });
    expect(s.kind).toBe("unknown");
    expect(s.attention).toBe("waiting");
  });

  it("an unparseable heartbeat is unknown, not a duration", () => {
    const s = deriveSessionStatus(linked({ last_heartbeat_at: "not-a-date" }), {
      now: NOW,
    });
    expect(s.kind).toBe("unknown");
  });
});

// ---------------------------------------------------------------------------
// The WORK axis — `session_status`, terminal word `finished`
//
// Plan `2026-09-01-session-finished-marker-and-unfinished-resume` Phase 4.
// ---------------------------------------------------------------------------

describe("isSessionFinished", () => {
  it("is true for coord's canonical terminal word", () => {
    expect(isSessionFinished(linked({ session_status: "finished" }))).toBe(
      true
    );
  });

  it("accepts the legacy `done` alias coord still parses", () => {
    // coord's `SessionStatus::parse` maps `"done"` → `Finished` and
    // `as_str` never emits it, so this arm only ever fires on a legacy row
    // that coord re-serves verbatim. Cheap to accept; a silent un-finish to
    // miss.
    expect(isSessionFinished(linked({ session_status: "done" }))).toBe(true);
  });

  it("is false for every NON-terminal work word", () => {
    for (const word of ["working", "blocked", "stalled", "waiting_human"]) {
      expect(isSessionFinished(linked({ session_status: word }))).toBe(false);
    }
  });

  // THE case this predicate exists for.
  it("an ABSENT session_status is not finished — and that is UNKNOWN rendered safely", () => {
    const row = linked();
    // The key is absent, not null — exactly what coord's
    // `skip_serializing_if = "Option::is_none"` puts on the wire for a session
    // that has never reported.
    expect("session_status" in row).toBe(false);
    expect(isSessionFinished(row)).toBe(false);
    // Nothing on screen claims it is finished, and nothing claims a live one
    // is unfinished.
    expect(deriveSessionStatus(row, { now: NOW }).kind).toBe("working");
  });

  it("an explicit null reads IDENTICALLY to an absent key", () => {
    expect(isSessionFinished(linked({ session_status: null }))).toBe(false);
  });

  it("a work word this build has never seen is not finished", () => {
    // Fail-open on the WORK axis specifically: an unrecognised word must not
    // be promoted to the terminal one, or a vocabulary extension silently
    // hides live rows.
    expect(isSessionFinished(linked({ session_status: "teleporting" }))).toBe(
      false
    );
  });

  it("a finished session is finished whether it is heard from or not, until it ends", () => {
    const done = { session_status: "finished" };
    const kind = (over: Partial<ConsolidatedSessionRow>) =>
      deriveSessionStatus(linked({ ...done, ...over }), { now: NOW }).kind;
    expect(kind({ state: "active" })).toBe("finished");
    expect(kind({ state: "stale" })).toBe("finished");
    expect(kind({ state: "closed" })).toBe("ended");
  });
});

// ---------------------------------------------------------------------------
// The groups: one tab per row
// ---------------------------------------------------------------------------

describe("sessionGroup", () => {
  const group = (row: ConsolidatedSessionRow) =>
    sessionGroup(row, { now: NOW });

  it("puts quiet and ended-unfinished sessions together as stopped", () => {
    expect(group(linked({ state: "stale" }))).toBe("stopped");
    expect(group(linked({ state: "closed" }))).toBe("stopped");
    expect(group(linked({ state: "closed", session_status: "finished" }))).toBe(
      "ended"
    );
  });

  it("keeps plain terminals out of working and stopped", () => {
    expect(isPlainTerminal(lifecycleOnly())).toBe(true);
    for (const state of ["active", "stale", "closed"]) {
      expect(group(lifecycleOnly({ state }))).toBe("terminals");
    }
  });

  it("a terminal is not plain when an agent may be in it", () => {
    // It names an agent session, whether or not that record was found.
    expect(
      isPlainTerminal(
        unresolved({
          session_kind: "terminal_shell",
          claude_code_session_id: "agent-9",
        })
      )
    ).toBe(false);
    // It reported work, so there is some.
    expect(isPlainTerminal(lifecycleOnly({ session_status: "blocked" }))).toBe(
      false
    );
    // A dispatched session that no computer has started yet.
    expect(group(lifecycleOnly({ state: "expected" }))).toBe("not-started");
  });

  it("a terminal stays plain when the agent read failed and no row has a class", () => {
    for (const state of ["active", "closed"]) {
      expect(group(lifecycleOnly({ row_class: null, state }))).toBe(
        "terminals"
      );
    }
  });

  it("a terminal that stopped on a conflict still needs you", () => {
    expect(group(lifecycleOnly({ state: "pending_resolution" }))).toBe(
      "needs-you"
    );
  });

  it("every group is a place in the list's order", () => {
    expect(new Set(SESSION_GROUPS).size).toBe(SESSION_GROUPS.length);
    expect(SESSION_GROUPS).toContain(group(unresolved({ state: undefined })));
  });
});

// ---------------------------------------------------------------------------
// Ordering (by group, then recency)
// ---------------------------------------------------------------------------

describe("compareSessionRows", () => {
  const order = (rows: ConsolidatedSessionRow[]) =>
    [...rows]
      .sort((a, b) => compareSessionRows(a, b, { now: NOW }))
      .map((r) => r.id);

  it("sorts by group first, then a stopped session by its last report", () => {
    expect(
      order([
        linked({ id: "old", state: "stale", last_heartbeat_at: ago(90_000) }),
        linked({ id: "new", state: "stale", last_heartbeat_at: ago(70_000) }),
        linked({ id: "loud", state: "pending_resolution" }),
      ])
    ).toEqual(["loud", "new", "old"]);
  });

  it.each([
    ["working", {}, ["b", "a"]],
    ["stuck", { session_status: "blocked" }, ["b", "a"]],
    ["finished", { session_status: "finished" }, ["b", "a"]],
    ["needs-you", { session_status: "waiting_human" }, ["a", "b"]],
  ] as const)(
    "open %s sessions keep their places when they report",
    (_group, over, expected) => {
      const rows = (a: number, b: number) => [
        linked({
          id: "a",
          started_at: ago(900_000),
          last_heartbeat_at: ago(a),
          ...over,
        }),
        linked({
          id: "b",
          started_at: ago(300_000),
          last_heartbeat_at: ago(b),
          ...over,
        }),
      ];
      expect(order(rows(1_000, 50_000))).toEqual(expected);
      expect(order(rows(50_000, 1_000))).toEqual(expected);
    }
  );

  it("a working session comes before one that stopped, and the one that asked and started first leads", () => {
    const rows = [
      linked({ id: "ended", state: "closed", session_status: "finished" }),
      linked({ id: "stopped", state: "stale" }),
      linked({ id: "working" }),
      linked({ id: "stuck", session_status: "blocked" }),
      linked({ id: "a-started-later", session_status: "waiting_human" }),
      linked({
        id: "started-long-ago",
        session_status: "waiting_human",
        started_at: ago(86_400_000),
        last_heartbeat_at: ago(3_600_000),
      }),
    ];
    expect(
      rows
        .sort((a, b) => compareSessionRows(a, b, { now: NOW }))
        .map((r) => r.id)
    ).toEqual([
      "started-long-ago",
      "a-started-later",
      "stuck",
      "working",
      "stopped",
      "ended",
    ]);
  });

  it("a row with no timestamp sorts LAST in its group, not first", () => {
    const gone = (id: string, last_seen?: string) =>
      agentOnly({ id, agent_session: { id, status: "stale", last_seen } });
    expect(rowTimestamp(gone("timeless"))).toBeNull();
    expect(order([gone("timeless"), gone("timed", ago(20_000))])).toEqual([
      "timed",
      "timeless",
    ]);
  });
});

// ---------------------------------------------------------------------------
// R1 — the opening verdict
// ---------------------------------------------------------------------------

describe("deriveSessionsHealth", () => {
  const over = (
    rows: ConsolidatedSessionRow[],
    opts: Partial<Parameters<typeof deriveSessionsHealth>[1]> = {}
  ) =>
    deriveSessionsHealth(rows, {
      readUnknown: false,
      loaded: true,
      options: { now: NOW },
      ...opts,
    });

  it("a read that failed is unknown, never an empty list", () => {
    const h = over([], { readUnknown: true, loaded: false });
    expect(h.level).toBe("amber");
    expect(h.headline).toBe("Sessions could not be read");
    expect(h.detail).toBe("This does not mean there are none.");
  });

  it("before the first answer it says it is reading, and counts nothing", () => {
    const h = over([], { loaded: false });
    expect(h.headline).toBe("Reading sessions…");
    expect(`${h.headline}${h.detail}`).not.toMatch(/\d|No session/);
  });

  it("counts who needs a person, in red", () => {
    const h = over([
      linked({ state: "pending_resolution" }),
      linked({ id: "s-2", session_status: "waiting_human" }),
      linked({ id: "s-3" }),
    ]);
    expect(h.level).toBe("red");
    expect(h.headline).toBe("2 sessions need you");
    expect(h.detail).toBe("1 working on 1 computer");
    expect(over([linked({ state: "pending_resolution" })]).headline).toBe(
      "1 session needs you"
    );
  });

  it("names the stuck ones, in amber", () => {
    const h = over([
      linked({ session_status: "blocked" }),
      linked({ id: "b" }),
    ]);
    expect(h.level).toBe("amber");
    expect(h.headline).toBe("No session in this list needs you");
    expect(h.detail).toBe("1 stuck · 1 working on 1 computer");
  });

  it("is neutral with nothing to act on — never a green all-clear", () => {
    const h = over([linked(), agentOnly(), lifecycleOnly()]);
    expect(h.level).toBe("neutral");
    // "in this list": the rows nobody read are not vouched for.
    expect(h.headline).toBe("No session in this list needs you");
    // The plain terminal is not counted as working.
    expect(h.detail).toBe("2 working on 2 computers");
    expect(over([linked({ state: "stale" })]).detail).toBe("none working");
  });

  it("names the search or the computer it answers for", () => {
    expect(over([], { referent: { query: "zzz" } }).headline).toBe(
      "No sessions matching “zzz”"
    );
    expect(over([linked()], { referent: { machine: "alpha" } }).headline).toBe(
      "No session on alpha needs you"
    );
    expect(
      over([linked({ state: "pending_resolution" })], {
        referent: { query: "out", machine: "alpha" },
      }).headline
    ).toBe("1 session matching “out” on alpha needs you");
    expect(over([]).headline).toBe("No sessions");
  });

  it("over a capped read an empty answer claims no more than the rows read", () => {
    const capped = ceilingOf({ lifecycle: bound(500, "unknown") });
    expect(
      over([], { ceiling: capped, referent: { query: "old" } }).headline
    ).toBe("No sessions matching “old” among those read");
    expect(
      over([linked()], { ceiling: capped, referent: { query: "old" } }).headline
    ).toBe("No session matching “old” needs you among those read");
    expect(over([], { ceiling: capped }).headline).toBe(
      "No sessions among those read"
    );
  });

  it("says when part of the list could not be read", () => {
    for (const ceiling of [
      sessionsCeiling({ agent_half: { read: "failed", detail: "502" } }),
      ceilingOf({ lifecycle: bound(0, "unknown") }),
    ]) {
      const h = over([linked()], { ceiling });
      expect(h.level).toBe("amber");
      expect(h.detail).toContain("part of the list could not be read");
    }
    // A list that is merely at its limit says so under the rows instead: that
    // is every day on a large fleet, and an everyday amber means nothing.
    expect(
      over([linked()], {
        ceiling: ceilingOf({ lifecycle: bound(500, "unknown") }),
      }).level
    ).toBe("neutral");
  });
});

// ---------------------------------------------------------------------------
// U4 — the two 500-row ceilings
// ---------------------------------------------------------------------------

/**
 * The backend's envelope for a half, as `bounded_read.complete` / `unknown`
 * serve it. `unknown` below 500 is the route's third arm — a coord body with
 * no `sessions` list (`unknown(0, 500)`); at or past 500 it is a FULL page.
 */
function bound(shown: number, kind: "complete" | "unknown"): BoundedReadMeta {
  return {
    available: true,
    bound_kind: kind,
    count: shown,
    enumerate_via: null,
    filter_narrowed: null,
    limit: 500,
    next_cursor: null,
    shown,
    total: null,
    truncated: kind === "complete" ? false : null,
  };
}

/** The ceilings a consolidated response whose halves carry these bounds reads as. */
function ceilingOf(halves: {
  lifecycle?: BoundedReadMeta;
  agent?: BoundedReadMeta;
}) {
  return sessionsCeiling({
    lifecycle_half: halves.lifecycle
      ? { read: "ok", bound: halves.lifecycle }
      : undefined,
    agent_half: halves.agent
      ? { read: "ok", bound: halves.agent }
      : { read: "ok" },
  });
}

describe("the 500-row ceilings", () => {
  it("a half is open exactly while its bound does not prove the page is everything", () => {
    expect(halfMayBeIncomplete(bound(500, "unknown"))).toBe(true);
    expect(halfMayBeIncomplete(bound(0, "unknown"))).toBe(true);
    expect(halfMayBeIncomplete(bound(3, "complete"))).toBe(false);
    // An older backend reports no bound — read as complete (deploy skew only).
    expect(halfMayBeIncomplete(undefined)).toBe(false);
  });

  it("tells a FULL half from one whose size is unknown", () => {
    expect(halfExtent(bound(500, "unknown"))).toEqual({
      kind: "capped",
      shown: 500,
    });
    expect(halfExtent(bound(600, "unknown"))).toEqual({
      kind: "capped",
      shown: 600,
    });
    // Not complete, and not a full page either: nothing countable came back.
    expect(halfExtent(bound(0, "unknown"))).toEqual({ kind: "unknown" });
    expect(halfExtent(bound(31, "complete"))).toEqual({ kind: "complete" });
    expect(halfExtent(undefined)).toEqual({ kind: "unreported" });
  });

  it("names only the halves that reached a ceiling, each by its own ordering", () => {
    const both = sessionsCeiling({
      lifecycle_half: { read: "ok", bound: bound(500, "unknown") },
      agent_half: { read: "ok", bound: bound(500, "unknown") },
    });
    expect(ceilingDisclosure(both)).toBe(
      "This list holds the 500 sessions started last and the 500 agents seen last. Older ones may be missing; a search finds some of them."
    );
    const agentOnlyCapped = sessionsCeiling({
      lifecycle_half: { read: "ok", bound: bound(31, "complete") },
      agent_half: { read: "ok", bound: bound(500, "unknown") },
    });
    expect(isCapped(agentOnlyCapped)).toBe(true);
    expect(ceilingDisclosure(agentOnlyCapped)).toBe(
      "This list holds the 500 agents seen last. Older ones may be missing; a search finds some of them."
    );
  });

  it("names a full half by the rows it SERVED, not by the limit it asked for", () => {
    expect(
      ceilingDisclosure(ceilingOf({ lifecycle: bound(600, "unknown") }))
    ).toBe(
      "This list holds the 600 sessions started last. Older ones may be missing; a search finds some of them."
    );
  });

  it("a half that answered with nothing countable is of unknown size — never 'the 500 …'", () => {
    const unsized =
      "How many sessions there are is not known: part of the answer could not be counted.";
    expect(
      ceilingDisclosure(
        ceilingOf({
          lifecycle: bound(0, "unknown"),
          agent: bound(3, "complete"),
        })
      )
    ).toBe(unsized);
    expect(
      ceilingDisclosure(
        ceilingOf({
          lifecycle: bound(500, "unknown"),
          agent: bound(0, "unknown"),
        })
      )
    ).toBe(
      `This list holds the 500 sessions started last. Older ones may be missing; a search finds some of them. ${unsized}`
    );
  });

  it("says nothing for complete halves, a failed agent half, or an older backend", () => {
    expect(
      ceilingDisclosure(
        sessionsCeiling({
          lifecycle_half: { read: "ok", bound: bound(31, "complete") },
          agent_half: { read: "ok", bound: bound(12, "complete") },
        })
      )
    ).toBeNull();
    expect(
      ceilingDisclosure(
        sessionsCeiling({
          lifecycle_half: { read: "ok", bound: bound(31, "complete") },
          agent_half: { read: "failed", detail: "502: coord is not reachable" },
        })
      )
    ).toBeNull();
    expect(
      ceilingDisclosure(sessionsCeiling({ agent_half: { read: "ok" } }))
    ).toBeNull();
  });

  it("claims no more than was read about a missing half, and is silent when none is", () => {
    const only = "Only the agent's record of this session";
    // Past a limit, or over a half of unknown size, its twin may be unread.
    for (const lifecycle of [
      halfExtent(bound(500, "unknown")),
      halfExtent(bound(0, "unknown")),
    ]) {
      expect(rowClassExplanation(agentOnly(), { lifecycle })).toContain(
        `${only} was found in the sessions read`
      );
    }
    for (const lifecycle of [
      halfExtent(bound(31, "complete")),
      halfExtent(undefined),
      undefined,
    ]) {
      expect(rowClassExplanation(agentOnly(), { lifecycle })).toContain(
        `${only} exists`
      );
    }
    expect(rowClassExplanation(unresolved())).toContain("account is not known");
    expect(rowClassExplanation(lifecycleOnly())).toContain("No agent ran");
    expect(rowClassExplanation(linked())).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// One numeric spelling per reading, and the agent-only set difference
// ---------------------------------------------------------------------------

describe("fleet counts", () => {
  it("are exact, a floor, or unstated — one spelling each", () => {
    expect(fleetCount(31, "exact").value).toBe(31);
    expect(fleetCount(0, "exact").value).toBe(0);
    expect(fleetCount(31, "floor").value).toBe("≥31");
    expect(fleetCount(31, "unknown").value).toBeNull();
    expect(fleetCount(0, "unknown").value).toBeNull();
    // An exact count needs no sentence beside it; a slot keeps its own.
    expect(fleetCount(31, "exact").title).toBeUndefined();
    expect(fleetCount(31, "exact", { title: "own" }).title).toBe("own");
  });

  it("a floor of zero is never ≥0 nor 'of those read': words where there is room, a bare 0 in a compact slot — titled either way", () => {
    const roomy = fleetCount(0, "floor");
    expect(roomy.value).toBe("0 among rows read");
    expect(roomy.title).toContain("counts only the rows read");
    // A tab's monospace count slot has no room for words.
    const compact = fleetCount(0, "floor", { compact: true });
    expect(compact.value).toBe(0);
    expect(compact.title).toContain("counts only the rows read");
    // A slot's own sentence is kept, the floor's added to it.
    const own = fleetCount(0, "floor", { title: "own sentence" });
    expect(own.title).toMatch(/^own sentence — /);
    expect(own.title).toContain("counts only the rows read");
    // Every floor says it is one in its title, not only the zero.
    expect(fleetCount(31, "floor").title).toContain(
      "counts only the rows read"
    );
  });

  it("read the basis off both halves: an unknown size outranks a ceiling", () => {
    expect(countBasis(ceilingOf({}))).toBe("exact");
    expect(
      countBasis(
        ceilingOf({
          lifecycle: bound(31, "complete"),
          agent: bound(12, "complete"),
        })
      )
    ).toBe("exact");
    expect(countBasis(ceilingOf({ agent: bound(500, "unknown") }))).toBe(
      "floor"
    );
    expect(
      countBasis(
        ceilingOf({
          lifecycle: bound(500, "unknown"),
          agent: bound(0, "unknown"),
        })
      )
    ).toBe("unknown");
  });
});

describe("the agent-only stat follows the direction of its set difference", () => {
  // `agent_only` = agent rows read, less those a lifecycle row READ bridges.
  const COMPLETE = bound(31, "complete");
  const FULL = bound(500, "unknown");
  const stat = (
    n: number,
    halves: { lifecycle?: BoundedReadMeta; agent?: BoundedReadMeta }
  ) => agentOnlyStat(n, ceilingOf(halves));

  it("is exact while both halves are complete — or reported no bound", () => {
    expect(stat(3, { lifecycle: COMPLETE, agent: COMPLETE }).value).toBe(3);
    expect(stat(3, {}).value).toBe(3);
  });

  it("is a FLOOR when only the agent half stopped: unread agent sessions may be unmatched too", () => {
    const s = stat(3, { lifecycle: COMPLETE, agent: FULL });
    expect(s.value).toBe("≥3");
    expect(s.title).toContain("at least");
    const zero = stat(0, { lifecycle: COMPLETE, agent: FULL });
    expect(zero.value).toBe("0 among rows read");
    expect(zero.title).toContain("counts only the rows read");
  });

  it("is a CEILING when only the lifecycle half stopped: a row's twin may lie past it", () => {
    const s = stat(3, { lifecycle: FULL, agent: COMPLETE });
    expect(s.value).toBe("≤3");
    expect(s.title).toContain("at most");
    expect(s.title).toContain(
      "no coord.sessions row among the 500 most recently started that coord served"
    );
    // At most none is none: every agent session was read and each matched.
    expect(stat(0, { lifecycle: FULL, agent: COMPLETE }).value).toBe(0);
  });

  it("is neither when both stopped — the count of rows read that went unmatched, never ≥", () => {
    const s = stat(3, { lifecycle: FULL, agent: FULL });
    expect(s.value).toBe("3 unmatched among rows read");
    expect(String(s.value)).not.toMatch(/[≥≤]/);
    expect(s.title).toContain("neither a floor nor a ceiling");
  });

  it("is unstated while either half's size is unknown", () => {
    expect(
      stat(3, { lifecycle: bound(0, "unknown"), agent: COMPLETE }).value
    ).toBeNull();
    expect(
      stat(3, { lifecycle: COMPLETE, agent: bound(0, "unknown") }).value
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// A FAILED agent read is its own extent — never a complete one
// ---------------------------------------------------------------------------

describe("a FAILED agent read", () => {
  const FAILED = { read: "failed", detail: "502: coord is not reachable" };
  const withFailedAgent = (lifecycle: BoundedReadMeta) =>
    sessionsCeiling({
      lifecycle_half: { read: "ok", bound: lifecycle },
      agent_half: FAILED,
    });
  const DID_NOT_ANSWER = "the agent half did not answer — unknown, not zero";

  it("is its own extent — not an older backend's silence, which reads as complete", () => {
    expect(withFailedAgent(bound(3, "complete")).agent).toEqual({
      kind: "failed",
    });
    // An ANSWERED agent half with no bound is still the older backend.
    expect(sessionsCeiling({ agent_half: { read: "ok" } }).agent).toEqual({
      kind: "unreported",
    });
  });

  it("makes the fleet counts floors: sessions only the agent half holds were not read", () => {
    expect(countBasis(withFailedAgent(bound(3, "complete")))).toBe("floor");
    // A half of unknown size still outranks it.
    expect(countBasis(withFailedAgent(bound(0, "unknown")))).toBe("unknown");
  });

  it("leaves agent-only unknown beside a FULL lifecycle half — never 'every agent session was read'", () => {
    const s = agentOnlyStat(0, withFailedAgent(bound(500, "unknown")));
    expect(s.value).toBeNull();
    expect(s.title).toBe(DID_NOT_ANSWER);
    expect(agentOnlyStat(0, withFailedAgent(bound(3, "complete")))).toEqual({
      value: null,
      title: DID_NOT_ANSWER,
    });
  });

  it("leaves the join-class counts unknown: the route withholds every row's class", () => {
    for (const lifecycle of [bound(500, "unknown"), bound(3, "complete")]) {
      expect(linkedCount(0, withFailedAgent(lifecycle), "own", 0)).toEqual({
        value: null,
        title: DID_NOT_ANSWER,
      });
    }
    // While the agent half answered, a join class is a fleet count.
    expect(linkedCount(4, ceilingOf({}), "own", 0)).toEqual({
      value: 4,
      title: "own",
    });
  });

  it("states linked exactly unless a row could hide past a ceiling", () => {
    const lifecycleComplete = bound(31, "complete");
    const full = bound(500, "unknown");
    // Lifecycle complete, agent full, nothing unresolved: a bridged row whose
    // agent twin lay past the agent ceiling would read unresolved, and none
    // does, so the count is exact.
    expect(
      linkedCount(
        1,
        ceilingOf({ lifecycle: lifecycleComplete, agent: full }),
        "own",
        0
      )
    ).toEqual({ value: 1, title: "own" });
    // …but with rows unresolved, some may be linked past the agent ceiling.
    expect(
      linkedCount(
        1,
        ceilingOf({ lifecycle: lifecycleComplete, agent: full }),
        "own",
        2
      ).value
    ).toBe("≥1");
    // A full lifecycle half: bridged sessions may lie past its ceiling.
    expect(
      linkedCount(
        1,
        ceilingOf({ lifecycle: full, agent: bound(3, "complete") }),
        "own",
        0
      ).value
    ).toBe("≥1");
    // A half of unknown size establishes nothing.
    expect(
      linkedCount(
        1,
        ceilingOf({
          lifecycle: bound(0, "unknown"),
          agent: bound(3, "complete"),
        }),
        "own",
        0
      ).value
    ).toBeNull();
  });

  it("floors linked on any unresolved row — its twin may have been filtered out, not only cut off", () => {
    const bothComplete = ceilingOf({
      lifecycle: bound(31, "complete"),
      agent: bound(3, "complete"),
    });
    expect(linkedCount(1, bothComplete, "own", 1).value).toBe("≥1");
    expect(linkedCount(1, bothComplete, "own", 0)).toEqual({
      value: 1,
      title: "own",
    });
  });

  it("bases lifecycle-only on the lifecycle half alone: a full AGENT half does not make it a floor", () => {
    const meaning = "own";
    // Lifecycle complete, agent full: shells are read off the lifecycle half,
    // every lifecycle row was read, so the count is exact.
    expect(
      lifecycleOnlyCount(
        2,
        ceilingOf({
          lifecycle: bound(31, "complete"),
          agent: bound(500, "unknown"),
        }),
        meaning
      )
    ).toEqual({ value: 2, title: meaning });
    // Lifecycle full: a floor, whatever the agent half did.
    expect(
      lifecycleOnlyCount(
        2,
        ceilingOf({
          lifecycle: bound(500, "unknown"),
          agent: bound(3, "complete"),
        }),
        meaning
      ).value
    ).toBe("≥2");
    // Lifecycle of unknown size: nothing established.
    expect(
      lifecycleOnlyCount(
        0,
        ceilingOf({
          lifecycle: bound(0, "unknown"),
          agent: bound(3, "complete"),
        }),
        meaning
      ).value
    ).toBeNull();
    // A failed agent read withholds every row's class, shells included.
    expect(
      lifecycleOnlyCount(0, withFailedAgent(bound(31, "complete")), meaning)
    ).toEqual({ value: null, title: DID_NOT_ANSWER });
  });
});
