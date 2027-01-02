/**
 * /admin/coord/devops in presentation mode — plan
 * `2026-10-23-console-presentation-spaces` Phase 7.
 *
 * The arming claim this file holds: `/admin/coord/devops?present=1` shows NO
 * drain control and ONLY aliased machines. It renders the real page through
 * the presentation helper (`renderInPresentationMode` — the real UI Bridge
 * provider, a fixed presenting lens, a ready redaction scope) over the fixture
 * in `src/test/devopsPresentationFixture.ts`, whose every identifier is
 * distinctive and which feeds every free-text carrier the page can render.
 * It asserts:
 *
 *  1. `expectPresentationSafe` — no enabled write control, no write or
 *     undeclared UI Bridge action, no cost, and every section caption renders —
 *     behind every disclosure;
 *  2. no drain lever, dialog or target line, no CI-capacity disclosure, no
 *     rename, no role control and no operator-orientation note — by testid
 *     and by accessible name;
 *  3. NO fixture identifier anywhere in the document — text AND attributes,
 *     behind every disclosure and every tooltip — while each carrier is shown
 *     to be on the page;
 *  4. one machine, one alias, across the machine card, resources, worktree
 *     slots and the audit feed;
 *  5. headline figures and every section's sources with provenance — and a
 *     failed read UNKNOWN, never zero, said in fixed words rather than its own
 *     text, with an operator control proving that text does reach the page;
 *  6. the operator console unchanged: levers, real names, no lens chrome, and
 *     no edit carried over into presentation mode;
 *  7. the route is registered presentation-ready (`presentationReadiness.ts`),
 *     so the console's page gate renders the page rather than withholding it.
 *
 * The headline's derivations are pinned in
 * `components/operations/devOpsHeadline.test.ts`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  expectPresentationSafe,
  renderInPresentationMode,
} from "@/test/presentation";
import {
  FAILURE_REASON_WITHHELD,
  FAILURE_SENTENCE_WITHHELD,
} from "@/components/operations/presentedFailure";
import { DEVOPS_SOURCES } from "@/components/operations/devOpsHeadline";
import { UNKNOWN_AMBER } from "@/components/console";

const httpGet = vi.fn();
const httpFetch = vi.fn();

// Same transport split as `page.test.tsx`: the typed coord reads go through
// `httpClient.fetch` and are answered from `httpGet`'s table as a 200
// Response; everything else is answered by `httpFetch`.
vi.mock("@/services/service-factory", () => ({
  httpClient: {
    get: (...args: unknown[]) => httpGet(...args),
    fetch: async (url: string, init?: unknown) =>
      /fleet\/health|resource-samples|resource-stops|worktree-slots|ci-runners|fault-to-visibility|dispatch-roles|coord\/audit/.test(
        String(url)
      )
        ? new Response(JSON.stringify(await httpGet(url, init)), {
            status: 200,
          })
        : httpFetch(url, init),
  },
}));

// The page's one device-status subscription, seeded with rows that carry
// every free-text field the tile can render.
const deviceStatusRows = new Map<string, unknown>();
/**
 * The stream's read state. A test that makes it fail sets `error`, and sets
 * `everSeeded` false when no fleet read ever answered — the hook's own report
 * for a route that has failed from the start.
 */
const deviceStatusState: {
  error: string | null;
  everSeeded: boolean;
  answeredAtMs: number | null;
} = {
  error: null,
  everSeeded: true,
  answeredAtMs: Date.now(),
};
vi.mock("@/components/operations/useDeviceStatusStream", () => ({
  useDeviceStatusStream: () => ({
    byHostname: deviceStatusRows,
    connected: false,
    error: deviceStatusState.error,
    seeded: true,
    everSeeded: deviceStatusState.everSeeded,
    answeredAtMs: deviceStatusState.everSeeded
      ? deviceStatusState.answeredAtMs
      : null,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/components/operations/useSymbolClaimsStream", () => ({
  useSymbolClaimsStream: () => ({
    byMachine: new Map(),
    error: null,
    refetch: vi.fn(),
  }),
}));

const routerPush = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (...args: unknown[]) => routerPush(...args) }),
  // The console layout's page gate (`PresentationPage`) reads the pathname.
  usePathname: () => "/admin/coord/devops",
}));

// An ADMIN, so every admin-gated write control would render for the
// operator: presentation mode must remove them, not the auth gate.
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({
    isCoordAdmin: true,
    loading: false,
    user: { is_superuser: false, coord_is_admin: true },
  }),
}));
vi.mock("@/contexts/tenant-context", () => ({
  useTenant: () => ({
    tenants: [{ id: "t-a", slug: "a", name: "A", roles: ["admin"] }],
    activeTenantId: "t-a",
  }),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  }),
}));

import CoordDevOpsPage from "./page";
import {
  type CaptionKey,
  FixedPresentationMode,
  NAVIGATION_ONLY_ATTRIBUTE,
  PresentationPage,
  isPresentationReady,
  sessionMachineAliases,
} from "@/components/presentation";

import {
  checkBehindEveryDisclosure,
  DEV_A,
  DEV_B,
  DEVOPS_CAPTIONS,
  type DevOpsFixture,
  DISPLAY_NAME_A,
  ENGINEERING_VOCABULARY,
  engineeringVocabularyOnPage,
  ERROR_DEVICE,
  ERROR_HOST,
  FIRST_PARTY_REPO,
  HOST_A,
  HOST_B,
  machineSectionChips,
  mockDevOpsRoutes,
  MUST_NOT_APPEAR,
  NEUTRAL_FOREIGN_TASK,
  readFailure,
  SCOPE,
  SECTION_SOURCES,
  sectionChips,
  seedDeviceStatus as seedDeviceStatusInto,
  settle,
  toggleOf,
  VOLUME_MOUNT,
} from "@/test/devopsPresentationFixture";

/** The page's reads, answered from the fixture's route table. */
function mockRoutes(fixture: DevOpsFixture = {}) {
  mockDevOpsRoutes(httpGet, httpFetch, fixture);
}

/** The device-status stream's rows, seeded from the fixture. */
function seedDeviceStatus() {
  seedDeviceStatusInto(deviceStatusRows);
}

function resetEnvironment() {
  httpGet.mockReset();
  httpFetch.mockReset();
  routerPush.mockReset();
  deviceStatusRows.clear();
  deviceStatusState.error = null;
  deviceStatusState.everSeeded = true;
  deviceStatusState.answeredAtMs = Date.now();
  window.localStorage.clear();
  window.sessionStorage.clear();
  sessionMachineAliases.reset();
  // The audit panel is collapsed by default; its persisted choice opens it,
  // so its rows are in the document to be checked.
  window.localStorage.setItem("devops:operator-audit", "1");
}

/** The device-status tile's line saying whether its list updates live. */
function deviceStatusConnection(): HTMLElement {
  const line = document.querySelector<HTMLElement>(
    "[data-ui-bridge-id='operations.device-status-connection']"
  );
  if (!line)
    throw new Error("the device-status connection line did not render");
  return line;
}

/**
 * The fixture's nth audit row (`AUDIT_ID`), found by its place in the feed: a
 * presented row carries no id for a test to find it by.
 */
function auditRow(n: number): HTMLElement {
  const rows = document.querySelectorAll<HTMLElement>(
    '[data-testid="audit-row-presented"]'
  );
  const row = rows[n - 1];
  if (!row) throw new Error(`no audit row ${n} of ${rows.length}`);
  return row;
}

// The whole-page walks below overran the global 20 s bound in four Frontend CI
// runs on 2026-12-23/24 (three on main), on both CI hosts; the slowest took
// 34.5 s. Same remedy as the digital-twin presentation test: a real hang still
// fails, at 90 s.
vi.setConfig({ testTimeout: 90_000 });

describe("/admin/coord/devops?present=1 — no drain control, only aliased machines", () => {
  beforeEach(resetEnvironment);

  it("is safe to show an outsider: no write control, no cost, every section captioned", async () => {
    mockRoutes();
    seedDeviceStatus();
    const view = renderInPresentationMode(<CoordDevOpsPage />, {
      scope: SCOPE,
    });
    await settle();

    // The live controls that ARE on this page are each navigation-only — and
    // they are here, so the check below is not passing on a page that
    // rendered none of them.
    for (const testId of [
      "coord-devops-credential-dark-badge",
      "coord-devops-conditions-awaiting-badge",
      "fleet-resource-refresh",
      "fleet-worktree-slots-refresh",
    ]) {
      // The strip's badges sit inside the button that carries the mark.
      expect(
        screen.getByTestId(testId).closest("button"),
        testId
      ).toHaveAttribute(NAVIGATION_ONLY_ATTRIBUTE);
    }

    checkBehindEveryDisclosure(() =>
      expectPresentationSafe(view, { captions: DEVOPS_CAPTIONS })
    );
  });

  it("shows no drain control, no CI-capacity edit, no rename and no role control", async () => {
    mockRoutes();
    seedDeviceStatus();
    renderInPresentationMode(<CoordDevOpsPage />, { scope: SCOPE });
    await settle();
    // A role row's write controls live in its detail: open one.
    // `getAllByTestId` throws on none, so the first row exists.
    fireEvent.click(toggleOf(screen.getAllByTestId("fleet-roles-row")[0]!));

    // The link to the maintenance lever — gone, not hidden: it carries the
    // device id and leads to an operator page.
    for (const testId of [
      "machine-maintenance-link",
      "ci-capacity-disclosure",
      "ci-runner-drain-scope",
      "fleet-roles-set-workhorse",
      "fleet-roles-set-bench",
      "fleet-roles-set-ci_node",
      "fleet-roles-by-host",
      "fleet-roles-dialog",
      "operator-audit-resource-key",
    ]) {
      expect(screen.queryByTestId(testId), testId).toBeNull();
    }
    // By accessible name too: the lever is "Drain…" / "Undrain", its submit
    // "Drain machine". (An audit row reading "Drained a machine" is a
    // disclosure, not a lever — `\b` keeps it out of the match.)
    expect(
      screen.queryByRole("button", { name: /^(drain|undrain)\b/i })
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /^rename\b/i })).toBeNull();
    // The operator's orientation notes — where to act, what the list is
    // keyed on, the mirror's window — are not rendered for an outsider.
    for (const testId of [
      "coord-devops-hosted-ci-link-line",
      "coord-devops-join-note",
      "coord-devops-computers-note",
      "ci-runner-mirror-freshness",
    ]) {
      expect(screen.queryByTestId(testId), testId).toBeNull();
    }
    // ...nor the audit feed's note on where the lever it explains lives.
    expect(document.body.textContent).not.toContain(
      "Every operator write coord stamped"
    );

    // What remains is the maintenance STATE, read-only: the drained machine
    // says so, with no actor and no reason — not even in a title.
    const states = screen.getAllByTestId("machine-maintenance-badge");
    expect(states.length).toBeGreaterThan(0);
    const drained = states.filter(
      (s) => s.getAttribute("data-maintenance-state") === "drained_outside"
    );
    expect(drained).toHaveLength(1);
    expect(drained[0]).toHaveTextContent(/drained \(outside a window\)/i);
    expect(drained[0]!.getAttribute("title")).toBeNull();
  });

  it("renders no hostname, device id, display name, repository, person or free text — in text or attributes", async () => {
    mockRoutes();
    seedDeviceStatus();
    renderInPresentationMode(<CoordDevOpsPage />, { scope: SCOPE });
    await settle();

    // Every free-text carrier the fixture feeds IS on the page — so their
    // identifiers' absence below is redaction, not an empty render: the
    // runner's reports (as counts), the dark credential, the setting in
    // effect.
    expect(
      screen.getAllByTestId("devops-runner-wedges-presented")[0]
    ).toHaveTextContent("1 open");
    expect(
      document.querySelector('[data-operations-coord-credential="dark"]')
    ).not.toBeNull();
    expect(
      screen.getByTestId("coord-devops-conditions-setting-12")
    ).toBeTruthy();
    // Both machines report a task, and both are withheld as descriptors —
    // machine A's for naming a client, machine B's ONLY because its
    // repository's owner is not first-party (its text names nobody).
    const taskCells = document.querySelectorAll(
      '[data-ui-bridge-id="operations.device-status-task"]'
    );
    expect(taskCells).toHaveLength(2);
    for (const cell of taskCells) {
      expect(cell.querySelector('[data-redacted="true"]')).not.toBeNull();
    }

    checkBehindEveryDisclosure(() => {
      // `innerHTML` is text AND every attribute: a `data-hostname`, a
      // `title`, a row key or an `href` leaks exactly as visible text does.
      const html = document.body.innerHTML;
      const leaked = MUST_NOT_APPEAR.filter((needle) => html.includes(needle));
      expect(leaked, "identifiers that reached the presentation DOM").toEqual(
        []
      );
    });

    // A tooltip's text is in front of the audience the moment it opens —
    // a coord state's explanation, a stall's detail — and is not in the DOM
    // until then. Open each one in turn and check again.
    let opened = 0;
    for (const trigger of document.querySelectorAll('[data-state="closed"]')) {
      fireEvent.focus(trigger);
      if (trigger.getAttribute("data-state")?.endsWith("open")) opened += 1;
      const html = document.body.innerHTML;
      expect(
        MUST_NOT_APPEAR.filter((needle) => html.includes(needle)),
        "identifiers behind a tooltip"
      ).toEqual([]);
      fireEvent.blur(trigger);
    }
    // The coord-state, stall and resource tooltips really opened.
    expect(opened).toBeGreaterThan(5);

    // Machine A's workstation row notes the CI-host role set under its own
    // name — without the name. (The list orders its rows itself, so each one
    // is opened in turn.)
    const twins: string[] = [];
    const linked: string[] = [];
    const owners: string[] = [];
    for (const row of screen.getAllByTestId("fleet-roles-row")) {
      fireEvent.click(toggleOf(row));
      const twin = screen.queryByTestId("fleet-roles-host-row-twin");
      if (twin) twins.push(twin.textContent ?? "");
      if (within(row).queryByTestId("fleet-roles-linked-machine-closed"))
        linked.push(
          screen.getByTestId("fleet-roles-github-runner-warning").textContent ??
            ""
        );
      const owner = screen.queryByTestId("fleet-roles-linked-hosts-labels");
      if (owner) owners.push(owner.textContent ?? "");
    }
    expect(twins).toHaveLength(1);
    expect(twins[0]).toContain("this machine's name");
    // The CI host linked to machine A says whose role takes no CI: by alias.
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatch(
      /^This host is linked to Machine \S+, whose role takes no CI\./
    );
    // And machine A's row says which CI host still gets jobs: by alias too.
    expect(owners.join(" ")).toMatch(
      /the CI host linked to this machine \(Machine \S+\), because coord cannot/
    );
  });

  it("names a kill switch's repository only when the scope clears it — coord's `repo:` scope included", async () => {
    mockRoutes();
    seedDeviceStatus();
    renderInPresentationMode(<CoordDevOpsPage />, { scope: SCOPE });
    await settle();

    // The partner's: its resource key and its `metadata.scope` are both
    // `repo:acme-partner/secret-repo`, and neither may reach the page.
    fireEvent.click(toggleOf(auditRow(3)));
    const partner = within(auditRow(3)).getByTestId("audit-detail-presented");
    expect(partner.textContent).not.toMatch(/acme|secret/i);
    expect(partner).toHaveTextContent(/Repository · /);

    // The tenant's own: the same row shape, and its repository shows — in
    // the row's label and in the blast radius.
    fireEvent.click(toggleOf(auditRow(4)));
    const own = auditRow(4);
    expect(own).toHaveTextContent(`repo:${FIRST_PARTY_REPO}`);
    expect(
      within(auditRow(4)).getByTestId("audit-blast-presented")
    ).toHaveTextContent(FIRST_PARTY_REPO);
  });

  it("says what a gap or a limit means in plain words, never in coord's vocabulary", async () => {
    mockRoutes();
    seedDeviceStatus();
    renderInPresentationMode(<CoordDevOpsPage />, { scope: SCOPE });
    await settle();

    // The CI panel's missing columns: why they are missing, without the
    // table name or a retired claim that the lane is switched off.
    const gap = screen.getByTestId("ci-run-missing-columns");
    expect(gap).toHaveTextContent(/does not publish them yet/);
    expect(gap.textContent).not.toMatch(/coord\.|still dark|dispatch flag/);

    // The worktree cap is the one reported for the machine — no retired
    // fleet-wide constant, no default.
    fireEvent.focus(screen.getByText("Slots"));
    const capTip = await screen.findByTestId("fleet-worktree-slots-cap-tip");
    expect(capTip).toHaveTextContent(
      "Agent workspaces in use, against the limit reported for this machine."
    );
    expect(capTip.textContent).not.toMatch(/COORD_|default 8/);
    fireEvent.blur(screen.getByText("Slots"));

    // A machine with no recent count says so, without coord's "census".
    const [unknownCell] = screen.getAllByTestId(
      "fleet-worktree-slots-unknown-cell"
    );
    fireEvent.focus(unknownCell!);
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "This machine has sent no recent count, so how many workspaces it holds is unknown."
      )
    );
    expect(document.body.textContent).not.toMatch(/census/);
    fireEvent.blur(unknownCell!);
  });

  it("shows no coord token, table, route or variable — in text, titles or labels, behind every disclosure", async () => {
    mockRoutes();
    seedDeviceStatus();
    renderInPresentationMode(<CoordDevOpsPage />, { scope: SCOPE });
    await settle();
    // Every carrier of coord vocabulary IS on the page — an unlabelled audit
    // action, a role lane's state, the conditions' owners and settings, the
    // slowest fault kinds, the resource legend's one unknown — so the scan
    // below finds translation, not an empty page.
    expect(auditRow(2)).toHaveTextContent("A merge train change");
    expect(
      screen.getByTestId("coord-devops-conditions-domain-merge_train")
    ).toBeTruthy();
    expect(screen.getByTestId("coord-devops-f2v-badge")).toBeTruthy();
    // Coord's runner-database tally carries a verdict newer than this build
    // (`breaker_flapping`): in presentation mode it folds into "other". Read
    // by name, because the badge ends the strip and `textContent` glues its
    // last word onto the next element's, which the page scan cannot split.
    const dbTally = screen.getByTestId("coord-devops-runner-database-badge");
    expect(dbTally).toHaveTextContent(
      "runner database 0 degraded · 0 unknown · 1 ok · 1 other"
    );
    expect(dbTally.textContent).not.toMatch(ENGINEERING_VOCABULARY);
    checkBehindEveryDisclosure(() => {
      expect(engineeringVocabularyOnPage()).toEqual([]);
    });
    // A role row's lane table, opened: coord's state in words.
    const lanes = [
      ...document.querySelectorAll('[data-testid="fleet-roles-lanes"]'),
    ];
    expect(lanes.some((t) => /closed by role/.test(t.textContent ?? ""))).toBe(
      true
    );
  });

  it("says a change was recorded without its author or its reach — in plain words, not the operator's account of coord's fallback", async () => {
    mockRoutes();
    seedDeviceStatus();
    renderInPresentationMode(<CoordDevOpsPage />, { scope: SCOPE });
    await settle();

    // The row coord stamped with the nil operator id, opened.
    fireEvent.click(toggleOf(auditRow(6)));
    const detail = within(auditRow(6)).getByTestId("audit-detail-presented");
    expect(detail).toHaveTextContent("Operator: operator not recorded");
    // Its title says what that means to a reader, and nothing about which
    // coord fallback wrote it.
    expect(
      within(detail).getByTestId("audit-nil-operator").getAttribute("title")
    ).toBe("This change was recorded without who made it.");
    // Who made it is unknown, so it reads on the ignorance-floor amber (R3).
    expect(within(detail).getByTestId("audit-nil-operator")).toHaveClass(
      ...UNKNOWN_AMBER.split(" ")
    );
    // How far it reached was not recorded either, and the row says that too.
    expect(auditRow(6)).toHaveTextContent("reach not stated");
    expect(
      within(auditRow(6)).getByTestId("audit-blast-presented")
    ).toHaveTextContent(
      "how far this change reached is unknown from this row, not zero"
    );
    expect(engineeringVocabularyOnPage()).toEqual([]);
  });

  it("names machines by alias, and one machine by ONE alias across the machine card, the resources table and the worktree slots", async () => {
    mockRoutes();
    seedDeviceStatus();
    renderInPresentationMode(<CoordDevOpsPage />, { scope: SCOPE });
    await settle();

    const aliased = document.querySelectorAll('[data-machine-alias="true"]');
    expect(aliased.length).toBeGreaterThanOrEqual(4);
    for (const el of aliased) {
      expect(el.textContent).toMatch(/^Machine [A-Z]+$/);
    }

    // The registry already holds machine A's letter, linked by device id AND
    // hostname; asking again assigns nothing new.
    const aliasA = sessionMachineAliases.aliasFor({
      deviceId: DEV_A,
      hostname: HOST_A,
    });
    const aliasB = sessionMachineAliases.aliasFor({ deviceId: DEV_B });
    expect(aliasA).not.toBe(aliasB);

    // The full-CPU line: the same alias, and no id or name from the alert row.
    expect(screen.getByTestId("sustained-cpu-machine").textContent).toMatch(
      new RegExp(
        `^${aliasA}: CPU at 98 % or more at coord's .* check, .* · someone is on it$`
      )
    );

    // Machine card: the one carrying the drained state.
    const drainedCard = screen
      .getAllByTestId("machine-maintenance-badge")
      .find(
        (s) => s.getAttribute("data-maintenance-state") === "drained_outside"
      )!
      .closest("[data-operations-machine-card]") as HTMLElement;
    expect(within(drainedCard).getByText(aliasA)).toBeTruthy();
    // Its disk: the figure, named by its position — never by its mount.
    expect(within(drainedCard).getByText("Volume 1")).toBeTruthy();
    expect(drainedCard.querySelector("[data-operations-volume]")).toBeNull();

    // Worktree slots: machine A is the row with a live census.
    const slotRows = screen.getAllByTestId("fleet-worktree-slots-row");
    const knownRow = slotRows.find(
      (r) => r.getAttribute("data-worktree-slots-state") === "known"
    )!;
    expect(knownRow).toHaveTextContent(aliasA);
    expect(knownRow).toHaveTextContent("3/8");

    // Audit feed: the drain row's blast radius names the device by the same
    // alias — not withheld, and not its id.
    fireEvent.click(toggleOf(auditRow(1)));
    expect(
      within(auditRow(1)).getByTestId("audit-blast-presented")
    ).toHaveTextContent(aliasA);
    // A write whose ACTOR is a machine: the Operator line is machine A's
    // alias too, and the machine it released is B's.
    fireEvent.click(toggleOf(auditRow(5)));
    expect(
      within(auditRow(5)).getByTestId("audit-detail-presented")
    ).toHaveTextContent(`Operator: ${aliasA}`);
    expect(
      within(auditRow(5)).getByTestId("audit-blast-presented")
    ).toHaveTextContent(aliasB);
    const unknownRow = slotRows.find(
      (r) => r.getAttribute("data-worktree-slots-state") === "unknown"
    )!;
    expect(unknownRow).toHaveTextContent(aliasB);

    // Resources table: machine A's host lane.
    const resourceRows = screen.getAllByTestId("fleet-resource-row");
    expect(resourceRows.some((r) => r.textContent?.includes(aliasA))).toBe(
      true
    );
    // The CI publisher's "<runner>/<repo>" instance reads by position.
    expect(
      resourceRows.some((r) => r.textContent?.includes("instance 1"))
    ).toBe(true);
    // Each row's disk figure is shown without the sample's mount, a path
    // someone chose that names a client here (the operator test below shows
    // the same rows DO carry it for the operator).
    for (const row of resourceRows) {
      expect(row.textContent).not.toContain(VOLUME_MOUNT);
    }
  });

  it("gives no machine figure when coord's cap withheld a machine that could be degrading", async () => {
    mockRoutes({
      healthExtras: { truncated: true, total: 10_001, degradable_dropped: 1 },
    });
    seedDeviceStatus();
    renderInPresentationMode(<CoordDevOpsPage />, { scope: SCOPE });
    await settle();

    const machines = await screen.findByTestId("devops-headline-machines");
    await waitFor(() =>
      expect(machines).toHaveTextContent(/may leave out one that is degrading/)
    );
    expect(machines).not.toHaveTextContent("2 of 3");
  });

  it("says what coord's roster left out, without coord's own words for why", async () => {
    mockRoutes({
      healthExtras: {
        excluded: null,
        excluded_error: "pool timeout on db-prod-3",
        truncated: true,
        total: 4645,
        degradable_dropped: 0,
        row_cap: { soft: 1000, hard: 10_000 },
      },
    });
    seedDeviceStatus();
    renderInPresentationMode(<CoordDevOpsPage />, { scope: SCOPE });
    await settle();

    const machines = await screen.findByTestId("devops-headline-machines");
    // A roster coord cannot vouch for yields no share to say out loud.
    await waitFor(() =>
      expect(machines).toHaveTextContent(/could not count the machines/)
    );
    expect(machines).not.toHaveTextContent("2 of 3");
    expect(machines).not.toHaveTextContent("db-prod-3");
    const strip = screen.getByTestId("coord-devops-health-strip");
    expect(strip).toHaveTextContent(/lists 3 rows of 4645/);
    expect(strip).not.toHaveTextContent("db-prod-3");
    expect(engineeringVocabularyOnPage()).toEqual([]);
  });

  it("counts no abandoned row among the machines any headline figure divides by", async () => {
    mockRoutes({
      extraDevices: [
        { device_id: "dev-gone", hostname: "gone-box", state: "abandoned" },
        { device_id: "dev-gone-2", hostname: "gone-box-2", state: "abandoned" },
      ],
      healthExtras: { total: 5 },
    });
    seedDeviceStatus();
    renderInPresentationMode(<CoordDevOpsPage />, { scope: SCOPE });
    // Not `settle()`: it pins the fixture's three slot rows, and the machine
    // list below still shows these two.
    const machines = await screen.findByTestId("devops-headline-machines");
    await waitFor(() => expect(machines).toHaveTextContent("2 of 3"));
    expect(machines).toHaveTextContent(
      /2 machines the coordination service marked abandoned/
    );
    // The nav is operator-only, so its reconcile line is too.
    expect(
      screen.getByTestId("coord-devops-health-strip")
    ).not.toHaveTextContent("The nav's");
    const workspaces = screen.getByTestId("devops-headline-workspaces");
    await waitFor(() => expect(workspaces).toHaveTextContent("3 of 8"));
    expect(workspaces).toHaveTextContent(/2 machines not counted/);
  });

  it("opens with three headline figures, each with its provenance", async () => {
    mockRoutes();
    seedDeviceStatus();
    renderInPresentationMode(<CoordDevOpsPage />, { scope: SCOPE });
    await settle();

    const machines = await screen.findByTestId("devops-headline-machines");
    // Two of the three coord devices report healthy.
    await waitFor(() => expect(machines).toHaveTextContent("2 of 3"));
    expect(machines).toHaveTextContent(/1 degraded/);

    const workspaces = screen.getByTestId("devops-headline-workspaces");
    // Machine A's 3 of 8. Machine B has no recent census and the CI device is
    // not on the slot read at all: neither is counted, and both are named.
    await waitFor(() => expect(workspaces).toHaveTextContent("3 of 8"));
    expect(workspaces).toHaveTextContent(/2 machines not counted/);

    const ci = screen.getByTestId("devops-headline-ci");
    await waitFor(() => expect(ci).toHaveTextContent("1 of 1"));

    for (const id of [
      "devops-headline-machines-provenance",
      "devops-headline-workspaces-provenance",
      "devops-headline-ci-provenance",
    ]) {
      const chip = screen.getByTestId(id);
      expect(chip.getAttribute("data-provenance-known"), id).toBe("true");
      expect(chip).toHaveTextContent(/source: coord/);
      expect(chip).toHaveTextContent(/as of /);
    }

    // EVERY captioned section names every read its numbers come from — the
    // machine list's disk, drain and device-status times included, and the
    // health strip's device-status reports, which its credential badges count
    // from — and each one answered, so each is dated. (A chip whose as-of went
    // missing, or one source too few, fails here by section and source.)
    await waitFor(() => {
      for (const [id, sources] of SECTION_SOURCES) {
        const chips = sectionChips(id);
        expect([...chips.keys()].sort(), id).toEqual([...sources].sort());
        for (const [source, chip] of chips) {
          expect(
            chip.getAttribute("data-provenance-known"),
            `${id}: ${source}`
          ).toBe("true");
        }
      }
    });
    expect(SECTION_SOURCES.map(([id]) => id).sort()).toEqual(
      DEVOPS_CAPTIONS.filter((id) => id !== "dev-ops.page").sort()
    );
  });

  it("a device-status read that answered with no row is dated by that answer on both sections that show it, through a later failure; rows pushed before any read answered date nothing", async () => {
    const chipKnown = (id: "dev-ops.health-strip" | "dev-ops.machines") =>
      sectionChips(id)
        .get(DEVOPS_SOURCES.deviceStatus)
        ?.getAttribute("data-provenance-known");
    const expectBoth = (known: "true" | "false") =>
      waitFor(() => {
        expect(chipKnown("dev-ops.health-strip")).toBe(known);
        expect(chipKnown("dev-ops.machines")).toBe(known);
      });

    const expectBothDated = () =>
      waitFor(() => {
        for (const id of [
          "dev-ops.health-strip",
          "dev-ops.machines",
        ] as const) {
          expect(
            sectionChips(id).get(DEVOPS_SOURCES.deviceStatus)
          ).toHaveTextContent("as of 3m ago");
        }
      });

    deviceStatusState.answeredAtMs = Date.now() - 180_000;
    mockRoutes();
    const answered = renderInPresentationMode(<CoordDevOpsPage />, {
      scope: SCOPE,
    });
    await settle();
    await expectBoth("true");
    await expectBothDated();
    answered.unmount();

    deviceStatusState.error = "HTTP 500";
    const stale = renderInPresentationMode(<CoordDevOpsPage />, {
      scope: SCOPE,
    });
    await settle();
    await expectBoth("true");
    await expectBothDated();
    stale.unmount();

    // Rows kept through the failure: last-known words, safe to present.
    seedDeviceStatus();
    const lastKnown = renderInPresentationMode(<CoordDevOpsPage />, {
      scope: SCOPE,
    });
    await settle();
    expect(
      await screen.findByTestId("device-status-last-known")
    ).toBeInTheDocument();
    expectPresentationSafe(lastKnown, { captions: DEVOPS_CAPTIONS });
    lastKnown.unmount();

    deviceStatusState.everSeeded = false;
    renderInPresentationMode(<CoordDevOpsPage />, { scope: SCOPE });
    await settle();
    await expectBoth("false");
  });

  it("a read that answered and then failed is dated UNKNOWN where its section shows nothing from it — drain, roles, the audit feed", async () => {
    // The hooks KEEP the last answer's date through a failed poll
    // (`devOpsAsOf.test.ts`), so only each section's own gate stops an
    // unknown read being dated by the last good one. Exercised the way the
    // page meets it: each read answers, then starts failing.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const failingRoutes: string[] = [];
    try {
      mockRoutes({ failingRoutes });
      seedDeviceStatus();
      const view = renderInPresentationMode(<CoordDevOpsPage />, {
        scope: SCOPE,
      });
      await settle();
      const known = (id: CaptionKey, source: string) =>
        sectionChips(id).get(source)?.getAttribute("data-provenance-known");
      await waitFor(() => {
        expect(known("dev-ops.machines", DEVOPS_SOURCES.drainState)).toBe(
          "true"
        );
        expect(known("dev-ops.roles", DEVOPS_SOURCES.dispatchRoles)).toBe(
          "true"
        );
        expect(known("dev-ops.audit", DEVOPS_SOURCES.operatorAudit)).toBe(
          "true"
        );
      });
      const drainedBefore = screen
        .getAllByTestId("machine-maintenance-badge")
        .filter(
          (s) => s.getAttribute("data-maintenance-state") === "drained_outside"
        );
      expect(drainedBefore).toHaveLength(1);
      // Cards the machines stub does not list already read UNKNOWN, so the
      // check below counts: the drained card must be the one that joins them.
      const unknownBefore = screen
        .getAllByTestId("machine-maintenance-badge")
        .filter(
          (s) => s.getAttribute("data-maintenance-state") === "unknown"
        ).length;

      failingRoutes.push("/fleet/drain", "dispatch-roles", "coord/audit");
      // The drain and role polls run every 30 s; the audit feed is re-read
      // by its Refresh (navigation-only, so it is live while presenting).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
      fireEvent.click(screen.getByTestId("operator-audit-refresh"));

      // Each failure has landed — not merely a re-read in flight: the machine
      // cards stay, each drain UNKNOWN rather than the last state read, and
      // the roles and the feed say their reads failed...
      await waitFor(() => {
        const drains = screen.getAllByTestId("machine-maintenance-badge");
        expect(
          drains.filter(
            (s) =>
              s.getAttribute("data-maintenance-state") === "drained_outside"
          )
        ).toHaveLength(0);
        expect(
          drains.filter(
            (s) => s.getAttribute("data-maintenance-state") === "unknown"
          )
        ).toHaveLength(unknownBefore + 1);
        expect(screen.getByTestId("fleet-roles-unknown")).toBeTruthy();
        expect(screen.getByTestId("operator-audit-error")).toBeTruthy();
      });
      // ...and none of the three is dated by its last good answer.
      expect(known("dev-ops.machines", DEVOPS_SOURCES.drainState)).toBe(
        "false"
      );
      expect(known("dev-ops.roles", DEVOPS_SOURCES.dispatchRoles)).toBe(
        "false"
      );
      expect(known("dev-ops.audit", DEVOPS_SOURCES.operatorAudit)).toBe(
        "false"
      );
      // The reads that kept answering stay dated.
      expect(known("dev-ops.machines", DEVOPS_SOURCES.fleetHealth)).toBe(
        "true"
      );
      expect(known("dev-ops.resources", DEVOPS_SOURCES.resourceSamples)).toBe(
        "true"
      );
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders a failed poll's figure UNKNOWN with its reason — never zero — and leaves the others standing", async () => {
    mockRoutes({ worktreeSlotsFail: true });
    seedDeviceStatus();
    renderInPresentationMode(<CoordDevOpsPage />, { scope: SCOPE });
    await screen.findByTestId("devops-headline-strip");

    const workspaces = screen.getByTestId("devops-headline-workspaces");
    await waitFor(() =>
      expect(workspaces.getAttribute("data-headline-known")).toBe("false")
    );
    // The FIGURE is the word UNKNOWN — not a 0, a dash or a blank (the chip
    // saying "as of UNKNOWN" beside it does not count).
    expect(
      workspaces.querySelector('[data-headline-part="value"]')?.textContent
    ).toBe("UNKNOWN");
    expect(workspaces).toHaveTextContent(
      /latest read of agent workspaces failed/
    );
    expect(workspaces).not.toHaveTextContent(/\b0 of\b/);
    const chip = screen.getByTestId("devops-headline-workspaces-provenance");
    expect(chip.getAttribute("data-provenance-known")).toBe("false");

    // The two other polls answered; their figures stand.
    await waitFor(() =>
      expect(screen.getByTestId("devops-headline-machines")).toHaveTextContent(
        "2 of 3"
      )
    );
    expect(
      screen
        .getByTestId("devops-headline-ci")
        .getAttribute("data-headline-known")
    ).toBe("true");
  });
});

describe("/admin/coord/devops?present=1 — a failed read says it failed, in fixed words", () => {
  beforeEach(resetEnvironment);

  /** Wait for every panel that raises its own failure to have raised it. */
  async function settleFailures(arm: "all" | "all-but-fleet-health") {
    await screen.findByTestId("devops-headline-strip");
    for (const testId of [
      "fleet-roles-unknown",
      "operator-audit-error",
      "fleet-resource-error",
      "ci-run-error",
      "fleet-worktree-slots-error",
      "fleet-resource-stops-error",
    ]) {
      await waitFor(() => expect(screen.getByTestId(testId)).toBeTruthy());
    }
    if (arm === "all") {
      await screen.findByText("Backend Unreachable");
    } else {
      await waitFor(() =>
        expect(
          document.querySelectorAll("[data-operations-machine-card]").length
        ).toBeGreaterThan(0)
      );
      await waitFor(() =>
        expect(
          screen.getByTestId("coord-devops-credential-unknown-badge")
        ).toBeTruthy()
      );
    }
  }

  /** What every arm holds: no failure's own text, and each failure stated. */
  function expectFailuresInFixedWords() {
    const html = document.body.innerHTML;
    expect(html).not.toContain(ERROR_HOST);
    expect(html).not.toContain(ERROR_DEVICE);
    // No device-status read ever answered, so whether any machine reported is
    // UNKNOWN — said in fixed words, never "no machine has reported", and
    // never a count of 0.
    expect(screen.getByTestId("device-status-unknown")).toHaveTextContent(
      "UNKNOWN — the machines' status reports could not be read, so whether any machine has reported what it is working on is not known."
    );
    expect(screen.queryByTestId("device-status-empty")).toBeNull();
    expect(screen.queryByTestId("device-status-stale-empty")).toBeNull();
    expect(screen.getByTestId("device-status-count").textContent).toBe(
      "unknown"
    );
    // Both are ignorance, on the ignorance-floor amber — never calm (R3).
    for (const testId of ["device-status-unknown", "device-status-count"]) {
      expect(screen.getByTestId(testId), testId).toHaveClass(
        ...UNKNOWN_AMBER.split(" ")
      );
    }
    // ...and the sections that count from those reports date them UNKNOWN
    // too, so the page does not contradict itself.
    for (const id of ["dev-ops.health-strip", "dev-ops.machines"] as const) {
      expect(
        sectionChips(id)
          .get(DEVOPS_SOURCES.deviceStatus)
          ?.getAttribute("data-provenance-known"),
        id
      ).toBe("false");
    }
    // The socket is down, so the list is re-read on the stream's fallback
    // poll: said as that cadence, without naming the transport.
    expect(deviceStatusConnection().textContent).toBe(
      "re-read every few seconds"
    );
    // ...and nothing anywhere on the page is coord's own vocabulary.
    expect(engineeringVocabularyOnPage()).toEqual([]);
    expect(screen.getByTestId("fleet-roles-unknown")).toHaveTextContent(
      FAILURE_SENTENCE_WITHHELD
    );
    for (const testId of [
      "operator-audit-error",
      "fleet-resource-error",
      "ci-run-error",
      "fleet-worktree-slots-error",
      "fleet-resource-stops-error",
    ]) {
      expect(screen.getByTestId(testId), testId).toHaveTextContent(
        FAILURE_REASON_WITHHELD
      );
    }
    // UNKNOWN, never zero, at the top too.
    for (const id of ["devops-headline-workspaces", "devops-headline-ci"]) {
      expect(
        screen.getByTestId(id).getAttribute("data-headline-known"),
        id
      ).toBe("false");
    }
  }

  it("every read fails: no failure's own text reaches the page, and every panel says it failed", async () => {
    mockRoutes({ fail: "all" });
    deviceStatusState.error = readFailure("/coord/device-status").message;
    // The route has failed from the start: no fleet read ever answered.
    deviceStatusState.everSeeded = false;
    const view = renderInPresentationMode(<CoordDevOpsPage />, {
      scope: SCOPE,
    });
    await settleFailures("all");

    expectFailuresInFixedWords();
    expect(
      screen
        .getByTestId("devops-headline-machines")
        .getAttribute("data-headline-known")
    ).toBe("false");
    // The machine inventory's own failure, and no operator next step.
    expect(document.body).toHaveTextContent(FAILURE_SENTENCE_WITHHELD);
    expect(document.body.textContent).not.toContain("localhost:8000");
    // The health strip's detail and the conditions panel say it in the same
    // fixed words.
    expect(screen.getByTestId("coord-devops-health-strip")).toHaveTextContent(
      FAILURE_REASON_WITHHELD
    );
    expect(
      screen.getByTestId("coord-devops-conditions-panel")
    ).toHaveTextContent(FAILURE_REASON_WITHHELD);
    expectPresentationSafe(view, { captions: DEVOPS_CAPTIONS });
  });

  it("coord's fleet health answers and every other read fails: the machine cards say so in fixed words too", async () => {
    mockRoutes({ fail: "all-but-fleet-health" });
    deviceStatusState.error = readFailure("/coord/device-status").message;
    // The route has failed from the start: no fleet read ever answered.
    deviceStatusState.everSeeded = false;
    const view = renderInPresentationMode(<CoordDevOpsPage />, {
      scope: SCOPE,
    });
    await settleFailures("all-but-fleet-health");

    expectFailuresInFixedWords();
    // The credential badge's tooltip quotes the stream's failure.
    expect(
      screen
        .getByTestId("coord-devops-credential-unknown-badge")
        .getAttribute("title")
    ).toContain(FAILURE_REASON_WITHHELD);
    // Every machine's maintenance state is UNKNOWN — said, not guessed, and
    // the failed read's own text is not carried in a title.
    const drains = screen.getAllByTestId("machine-maintenance-badge");
    expect(drains.length).toBeGreaterThan(0);
    for (const d of drains) {
      expect(d.getAttribute("data-maintenance-state")).toBe("unknown");
      expect(d).toHaveTextContent(/maintenance unknown/i);
      expect(d.getAttribute("title")).toBeNull();
    }
    // The runner inventory did not answer, so its counts are UNKNOWN — never
    // "Runners 0 · Healthy 0".
    for (const label of [
      "Runners",
      "Healthy",
      "Running Tasks",
      "CC Sessions",
    ]) {
      const stat = screen.getByText(label, { exact: true, selector: "span" })
        .parentElement as HTMLElement;
      expect(stat, label).toHaveTextContent(`${label}unknown`);
    }
    // ...and "Healthy" does not wear the green of a fleet whose every runner
    // is healthy.
    const healthy = screen.getByText("Healthy", {
      exact: true,
      selector: "span",
    }).parentElement as HTMLElement;
    expect(healthy.querySelector('[data-slot="badge"]')).not.toHaveClass(
      "bg-success"
    );
    // Each read that failed is dated UNKNOWN — a failed poll never makes the
    // section look current — while coord's fleet health, which answered, is
    // dated.
    const chips = machineSectionChips();
    expect(
      chips
        .get(DEVOPS_SOURCES.fleetHealth)
        ?.getAttribute("data-provenance-known")
    ).toBe("true");
    for (const source of [
      DEVOPS_SOURCES.runnerInventory,
      DEVOPS_SOURCES.ciRunnerMirror,
      DEVOPS_SOURCES.diskTelemetry,
      DEVOPS_SOURCES.drainState,
    ]) {
      expect(
        chips.get(source)?.getAttribute("data-provenance-known"),
        source
      ).toBe("false");
    }
    // ...and the machine list's refresh-loop clock — "Updated 0s ago", stamped
    // although the inventory read just failed — is not on the page to
    // contradict that chip. (The operator control below shows it IS rendered
    // for the operator in this same state.)
    // (`textContent` glues adjacent cells together — "not readUpdated" — so
    // the pattern keys on the word and the space after it, not a boundary.)
    expect(screen.getByTestId("coord-devops-machines").textContent).not.toMatch(
      /Updated\s/
    );
    expectPresentationSafe(view, { captions: DEVOPS_CAPTIONS });
  });

  it("(control) the same failures DO carry their own text for the operator", async () => {
    mockRoutes({ fail: "all-but-fleet-health" });
    deviceStatusState.error = readFailure("/coord/device-status").message;
    // The route has failed from the start: no fleet read ever answered.
    deviceStatusState.everSeeded = false;
    render(
      <FixedPresentationMode presenting={false}>
        <CoordDevOpsPage />
      </FixedPresentationMode>
    );
    for (const testId of [
      "fleet-roles-unknown",
      "operator-audit-error",
      "fleet-resource-error",
      "ci-run-error",
      "fleet-worktree-slots-error",
    ]) {
      // So the presentation arms above are not passing on a fixture whose
      // failures never reached the page at all.
      await waitFor(() =>
        expect(screen.getByTestId(testId), testId).toHaveTextContent(ERROR_HOST)
      );
    }
    expect(
      screen
        .getByTestId("coord-devops-credential-unknown-badge")
        .getAttribute("title")
    ).toContain(ERROR_HOST);
    // The device-status read's own failure reaches the operator — and an
    // empty list over it is UNKNOWN for the operator too, never "no devices
    // reporting status" (whose route note `FleetOverview.presentation.test`
    // pins over a read that answered empty).
    expect(screen.getByTestId("device-status-unknown")).toHaveTextContent(
      ERROR_HOST
    );
    expect(screen.queryByTestId("device-status-empty")).toBeNull();
    expect(screen.getByTestId("device-status-count").textContent).toBe(
      "unknown"
    );
    // The transport is the operator's to know.
    expect(deviceStatusConnection().textContent).toBe("polling (WS offline)");
    // The machine list's refresh-loop clock is the operator's: shown here,
    // over the same failed inventory read the presentation arm hides it over.
    await waitFor(() =>
      expect(screen.getByTestId("coord-devops-machines").textContent).toMatch(
        /Updated\s/
      )
    );
  });
});

describe("/admin/coord/devops?present=1 — the console's page gate renders it", () => {
  beforeEach(resetEnvironment);

  it("is registered presentation-ready, so PresentationPage shows the page instead of withholding it", async () => {
    // The registration (`presentationReadiness.ts`) is what this whole file
    // is the proof of. Rendered bare, every test above would pass for a page
    // the console never shows an evaluator: without the entry the layout's
    // gate swaps the page for "Shown in the operator view only".
    expect(isPresentationReady("/admin/coord/devops")).toBe(true);

    mockRoutes();
    seedDeviceStatus();
    renderInPresentationMode(
      <PresentationPage>
        <CoordDevOpsPage />
      </PresentationPage>,
      { scope: SCOPE }
    );
    await settle();

    expect(screen.queryByTestId("presentation-withheld-page")).toBeNull();
    expect(screen.getByTestId("devops-headline-strip")).toBeTruthy();
  });
});

describe("/admin/coord/devops for the operator — the console is unchanged", () => {
  beforeEach(resetEnvironment);

  it("still shows the maintenance link, the rename, the CI capacity and the real names; no headline, no captions", async () => {
    mockRoutes();
    seedDeviceStatus();
    render(
      <FixedPresentationMode presenting={false}>
        <CoordDevOpsPage />
      </FixedPresentationMode>
    );

    await waitFor(() =>
      expect(
        screen.getAllByTestId("machine-maintenance-link").length
      ).toBeGreaterThan(0)
    );
    // Machine A is drained outside any window; the operator sees its badge
    // with the reason in its title, and the CI host by name.
    const drainedBadges = screen
      .getAllByTestId("machine-maintenance-badge")
      .filter(
        (s) => s.getAttribute("data-maintenance-state") === "drained_outside"
      );
    expect(drainedBadges).toHaveLength(1);
    expect(
      screen.getAllByTestId("machine-maintenance-ci-hosts")[0]
    ).toHaveTextContent(`${HOST_A}-wsl`);
    expect(screen.getAllByTestId("ci-capacity-disclosure")).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: /rename/i }).length
    ).toBeGreaterThan(0);

    // Real names: the operator's alias for machine A, and the hostnames.
    expect(screen.getAllByText(DISPLAY_NAME_A).length).toBeGreaterThan(0);
    // ...and every task as reported, the one withheld from an outsider for
    // its repository's owner alone included.
    expect(document.body.textContent).toContain(NEUTRAL_FOREIGN_TASK);
    expect(document.body.innerHTML).toContain(HOST_B);
    // The operator still reads the volume's own mount — on the machine card
    // and beside each resources row's disk figure.
    expect(screen.getAllByText(VOLUME_MOUNT).length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("fleet-resource-row")
          .some((r) => r.textContent?.includes(VOLUME_MOUNT))
      ).toBe(true)
    );
    expect(document.querySelector('[data-machine-alias="true"]')).toBeNull();

    expect(screen.queryByTestId("devops-headline-strip")).toBeNull();
    expect(document.querySelector("[data-presentation-caption]")).toBeNull();
    expect(document.querySelector("[data-provenance]")).toBeNull();

    // The operator's CI note names coord's table, and no longer claims the
    // lane behind it is switched off (coord's ci_dispatch.rs: armed).
    const gap = await screen.findByTestId("ci-run-missing-columns");
    expect(gap).toHaveTextContent("coord.ci_dispatches");
    expect(gap.textContent).not.toMatch(/still dark|dispatch flag/);
    // The worktree cap is the one coord reports for the machine — not the
    // retired fleet-wide constant.
    fireEvent.focus(await screen.findByText("Slots"));
    const capTip = await screen.findByTestId("fleet-worktree-slots-cap-tip");
    expect(capTip).toHaveTextContent(
      "Active worktree allocations against the cap coord reports for this machine."
    );
    expect(capTip.textContent).not.toMatch(/COORD_MAX_WORKTREES|default 8/);
  });

  it("a rename begun by the operator does not carry over into presentation mode", async () => {
    mockRoutes();
    seedDeviceStatus();
    const view = render(
      <FixedPresentationMode presenting={false}>
        <CoordDevOpsPage />
      </FixedPresentationMode>
    );
    const [rename] = await screen.findAllByRole("button", {
      name: /^rename /i,
    });
    fireEvent.click(rename!);
    // The edit is open, with the machine's real name in it.
    expect(screen.getByRole("textbox", { name: /^rename /i })).toBeTruthy();

    // The operator switches to presenting mid-edit.
    view.rerender(
      <FixedPresentationMode presenting>
        <CoordDevOpsPage />
      </FixedPresentationMode>
    );
    expect(screen.queryByRole("textbox", { name: /^rename /i })).toBeNull();
  });
});
