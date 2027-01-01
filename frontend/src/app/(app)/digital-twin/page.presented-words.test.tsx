/**
 * /digital-twin says nothing internal while presenting (plan
 * `2026-12-24-digital-twin-presented-wording-and-catalogue-names` D8).
 *
 * The page is rendered with the lens on, in every state its words depend on,
 * and everything a viewer can read — visible text, `title`, `aria-label`,
 * `aria-description`, `alt` and `placeholder` — is searched for the terms
 * below. A string added to the page later is caught here whichever component
 * it came from; the terms are spelled in this file, not read from the page's
 * vocabulary, so a word that slips into `presented.ts` is caught too.
 *
 * `page.presentation-proof.test.tsx` proves the same renders are safe to show;
 * this file only reads their words. Only data sources are mocked.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { onlineManager } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoordPlanRow } from "@/components/admin/coord/planStatus";
import type { WalkOutcome } from "@/app/(app)/admin/coord/work-units/planWalk";
import type { PresentationScopeState } from "@/components/presentation";
import { TEXT_ATTRIBUTES, renderInPresentationMode } from "@/test/presentation";
import { manifest } from "./_lib/resolve";
import type {
  DeliveryVerdictResponse,
  SubspaceProbe,
  SubspacesProbeResponse,
  TwinCatalogResponse,
} from "./_lib/types";

/** What each data hook answers; every test starts from the Spec CI stubs. */
const state = vi.hoisted(() => ({
  probe: {} as Record<string, unknown>,
  catalog: {} as Record<string, unknown>,
  /** The raw read of any part but the self-check. */
  raw: {} as Record<string, unknown>,
  /** The raw read of the twin's self-check. */
  selfCheck: {} as Record<string, unknown>,
  workUnits: {} as Record<string, unknown>,
  delivery: {} as Record<string, unknown>,
  apps: {} as Record<string, unknown>,
  graph: {} as Record<string, unknown>,
  runner: true,
}));

vi.mock("./_hooks/useDigitalTwinSubspaces", () => ({
  useDigitalTwinSubspaces: () => state.probe,
}));
vi.mock("./_hooks/useTwinCatalog", () => ({
  useTwinCatalog: () => state.catalog,
}));
vi.mock("./_hooks/useSubspaceRaw", () => ({
  useSubspaceRaw: (id: string | null, enabled: boolean) => {
    if (!enabled) return { data: undefined, isLoading: false, isError: false };
    return id === "twin_fidelity" ? state.selfCheck : state.raw;
  },
}));
vi.mock("./_hooks/useTwinWorkUnits", () => ({
  useTwinWorkUnits: () => state.workUnits,
}));
vi.mock("./_hooks/useDeliveryVerdict", () => ({
  useDeliveryVerdict: (slug: string) =>
    slug.trim()
      ? state.delivery
      : { data: undefined, isLoading: false, isError: false },
}));
vi.mock("./_hooks/useUiBridge", () => ({
  useRunnerApps: () => state.apps,
  useRunnerSpecList: () => state.graph,
  useRunnerSpecGraph: () => state.graph,
  useRunnerSnapshot: () => state.graph,
}));
vi.mock("@/contexts/active-runner-context", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/contexts/active-runner-context")>();
  return {
    ...actual,
    useDispatchTarget: () => ({
      runnerId: "device-words-test",
      reason: "explicit",
      message: null,
    }),
    useRunnerTarget: () =>
      state.runner
        ? {
            kind: "runner",
            runner: { id: "device-words-test", name: "A machine" },
          }
        : { kind: "none" },
  };
});
vi.mock("@/hooks/useChatWebSocket", () => ({
  useChatWebSocket: () => ({
    isConnected: true,
    sessionState: "disconnected",
    sessionError: null,
    messages: [],
    streamingContent: "",
    createSession: () => {},
    sendMessage: () => {},
  }),
}));

import DigitalTwinPage from "./page";

// ---------------------------------------------------------------------------
// The terms, and the places that quote a record.
// ---------------------------------------------------------------------------

/** Plan D8's terms, with the endings each takes. */
const TERMS: readonly { term: string; pattern: RegExp }[] = [
  { term: "Ξ, λ, τ, ⋈", pattern: /[Ξλτ⋈]/ },
  { term: "sub-space", pattern: /\bsub-?spaces?\b/i },
  { term: "manifest", pattern: /\bmanifests?\b/i },
  { term: "taxonomy", pattern: /\btaxonom(?:y|ies)\b/i },
  { term: "coord", pattern: /\bcoord\b/i },
  { term: "observer", pattern: /\bobservers?\b/i },
  { term: "probe", pattern: /\b(?:un)?prob(?:e|es|ed|ing)\b/i },
  { term: "verdict", pattern: /\bverdicts?\b/i },
  { term: "envelope", pattern: /\benvelopes?\b/i },
  { term: "drift", pattern: /\bdrift(?:s|ed|ing)?\b/i },
  { term: "credibility", pattern: /\bcredibility\b/i },
  { term: "honesty", pattern: /\bhonesty\b/i },
  { term: "blind", pattern: /\bblind\b/i },
  { term: "cov", pattern: /\bcov\b/i },
  { term: "cred", pattern: /\bcred\b/i },
  { term: "work-unit", pattern: /\bwork-units?\b/i },
  { term: "work unit", pattern: /\bwork units?\b/i },
  { term: "tenant", pattern: /\btenants?\b/i },
  { term: "not askable", pattern: /\bnot askable\b/i },
  { term: "ask it", pattern: /\bask it\b/i },
  { term: "runner", pattern: /\brunners?\b/i },
  { term: "slug", pattern: /\bslugs?\b/i },
  { term: "PR", pattern: /\bprs?\b/i },
  { term: "a snake_case word", pattern: /\b[a-z0-9]+(?:_[a-z0-9]+)+\b/i },
  { term: "a word ending in .rs", pattern: /[\w-]+\.rs\b/i },
];

/**
 * The places that quote a record someone else wrote, and what of each is read:
 * `null` for nothing. A sixth place is a deliberate edit of this list.
 */
const RECORDS: Readonly<Record<string, (text: string) => string | null>> = {
  // A plan's title, or the descriptor shown where the title is withheld.
  "digital-twin-plan": () => null,
  // The slug of the plan behind a part.
  "digital-twin-drawer-plan-link": () => null,
  // The piece of work the presenter typed.
  "delivery-work-name": () => null,
  // A repository's name.
  "delivery-pr-repo": () => null,
  // "<surface> · <target>": the target is the record, the surface is ours.
  "delivery-env-target": (text) => text.split(" · ")[0]!,
};

/** What an element shows, its record places reduced to what is ours. */
function shownText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (!(node instanceof Element)) return "";
  const record = RECORDS[node.getAttribute("data-testid") ?? ""];
  if (record) return record(node.textContent ?? "") ?? "";
  return Array.from(node.childNodes, shownText).join("");
}

const inRecord = (el: Element): boolean =>
  Object.entries(RECORDS).some(
    ([id, read]) => read("") === null && el.closest(`[data-testid="${id}"]`)
  );

/** Every string on the page a viewer can read, with what holds it. */
function shownStrings(): { text: string; owner: Element }[] {
  const out: { text: string; owner: Element }[] = [];
  for (const el of document.body.querySelectorAll("*")) {
    if (inRecord(el) || el.matches("script, style")) continue;
    // The smallest element holding the words, so a sentence split over
    // inline elements is read whole.
    const holdsText = Array.from(el.childNodes).some(
      (n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()
    );
    if (holdsText) out.push({ text: shownText(el), owner: el });
    for (const attr of TEXT_ATTRIBUTES) {
      const value = el.getAttribute(attr);
      if (value) out.push({ text: value, owner: el });
    }
  }
  return out;
}

/** Fails on any internal term on screen, naming the case and the term. */
function expectPlainWords(where: string): void {
  const strings = shownStrings();
  expect(strings.length, `${where}: nothing was rendered`).toBeGreaterThan(5);
  const found = new Set<string>();
  for (const { text, owner } of strings) {
    for (const { term, pattern } of TERMS) {
      // The registered captions define "work unit" where they use it.
      if (
        term === "work unit" &&
        owner.closest("[data-presentation-caption]")
      ) {
        continue;
      }
      if (pattern.test(text)) {
        found.add(`${where}: “${term}” in “${text.trim().slice(0, 160)}”`);
      }
    }
  }
  expect([...found]).toEqual([]);
}

// ---------------------------------------------------------------------------
// Fixtures.
// ---------------------------------------------------------------------------

const SPEC = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../../../specs/pages/digital-twin/state-machine.derived.json"
    ),
    "utf-8"
  )
) as { metadata: { routeStubs: { urlPattern: string; body: unknown }[] } };

function stub<T>(route: string): T {
  const found = SPEC.metadata.routeStubs.find((s) => s.urlPattern === route);
  if (!found) throw new Error(`the spec stubs no route ${route}`);
  return structuredClone(found.body) as T;
}

const PROBE = () =>
  stub<SubspacesProbeResponse>("**/api/v1/digital-twin/subspaces");
const CATALOG = () =>
  stub<TwinCatalogResponse>("**/api/v1/digital-twin/catalog");
const DELIVERY = () =>
  stub<DeliveryVerdictResponse>("**/api/v1/digital-twin/delivery/verdict**");
const WORK_UNITS = () =>
  stub<{ work_units: CoordPlanRow[] }>("**/api/v1/operations/plans**")
    .work_units;

const READ_AT = Date.parse("2026-10-23T12:00:00Z");
const query = (over: Record<string, unknown>) => ({
  data: undefined,
  isLoading: false,
  isError: false,
  error: null,
  isFetching: false,
  dataUpdatedAt: 0,
  errorUpdatedAt: 0,
  refetch: () => {},
  ...over,
});
const answered = (data: unknown) => query({ data, dataUpdatedAt: READ_AT });
const loading = () => query({ isLoading: true, isFetching: true });
/** No answer, no failure and none in flight: the library holds the read. */
const unmade = () => query({});
/** A failure whose text is full of internal words, as upstream's is. */
const FAILURE = (status: number) =>
  new Error(
    `GET /api/v1/digital-twin failed: ${status} - coord observer probe_error for tenant`
  );
const failed = (status = 502) =>
  query({ isError: true, error: FAILURE(status), errorUpdatedAt: READ_AT });
/** An answer kept after its latest read failed. */
const kept = (data: unknown) => ({
  ...answered(data),
  isError: true,
  error: FAILURE(502),
  errorUpdatedAt: READ_AT + 60_000,
});

const VERDICT = {
  instance: "schema",
  drift_class: "divergent",
  drift_subclass: "schema:predicted_head_fork",
  d3_outcome: "Contradiction",
  coverage: 0.8,
  credibility: 0.9,
  staleness_seconds: 240,
  provenance: "live_rds_catalog",
  components: { applied_head: "head_0001" },
};
const RAW_VERDICT = {
  subspace: "schema",
  tool: "coord_query_migration_state",
  verdict: VERDICT,
};
const RAW_REPORT = { ...RAW_VERDICT, verdict: { open_gates: 4 } };

const walk = (over: Partial<Extract<WalkOutcome, { kind: "partial" }>>) => ({
  kind: "partial" as const,
  rows: WORK_UNITS(),
  bodySignal: null,
  pages: 2,
  reason: "error" as const,
  error: "coord work_units probe failed",
  ...over,
});

const SCOPE: PresentationScopeState = {
  status: "ready",
  scope: { firstPartyOwners: ["qontinui"], confidentialTerms: [] },
};

vi.setConfig({ testTimeout: 120_000 });

beforeEach(() => {
  state.probe = answered(PROBE());
  state.catalog = answered(CATALOG());
  state.raw = answered(RAW_VERDICT);
  state.selfCheck = failed(404);
  state.workUnits = answered({
    kind: "complete",
    rows: WORK_UNITS(),
    bodySignal: null,
    pages: 1,
  } satisfies WalkOutcome);
  state.delivery = answered(DELIVERY());
  state.apps = answered({ apps: [{ app_id: "one" }, { app_id: "two" }] });
  state.graph = answered({
    pages: [{ id: "home", stateIds: ["a"], transitionIds: [] }],
  });
  state.runner = true;
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const TABS = [
  "Twin map",
  "Completeness",
  "Lifecycle",
  "Delivery",
  "UI Bridge",
] as const;
type Tab = (typeof TABS)[number];

function present(): void {
  renderInPresentationMode(<DigitalTwinPage />, { scope: SCOPE });
}

/** Opens a tab by its text: a by-role query names every button on the page. */
function openTab(tab: Tab): void {
  const trigger = Array.from(
    document.querySelectorAll<HTMLElement>('[role="tab"]')
  ).find((el) => el.textContent === tab)!;
  fireEvent.mouseDown(trigger, { button: 0 });
  expect(trigger).toHaveAttribute("aria-selected", "true");
}

async function openDialog(testId: string): Promise<void> {
  fireEvent.click(screen.getByTestId(testId));
  await screen.findByRole("dialog");
}

async function closeDialog(): Promise<void> {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

/** The Twin map with each twin's parts and plans open in turn. */
function readTwinMap(where: string): void {
  openTab("Twin map");
  expectPlainWords(`${where} / Twin map`);
  for (const aspect of ["environment", "process", "intent", "ui-bridge"]) {
    const toggle = screen
      .getByTestId(`digital-twin-aspect-card-${aspect}`)
      .querySelector("button[aria-expanded]")!;
    fireEvent.click(toggle);
    expectPlainWords(`${where} / the ${aspect} twin's parts and plans`);
  }
}

/** Every view of the live probe: three tabs and the two dialogs beside them. */
async function readProbeViews(where: string): Promise<void> {
  readTwinMap(where);
  for (const tab of ["Completeness", "Lifecycle"] as const) {
    openTab(tab);
    expectPlainWords(`${where} / ${tab}`);
  }
  await openDialog("digital-twin-open-index");
  expectPlainWords(`${where} / All parts`);
  await closeDialog();
  await openDialog("digital-twin-open-status-key");
  expectPlainWords(`${where} / Status key`);
  await closeDialog();
}

// ---------------------------------------------------------------------------
// The cases.
// ---------------------------------------------------------------------------

describe("the guard itself", () => {
  it("exempts five places and no more", () => {
    expect(Object.keys(RECORDS)).toEqual([
      "digital-twin-plan",
      "digital-twin-drawer-plan-link",
      "delivery-work-name",
      "delivery-pr-repo",
      "delivery-env-target",
    ]);
  });

  it.each([
    ["Ξ_Schema", "Ξ, λ, τ, ⋈"],
    ["2 Sub-spaces", "sub-space"],
    ["Coord's list", "coord"],
    ["Live-probed", "probe"],
    ["Built · unprobed", "probe"],
    ["2 cited PRs", "PR"],
    ["merge_train", "a snake_case word"],
    ["schema_observer.rs", "a word ending in .rs"],
  ])("finds the term in “%s”", (text, term) => {
    expect(
      TERMS.filter((t) => t.pattern.test(text)).map((t) => t.term)
    ).toContain(term);
  });

  it("reads a deploy target's surface, and not its name", () => {
    document.body.innerHTML =
      '<span data-testid="delivery-env-target">ecs_service · coord-api</span>';
    expect(shownText(document.body)).toBe("ecs_service");
    document.body.innerHTML = "";
  });
});

describe("/digital-twin while presenting holds no internal word", () => {
  it.each(TABS)("on the %s tab", (tab) => {
    present();
    openTab(tab);
    expectPlainWords(tab);
  });

  it("in each twin's parts and plans", () => {
    present();
    readTwinMap("all sources answered");
  });

  it("in the “All parts” dialog", async () => {
    present();
    await openDialog("digital-twin-open-index");
    expectPlainWords("All parts");
  });

  it("in the “Status key” dialog", async () => {
    present();
    await openDialog("digital-twin-open-status-key");
    expectPlainWords("Status key");
  });
});

/** Opens the drawer of `id` from the index, which lists every part. */
async function readDrawer(where: string, id: string): Promise<void> {
  present();
  await openDialog("digital-twin-open-index");
  fireEvent.click(screen.getByTestId(`digital-twin-index-${id}`));
  await screen.findByText("Status");
  // The index has closed for the drawer.
  await waitFor(() =>
    expect(screen.queryByTestId(`digital-twin-index-${id}`)).toBeNull()
  );
  expectPlainWords(where);
}

const cell = (over: Partial<SubspaceProbe>) => {
  const body = PROBE();
  body.subspaces = body.subspaces.map((s) =>
    s.id === "schema" ? ({ ...s, ...over } as SubspaceProbe) : s
  );
  return body;
};

/** How the probe leaves `schema` in each status only a live reading gives. */
const PROBED: Readonly<Record<string, () => void>> = {
  implemented: () => {
    state.probe = answered(cell({ status: "implemented" }));
  },
  "partial, its coverage graded": () => {
    state.probe = answered(cell({ status: "partial" }));
  },
  "partial, no coverage to grade": () => {
    state.probe = answered(cell({ status: "partial", metrics: undefined }));
  },
  blind: () => {
    state.probe = answered(cell({ status: "blind" }));
  },
  served: () => {
    state.probe = answered(cell({ status: "served", door_shape: "report" }));
  },
  restricted: () => {
    state.probe = answered(cell({ status: "restricted", metrics: undefined }));
  },
  "error, with its cause": () => {
    state.probe = answered(
      cell({
        status: "error",
        error: "coord_tool_failed",
        metrics: undefined,
      })
    );
  },
  "error, without a cause": () => {
    state.probe = answered(
      cell({ status: "no_snapshot_tool", metrics: undefined })
    );
  },
  probing: () => {
    state.probe = loading();
  },
  unknown: () => {
    state.probe = failed();
  },
  "last answer, after a failed refresh": () => {
    state.probe = kept(cell({ status: "blind" }));
  },
};

const OWN_READS: Readonly<Record<string, () => Record<string, unknown>>> = {
  "a verdict": () => answered(RAW_VERDICT),
  "a report": () => answered(RAW_REPORT),
  "a kept reading": () => kept(RAW_VERDICT),
  "no reading, failed": () => failed(),
  "no reading, in flight": () => loading(),
  "no reading, unmade": () => unmade(),
  "an empty reading": () => answered({ ...RAW_VERDICT, verdict: null }),
};

describe("a part's drawer while presenting holds no internal word", () => {
  for (const [status, arrange] of Object.entries(PROBED)) {
    it.each(Object.keys(OWN_READS))(`${status}, with %s`, async (own) => {
      arrange();
      state.raw = OWN_READS[own]!();
      await readDrawer(`the drawer: ${status}, with ${own}`, "schema");
    });
  }

  it("not served: the page expects a reading and none is offered", async () => {
    const catalog = CATALOG();
    catalog.entries = catalog.entries.filter((e) => e.subspace !== "schema");
    state.catalog = answered(catalog);
    await readDrawer("the drawer: not-served", "schema");
  });

  // The first row of each kind the page does not read live, from the manifest.
  const first = (label: string, keep: (r: Row) => boolean) =>
    [label, manifest.subspaces.find(keep)?.id] as const;
  type Row = (typeof manifest.subspaces)[number];
  const built = (r: Row) =>
    r.research_status === "implemented" || r.research_status === "partial";
  it.each([
    first("asked in Ask the Twin", (r) => {
      return r.ask_via === "ask-the-twin" && !r.ask_scope && built(r);
    }),
    first("asked from some machines only", (r) => {
      return (
        r.ask_scope === "system-tenant" &&
        !CATALOG().entries.some((e) => e.subspace === r.id && e.door)
      );
    }),
    first("looked up in Delivery", (r) => r.ask_via === "delivery-tab"),
    first("asked by agents only", (r) => r.ask_via === "not-on-this-page"),
    first("unprobed", (r) => r.query_kind === "none" && built(r)),
    first("planned", (r) => r.research_status === "planned"),
    first("not built", (r) => r.research_status === "not-yet"),
    first("with a plan behind it", (r) => !!r.plan),
  ])("%s (%s)", async (label, id) => {
    expect(id).toBeDefined();
    await readDrawer(`the drawer: ${label}`, id!);
  });

  it.each([
    "none",
    "pending",
    "divergent",
    "in_place",
    "active_negation",
    "benign_add",
    "unknown",
    "a_class_added_later",
    undefined,
  ])("a reading whose class is %s", async (drift_class) => {
    state.raw = answered({
      ...RAW_VERDICT,
      verdict: {
        ...VERDICT,
        drift_class,
        instance: "release",
        components: { target: "coord-ecs_service", in_sync: false },
      },
    });
    await readDrawer(`the drawer: class ${drift_class}`, "schema");
  });

  it.each([
    ["dated by one of its groups", 240],
    ["with no age", null],
  ])("the part whose reading is %s", async (label, staleness_seconds) => {
    const body = PROBE();
    const metrics = {
      coverage: 1,
      credibility: 0.9,
      posterior: null,
      staleness_seconds,
      provenance: "outbound_budget",
      drift_class: "degraded",
    };
    body.subspaces = [
      ...body.subspaces.filter((s) => s.id !== "outbound"),
      {
        id: "outbound",
        status: "implemented",
        door_shape: "envelope",
        metrics,
      } as SubspaceProbe,
    ];
    for (const probe of [answered(body), kept(body)]) {
      state.probe = probe;
      await readDrawer(`the drawer: a reading ${label}`, "outbound");
      cleanup();
    }
    // The cell and the Twin map date the same reading.
    present();
    readTwinMap(`a reading ${label}`);
    openTab("Completeness");
    expectPlainWords(`a reading ${label} / Completeness`);
  });
});

describe("a failure while presenting is told in no internal word", () => {
  const refuseAll = () => {
    const body = PROBE();
    body.restricted = true;
    body.subspaces = body.subspaces.map((s) => ({
      id: s.id,
      status: "restricted" as const,
    }));
    return body;
  };
  const degraded = (error: string) => {
    const body = PROBE();
    body.degraded = true;
    body.subspaces = body.subspaces.map((s) => ({
      id: s.id,
      status: "error" as const,
      error,
    }));
    return body;
  };
  it.each<[string, () => void]>([
    ["the live reading failed", () => (state.probe = failed())],
    ["the live reading is in flight", () => (state.probe = loading())],
    [
      "the live reading was not made",
      () => (state.probe = answered(degraded("coord_unavailable"))),
    ],
    [
      "the list of live readings was not read",
      () => (state.probe = answered(degraded("catalog_unavailable"))),
    ],
    [
      "the live reading was not made, its cause unknown",
      () => (state.probe = answered(degraded("a_token_added_later"))),
    ],
    ["the last answer is kept", () => (state.probe = kept(PROBE()))],
    [
      "the last answer is kept and the catalogue is unread",
      () => {
        state.probe = kept(PROBE());
        state.catalog = failed();
      },
    ],
    ["everything is refused", () => (state.probe = answered(refuseAll()))],
    ["a refusal is kept", () => (state.probe = kept(refuseAll()))],
    ["no reading is under way", () => (state.probe = unmade())],
    [
      "the browser is offline",
      () => {
        onlineManager.setOnline(false);
        state.probe = unmade();
        state.catalog = unmade();
        state.workUnits = unmade();
        state.selfCheck = unmade();
        state.apps = unmade();
        state.graph = unmade();
      },
    ],
  ])("%s", async (where, arrange) => {
    arrange();
    present();
    await readProbeViews(where);
  });

  it("calls a catalogue that was never read unread, not empty", () => {
    state.catalog = unmade();
    present();
    openTab("Completeness");
    expect(document.body).toHaveTextContent(
      "The list has not been read, and no reading is under way."
    );
    expect(document.body).not.toHaveTextContent("No part was reported");
  });

  it("dates the live reading alone, and says the page's own list carries no date", () => {
    present();
    fireEvent.click(screen.getByTestId("digital-twin-open-index"));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      /source: the coordination service's live reading · as of .*The parts that are not read live take their status from this page's own list, which carries no date\./
    );
  });

  it.each([1, 2])(
    "%i parts can be read that this page does not list",
    (count) => {
      const catalog = CATALOG();
      const declared = catalog.entries.find((e) => e.subspace === "schema")!;
      for (let i = 0; i < count; i += 1) {
        catalog.entries.push({
          ...declared,
          id: `new_part_${i}`,
          subspace: `new_part_${i}`,
        });
      }
      state.catalog = answered(catalog);
      present();
      openTab("Completeness");
      expect(
        screen.getByTestId("digital-twin-unlisted-probes")
      ).toBeInTheDocument();
      expectPlainWords(`${count} unlisted parts`);
    }
  );

  const report = (over: Record<string, unknown>) =>
    answered({
      subspace: "twin_fidelity",
      tool: "coord_query_twin_fidelity",
      verdict: {
        observability_rate: 0.5,
        blind_count: 1,
        honesty_violations: 2,
        stale_evidence_violations: 1,
        stale_at_decision_violations: 1,
        total: 2,
        age_seconds: 300,
        subspaces: [
          { subspace: "merge_train", observed: false, honest: false },
          { subspace: "decision", observed: true, honest: false },
          { subspace: "schema", observed: true, honest: true },
        ],
        ...over,
      },
    });
  it.each<[string, () => Record<string, unknown>]>([
    ["absent", () => failed(404)],
    ["failed", () => failed(502)],
    ["internal", () => failed(403)],
    ["in flight", () => loading()],
    ["not read", () => unmade()],
    ["a report", () => report({})],
    ["a report with no total", () => report({ total: undefined })],
    [
      "a report dated by its own time",
      () =>
        report({ age_seconds: undefined, computed_at: "2026-10-23T11:00:00Z" }),
    ],
    [
      "a report with no age and no numbers",
      () => report({ age_seconds: undefined, observability_rate: null }),
    ],
    ["empty", () => answered({ subspace: "twin_fidelity", tool: "t" })],
    [
      "not made, with an internal reason",
      () => report({ observed: false, reason: "coord observer_error" }),
    ],
    ["not made, with no reason", () => report({ observed: false })],
  ])("the self-check is %s", (where, read) => {
    state.selfCheck = read();
    present();
    readTwinMap(`self-check ${where}`);
    openTab("Completeness");
    expectPlainWords(`self-check ${where} / Completeness`);
  });

  it.each<[string, () => Record<string, unknown>]>([
    ["in flight", () => loading()],
    ["failed", () => failed()],
    [
      "unavailable",
      () =>
        answered({ entries: [], total: 0, coord_error: "coord_unreachable" }),
    ],
    ["empty", () => answered({ entries: [], total: 0 })],
  ])("the catalogue is %s", (where, read) => {
    state.catalog = read();
    present();
    openTab("Completeness");
    expectPlainWords(`catalogue ${where}`);
  });

  it.each<[string, () => Record<string, unknown>]>([
    ["in flight", () => loading()],
    ["failed", () => failed(503)],
    [
      "unreadable",
      () => query({ isError: true, error: new Error("coord probe_error") }),
    ],
    ["not read", () => unmade()],
    ["cut short by a failure", () => kept(walk({}))],
    ["cut short by its limit", () => answered(walk({ reason: "page_cap" }))],
    ["cut short by a repeat", () => answered(walk({ reason: "stalled" }))],
    ["partial and empty", () => answered(walk({ rows: [] }))],
    [
      "one page of more",
      () =>
        answered({
          kind: "single_page",
          rows: WORK_UNITS(),
          bodySignal: null,
          truncated: true,
        }),
    ],
    [
      "whole and empty",
      () =>
        answered({ kind: "complete", rows: [], bodySignal: null, pages: 1 }),
    ],
  ])("the list of work is %s", (where, read) => {
    state.workUnits = read();
    present();
    readTwinMap(`list of work ${where}`);
  });

  it.each<[string, () => void]>([
    ["not connected", () => (state.runner = false)],
    [
      "failing",
      () => {
        state.apps = failed();
        state.graph = failed();
      },
    ],
    [
      "answering nothing readable",
      () => {
        state.apps = answered({});
        state.graph = answered(null);
      },
    ],
    [
      "without a page modelled",
      () => {
        state.apps = answered({ apps: [] });
        state.graph = answered({ pages: [] });
      },
    ],
  ])("the agents' program is %s", (where, arrange) => {
    arrange();
    present();
    openTab("Twin map");
    expectPlainWords(`the agents' program ${where} / Twin map`);
    openTab("UI Bridge");
    expectPlainWords(`the agents' program ${where} / UI Bridge`);
  });
});

describe("a delivery lookup while presenting holds no internal word", () => {
  type Verdict = DeliveryVerdictResponse["verdict"];
  const delivery = (
    over: Partial<Verdict>,
    components: Record<string, unknown> = {}
  ) => {
    const body = DELIVERY();
    body.verdict = {
      ...body.verdict,
      staleness_seconds: 7200,
      ...over,
      components: { ...body.verdict.components, ...components },
    };
    return answered(body);
  };
  const env = (surface: string | null, in_sync: boolean | null) => ({
    surface,
    target: "coord-api_service",
    repo: "qontinui/qontinui-coord",
    in_sync,
    lag_seconds: null,
    drift_class: "pending",
    deployed_sha: null,
    observed_age_seconds: 90,
  });

  it.each<[string, () => Record<string, unknown>]>([
    ["in flight", () => loading()],
    ["failed", () => failed()],
    ["failed, its last answer kept", () => kept(DELIVERY())],
    ["landed", () => delivery({ drift_class: "none" })],
    [
      "closed",
      () =>
        delivery({
          drift_class: "none",
          drift_subclass: "delivery:terminal_status",
        }),
    ],
    [
      "not landed",
      () => delivery({ drift_class: "none" }, { all_merged: false }),
    ],
    [
      "landed and not recorded",
      () =>
        delivery({
          drift_class: "pending",
          drift_subclass: "delivery:merged_but_unstamped",
        }),
    ],
    ["under way", () => delivery({ drift_class: "in_flight" })],
    ["in disagreement", () => delivery({ drift_class: "active_negation" })],
    ["diverged", () => delivery({ drift_class: "divergent" })],
    ["unknown", () => delivery({ drift_class: "unknown" })],
    [
      "of a class and sub-class this page has no word for",
      () =>
        delivery({
          drift_class: "a_class_added_later",
          drift_subclass: "delivery:some_subclass",
        }),
    ],
    [
      "with no pull request",
      () => delivery({}, { prs: [], anchor_kind: "work_unit" }),
    ],
    [
      "with pull requests nobody could read",
      () =>
        delivery(
          {
            drift_class: "unknown",
            drift_subclass: "delivery:citations_unavailable",
          },
          { prs: [], error: "coord.work_unit_citations is missing" }
        ),
    ],
    [
      "with no pull request and no status",
      () => delivery({}, { prs: [], status: null, anchor_kind: "none" }),
    ],
    [
      "with pull requests of every state",
      () =>
        delivery(
          { drift_class: "pending" },
          {
            anchor_kind: "work_unit",
            status: "vetted_unattested",
            all_merged: false,
            unmerged_prs: undefined,
            prs: [
              { repo: "qontinui/qontinui-coord", pr: 1, merged: true },
              { repo: "a_client_repo", pr: 2, merged: false },
              {
                repo: "qontinui/coord",
                pr: 3,
                merged: false,
                terminal_unlanded: true,
              },
              { repo: "qontinui/coord", pr: null, merged: false },
            ],
          }
        ),
    ],
    [
      "running in every kind of place",
      () =>
        delivery(
          {},
          {
            deployed_envs: [
              env("ecs", true),
              env("vercel", false),
              env("npm", null),
              env("github_releases", true),
              env("a_surface_added_later", false),
              env(null, null),
              { ...env("ecs", true), repo: "a-client/tenant" },
              { ...env("ecs", false), repo: "a-client/tenant" },
              { ...env("ecs", null), repo: "a-client/tenant" },
            ],
          }
        ),
    ],
  ])("%s", (where, read) => {
    state.delivery = read();
    present();
    openTab("Delivery");
    fireEvent.change(screen.getByPlaceholderText(/approach-d-conductor/), {
      target: { value: "2026-06-15-twin-delivery-verdict-completion-view" },
    });
    fireEvent.click(screen.getByText("Look up"));
    // The page around it has words enough to pass without an answer.
    if (where === "in flight") screen.getByText("Looking it up…");
    else if (where === "failed") screen.getByTestId("delivery-verdict-error");
    else screen.getByTestId("delivery-verdict-envelope");
    expectPlainWords(`delivery ${where}`);
  });
});
