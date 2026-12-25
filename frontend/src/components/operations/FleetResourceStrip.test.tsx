/**
 * FleetResourceStrip — the §C3 honesty rules as RENDERED output.
 *
 * `fleetResources.test.ts` pins the predicates; this pins that the table
 * actually shows what they decide. The three that matter most are the states
 * this surface will spend most of its life in before the publishers land:
 * `schema_pending`, no-sample, and stale.
 *
 * The poll is injected (the strip takes its `resources` as a prop, as
 * `DeviceStatusTile` takes its stream), so no network is involved.
 */

import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { FleetResourceStrip } from "./FleetResourceStrip";
import { commitEtaReading, HEADROOM_LABEL } from "./fleetResources";
import { renderInPresentationMode } from "@/test/presentation";
import type {
  HistorySeries,
  ResourceSampleRow,
  ResourceSamplesResponse,
} from "./fleetResources";
import type { UseFleetResourceSamplesResult } from "./useFleetResourceSamples";
import { MARKED_MS } from "./useLinkedMachine";

const GIB = 1024 ** 3;
const DEV = "11111111-1111-1111-1111-111111111111";

function sample(overrides: Partial<ResourceSampleRow> = {}): ResourceSampleRow {
  return {
    device_id: DEV,
    lane: "host",
    lane_instance: null,
    sampled_at: "2026-08-06T12:00:00Z",
    age_secs: 15,
    cpu_cores: 16,
    load_1m: null,
    cpu_temp_c: null,
    mem_total_bytes: 32 * GIB,
    mem_available_bytes: 4 * GIB,
    commit_total_bytes: 64 * GIB,
    commit_available_bytes: 13 * GIB,
    swap_total_bytes: null,
    swap_used_bytes: null,
    disk_total_bytes: 1000 * GIB,
    disk_free_bytes: 100 * GIB,
    disk_mount: "D:",
    build_slots_total: 4,
    build_slots_busy: 1,
    build_queue_depth: 0,
    ci_jobs_running: null,
    source: "supervisor",
    pressure: { ratio: 0.8, basis: "commit" },
    // A Windows host as a current coord serves it: no swap ratio, because
    // there swap is derived from the commit counters, so no swap figure.
    swap_ratio: null,
    floor: {
      basis: "commit_available",
      bytes: 5 * GIB,
      source: "default",
      verdict: "defer",
      // Two enforcers on one column: the supervisor defers at 5 GiB, the
      // runner's ci_node rejects at 4 GiB — lower on purpose.
      reject_bytes: 4 * GIB,
      reject_source: "policy",
    },
    disk_floor: {
      basis: "disk_free",
      bytes: 30 * GIB,
      source: "policy",
      verdict: "reject",
      reject_bytes: 30 * GIB,
      reject_source: "policy",
    },
    headroom: "ok",
    // coord names no source on an `ok` row: nothing set a worst grade.
    headroom_source: null,
    // Windows host lane: byte floors, no pressure ceiling.
    pressure_floor: null,
    // The SATURATION axis, as a current coord sends it against a publisher
    // that has not been rebuilt yet: the counts are NULL (unmeasured, never
    // zero) so coord forms no ratio, but the THRESHOLD rides anyway because
    // coord reports it on every lane whether or not anyone can measure
    // against it. This is the whole fleet's state during the Phase 3
    // activation window, so it is the base fixture rather than a special case.
    threads_max: null,
    threads_used: null,
    pids_max: null,
    pids_used: null,
    saturation_source: null,
    saturation: null,
    saturation_floor: {
      basis: "thread_ratio",
      ratio: 0.8,
      source: "default",
      verdict: "defer",
      reject_ratio: null,
      reject_source: null,
    },
    ...overrides,
  };
}

/**
 * A row as an un-upgraded coord sends it: no `floor`, no `disk_floor`, no
 * `headroom`, and no saturation axis at all. The state the whole fleet is in
 * until the sibling coord PR deploys, so it is a fixture rather than an
 * afterthought.
 *
 * The saturation keys are DELETED rather than nulled, and the difference is
 * load-bearing: absent means "a coord that predates the axis", null means "a
 * coord that has it and a publisher that cannot measure it". Two different
 * facts, two different things for an operator to go fix.
 */
function preFloorSample(
  overrides: Partial<ResourceSampleRow> = {}
): ResourceSampleRow {
  const row = sample(overrides);
  delete row.floor;
  delete row.disk_floor;
  delete row.pressure_floor;
  delete row.saturation_floor;
  delete row.saturation;
  delete row.threads_max;
  delete row.threads_used;
  delete row.pids_max;
  delete row.pids_used;
  delete row.saturation_source;
  delete row.headroom;
  delete row.headroom_source;
  delete row.swap_ratio;
  return row;
}

function renderStrip(
  data: ResourceSamplesResponse | null,
  {
    devices = [{ device_id: DEV, hostname: "msi" }],
    error = null,
  }: {
    devices?: { device_id: string; hostname?: string }[];
    error?: string | null;
  } = {}
) {
  const resources: UseFleetResourceSamplesResult = {
    data,
    loading: false,
    error,
    fetchedAtMs: Date.now(),
    refresh: vi.fn(),
  };
  return render(<FleetResourceStrip devices={devices} resources={resources} />);
}

/**
 * The one rendered floor line carrying `label` ("mem", "disk", "swap",
 * "saturation").
 *
 * Needed because the Admission cell now renders up to FOUR threshold lines per
 * row, and several of them legitimately say the same thing — "no reject
 * threshold" is true of both the swap ceiling and the saturation ceiling,
 * since neither has a ratio-native rejecting enforcer. A document-wide
 * `queryByTestId` for one of those clauses therefore stopped being a question
 * about a specific axis. Scoping the assertion is the fix; loosening it to
 * `getAllBy…[0]` would quietly stop testing which line said it.
 */
function floorLine(label: string): HTMLElement {
  const hit = screen
    .getAllByTestId("fleet-resource-floor")
    .find((l) => l.firstElementChild?.textContent === label);
  if (!hit) throw new Error(`no rendered floor line labelled "${label}"`);
  return hit;
}

describe("a link to one machine's rows", () => {
  const NAWA = "22222222-2222-2222-2222-222222222222";
  const MSI = { device_id: DEV, hostname: "msi" };
  const devices = [MSI, { device_id: NAWA, hostname: "nawa" }];
  const resources = (over: Partial<UseFleetResourceSamplesResult> = {}) => ({
    data: {
      latest: [
        sample(),
        sample({ device_id: NAWA }),
        sample({ device_id: NAWA, lane: "wsl" }),
      ],
      history: [],
    },
    loading: false,
    error: null,
    fetchedAtMs: Date.now(),
    refresh: vi.fn(),
    ...over,
  });
  const strip = (
    known: { device_id: string; hostname?: string }[] = devices,
    over?: Partial<UseFleetResourceSamplesResult>
  ) => <FleetResourceStrip devices={known} resources={resources(over)} />;
  const follow = (hash: string) => {
    window.location.hash = hash;
  };

  const original = Element.prototype.scrollIntoView;
  /** The rows that were brought into view. */
  let shown: string[] = [];
  const marked = () =>
    screen
      .queryAllByTestId("fleet-resource-row")
      .filter((row) => row.className.includes("outline-primary"));

  beforeEach(() => {
    vi.useFakeTimers();
    shown = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      shown.push(this.querySelector("td")?.textContent ?? "");
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    Element.prototype.scrollIntoView = original;
    window.localStorage.clear();
    follow("");
  });

  it("unfolds the table, shows them, and marks them for a moment", () => {
    window.localStorage.setItem("fleet:resources", "0");
    follow("#memory-NAWA");
    render(strip());
    expect(shown).toEqual([expect.stringContaining("nawa")]);
    expect(marked()).toHaveLength(2);
    act(() => vi.advanceTimersByTime(MARKED_MS));
    expect(marked()).toEqual([]);
    // It stays open, and no later read scrolls the page again.
    expect(screen.getAllByTestId("fleet-resource-row")).toHaveLength(3);
    expect(shown).toHaveLength(1);
  });

  it("waits for the rows when the machines are read last", () => {
    follow("#memory-nawa");
    const view = render(strip([]));
    expect(shown).toEqual([]);
    view.rerender(strip());
    expect(shown).toHaveLength(1);
  });

  it("is given up once everything was read and no such machine is there", () => {
    follow("#memory-gone");
    const view = render(strip([], { data: null, loading: true }));
    view.rerender(strip([MSI]));
    view.rerender(strip([MSI, { device_id: NAWA, hostname: "gone" }]));
    expect(shown).toEqual([]);
    // Nothing holds the table open for it any more.
    fireEvent.click(screen.getByRole("button", { name: /Machine resources/ }));
    expect(screen.queryByTestId("fleet-resource-row")).toBeNull();
  });

  it("lets the table be folded while the machines cannot be read", () => {
    follow("#memory-nawa");
    render(strip([]));
    const title = screen.getByRole("button", { name: /Machine resources/ });
    const before = title.getAttribute("aria-expanded");
    fireEvent.click(title);
    expect(title.getAttribute("aria-expanded")).not.toBe(before);
  });

  it("does nothing on a visit without one", () => {
    window.localStorage.setItem("fleet:resources", "0");
    render(strip());
    expect(shown).toEqual([]);
    expect(screen.queryByTestId("fleet-resource-row")).toBeNull();
  });

  it("presenting: marks and shows no machine, whose name is not said there", () => {
    follow("#memory-nawa");
    renderInPresentationMode(strip());
    expect(shown).toEqual([]);
    expect(marked()).toEqual([]);
  });
});

describe("§C3 — no recent sample renders unknown, never healthy", () => {
  it("renders the machine with an explicit unknown lead column", () => {
    renderStrip({ latest: [], history: [] });
    const rows = screen.getAllByTestId("fleet-resource-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute("data-freshness")).toBe("unknown");
    expect(
      within(rows[0]).getByTestId("fleet-resource-pressure-unknown")
    ).toBeTruthy();
    // The word "healthy" must not appear anywhere on an unmeasured machine.
    expect(rows[0].textContent).not.toMatch(/healthy/i);
  });

  it("says so when coord reports schema_pending, rather than showing an idle fleet", () => {
    renderStrip({ latest: [], history: [], schema_pending: true });
    const banner = screen.getByTestId("fleet-resource-schema-pending");
    expect(banner.textContent).toMatch(/unknown/);
    expect(banner.textContent).toMatch(/not the same as/i);
  });

  it("warns that rows are last-known when the proxy itself failed", () => {
    renderStrip({ latest: [sample()], history: [] }, { error: "502" });
    expect(screen.getByTestId("fleet-resource-error").textContent).toMatch(
      /last-known, not\s+current/i
    );
  });

  it("renders unknown — not 0 and not green — when the server has no pressure opinion", () => {
    renderStrip({ latest: [sample({ pressure: null })], history: [] });
    expect(
      screen.getByTestId("fleet-resource-pressure-no-opinion")
    ).toBeTruthy();
    expect(screen.queryByTestId("fleet-resource-pressure")).toBeNull();
  });
});

describe("§C3 — a stale sample renders as stale", () => {
  it("badges the row stale and strikes the value rather than showing it as current", () => {
    renderStrip({ latest: [sample({ age_secs: 600 })], history: [] });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-freshness")).toBe("stale");
    expect(
      within(row).getByTestId("fleet-resource-stale-badge").textContent
    ).toMatch(/stale/);
    // The lead column keeps the unknown dot tone, not a green one.
    const value = within(row).getByTestId("fleet-resource-pressure");
    expect(value.querySelector(".line-through")).toBeTruthy();
  });
});

describe("§C1 — the lead column says which metric it is", () => {
  it("labels a host row commit and a wsl row swap, on the same table", () => {
    renderStrip({
      latest: [
        sample(),
        sample({
          lane: "wsl",
          swap_total_bytes: 8 * GIB,
          swap_used_bytes: 2 * GIB,
          commit_total_bytes: null,
          commit_available_bytes: null,
          pressure: { ratio: 0.25, basis: "swap" },
        }),
      ],
      history: [],
    });
    expect(screen.getByText("commit used")).toBeTruthy();
    expect(screen.getByText("swap used")).toBeTruthy();
  });

  it("prints no swap figure on a host row coord serves `swap_ratio: null`", () => {
    // A Windows host: coord grades no swap axis there, because its swap is the
    // commit counters derived a second time. Swap columns on the row (a
    // publisher bug) change nothing: this page derives no ratio from them.
    renderStrip({
      latest: [
        sample({
          swap_total_bytes: 40 * GIB,
          swap_used_bytes: 31 * GIB,
          swap_ratio: null,
        }),
      ],
      history: [],
    });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-lane")).toBe("host");
    expect(within(row).queryByTestId("fleet-resource-host-swap")).toBeNull();
    expect(
      within(row).queryByTestId("fleet-resource-host-swap-missing")
    ).toBeNull();
    expect(row.textContent).not.toMatch(/swap/i);
  });
});

/**
 * Plan `2026-11-09-devops-swap-axis-did-not-surface-tmpfs-exhaustion-on-nilan`
 * Phase 2. A Linux host sat at swap 0.9999 (51,561,738,240 of 51,565,817,856
 * bytes) with its commit basis at 0.815, and coord's swap axis held the lane
 * at `warn`. This strip printed the 0.815 alone, because a lane-name rule
 * kept every swap figure off every host row.
 */
describe("§C1 — a host row's swap figure is coord's served `swap_ratio`", () => {
  function linuxHost(overrides: Partial<ResourceSampleRow> = {}) {
    return sample({
      swap_total_bytes: 51_565_817_856,
      swap_used_bytes: 51_561_738_240,
      swap_ratio: 0.9999,
      pressure: { ratio: 0.815, basis: "commit" },
      pressure_floor: {
        basis: "swap_ratio",
        ratio: 0.5,
        source: "default",
        verdict: "defer",
        reject_ratio: null,
        reject_source: null,
      },
      headroom: "warn",
      headroom_source: { basis: "swap", volume: null, free_bytes: null },
      ...overrides,
    });
  }

  it("prints the served swap BESIDE the commit figure, and says swap set the warn", () => {
    renderStrip({ latest: [linuxHost()], history: [] });
    const row = screen.getByTestId("fleet-resource-row");
    const lead = within(row).getByTestId("fleet-resource-pressure");
    // The lead stays commit: coord ranks a host on commit on every OS.
    expect(lead).toHaveTextContent("82%");
    expect(lead).toHaveTextContent("commit used");
    const swap = within(row).getByTestId("fleet-resource-host-swap");
    expect(swap).toHaveTextContent("100%");
    expect(swap).toHaveTextContent("swap used");
    // Beside the commit figure: the same cell, not a column of its own.
    expect(swap.closest("td")).toBe(lead.closest("td"));
    // The verdict names the reading that set it.
    expect(
      within(row).getByTestId("fleet-resource-headroom-source")
    ).toHaveTextContent("set by swap");
    expect(
      within(row).getByTestId("fleet-resource-admission-verb")
    ).toHaveTextContent("builds may wait");
    // The swap ceiling it was graded against is now on this row's own axis.
    expect(
      within(row).queryByTestId("fleet-resource-floor-off-axis")
    ).toBeNull();
    expect(floorLine("swap").textContent).toMatch(
      /at or above\s*50% swap used/
    );
  });

  it("never labels a host lead `swap`, even when coord serves a measured swap_ratio", () => {
    // A `basis: "swap"` on a host lead is a coord defect (a host ranks on
    // commit): the lead keeps no swap label, and the measured swap still
    // reaches the row through the served field, beside the lead.
    renderStrip({
      latest: [linuxHost({ pressure: { ratio: 0.6, basis: "swap" } })],
      history: [],
    });
    const row = screen.getByTestId("fleet-resource-row");
    const lead = within(row).getByTestId("fleet-resource-pressure");
    expect(lead).not.toHaveTextContent("swap used");
    expect(
      within(row).getByTestId("fleet-resource-host-swap")
    ).toHaveTextContent("100%");
  });

  it("prints no swap figure when coord serves `swap_ratio: null`", () => {
    renderStrip({ latest: [linuxHost({ swap_ratio: null })], history: [] });
    const row = screen.getByTestId("fleet-resource-row");
    expect(within(row).queryByTestId("fleet-resource-host-swap")).toBeNull();
    expect(
      within(row).queryByTestId("fleet-resource-host-swap-missing")
    ).toBeNull();
    // The commit figure is untouched.
    expect(
      within(row).getByTestId("fleet-resource-pressure")
    ).toHaveTextContent("82%");
  });

  it("says 'swap not reported' (never 0, never a blank) when coord predates the field", () => {
    const old = linuxHost();
    delete old.swap_ratio;
    renderStrip({ latest: [old], history: [] });
    const row = screen.getByTestId("fleet-resource-row");
    expect(within(row).queryByTestId("fleet-resource-host-swap")).toBeNull();
    const missing = within(row).getByTestId("fleet-resource-host-swap-missing");
    expect(missing).toHaveTextContent("swap not reported");
    expect(missing.textContent).not.toMatch(/\d/);
    expect(missing.closest("td")).toBe(
      within(row).getByTestId("fleet-resource-pressure").closest("td")
    );
    // With no swap figure on the row, the swap ceiling is off its axis.
    expect(
      within(row).getByTestId("fleet-resource-floor-off-axis")
    ).toBeTruthy();
  });

  it("says 'swap unreadable' for a value this build cannot read", () => {
    renderStrip({ latest: [linuxHost({ swap_ratio: 1.7 })], history: [] });
    expect(
      screen.getByTestId("fleet-resource-host-swap-unreadable")
    ).toHaveTextContent("swap unreadable");
    expect(screen.queryByTestId("fleet-resource-host-swap")).toBeNull();
  });

  it("demotes a stale host's swap figure exactly as it demotes the commit figure", () => {
    renderStrip({ latest: [linuxHost({ age_secs: 600 })], history: [] });
    expect(
      screen
        .getByTestId("fleet-resource-host-swap")
        .querySelector(".line-through")
    ).toBeTruthy();
    // A stale row's verdict is not current, so nothing explains it.
    expect(screen.queryByTestId("fleet-resource-headroom-source")).toBeNull();
  });

  it("withholds the swap figure with everything else on an unknown row", () => {
    renderStrip({ latest: [linuxHost({ age_secs: 40_000 })], history: [] });
    expect(screen.queryByTestId("fleet-resource-host-swap")).toBeNull();
    expect(screen.queryByTestId("fleet-resource-host-swap-missing")).toBeNull();
  });

  it("keeps a measured swap figure where coord has no commit opinion", () => {
    renderStrip({ latest: [linuxHost({ pressure: null })], history: [] });
    expect(
      screen.getByTestId("fleet-resource-pressure-no-opinion")
    ).toBeTruthy();
    expect(screen.getByTestId("fleet-resource-host-swap")).toHaveTextContent(
      "100%"
    );
  });

  it("gives a wsl lane no second swap figure: its lead already is one", () => {
    renderStrip({
      latest: [
        sample({
          lane: "wsl",
          swap_total_bytes: 8 * GIB,
          swap_used_bytes: 6 * GIB,
          swap_ratio: 0.75,
          commit_total_bytes: null,
          commit_available_bytes: null,
          pressure: { ratio: 0.75, basis: "swap" },
        }),
      ],
      history: [],
    });
    expect(screen.getByTestId("fleet-resource-pressure")).toHaveTextContent(
      "75%"
    );
    expect(screen.queryByTestId("fleet-resource-host-swap")).toBeNull();
    expect(screen.getAllByText("swap used")).toHaveLength(1);
  });
});

describe("§C3 — the Admission column names WHICH reading set a warn or breach", () => {
  it("names the volume that tripped a breach, the one source not on the row", () => {
    renderStrip({
      latest: [
        sample({
          headroom: "breach",
          headroom_source: {
            basis: "other_volume",
            volume: "C:",
            free_bytes: 2 * GIB,
          },
        }),
      ],
      history: [],
    });
    expect(
      screen.getByTestId("fleet-resource-headroom-source")
    ).toHaveTextContent("set by volume C:");
    expect(
      screen.getByTestId("fleet-resource-admission-verb")
    ).toHaveTextContent("builds fail here");
  });

  it("names nothing on an ok row, or where coord sent no source", () => {
    renderStrip({ latest: [sample()], history: [] });
    expect(screen.queryByTestId("fleet-resource-headroom-source")).toBeNull();
    cleanup();
    // A coord that predates the field: the verdict stands, unexplained.
    const old = sample({ headroom: "warn" });
    delete old.headroom_source;
    renderStrip({ latest: [old], history: [] });
    expect(
      screen.getByTestId("fleet-resource-admission-verb")
    ).toHaveTextContent("builds may wait");
    expect(screen.queryByTestId("fleet-resource-headroom-source")).toBeNull();
  });

  it("presenting: names the volume by what it is, never by its label", () => {
    renderInPresentationMode(
      <FleetResourceStrip
        devices={[{ device_id: DEV, hostname: "msi" }]}
        resources={{
          data: {
            latest: [
              sample({
                headroom: "breach",
                headroom_source: {
                  basis: "other_volume",
                  volume: "AcmeClientShare",
                  free_bytes: 2 * GIB,
                },
              }),
            ],
            history: [],
          },
          loading: false,
          error: null,
          fetchedAtMs: Date.now(),
          refresh: vi.fn(),
        }}
      />
    );
    expect(
      screen.getByTestId("fleet-resource-headroom-source")
    ).toHaveTextContent("set by another volume");
    expect(document.body.innerHTML).not.toContain("AcmeClientShare");
  });
});

describe("§C3 — the WSL lane's headroom is shown coupled to the host", () => {
  it("shows the spendable figure, host-bound, in the literal 2026-08-02 state", () => {
    renderStrip({
      latest: [
        // Host at 900 MB free commit.
        sample({ commit_available_bytes: 900 * 1024 * 1024 }),
        // WSL claiming 9 GB free.
        sample({
          lane: "wsl",
          mem_total_bytes: 16 * GIB,
          mem_available_bytes: 9 * GIB,
          commit_total_bytes: null,
          commit_available_bytes: null,
          swap_total_bytes: 8 * GIB,
          swap_used_bytes: 6 * GIB,
          pressure: { ratio: 0.75, basis: "swap" },
        }),
      ],
      history: [],
    });
    const coupled = screen.getByTestId("fleet-resource-coupled-headroom");
    expect(coupled.textContent).toMatch(/900 MB/);
    expect(coupled.textContent).toMatch(/host-bound/);
  });

  it("says the coupled figure is unknown when no host lane reported", () => {
    renderStrip({
      latest: [
        sample({
          lane: "wsl",
          mem_available_bytes: 9 * GIB,
          commit_total_bytes: null,
          commit_available_bytes: null,
          swap_total_bytes: 8 * GIB,
          swap_used_bytes: 1 * GIB,
          pressure: { ratio: 0.125, basis: "swap" },
        }),
      ],
      history: [],
    });
    expect(
      screen.getByTestId("fleet-resource-coupled-headroom").textContent
    ).toMatch(/coupled: unknown/);
  });
});

describe("the admission verdict's hover card", () => {
  it("does not say a red lane has stopped receiving work: coord ranks and only prefers", async () => {
    renderStrip({ latest: [sample()], history: [] });
    const verb = screen.getByTestId("fleet-resource-admission-verb");
    fireEvent.focus(verb.parentElement as HTMLElement);
    const card = await screen.findByRole("tooltip");
    expect(card).toHaveTextContent(/coord ranks machines by load/);
    expect(card.textContent).not.toMatch(/stopped sending/);
  });
});

describe("§C3 — the effective floor, as coord reports it", () => {
  it("shows the floor's value, its provenance, and whether the lane defers or rejects", () => {
    renderStrip({ latest: [sample()], history: [] });
    const admission = screen.getByTestId("fleet-resource-admission");
    // The value AND the column it is measured on — the column is why it
    // cannot be restated as a pressure threshold.
    expect(admission.textContent).toMatch(/5\.0 GB free commit/);
    expect(admission.textContent).toMatch(/30\.0 GB free disk/);
    // reject vs defer are materially different and both are shown.
    expect(admission.textContent).toMatch(/defers/);
    expect(admission.textContent).toMatch(/rejects/);
    // …and whether an operator set the number or coord defaulted it.
    expect(admission.textContent).toMatch(/policy/);
    expect(admission.textContent).toMatch(/default/);
  });

  it("shows BOTH enforcers on a doubly-guarded column, with their verbs", () => {
    // §C3 is only really satisfied once both thresholds are on screen: the
    // deferring one (work may wait) and the rejecting one below it (work fails).
    renderStrip({ latest: [sample()], history: [] });
    const admission = screen.getByTestId("fleet-resource-admission");
    expect(admission.textContent).toMatch(/defers/);
    expect(admission.textContent).toMatch(/5\.0 GB free commit/);
    expect(admission.textContent).toMatch(/rejects/);
    expect(admission.textContent).toMatch(/4\.0 GB free commit/);
  });

  it("prints a self-rejecting floor once, not twice", () => {
    renderStrip({ latest: [sample()], history: [] });
    const admission = screen.getByTestId("fleet-resource-admission");
    // The disk floor rejects at its own value; "30.0 GB free disk" appears
    // exactly once, under one verdict badge.
    const hits = admission.textContent?.match(/30\.0 GB free disk/g) ?? [];
    expect(hits).toHaveLength(1);
  });

  it("renders an unreadable threshold as its own state, not as absent", () => {
    // The primary axis: coord sent something we cannot interpret. That is
    // neither "no threshold" nor "nothing reported".
    renderStrip({
      latest: [
        sample({
          lane: "wsl",
          pressure_floor: {
            basis: "swap_ratio",
            ratio: 1.2,
            source: "policy",
            verdict: "defer",
            reject_ratio: null,
            reject_source: null,
          },
        }),
      ],
      history: [],
    });
    const unreadable = screen.getByTestId("fleet-resource-floor-unreadable");
    expect(unreadable.textContent).toMatch(/unreadable/i);
    expect(screen.queryByText(/no swap threshold/)).toBeNull();
    expect(screen.queryAllByTestId("fleet-resource-floor-missing").length).toBe(
      0
    );
  });

  it("renders an unreadable REJECT threshold as its own state, not as 'there is none'", () => {
    // "no reject threshold" claims nothing refuses work here. A value we
    // cannot read must not produce that claim.
    renderStrip({
      latest: [
        sample({
          floor: {
            basis: "commit_available",
            bytes: 5 * GIB,
            source: "default",
            verdict: "defer",
            reject_bytes: NaN,
            reject_source: "policy",
          },
        }),
      ],
      history: [],
    });
    expect(
      screen.getByTestId("fleet-resource-reject-floor-unreadable").textContent
    ).toMatch(/unreadable/i);
    // On the axis under test. The saturation ceiling on the same row says "no
    // reject threshold" truthfully — nothing REFUSES on that axis today — so
    // the assertion has to name the line it is about.
    expect(
      within(floorLine("mem")).queryByTestId("fleet-resource-reject-floor-none")
    ).toBeNull();
  });

  it("reports a reject threshold three ways on the pressure axis too", () => {
    function wsl(pf: Record<string, unknown>) {
      return sample({
        lane: "wsl",
        pressure_floor: {
          basis: "swap_ratio",
          ratio: 0.5,
          source: "default",
          verdict: "defer",
          ...pf,
        } as never,
      });
    }
    // absent
    const absent = wsl({});
    delete (absent.pressure_floor as { reject_ratio?: unknown }).reject_ratio;
    renderStrip({ latest: [absent], history: [] });
    expect(
      screen.getByTestId("fleet-resource-reject-floor-missing").textContent
    ).toMatch(/not reported/i);
    cleanup();
    // explicit null
    renderStrip({ latest: [wsl({ reject_ratio: null })], history: [] });
    expect(
      within(floorLine("swap")).getByTestId("fleet-resource-reject-floor-none")
        .textContent
    ).toMatch(/no reject threshold/);
    cleanup();
    // unreadable
    renderStrip({ latest: [wsl({ reject_ratio: 4 })], history: [] });
    expect(
      screen.getByTestId("fleet-resource-reject-floor-unreadable")
    ).toBeTruthy();
  });

  it("says 'verdict not reported' for an absent verdict, distinctly from an unreadable one", () => {
    const legacyFloor = {
      basis: "commit_available" as const,
      bytes: 5 * GIB,
      source: "default" as const,
      reject_bytes: null,
      reject_source: null,
    };
    renderStrip({
      latest: [sample({ floor: legacyFloor as never })],
      history: [],
    });
    const floor = screen.getAllByTestId("fleet-resource-floor")[0];
    expect(floor.textContent).toMatch(/verdict not reported/);
    expect(floor.textContent).not.toMatch(/verdict unknown/);
    // No verb inherited, and no direction word claimed.
    expect(floor.textContent).not.toMatch(/defers|below/);
  });

  it("discloses that a host-lane ceiling is NOT the axis of that row's pressure figure", () => {
    // The carve-out prints a reported ceiling even where swap figures are
    // suppressed. Beside a "commit used" percentage, an unlabelled "50% swap
    // used" invites exactly the comparison §C1 exists to prevent.
    renderStrip({
      latest: [
        sample({
          pressure_floor: {
            basis: "swap_ratio",
            ratio: 0.5,
            source: "policy",
            verdict: "defer",
            reject_ratio: null,
            reject_source: null,
          },
        }),
      ],
      history: [],
    });
    expect(
      screen.getByTestId("fleet-resource-floor-off-axis").textContent
    ).toMatch(/not this row's pressure axis/i);
  });

  it("does not flag a host row with a PRESENT ceiling as a reporting gap", () => {
    renderStrip({
      latest: [
        sample({
          pressure_floor: {
            basis: "swap_ratio",
            ratio: 0.5,
            source: "policy",
            verdict: "defer",
            reject_ratio: null,
            reject_source: null,
          },
        }),
      ],
      history: [],
    });
    expect(screen.queryByTestId("fleet-resource-floors-missing")).toBeNull();
  });

  it("says 'no reject threshold' rather than falling back to the defer number", () => {
    renderStrip({
      latest: [
        sample({
          floor: {
            basis: "mem_available",
            bytes: 4 * GIB,
            source: "default",
            verdict: "defer",
            reject_bytes: null,
            reject_source: null,
          },
        }),
      ],
      history: [],
    });
    const none = screen.getAllByTestId("fleet-resource-reject-floor-none");
    expect(none.length).toBeGreaterThan(0);
    expect(none[0].textContent).toMatch(/no reject threshold/);
    // Not zero, and not the deferring number wearing the reject label.
    expect(none[0].textContent).not.toMatch(/0 B|4\.0 GB/);
  });

  it("distinguishes 'coord never mentioned a rejecting enforcer' from 'there is none'", () => {
    const legacyFloor = {
      basis: "commit_available" as const,
      bytes: 5 * GIB,
      source: "default" as const,
      verdict: "defer" as const,
    };
    renderStrip({
      latest: [sample({ floor: legacyFloor, disk_floor: legacyFloor })],
      history: [],
    });
    expect(
      screen.getAllByTestId("fleet-resource-reject-floor-missing")[0]
        .textContent
    ).toMatch(/not reported/i);
    // On the two BYTE axes this legacy floor covers. The saturation ceiling
    // beside them is a current-coord field and honestly reports "none".
    for (const axis of ["mem", "disk"]) {
      expect(
        within(floorLine(axis)).queryByTestId(
          "fleet-resource-reject-floor-none"
        )
      ).toBeNull();
    }
  });

  it("prints the amber margin coord sent, and says so when it sent none", () => {
    renderStrip({
      latest: [sample()],
      history: [],
      headroom_warn_margin: 1.5,
    });
    expect(
      screen.getByTestId("fleet-resource-warn-margin").textContent
    ).toMatch(/x1\.5/);
    cleanup();
    renderStrip({ latest: [sample()], history: [] });
    expect(
      screen.getByTestId("fleet-resource-warn-margin").textContent
    ).toMatch(/not reported/);
  });

  it("degrades an unrecognized verdict to unknown, not to the softer badge", () => {
    renderStrip({
      latest: [
        sample({
          floor: {
            basis: "commit_available",
            bytes: 5 * GIB,
            // The field's PREVIOUS spelling. A coord one version off must not
            // render a hard-refusing lane as one that merely waits.
            verdict: "rejects" as unknown as "reject",
            source: "inherited" as unknown as "policy",
            reject_bytes: 4 * GIB,
            reject_source: "default",
          },
        }),
      ],
      history: [],
    });
    const floor = screen.getAllByTestId("fleet-resource-floor")[0];
    expect(floor.textContent).toMatch(/verdict unknown/);
    expect(floor.textContent).toMatch(/rejects\)/);
    expect(floor.textContent).toMatch(/source unknown/);
  });

  it("says what a red row means without claiming coord stopped placing work there", () => {
    // Coord ranks lanes by load and only prefers (qontinui-coord
    // ci_dispatch.rs "Resource headroom is a RANKING input, never a filter");
    // a breach is a guard on the lane refusing (`headroom_against`).
    renderStrip({ latest: [sample()], history: [] });
    const legend =
      screen.getByTestId("fleet-resource-floors").textContent ?? "";
    expect(legend).not.toMatch(/stopped electing/i);
    expect(legend).toMatch(
      /a red row\s+means a guard on that lane is refusing work/
    );
  });

  it("presenting: no operator legend, and its one unknown said in plain words", () => {
    const memOnly = sample();
    delete memOnly.disk_floor;
    renderInPresentationMode(
      <FleetResourceStrip
        devices={[{ device_id: DEV, hostname: "msi" }]}
        resources={{
          data: { latest: [memOnly], history: [] },
          loading: false,
          error: null,
          fetchedAtMs: Date.now(),
          refresh: vi.fn(),
        }}
      />
    );
    expect(screen.queryByTestId("fleet-resource-floors")).toBeNull();
    const missing = screen.getByTestId("fleet-resource-floors-missing");
    expect(missing).toHaveTextContent(
      /1 lane has a limit that was not reported, so room for more work there reads unknown/
    );
    expect(missing.textContent).not.toMatch(/coord without these fields/);
  });

  it("presenting: nothing at all where every limit was reported", () => {
    renderInPresentationMode(
      <FleetResourceStrip
        devices={[{ device_id: DEV, hostname: "msi" }]}
        resources={{
          data: { latest: [sample()], history: [] },
          loading: false,
          error: null,
          fetchedAtMs: Date.now(),
          refresh: vi.fn(),
        }}
      />
    );
    expect(screen.queryByTestId("fleet-resource-floors")).toBeNull();
    expect(screen.queryByTestId("fleet-resource-floors-missing")).toBeNull();
  });

  it("counts a missing DISK floor in the legend, not only a missing memory one", () => {
    const memOnly = sample();
    delete memOnly.disk_floor;
    renderStrip({ latest: [memOnly], history: [] });
    expect(
      screen.getByTestId("fleet-resource-floors-missing").textContent
    ).toMatch(/left a threshold\s+unreported/i);
  });

  it("says a floor is NOT REPORTED rather than implying the lane has none", () => {
    renderStrip({ latest: [preFloorSample()], history: [] });
    const missing = screen.getAllByTestId("fleet-resource-floor-missing");
    // The memory floor, the disk floor, and the SATURATION ceiling. NOT the
    // swap ceiling: this host row's coord predates `swap_ratio`, so the row
    // carries no swap axis to be missing a threshold on (its Pressure cell
    // says "swap not reported" instead). The saturation ceiling is not gated
    // that way. coord reports it on every lane, so its silence is a real gap
    // on a host row too, and staying quiet about it would let an older coord
    // read as a lane with no task limit.
    expect(missing).toHaveLength(3);
    expect(missing[0].textContent).toMatch(/not reported/i);
    expect(screen.queryByTestId("fleet-resource-floor")).toBeNull();
    // And the legend counts it rather than leaving the gap invisible.
    expect(
      screen.getByTestId("fleet-resource-floors-missing").textContent
    ).toMatch(/left a threshold\s+unreported/i);
  });

  it("reports all four axes as unreported on a lane that has all four", () => {
    // The same older-coord payload on a Linux lane, where the swap axis IS
    // published — so its silence is a real gap and says so. Four lines, not
    // three: mem, disk, swap, and the saturation ceiling.
    const legacy = preFloorSample({ lane: "wsl" });
    renderStrip({ latest: [legacy], history: [] });
    expect(screen.getAllByTestId("fleet-resource-floor-missing")).toHaveLength(
      4
    );
    expect(
      screen.getByTestId("fleet-resource-floors-missing").textContent
    ).toMatch(/left a threshold\s+unreported/i);
  });

  it("never states an unqualified direction in the legend", () => {
    // The legend TEACHES the column. It shipped once saying the rejecting
    // threshold "sits below the deferring one" — true on the byte axis and
    // backwards on the pressure axis, ten lines after the axes bullet said
    // the two run in opposite directions.
    renderStrip({ latest: [sample()], history: [] });
    const legend =
      screen.getByTestId("fleet-resource-floors").textContent ?? "";
    expect(legend).not.toMatch(/sits below the deferring/i);
    // Wherever it names one direction it must name both.
    expect(legend).toMatch(/lower on a byte floor/i);
    expect(legend).toMatch(/higher on a pressure ceiling/i);
  });

  it("scopes the amber margin to the byte axis, where coord applies it", () => {
    // coord deliberately has NO early band below a pressure ceiling: at or
    // above it a guard is already acting. Claiming the margin universally
    // would answer a question the wire never answered.
    renderStrip({
      latest: [sample()],
      history: [],
      headroom_warn_margin: 1.5,
    });
    const margin =
      screen.getByTestId("fleet-resource-warn-margin").textContent ?? "";
    expect(margin).toMatch(/byte floor/i);
    expect(margin).toContain(HEADROOM_LABEL.warn);
    expect(margin).toMatch(/x1\.5/);
    expect(margin).toMatch(/pressure ceiling/i);
    expect(margin).toMatch(/no early band/i);
  });

  it("the legend explains the vocabulary and states no numbers of its own", () => {
    renderStrip({ latest: [sample()], history: [] });
    const legend = screen.getByTestId("fleet-resource-floors");
    expect(legend.textContent).toMatch(/rejects/);
    expect(legend.textContent).toMatch(/defers/);
    expect(legend.textContent).toMatch(/keeps no\s+threshold of its own/i);
    // The old legend transcribed the publishers' constants. It must not.
    expect(legend.textContent).not.toMatch(/GiB/);
    expect(legend.textContent).not.toMatch(/\d+\s*GB/);
  });
});

/**
 * The defect this change fixes: the strip rendered its own opinion of red.
 * Every state below is coord's verdict, rendered verbatim.
 */
describe("§C3 — the pressure axis is rendered where the byte floor is null", () => {
  /** A Linux lane as coord now reports it: no byte floor, a swap ceiling. */
  function wslRow(overrides = {}) {
    return sample({
      lane: "wsl",
      swap_total_bytes: 8 * GIB,
      swap_used_bytes: 5 * GIB,
      commit_total_bytes: null,
      commit_available_bytes: null,
      pressure: { ratio: 0.6, basis: "swap" },
      floor: null,
      pressure_floor: {
        basis: "swap_ratio",
        ratio: 0.5,
        source: "default",
        verdict: "defer",
        reject_ratio: null,
        reject_source: null,
      },
      ...overrides,
    });
  }

  it("shows the swap ceiling with the direction running the OTHER way", () => {
    // A WSL row at swap 0.6 with a 0.5 defer ceiling: without this the row
    // would read "no guard acting" while the dispatcher had already stepped
    // back — the exact inversion this task removes.
    renderStrip({ latest: [wslRow({ headroom: "warn" })], history: [] });
    const admission = screen.getByTestId("fleet-resource-admission");
    expect(admission.textContent).toMatch(/defers/);
    expect(admission.textContent).toMatch(/at or above/);
    expect(admission.textContent).toMatch(/50% swap used/);
    // NOT the byte floor's preposition.
    expect(admission.textContent).not.toMatch(/below\s*50%/);
  });

  it("says 'no mem threshold' on that lane rather than 'not reported'", () => {
    // coord SAYS there is no byte floor here. That is a fact about the fleet;
    // silence would not be.
    renderStrip({ latest: [wslRow()], history: [] });
    const none = screen.getAllByTestId("fleet-resource-floor-none");
    expect(none.some((n) => /no mem threshold/.test(n.textContent ?? ""))).toBe(
      true
    );
    // …and it is NOT counted as a coord that failed to report.
    expect(screen.queryByTestId("fleet-resource-floors-missing")).toBeNull();
  });

  it("says NOTHING about swap on a Windows host row — §C1 outranks tidiness", () => {
    // A Windows host's guards are byte-based and its "swap" is the commit
    // counters printed twice, so coord serves it `swap_ratio: null` and no
    // swap floor, and even the word stays off the row. An empty pressure axis
    // there is correct, not a gap.
    renderStrip({ latest: [sample()], history: [] });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-lane")).toBe("host");
    expect(row.textContent).not.toMatch(/swap/i);
    expect(screen.queryByTestId("fleet-resource-floors-missing")).toBeNull();
  });

  it("still prints a host-lane ceiling coord actually asserts", () => {
    // A host row that prints no swap figure (served `swap_ratio: null`) can
    // still carry a swap ceiling coord reports. Withholding a rule a
    // guard enforces would be the inversion this column exists to stop,
    // so a REPORTED threshold prints even where the figure does not.
    renderStrip({
      latest: [
        sample({
          pressure_floor: {
            basis: "swap_ratio",
            ratio: 0.5,
            source: "policy",
            verdict: "reject",
            reject_ratio: 0.5,
            reject_source: "policy",
          },
        }),
      ],
      history: [],
    });
    const admission = screen.getByTestId("fleet-resource-admission");
    expect(admission.textContent).toMatch(/at or above\s*50% swap used/);
    expect(admission.textContent).toMatch(/rejects/);
  });

  it("keeps 'below' on the byte floor and 'at or above' on the ceiling, on one table", () => {
    renderStrip({ latest: [sample(), wslRow()], history: [] });
    const cells = screen.getAllByTestId("fleet-resource-admission");
    const host = cells[0].textContent ?? "";
    const wsl = cells[1].textContent ?? "";
    expect(host).toMatch(/below\s*5\.0 GB free commit/);
    expect(wsl).toMatch(/at or above\s*50% swap used/);
  });

  it("explains the two axes and what 'no threshold' means in the legend", () => {
    renderStrip({ latest: [sample()], history: [] });
    const axes = screen.getByTestId("fleet-resource-axes");
    expect(axes.textContent).toMatch(/opposite/i);
    expect(axes.textContent).toMatch(/unguarded/i);
    expect(axes.textContent).toMatch(/not the same as unmeasured/i);
  });
});

describe("§C3 — a threshold nothing enforces renders without a verb", () => {
  it("shows 'set, not enforced' and no direction word", () => {
    // min_free_mem_bytes_wsl: a shipped control with no consumer.
    renderStrip({
      latest: [
        sample({
          floor: {
            basis: "mem_available",
            bytes: 4 * GIB,
            source: "policy",
            verdict: null,
            reject_bytes: null,
            reject_source: null,
          },
        }),
      ],
      history: [],
    });
    const floor = screen.getAllByTestId("fleet-resource-floor")[0];
    expect(floor.textContent).toMatch(/set, not enforced/);
    expect(floor.textContent).toMatch(/4\.0 GB available memory/);
    // The number is shown; the behaviour is not claimed.
    expect(floor.textContent).not.toMatch(/defers|rejects/);
    expect(floor.textContent).not.toMatch(/below|at or above/);
  });

  it("still prints the preposition on a rejecting enforcer under an unenforced primary", () => {
    renderStrip({
      latest: [
        sample({
          lane: "wsl",
          pressure_floor: {
            basis: "swap_ratio",
            ratio: 0.5,
            // Nothing enforces the primary…
            verdict: null,
            // …but something rejects at 90%.
            reject_ratio: 0.9,
            reject_source: "policy",
            source: "policy",
          },
        }),
      ],
      history: [],
    });
    const admission = screen.getByTestId("fleet-resource-admission");
    expect(admission.textContent).toMatch(/set, not enforced/);
    expect(admission.textContent).toMatch(/rejects/);
    expect(admission.textContent).toMatch(/at or above\s*90% swap used/);
  });
});

describe("§C3 — the row is coloured from `headroom`, never from the ratio", () => {
  it("renders breach as the strongest state", () => {
    renderStrip({
      latest: [sample({ headroom: "breach" })],
      history: [],
    });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-headroom")).toBe("breach");
    expect(row.getAttribute("data-tone")).toBe("critical");
    expect(
      within(row).getByTestId("fleet-resource-admission").textContent
    ).toMatch(/work refused/);
  });

  it("renders warn as the intermediate state", () => {
    renderStrip({ latest: [sample({ headroom: "warn" })], history: [] });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-tone")).toBe("warn");
    expect(
      within(row).getByTestId("fleet-resource-admission").textContent
    ).toMatch(/work may wait/);
  });

  it("renders ok as normal", () => {
    renderStrip({ latest: [sample({ headroom: "ok" })], history: [] });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-tone")).toBe("ok");
    expect(
      within(row).getByTestId("fleet-resource-admission").textContent
    ).toMatch(/accepting work/);
  });

  it("renders unknown like a stale row — never green", () => {
    renderStrip({ latest: [sample({ headroom: "unknown" })], history: [] });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-tone")).toBe("unknown");
    // The SAME tone a machine that published nothing gets.
    expect(
      within(row).getByTestId("fleet-resource-admission").textContent
    ).toMatch(/unknown/);
  });

  it("falls back to unknown — not to a client band and not to green — when the fields are absent", () => {
    renderStrip({ latest: [preFloorSample()], history: [] });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-headroom")).toBe("unknown");
    expect(row.getAttribute("data-tone")).toBe("unknown");
    // The pressure magnitude is still shown — it is a different question.
    expect(within(row).getByTestId("fleet-resource-pressure")).toBeTruthy();
  });

  it("does NOT go red on a high ratio coord is still electing", () => {
    // The literal disagreement the deleted constants produced: 0.99 was above
    // SATURATED_AT, so the strip painted red while the dispatcher kept
    // sending work.
    renderStrip({
      latest: [
        sample({ pressure: { ratio: 0.99, basis: "commit" }, headroom: "ok" }),
      ],
      history: [],
    });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-tone")).toBe("ok");
    expect(
      within(row).getByTestId("fleet-resource-pressure").textContent
    ).toMatch(/99%/);
  });

  it("goes red on a LOW ratio when the floor is breached", () => {
    // The other direction, and the reason a floor cannot be restated as a
    // ratio: the floor is on a column the ratio never divides by.
    renderStrip({
      latest: [
        sample({
          lane: "wsl",
          swap_total_bytes: 8 * GIB,
          swap_used_bytes: 1 * GIB,
          commit_total_bytes: null,
          commit_available_bytes: null,
          pressure: { ratio: 0.02, basis: "swap" },
          floor: {
            basis: "mem_available",
            bytes: 4 * GIB,
            source: "policy",
            verdict: "reject",
          },
          headroom: "breach",
        }),
      ],
      history: [],
    });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-tone")).toBe("critical");
    expect(
      within(row).getByTestId("fleet-resource-admission").textContent
    ).toMatch(/4\.0 GB available memory/);
  });

  it("withholds the floors entirely on an EXPIRED row", () => {
    // Past EXPIRED_AFTER_SECS the payload carries no information — including
    // about configuration that may since have changed.
    renderStrip({ latest: [sample({ age_secs: 40_000 })], history: [] });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-freshness")).toBe("unknown");
    expect(within(row).queryByTestId("fleet-resource-floor")).toBeNull();
    expect(
      within(row).queryByTestId("fleet-resource-floor-missing")
    ).toBeNull();
    expect(
      within(row).getByTestId("fleet-resource-admission").textContent
    ).toMatch(/unknown/);
  });

  it("demotes a STALE row's floors like every other value on that row", () => {
    renderStrip({ latest: [sample({ age_secs: 600 })], history: [] });
    const row = screen.getByTestId("fleet-resource-row");
    const floor = within(row).getAllByTestId("fleet-resource-floor")[0];
    // Still readable as last-known, but visibly not current.
    expect(floor.closest(".italic.opacity-60")).toBeTruthy();
  });

  it("says in WORDS whether the work fails or waits, not only in colour", () => {
    renderStrip({ latest: [sample({ headroom: "breach" })], history: [] });
    expect(
      screen.getByTestId("fleet-resource-admission-verb").textContent
    ).toBe("builds fail here");
    cleanup();
    renderStrip({ latest: [sample({ headroom: "warn" })], history: [] });
    expect(
      screen.getByTestId("fleet-resource-admission-verb").textContent
    ).toBe("builds may wait");
  });

  it("forces a stale row's verdict to unknown, whatever coord last said", () => {
    renderStrip({
      latest: [sample({ age_secs: 600, headroom: "ok" })],
      history: [],
    });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-freshness")).toBe("stale");
    expect(row.getAttribute("data-headroom")).toBe("unknown");
    expect(row.getAttribute("data-tone")).toBe("unknown");
  });

  it("hoists a breaching lane onto the collapsed panel header", () => {
    renderStrip({ latest: [sample({ headroom: "breach" })], history: [] });
    expect(
      screen.getByTestId("fleet-resource-breach-badge").textContent
    ).toMatch(/1 refusing work/);
  });
});

describe("sparklines", () => {
  it("draws a trend when the window has usable points", () => {
    renderStrip({
      latest: [sample()],
      history: [
        {
          device_id: DEV,
          lane: "host",
          lane_instance: null,
          pressure_basis: "commit",
          points: [
            {
              sampled_at: "2026-08-06T11:59:00Z",
              pressure: 0.4,
              disk_free_bytes: null,
              disk_total_bytes: null,
              build_slots_busy: null,
              build_slots_total: null,
              ci_jobs_running: null,
            },
            {
              sampled_at: "2026-08-06T12:00:00Z",
              pressure: 0.8,
              disk_free_bytes: null,
              disk_total_bytes: null,
              build_slots_busy: null,
              build_slots_total: null,
              ci_jobs_running: null,
            },
          ],
        },
      ],
    });
    expect(screen.getByTestId("fleet-resource-sparkline")).toBeTruthy();
  });

  it("says 'no history' rather than drawing a chart from one point", () => {
    renderStrip({ latest: [sample()], history: [] });
    expect(screen.getByTestId("fleet-resource-sparkline-empty")).toBeTruthy();
  });

  // Plan 2026-11-09-devops-swap-axis-did-not-surface-tmpfs-exhaustion-on-nilan
  // Phase 2 follow-up: coord serves `swap_ratio` on every history point, and a
  // host row draws it as a second, dashed line beside the commit line.
  const swapSeries = (
    lane: string,
    swaps: (number | null | undefined)[],
    pressures: (number | null)[] = swaps.map(() => 0.815)
  ) => ({
    device_id: DEV,
    lane,
    lane_instance: null,
    pressure_basis: (lane === "host" ? "commit" : "swap") as "commit" | "swap",
    points: swaps.map((swap_ratio, i) => {
      const p: HistorySeries["points"][number] = {
        sampled_at: `2026-11-09T18:${String(i * 10).padStart(2, "0")}:00Z`,
        pressure: pressures[i],
        disk_free_bytes: null,
        disk_total_bytes: null,
        build_slots_busy: null,
        build_slots_total: null,
        ci_jobs_running: null,
      };
      // `undefined` = the key is absent, as a coord older than the field sends.
      if (swap_ratio !== undefined) p.swap_ratio = swap_ratio;
      return p;
    }),
  });
  const swapLine = () =>
    screen
      .getByTestId("fleet-resource-sparkline")
      .getAttribute("data-swap-line");
  const dashedCurves = (container: HTMLElement) =>
    Array.from(
      container.querySelectorAll("path.recharts-line-curve[stroke-dasharray]")
    );

  it("draws a Linux host's swap climb as a second line (nilan: swap 0.9999, commit 0.815)", () => {
    const { container } = renderStrip({
      latest: [
        sample({
          swap_total_bytes: 51_565_817_856,
          swap_used_bytes: 51_561_738_240,
          swap_ratio: 0.9999,
          pressure: { ratio: 0.815, basis: "commit" },
        }),
      ],
      history: [swapSeries("host", [0.62, 0.91, 0.9999])],
    });
    expect(swapLine()).toBe("drawn");
    expect(dashedCurves(container)).toHaveLength(1);
    // Two lines need two names: the lead is named from the series' basis.
    expect(
      screen
        .getByTestId("fleet-resource-sparkline")
        .getAttribute("data-pressure-name")
    ).toBe("commit used");
  });

  it("draws no swap line on a Windows host, which coord serves swap_ratio: null", () => {
    const { container } = renderStrip({
      latest: [sample()],
      history: [swapSeries("host", [null, null, null])],
    });
    expect(swapLine()).toBe("absent");
    expect(dashedCurves(container)).toHaveLength(0);
  });

  it("draws no swap line when coord's history predates the field (key absent), never a 0", () => {
    const { container } = renderStrip({
      latest: [sample()],
      history: [swapSeries("host", [undefined, undefined])],
    });
    expect(swapLine()).toBe("absent");
    expect(dashedCurves(container)).toHaveLength(0);
  });

  it("draws no second line on a wsl row: its lead line already IS swap", () => {
    const { container } = renderStrip({
      latest: [
        sample({
          lane: "wsl",
          swap_total_bytes: 8 * GIB,
          swap_used_bytes: 6 * GIB,
          swap_ratio: 0.75,
          pressure: { ratio: 0.75, basis: "swap" },
        }),
      ],
      history: [swapSeries("wsl", [0.7, 0.75], [0.7, 0.75])],
    });
    expect(swapLine()).toBe("absent");
    expect(dashedCurves(container)).toHaveLength(0);
  });
});

describe("§C3 — staleness applies to the WHOLE row, not just the lead column", () => {
  it("withholds disk / slots / CI jobs / memory on an unknown row", () => {
    // Older than EXPIRED_AFTER_SECS: the row is unknown, so no cell may print
    // a value as if it were current.
    renderStrip({ latest: [sample({ age_secs: 40_000 })], history: [] });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-freshness")).toBe("unknown");
    // The disk figure from the sample must not appear.
    expect(row.textContent).not.toMatch(/100 GB/);
    expect(row.textContent).not.toMatch(/1\/4/);
  });

  it("shows stale values demoted rather than withheld", () => {
    renderStrip({ latest: [sample({ age_secs: 600 })], history: [] });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-freshness")).toBe("stale");
    // Still readable as "last known"…
    expect(row.textContent).toMatch(/100 GB/);
    // …but visibly demoted.
    expect(row.querySelectorAll(".italic.opacity-60").length).toBeGreaterThan(
      0
    );
  });
});

describe("§C1 — a host lead never prints swap counters coord does not serve", () => {
  it("suppresses the raw swap disclosure on a host row served `swap_ratio: null`", () => {
    // A publisher/coord bug: basis=swap stamped on a host lane, whose lead is
    // commit on every OS. This row is served `swap_ratio: null` (a Windows
    // host), so its swap columns are the commit counters. The ratio is still
    // the server's, but the counters must not be printed a second time under
    // a swap label.
    renderStrip({
      latest: [
        sample({
          lane: "host",
          swap_total_bytes: 40 * GIB,
          swap_used_bytes: 31 * GIB,
          pressure: { ratio: 0.775, basis: "swap" },
        }),
      ],
      history: [],
    });
    const row = screen.getByTestId("fleet-resource-row");
    expect(row.getAttribute("data-lane")).toBe("host");
    // The visible label falls back to the honest instrument for this lane.
    expect(within(row).getByText("commit used")).toBeTruthy();
    expect(within(row).queryByText("swap used")).toBeNull();
  });
});

describe("§C1 — the coupled WSL figure carries its ceiling", () => {
  it("never prints a bare byte count for spendable headroom", () => {
    renderStrip({
      latest: [
        sample({ commit_available_bytes: 900 * 1024 * 1024 }),
        sample({
          lane: "wsl",
          mem_total_bytes: 16 * GIB,
          mem_available_bytes: 9 * GIB,
          commit_total_bytes: 64 * GIB,
          commit_available_bytes: null,
          swap_total_bytes: 8 * GIB,
          swap_used_bytes: 6 * GIB,
          pressure: { ratio: 0.75, basis: "swap" },
        }),
      ],
      history: [],
    });
    const coupled = screen.getByTestId("fleet-resource-coupled-headroom");
    // A denominator and a percentage, not "spendable: 900 MB" on its own.
    expect(coupled.textContent).toMatch(/\//);
    expect(coupled.textContent).toMatch(/%/);
    expect(coupled.textContent).toMatch(/host-bound/);
  });
});

describe("CPU temperature column — display only, never a fabricated zero", () => {
  /**
   * A Linux-shaped host row. The Linux runner publishes commit_total_bytes
   * too (resource_sample.rs read_memory_status), so it is SET here.
   */
  const linuxHost = (overrides: Partial<ResourceSampleRow> = {}) =>
    sample({
      commit_total_bytes: 64 * GIB,
      commit_available_bytes: 32 * GIB,
      ...overrides,
    });

  it("renders a reading as a whole-degree value with the unit", () => {
    renderStrip({ latest: [linuxHost({ cpu_temp_c: 71.5 })], history: [] });
    expect(screen.getByTestId("fleet-resource-cpu-temp").textContent).toBe(
      "72 C"
    );
    expect(screen.getByText("Temperature")).toBeTruthy();
  });

  it("renders null as unknown, never 0 C", () => {
    renderStrip({ latest: [linuxHost({ cpu_temp_c: null })], history: [] });
    const cell = screen.getByTestId("fleet-resource-cpu-temp");
    expect(cell.textContent).toBe("unknown");
    expect(cell.textContent).not.toMatch(/0 C/);
  });

  it("renders an ABSENT key (a coord predating the column) as unknown", () => {
    const row = linuxHost();
    delete row.cpu_temp_c;
    renderStrip({ latest: [row], history: [] });
    expect(screen.getByTestId("fleet-resource-cpu-temp").textContent).toBe(
      "unknown"
    );
  });

  it("renders a real 0 as 0 C, not unknown", () => {
    renderStrip({ latest: [linuxHost({ cpu_temp_c: 0 })], history: [] });
    expect(screen.getByTestId("fleet-resource-cpu-temp").textContent).toBe(
      "0 C"
    );
  });

  it("says not measured on this host type only for the wsl lane", () => {
    renderStrip({
      latest: [
        sample({ cpu_temp_c: 55 }),
        sample({
          lane: "wsl",
          mem_total_bytes: 16 * GIB,
          mem_available_bytes: 9 * GIB,
          commit_available_bytes: null,
          swap_total_bytes: 8 * GIB,
          swap_used_bytes: 6 * GIB,
          pressure: { ratio: 0.75, basis: "swap" },
          cpu_temp_c: null,
        }),
      ],
      history: [],
    });
    const cells = screen
      .getAllByTestId("fleet-resource-cpu-temp")
      .map((c) => c.textContent);
    expect(cells).toEqual(["55 C", "not measured on this host type"]);
  });
});

describe("host commit attribution + time-to-floor — UNKNOWN, never blank", () => {
  // Plan 2026-11-05-devops-a-host-commit-climb-to-99-7-percent-names-no-consumer-and-reads-ok-two-minutes-out D4.
  it("renders null top_consumers and null ETA as unknown on a warned host lane", () => {
    renderStrip({
      latest: [
        sample({
          headroom: "warn",
          top_consumers: null,
          commit_floor_eta_secs: null,
        }),
      ],
      history: [],
    });
    const consumer = screen.getByTestId("fleet-resource-top-consumer");
    expect(consumer.textContent).toMatch(/unknown/);
    expect(consumer.textContent).not.toMatch(/GB/);
    expect(screen.getByTestId("fleet-resource-commit-eta").textContent).toBe(
      "floor ETA: unknown"
    );
  });

  it("renders absent fields (an older coord) as unknown too", () => {
    renderStrip({ latest: [sample({ headroom: "breach" })], history: [] });
    expect(
      screen.getByTestId("fleet-resource-top-consumer").textContent
    ).toMatch(/top consumer: unknown/);
    expect(screen.getByTestId("fleet-resource-commit-eta").textContent).toBe(
      "floor ETA: unknown"
    );
  });

  it("names the top consumer, its GB, the unreadable count and the ETA when populated", () => {
    renderStrip({
      latest: [
        sample({
          headroom: "breach",
          commit_floor_eta_secs: 80,
          commit_floor_eta_state: "falling",
          top_consumers: {
            entries: [
              {
                pid: 7,
                name: "code.exe",
                private_bytes: 3 * GIB,
                started_at: null,
              },
              {
                pid: 1234,
                name: "node.exe",
                private_bytes: 57 * GIB,
                started_at: "2026-11-05T14:16:02Z",
              },
            ],
            scanned: 812,
            unreadable: 37,
            attributed_private_bytes: 92 * GIB,
          },
        }),
      ],
      history: [],
    });
    const consumer = screen.getByTestId("fleet-resource-top-consumer");
    expect(consumer.textContent).toMatch(/node\.exe/);
    expect(consumer.textContent).toMatch(/57\.0 GB/);
    expect(consumer.textContent).not.toMatch(/code\.exe/);
    expect(
      screen.getByTestId("fleet-resource-top-consumer-unreadable").textContent
    ).toMatch(/37 unreadable/);
    expect(screen.getByTestId("fleet-resource-commit-eta").textContent).toBe(
      "floor in ~1m 20s"
    );
  });

  it("hides the consumer while the lane is ok, and an ETA at or past 10 minutes", () => {
    renderStrip({
      latest: [
        sample({
          headroom: "ok",
          commit_floor_eta_secs: 600,
          top_consumers: {
            entries: [],
            scanned: 10,
            unreadable: 0,
            attributed_private_bytes: 0,
          },
        }),
      ],
      history: [],
    });
    expect(screen.queryByTestId("fleet-resource-top-consumer")).toBeNull();
    expect(screen.queryByTestId("fleet-resource-commit-eta")).toBeNull();
  });

  it("never renders on a non-host lane", () => {
    renderStrip({
      latest: [
        sample({
          lane: "wsl",
          headroom: "breach",
          swap_total_bytes: 8 * GIB,
          swap_used_bytes: 6 * GIB,
          pressure: { ratio: 0.75, basis: "swap" },
        }),
      ],
      history: [],
    });
    expect(screen.queryByTestId("fleet-resource-top-consumer")).toBeNull();
    expect(screen.queryByTestId("fleet-resource-commit-eta")).toBeNull();
  });

  it("presenting: states a position, not the image name", () => {
    renderInPresentationMode(
      <FleetResourceStrip
        devices={[{ device_id: DEV, hostname: "msi" }]}
        resources={{
          data: {
            latest: [
              sample({
                headroom: "warn",
                commit_floor_eta_secs: 45,
                commit_floor_eta_state: "falling",
                top_consumers: {
                  entries: [
                    {
                      pid: 1,
                      name: "acme-client.exe",
                      private_bytes: 20 * GIB,
                      started_at: null,
                    },
                  ],
                  scanned: 5,
                  unreadable: 0,
                  attributed_private_bytes: 20 * GIB,
                },
              }),
            ],
            history: [],
          },
          loading: false,
          error: null,
          fetchedAtMs: Date.now(),
          refresh: vi.fn(),
        }}
      />
    );
    const consumer = screen.getByTestId("fleet-resource-top-consumer");
    expect(consumer.textContent).toMatch(/process 1/);
    expect(consumer.textContent).not.toMatch(/acme/);
    expect(
      screen.queryByTestId("fleet-resource-top-consumer-unreadable")
    ).toBeNull();
    expect(screen.getByTestId("fleet-resource-commit-eta").textContent).toBe(
      "floor in ~45s"
    );
  });
});

describe("time-to-floor — coord's commit_floor_eta_state decides the line", () => {
  // Pre-PR review: a null ETA used to read "floor ETA: unknown" on every
  // healthy host. coord now says what the null means.
  const etaLine = () => screen.queryByTestId("fleet-resource-commit-eta");

  it("ok headroom, null ETA and not_falling: no unknown line", () => {
    renderStrip({
      latest: [
        sample({
          headroom: "ok",
          commit_floor_eta_secs: null,
          commit_floor_eta_state: "not_falling",
        }),
      ],
      history: [],
    });
    expect(etaLine()).toBeNull();
    expect(screen.queryByText(/floor ETA: unknown/)).toBeNull();
  });

  it("at_or_below_floor: says 'at floor', not unknown", () => {
    renderStrip({
      latest: [
        sample({
          headroom: "breach",
          commit_floor_eta_secs: null,
          commit_floor_eta_state: "at_or_below_floor",
        }),
      ],
      history: [],
    });
    expect(etaLine()?.textContent).toBe("at floor");
  });

  it("sparse: the unknown line, with the reason in its tooltip", async () => {
    renderStrip({
      latest: [
        sample({
          headroom: "ok",
          commit_floor_eta_secs: null,
          commit_floor_eta_state: "sparse",
        }),
      ],
      history: [],
    });
    const line = etaLine();
    expect(line?.textContent).toBe("floor ETA: unknown");
    // The reason rides the tooltip, which mounts on hover.
    await userEvent.hover(line!);
    const tips = await screen.findAllByText(/too few recent samples/);
    expect(tips.length).toBeGreaterThan(0);
  });

  it.each(["stale", "degraded"] as const)("%s: the unknown line", (state) => {
    renderStrip({
      latest: [
        sample({
          headroom: "ok",
          commit_floor_eta_secs: null,
          commit_floor_eta_state: state,
        }),
      ],
      history: [],
    });
    expect(etaLine()?.textContent).toBe("floor ETA: unknown");
  });

  it("an absent state (an older coord) with a null ETA: unknown", () => {
    renderStrip({
      latest: [sample({ headroom: "ok", commit_floor_eta_secs: null })],
      history: [],
    });
    expect(etaLine()?.textContent).toBe("floor ETA: unknown");
  });

  it("a null state: unknown", () => {
    renderStrip({
      latest: [
        sample({
          headroom: "ok",
          commit_floor_eta_secs: null,
          commit_floor_eta_state: null,
        }),
      ],
      history: [],
    });
    expect(etaLine()?.textContent).toBe("floor ETA: unknown");
  });
});

describe("commitEtaReading", () => {
  it("maps every state", () => {
    expect(
      commitEtaReading({
        commit_floor_eta_secs: 120,
        commit_floor_eta_state: "falling",
      })
    ).toEqual({ kind: "near", secs: 120, text: "floor in ~2m 0s" });
    expect(
      commitEtaReading({
        commit_floor_eta_secs: 900,
        commit_floor_eta_state: "falling",
      })
    ).toEqual({ kind: "far", secs: 900 });
    expect(
      commitEtaReading({
        commit_floor_eta_secs: null,
        commit_floor_eta_state: "falling",
      })
    ).toEqual({ kind: "unknown", reason: "falling_without_eta" });
    expect(
      commitEtaReading({
        commit_floor_eta_secs: null,
        commit_floor_eta_state: "not_falling",
      })
    ).toEqual({ kind: "not_falling" });
    expect(
      commitEtaReading({
        commit_floor_eta_secs: null,
        commit_floor_eta_state: "at_or_below_floor",
      })
    ).toEqual({ kind: "at_floor" });
    for (const state of ["sparse", "stale", "degraded"] as const) {
      expect(
        commitEtaReading({
          commit_floor_eta_secs: null,
          commit_floor_eta_state: state,
        })
      ).toEqual({ kind: "unknown", reason: state });
    }
    expect(
      commitEtaReading({
        commit_floor_eta_secs: null,
        commit_floor_eta_state: null,
      })
    ).toEqual({ kind: "unknown", reason: "null_state" });
    expect(commitEtaReading({})).toEqual({ kind: "unknown", reason: "absent" });
    expect(
      commitEtaReading({
        commit_floor_eta_secs: null,
        // A coord newer than this build.
        commit_floor_eta_state: "accelerating" as never,
      })
    ).toEqual({ kind: "unknown", reason: "unrecognized" });
  });
});

describe("Slices / PSI column — unmeasured is explicit, never a fabricated zero", () => {
  const GIB_ = 1024 ** 3;
  const host = (overrides: Partial<ResourceSampleRow> = {}) =>
    sample({
      lane: "host",
      commit_total_bytes: 64 * GIB_,
      commit_available_bytes: 32 * GIB_,
      ...overrides,
    });

  it("renders measured slices with a real 0 PSI as 0.0%, and null figures as a dash", () => {
    renderStrip({
      latest: [
        host({
          slice_source: "linux_cgroup_v2",
          cgroup_slices: {
            "ci-runners.slice": {
              memory_current: GIB_,
              memory_high: 8 * GIB_,
              memory_max: "max",
              events: { high: 0, max: 0, oom_kill: 0 },
            },
          },
          psi: {
            system: {
              memory: { some: { avg10: 0, avg60: 0 } },
              cpu: { some: { avg10: 12.5, avg60: 9 } },
            },
          },
        }),
      ],
      history: [],
    });
    const cell = screen.getByTestId("fleet-resource-slices");
    expect(cell.getAttribute("data-state")).toBe("measured");
    const slice = screen.getByTestId("fleet-resource-slice").textContent ?? "";
    expect(slice).toMatch(/ci-runners:/);
    expect(slice).toMatch(/high 8\.0 GB/);
    expect(slice).toMatch(/max no limit/);
    expect(slice).toMatch(/oom 0/);
    const psi = screen.getByTestId("fleet-resource-psi").textContent ?? "";
    expect(psi).toMatch(/mem 0\.0%/); // a measured zero stays a zero
    expect(psi).toMatch(/cpu 12\.5%/);
    expect(psi).toMatch(/io —/); // never sent → dash, not 0.0%
  });

  it("renders NULL columns as an explicit unmeasured state", () => {
    renderStrip({
      latest: [host({ cgroup_slices: null, psi: null, slice_source: null })],
      history: [],
    });
    const cell = screen.getByTestId("fleet-resource-slices");
    expect(cell.getAttribute("data-state")).toBe("unmeasured");
    expect(cell.textContent).toBe("not measured");
    expect(cell.textContent).not.toMatch(/0/);
  });

  it("renders ABSENT keys (a coord predating the columns) as unmeasured", () => {
    renderStrip({ latest: [host()], history: [] });
    expect(
      screen.getByTestId("fleet-resource-slices").getAttribute("data-state")
    ).toBe("unmeasured");
  });

  it("renders slice_source not_supported as not measured on this OS", () => {
    renderStrip({
      latest: [host({ slice_source: "not_supported" })],
      history: [],
    });
    const cell = screen.getByTestId("fleet-resource-slices");
    expect(cell.getAttribute("data-state")).toBe("not_supported");
    expect(cell.textContent).toBe("not measured on this OS");
  });

  it("says slices are not measured when only PSI arrived", () => {
    renderStrip({
      latest: [
        host({
          cgroup_slices: null,
          psi: { system: { io: { some: { avg10: 1.5 } } } },
        }),
      ],
      history: [],
    });
    expect(screen.getByTestId("fleet-resource-slices-none").textContent).toBe(
      "slices: not measured"
    );
    expect(screen.getByTestId("fleet-resource-psi").textContent).toMatch(
      /io 1\.5%/
    );
  });

  it("never draws the runner's cpu_attribution key as a slice row", () => {
    renderStrip({
      latest: [
        host({
          slice_source: "linux_cgroup_v2",
          cgroup_slices: {
            "ci-runners.slice": { memory_current: GIB_ },
            cpu_attribution: { session_usec: 1, ci_usec: 2 },
          },
        }),
      ],
      history: [],
    });
    const rows = screen.getAllByTestId("fleet-resource-slice");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toMatch(/^ci-runners:/);
    expect(screen.getByTestId("fleet-resource-slices").textContent).not.toMatch(
      /cpu_attribution/
    );
  });

  it("reads an empty linux_cgroup_v2 map as 'no watched slice present', and absent PSI as not measured", () => {
    renderStrip({
      latest: [
        host({
          slice_source: "linux_cgroup_v2",
          cgroup_slices: {},
          psi: null,
        }),
      ],
      history: [],
    });
    expect(
      screen.getByTestId("fleet-resource-slices").getAttribute("data-state")
    ).toBe("measured");
    expect(screen.getByTestId("fleet-resource-slices-none").textContent).toBe(
      "no watched slice present"
    );
    const psi = screen.getByTestId("fleet-resource-psi");
    expect(psi.getAttribute("data-state")).toBe("unmeasured");
    expect(psi.textContent).toBe("system PSI: not measured");
  });

  it("renders PSI full beside some, per slice and system-wide, with avg60 in the tooltip", async () => {
    renderStrip({
      latest: [
        host({
          slice_source: "linux_cgroup_v2",
          cgroup_slices: {
            "ci-runners.slice": { memory_current: GIB_, memory_high: 8 * GIB_ },
          },
          psi: {
            system: {
              memory: {
                some: { avg10: 1.5, avg60: 2.25 },
                full: { avg10: 0.5, avg60: 0.75 },
              },
            },
            slices: {
              "ci-runners.slice": {
                memory: {
                  some: { avg10: 40, avg60: 35 },
                  full: { avg10: 12.5, avg60: 10 },
                },
              },
            },
          },
        }),
      ],
      history: [],
    });
    const slicePsi = screen.getByTestId("fleet-resource-slice-psi");
    expect(slicePsi.textContent).toBe(
      "ci-runners PSI 10s some/full: mem 40.0%/12.5% · cpu —/— · io —/—"
    );
    const system = screen.getByTestId("fleet-resource-psi");
    expect(system.textContent).toBe(
      "system PSI 10s some/full: mem 1.5%/0.50% · cpu — · io —/—"
    );
    // The 60 s figures ride the tooltip, which mounts on hover.
    await userEvent.hover(slicePsi);
    const tips = await screen.findAllByText(
      /ci-runners PSI 60s some\/full: mem 35\.0%\/10\.0%/
    );
    expect(tips.length).toBeGreaterThan(0);
  });

  it("never prints the kernel's placeholder system CPU full as a measured 0.0%", () => {
    renderStrip({
      latest: [
        host({
          slice_source: "linux_cgroup_v2",
          cgroup_slices: {},
          psi: {
            system: {
              cpu: {
                some: { avg10: 1.54, avg60: 1.79 },
                full: { avg10: 0, avg60: 0 },
              },
            },
          },
        }),
      ],
      history: [],
    });
    const system = screen.getByTestId("fleet-resource-psi").textContent ?? "";
    expect(system).toMatch(/cpu 1\.5% · /);
    expect(system).not.toMatch(/cpu 1\.5%\//);
  });

  it("says 'memory not measured' for a slice with PSI but no memory reading, and draws no PSI line for a slice without one", () => {
    renderStrip({
      latest: [
        host({
          slice_source: "linux_cgroup_v2",
          cgroup_slices: {
            "agent-builds.slice": { memory_current: GIB_ },
          },
          psi: {
            slices: {
              "ci-runners.slice": { io: { some: { avg10: 2 } } },
            },
          },
        }),
      ],
      history: [],
    });
    const rows = screen.getAllByTestId("fleet-resource-slice");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^agent-builds: 1\.0 GB/),
      "ci-runners: memory not measured",
    ]);
    // Only ci-runners sent PSI, so exactly one per-slice PSI line.
    const slicePsi = screen.getAllByTestId("fleet-resource-slice-psi");
    expect(slicePsi).toHaveLength(1);
    expect(slicePsi[0].textContent).toMatch(/^ci-runners PSI 10s/);
    expect(slicePsi[0].textContent).toMatch(/io 2\.0%\/—/);
  });
});
