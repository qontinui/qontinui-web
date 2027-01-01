/**
 * `ciRoom.ts`, against the wire contract of plan
 * `2026-12-29-pull-requests-open-only-as-fast-as-ci-lands-them` Phase 6.
 */

import { describe, expect, it } from "vitest";
import { deriveCiRoom, shortRepoName } from "./ciRoom";
import {
  CI_OVERVIEW_STALE_AFTER_SECS,
  buildRepoRows,
  deriveCiHealth,
  type CiOverviewWire,
} from "./ciDashboardStatus";

const NOW = Date.parse("2027-01-01T15:00:00Z");
const HOUR = 3_600_000;
const at = (hours: number) => new Date(NOW + hours * HOUR).toISOString();
const known = (value: unknown) => ({ state: "known", value });
const unknown = (reason: string) => ({ state: "unknown", reason });
const COORD = "qontinui/qontinui-coord";

const next = (over: Record<string, unknown>) =>
  known({
    state: "after_landing",
    at: null,
    waits_for: "landing",
    could_open_since: null,
    ...over,
  });

function day(over: Record<string, unknown> = {}) {
  return {
    day: "2026-12-26",
    opened_in_turn: 1,
    opened_without: 2,
    landed_prs: 3,
    changes_arrived: 9,
    changes_landed: 8,
    ...over,
  };
}

function repo(over: Record<string, unknown> = {}) {
  return {
    repo: COORD,
    read_at: "2027-01-01T14:58:00Z",
    finished_per_hour: known(4.2),
    places: known({ taken: 3, limit: 4, prs: [1, 2, 3], unopened_groups: [] }),
    next: next({}),
    waiting: known({ plans: 16, oldest_at: "2026-12-26T08:00:00Z" }),
    fit: known({
      fits: 14,
      conflicts: 2,
      not_checked: 0,
      main_sha: "abc",
      worked_out_at: "2027-01-01T14:00:00Z",
    }),
    days: known(Array.from({ length: 7 }, () => day())),
    alarms: known([]),
    ...over,
  };
}

const view = (repos: unknown[], stale = false) =>
  deriveCiRoom({ as_of: at(0), stale_after_secs: 900, repos }, NOW, stale);

/** The one badge of one repo. */
function badge(over: Record<string, unknown>, stale = false) {
  const b = view([repo(over)], stale).badges[0];
  if (!b) throw new Error("no badge");
  return b;
}

describe("deriveCiRoom — when the next pull request opens", () => {
  it.each([
    [{ state: "at", at: at(3.1) }, "next pull request in about 3 h"],
    [{ state: "at", at: at(0.02) }, "next pull request in under 30 min"],
    [{ state: "at", at: at(0.4) }, "next pull request in under 30 min"],
    [{ state: "at", at: at(0.6) }, "next pull request in under 1 h"],
    [{ state: "at", at: at(0.9) }, "next pull request in under 1 h"],
    [{ state: "at", at: at(72) }, "next pull request in about 3 days"],
    [{ state: "at", at: at(-0.1) }, "next pull request due now"],
    [{ state: "after_landing" }, "next pull request after the next landing"],
    [
      { state: "now", could_open_since: at(-1) },
      "next pull request can open now",
    ],
  ])("%j", (over, words) => {
    const b = badge({ next: next(over) });
    expect(b.label).toBe(`coord: 16 plans since 12-26, ${words}`);
    expect(b.tone).toBe("default");
  });

  it("says one plan, not one plans", () => {
    expect(
      badge({ waiting: known({ plans: 1, oldest_at: at(-2) }) }).label
    ).toContain("coord: 1 plan since 01-01,");
  });

  it("turns red only past three hours, not at three hours", () => {
    const since = (ms: number) =>
      badge({
        next: next({
          state: "now",
          could_open_since: new Date(NOW - ms).toISOString(),
        }),
      });
    expect(since(3 * HOUR).tone).toBe("default");
    expect(since(3 * HOUR).label).not.toContain("nobody");
    expect(since(3 * HOUR + 1000).tone).toBe("attention");
    expect(since(3 * HOUR + 1000).label).toMatch(
      /can open now, nobody opens it$/
    );
  });

  it("marks a free place without a date as unknown, not as unused", () => {
    const over = { next: next({ state: "now", could_open_since: null }) };
    const b = badge(over);
    expect(b.tone).toBe("waiting");
    expect(b.label).toBe(
      "coord: 16 plans since 12-26, next pull request can open now, since –"
    );
    expect(b.title).toContain("did not say since when a pull request could");
    const cell = view([repo(over)]).cells[0]?.next;
    expect(cell).toMatchObject({
      text: "can open now, since –",
      tone: "infra",
    });
  });

  it("marks waiting plans without a date as unknown", () => {
    const over = { waiting: known({ plans: 16, oldest_at: null }) };
    const b = badge(over);
    expect(b.tone).toBe("waiting");
    expect(b.label).toContain("coord: 16 plans since –,");
    expect(b.title).toContain("did not say since when the oldest waits");
    expect(view([repo(over)]).cells[0]?.waiting).toMatchObject({
      text: "16 since –",
      tone: "infra",
    });
  });
});

describe("deriveCiRoom — a finished group nobody opened, no plan waiting", () => {
  const lie = (since: string | null) => ({
    waiting: known({ plans: 0, oldest_at: null }),
    next: next({
      state: "now",
      waits_for: "older_batch",
      could_open_since: since,
    }),
  });

  it("is red on the health line and in the row after three hours", () => {
    const v = view([repo(lie(at(-14)))]);
    expect(v.badges).toHaveLength(1);
    expect(v.badges[0]).toMatchObject({
      label:
        "coord: a finished group waits, next pull request can open now, nobody opens it",
      tone: "attention",
    });
    expect(v.badges[0]?.title).toContain("has no pull request yet");
    expect(v.cells[0]?.waiting.text).toBe("0");
    expect(v.cells[0]?.next).toMatchObject({
      text: "can open now, a finished group waits, nobody opens it",
      tone: "attention",
    });
  });

  it("is calm while fresh, and amber when coord did not say since when", () => {
    expect(badge(lie(at(-1)))).toMatchObject({
      label: "coord: a finished group waits, next pull request can open now",
      tone: "default",
    });
    expect(badge(lie(null)).tone).toBe("waiting");
  });

  it("sorts by since when it could have opened", () => {
    const v = view([
      repo({
        repo: "acme/young",
        waiting: known({ plans: 3, oldest_at: at(-2) }),
      }),
      repo({ repo: "acme/group", ...lie(at(-14)) }),
    ]);
    expect(v.badges.map((b) => b.key)).toEqual([
      "room-acme/group",
      "room-acme/young",
    ]);
  });
});

describe("deriveCiRoom — unknown is never 'nothing waits'", () => {
  it.each([
    ["an absent key", undefined, "does not serve it yet"],
    ["null", null, "could not read which repositories are yours"],
    ["a string", "soon", "cannot read"],
    ["no repos", { as_of: at(0) }, "cannot read"],
    ["an unknown block", unknown("worker is down"), "worker is down"],
  ])("%s", (_name, raw, reason) => {
    const v = deriveCiRoom(raw, NOW, false);
    expect(v.unknownReason).toContain(reason);
    expect(v.badges).toHaveLength(1);
    expect(v.badges[0]).toMatchObject({
      label: "room in CI –",
      tone: "waiting",
    });
    expect(v.badges[0]?.title).toContain(reason);
  });

  it.each([
    ["absent", undefined, "did not send"],
    ["unknown", unknown("ledger unread"), "ledger unread"],
    ["unknown without a reason", { state: "unknown" }, "gave no reason"],
    ["another state", { state: "maybe", value: 3 }, "does not know"],
    ["a negative count", known({ plans: -1, oldest_at: null }), "cannot read"],
    ["a text count", known({ plans: "16", oldest_at: null }), "cannot read"],
    ["a bad date", known({ plans: 2, oldest_at: "soon" }), "cannot read"],
  ])("waiting: %s", (_name, waiting, reason) => {
    const b = badge({ waiting });
    expect(b.label).toBe("coord: plans waiting –");
    expect(b.tone).toBe("waiting");
    expect(b.title).toContain(reason);
  });

  it.each([
    ["unknown", unknown("no CI reading"), "no CI reading"],
    [
      "a state this page does not know",
      next({ state: "later" }),
      "cannot read",
    ],
    ["'at' without a time", next({ state: "at", at: null }), "cannot read"],
    ["a contradiction", next({ state: "nothing_waits" }), "both that plans"],
  ])("next, while plans wait: %s", (_name, n, reason) => {
    const b = badge({ next: n });
    expect(b.label).toBe("coord: 16 plans since 12-26, next pull request –");
    expect(b.tone).toBe("waiting");
    expect(b.title).toContain(reason);
  });

  it("an unknown next with nothing waiting needs no badge", () => {
    const v = view([
      repo({
        waiting: known({ plans: 0, oldest_at: null }),
        next: unknown("no CI reading"),
      }),
    ]);
    expect(v.badges).toEqual([]);
    expect(v.cells[0]?.waiting.text).toBe("0");
    expect(v.cells[0]?.next).toBeNull();
    expect(v.cells[0]?.nextDetail).toMatchObject({
      known: false,
      reason: "no CI reading",
    });
  });

  const noPlans = known({ plans: 0, oldest_at: null });
  const groups = (...names: string[]) =>
    known({ taken: 3, limit: 4, prs: [1, 2, 3], unopened_groups: names });
  const group = groups("g-7");

  it.each([
    [next({ state: "nothing_waits", waits_for: "nothing" }), /next$/],
    [next({ state: "at", at: at(3.1) }), /, the one after it in about 3 h/],
    [next({}), /, the one after it after the next landing$/],
  ])("a group on its way is calm: %j", (nextWire, after) => {
    const v = view([repo({ waiting: noPlans, places: group, next: nextWire })]);
    expect(v.badges).toHaveLength(1);
    expect(v.badges[0]).toMatchObject({
      label: "coord: 1 group made, pull request not open yet",
      tone: "default",
    });
    expect(v.badges[0]?.title).toContain("group g-7.");
    expect(v.badges[0]?.title).toContain("The session that made it opens it.");
    expect(v.badges[0]?.title).not.toContain("Unknown");
    expect(v.cells[0]?.next).toMatchObject({
      known: true,
      text: "group g-7 opens next",
    });
    expect(v.cells[0]?.next?.tone).toBeUndefined();
    expect(v.cells[0]?.nextDetail.text).toMatch(after);
    expect(v.cells[0]?.nextDetail.text).toMatch(/^group g-7 opens next/);
  });

  it("names every group on its way", () => {
    const v = view([
      repo({
        waiting: noPlans,
        places: groups("g-7", "g-8"),
        next: next({ state: "nothing_waits", waits_for: "nothing" }),
      }),
    ]);
    expect(v.badges[0]?.label).toBe(
      "coord: 2 groups made, pull requests not open yet"
    );
    expect(v.badges[0]?.title).toContain("groups g-7, g-8.");
    expect(v.cells[0]?.next?.text).toBe("groups g-7, g-8 open next");
  });

  it("a group its session let lie is red, though it is named", () => {
    const v = view([
      repo({
        waiting: noPlans,
        places: group,
        next: next({
          state: "now",
          waits_for: "nothing",
          could_open_since: at(-14),
        }),
      }),
    ]);
    expect(v.badges[0]).toMatchObject({
      label:
        "coord: a finished group waits, next pull request can open now, nobody opens it",
      tone: "attention",
    });
    expect(v.badges[0]?.title).not.toContain("opens it.");
    expect(v.badges[0]?.title).toContain("Without a pull request: group g-7.");
  });

  it("a group on its way with an unread next is amber", () => {
    const v = view([
      repo({
        waiting: noPlans,
        places: group,
        next: unknown("no CI reading"),
      }),
    ]);
    expect(v.badges).toHaveLength(1);
    expect(v.badges[0]).toMatchObject({
      label:
        "coord: 1 group made, pull request not open yet, the one after it –",
      tone: "waiting",
    });
    expect(v.badges[0]?.title).toContain("no CI reading");
    // The row names the group too, and why the rest is unknown.
    expect(v.cells[0]?.next).toMatchObject({
      text: "group g-7 opens next, the one after it –",
      tone: "infra",
    });
    expect(v.cells[0]?.next?.note).toContain("no CI reading");
  });

  it("a group beside waiting plans is in the title only", () => {
    const b = badge({ places: group });
    expect(b.label).toBe(
      "coord: 16 plans since 12-26, next pull request after the next landing"
    );
    expect(b.title).toContain("group g-7.");
  });

  it("a group is named beside plans that are unread", () => {
    expect(
      badge({ waiting: unknown("ledger unread"), places: group })
    ).toMatchObject({
      label: "coord: plans waiting –, 1 group made, pull request not open yet",
      tone: "waiting",
    });
    const cell = (nextWire: unknown) =>
      view([
        repo({
          waiting: unknown("ledger unread"),
          places: group,
          next: nextWire,
        }),
      ]).cells[0]?.next?.text;
    expect(cell(next({}))).toBe("group g-7 opens next");
    expect(cell(unknown("no CI reading"))).toBe(
      "group g-7 opens next, the one after it –"
    );
  });

  it.each([
    [
      unknown("places unread"),
      unknown("no CI reading"),
      "places unread",
      ", next pull request –",
    ],
    [
      known({ taken: 3, limit: 4, prs: [] }),
      unknown("no CI reading"),
      "did not say which groups",
      ", next pull request –",
    ],
    // It is about the place after the groups, so it does not say "no group".
    [
      unknown("places unread"),
      next({ state: "nothing_waits", waits_for: "nothing" }),
      "places unread",
      "",
    ],
  ])(
    "unread groups are not 'nothing waits': %j %j",
    (places, nextWire, why, after) => {
      const v = view([repo({ waiting: noPlans, places, next: nextWire })]);
      expect(v.badges).toHaveLength(1);
      expect(v.badges[0]).toMatchObject({
        label: `coord: groups not open yet –${after}`,
        tone: "waiting",
      });
      expect(v.badges[0]?.title).toContain(why);
      expect(v.cells[0]?.next).toMatchObject(
        after
          ? { text: "–", known: false }
          : { text: "groups not open yet –", tone: "infra" }
      );
      const cell = v.cells[0]?.next;
      expect(cell?.known ? cell.note : cell?.reason).toContain(why);
    }
  );

  it("an unused place stays red when the plans are unread", () => {
    const b = badge({
      waiting: unknown("ledger unread"),
      next: next({ state: "now", could_open_since: at(-14) }),
    });
    expect(b.tone).toBe("attention");
    expect(b.label).toBe(
      "coord: plans waiting –, next pull request can open now, nobody opens it"
    );
    expect(b.title).toContain("ledger unread");
  });

  it("an entry without a repository name leaves an unknown badge", () => {
    const v = view([{ waiting: known({ plans: 3, oldest_at: null }) }]);
    expect(v.badges.map((b) => b.key)).toEqual(["room"]);
  });

  it("unknown alarms are not 'no alarm'", () => {
    const v = view([
      repo({
        waiting: known({ plans: 0, oldest_at: null }),
        alarms: unknown("alerts unread"),
      }),
    ]);
    expect(v.badges).toHaveLength(1);
    expect(v.badges[0]).toMatchObject({
      label: "coord: alarms –",
      tone: "waiting",
    });
    expect(v.badges[0]?.title).toContain("alerts unread");
  });
});

describe("deriveCiRoom — order, alarms, an old read", () => {
  it("sorts by the oldest plan, and what has no date comes last", () => {
    const of = (name: string, waiting: unknown) =>
      repo({ repo: `acme/${name}`, waiting });
    const v = view([
      of("undated", known({ plans: 1, oldest_at: null })),
      of("young", known({ plans: 30, oldest_at: at(-2) })),
      of("unread", unknown("x")),
      of("old", known({ plans: 1, oldest_at: at(-200) })),
      of("idle", known({ plans: 0, oldest_at: null })),
    ]);
    expect(v.badges.map((b) => b.key)).toEqual([
      "room-acme/old",
      "room-acme/young",
      "room-acme/undated",
      "room-acme/unread",
    ]);
  });

  it("names repository, text and since when, and never drops an odd alarm", () => {
    const v = view([
      repo({
        alarms: known([
          {
            kind: "ci_room_place_unused",
            since: "2027-01-01T01:00:00Z",
            text: "a pull request could have opened for 14 hours.",
          },
          { kind: "ci_room_other" },
        ]),
      }),
    ]);
    expect(v.alarms.map((a) => a.text)).toEqual([
      `${COORD}: a pull request could have opened for 14 hours (since 01-01 01:00 UTC).`,
      `${COORD}: an alarm without a description (ci_room_other) (since a time coord did not send).`,
    ]);
  });

  it("an alarm from an old read says so", () => {
    const alarms = known([
      { kind: "ci_room_place_unused", since: at(-14), text: "nobody came." },
    ]);
    const text = (stale: boolean) =>
      view([repo({ alarms })], stale).alarms[0]?.text;
    expect(text(false)).toBe(`${COORD}: nobody came (since 01-01 01:00 UTC).`);
    expect(text(true)).toBe(
      `Last read: ${COORD}: nobody came (since 01-01 01:00 UTC).`
    );
  });

  it("an old read keeps its badge, is never red, and does not vouch for the rest", () => {
    const over = { next: next({ state: "now", could_open_since: at(-14) }) };
    expect(badge(over).tone).toBe("attention");
    const v = view([repo(over)], true);
    expect(v.badges[0]?.tone).toBe("waiting");
    expect(v.badges[0]?.label).toMatch(/can open now \(last read\)$/);
    expect(v.badges[1]?.key).toBe("room");
    expect(v.cells[0]?.next?.tone).toBeUndefined();
  });
});

describe("deriveCiRoom — the opened row", () => {
  const cells = (over: Record<string, unknown>) => {
    const c = view([repo(over)]).cells[0];
    if (!c) throw new Error("no cells");
    return c;
  };

  it("sums seven days and uses the limit coord sends", () => {
    const c = cells({ places: known({ taken: 1, limit: 2 }) });
    expect([c.openedInTurn.text, c.openedWithout.text, c.landed.text]).toEqual([
      "7",
      "14",
      "21",
    ]);
    expect(c.places.text).toBe("1 of 2 taken");
  });

  it.each([
    ["six days", Array.from({ length: 6 }, () => day())],
    [
      "a day without a count",
      [...Array.from({ length: 6 }, () => day()), day({ landed_prs: null })],
    ],
  ])("%s is not a seven-day figure", (_name, days) => {
    const c = cells({ days: known(days) });
    expect(c.landed.known).toBe(false);
    expect(c.landed.text).toBe("–");
  });

  it("says how many plans were not checked for conflicts", () => {
    const fit = (not_checked: number) =>
      cells({ fit: known({ conflicts: 2, not_checked }) }).conflicts.text;
    expect(fit(0)).toBe("2");
    expect(fit(5)).toBe("2, 5 not checked");
  });

  it("does not round a slow rate to zero", () => {
    const rate = (n: number) =>
      cells({ finished_per_hour: known(n) }).finishedPerHour.text;
    expect([rate(0), rate(0.03), rate(4.25), rate(12.6)]).toEqual([
      "0",
      "under 0.1",
      "4.3",
      "13",
    ]);
  });

  it.each([
    ["ci", "waits for CI to catch up"],
    ["more_plans_or_time", "waits for more plans, or for time to pass"],
    ["older_batch", "waits for an older group of plans to open first"],
    ["moon", "waits for something this page does not know (moon)"],
  ])("says what it waits for: %s", (waits_for, words) => {
    const c = cells({ next: next({ state: "at", at: at(3), waits_for }) });
    expect(c.nextDetail.text).toBe(`in about 3 h, ${words}`);
    expect(c.next?.text).toBe("in about 3 h");
  });

  it("an older group that may open now does not wait for itself", () => {
    const over = {
      next: next({
        state: "now",
        waits_for: "older_batch",
        could_open_since: at(-1),
      }),
    };
    expect(cells(over).nextDetail.text).toBe(
      "can open now, is for an older group of plans"
    );
    const title = badge(over).title;
    expect(title).toContain(
      "The next pull request is for an older group of plans."
    );
    expect(title).not.toContain("waits for an older group");
  });
});

describe("the health line and the Repos rows", () => {
  const overview = (ci_room: unknown, as_of = at(0)) =>
    ({
      as_of,
      coverage_note: null,
      note: null,
      pools: [],
      repos: [],
      ci_room,
    }) as unknown as CiOverviewWire;
  const health = (data: CiOverviewWire | null, failed = false) =>
    deriveCiHealth(
      { data, failed, failureText: failed ? "502" : null },
      { rows: [], seeded: true, error: null },
      NOW
    );
  const room = (over: Record<string, unknown>) => ({ repos: [repo(over)] });

  it("puts room in CI before the other badges and leaves the headline alone", () => {
    const red = { next: next({ state: "now", could_open_since: at(-14) }) };
    const h = health(overview(room(red)));
    expect(h.badges[0]?.key).toBe(`room-${COORD}`);
    expect(h.badges[0]?.tone).toBe("attention");
    expect(h.headline).toBe(health(overview(room({}))).headline);
  });

  it("an overview that never landed leaves room in CI unknown", () => {
    for (const failed of [false, true]) {
      expect(health(null, failed).badges[0]?.key).toBe("room");
    }
  });

  it("a failed refresh and an old answer both stop the red", () => {
    const red = room({
      next: next({ state: "now", could_open_since: at(-14) }),
    });
    const old = at(-(CI_OVERVIEW_STALE_AFTER_SECS + 60) / 3600);
    expect(health(overview(red), true).badges[0]?.tone).toBe("waiting");
    expect(health(overview(red, old)).badges[0]?.tone).toBe("waiting");
  });

  it("gives a paced repository a row even when no other read names it", () => {
    const h = health(overview(room({})));
    const rows = buildRepoRows(
      overview(room({})),
      [],
      { byRepo: null, asOf: null, failed: false },
      h.room.cells
    );
    expect(rows.map((r) => [r.repo, r.room?.waiting.text])).toEqual([
      [COORD, "16 since 12-26"],
    ]);
  });
});

describe("shortRepoName", () => {
  it.each([
    ["qontinui/qontinui-claude-config", "claude-config"],
    ["qontinui/multistate", "multistate"],
    ["acme/shop", "shop"],
    ["odd", "odd"],
  ])("%s → %s", (full, short) => {
    expect(shortRepoName(full)).toBe(short);
  });
});
