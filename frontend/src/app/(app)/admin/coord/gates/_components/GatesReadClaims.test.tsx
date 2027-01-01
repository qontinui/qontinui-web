/**
 * What the page may claim about one list read, from plain objects: no page, no
 * table and no requests. `page.reach.test.tsx` keeps at least one test of each
 * notice through the page.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import type { DevOverview } from "@/services/admin-dev-service";
import { answer, gate } from "../__fixtures__/gates";
import { EMPTY_LIST, type ListState } from "../_hooks/useGatesList";
import {
  filtersForView,
  queryFor,
  type LinkedReading,
  type ListFilters,
} from "../gatesList";
import {
  GatesEmptyState,
  GatesNotices,
  countNote,
  emptyAnswer,
  emptyAnswerText,
  emptyRowMessage,
  idLookupNote,
  readClaims,
  type ReadClaimsInput,
} from "./GatesReadClaims";

const rows = (n: number) => Array.from({ length: n }, (_, i) => gate(i + 1));

/** A list read under `f` that the server confirmed. */
function listed(
  f: ListFilters,
  n: number,
  over: Partial<ListState> = {},
  envelope: Partial<DevOverview> = {}
): ListState {
  return {
    ...EMPTY_LIST,
    overview: answer(rows(n), queryFor(f, {}), envelope),
    rows: rows(n),
    pagesLoaded: 1,
    filters: f,
    ...over,
  };
}

/** The answer of a coord that does not page and echoes nothing. */
const LEGACY: Partial<DevOverview> = {
  filters_applied: undefined,
  cursor_applied: undefined,
  next_cursor: undefined,
  matching_total: undefined,
  bound_kind: undefined,
  truncated: undefined,
};

type Controls = Partial<
  Omit<ReadClaimsInput, "list" | "filters" | "searchText" | "debouncedQ">
> & {
  /** The search, read and settled. */
  q?: string;
  /** What is typed now, when it is not `q` yet. */
  typed?: string;
};

/** The claims for the controls `c`, over a list read under those controls. */
function read(
  c: Controls,
  n: number,
  over: Partial<ListState> = {},
  envelope: Partial<DevOverview> = {}
) {
  const { q = "", typed = q, ...rest } = c;
  const controls = {
    view: "all" as const,
    verdict: "open" as const,
    includeArchived: false,
    wouldReap: false,
    ...rest,
  };
  const filters = filtersForView(controls.view, { ...controls, q });
  const list = listed(filters, n, over, envelope);
  const claims = readClaims({
    ...controls,
    list,
    filters,
    searchText: typed,
    debouncedQ: q,
  });
  return { claims, list, view: controls.view, q };
}
type Read = ReturnType<typeof read>;

const text = (node: ReactNode) => {
  const { container } = render(<>{node}</>);
  const t = container.textContent;
  cleanup();
  return t;
};
const count = (r: Read, shown: number) => {
  const note = countNote(r.claims, r.list);
  return text(typeof note === "function" ? note(shown) : note);
};
const empty = (r: Read, idHits: LinkedReading | null = null) =>
  emptyAnswer(r.claims, r.list, r.view, null, idHits);
const found = (n: number): LinkedReading => ({
  kind: "found",
  rows: rows(n),
  stale: false,
});

const onRefresh = vi.fn();
const onOpenGate = vi.fn();
function notices(
  r: Read,
  over: Partial<Parameters<typeof GatesNotices>[0]> = {}
) {
  cleanup();
  render(
    <GatesNotices
      claims={r.claims}
      list={r.list}
      view={r.view}
      debouncedQ={r.q}
      verdictUnsupported={null}
      restarted={false}
      moreUnavailable={null}
      pollPaused={false}
      idHits={null}
      onRefresh={onRefresh}
      onOpenGate={onOpenGate}
      {...over}
    />
  );
  return screen.getByTestId("gates-notices");
}

afterEach(cleanup);

describe("readClaims", () => {
  it("a confirmed page is the server's answer, and its cursor continues it", () => {
    // Break: call every read unconfirmed, or offer no Load more.
    const { claims } = read(
      {},
      3,
      { nextCursor: "a" },
      { next_cursor: "a", matching_total: 9 }
    );
    expect(claims).toMatchObject({
      coordDown: false,
      skew: false,
      unapplied: [],
      listIsForOtherFilters: false,
      matching: 9,
      moreOnServer: true,
      canLoadMore: true,
      isDefaultFilters: true,
      qOnServer: true,
    });
  });

  it("offers no Load more without a cursor, or after a page that did not continue", () => {
    // Break: offer it whenever more match on the server.
    expect(read({}, 3, {}, { truncated: true }).claims).toMatchObject({
      moreOnServer: true,
      canLoadMore: false,
    });
    expect(
      read({}, 3, { nextCursor: "a", pagingStopped: true }).claims.canLoadMore
    ).toBe(false);
  });

  it("names the filters the server did not confirm, counts nothing, and narrows the rows itself", () => {
    // Break: trust an answer without the echo.
    const { claims } = read({ q: "phase 2" }, 3, { nextCursor: "a" }, LEGACY);
    expect(claims).toMatchObject({
      skew: true,
      matching: undefined,
      qOnServer: false,
      canLoadMore: false,
      moreOnServer: false,
    });
    expect(claims.unapplied).toContain("q=phase 2");
    const mixed = [gate(1), gate(2, { verdict: "failed" })];
    expect(
      read({ verdict: "failed" }, 0, { rows: mixed }, LEGACY).claims.tableRows
    ).toEqual([mixed[1]]);
  });

  it("an outage is an outage, not a server that confirms nothing", () => {
    // Break: call a coord-down envelope skew.
    const { claims } = read({}, 0, {}, { ...LEGACY, coord_error: "x" });
    expect(claims).toMatchObject({ coordDown: true, skew: false });
  });

  it("the server's search answer stands only for the text it was read with", () => {
    // Break: decide from the rows' filters alone (58), or without the typed
    // text (60); or key it on `skew` as a whole (57).
    const applied = (q: string): Partial<DevOverview> => ({
      filters_applied: {
        ...answer([], { verdict: "open", q }).filters_applied!,
        archived_excluded: true,
      },
    });
    const c = { q: "ab", includeArchived: true };
    const settled = read(c, 1, {}, applied("ab")).claims;
    expect(settled).toMatchObject({ skew: true, qOnServer: true });
    expect(
      read({ ...c, typed: "abc" }, 1, {}, applied("ab")).claims.qOnServer
    ).toBe(false);
    const older: ListFilters = {
      verdict: "open",
      q: "a",
      includeArchived: true,
    };
    const inFlight = read(c, 1, { filters: older }, applied("a")).claims;
    expect(inFlight).toMatchObject({ skew: true, qOnServer: false });
    expect(inFlight.listIsForOtherFilters).toBe(true);
  });

  it("the first row of a chip view is the oldest waiting only when the whole set is loaded", () => {
    // Break: call every chip view complete (39), or drop any one arm.
    const view = "needs-operator" as const;
    expect(read({ view }, 2).claims).toMatchObject({
      oldestFirstComplete: true,
      decisionIncomplete: false,
    });
    expect(read({}, 2).claims.oldestFirstComplete).toBe(false);
    for (const r of [
      read({ view }, 2, { pagingStopped: true }),
      read({ view }, 2, { walkCapped: true }),
      read({ view }, 2, { walkInterrupted: "x" }),
      read({ view }, 2, {}, { truncated: true }),
    ])
      expect(r.claims).toMatchObject({
        oldestFirstComplete: false,
        decisionIncomplete: true,
      });
    expect(read({ view }, 2, {}, LEGACY).claims).toMatchObject({
      skew: true,
      oldestFirstComplete: false,
      decisionIncomplete: false,
    });
  });

  it("any control away from its default is a filter", () => {
    // Break: leave one of the five out.
    for (const c of [
      { view: "needs-operator" },
      { verdict: "failed" },
      { q: "a" },
      { includeArchived: true },
      { wouldReap: true },
    ] satisfies Controls[])
      expect(read(c, 0).claims.isDefaultFilters).toBe(false);
  });
});

describe("the count", () => {
  it("counts what the table shows, and says when the server could not count", () => {
    // Break: build it from the loaded rows alone (33, 38), or read a failed
    // count as zero (35).
    const page = read({}, 3, {}, { matching_total: 9 });
    expect(count(page, 3)).toBe("3 shown of 9 matching");
    expect(count(page, 1)).toBe("1 shown of 3 loaded (9 matching)");
    const uncounted = read({}, 3, {}, { matching_total: null });
    expect(count(uncounted, 3)).toBe(
      "3 shown; the server could not count how many match"
    );
    expect(count(uncounted, 1)).toBe(
      "1 shown of 3 loaded; the server could not count how many match"
    );
    expect(count(read({}, 200, {}, LEGACY), 11)).toBe("11 of 200 gates loaded");
  });

  it("says why nothing is loaded", () => {
    // Break: count zero rows after a failed read, or while coord is down.
    expect(count(read({}, 0, {}, { ...LEGACY, coord_error: "x" }), 0)).toBe(
      "Nothing loaded for these filters: coord is unavailable"
    );
    expect(count(read({}, 0, { overview: null, readFailed: true }), 0)).toBe(
      "Nothing loaded for these filters: the read failed"
    );
  });
});

describe("the empty answer", () => {
  const chipView = { view: "needs-operator" } as const;
  it.each([
    ["no filters", read({}, 0), "No open gates in this tenant"],
    [
      "no filters, and a count that failed",
      read({}, 0, {}, { matching_total: null }),
      "No open gates in this tenant",
    ],
    ["a filter", read({ q: "zzz" }, 0), "No gates match these filters"],
    ["an unconfirmed answer", read({}, 0, {}, LEGACY), "No gates returned"],
    [
      "a read for other filters",
      read({}, 0, { filters: { verdict: "failed" } }),
      "Loading gates for these filters…",
    ],
    [
      "the whole chip set",
      read(chipView, 0),
      "No approvals are waiting on an operator",
    ],
    [
      // A chip view sends no search, so a typed one cannot have emptied it.
      "the whole chip set, with a search typed",
      read({ ...chipView, q: "zzz" }, 0),
      "No approvals are waiting on an operator",
    ],
    [
      "the whole muted set",
      read({ view: "muted-approvals" }, 0),
      "No muted approvals are waiting on an operator",
    ],
    [
      "a part of the chip set",
      read(chipView, 0, { walkInterrupted: "x" }),
      "No approvals loaded: the set did not finish loading",
    ],
  ])("%s", (_, r, says) => {
    // Break: each arm of the text (29, 29b, 29c).
    const a = empty(r)!;
    expect(emptyAnswerText(a)).toBe(says);
    expect(
      text(<GatesEmptyState answer={a} onShowEverything={vi.fn()} />)
    ).toBe(says);
  });

  it("is silent when rows came, or something else says why there are none", () => {
    // Break: claim "no gates" beside an outage or an unsupported verdict.
    expect(empty(read({}, 1))).toBeNull();
    expect(empty(read({}, 0, {}, { ...LEGACY, coord_error: "x" }))).toBeNull();
    expect(empty(read({}, 0, { overview: null }))).toBeNull();
    const r = read({}, 0);
    expect(emptyAnswer(r.claims, r.list, r.view, "withdrawn", null)).toBeNull();
  });

  it("says a gate with that id lies outside the filters only when the answer is whole", () => {
    // Break: say it while the rows on hand answer other filters.
    const one = empty(read({ q: "00000001" }, 0), found(1))!;
    expect(emptyAnswerText(one)).toBe(
      "No gates match these filters. 1 gate with this id exists outside these filters."
    );
    expect(empty(read({ q: "00000001" }, 0), found(2))!.outsideNote).toBe(
      "2 gates with this id exist outside these filters."
    );
    for (const r of [
      read({ q: "00000001" }, 0, { filters: { verdict: "open" } }),
      read(chipView, 0, { pagingStopped: true }),
    ])
      expect(empty(r, found(1))!.outsideNote).toBeNull();
    const clear = vi.fn();
    render(<GatesEmptyState answer={one} onShowEverything={clear} />);
    fireEvent.click(screen.getByTestId("gates-clear-filters"));
    expect(clear).toHaveBeenCalledOnce();
  });
});

describe("the row of an emptied table", () => {
  const row = (r: Read) => {
    const m = emptyRowMessage(r.claims, r.list);
    return m === undefined ? undefined : text(m);
  };
  it("points at Load more only when it is offered", () => {
    // Break: say "load more" whenever more match on the server (34).
    const more = { truncated: true, enumerate_via: "verdict=<v>" };
    expect(row(read({}, 3, { nextCursor: "a" }, more))).toMatch(
      /load more to look further\.$/
    );
    expect(row(read({ verdict: "all" }, 3, {}, more))).toMatch(
      /this read does not page: pick a Verdict to page through them\.$/
    );
    expect(
      row(read({}, 3, {}, { truncated: true, enumerate_via: "cursor" }))
    ).toMatch(/the server pages them by cursor\.$/);
    expect(row(read({}, 3, {}, { truncated: true }))).toMatch(
      /this read does not page, so they are not loaded\.$/
    );
    expect(
      row(read({}, 3, { nextCursor: "a", pagingStopped: true }, more))
    ).toMatch(
      /the server did not continue the read, so they are not loaded\.$/
    );
    expect(row(read({}, 3))).toBeUndefined();
  });

  it("never says a chip view that did not load whole holds no match", () => {
    // Break: drop the incomplete arm (49), or any of its three reasons (49b).
    const view = "needs-operator" as const;
    const stopped = row(read({ view }, 3, { pagingStopped: true }));
    expect(stopped).toMatch(/^None of the 3 loaded approvals match\. /);
    expect(stopped).toMatch(/not every approval is loaded, so an older/);
    expect(
      row(read({ view }, 3, { walkCapped: true }, { matching_total: 9 }))
    ).toMatch(/Only the newest 3 of 9 approvals are loaded/);
    expect(
      row(read({ view }, 3, { walkCapped: true }, { matching_total: null }))
    ).toMatch(/Only the newest 3 of an unknown number of approvals/);
    expect(row(read({ view }, 3, { walkInterrupted: "x" }))).toMatch(
      /Coord became unavailable before every approval was loaded/
    );
  });

  it("says the server's own rows may not be all, when it confirmed nothing", () => {
    // Break: drop the skew arm.
    expect(row(read({}, 3, {}, LEGACY))).toMatch(
      /^None of the 3 gates the server returned match these filters\. It did not confirm/
    );
  });
});

describe("the id lookup that could not be made", () => {
  it.each([
    ["not-found", "No gate id starts with abc in this tenant."],
    [
      "unsupported",
      "This server cannot look up a gate by id yet, so abc was searched as text only.",
    ],
    [
      "coord-unavailable",
      "Coord is unavailable, so gate id abc could not be looked up.",
    ],
    ["timeout", "The lookup of gate id abc timed out; Refresh to retry."],
    ["failed", "The lookup of gate id abc failed; Refresh to retry."],
    ["loading", null],
  ] as const)("%s", (kind, says) => {
    // Break: each arm.
    expect(idLookupNote({ kind }, "abc")).toBe(says);
    expect(idLookupNote(null, "abc")).toBeNull();
    expect(idLookupNote(found(1), "abc")).toBeNull();
  });
});

describe("the notices", () => {
  const view = "needs-operator" as const;
  const has = (id: string) => screen.queryByTestId(id)?.textContent ?? null;

  it("a confirmed page needs none", () => {
    // Break: show any notice without its condition.
    expect(notices(read({}, 3))).toBeEmptyDOMElement();
  });

  it("names what the server did not confirm, and in a chip view what that does to the order", () => {
    // Break: say nothing under skew, or call the first row the oldest waiting
    // (39).
    notices(read({ q: "phase 2" }, 3, {}, LEGACY));
    expect(has("gates-skew-notice")).toMatch(
      /did not confirm it applied: .*q=phase 2/
    );
    expect(has("gates-skew-notice")).not.toMatch(/oldest loaded/);
    notices(read({ view }, 3, {}, LEGACY));
    expect(has("gates-skew-notice")).toMatch(
      /oldest loaded, not the oldest waiting/
    );
  });

  it("says each way a read can fall short", () => {
    // Break: drop any one of them.
    notices(read({ view }, 3, { pagingStopped: true }));
    expect(has("gates-cursor-stopped")).toMatch(/oldest loaded/);
    notices(read({}, 3, { pagingStopped: true }));
    expect(has("gates-cursor-stopped")).not.toMatch(/oldest loaded/);
    notices(read({ view }, 3, { walkInterrupted: "connect refused" }));
    expect(has("gates-walk-interrupted")).toMatch(
      /\(connect refused\); showing the 3 loaded/
    );
    notices(read({ view }, 3, { walkCapped: true }, { matching_total: 9 }));
    expect(has("gates-walk-capped")).toMatch(/newest 3 of 9;/);
    notices(read({}, 3), {
      verdictUnsupported: "withdrawn",
      restarted: true,
      moreUnavailable: "x",
    });
    expect(has("gates-verdict-unsupported")).toMatch(/filter by withdrawn yet/);
    expect(has("gates-cursor-restarted")).toMatch(/restarted from the newest/);
    expect(has("gates-load-more-unavailable")).toMatch(/unavailable \(x\)/);
  });

  it("offers a Refresh while the poll waits, and a link to each gate the id names", () => {
    // Break: call the wrong handler.
    notices(read({ q: "00000001" }, 3, { pagesLoaded: 2 }), {
      pollPaused: true,
      idHits: found(2),
    });
    expect(has("gates-poll-paused")).toMatch(/while 2 pages are loaded/);
    fireEvent.click(screen.getByTestId("gates-refresh-from-newest"));
    expect(onRefresh).toHaveBeenCalledOnce();
    const hits = screen.getAllByTestId("gates-id-hit");
    expect(hits.map((h) => h.textContent)).toEqual([
      "Gate 00000001: open",
      "Gate 00000002: open",
    ]);
    fireEvent.click(hits[1]!);
    expect(onOpenGate).toHaveBeenCalledExactlyOnceWith(gate(2).gate_id);
  });

  it("says what the server searched only when it did", () => {
    // Break: drop `qOnServer`, the view or the outage from the condition (53).
    notices(read({ q: "a" }, 3));
    expect(has("gates-search-scope")).toMatch(/not the measures line/);
    for (const r of [
      read({ q: "a" }, 3, {}, LEGACY),
      read({ q: "a" }, 0, {}, { ...LEGACY, coord_error: "x" }),
      read({ q: "a", view }, 3),
      read({}, 3),
    ]) {
      notices(r);
      expect(has("gates-search-scope")).toBeNull();
    }
  });
});
