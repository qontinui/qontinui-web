/**
 * The full-pool state on the machine card and the fleet strip (plan
 * `2026-12-29-devops-a-saturated-runner-database-pool-reads-ok-to-coord`
 * Phase 4): one combined database state, worst first, never `ok` beside a
 * full pool, and every way coord can fail to judge the pool in plain words.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FixedPresentationMode } from "@/components/presentation";
import { absoluteTime } from "@/components/console/time";
import {
  RUNNER_DATABASE_POOL_UNKNOWN_REASONS,
  type FleetHealthPayload,
  type RunnerDatabasePool,
  type RunnerDatabaseServed,
  type RunnerReportMeta,
  type RunnerReportsMeta,
} from "@/lib/api/operations/coordFleet";
import { RunnerReportsSection } from "./RunnerReportsSection";
import { POOL_EFFECT, POOL_RESPONSE } from "./runnerDatabasePool";
import {
  presentedUnknownReason,
  resolveRunnerDatabase,
  resolveRunnerReports,
  runnerDatabaseTallyBadge,
} from "./runnerReportStatus";

const NOW = Date.parse("2026-12-29T10:41:30Z");
const SINCE = "2026-12-29T05:00:00Z";
const ENDED_AT = "2026-12-29T08:10:00Z";

const ABSENT: RunnerReportMeta = {
  absent_reason: null,
  received_at: null,
  stale: null,
  dropped_entries: 0,
};

const META: RunnerReportsMeta = {
  wedge_incidents: ABSENT,
  capability: ABSENT,
  stale_after_secs: 900,
  runner_database: {
    ...ABSENT,
    received_at: "2026-12-29T10:41:07Z",
    stale: false,
  },
};

const POOL_OK: RunnerDatabasePool = {
  verdict: "ok",
  reason: null,
  since: null,
  for_ms: null,
  episode_events: null,
  last_episode: null,
  wait_timeouts: { events: 0, last_at: null },
};

const LAST_EPISODE = {
  since: "2026-12-29T05:00:00Z",
  for_ms: 11_400_000,
  events: 900,
  ended_at: ENDED_AT,
};

const SATURATED: RunnerDatabasePool = {
  verdict: "saturated",
  reason: null,
  since: SINCE,
  for_ms: 20_460_000,
  episode_events: 2_255_437,
  last_episode: LAST_EPISODE,
  wait_timeouts: { events: 2_255_437, last_at: "2026-12-29T10:38:41Z" },
};

const unknownPool = (
  reason: string | null,
  over: Partial<RunnerDatabasePool> = {}
): RunnerDatabasePool => ({ ...POOL_OK, verdict: "unknown", reason, ...over });

const db = (
  verdict: string,
  reason: string | null,
  pool?: RunnerDatabasePool | null
): RunnerDatabaseServed => ({
  verdict,
  reason,
  since: verdict === "degraded" ? SINCE : null,
  reading: null,
  ...(pool === undefined ? {} : { pool }),
});

function show(
  runner_database: RunnerDatabaseServed | null | undefined,
  { presenting = false, meta = META } = {}
) {
  return render(
    <FixedPresentationMode presenting={presenting}>
      <RunnerReportsSection
        nowMs={NOW}
        reports={resolveRunnerReports({
          runner_reports: meta,
          runner_database,
        })}
      />
    </FixedPresentationMode>
  );
}

const row = () => screen.getByTestId("devops-runner-database");
const t = (id: string) => screen.getByTestId(`devops-runner-database-${id}`);
const q = (id: string) => screen.queryByTestId(`devops-runner-database-${id}`);

/** The badge of a database that answers and a pool nothing measures. */
function expectUnmeasuredBadge() {
  expect(row()).toHaveAttribute(
    "data-runner-database-verdict",
    "pool_unmeasured"
  );
  expect(q("ok")).toBeNull();
  const badge = t("pool-unmeasured").querySelector("[data-status-kind]")!;
  expect(badge.textContent).toBe("database up, pool not measured");
  expect(badge).toHaveAttribute("data-status-kind", "pool_unmeasured");
  expect(badge.className).toContain("text-muted-foreground");
  expect(badge.className).not.toMatch(/amber|red/);
  expect(row().textContent).not.toMatch(/\bok\b/);
}

describe("the card — a full pool", () => {
  it("states it, its effect, the response, since when and the report's age, in that order", () => {
    show(db("ok", null, SATURATED));
    const block = t("pool-full");
    expect(block).toHaveAttribute("data-status-kind", "pool_saturated");
    expect(block).toHaveAttribute("data-attention", "waiting");
    expect(t("effect").textContent).toBe(
      "Its database calls wait 5 seconds and then fail. The database itself is up. What this does to the sessions on it is not measured."
    );
    expect(t("response").textContent).toBe(
      "A full pool does not stop it being sent new work. Coord warns the dev-ops agent once this lasts 10 minutes. Restarting the runner is not the fix."
    );
    expect(t("since").textContent).toBe(
      `Since ${absoluteTime(SINCE)}, for 5h 41m, 2,255,437 failed calls`
    );
    expect(t("age").textContent).toBe("reported 23s ago");
    expect(block.textContent).toBe(
      [
        "pool full",
        POOL_EFFECT,
        POOL_RESPONSE,
        t("since").textContent,
        "reported 23s ago",
      ].join("")
    );
  });

  it.each([
    ["ok", null],
    ["unknown", "runner_unobserved"],
    ["unknown", "since_in_future"],
    ["frozen", null],
  ])("beside a %s (%s) verdict it is the one state, never ok", (v, reason) => {
    show(db(v, reason, SATURATED));
    expect(row()).toHaveAttribute(
      "data-runner-database-verdict",
      "pool_saturated"
    );
    expect(q("ok")).toBeNull();
    expect(q("unknown")).toBeNull();
    expect(row().textContent).not.toMatch(/\bok\b/);
    // The live episode is what it says, not the one before it.
    expect(q("pool-ended")).toBeNull();
  });

  it("is present from the onset, and below the sustain says it is too short to alert", () => {
    show(db("ok", null, { ...SATURATED, for_ms: 599_999 }));
    expect(t("response").textContent).toBe(
      `${POOL_RESPONSE} This episode is not yet long enough to raise an alert.`
    );
  });

  it("at the sustain it no longer says so", () => {
    show(db("ok", null, { ...SATURATED, for_ms: 600_000 }));
    expect(t("response").textContent).toBe(POOL_RESPONSE);
  });

  it("takes the duration from for_ms, never from the runner's wall clock", () => {
    show(db("ok", null, { ...SATURATED, since: "2027-06-01T00:00:00Z" }));
    expect(t("since")).toHaveTextContent("for 5h 41m");
  });

  it("says what it was not told instead of printing a zero", () => {
    show(
      db("ok", null, {
        ...SATURATED,
        since: null,
        for_ms: null,
        episode_events: null,
      })
    );
    expect(t("since").textContent).toBe(
      "Since an unknown time, for an unknown time, an unknown number of failed calls"
    );
    expect(t("response").textContent).toBe(POOL_RESPONSE);
  });

  it("gives way to a worse database state", () => {
    show(db("degraded", "breaker_open", SATURATED));
    expect(t("degraded")).toHaveAttribute("data-status-kind", "breaker_open");
    expect(q("pool-full")).toBeNull();
  });
});

describe("the card — an ended episode", () => {
  it("says when it ended and how long it lasted, beside ok", () => {
    show(db("ok", null, { ...POOL_OK, last_episode: LAST_EPISODE }));
    expect(t("ok")).toHaveTextContent(/^ok$/);
    expect(t("pool-ended").textContent).toBe(
      `The pool was full earlier. Ended ${absoluteTime(ENDED_AT)}, lasted 3h 10m`
    );
    expect(t("age").textContent).toBe("reported 23s ago");
    expect(q("pool-note")).toBeNull();
  });

  it("an undated one says so", () => {
    show(
      db("ok", null, {
        ...POOL_OK,
        last_episode: { ...LAST_EPISODE, ended_at: null, for_ms: null },
      })
    );
    expect(t("pool-ended")).toHaveTextContent(
      "Ended at an unknown time, lasted an unknown time"
    );
  });

  it("none: nothing but ok and the report's age", () => {
    show(db("ok", null, POOL_OK));
    expect(row().textContent).toBe("Databaseokreported 23s ago");
  });
});

describe("the card — a pool coord could not judge", () => {
  it("not measured: a muted badge that is not ok, and one muted line with the raw count", () => {
    show(
      db(
        "ok",
        null,
        unknownPool("not_measured", {
          wait_timeouts: { events: 2_255_437, last_at: null },
        })
      )
    );
    expectUnmeasuredBadge();
    expect(t("pool-note").textContent).toBe(
      "this runner build does not measure a full pool — 2,255,437 failed calls since it started, cannot tell whether it is still happening"
    );
    expect(t("pool-note").className).toContain("text-muted-foreground");
    expect(t("pool-note").className).not.toContain("amber");
  });

  it.each([
    { events: 0, last_at: null },
    { events: null, last_at: null },
    null,
  ])(
    "not measured with no failed calls to report (%o) adds no count",
    (wait_timeouts) => {
      show(db("ok", null, unknownPool("not_measured", { wait_timeouts })));
      expect(t("pool-note").textContent).toBe(
        "this runner build does not measure a full pool"
      );
    }
  );

  const OWN_REASONS = RUNNER_DATABASE_POOL_UNKNOWN_REASONS.filter(
    (r) => r !== "not_measured"
  );

  it.each(OWN_REASONS)(
    "%s beside an ok database reads unknown in plain words, never ok",
    (reason) => {
      show(db("ok", null, unknownPool(reason)));
      expect(q("ok")).toBeNull();
      const words = presentedUnknownReason(reason);
      expect(words).not.toBe(presentedUnknownReason("no_such_reason"));
      expect(t("unknown").textContent).toBe(
        `unknown — cannot tell whether the pool is full: ${words} (${reason})`
      );
      expect(t("unknown").title).not.toContain("no reason this build knows");
      expect(q("pool-note")).toBeNull();
    }
  );

  it.each(OWN_REASONS.filter((r) => r !== "breaker_open"))(
    "%s named by both verdicts is printed once",
    (reason) => {
      show(db("unknown", reason, unknownPool(reason)));
      expect(
        row().textContent!.split(presentedUnknownReason(reason))
      ).toHaveLength(2);
      expect(q("pool-note")).toBeNull();
    }
  );

  it.each(["breaker_open", "boot_without_database"])(
    "an open breaker (%s) is not said again by the pool",
    (reason) => {
      show(db("degraded", reason, unknownPool("breaker_open")));
      expect(t("degraded")).toBeInTheDocument();
      expect(q("pool-note")).toBeNull();
    }
  );

  it("a cause of its own is added beside another unknown", () => {
    show(db("unknown", "since_in_future", unknownPool("breaker_open")));
    expect(t("unknown")).toHaveTextContent("(since_in_future)");
    expect(t("pool-note").textContent).toBe(
      "cannot tell whether the pool is full — the runner has stopped calling its database until it answers again (breaker_open)"
    );
  });

  it("a verdict this build has no label for, and a missing reason, are unknown", () => {
    show(db("ok", null, { ...POOL_OK, verdict: "brimming" }));
    expect(t("unknown")).toHaveTextContent(
      "coord served a pool verdict this build has no label for"
    );
    expect(
      resolveRunnerDatabase({
        runner_database: db("ok", null, unknownPool(null)),
      })
    ).toMatchObject({
      state: "unknown",
      reason: "coord named no reason for the pool",
    });
  });
});

describe("the card — a coord that serves no pool", () => {
  it.each([undefined, null])(
    "%s beside an ok database is said on the badge, never ok",
    (pool) => {
      show(db("ok", null, pool));
      expectUnmeasuredBadge();
      expect(t("pool-note").textContent).toBe(
        "coord does not report whether the pool is full yet"
      );
    }
  );

  it("beside an unknown that says nothing about the pool it is said too", () => {
    show(db("unknown", "runner_unobserved"));
    expect(t("pool-note")).toHaveAttribute("data-pool-note", "not_served");
  });

  it.each([
    ["a missing block", undefined],
    ["a null block", null],
    ["a report nothing was read from", db("unknown", "no_publisher")],
    ["a degraded database", db("degraded", "breaker_open")],
  ])("%s already says why", (_, block) => {
    show(block);
    expect(q("pool-note")).toBeNull();
    expect(q("ok")).toBeNull();
  });
});

describe("the card — the report's age", () => {
  it("is on a degraded card, and says when it is not known", () => {
    show(db("degraded", "breaker_open", unknownPool("breaker_open")));
    expect(t("age").textContent).toBe("reported 23s ago");
  });

  it("an undated report says so; an unknown with no report leaves it to the reason", () => {
    const meta = { ...META, runner_database: ABSENT };
    const { unmount } = show(db("ok", null, SATURATED), { meta });
    expect(t("age").textContent).toBe("report time unknown");
    unmount();
    show(db("unknown", "no_publisher", unknownPool("no_publisher")), { meta });
    expect(q("age")).toBeNull();
  });
});

describe("the card while presenting", () => {
  it.each([
    [
      "a full pool",
      db("ok", null, SATURATED),
      "Runner database: up, but all its connections are busy and calls are failing",
    ],
    [
      "not measured",
      db("ok", null, unknownPool("not_measured")),
      "Runner database: answering — this machine's runner version does not measure whether its database pool is full",
    ],
    [
      "not served",
      db("ok", null),
      "Runner database: answering — the coordination service does not report whether the database pool is full yet",
    ],
    [
      "measured and not full",
      db("ok", null, POOL_OK),
      "Runner database: working",
    ],
    [
      "unreadable",
      db("ok", null, unknownPool("malformed")),
      "Runner database: unknown — the machine sent this report in a form that could not be read",
    ],
  ])("%s, in words with no token", (_, block, words) => {
    show(block, { presenting: true });
    expect(t("presented").textContent).toBe(words);
    expect(words).not.toContain("_");
  });
});

describe("the strip", () => {
  const body = (
    by: FleetHealthPayload["by_runner_database"],
    pool: FleetHealthPayload["by_runner_database_pool"],
    blocks: RunnerDatabaseServed[] = []
  ): FleetHealthPayload => ({
    excluded: { unbound: 0, bound_to_other_tenant: 0 },
    excluded_error: null,
    devices: blocks.map((runner_database, i) => ({
      device_id: `d-${i}`,
      runner_database,
    })),
    by_runner_database: by,
    by_runner_database_pool: pool,
  });

  it("counts a full pool on its own, out of the ok coord counts it in", () => {
    const b = runnerDatabaseTallyBadge(
      body({ ok: 2, unknown: 1 }, { ok: 1, saturated: 2 }, [
        db("ok", null, SATURATED),
        db("ok", null, POOL_OK),
        db("unknown", "runner_unobserved", SATURATED),
      ]),
      null
    );
    expect(b.label).toBe(
      "runner database 0 degraded · 2 pool full · 0 unknown · 1 ok"
    );
    expect(b.tone).toBe("waiting");
    expect(b.title).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
  });

  it("counts a machine that does not measure its pool once, and not as ok", () => {
    const b = runnerDatabaseTallyBadge(
      body({ ok: 3, unknown: 1 }, { ok: 1, unknown: 3 }, [
        db("ok", null, unknownPool("not_measured")),
        db("ok", null, unknownPool("not_measured")),
        db("ok", null, POOL_OK),
        db("unknown", "no_publisher", unknownPool("no_publisher")),
      ]),
      null
    );
    expect(b.label).toBe(
      "runner database 0 degraded · 1 unknown · 1 ok · 2 not measured"
    );
  });

  it("an old build alone does not move the tone; a pool that could not be read does", () => {
    const old = [db("ok", null, unknownPool("not_measured"))];
    expect(
      runnerDatabaseTallyBadge(body({ ok: 1 }, { unknown: 1 }, old), null).tone
    ).toBe("muted");
    const bad = [db("ok", null, unknownPool("malformed"))];
    const b = runnerDatabaseTallyBadge(
      body({ ok: 1 }, { unknown: 1 }, bad),
      null
    );
    expect(b.label).toBe("runner database 0 degraded · 1 unknown · 0 ok");
    expect(b.tone).toBe("waiting");
  });

  it("a coord that serves no pool tally says so, and never that no pool is full", () => {
    const b = runnerDatabaseTallyBadge(body({ ok: 1 }, undefined), null);
    expect(b.label).toBe(
      "runner database 0 degraded · 0 unknown · 1 ok · pool not reported"
    );
    expect(b.title).toContain("does not report whether any pool is full");
  });

  it("with its rows, such a coord's machines are not counted as ok, as their cards say", () => {
    const b = runnerDatabaseTallyBadge(
      body({ ok: 2 }, undefined, [db("ok", null), db("ok", null)]),
      null
    );
    expect(b.label).toBe(
      "runner database 0 degraded · 0 unknown · 0 ok · 2 not measured · pool not reported"
    );
    expect(b.tone).toBe("muted");
  });

  it("counts full pools from the rows when there are any, so none is counted twice", () => {
    const b = runnerDatabaseTallyBadge(
      body({ ok: 2 }, { saturated: 2 }, [
        db("ok", null, SATURATED),
        db("ok", null, POOL_OK),
      ]),
      null
    );
    expect(b.label).toBe(
      "runner database 0 degraded · 1 pool full · 0 unknown · 1 ok"
    );
  });

  it("a null pool tally is a failed read: amber", () => {
    const b = runnerDatabaseTallyBadge(body({ ok: 1 }, null), null);
    expect(b.label).toBe(
      "runner database 0 degraded · 0 unknown · 1 ok · pool not read"
    );
    expect(b.tone).toBe("waiting");
  });

  it("a counted full pool, or a pool verdict newer than this build, is never calm without its row", () => {
    const full = runnerDatabaseTallyBadge(
      body({ ok: 1 }, { saturated: 1 }),
      null
    );
    // With no row to say which count it is in, the full pool is beside ok.
    expect(full.label).toBe(
      "runner database 0 degraded · 1 pool full · 0 unknown · 1 ok"
    );
    expect(full.tone).toBe("waiting");
    expect(
      runnerDatabaseTallyBadge(body({ ok: 1 }, { brimming: 1 }), null).tone
    ).toBe("waiting");
  });
});
