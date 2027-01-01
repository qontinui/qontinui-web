/**
 * `/admin/coord/gates` reaches every gate — plan
 * `2026-12-02-coord-gates-page-cannot-reach-gates-older-than-its-newest-200`
 * Phase 2, tests 7-30 and 32.
 *
 * The page used to load the newest 200 gates and search, filter and sort only
 * those. These tests drive the page against a FAKE coord (`serve` below) that
 * implements the paged dev-overview contract — keyset cursor, `matching_total`,
 * `filters_applied`, `cursor_applied`, the by-id read — and against the shapes
 * an older coord or backend answers with, so every rule about what the page may
 * claim is exercised through the rendered page. Each test names the mutation
 * that turns it red ("Break:").
 */

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  DevOverview,
  DevOverviewQuery,
  GateOverviewRow,
} from "@/services/admin-dev-service";

/**
 * The fake coord answers the HTTP GET the page's real service sends, so every
 * test enters through the page AND the real `adminDevService`: what the page
 * asks for reaches the fake only through the query string the service builds.
 * `coordOverview` receives that query string read back into the service's own
 * option names (`overviewQuery`), so a parameter the service drops or
 * misspells never reaches the fake.
 */
const coordOverview = vi.fn();
vi.mock("@/services/service-factory", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@/services/service-factory")>();
  return {
    ...real,
    httpClient: {
      get: async (url: string, init?: { signal?: AbortSignal }) =>
        coordOverview(overviewQuery(url, init)),
    },
  };
});

/** The query string of a `GET /api/v1/admin-dev/overview`, as service options.
 *  Any other URL, and any parameter the contract does not name, throws. */
function overviewQuery(
  url: string,
  init?: { signal?: AbortSignal }
): DevOverviewQuery {
  const u = new URL(url, "http://web.test");
  if (u.pathname !== "/api/v1/admin-dev/overview")
    throw new Error(`unexpected GET ${url}`);
  const known = new Set([
    "refresh",
    "verdict",
    "limit",
    "include_archived",
    "would_reap",
    "cursor",
    "gate_id",
    "q",
    "audience",
    "predicate_kind",
    "muted",
  ]);
  const p = u.searchParams;
  for (const k of p.keys())
    if (!known.has(k)) throw new Error(`unexpected parameter ${k} in ${url}`);
  const o: DevOverviewQuery = {};
  if (p.get("refresh") === "1") o.refresh = true;
  const verdict = p.get("verdict");
  if (verdict) o.verdict = verdict as DevOverviewQuery["verdict"];
  const limit = p.get("limit");
  if (limit) o.limit = Number(limit);
  if (p.get("include_archived") === "1") o.includeArchived = true;
  if (p.get("would_reap") === "1") o.wouldReap = true;
  const cursor = p.get("cursor");
  if (cursor) o.cursor = cursor;
  const gateId = p.get("gate_id");
  if (gateId) o.gateId = gateId;
  const q = p.get("q");
  if (q) o.q = q;
  const audience = p.get("audience");
  if (audience) o.audience = audience as DevOverviewQuery["audience"];
  const predicateKind = p.get("predicate_kind");
  if (predicateKind) o.predicateKind = predicateKind;
  const muted = p.get("muted");
  if (muted !== null) o.muted = muted === "true";
  if (init?.signal) o.signal = init.signal;
  return o;
}

// The URL the page reads. Mutated by a test, then `rerender` (no remount).
let searchParams = new URLSearchParams("view=all");
vi.mock("next/navigation", () => ({
  useSearchParams: () => searchParams,
}));

// Gate actions: one button per row that reports an action, so the page's
// after-action re-read is driven without the real dialogs and network. Each
// render is counted: one per row each time the table is redrawn.
const rowDrawn = vi.fn();
vi.mock("./_components/GateActions", () => ({
  GateActions: ({
    gate,
    onActed,
    inline,
  }: {
    gate: { gate_id: string };
    onActed: () => void;
    inline?: boolean;
  }) => {
    rowDrawn();
    return (
      <button
        data-testid={`act-${gate.gate_id}`}
        data-inline={inline ? "true" : "false"}
        onClick={() => onActed()}
      >
        act
      </button>
    );
  },
}));
vi.mock("../_shared/useClearanceRuleSet", () => ({
  useClearanceRuleSet: () => null,
}));
vi.mock("./_components/RolloutPanel", () => ({ RolloutPanel: () => null }));

import CoordGatesPage from "./page";
import { testTimeouts } from "@/test/ciTimeouts";

const LIMITS = testTimeouts(process.env);
/** A capped walk reads 2001 rows: ten seconds locally, CI's own bound there. */
const WALK_WAIT_MS = Math.max(10_000, LIMITS.asyncUtilMs);

// ---- Fixtures --------------------------------------------------------------

const NOW = Date.parse("2026-12-07T12:00:00Z");

function gate(
  n: number,
  overrides: Partial<GateOverviewRow> = {}
): GateOverviewRow {
  // Gate n is n minutes old: higher n = older. Ids sort with n so the
  // (created_at, gate_id) order is deterministic.
  const hex = n.toString(16).padStart(8, "0");
  return {
    gate_id: `${hex}-0000-4000-8000-000000000000`,
    claim_kind: null,
    resource_key: null,
    plan_id: null,
    plan_slug: `plan-${n}`,
    work_unit_id: null,
    work_unit_slug: null,
    phase_name: `phase ${n}`,
    predicate: { kind: "pr_merged" },
    verdict: "open",
    verdict_reason: null,
    shadow_reap_signal: null,
    shadow_reap_at: null,
    registered_by: null,
    tenant_id: "t-1",
    created_at: new Date(NOW - n * 60_000).toISOString(),
    evaluated_at: null,
    cleared_at: null,
    muted: false,
    snoozed_until: null,
    clearance_audience: "agent",
    continuation_spawn: null,
    continuation_dispatched_at: null,
    continuation_consumed_at: null,
    continuation_consumed_by: null,
    continuation_consumed_outcome: null,
    continuation_cancelled_at: null,
    continuation_cancelled_by: null,
    continuation_cancel_reason: null,
    continuation_deferred_at: null,
    continuation_deferred_reason: null,
    continuation_deferred_count: 0,
    continuation_expired_at: null,
    continuation_expired_reason: null,
    continuation_action: null,
    continuation_will_dispatch: null,
    title: `Gate number ${n}`,
    measures: "m",
    progress: {
      basis: "binary",
      current: null,
      target: null,
      unit: null,
      fraction: null,
      eta: null,
      eta_confidence: "none",
    },
    age_secs: n * 60,
    stale: false,
    ...overrides,
  };
}

const approval = (n: number, o: Partial<GateOverviewRow> = {}) =>
  gate(n, {
    predicate: { kind: "operator_approval" },
    clearance_audience: "operator",
    ...o,
  });

const COUNTS = {
  total: 0,
  open: 0,
  cleared: 0,
  cleared_today: 0,
  failed: 0,
  stale: 0,
  muted: 0,
  snoozed: 0,
  archived: 0,
  would_reap: 0,
};
const ROLLOUTS = {
  auto_merge: { enabled: [], disabled: [] },
  auto_merge_enabled: true,
  features: [],
};

/** A coord WITHOUT the paged read: the newest `limit` rows, no echo. */
function legacy(
  rows: GateOverviewRow[],
  extra: Partial<DevOverview> = {}
): DevOverview {
  return {
    generated_at: new Date(NOW).toISOString(),
    gates: rows,
    counts: { ...COUNTS, open: rows.length, total: rows.length },
    rollouts: ROLLOUTS,
    ...extra,
  };
}

const norm = (v: string) => v.toLowerCase().replace(/-/g, "");

/**
 * Coord's `q` arms, exactly (`list_page.rs` `FILTER_SQL`): the gate id (whole,
 * or a hex prefix of its text form), then a case-insensitive substring of
 * `phase_name`, `resource_key`, `claim_kind`, the work unit's slug, the work
 * unit id, an approval's question (`predicate ->> 'prompt'`, list_page.rs
 * FILTER_SQL_HEAD on the coord Phase 1 branch) and the three continuation
 * reason columns. NOT the title as a whole and NOT `measures` — so a test that
 * finds a row by its title through the server would be testing a coord that
 * does not exist.
 */
function coordQMatches(g: GateOverviewRow, q: string): boolean {
  // QSearch::parse trims the text first.
  const t = q.trim().toLowerCase();
  // coord's `q` id arm (QSearch::parse, list_page.rs): at most 36 characters
  // of hex and hyphens holding 1 to 32 hex digits once the hyphens are
  // dropped, matched as a prefix of the hyphenless id.
  const digits = t.replace(/-/g, "");
  if (
    t.length <= 36 &&
    /^[0-9a-f-]+$/.test(t) &&
    digits.length >= 1 &&
    digits.length <= 32 &&
    g.gate_id.toLowerCase().replace(/-/g, "").startsWith(digits)
  )
    return true;
  return [
    g.phase_name,
    g.resource_key,
    g.claim_kind,
    g.work_unit_slug,
    g.work_unit_id,
    typeof g.predicate?.prompt === "string" ? g.predicate.prompt : null,
    g.continuation_consumed_outcome,
    g.continuation_deferred_reason,
    g.continuation_expired_reason,
  ].some((h) => h != null && h.toLowerCase().includes(t));
}

/** A fake coord implementing the paged dev-overview contract over `all`. */
function serve(all: GateOverviewRow[], o: DevOverviewQuery = {}): DevOverview {
  const ordered = [...all].sort((a, b) =>
    a.created_at === b.created_at
      ? b.gate_id.localeCompare(a.gate_id)
      : b.created_at.localeCompare(a.created_at)
  );
  const limit = o.limit ?? 200;
  const base = {
    generated_at: new Date(NOW).toISOString(),
    counts: { ...COUNTS, open: all.filter((g) => g.verdict === "open").length },
    rollouts: ROLLOUTS,
  };
  if (o.gateId) {
    // GateIdSel::parse (list_page.rs): trim, drop hyphens; 32 hex digits is
    // a whole id, 8 to 31 a prefix, anything else a 400 gate_id_malformed.
    const sel = norm(o.gateId.trim());
    if (!/^[0-9a-f]{8,32}$/.test(sel))
      throw new Error(
        "GET /api/v1/admin-dev/overview failed: 400 - gate_id_malformed"
      );
    const hits = ordered.filter((g) => norm(g.gate_id).startsWith(sel));
    return {
      ...base,
      gates: hits.slice(0, limit),
      count: Math.min(hits.length, limit),
      shown: Math.min(hits.length, limit),
      limit,
      total: null,
      truncated: hits.length > limit,
      bound_kind: "complete",
      next_cursor: null,
      available: true,
      enumerate_via: null,
      matching_total: hits.length,
      cursor_applied: false,
      filters_applied: {
        verdict: null,
        audience: null,
        predicate_kind: null,
        muted: null,
        q: null,
        // GateIdSel::echo: the canonical uuid for a whole id, else the
        // lower-cased hyphenless prefix.
        gate_id:
          sel.length === 32
            ? `${sel.slice(0, 8)}-${sel.slice(8, 12)}-${sel.slice(12, 16)}-${sel.slice(16, 20)}-${sel.slice(20)}`
            : sel,
        archived_excluded: !o.includeArchived,
        would_reap: false,
      },
    };
  }
  const matching = ordered.filter(
    (g) =>
      (o.verdict === undefined || g.verdict === o.verdict) &&
      (o.audience === undefined || g.clearance_audience === o.audience) &&
      (o.predicateKind === undefined ||
        (g.predicate as { kind?: string }).kind === o.predicateKind) &&
      (o.muted === undefined || g.muted === o.muted) &&
      (o.q === undefined || coordQMatches(g, o.q))
  );
  const start = o.cursor ? Number(o.cursor.split(":")[1]) : 0;
  const page = matching.slice(start, start + limit);
  const more = start + limit < matching.length;
  return {
    ...base,
    gates: page,
    count: page.length,
    shown: page.length,
    limit,
    total: null,
    truncated: more,
    bound_kind: more ? "at_least" : "complete",
    next_cursor: o.verdict && more ? `c:${start + limit}` : null,
    available: true,
    enumerate_via: o.verdict ? null : "verdict=<v>",
    matching_total: matching.length,
    cursor_applied: Boolean(o.cursor),
    filters_applied: {
      verdict: o.verdict ?? null,
      audience: o.audience ?? null,
      predicate_kind: o.predicateKind ?? null,
      muted: o.muted ?? null,
      q: o.q ?? null,
      gate_id: null,
      archived_excluded: !o.includeArchived,
      would_reap: Boolean(o.wouldReap),
    },
  };
}

/** Serve `all` for every read. */
function useServer(all: GateOverviewRow[]) {
  coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
    serve(all, o)
  );
}

const calls = (): DevOverviewQuery[] =>
  coordOverview.mock.calls.map((c) => (c[0] ?? {}) as DevOverviewQuery);
const listCalls = () => calls().filter((c) => !c.gateId && c.limit !== 1);
const rowIds = () =>
  screen
    .queryAllByTestId("gates-table-row")
    .filter((r) => !r.closest('[data-testid="gates-linked"]'))
    .map((r) => r.textContent ?? "");

// These reach tests drive the page through several reads each, and on a loaded
// CI shard a different one times out at the global 20 s bound on each run
// (2026-12-11, run 48829694498: 24b/24c on attempt 1, 52 on attempt 2) with no
// code change under test. Same remedy as the spawns presentation test
// (73a3c560): a real hang still fails, at 60 s.
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  coordOverview.mockReset();
  searchParams = new URLSearchParams("view=all");
  window.history.replaceState(null, "", "/admin/coord/gates");
});
afterEach(() => {
  vi.useRealTimers();
});

// ---- Tests -----------------------------------------------------------------

describe("the list read is the server's answer", () => {
  it("7: a truncated page shows 'shown of matching' and never 'No gates match'", async () => {
    // Break: render the empty row on an empty client filter.
    useServer(Array.from({ length: 250 }, (_, i) => gate(i + 1)));
    render(<CoordGatesPage />);
    const note = await screen.findByTestId("gates-shown-of-matching");
    expect(note.textContent).toBe("200 shown of 250 matching");
    expect(document.body.textContent).not.toMatch(/No gates match/);
    expect(screen.getByTestId("gates-load-more")).toBeInTheDocument();
    expect(listCalls()[0]).toMatchObject({ verdict: "open", limit: 200 });
  });

  it("8: no paging keys, or a dropped filter, renders the skew notice, hides Load more, chip –", async () => {
    // Break: detect skew by the presence of `bound_kind` alone.
    // The pre-Phase-1 coord APPLIES `verdict` (645ed728 dev_overview.rs) but
    // echoes nothing, so the page cannot know: it says "not confirmed", never
    // "not applied" and never "unfiltered".
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      legacy(
        Array.from({ length: 200 }, (_, i) => gate(i + 1)).filter(
          (g) => o.verdict === undefined || g.verdict === o.verdict
        )
      )
    );
    const { unmount } = render(<CoordGatesPage />);
    const notice = await screen.findByTestId("gates-skew-notice");
    expect(notice.textContent).toMatch(
      /did not confirm it applied: verdict=open/
    );
    expect(notice.textContent).not.toMatch(/unfiltered|did not apply/);
    expect(screen.queryByTestId("gates-load-more")).toBeNull();
    expect(screen.getByTestId("gates-chip-count").textContent).toBe("–");
    unmount();

    // A coord that pages but does not know `audience`: it echoes the others.
    coordOverview.mockReset();
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      const env = serve([approval(1), approval(2)], {
        ...o,
        audience: undefined,
      });
      return {
        ...env,
        bound_kind: "at_least",
        filters_applied: { ...env.filters_applied!, audience: null },
      };
    });
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    const n2 = await screen.findByTestId("gates-skew-notice");
    expect(n2.textContent).toMatch(/audience=operator/);
    expect(screen.queryByTestId("gates-load-more")).toBeNull();
    expect(screen.getByTestId("gates-chip-count").textContent).toBe("–");
  });

  it("9: coord down: the banner owns the page — no skew notice, no 'No gates match'", async () => {
    // Break: evaluate the skew rule before `coord_error`, or paint the
    // banner amber, or ask for Refresh, against what retries it.
    coordOverview.mockImplementation(async () =>
      legacy([], { coord_error: "timeout waiting for coord" })
    );
    render(<CoordGatesPage />);
    await screen.findByTestId("gates-coord-unavailable");
    expect(screen.queryByTestId("gates-skew-notice")).toBeNull();
    expect(screen.queryByTestId("gates-empty")).toBeNull();
    expect(document.body.textContent).not.toMatch(/No gates match/);
    expect(screen.getByTestId("gates-chip-count").textContent).toBe("–");
    // Amber, and "Retrying automatically.", while the poll retries by itself;
    // calm, asking for Refresh, once Auto is off, when only Refresh retries
    // (review 27 A2, review 28 A1 and A2).
    const banner = () => screen.getByTestId("gates-coord-unavailable");
    expect(banner()).toHaveAttribute("data-recovers", "auto");
    expect(banner().textContent).toMatch(/Retrying automatically\.$/);
    expect(banner().className).toMatch(/amber/);
    fireEvent.click(screen.getByTestId("gates-autorefresh-toggle"));
    expect(banner()).toHaveAttribute("data-recovers", "manual");
    expect(banner().textContent).toMatch(/Retry with Refresh\.$/);
    expect(banner().className).not.toMatch(/amber/);
  });

  it("9b: coord down keeps the search box and the verdict select, so a filter change reaches a good copy", async () => {
    // Break: unmount the GatesTable while coord is down (review finding 2).
    const cleared = gate(2, { verdict: "cleared", title: "A cleared gate" });
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      o.verdict === "cleared"
        ? serve([gate(1), cleared], o)
        : legacy([], { coord_error: "timeout waiting for coord" })
    );
    render(<CoordGatesPage />);
    await screen.findByTestId("gates-coord-unavailable");
    expect(screen.getByTestId("gates-search")).toBeInTheDocument();
    expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
      "Nothing loaded for these filters: coord is unavailable"
    );
    expect(screen.queryByTestId("gates-table-row")).toBeNull();
    fireEvent.change(screen.getByTestId("gates-filter-verdict"), {
      target: { value: "cleared" },
    });
    await screen.findByText("A cleared gate");
    expect(screen.queryByTestId("gates-coord-unavailable")).toBeNull();
  });

  it("10: a 'Load more' the server did not continue stops paging, with no duplicate row", async () => {
    // Break: append without the ordering check.
    const all = Array.from({ length: 250 }, (_, i) => gate(i + 1));
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      // An old backend drops the cursor: page 1 again, cursor_applied false.
      return serve(all, { ...o, cursor: undefined });
    });
    render(<CoordGatesPage />);
    fireEvent.click(await screen.findByTestId("gates-load-more"));
    await screen.findByTestId("gates-cursor-stopped");
    expect(screen.queryByTestId("gates-load-more")).toBeNull();
    const ids = rowIds();
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(200);
  });

  it("10b: a page whose first row repeats the last loaded row is not a continuation", async () => {
    // Break: trust `cursor_applied` without the order check
    // (`sortsStrictlyAfter` in continuedFromCursor).
    const all = Array.from({ length: 250 }, (_, i) => gate(i + 1));
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (!o.cursor) return serve(all, o);
      // cursor_applied claims true, but the page restarts at row 200.
      const env = serve(all, { ...o, cursor: "c:199" });
      return { ...env, cursor_applied: true };
    });
    render(<CoordGatesPage />);
    fireEvent.click(await screen.findByTestId("gates-load-more"));
    await screen.findByTestId("gates-cursor-stopped");
    expect(rowIds()).toHaveLength(200);
  });

  it("11: a 422 on verdict=withdrawn says this server cannot filter by it", async () => {
    // Break: route the 422 to the generic error.
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.verdict === "withdrawn")
        throw new Error("GET /api/v1/admin-dev/overview failed: 422 - {}");
      return serve([gate(1)], o);
    });
    render(<CoordGatesPage />);
    const select = await screen.findByTestId("gates-filter-verdict");
    fireEvent.change(select, { target: { value: "withdrawn" } });
    const n = await screen.findByTestId("gates-verdict-unsupported");
    expect(n.textContent).toBe("This server cannot filter by withdrawn yet.");
    expect(screen.queryByTestId("gates-error")).toBeNull();
  });
});

describe("the Linked gate (?gate=)", () => {
  const OLD = approval(5000, { title: "The old approval" });
  const all = [...Array.from({ length: 300 }, (_, i) => gate(i + 1)), OLD];

  it("12: a full id is read from the server and pinned above the summary, detail open", async () => {
    // Break: render the linked row inside the table.
    useServer(all);
    searchParams = new URLSearchParams(`view=all&gate=${OLD.gate_id}`);
    render(<CoordGatesPage />);
    const linked = await screen.findByTestId("gates-linked");
    await within(linked).findByText("The old approval");
    expect(calls().some((c) => c.gateId === OLD.gate_id)).toBe(true);
    expect(
      within(linked).getByTestId("gates-table-row-detail")
    ).toBeInTheDocument();
    // The table's own rows (newest 200 open) do not include it.
    expect(rowIds().some((t) => t.includes("The old approval"))).toBe(false);
    const summary = await screen.findByTestId("summary-open-value");
    expect(
      linked.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("13: a short id is sent as gateId; two matches list; a non-matching row is never pinned", async () => {
    // Break: pin `gates[0]`.
    const twinA = gate(7001, {
      gate_id: "abcdef12-0000-4000-8000-000000000001",
    });
    const twinB = gate(7002, {
      gate_id: "abcdef12-0000-4000-8000-000000000002",
    });
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.gateId) {
        const env = serve([twinA, twinB], o);
        // An unrelated row a broken server might add.
        return { ...env, gates: [gate(1), ...env.gates] };
      }
      return serve(all, o);
    });
    searchParams = new URLSearchParams("gate=abcdef12");
    render(<CoordGatesPage />);
    const head = await screen.findByTestId("gates-linked-head");
    expect(head.textContent).toBe("2 gates start with abcdef12");
    const byId = calls().find((c) => c.gateId);
    expect(byId?.gateId).toBe("abcdef12");
    expect(byId?.q).toBeUndefined();
    const linked = screen.getByTestId("gates-linked");
    expect(within(linked).getAllByTestId("gates-table-row")).toHaveLength(2);
    expect(within(linked).queryByText("Gate number 1")).toBeNull();
  });

  it("14: unknown arms are never 'not found'", async () => {
    // Break: render "not found" on any zero-row answer.
    const id = "14b35d13-6764-46f4-98be-fbd1cf6108cb";
    const cases: Array<[string, () => Promise<DevOverview>, string]> = [
      [
        "old coord",
        async () => legacy([gate(1)]),
        "This server cannot look up a gate by id yet",
      ],
      [
        "coord down",
        async () => legacy([], { coord_error: "unreachable" }),
        `Coord is unavailable; gate ${id} could not be looked up`,
      ],
      [
        // What the backend actually answers when coord times out: the
        // coord-down envelope (a 200), naming the 504 it replaced.
        "coord timeout",
        async () =>
          legacy([], {
            coord_error: "coord timed out",
            coord_error_status: 504,
          }),
        "Gate lookup timed out",
      ],
      [
        // A gateway in front of the web backend timing the backend out.
        "thrown 504",
        async () => {
          throw new Error(
            "GET /api/v1/admin-dev/overview failed: 504 - timeout"
          );
        },
        "Gate lookup timed out",
      ],
    ];
    for (const [, byId, text] of cases) {
      coordOverview.mockReset();
      coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
        o.gateId ? byId() : serve([gate(1)], o)
      );
      searchParams = new URLSearchParams(`gate=${id}`);
      const { unmount } = render(<CoordGatesPage />);
      const el = await screen.findByTestId("gates-linked-unknown");
      expect(el.textContent).toBe(text);
      // Said by the page's persistent status region, not by the panel.
      const status = screen.getByTestId("gates-linked-status");
      expect(status).toHaveAttribute("role", "status");
      expect(status.textContent).toBe(text);
      expect(within(el).queryByRole("status")).toBeNull();
      expect(screen.queryByTestId("gates-linked-not-found")).toBeNull();
      expect(screen.queryByTestId("gates-linked-head")).toBeNull();
      unmount();
    }
    // (d) a well-formed, echoed, available, zero-row answer IS "not found".
    coordOverview.mockReset();
    useServer([gate(1)]);
    render(<CoordGatesPage />);
    const nf = await screen.findByTestId("gates-linked-not-found");
    expect(nf.textContent).toBe(`No gate ${id} in this tenant`);
  });

  it("15: acting on the linked gate re-reads it by id and shows its new verdict", async () => {
    // Break: skip the re-read.
    const rows = [...all];
    useServer(rows);
    searchParams = new URLSearchParams(`gate=${OLD.gate_id}`);
    render(<CoordGatesPage />);
    const linked = await screen.findByTestId("gates-linked");
    await within(linked).findByText("The old approval");
    rows[rows.length - 1] = { ...OLD, verdict: "cleared" };
    fireEvent.click(within(linked).getByTestId(`act-${OLD.gate_id}`));
    await waitFor(() =>
      expect(within(linked).getByTestId("gates-table-row").textContent).toMatch(
        /Cleared/i
      )
    );
    expect(
      calls().filter((c) => c.gateId === OLD.gate_id).length
    ).toBeGreaterThanOrEqual(2);
  });

  it("15b: a re-read after acting that comes from a reconnecting envelope stays stale", async () => {
    // Break: patch the Linked gate with `stale: false` whatever the re-read.
    let reconnecting = false;
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      const env = serve(all, o);
      return reconnecting
        ? {
            ...env,
            coord_reconnecting: true,
            coord_error: "x",
            last_good_generated_at: new Date(NOW).toISOString(),
          }
        : env;
    });
    searchParams = new URLSearchParams(`gate=${OLD.gate_id}`);
    render(<CoordGatesPage />);
    const linked = await screen.findByTestId("gates-linked");
    await within(linked).findByText("The old approval");
    expect(screen.queryByTestId("gates-linked-stale")).toBeNull();
    reconnecting = true;
    fireEvent.click(within(linked).getByTestId(`act-${OLD.gate_id}`));
    await screen.findByTestId("gates-linked-stale");
  });

  it("15c: the poll re-reads a Linked gate first read while coord was reconnecting", async () => {
    // Break: leave loadLinked out of the poll.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let reconnecting = true;
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      const env = serve(all, o);
      return reconnecting && o.gateId
        ? {
            ...env,
            coord_reconnecting: true,
            coord_error: "x",
            last_good_generated_at: new Date(NOW).toISOString(),
          }
        : env;
    });
    searchParams = new URLSearchParams(`gate=${OLD.gate_id}`);
    render(<CoordGatesPage />);
    await screen.findByTestId("gates-linked-stale");
    reconnecting = false;
    await act(async () => {
      vi.advanceTimersByTime(46_000);
    });
    await waitFor(() =>
      expect(screen.queryByTestId("gates-linked-stale")).toBeNull()
    );
    expect(screen.getByTestId("gates-linked-head")).toBeInTheDocument();
  });

  // Settles the after-action re-read (coordOverview resolves, then onActed's
  // state updates run).
  const settle = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

  it("15d: acting on another gate with a fresh re-read leaves a stale Linked gate stale", async () => {
    // Break: set the Linked gate's `stale` from any acted gate's re-read
    // (review A1), whether or not the Linked reading holds that gate.
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      const env = serve(all, o);
      return o.gateId === OLD.gate_id
        ? {
            ...env,
            coord_reconnecting: true,
            coord_error: "x",
            last_good_generated_at: new Date(NOW).toISOString(),
          }
        : env;
    });
    searchParams = new URLSearchParams(`view=all&gate=${OLD.gate_id}`);
    render(<CoordGatesPage />);
    await screen.findByTestId("gates-linked-stale");
    const other = all[0]!;
    fireEvent.click(await screen.findByTestId(`act-${other.gate_id}`));
    await waitFor(() =>
      expect(calls().filter((c) => c.gateId === other.gate_id)).toHaveLength(1)
    );
    await settle();
    expect(screen.getByTestId("gates-linked-stale")).toBeInTheDocument();
  });

  it("15e: acting on another gate during a reconnect leaves a fresh Linked gate fresh", async () => {
    // Break: as 15d, the reverse direction.
    let reconnecting = false;
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      const env = serve(all, o);
      return reconnecting && o.gateId
        ? {
            ...env,
            coord_reconnecting: true,
            coord_error: "x",
            last_good_generated_at: new Date(NOW).toISOString(),
          }
        : env;
    });
    searchParams = new URLSearchParams(`view=all&gate=${OLD.gate_id}`);
    render(<CoordGatesPage />);
    const linked = await screen.findByTestId("gates-linked");
    await within(linked).findByText("The old approval");
    expect(screen.queryByTestId("gates-linked-stale")).toBeNull();
    reconnecting = true;
    const other = all[0]!;
    fireEvent.click(screen.getByTestId(`act-${other.gate_id}`));
    await waitFor(() =>
      expect(calls().filter((c) => c.gateId === other.gate_id)).toHaveLength(1)
    );
    await settle();
    expect(screen.queryByTestId("gates-linked-stale")).toBeNull();
  });

  it("15f: a list row whose re-read is a reconnecting copy withholds its decisions and is re-read until fresh", async () => {
    // Break: drop the AWAITING retry (review finding 3): the row keeps its
    // live decisions and nothing re-reads it while the poll is paused.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rows = Array.from({ length: 450 }, (_, i) => gate(i + 1));
    let reconnecting = false;
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      const env = serve(rows, { ...o, verdict: o.gateId ? undefined : "open" });
      return reconnecting && o.gateId
        ? {
            ...env,
            coord_reconnecting: true,
            coord_error: "x",
            last_good_generated_at: new Date(NOW).toISOString(),
          }
        : env;
    });
    render(<CoordGatesPage />);
    fireEvent.click(await screen.findByTestId("gates-load-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(400));
    const target = rows[300]!;
    reconnecting = true;
    rows[300] = { ...target, verdict: "cleared" };
    fireEvent.click(screen.getByTestId(`act-${target.gate_id}`));
    await waitFor(() =>
      expect(screen.queryByTestId(`act-${target.gate_id}`)).toBeNull()
    );
    const rowOf = () =>
      screen
        .getAllByTestId("gates-table-row")
        .find((r) => r.textContent?.includes(target.title ?? ""))!;
    expect(
      within(rowOf()).getByTestId("gates-actions-withheld").textContent
    ).toBe("Waiting for a fresh read");
    const byId = () => calls().filter((c) => c.gateId === target.gate_id);
    expect(byId()).toHaveLength(1);
    // Still reconnecting: the next re-read keeps it withheld.
    await act(async () => {
      vi.advanceTimersByTime(5_100);
    });
    await waitFor(() => expect(byId()).toHaveLength(2));
    expect(screen.queryByTestId(`act-${target.gate_id}`)).toBeNull();
    // Fresh: the row is patched to its new verdict and the re-reads stop.
    reconnecting = false;
    await act(async () => {
      vi.advanceTimersByTime(5_100);
    });
    await waitFor(() => expect(rowOf().textContent).toMatch(/Cleared/i));
    expect(screen.getByTestId(`act-${target.gate_id}`)).toBeInTheDocument();
    const settled = byId().length;
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(byId()).toHaveLength(settled);
    expect(rowIds()).toHaveLength(400);
  });

  it("15g: a re-read that fails keeps the row withheld rather than reloading the list", async () => {
    // Break: re-enable the row's decisions when the re-read throws.
    const rows = Array.from({ length: 450 }, (_, i) => gate(i + 1));
    let failing = false;
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (failing && o.gateId) throw new Error("GET overview failed: 502 - x");
      return serve(rows, { ...o, verdict: o.gateId ? undefined : "open" });
    });
    render(<CoordGatesPage />);
    fireEvent.click(await screen.findByTestId("gates-load-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(400));
    const target = rows[300]!;
    failing = true;
    const before = listCalls().length;
    fireEvent.click(screen.getByTestId(`act-${target.gate_id}`));
    // Let the failed re-read land before looking: the row is withheld from
    // the click on, so only after the answer does this test anything.
    await waitFor(() =>
      expect(calls().filter((c) => c.gateId === target.gate_id)).toHaveLength(1)
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.queryByTestId(`act-${target.gate_id}`)).toBeNull();
    expect(screen.getAllByTestId("gates-actions-withheld")).toHaveLength(1);
    expect(rowIds()).toHaveLength(400);
    expect(listCalls().length).toBe(before);
  });

  it("16: ?gate= is reactive — a new id without remount re-reads", async () => {
    // Break: read window.location once on mount.
    useServer(all);
    searchParams = new URLSearchParams(`view=all&gate=${OLD.gate_id}`);
    const { rerender } = render(<CoordGatesPage />);
    await screen.findByText("The old approval");
    const other = all[10]!;
    searchParams = new URLSearchParams(`view=all&gate=${other.gate_id}`);
    rerender(<CoordGatesPage />);
    await waitFor(() =>
      expect(calls().some((c) => c.gateId === other.gate_id)).toBe(true)
    );
    const linked = screen.getByTestId("gates-linked");
    await within(linked).findByText(other.title);
  });
});

describe("search, requests and paging state", () => {
  it("17: typing three characters within 300 ms sends one search request", async () => {
    // Break: remove the debounce.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useServer([gate(1, { title: "abc gate" })]);
    render(<CoordGatesPage />);
    const box = await screen.findByTestId("gates-search");
    await waitFor(() => expect(listCalls()).toHaveLength(1));
    // Three keystrokes 100 ms apart: inside one debounce window.
    fireEvent.change(box, { target: { value: "a" } });
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.change(box, { target: { value: "ab" } });
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.change(box, { target: { value: "abc" } });
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    await waitFor(() => expect(listCalls()).toHaveLength(2));
    expect(listCalls().filter((c) => c.q)).toEqual([
      expect.objectContaining({ q: "abc" }),
    ]);
  });

  it("18: a slow unfiltered answer arriving after a filtered one does not replace it", async () => {
    // Break: remove the generation check.
    const all = [
      gate(1, { title: "alpha", phase_name: "alpha" }),
      gate(2, { title: "beta", phase_name: "beta" }),
    ];
    let releaseFirst: (v: DevOverview) => void = () => {};
    let n = 0;
    coordOverview.mockImplementation((o: DevOverviewQuery = {}) => {
      if (o.limit === 1 || o.gateId) return Promise.resolve(serve(all, o));
      n += 1;
      // The second list read (a Refresh of the unfiltered view) is slow.
      if (n === 2)
        return new Promise<DevOverview>((r) => {
          releaseFirst = r;
        });
      return Promise.resolve(serve(all, o));
    });
    render(<CoordGatesPage />);
    const box = await screen.findByTestId("gates-search");
    await waitFor(() => expect(rowIds()).toHaveLength(2));
    fireEvent.click(screen.getByTestId("gates-refresh"));
    await waitFor(() => expect(n).toBe(2));
    // A filter change while that read is in flight is sent, not dropped.
    fireEvent.change(box, { target: { value: "beta" } });
    await waitFor(() =>
      expect(rowIds()).toEqual([expect.stringContaining("beta")])
    );
    await act(async () => {
      releaseFirst(serve(all, { verdict: "open" }));
    });
    expect(rowIds()).toEqual([expect.stringContaining("beta")]);
  });

  it("19: search is server-side — a resource-key-only match renders", async () => {
    // Break: re-apply the client haystack to the server result.
    const all = [
      gate(1, { title: "nothing here", resource_key: "repo:qontinui-web#42" }),
      gate(2, { title: "other" }),
      gate(3, { title: "x", continuation_consumed_outcome: "spawn_failed" }),
    ];
    useServer(all);
    render(<CoordGatesPage />);
    const box = await screen.findByTestId("gates-search");
    fireEvent.change(box, { target: { value: "qontinui-web#42" } });
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    expect(rowIds()[0]).toMatch(/nothing here/);
    expect(listCalls().at(-1)).toMatchObject({ q: "qontinui-web#42" });
    fireEvent.change(box, { target: { value: "spawn_failed" } });
    await waitFor(() =>
      expect(listCalls().at(-1)).toMatchObject({ q: "spawn_failed" })
    );
    await waitFor(() =>
      expect(rowIds()).toEqual([expect.stringContaining("x")])
    );
  });

  it("20: an id-shaped search under verdict=open finds a cleared gate by id", async () => {
    // Break: run the by-id read only when no filter is set.
    const cleared = gate(9, { verdict: "cleared" });
    useServer([gate(1), cleared]);
    render(<CoordGatesPage />);
    const box = await screen.findByTestId("gates-search");
    fireEvent.change(box, { target: { value: cleared.gate_id.slice(0, 8) } });
    const outside = await screen.findByTestId("gates-id-outside-filters");
    expect(outside.textContent).toMatch(/1 gate with this id exists/);
    // The status region says the hint too, not only the answer.
    expect(screen.getByTestId("gates-empty-status").textContent).toMatch(
      /1 gate with this id exists outside these filters\.$/
    );
    expect(calls().some((c) => c.gateId === cleared.gate_id.slice(0, 8))).toBe(
      true
    );
  });

  it("20b: an id hit beside loaded rows reads 'Gate <id>: <verdict>'", async () => {
    const cleared = gate(9, { verdict: "cleared", title: "Gate 00000009" });
    // The neighbour matches coord's `q` by its phase name (coord does not
    // search titles), so it is a loaded row beside the id hit.
    useServer([
      gate(1, {
        title: "Gate 00000009 neighbour",
        phase_name: "phase 00000009",
      }),
      cleared,
    ]);
    render(<CoordGatesPage />);
    const box = await screen.findByTestId("gates-search");
    fireEvent.change(box, { target: { value: "00000009" } });
    const hit = await screen.findByTestId("gates-id-hit");
    expect(hit.textContent).toBe("Gate 00000009: cleared");
    await waitFor(() =>
      expect(rowIds()).toEqual([expect.stringContaining("neighbour")])
    );
  });

  it("20c: an id hit with an empty table still links to the gate, which opens as the Linked gate", async () => {
    // Break: render the id-hit links only beside loaded rows (review finding 4).
    const cleared = gate(9, { verdict: "cleared", title: "The cleared one" });
    useServer([cleared]);
    render(<CoordGatesPage />);
    const box = await screen.findByTestId("gates-search");
    fireEvent.change(box, { target: { value: cleared.gate_id.slice(0, 8) } });
    await screen.findByTestId("gates-id-outside-filters");
    expect(rowIds()).toHaveLength(0);
    const hit = await screen.findByTestId("gates-id-hit");
    expect(hit.textContent).toBe("Gate 00000009: cleared");
    fireEvent.click(hit);
    const linked = await screen.findByTestId("gates-linked");
    await within(linked).findByText("The cleared one");
  });
});

describe("the Needs-operator chip and view", () => {
  const all = [
    ...Array.from({ length: 50 }, (_, i) => gate(i + 1)),
    approval(100),
    approval(200),
    approval(300),
    approval(400, { muted: true }),
    approval(500, { muted: true }),
  ];

  it("21: the chip sends the four filters, shows matching_total, and sets ?view", async () => {
    // Break: take the chip count from the active view.
    useServer(all);
    render(<CoordGatesPage />);
    await waitFor(() =>
      expect(screen.getByTestId("gates-chip-count").textContent).toBe("3")
    );
    expect(calls()).toContainEqual(
      expect.objectContaining({
        verdict: "open",
        audience: "operator",
        predicateKind: "operator_approval",
        muted: false,
        limit: 1,
      })
    );
    expect(screen.getByTestId("gates-muted-approvals-link").textContent).toBe(
      "2 muted approvals"
    );
    // A search narrows the table, never the chip.
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "Gate number 1" },
    });
    await waitFor(() => expect(listCalls().at(-1)?.q).toBe("Gate number 1"));
    expect(screen.getByTestId("gates-chip-count").textContent).toBe("3");
    fireEvent.click(screen.getByTestId("gates-chip-needs-operator"));
    expect(window.location.search).toContain("view=needs-operator");
  });

  it("21b: a failed chip read is –, a reconnecting one carries *", async () => {
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.limit === 1 && o.muted === false) throw new Error("failed: 500");
      return serve(all, o);
    });
    const { unmount } = render(<CoordGatesPage />);
    await screen.findByTestId("gates-shown-of-matching");
    await waitFor(() =>
      expect(screen.getByTestId("gates-chip-count").textContent).toBe("–")
    );
    unmount();
    coordOverview.mockReset();
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => ({
      ...serve(all, o),
      coord_reconnecting: true,
      coord_error: "x",
      last_good_generated_at: new Date(NOW).toISOString(),
    }));
    render(<CoordGatesPage />);
    await screen.findByTestId("gates-chip-count-stale");
    expect(screen.getByTestId("gates-chip-count").textContent).toBe("3*");
  });

  it("22: the Needs-operator view walks every page and lists the oldest first", async () => {
    // Break: stop after the first page.
    const many = Array.from({ length: 201 }, (_, i) => approval(i + 1));
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      // Pages of 200 even though 500 was asked, so the walk must follow the
      // cursor.
      serve(many, { ...o, limit: Math.min(o.limit ?? 200, 200) })
    );
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(201));
    expect(rowIds()[0]).toMatch(/Gate number 201/);
    const walk = listCalls().filter((c) => c.audience === "operator");
    expect(walk).toHaveLength(2);
    expect(walk[0]).toMatchObject({ limit: 500, muted: false });
    expect(walk[1]?.cursor).toBe("c:200");
    expect(screen.queryByTestId("gates-load-more")).toBeNull();
  });

  it("22b: a Needs-operator walk the server does not continue says so", async () => {
    // Break: break out of the walk without setting pagingStopped.
    const many = Array.from({ length: 201 }, (_, i) => approval(i + 1));
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      // An old backend: pages of 200 and the cursor dropped.
      serve(many, {
        ...o,
        limit: Math.min(o.limit ?? 200, 200),
        cursor: undefined,
      })
    );
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    const n = await screen.findByTestId("gates-cursor-stopped");
    expect(n.textContent).toMatch(/oldest loaded, not the oldest waiting/);
    expect(rowIds()).toHaveLength(200);
  });

  it("23: an approval row leads with its question, what it belongs to, how long it waited, and both answers", async () => {
    // Break: show the gate's title in place of the question.
    useServer([
      ...all,
      approval(600, {
        predicate: {
          kind: "operator_approval",
          prompt: "May the nightly job delete old logs?",
        },
      }),
    ]);
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(4));
    const row = screen.getAllByTestId("gates-table-row")[0]!;
    expect(within(row).getByTestId("gates-question").textContent).toBe(
      "May the nightly job delete old logs?"
    );
    expect(row.textContent).toMatch(/Waiting 10h · plan-600 · phase 600/);
    expect(row.textContent).not.toMatch(/No question was recorded/);
    // Approve and Reject stand in the row (GateActions.test.tsx has them).
    expect(within(row).getByText("act")).toHaveAttribute("data-inline", "true");
    // An approval registered without a question says so.
    expect(rowIds()[1]).toMatch(/Gate number 300.*No question was recorded/);
  });

  it("23b: no ?view= opens the operator's approvals, and All gates is one click away", async () => {
    // Break: default parseView to "all".
    useServer(all);
    searchParams = new URLSearchParams();
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(3));
    expect(listCalls().every((c) => c.audience === "operator")).toBe(true);
    expect(screen.getByTestId("gates-chip-all").textContent).toBe(
      "All gates55 open"
    );
    expect(screen.queryByTestId("summary-open-value")).toBeNull();
    fireEvent.click(screen.getByTestId("gates-chip-all"));
    await waitFor(() => expect(rowIds()).toHaveLength(55));
    expect(window.location.search).toContain("view=all");
    expect(screen.getByTestId("summary-open-value")).toBeInTheDocument();
  });

  it("23c: branch clean-up questions are counted and listed apart from decisions", async () => {
    // Break: list every approval together, or count before the search.
    const cleanup = (n: number, branch: string) =>
      approval(n, {
        plan_slug: null,
        phase_name: null,
        claim_kind: "branch_name",
        resource_key: branch,
        predicate: {
          kind: "operator_approval",
          prompt: `Reap branch acme/shop:${branch}? No session coverage`,
          coverage_probe: {
            verdict: "unknown",
            reason: "head_moved",
            pr_number: 12,
          },
        },
      });
    useServer([approval(1), cleanup(2, "feat/old"), cleanup(3, "feat/older")]);
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    expect(screen.getByTestId("gates-kind-decision").textContent).toBe(
      "Decisions1"
    );
    const other = screen.getByTestId("gates-kind-branch-cleanup");
    expect(other.textContent).toBe("Branch clean-up2");
    expect(screen.queryByTestId("gates-cleanup-note")).toBeNull();
    fireEvent.click(other);
    await waitFor(() => expect(rowIds()).toHaveLength(2));
    expect(rowIds()[0]).toMatch(/Is branch feat\/older in acme\/shop/);
    expect(rowIds()[0]).toMatch(/changed since its pull request closed/);
    expect(
      screen.getAllByRole("link", { name: "Pull request #12" })[0]
    ).toHaveAttribute("href", "https://github.com/acme/shop/pull/12");
    expect(screen.getByTestId("gates-cleanup-note").textContent).toMatch(
      /does not delete the branch/
    );
    // A search whose only match is in the other group points there.
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "plan-1" },
    });
    await waitFor(() => expect(rowIds()).toHaveLength(0));
    fireEvent.click(
      within(screen.getByTestId("gates-table-empty-row")).getByRole("button", {
        name: "Show 1 under Decisions",
      })
    );
    await waitFor(() => expect(rowIds()).toHaveLength(1));
  });

  it("23g: a job to do by hand is listed apart, once, and the three counts add up", async () => {
    // Break: count a job under Decisions too, or drop it from both.
    const ask = (n: number, prompt: string) =>
      approval(n, { predicate: { kind: "operator_approval", prompt } });
    useServer([
      ask(1, "Decision: keep the nightly run?"),
      ask(
        2,
        "Subscribe the GitHub App to `workflow_job` events at /admin/coord/devops, then approve. Why: see https://github.com/settings/apps."
      ),
      ask(3, "Reap branch acme/shop:feat/old? No session coverage"),
    ]);
    searchParams = new URLSearchParams("view=needs-operator");
    const { rerender } = render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    expect(
      ["decision", "by-hand", "branch-cleanup"].map(
        (k) => screen.getByTestId(`gates-kind-${k}`).textContent
      )
    ).toEqual(["Decisions1", "To do by hand1", "Branch clean-up1"]);
    fireEvent.click(screen.getByTestId("gates-kind-by-hand"));
    await waitFor(() => expect(rowIds()[0]).toMatch(/Subscribe the GitHub/));
    expect(rowIds()).toHaveLength(1);
    expect(rowIds()[0]).toMatch(/Waits for it: plan-2 · phase 2/);
    expect(window.location.search).toContain("kind=by-hand");
    const links = within(screen.getByTestId("gates-job-links"));
    expect(
      links.getAllByRole("link").map((a) => a.getAttribute("href"))
    ).toEqual(["/admin/coord/devops", "https://github.com/settings/apps"]);
    // A link to the group opens it without a click.
    fireEvent.click(screen.getByTestId("gates-kind-decision"));
    expect(window.location.search).not.toContain("kind=");
    searchParams = new URLSearchParams("kind=by-hand");
    rerender(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()[0]).toMatch(/Subscribe the GitHub/));
  });

  it("23h: with no job to do by hand there is no button for it, and its link says so", async () => {
    useServer([approval(1)]);
    searchParams = new URLSearchParams("view=needs-operator");
    const { unmount } = render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    expect(screen.queryByTestId("gates-kind-by-hand")).toBeNull();
    unmount();
    searchParams = new URLSearchParams("kind=by-hand");
    render(<CoordGatesPage />);
    expect(
      (await screen.findByText(/No jobs to do by hand wait for you/))
        .textContent
    ).toMatch(/Show 1 under Decisions/);
  });

  it("23e: the kind counts are a dash while coord is down, never 0", async () => {
    // Break: call the set whole when no read answered.
    coordOverview.mockImplementation(async () => ({
      ...legacy([]),
      coord_error: "coord read timed out",
    }));
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    const kind = await screen.findByTestId("gates-kind-decision");
    expect(kind.textContent).toBe("Decisions–, count unknown");
  });

  it("23f: a view switch never draws the old view's gates as questions", async () => {
    // Break: hand the table the previous view's rows while the read is out.
    useServer(all);
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(55));
    coordOverview.mockImplementation(() => new Promise(() => {}));
    fireEvent.click(screen.getByTestId("gates-chip-needs-operator"));
    await screen.findByTestId("gates-empty");
    expect(rowIds()).toHaveLength(0);
    expect(screen.getByTestId("gates-empty").textContent).toMatch(/^Loading/);
    expect(screen.getByTestId("gates-kind-decision").textContent).toMatch(
      /count unknown/
    );
  });

  it("23d: with only clean-up questions left, the page says no decision waits", async () => {
    // Break: fall back to the clean-up list when there is no decision.
    const predicate = {
      kind: "operator_approval",
      prompt: "Reap branch acme/shop:feat/x? No session coverage",
    };
    useServer([
      approval(1, { predicate }),
      approval(2, { predicate, muted: true }),
    ]);
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    const empty = await screen.findByTestId("gates-table-empty-row");
    expect(empty.textContent).toMatch(/^No decisions wait for you\./);
    expect(rowIds()).toHaveLength(0);
    // The muted view claims only what it holds.
    fireEvent.click(await screen.findByTestId("gates-muted-approvals-link"));
    await waitFor(() =>
      expect(screen.getByTestId("gates-table-empty-row").textContent).toMatch(
        /^No muted decisions\./
      )
    );
  });
});

describe("paging state", () => {
  const all = Array.from({ length: 450 }, (_, i) => gate(i + 1));

  it("24: after Load more and an action, page 2 stays and only one by-id read is made", async () => {
    // Break: call load(true) from onActed.
    useServer(all);
    render(<CoordGatesPage />);
    fireEvent.click(await screen.findByTestId("gates-load-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(400));
    const before = listCalls().length;
    const target = all[300]!;
    fireEvent.click(screen.getByTestId(`act-${target.gate_id}`));
    await waitFor(() =>
      expect(calls().filter((c) => c.gateId === target.gate_id)).toHaveLength(1)
    );
    expect(rowIds()).toHaveLength(400);
    expect(listCalls().length).toBe(before);
  });

  it("24b: with two pages loaded, a 45 s tick makes no list request and says it paused", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useServer(all);
    render(<CoordGatesPage />);
    fireEvent.click(await screen.findByTestId("gates-load-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(400));
    const before = listCalls().length;
    await act(async () => {
      vi.advanceTimersByTime(46_000);
    });
    expect(listCalls().length).toBe(before);
    expect(screen.getByTestId("gates-poll-paused").textContent).toMatch(
      /Auto-refresh paused while 2 pages are loaded/
    );
    // Announced: it renders inside the page's persistent live region.
    expect(
      screen.getByTestId("gates-poll-paused").closest('[role="status"]')
    ).toBe(screen.getByTestId("gates-notices"));
  });

  it("24c: a filter change resets to page 1", async () => {
    useServer(all);
    render(<CoordGatesPage />);
    fireEvent.click(await screen.findByTestId("gates-load-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(400));
    fireEvent.click(screen.getByTestId("gates-archived-toggle"));
    await waitFor(() => expect(rowIds()).toHaveLength(200));
    expect(listCalls().at(-1)).toMatchObject({ includeArchived: true });
    expect(listCalls().at(-1)?.cursor).toBeUndefined();
  });

  it("25: cursor_malformed on Load more reloads page 1 with the restart notice", async () => {
    // Break: surface the 400 as a page error.
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.cursor)
        throw new Error(
          'GET /api/v1/admin-dev/overview failed: 400 - {"detail":"{\\"error\\":\\"cursor_malformed\\"}"}'
        );
      return serve(all, o);
    });
    render(<CoordGatesPage />);
    fireEvent.click(await screen.findByTestId("gates-load-more"));
    await screen.findByTestId("gates-cursor-restarted");
    expect(screen.queryByTestId("gates-error")).toBeNull();
    await waitFor(() => expect(rowIds()).toHaveLength(200));
    // The restart pre-empted the "Load more" that failed: its button is usable
    // again (review A1/A15). Break: reset loadingMore only from loadMore's own
    // `finally` when its request is still the newest.
    await waitFor(() =>
      expect(screen.getByTestId("gates-load-more").textContent).toBe(
        "Load more"
      )
    );
    expect(screen.getByTestId("gates-load-more")).not.toBeDisabled();
  });

  it("25h: the restart notice clears when the filters change", async () => {
    // Break: clear the notice only from a manual Refresh (review A8).
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.cursor)
        throw new Error(
          'GET /api/v1/admin-dev/overview failed: 400 - {"detail":"{\\"error\\":\\"cursor_malformed\\"}"}'
        );
      return serve(all, o);
    });
    render(<CoordGatesPage />);
    fireEvent.click(await screen.findByTestId("gates-load-more"));
    await screen.findByTestId("gates-cursor-restarted");
    fireEvent.click(screen.getByTestId("gates-archived-toggle"));
    await waitFor(() =>
      expect(listCalls().at(-1)).toMatchObject({ includeArchived: true })
    );
    await waitFor(() =>
      expect(screen.queryByTestId("gates-cursor-restarted")).toBeNull()
    );
  });

  it("25i: a Needs-operator walk whose cursor coord refuses keeps its pages and says the set is incomplete", async () => {
    // Break: let the walk's cursor_malformed fall into the page error (review A6).
    const many = Array.from({ length: 600 }, (_, i) => approval(i + 1));
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.cursor)
        throw new Error(
          'GET /api/v1/admin-dev/overview failed: 400 - {"detail":"{\\"error\\":\\"cursor_malformed\\"}"}'
        );
      return serve(many, o);
    });
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    await screen.findByTestId("gates-cursor-stopped");
    await waitFor(() => expect(rowIds()).toHaveLength(500));
    expect(screen.queryByTestId("gates-error")).toBeNull();
  });

  const oddEven = Array.from({ length: 450 }, (_, i) => {
    const parity = (i + 1) % 2 ? "odd" : "even";
    return gate(i + 1, {
      title: `${parity} gate ${i + 1}`,
      phase_name: `${parity} phase`,
    });
  });

  it("25c: a Load more that a search pre-empts leaves Load more usable", async () => {
    // Break: reset loadingMore only from loadMore's own `finally`.
    coordOverview.mockImplementation((o: DevOverviewQuery = {}) =>
      o.cursor
        ? new Promise<DevOverview>(() => {})
        : Promise.resolve(serve(oddEven, o))
    );
    render(<CoordGatesPage />);
    fireEvent.click(await screen.findByTestId("gates-load-more"));
    await waitFor(() =>
      expect(screen.getByTestId("gates-load-more").textContent).toBe("Loading…")
    );
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "odd" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
        "200 shown of 225 matching"
      )
    );
    const btn = screen.getByTestId("gates-load-more");
    expect(btn.textContent).toBe("Load more");
    expect(btn).not.toBeDisabled();
  });

  it("25d: Load more while a new search's first page is in flight never continues the old query", async () => {
    // Break: let loadMore take the old rows' filters and cursor (drop the
    // filters-key guard and the button's disabled state).
    let release: () => void = () => {};
    coordOverview.mockImplementation((o: DevOverviewQuery = {}) => {
      if (o.q && !o.gateId && o.limit !== 1)
        return new Promise<DevOverview>((r) => {
          release = () => r(serve(oddEven, o));
        });
      return Promise.resolve(serve(oddEven, o));
    });
    render(<CoordGatesPage />);
    await screen.findByTestId("gates-load-more");
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "odd" },
    });
    await waitFor(() =>
      expect(listCalls().some((c) => c.q === "odd")).toBe(true)
    );
    // The old query's rows are still on screen; their page 2 is not offered.
    const btn = screen.getByTestId("gates-load-more");
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(listCalls().some((c) => c.cursor)).toBe(false);
    await act(async () => {
      release();
    });
    await waitFor(() =>
      expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
        "200 shown of 225 matching"
      )
    );
    expect(rowIds().every((t) => t.includes("odd gate"))).toBe(true);
    expect(listCalls().some((c) => c.cursor && !c.q)).toBe(false);
  });

  it("25e: a failed first read for new filters does not keep the old rows", async () => {
    // Break: keep `list` when the read for new filters fails.
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.verdict === "failed" && o.limit !== 1)
        throw new Error("GET /api/v1/admin-dev/overview failed: 504 - timeout");
      return serve(all, o);
    });
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(200));
    fireEvent.change(screen.getByTestId("gates-filter-verdict"), {
      target: { value: "failed" },
    });
    await screen.findByTestId("gates-error");
    await waitFor(() => expect(rowIds()).toHaveLength(0));
    expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
      "Nothing loaded for these filters: the read failed"
    );
    // The controls stay, so the operator can change the filter back.
    expect(screen.getByTestId("gates-search")).toBeInTheDocument();
    expect(screen.queryByTestId("gates-load-more")).toBeNull();
    expect(document.body.textContent).not.toMatch(/No gates match/);
  });

  it("25g: Load more does not abort a manual Refresh still loading", async () => {
    // Break: drop the Refresh arm of Load more's disabled state and of its
    // guard (review A2) — the refresh is aborted and Refresh stays disabled.
    let release: () => void = () => {};
    coordOverview.mockImplementation((o: DevOverviewQuery = {}) => {
      if (o.refresh && !o.gateId && o.limit !== 1)
        return new Promise<DevOverview>((r) => {
          release = () => r(serve(all, o));
        });
      return Promise.resolve(serve(all, o));
    });
    render(<CoordGatesPage />);
    await screen.findByTestId("gates-load-more");
    await waitFor(() =>
      expect(screen.getByTestId("gates-refresh")).not.toBeDisabled()
    );
    fireEvent.click(screen.getByTestId("gates-refresh"));
    await waitFor(() => expect(listCalls().some((c) => c.refresh)).toBe(true));
    const btn = screen.getByTestId("gates-load-more");
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(listCalls().some((c) => c.cursor)).toBe(false);
    await act(async () => {
      release();
    });
    await waitFor(() =>
      expect(screen.getByTestId("gates-refresh")).not.toBeDisabled()
    );
    expect(rowIds()).toHaveLength(200);
    const after = screen.getByTestId("gates-load-more");
    expect(after.textContent).toBe("Load more");
    expect(after).not.toBeDisabled();
  });

  it("25f: page 2 lands below page 1 (the default order is the loaded order)", async () => {
    // Break: default the table's sort to "Age (oldest first)".
    useServer(all);
    render(<CoordGatesPage />);
    fireEvent.click(await screen.findByTestId("gates-load-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(400));
    // A row reads its title, then its short id: gate 1 is 00000001, gate 201
    // is 000000c9.
    expect(rowIds()[0]).toMatch(/^Gate number 100000001/);
    expect(rowIds()[200]).toMatch(/^Gate number 201000000c9/);
  });

  it("26/27: page-derived counts name the loaded population", async () => {
    // Break: drop the label.
    const rows = all.map((g, i) =>
      i % 100 === 0
        ? {
            ...g,
            shadow_reap_signal: "plan-abandoned: x",
            continuation_consumed_outcome: "spawn_failed",
            continuation_consumed_at: new Date(NOW).toISOString(),
            continuation_dispatched_at: new Date(NOW).toISOString(),
            continuation_spawn: { skill: "x" },
          }
        : g
    );
    useServer(rows);
    render(<CoordGatesPage />);
    fireEvent.click(await screen.findByTestId("gates-load-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(400));
    expect(screen.getByTestId("shadow-reap-loaded-note").textContent).toBe(
      "in the 400 loaded"
    );
    // Beside the tenant-wide counts, the continuation strip names its rows.
    expect(screen.getByTestId("summary-open-value")).toBeInTheDocument();
    const strip = screen.getByTestId("gates-continuation-summary");
    expect(strip.textContent).toContain("in the 400 loaded");
  });
});

describe("select, empty states, order and frozen anchors", () => {
  it("28: the verdict select offers every verdict under the open default", async () => {
    // Break: derive options from the loaded rows.
    useServer([gate(1)]);
    render(<CoordGatesPage />);
    const select = (await screen.findByTestId(
      "gates-filter-verdict"
    )) as HTMLSelectElement;
    expect(select.value).toBe("open");
    expect(Array.from(select.options).map((o) => o.value)).toEqual(
      expect.arrayContaining([
        "open",
        "cleared",
        "failed",
        "misconfigured",
        "withdrawn",
      ])
    );
  });

  it("29: the three empty states, each on gates-empty / gates-empty-state", async () => {
    // Break: render "No gates match these filters" under the default view.
    useServer([]);
    const a = render(<CoordGatesPage />);
    let el = await screen.findByTestId("gates-empty");
    expect(el.textContent).toBe("No open gates in this tenant");
    expect(el.getAttribute("data-content-id")).toBe("gates-empty-state");
    a.unmount();

    useServer([gate(1)]);
    const b = render(<CoordGatesPage />);
    fireEvent.change(await screen.findByTestId("gates-search"), {
      target: { value: "zzz" },
    });
    el = await screen.findByTestId("gates-empty");
    expect(el.textContent).toBe("No gates match these filters");
    b.unmount();

    coordOverview.mockReset();
    coordOverview.mockImplementation(async () => legacy([]));
    render(<CoordGatesPage />);
    el = await screen.findByTestId("gates-empty");
    expect(el.textContent).toBe("No gates returned");
    expect(screen.getByTestId("gates-skew-notice")).toBeInTheDocument();
  });

  it("29c: an empty chip view says nothing waits, not that filters matched nothing", async () => {
    // Break: fall through to "No gates match these filters" in a chip view.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useServer([]);
    searchParams = new URLSearchParams("view=needs-operator");
    const a = render(<CoordGatesPage />);
    let el = await screen.findByTestId("gates-empty");
    expect(el.textContent).toBe("No approvals are waiting on an operator");
    a.unmount();

    searchParams = new URLSearchParams("view=muted-approvals");
    const b = render(<CoordGatesPage />);
    el = await screen.findByTestId("gates-empty");
    expect(el.textContent).toBe(
      "No muted approvals are waiting on an operator"
    );
    b.unmount();

    // A typed search does not empty a chip view (it never reaches the
    // server there): the empty set still says nothing waits.
    useServer([]);
    searchParams = new URLSearchParams("view=needs-operator");
    const c = render(<CoordGatesPage />);
    await screen.findByTestId("gates-empty");
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "zzz" },
    });
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByTestId("gates-empty").textContent).toBe(
      "No approvals are waiting on an operator"
    );
    c.unmount();

    // A walk that did not finish (an empty first page carrying a cursor,
    // then coord down) is not an answer: nothing is said to be waiting.
    coordOverview.mockReset();
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.audience === "operator" && o.limit !== 1) {
        if (o.cursor)
          return {
            ...legacy([]),
            counts: COUNTS,
            coord_error: "coord read timed out",
          };
        return { ...serve([], o), next_cursor: "c:0", truncated: true };
      }
      return serve([], o);
    });
    searchParams = new URLSearchParams("view=needs-operator");
    const d = render(<CoordGatesPage />);
    await screen.findByTestId("gates-walk-interrupted");
    expect(screen.getByTestId("gates-empty").textContent).toBe(
      "No approvals loaded: the set did not finish loading"
    );
    d.unmount();

    // A last page coord marks truncated, with no cursor to continue, left
    // matching approvals unread: that is not "nothing waits" either.
    coordOverview.mockReset();
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      o.audience === "operator" && o.limit !== 1
        ? { ...serve([], o), truncated: true, next_cursor: null }
        : serve([], o)
    );
    searchParams = new URLSearchParams("view=needs-operator");
    const e = render(<CoordGatesPage />);
    expect((await screen.findByTestId("gates-empty")).textContent).toBe(
      "No approvals loaded: the set did not finish loading"
    );
    e.unmount();

    // While the chip's own walk is in flight, an earlier empty All-view read
    // does not stand in for it.
    let release: () => void = () => {};
    const pending = new Promise<void>((r) => (release = r));
    coordOverview.mockReset();
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.audience === "operator" && o.limit !== 1) await pending;
      return serve([], o);
    });
    searchParams = new URLSearchParams("view=all");
    render(<CoordGatesPage />);
    expect((await screen.findByTestId("gates-empty")).textContent).toBe(
      "No open gates in this tenant"
    );
    fireEvent.click(screen.getByTestId("gates-chip-needs-operator"));
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    // The All view's answer is not the chip's: the page says it is loading.
    expect(screen.getByTestId("gates-empty").textContent).toBe(
      "Loading gates for these filters…"
    );
    await act(async () => {
      release();
    });
    const answer = await screen.findByTestId("gates-empty");
    expect(answer.textContent).toBe("No approvals are waiting on an operator");
    // Said from the page's persistent status region (mounted before any read
    // answered), so the answer is announced; the visible copy is not a region.
    const said = screen.getByTestId("gates-empty-status");
    expect(said).toHaveAttribute("role", "status");
    expect(said.textContent).toBe("No approvals are waiting on an operator");
    expect(answer.closest('[role="status"]')).toBeNull();
  });

  it("29e: the empty-state status region exists before the first read answers", async () => {
    // Break: mount the empty-state region with its first answer.
    let release: () => void = () => {};
    const pending = new Promise<void>((r) => (release = r));
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      await pending;
      return serve([], o);
    });
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    const region = screen.getByTestId("gates-empty-status");
    expect(region.textContent).toBe("");
    await act(async () => {
      release();
    });
    await waitFor(() =>
      expect(region.textContent).toBe("No approvals are waiting on an operator")
    );
    expect(screen.getByTestId("gates-empty-status")).toBe(region);
  });

  it("29f: a walk whose last page is truncated with no cursor says the set is incomplete", async () => {
    // Break: leave the walk complete when the last page is truncated.
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      o.audience === "operator" && o.limit !== 1
        ? { ...serve([approval(1)], o), truncated: true, next_cursor: null }
        : serve([approval(1)], o)
    );
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    expect(screen.getByTestId("gates-cursor-stopped")).toBeInTheDocument();
  });

  it("29d: a walk with a kept last-good page anywhere in it says it is reconnecting", async () => {
    // Break: take the walk's staleness from its last page alone, or stamp it
    // with the first or newest kept read rather than the oldest.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    const many = Array.from({ length: 401 }, (_, i) => approval(i + 1));
    const keptAt: Record<string, number> = { "": 300_000, "c:200": 600_000 };
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      const env = serve(many, { ...o, limit: Math.min(o.limit ?? 200, 200) });
      const ago = keptAt[o.cursor ?? ""];
      // Page 1 is kept from 5 min ago, page 2 from 10 min ago, page 3 fresh.
      return o.audience === "operator" && o.limit !== 1 && ago !== undefined
        ? {
            ...env,
            coord_reconnecting: true,
            last_good_generated_at: new Date(NOW - ago).toISOString(),
          }
        : env;
    });
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(401));
    expect(screen.getByTestId("gates-coord-reconnecting").textContent).toMatch(
      /showing data from 10m( \d+s)? ago/
    );
  });

  it("29g: a walk whose kept stamp does not parse reads 'of unknown age', not the newest read's", async () => {
    // Break: date the notice by `generated_at` when no kept stamp is readable
    // (review 22 A1).
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    const many = Array.from({ length: 201 }, (_, i) => approval(i + 1));
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      const env = serve(many, { ...o, limit: Math.min(o.limit ?? 200, 200) });
      return o.audience === "operator" && o.limit !== 1 && !o.cursor
        ? {
            ...env,
            coord_reconnecting: true,
            last_good_generated_at: "not a time",
          }
        : { ...env, generated_at: new Date(NOW).toISOString() };
    });
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(201));
    expect(screen.getByTestId("gates-coord-reconnecting").textContent).toMatch(
      /showing data of unknown age\./
    );
  });

  it("20d: while rows for a new search load, an id hit is not said to be outside the filters", async () => {
    // Break: announce the outside-filters hint whatever the rows answer
    // (review 22 A2).
    const cleared = gate(9, { verdict: "cleared" });
    const prefix = cleared.gate_id.slice(0, 8);
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      o.q ? new Promise(() => {}) : serve([cleared], o)
    );
    render(<CoordGatesPage />);
    const box = await screen.findByTestId("gates-search");
    await waitFor(() =>
      expect(screen.getByTestId("gates-empty-status").textContent).toBe(
        "No open gates in this tenant"
      )
    );
    fireEvent.change(box, { target: { value: prefix } });
    await screen.findByTestId("gates-id-hit");
    expect(screen.getByTestId("gates-empty-status").textContent).toBe(
      "Loading gates for these filters…"
    );
    expect(screen.queryByTestId("gates-id-outside-filters")).toBeNull();
  });

  it("29b: an empty default view whose count failed still reads as empty", async () => {
    // Break: require matching_total 0 for the unfiltered empty text (review A7).
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => ({
      ...serve([], o),
      matching_total: null,
    }));
    render(<CoordGatesPage />);
    const el = await screen.findByTestId("gates-empty");
    expect(el.textContent).toBe("No open gates in this tenant");
  });

  it("30: page order — chip row, linked gate, search, note, table, summary", async () => {
    // Break: render SummaryCards first.
    const g = gate(3);
    useServer([gate(1), gate(2), g]);
    searchParams = new URLSearchParams(`view=all&gate=${g.gate_id}`);
    render(<CoordGatesPage />);
    await screen.findByTestId("gates-linked-head");
    const order = [
      "gates-chip-row",
      "gates-linked",
      "gates-search",
      "gates-shown-of-matching",
      "gates-table-row",
      "summary-open-value",
    ].map((id) =>
      id === "gates-table-row"
        ? screen
            .getAllByTestId(id)
            .find((r) => !r.closest('[data-testid="gates-linked"]'))!
        : screen.getByTestId(id)
    );
    for (let i = 1; i < order.length; i++) {
      expect(
        order[i - 1]!.compareDocumentPosition(order[i]!) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    }
  });

  it("32: the frozen data-testids survive", async () => {
    // Break: rename gates-search.
    useServer([gate(1)]);
    render(<CoordGatesPage />);
    expect(await screen.findByTestId("gates-search")).toBeInTheDocument();
    expect(screen.getAllByTestId("gates-table-row").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId("gates-maintenance"));
    expect(screen.getByTestId("gates-would-reap-toggle")).toBeInTheDocument();
    expect(screen.getByTestId("gates-run-sweep")).toBeInTheDocument();
  });
});

describe("what the count and the empty row may claim (review findings)", () => {
  it("33: in the skew fallback the count follows the table's own search narrowing", async () => {
    // Break: pass the skew count note as a fixed node built from the page's
    // rows (it then reads "200 of 200 gates loaded" while 11 rows show).
    coordOverview.mockImplementation(async () =>
      legacy(Array.from({ length: 200 }, (_, i) => gate(i + 1)))
    );
    render(<CoordGatesPage />);
    await screen.findByTestId("gates-skew-notice");
    expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
      "200 of 200 gates loaded"
    );
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "number 17" },
    });
    // "Gate number 17" and "Gate number 170" … "179".
    await waitFor(() => expect(rowIds()).toHaveLength(11));
    expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
      "11 of 200 gates loaded"
    );
  });

  it("34: with no Load more (verdict All does not page) the empty row says to pick a verdict", async () => {
    // Break: say "load more to look further" whenever more match on the server.
    useServer(Array.from({ length: 250 }, (_, i) => gate(i + 1)));
    render(<CoordGatesPage />);
    await screen.findByTestId("gates-load-more");
    fireEvent.change(screen.getByTestId("gates-filter-verdict"), {
      target: { value: "__all__" },
    });
    await waitFor(() =>
      expect(screen.queryByTestId("gates-load-more")).toBeNull()
    );
    await waitFor(() => expect(rowIds()).toHaveLength(200));
    fireEvent.change(screen.getByTestId("gates-filter-continuation"), {
      target: { value: "deferred" },
    });
    const empty = await screen.findByTestId("gates-table-empty-row");
    expect(empty.textContent).toMatch(/pick a Verdict to page through them/);
    expect(empty.textContent).not.toMatch(/load more/i);
  });

  it("34b: with Load more on screen the empty row points at it", async () => {
    // Break: drop the Load more arm of the empty-row message.
    useServer(Array.from({ length: 250 }, (_, i) => gate(i + 1)));
    render(<CoordGatesPage />);
    await screen.findByTestId("gates-load-more");
    fireEvent.change(screen.getByTestId("gates-filter-continuation"), {
      target: { value: "deferred" },
    });
    const empty = await screen.findByTestId("gates-table-empty-row");
    expect(empty.textContent).toMatch(/load more to look further\.$/);
  });
});

describe("review round 7: counts, confirmed rows, the Linked poll, chip-view search", () => {
  it("35: a failed count (matching_total null) is an unknown count, not version skew", async () => {
    // Break: require a numeric `matching_total` in hasPagingKeys (the page
    // then calls a filtered page unfiltered and hides Load more).
    const rows = Array.from({ length: 250 }, (_, i) => gate(i + 1));
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => ({
      ...serve(rows, o),
      matching_total: null,
    }));
    const { unmount } = render(<CoordGatesPage />);
    await waitFor(() =>
      expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
        "200 shown; the server could not count how many match"
      )
    );
    expect(screen.queryByTestId("gates-skew-notice")).toBeNull();
    fireEvent.click(screen.getByTestId("gates-load-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(250));
    unmount();

    // A by-id read that finds nothing is still "not found" (not "this server
    // cannot look up a gate by id").
    searchParams = new URLSearchParams("gate=deadbeef");
    render(<CoordGatesPage />);
    const nf = await screen.findByTestId("gates-linked-not-found");
    expect(nf.textContent).toBe("No gate deadbeef in this tenant");
  });

  it("36: a list answer read before an action's fresh re-read does not put the pre-action row back", async () => {
    // Break: set the list from the answer's rows without the confirmed
    // overlay (review finding 2: the backend's 30 s cache replays the page).
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const target = approval(5, { title: "The approval" });
    const before = [approval(1), target];
    const after = [approval(1), { ...target, verdict: "cleared" as const }];
    const T0 = new Date(NOW).toISOString();
    const T1 = new Date(NOW + 10_000).toISOString();
    let acted = false;
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      // The re-read by id bypasses the cache and sees the decision; every
      // list read is the cached pre-action envelope, with its original time.
      o.gateId && acted
        ? { ...serve(after, o), generated_at: T1 }
        : { ...serve(before, o), generated_at: T0 }
    );
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(2));
    acted = true;
    fireEvent.click(screen.getByTestId(`act-${target.gate_id}`));
    const rowOf = () =>
      screen
        .getAllByTestId("gates-table-row")
        .find((r) => r.textContent?.includes("The approval"))!;
    await waitFor(() => expect(rowOf().textContent).toMatch(/Cleared/i));
    const lists = listCalls().length;
    await act(async () => {
      vi.advanceTimersByTime(46_000);
    });
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(lists));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(rowOf().textContent).toMatch(/Cleared/i);
  });

  it("37: the poll re-reads a fresh Linked gate, so a decision made elsewhere shows", async () => {
    // Break: re-read the Linked gate only while its reading needs one.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rows = [gate(1), approval(2, { title: "Linked approval" })];
    const id = rows[1]!.gate_id;
    useServer(rows);
    searchParams = new URLSearchParams(`gate=${id}`);
    render(<CoordGatesPage />);
    await within(await screen.findByTestId("gates-linked")).findByText(
      "Linked approval"
    );
    rows[1] = { ...rows[1]!, verdict: "cleared" };
    await act(async () => {
      vi.advanceTimersByTime(46_000);
    });
    await waitFor(() =>
      expect(
        within(screen.getByTestId("gates-linked")).getByTestId(
          "gates-table-row"
        ).textContent
      ).toMatch(/Cleared/i)
    );
  });

  it("37b: a poll re-read of the Linked gate that fails keeps it on screen, decisions withheld", async () => {
    // Break: replace the reading with the failure (or keep it fresh).
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const target = approval(2, { title: "Linked approval" });
    let failing = false;
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (failing && o.gateId)
        throw new Error("GET overview failed: 504 - timeout");
      return serve([gate(1), target], o);
    });
    searchParams = new URLSearchParams(`gate=${target.gate_id}`);
    render(<CoordGatesPage />);
    await within(await screen.findByTestId("gates-linked")).findByText(
      "Linked approval"
    );
    expect(
      within(screen.getByTestId("gates-linked")).getByTestId(
        `act-${target.gate_id}`
      )
    ).toBeInTheDocument();
    failing = true;
    await act(async () => {
      vi.advanceTimersByTime(46_000);
    });
    await screen.findByTestId("gates-linked-stale");
    const linked = screen.getByTestId("gates-linked");
    expect(within(linked).getByText("Linked approval")).toBeInTheDocument();
    expect(within(linked).queryByTestId(`act-${target.gate_id}`)).toBeNull();
    // The status region announces the change (decisions now withheld).
    expect(screen.getByTestId("gates-linked-status").textContent).toMatch(
      /may be out of date/
    );
    // The visible head stays exposed and does not repeat the stale wording
    // (the panel's stale paragraph says it on screen).
    const headEl = screen.getByTestId("gates-linked-head");
    expect(headEl.textContent).not.toMatch(/may be out of date/);
    expect(headEl.closest('[aria-hidden="true"]')).toBeNull();
    expect(
      within(headEl)
        .getByText(/^Linked gate /)
        .closest('[aria-hidden="true"]')
    ).toBeNull();
  });

  it("38: the count note counts what the table shows after its own Kind filter", async () => {
    // Break: build the note from the loaded row count alone.
    useServer([
      gate(1),
      gate(2),
      gate(3, { progress: { ...gate(3).progress, basis: "sql_count" } }),
    ]);
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(3));
    expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
      "3 shown of 3 matching"
    );
    fireEvent.change(screen.getByTestId("gates-filter-basis"), {
      target: { value: "sql_count" },
    });
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
      "1 shown of 3 loaded (3 matching)"
    );
    // The approvals have no Kind select: the one left set does not narrow them.
    useServer([approval(1), approval(2)]);
    fireEvent.click(screen.getByTestId("gates-chip-needs-operator"));
    await waitFor(() => expect(rowIds()).toHaveLength(2));
    expect(screen.queryByTestId("gates-filter-basis")).toBeNull();
    expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
      "2 shown, oldest first"
    );
  });

  it("39: in the skew fallback the decision view says 'oldest loaded', never 'oldest first'", async () => {
    // Break: say "oldest first" in every decision view.
    coordOverview.mockImplementation(async () =>
      legacy([approval(1), approval(2)])
    );
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    const notice = await screen.findByTestId("gates-skew-notice");
    expect(notice.textContent).toMatch(/oldest loaded, not the oldest waiting/);
    expect(
      screen.getByTestId("gates-shown-of-matching").textContent
    ).not.toMatch(/oldest first/);
  });

  it("40: the Needs-operator search runs over the loaded set, the approval prompt included", async () => {
    // Break: send `q` to the server in the chip views (they hold their whole
    // set, so the search narrows it on the page and sends no request).
    const rows = [
      approval(1, { measures: "operator approval: `ship the gates page`" }),
      approval(2, { measures: "operator approval: `rotate the keys`" }),
    ];
    useServer(rows);
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(2));
    const lists = listCalls().length;
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "gates page" },
    });
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    expect(rowIds()[0]).toMatch(/Gate number 1Waiting/);
    // Past the debounce: no list read was sent for the search.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    expect(listCalls().length).toBe(lists);
    expect(listCalls().some((c) => c.q)).toBe(false);
    expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
      "1 shown, oldest first"
    );
  });
});

describe("review round 8: confirmed rows, unknown counts, chip views, outages, skew", () => {
  it("41: a by-id answer that caught up does not end the overlay for a cached list page", async () => {
    // Break: forget a confirmed row on the first answer read after it
    // (overlayConfirmed's old `caughtUp`), so the quiet Linked re-read ends
    // the overlay before the list poll's cached page lands.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const target = approval(5, { title: "The approval" });
    const before = [approval(1), target];
    const after = [approval(1), { ...target, verdict: "cleared" as const }];
    const T0 = new Date(NOW).toISOString();
    const T1 = new Date(NOW + 10_000).toISOString();
    let acted = false;
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      // Every by-id read after the action sees it; every list read is the
      // page another tab cached before it, with its original time.
      o.gateId && acted
        ? { ...serve(after, o), generated_at: T1 }
        : { ...serve(before, o), generated_at: T0 }
    );
    searchParams = new URLSearchParams(
      `view=needs-operator&gate=${target.gate_id}`
    );
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(2));
    const linked = await screen.findByTestId("gates-linked");
    await within(linked).findByText("The approval");
    acted = true;
    fireEvent.click(within(linked).getByTestId(`act-${target.gate_id}`));
    const listRow = () =>
      screen
        .getAllByTestId("gates-table-row")
        .filter((r) => !r.closest('[data-testid="gates-linked"]'))
        .find((r) => r.textContent?.includes("The approval"))!;
    await waitFor(() => expect(listRow().textContent).toMatch(/Cleared/i));
    const lists = listCalls().length;
    const byId = calls().filter((c) => c.gateId).length;
    await act(async () => {
      vi.advanceTimersByTime(46_000);
    });
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(lists));
    expect(calls().filter((c) => c.gateId).length).toBeGreaterThan(byId);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(listRow().textContent).toMatch(/Cleared/i);
  });

  it("42: a muted count the page could not read keeps the link, said unknown", async () => {
    // Break: render the link only for a positive count.
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.limit === 1 && o.muted === true) throw new Error("failed: 504");
      return serve([approval(1), approval(2, { muted: true })], o);
    });
    render(<CoordGatesPage />);
    await waitFor(() =>
      expect(screen.getByTestId("gates-chip-count").textContent).toBe("1")
    );
    const link = await screen.findByTestId("gates-muted-approvals-link");
    expect(link.textContent).toBe("Muted approvals (count unknown)");
    fireEvent.click(link);
    expect(window.location.search).toContain("view=muted-approvals");
    await waitFor(() => expect(rowIds()).toHaveLength(1));
  });

  it("42b: a counted zero hides the muted link", async () => {
    useServer([approval(1)]);
    render(<CoordGatesPage />);
    await waitFor(() =>
      expect(screen.getByTestId("gates-chip-count").textContent).toBe("1")
    );
    expect(screen.queryByTestId("gates-muted-approvals-link")).toBeNull();
  });

  it("43: Archived and Would-reap left on in the All view do not narrow the Needs-operator set", async () => {
    // Break: apply the toggles in filtersForView for every view.
    const rows = [gate(1), approval(2), approval(3), approval(4)];
    useServer(rows);
    render(<CoordGatesPage />);
    await waitFor(() =>
      expect(screen.getByTestId("gates-chip-count").textContent).toBe("3")
    );
    fireEvent.click(screen.getByTestId("gates-archived-toggle"));
    fireEvent.click(screen.getByTestId("gates-maintenance"));
    fireEvent.click(screen.getByTestId("gates-would-reap-toggle"));
    await waitFor(() => expect(listCalls().at(-1)?.wouldReap).toBe(true));
    fireEvent.click(screen.getByTestId("gates-chip-needs-operator"));
    await waitFor(() => expect(rowIds()).toHaveLength(3));
    const walk = listCalls().at(-1)!;
    expect(walk.audience).toBe("operator");
    expect(walk.includeArchived).toBeUndefined();
    expect(walk.wouldReap).toBeUndefined();
    expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
      "3 shown, oldest first"
    );
    const archived = screen.getByTestId("gates-archived-toggle");
    expect(archived).toBeDisabled();
    expect(archived.textContent).toBe("Archived: on (not in this view)");
    expect(screen.getByTestId("gates-would-reap-toggle")).toBeDisabled();
  });

  it("44: the chip counts keep polling while the list poll is paused", async () => {
    // Break: read the chips only when the list poll runs.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rows = [...Array.from({ length: 450 }, (_, i) => gate(i + 1))];
    rows.push(approval(1000));
    useServer(rows);
    render(<CoordGatesPage />);
    await waitFor(() =>
      expect(screen.getByTestId("gates-chip-count").textContent).toBe("1")
    );
    fireEvent.click(await screen.findByTestId("gates-load-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(400));
    await screen.findByTestId("gates-poll-paused");
    rows.push(approval(1001), approval(1002));
    const lists = listCalls().length;
    await act(async () => {
      vi.advanceTimersByTime(46_000);
    });
    await waitFor(() =>
      expect(screen.getByTestId("gates-chip-count").textContent).toBe("3")
    );
    expect(listCalls().length).toBe(lists);
    expect(rowIds()).toHaveLength(400);
  });

  it("45: an All-view search finds an approval by its question on the server, and says what it does not search", async () => {
    // Break: drop the scope hint, or name an approval's question as
    // unsearchable (coord's q matches `predicate.prompt`).
    const rows = [
      gate(1, { measures: "pr merged: `ship the gates page`" }),
      approval(2, {
        measures: "operator approval: `ship the gates page`",
        predicate: { kind: "operator_approval", prompt: "ship the gates page" },
      }),
    ];
    useServer(rows);
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(2));
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "Ship the GATES" },
    });
    await waitFor(() => expect(listCalls().some((c) => c.q)).toBe(true));
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    expect(rowIds()[0]).toMatch(/operator approval: `ship the gates page`/);
    const hint = screen.getByTestId("gates-search-scope");
    expect(hint.closest('[role="status"]')).toBe(
      screen.getByTestId("gates-notices")
    );
    expect(hint.textContent).toMatch(/an approval's question/);
    expect(hint.textContent).toMatch(
      /not the measures line of other gate kinds/
    );
  });

  it("46: a Load more answered by coord-down keeps the cursor and says coord is unavailable", async () => {
    // Break: treat the coord-down envelope as a dropped cursor.
    const rows = Array.from({ length: 450 }, (_, i) => gate(i + 1));
    let down = true;
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.cursor && down)
        return {
          ...legacy([]),
          counts: COUNTS,
          coord_error: "coord read timed out",
        };
      return serve(rows, o);
    });
    render(<CoordGatesPage />);
    fireEvent.click(await screen.findByTestId("gates-load-more"));
    const n = await screen.findByTestId("gates-load-more-unavailable");
    expect(n.textContent).toMatch(/coord read timed out/);
    expect(screen.queryByTestId("gates-cursor-stopped")).toBeNull();
    expect(rowIds()).toHaveLength(200);
    down = false;
    fireEvent.click(screen.getByTestId("gates-load-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(400));
    expect(screen.queryByTestId("gates-load-more-unavailable")).toBeNull();
  });

  it("46b: a Needs-operator walk interrupted by coord-down blames coord, not paging", async () => {
    // Break: treat the coord-down envelope as a dropped cursor in the walk.
    const many = Array.from({ length: 201 }, (_, i) => approval(i + 1));
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.cursor)
        return {
          ...legacy([]),
          counts: COUNTS,
          coord_error: "coord read timed out",
        };
      return serve(many, { ...o, limit: Math.min(o.limit ?? 200, 200) });
    });
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    const n = await screen.findByTestId("gates-walk-interrupted");
    expect(n.textContent).toMatch(/coord read timed out/);
    expect(n.textContent).toMatch(/oldest loaded, not the oldest waiting/);
    expect(screen.queryByTestId("gates-cursor-stopped")).toBeNull();
    expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
      "200 shown, oldest loaded first"
    );
    // The set is not whole, so its count is a floor.
    expect(screen.getByTestId("gates-kind-decision").textContent).toBe(
      "Decisions200+"
    );
  });

  it("49: a search in a Needs-operator view that did not load every approval never claims 'no match'", async () => {
    // Break: drop the incomplete-walk arm of the empty row (the table then
    // says "No gates match the current filters" for a set it did not load).
    const many = Array.from({ length: 201 }, (_, i) => approval(i + 1));
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      // An old backend: pages of 200 and the cursor dropped.
      serve(many, {
        ...o,
        limit: Math.min(o.limit ?? 200, 200),
        cursor: undefined,
      })
    );
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    await screen.findByTestId("gates-cursor-stopped");
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "no approval says this" },
    });
    const row = await screen.findByTestId("gates-empty-incomplete-walk");
    expect(row.textContent).toMatch(/^None of the 200 loaded approvals match/);
    expect(row.textContent).toMatch(/not every approval is loaded/);
    expect(row.textContent).toMatch(/older approval may match on the server/);
    expect(screen.getByTestId("gates-table-empty-row").textContent).not.toMatch(
      /No gates match/
    );
  });

  it(
    "49b: a capped Needs-operator walk names how much it searched",
    async () => {
      // Break: drop the walkCapped wording (or the arm).
      const many = Array.from({ length: 2001 }, (_, i) => approval(i + 1));
      useServer(many);
      searchParams = new URLSearchParams("view=needs-operator");
      render(<CoordGatesPage />);
      await screen.findByTestId(
        "gates-walk-capped",
        {},
        { timeout: WALK_WAIT_MS }
      );
      fireEvent.change(screen.getByTestId("gates-search"), {
        target: { value: "no approval says this" },
      });
      const row = await screen.findByTestId(
        "gates-empty-incomplete-walk",
        {},
        { timeout: WALK_WAIT_MS }
      );
      expect(row.textContent).toMatch(
        /Only the newest 2000 of 2001 approvals are loaded, so an older approval may match/
      );
    },
    Math.max(30_000, LIMITS.testMs)
  );

  it("47: under skew an id search the server could not look up says so, never 'no match'", async () => {
    // Break: render nothing for an unsupported by-id reading, or leave the
    // table's default empty row under skew.
    coordOverview.mockImplementation(async () =>
      legacy(Array.from({ length: 5 }, (_, i) => gate(i + 1)))
    );
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(5));
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "14b35d13" },
    });
    const note = await screen.findByTestId("gates-id-lookup");
    expect(note.textContent).toBe(
      "This server cannot look up a gate by id yet, so 14b35d13 was searched as text only."
    );
    const empty = await screen.findByTestId("gates-table-empty-row");
    expect(empty.textContent).toMatch(/did not confirm it applied them/);
    expect(empty.textContent).not.toMatch(/No gates match the current filters/);
  });

  it("47b: a timed-out id lookup says so; Refresh re-runs it", async () => {
    let fail = true;
    const rows = [gate(1)];
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.gateId && fail) throw new Error("GET overview failed: 504 - x");
      return serve(rows, o);
    });
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "deadbeef" },
    });
    const note = await screen.findByTestId("gates-id-lookup");
    expect(note.textContent).toMatch(/timed out/);
    fail = false;
    fireEvent.click(screen.getByTestId("gates-refresh"));
    await waitFor(() =>
      expect(screen.getByTestId("gates-id-lookup").textContent).toBe(
        "No gate id starts with deadbeef in this tenant."
      )
    );
  });

  it("48: a search longer than the backend's bound is cut, never a 422", async () => {
    // Break: send the search text uncut.
    useServer([gate(1)]);
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    const input = screen.getByTestId("gates-search") as HTMLInputElement;
    expect(input.maxLength).toBe(200);
    fireEvent.change(input, { target: { value: "y".repeat(250) } });
    await waitFor(() => expect(listCalls().at(-1)?.q).toBe("y".repeat(200)));
  });
});

describe("review round 9: Load more counts, id-lookup refresh", () => {
  it("50: a Load more whose count failed keeps the count page 1 made", async () => {
    // Break: store the later page's `matching_total` as it came (null), as
    // Load more did, so a counted set turns 'could not count'.
    const rows = Array.from({ length: 450 }, (_, i) => gate(i + 1));
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      o.cursor ? { ...serve(rows, o), matching_total: null } : serve(rows, o)
    );
    render(<CoordGatesPage />);
    await waitFor(() =>
      expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
        "200 shown of 450 matching"
      )
    );
    fireEvent.click(screen.getByTestId("gates-load-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(400));
    expect(screen.getByTestId("gates-shown-of-matching").textContent).toBe(
      "400 shown of 450 matching"
    );
  });

  it("50b: a Load more answered fresh after a kept page 1 keeps the reconnecting notice", async () => {
    // Break: take the loaded set's staleness from the newest page alone
    // (review 23 A2), promise automatic recovery while the poll is paused, or
    // poll at the reconnect cadence while paused (review 24 A1), or name a
    // control that is not on screen, or spin while nothing re-reads
    // (review 25), or paint amber while nothing re-reads (review 26).
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    const rows = Array.from({ length: 450 }, (_, i) => gate(i + 1));
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      o.cursor || o.limit === 1
        ? serve(rows, o)
        : {
            ...serve(rows, o),
            coord_reconnecting: true,
            last_good_generated_at: new Date(NOW - 300_000).toISOString(),
          }
    );
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(200));
    // One page, Auto on: the poll re-reads page 1, so the notice may promise
    // recovery and spin.
    const first = screen.getByTestId("gates-coord-reconnecting");
    expect(first.textContent).toMatch(/^Reconnecting to coord/);
    expect(first.textContent).toMatch(/This recovers automatically\./);
    expect(first).toHaveAttribute("data-recovers", "auto");
    expect(first.querySelector("svg")).toHaveClass("animate-spin");
    expect(first.className).toMatch(/amber/);
    fireEvent.click(screen.getByTestId("gates-load-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(400));
    const notice = screen.getByTestId("gates-coord-reconnecting");
    expect(notice.textContent).toMatch(/showing data from 5m( \d+s)? ago/);
    // The list poll is paused at two pages, so nothing re-reads page 1: the
    // notice must not promise automatic recovery, and the page must not
    // re-read at the 5 s reconnect cadence (review 24 A1).
    expect(notice.textContent).toMatch(
      /Refresh from the newest to re-read it\./
    );
    expect(notice.textContent).not.toMatch(/recovers automatically/);
    // Nothing is reconnecting: no spinner, no "reconnecting" lead, and the
    // control it names is on screen (review 25 A1, A2).
    expect(notice.textContent).toMatch(/^Coord was unreachable/);
    expect(notice).toHaveAttribute("data-recovers", "manual");
    expect(notice.querySelector("svg")).not.toHaveClass("animate-spin");
    // Calm, not amber: amber promises the state clears itself (review 26 A1).
    expect(notice.className).not.toMatch(/amber/);
    expect(screen.getByTestId("gates-refresh-from-newest")).toBeInTheDocument();
    const before = coordOverview.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(11_000);
    });
    expect(coordOverview.mock.calls.length).toBe(before);
    // Auto off: the Refresh-from-the-newest link is gone, so the notice names
    // the plain Refresh button instead (review 25 A1, A3).
    fireEvent.click(screen.getByTestId("gates-autorefresh-toggle"));
    expect(screen.queryByTestId("gates-refresh-from-newest")).toBeNull();
    expect(screen.getByTestId("gates-coord-reconnecting").textContent).toMatch(
      /Refresh to re-read it\.$/
    );
    expect(screen.getByTestId("gates-refresh")).toBeInTheDocument();
  });

  it("51b: a new id search shows nothing of the previous id's lookup while its own runs", async () => {
    // Break: keep the last id reading until the new lookup answers, so it
    // says "No gate id starts with <new id>" with no read behind it
    // (review 23 A3).
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      o.gateId === "cafebabe" ? new Promise(() => {}) : serve([gate(1)], o)
    );
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    const box = screen.getByTestId("gates-search");
    fireEvent.change(box, { target: { value: "deadbeef" } });
    await waitFor(() =>
      expect(screen.getByTestId("gates-id-lookup").textContent).toBe(
        "No gate id starts with deadbeef in this tenant."
      )
    );
    fireEvent.change(box, { target: { value: "cafebabe" } });
    await waitFor(() =>
      expect(calls().some((c) => c.gateId === "cafebabe")).toBe(true)
    );
    expect(screen.queryByTestId("gates-id-lookup")).toBeNull();
  });

  it("51: Refresh bypasses the cache for the id it re-runs, not for every later id", async () => {
    // Break: send refresh=1 on every id lookup after the first Refresh
    // (`idLookupRun > 0` alone).
    useServer([gate(1)]);
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    const byId = (id: string) => calls().filter((c) => c.gateId === id);
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "deadbeef" },
    });
    await waitFor(() => expect(byId("deadbeef")).toHaveLength(1));
    expect(byId("deadbeef")[0]?.refresh).toBeFalsy();
    fireEvent.click(screen.getByTestId("gates-refresh"));
    await waitFor(() =>
      expect(byId("deadbeef").some((c) => c.refresh)).toBe(true)
    );
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "cafebabe" },
    });
    await waitFor(() => expect(byId("cafebabe").length).toBeGreaterThan(0));
    expect(byId("cafebabe").some((c) => c.refresh)).toBe(false);
  });
});

describe("review round 10: actions during reads, skew scope, Refresh focus, leaving", () => {
  const T0 = new Date(NOW).toISOString();
  const T1 = new Date(NOW + 10_000).toISOString();
  const rowTitled = (title: string) =>
    screen
      .getAllByTestId("gates-table-row")
      .find((r) => r.textContent?.includes(title))!;

  it("52: a row confirmed while Load more is in flight keeps its new verdict when the page lands", async () => {
    // Break: write Load more's answer over the rows captured before its
    // await (`setList({ ...current, rows: appendRows(current.rows, …) })`).
    const target = gate(3, { title: "The target" });
    const rows = Array.from({ length: 450 }, (_, i) =>
      i === 2 ? target : gate(i + 1)
    );
    let release: () => void = () => {};
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.gateId)
        return {
          ...serve([{ ...target, verdict: "cleared" as const }], o),
          generated_at: T1,
        };
      if (o.cursor)
        await new Promise<void>((r) => {
          release = r;
        });
      return { ...serve(rows, o), generated_at: T0 };
    });
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(200));
    fireEvent.click(screen.getByTestId("gates-load-more"));
    await waitFor(() => expect(listCalls().some((c) => c.cursor)).toBe(true));
    fireEvent.click(screen.getByTestId(`act-${target.gate_id}`));
    await waitFor(() =>
      expect(rowTitled("The target").textContent).toMatch(/Cleared/i)
    );
    await act(async () => {
      release();
    });
    await waitFor(() => expect(rowIds()).toHaveLength(400));
    expect(rowTitled("The target").textContent).toMatch(/Cleared/i);
  });

  it("52a: the 1 s label clock never redraws the rows; the 30 s one does", async () => {
    // Break: hold the 1 s clock in the page. Every tick then redraws every
    // row, and once a redraw takes over a second an async act() here never
    // drains: 25d, 25g and 52 time out on a loaded runner.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useServer([gate(1), gate(2)]);
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(2));
    const label = () => screen.getByTestId("gates-updated-ago").textContent;
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    rowDrawn.mockClear();
    await act(async () => {
      vi.advanceTimersByTime(9_000);
    });
    expect(label()).toMatch(/^updated 1\ds ago$/);
    expect(rowDrawn).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(21_000);
    });
    expect(rowDrawn).toHaveBeenCalled();
  });

  it("52b: a row confirmed while a Needs-operator walk reads a later page keeps its new verdict", async () => {
    // Break: keep each page's confirmed overlay as it stood when that page
    // landed (no overlay over every page once the walk has ended).
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const target = approval(5, { title: "The approval" });
    const many = Array.from({ length: 201 }, (_, i) =>
      i === 4 ? target : approval(i + 1)
    );
    let hold = false;
    let release: () => void = () => {};
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.gateId)
        return {
          ...serve([{ ...target, verdict: "cleared" as const }], o),
          generated_at: T1,
        };
      if (o.cursor && hold)
        await new Promise<void>((r) => {
          release = r;
        });
      return {
        ...serve(many, { ...o, limit: Math.min(o.limit ?? 200, 200) }),
        generated_at: T0,
      };
    });
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(201));
    hold = true;
    const cursorReads = () => listCalls().filter((c) => c.cursor).length;
    const before = cursorReads();
    await act(async () => {
      vi.advanceTimersByTime(46_000);
    });
    await waitFor(() => expect(cursorReads()).toBe(before + 1));
    fireEvent.click(screen.getByTestId(`act-${target.gate_id}`));
    await waitFor(() =>
      expect(rowTitled("The approval").textContent).toMatch(/Cleared/i)
    );
    await act(async () => {
      release();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(rowIds()).toHaveLength(201);
    expect(rowTitled("The approval").textContent).toMatch(/Cleared/i);
  });

  it("53: under version skew an All-view search does not claim it ran on the server", async () => {
    // Break: drop `qOnServer` from the search-scope notice's condition.
    coordOverview.mockImplementation(async () =>
      legacy(Array.from({ length: 5 }, (_, i) => gate(i + 1)))
    );
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(5));
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "phase 2" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("gates-skew-notice").textContent).toMatch(
        /q=phase 2/
      )
    );
    expect(screen.queryByTestId("gates-search-scope")).toBeNull();
  });

  it("54: Refresh re-reads a Linked gate on screen without taking focus", async () => {
    // Break: re-read the Linked gate non-quietly on Refresh (loading, then
    // found remounts the pinned table, whose arrival focus fires again).
    const OLD = approval(5000, { title: "The old approval" });
    useServer([gate(1), OLD]);
    searchParams = new URLSearchParams(`gate=${OLD.gate_id}`);
    render(<CoordGatesPage />);
    const linked = await screen.findByTestId("gates-linked");
    await within(linked).findByText("The old approval");
    const search = screen.getByTestId("gates-search");
    search.focus();
    expect(document.activeElement).toBe(search);
    const refreshed = () =>
      calls().filter((c) => c.gateId === OLD.gate_id && c.refresh).length;
    fireEvent.click(screen.getByTestId("gates-refresh"));
    await waitFor(() => expect(refreshed()).toBe(1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    await within(screen.getByTestId("gates-linked")).findByText(
      "The old approval"
    );
    expect(document.activeElement).toBe(search);
  });

  it("55: leaving the page stops a Needs-operator walk before its next page", async () => {
    // Break: abort nothing on unmount, or let the walk read its next page
    // whatever the signal says.
    const many = Array.from({ length: 401 }, (_, i) => approval(i + 1));
    let release: () => void = () => {};
    let first = true;
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.audience === "operator" && o.limit !== 1 && !o.cursor && first) {
        first = false;
        await new Promise<void>((r) => {
          release = r;
        });
      }
      return serve(many, { ...o, limit: Math.min(o.limit ?? 200, 200) });
    });
    searchParams = new URLSearchParams("view=needs-operator");
    const { unmount } = render(<CoordGatesPage />);
    await waitFor(() => expect(first).toBe(false));
    unmount();
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(listCalls().filter((c) => c.cursor)).toHaveLength(0);
  });
});

describe("review round 11: malformed links, partial skew", () => {
  it("56: a ?gate= value that is not a gate id is said so and never read", async () => {
    // Break: drop the isIdShaped check in loadLinked (the value is sent and
    // the page shows an answer about a gate, re-read on every tick).
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useServer([gate(1)]);
    // Inside the backend's pattern, but 7 hex digits: coord refuses it.
    searchParams = new URLSearchParams("gate=123-4567");
    render(<CoordGatesPage />);
    const head = await screen.findByTestId("gates-linked-malformed");
    expect(head.textContent).toMatch(/123-4567 is not a gate id/);
    await act(async () => {
      vi.advanceTimersByTime(46_000);
    });
    fireEvent.click(screen.getByTestId("gates-refresh"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(calls().filter((c) => c.gateId)).toHaveLength(0);
    expect(screen.getByTestId("gates-linked-malformed")).toBeInTheDocument();
  });

  it("57: when coord applied q but not another filter, its search answer stands and says so", async () => {
    // Break: key the scope notice or the table's own search on `skew` as a
    // whole (coord matches an id prefix with its hyphens dropped, the table's
    // haystack does not, so the row coord found by it is dropped, and the
    // notice is hidden).
    const rows = [gate(1), gate(2)];
    // A coord or proxy that applies `q` but not `include_archived`.
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      const a = serve(rows, o);
      return o.gateId
        ? a
        : {
            ...a,
            filters_applied: { ...a.filters_applied!, archived_excluded: true },
          };
    });
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(2));
    fireEvent.click(screen.getByTestId("gates-archived-toggle"));
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "0000000200" },
    });
    await waitFor(() =>
      expect(listCalls().some((c) => c.q && c.includeArchived)).toBe(true)
    );
    await waitFor(() =>
      expect(screen.getByTestId("gates-skew-notice").textContent).toMatch(
        /include_archived/
      )
    );
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    expect(rowIds()[0]).toMatch(/Gate number 2/);
    expect(screen.getByTestId("gates-skew-notice").textContent).not.toMatch(
      /q=/
    );
    expect(screen.getByTestId("gates-search-scope")).toBeInTheDocument();
  });
});

describe("review round 12: the search in flight, a padded link", () => {
  it("58: under skew a search whose read is in flight claims no server search", async () => {
    // Break: decide qOnServer from the rows' filters alone (no check that the
    // rows were read with the search now typed): while the read is held the
    // scope notice shows and the table stops searching its own rows.
    const rows = Array.from({ length: 5 }, (_, i) => gate(i + 1));
    let release: () => void = () => {};
    let held = false;
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      if (o.q && !held) {
        held = true;
        await new Promise<void>((r) => {
          release = r;
        });
      }
      return legacy(rows);
    });
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(5));
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "phase 2" },
    });
    await waitFor(() => expect(held).toBe(true));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.queryByTestId("gates-search-scope")).toBeNull();
    expect(rowIds()).toHaveLength(1);
    expect(rowIds()[0]).toMatch(/Gate number 2/);
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() =>
      expect(screen.getByTestId("gates-skew-notice").textContent).toMatch(
        /q=phase 2/
      )
    );
    expect(screen.queryByTestId("gates-search-scope")).toBeNull();
    expect(rowIds()).toHaveLength(1);
  });

  it("59: a ?gate= value with surrounding whitespace is read trimmed", async () => {
    // Break: read `?gate=` untrimmed where the page reads it (`urlGate`): the
    // guard calls the padded id malformed and no read is sent.
    const OLD = approval(5000, { title: "The old approval" });
    useServer([gate(1), OLD]);
    searchParams = new URLSearchParams(`gate=+${OLD.gate_id}+`);
    render(<CoordGatesPage />);
    const linked = await screen.findByTestId("gates-linked");
    await within(linked).findByText("The old approval");
    const byId = calls().filter((c) => c.gateId);
    expect(byId.length).toBeGreaterThan(0);
    expect(byId.every((c) => c.gateId === OLD.gate_id)).toBe(true);
  });
  it("60: under skew a search waiting out its debounce claims no server search", async () => {
    // Break: drop the typed-text check from qOnServer: for the debounce window
    // the table treats the previous search's coord rows as searched for the
    // new text (the scope notice shows) and keeps the row its own haystack
    // cannot match (coord found it by an id prefix across a hyphen).
    const rows = [gate(1), gate(2)];
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) => {
      const a = serve(rows, o);
      return o.gateId
        ? a
        : {
            ...a,
            filters_applied: { ...a.filters_applied!, archived_excluded: true },
          };
    });
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(2));
    fireEvent.click(screen.getByTestId("gates-archived-toggle"));
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "0000000200" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("gates-search-scope")).toBeInTheDocument()
    );
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    const before = listCalls().length;
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "000000020000" },
    });
    // Inside the debounce: no read has gone out for the new text yet.
    expect(listCalls().length).toBe(before);
    expect(screen.queryByTestId("gates-search-scope")).toBeNull();
    expect(rowIds()).toHaveLength(0);
    // Coord's answer for the new text stands once it arrives.
    await waitFor(() =>
      expect(screen.getByTestId("gates-search-scope")).toBeInTheDocument()
    );
    await waitFor(() => expect(rowIds()).toHaveLength(1));
  });

  it("62: a manual Refresh bypasses the cache on every page of the Needs-operator walk", async () => {
    // Break: send `refresh` on the walk's first page only.
    const many = Array.from({ length: 201 }, (_, i) => approval(i + 1));
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      serve(many, { ...o, limit: Math.min(o.limit ?? 200, 200) })
    );
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(201));
    await waitFor(() =>
      expect(screen.getByTestId("gates-refresh")).not.toBeDisabled()
    );
    const before = listCalls().length;
    fireEvent.click(screen.getByTestId("gates-refresh"));
    await waitFor(() =>
      expect(
        listCalls()
          .slice(before)
          .filter((c) => c.audience === "operator")
      ).toHaveLength(2)
    );
    const walk = listCalls()
      .slice(before)
      .filter((c) => c.audience === "operator");
    expect(walk[1]?.cursor).toBe("c:200");
    expect(walk.every((c) => c.refresh === true)).toBe(true);
  });

  it("63: a claim kind the Blocks cell shows is searchable in a chip view", async () => {
    // Break: leave `claim_kind` out of the table's haystack.
    useServer([
      approval(1, { claim_kind: "ship_window_hold", phase_name: null }),
      approval(2),
    ]);
    searchParams = new URLSearchParams("view=needs-operator");
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(2));
    fireEvent.change(screen.getByTestId("gates-search"), {
      target: { value: "ship_window" },
    });
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    expect(rowIds()[0]).toMatch(/Gate number 1/);
  });

  it("64: the notices' live region is mounted before a notice appears", async () => {
    // Break: mount the region with its notice (role="status" on each notice):
    // the region the skew notice lands in did not exist a moment before.
    let legacyMode = false;
    coordOverview.mockImplementation(async (o: DevOverviewQuery = {}) =>
      legacyMode ? legacy([gate(1)]) : serve([gate(1)], o)
    );
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    const region = screen.getByTestId("gates-notices");
    expect(region).toHaveAttribute("role", "status");
    // Only what changed is announced, not every notice the region holds.
    expect(region).toHaveAttribute("aria-atomic", "false");
    // jsdom computes no layout: pin the class that keeps one gap while the
    // region is empty (Tailwind v4 space-y is margin-block-end; a negative
    // margin would remove the gap between its neighbours).
    for (const id of ["gates-notices", "gates-coord-banners"]) {
      const cls = screen.getByTestId(id).className;
      expect(cls).toMatch(/(^| )empty:mb-0( |$)/);
      expect(cls).not.toMatch(/empty:-m/);
    }
    expect(screen.queryByTestId("gates-skew-notice")).toBeNull();
    legacyMode = true;
    fireEvent.click(screen.getByTestId("gates-refresh"));
    const notice = await screen.findByTestId("gates-skew-notice");
    expect(notice.parentElement).toBe(region);
    expect(notice).not.toHaveAttribute("role");
  });

  it("65: an unknown Needs-operator count is said in words", async () => {
    // Break: render the bare dash with no accessible text.
    coordOverview.mockImplementation(async () => legacy([gate(1)]));
    render(<CoordGatesPage />);
    await waitFor(() =>
      expect(screen.getByTestId("gates-chip-count").textContent).toBe("–")
    );
    expect(screen.getByTestId("gates-chip-count-unknown").textContent).toMatch(
      /count unknown/
    );
    expect(screen.getByTestId("gates-chip-needs-operator").textContent).toMatch(
      /count unknown/
    );
  });

  it("61: a whitespace-only ?gate= is no link", async () => {
    // Break: read `gate` untrimmed: the page shows a "malformed" Linked panel.
    useServer([gate(1)]);
    searchParams = new URLSearchParams("view=all&gate=+++");
    render(<CoordGatesPage />);
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    expect(screen.queryByTestId("gates-linked")).toBeNull();
    expect(screen.queryByTestId("gates-linked-malformed")).toBeNull();
    expect(calls().filter((c) => c.gateId)).toHaveLength(0);
  });
});
