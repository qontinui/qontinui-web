/**
 * CiRepoStrip — "Notify when green" arm-outcome reporting.
 *
 * Was `CiStatusPanel`, mounted on `/admin/coord/pipeline` under the hero; the
 * 2026-09-19 redesign moved it onto the Train tab's repo axis. The arm-outcome
 * contract below is unchanged by that move and these tests are carried over
 * verbatim — the component's rename is the only edit. Two NEW properties the
 * move is responsible for are asserted at the end of this file.
 *
 * Follow-up to plan `2026-08-03-gate-class-producers-and-clearance-rules-inert`
 * Phase 3. P3 stopped the backend from swallowing `gate_class` and declared
 * `warnings` on the response so coord's signal stayed reachable — but nothing
 * downstream read it, and the panel reported every 200 as a successfully armed
 * gate.
 *
 * The load-bearing contract here is that a 200 is NOT success on its own.
 * coord evaluates the CiGreen predicate once at registration and reports
 * `initial_verdict`; only `open` means "armed, waiting". `cleared` means the
 * repo was already green (no notification is coming) and `failed` /
 * `misconfigured` mean the gate will never fire. An unrecognized or absent
 * verdict must read as unknown, never as success.
 *
 * `useCiStatusStream` and `httpClient` are stubbed so the render is isolated
 * to the panel itself.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const fetchMock = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: (...args: unknown[]) => fetchMock(...args) },
}));
const useCiStatusStreamMock = vi.fn();
vi.mock("./useCiStatusStream", () => ({
  useCiStatusStream: (...args: unknown[]) => useCiStatusStreamMock(...args),
}));

import { CiRepoStrip } from "./CiRepoStrip";
import {
  ATTENTION_DOT_CLASS,
  AUTHOR_DOT_RING,
} from "@/components/console/statusRow";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { MainCiVerdict, RepoCiRow } from "./types";

const GATE_ID = "77777777-7777-7777-7777-777777777777";

function ciRow(overrides: Partial<RepoCiRow> = {}): RepoCiRow {
  return {
    repo: "qontinui/qontinui-web",
    // Not green, so the "Notify when green" action is enabled.
    main_verdict: "red",
    open_pr_checks: { success: 0, failure: 0, pending: 0 },
    latest_details_url: null,
    main_head_sha: "abc123",
    ...overrides,
  };
}

/** Render the strip with one repo row and coord's register response stubbed. */
function renderWithCoordResponse(body: Record<string, unknown>) {
  useCiStatusStreamMock.mockReturnValue({
    byRepo: new Map([["qontinui/qontinui-web", ciRow()]]),
    connected: true,
    seeded: true,
    error: null,
  });
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
  // The app mounts a TooltipProvider higher up; supply one here so the
  // panel's tooltips (including the arm-outcome detail) can render.
  return render(
    <TooltipProvider>
      <CiRepoStrip />
    </TooltipProvider>
  );
}

async function clickNotify(container: HTMLElement) {
  const button = container.querySelector<HTMLButtonElement>(
    "[data-action='notify-when-green']"
  );
  expect(button).not.toBeNull();
  await userEvent.click(button!);
  await waitFor(() =>
    expect(container.querySelector("[data-arm-tone]")).not.toBeNull()
  );
  return container.querySelector("[data-arm-tone]")!;
}

describe("CiRepoStrip notify-when-green arm outcome", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reports an `open` verdict as armed", async () => {
    const { container } = renderWithCoordResponse({
      gate_id: GATE_ID,
      warnings: [],
      initial_verdict: "open",
    });
    const chip = await clickNotify(container);
    expect(chip.getAttribute("data-arm-tone")).toBe("armed");
    expect(chip.textContent).toContain("gate armed");
    // Namespaced away from `data-gate-id`, which the console uses for gate
    // ROWS (`GatesTable` / `GateActions`).
    expect(chip.getAttribute("data-arm-gate-id")).toBe(GATE_ID);
    expect(chip.getAttribute("data-gate-id")).toBeNull();
  });

  it("does NOT report `cleared` as armed — the repo was already green", async () => {
    const { container } = renderWithCoordResponse({
      gate_id: GATE_ID,
      warnings: [],
      initial_verdict: "cleared",
      initial_verdict_reason: "main is green at abc123",
    });
    const chip = await clickNotify(container);
    expect(chip.getAttribute("data-arm-tone")).toBe("cleared");
    expect(chip.textContent).toContain("already green");
    expect(chip.textContent).not.toContain("gate armed");
  });

  it("does NOT report `misconfigured` as armed — the gate will never fire", async () => {
    const { container } = renderWithCoordResponse({
      gate_id: GATE_ID,
      warnings: ["initial evaluation could not be completed"],
      initial_verdict: "misconfigured",
      initial_verdict_reason: "repo qontinui/qontinui-web not found",
    });
    const chip = await clickNotify(container);
    expect(chip.getAttribute("data-arm-tone")).toBe("dead");
    expect(chip.textContent).toContain("will not fire");
  });

  it("treats `failed` as a gate that will never fire", async () => {
    const { container } = renderWithCoordResponse({
      gate_id: GATE_ID,
      warnings: [],
      initial_verdict: "failed",
    });
    const chip = await clickNotify(container);
    expect(chip.getAttribute("data-arm-tone")).toBe("dead");
  });

  it("treats an ABSENT verdict as unknown, never as armed", async () => {
    // A coord that reports no verdict. Claiming "armed" on absent evidence is
    // the false-success this reporting exists to close.
    const { container } = renderWithCoordResponse({ gate_id: GATE_ID });
    const chip = await clickNotify(container);
    expect(chip.getAttribute("data-arm-tone")).toBe("unknown");
    expect(chip.textContent).not.toContain("gate armed");
  });

  it("treats an UNRECOGNIZED verdict as unknown, never as armed", async () => {
    const { container } = renderWithCoordResponse({
      gate_id: GATE_ID,
      initial_verdict: "some-future-coord-verdict",
    });
    const chip = await clickNotify(container);
    expect(chip.getAttribute("data-arm-tone")).toBe("unknown");
    expect(chip.textContent).not.toContain("gate armed");
  });

  it("surfaces coord's warnings on an otherwise-armed gate", async () => {
    // `warnings` already carries coord's `steer` string when one applies, so
    // this is also the steer path.
    const steer = "this repo's PRs are orchestrated; prefer the merge train";
    const { container } = renderWithCoordResponse({
      gate_id: GATE_ID,
      warnings: [steer],
      initial_verdict: "open",
    });
    const chip = await clickNotify(container);
    expect(chip.getAttribute("data-arm-tone")).toBe("armed");
    // The warning rides the tooltip, which mounts on hover.
    await userEvent.hover(chip);
    await waitFor(() =>
      expect(screen.getAllByText(steer).length).toBeGreaterThan(0)
    );
  });
});

// ---------------------------------------------------------------------------
// What the 2026-09-19 move is responsible for.
//
// Both of these are properties of the COMPONENT's shape rather than of any
// render, which is why they are asserted at the source. A render test cannot
// see "the fetch is owned above the disclosure" — that was exactly how the R7
// violation survived in `CiStatusPanel` unnoticed.
// ---------------------------------------------------------------------------

describe("CiRepoStrip structure", () => {
  const SRC = readFileSync(join(__dirname, "CiRepoStrip.tsx"), "utf8");
  /**
   * The source with its comments removed.
   *
   * Scanning the raw text does not work here and the reason is worth stating:
   * this module's header, and its component docblock, both name
   * `<CollapsiblePanel>` — because recording what a file stopped doing is how
   * the next author learns not to redo it. A substring check over the raw
   * source would make that documentation illegal, which is the wrong
   * incentive to build into a test.
   */
  const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, "").replace(
    // Line comments only — anchored on start-or-whitespace so it does not
    // also truncate every line containing a `https://` URL, which the naive
    // `\/\/.*$` did (it ate `repoPrQueueHref`'s template literal, leaving
    // `CODE` quietly not being what this comment says it is).
    /(^|\s)\/\/.*$/gm,
    "$1"
  );

  it("owns its transport, and is not wrapped in a panel that outlives it", () => {
    // The R7 violation this component used to BE: `useCiStatusStream()` sat
    // above a `<CollapsiblePanel>`, so the REST seed, the WebSocket and the
    // poll ran for every visitor to /admin/coord/pipeline whether or not they
    // ever opened it. Laziness now comes from the Train tab not being mounted,
    // which only holds while this file has no panel of its own to hide behind.
    expect(CODE).toContain("useCiStatusStream()");
    expect(CODE).not.toContain("CollapsiblePanel");
  });

  it("renders one repo as ONE row (R2), not a stacked two-line card", () => {
    // ASSERTED ON DESCENDANTS, and that is the whole point of this test.
    //
    // The first version checked `flex`, `items-center` and `not flex-wrap` on
    // the `[data-ci-repo]` element itself — and review showed all three of
    // those passed against the PRE-redesign markup this test claims to forbid
    // (`flex items-center gap-3 px-3 py-2 border rounded-md …`). The stacking
    // was never on the row element; it was in a child that wrapped the repo
    // name in a `<p>` over a second `flex-wrap` line of badges. A test that
    // cannot fail against the thing it forbids is worse than no test, because
    // it reads as coverage.
    useCiStatusStreamMock.mockReturnValue({
      byRepo: new Map([
        ["qontinui/qontinui-web", ciRow()],
        ["qontinui/qontinui-coord", ciRow({ repo: "qontinui/qontinui-coord" })],
      ]),
      connected: true,
      seeded: true,
      error: null,
    });
    const { container } = render(
      <TooltipProvider>
        <CiRepoStrip />
      </TooltipProvider>
    );
    const rows = container.querySelectorAll("[data-ci-repo]");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      // R2's mechanism: a single horizontal flexbox. What it forbids is a row
      // whose height changes, because vertical rhythm is what a list is
      // skimmed by — so no descendant may wrap, anywhere in the subtree.
      expect(row.className).toContain("flex");
      expect(row.className).toContain("items-center");
      expect(row.querySelectorAll(".flex-wrap")).toHaveLength(0);
      // And no block-level stacking container: the old shape's tell was a
      // `<p>` holding the repo name above a sibling div of badges.
      expect(row.querySelectorAll("p")).toHaveLength(0);
      // The repo name and the verdict badge are SIBLINGS on one line, not
      // parent-and-child on two.
      const repoName = within(row as HTMLElement).getByText(
        /qontinui-(web|coord)$/
      );
      const verdict = within(row as HTMLElement).getByText(/^(✕ )?main:/);
      expect(repoName.parentElement).toBe(verdict.parentElement);
    }
  });

  it("says what a red main actually means, once, on the strip", () => {
    // The mis-reading this strip is most exposed to now that it sits among
    // per-repo TRAIN rows: `main: red` is not "this repo's PRs are failing".
    // Nor is it a land freeze: a candidate whose own rebased CI is green
    // can still land, which is what the badge's tooltip says too.
    useCiStatusStreamMock.mockReturnValue({
      byRepo: new Map([["qontinui/qontinui-web", ciRow()]]),
      connected: true,
      seeded: true,
      error: null,
    });
    render(
      <TooltipProvider>
        <CiRepoStrip />
      </TooltipProvider>
    );
    expect(
      screen.getAllByText(
        "a red main: PRs read main-red; a candidate lands only if its own " +
          "rebased CI is green"
      )
    ).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/lands nothing/);
  });
});

// ---------------------------------------------------------------------------
// coord's `deploy_red` verdict — plan
// `2026-09-13-a-push-only-deploy-workflow-reds-main-and-no-pr-can-clear-it`
// Phase 2 (Option A). Before this, a verdict other than "red"/"green" took the
// grey "No CI verdict yet for main" dot whenever no open-PR check was failing
// (red) or pending (amber), so a red deploy on a quiet repo was rendered as an
// absence of information.
// ---------------------------------------------------------------------------

describe("CiRepoStrip main verdicts beyond green/red", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function renderRow(row: RepoCiRow) {
    useCiStatusStreamMock.mockReturnValue({
      byRepo: new Map([[row.repo, row]]),
      connected: true,
      seeded: true,
      error: null,
    });
    const view = render(
      <TooltipProvider>
        <CiRepoStrip />
      </TooltipProvider>
    );
    const el = view.container.querySelector<HTMLElement>("[data-ci-repo]");
    expect(el).not.toBeNull();
    return el!;
  }

  it("renders deploy_red as its own tone, saying merges are not blocked", () => {
    const row = renderRow(ciRow({ main_verdict: "deploy_red" }));
    expect(row.getAttribute("data-ci-tone")).toBe("deploy_red");
    expect(row.getAttribute("data-ci-main-verdict")).toBe("deploy_red");
    const badge = row.querySelector("[data-status-kind]");
    // Short on the badge (it does not shrink), red ⇔ ✕ (style guide §4.1),
    // and the full sentence on its tooltip, from the shared wording table.
    expect(badge?.getAttribute("data-status-kind")).toBe("deploy_red");
    expect(badge?.textContent).toBe("✕ deploy: red");
    expect(badge?.getAttribute("title")).toBe(
      "deploy: red — main is green for merging, but a push-only deploy " +
        "workflow no PR can run is failing on it; merges are not blocked, " +
        "and the fix may be outside this repo"
    );
    // Red family (R3), from the verdict → attention table.
    expect(badge?.className).toContain("text-red-200");
    const dot = row.querySelector("[aria-label]");
    expect(dot?.getAttribute("aria-label")).toMatch(
      /^Deploy red: main is green for merging, .*merges are not blocked/
    );
    // Hollow ring, not the filled dot of a red main.
    expect(dot?.className).toContain(AUTHOR_DOT_RING);
    expect(dot?.className).not.toContain(ATTENTION_DOT_CLASS.author);
    expect(row.textContent).not.toContain("No CI verdict yet");
  });

  it("a failing open-PR check still outranks a red deploy", () => {
    const row = renderRow(
      ciRow({
        main_verdict: "deploy_red",
        open_pr_checks: { success: 0, failure: 2, pending: 0 },
      })
    );
    expect(row.getAttribute("data-ci-tone")).toBe("red");
    // The badge still says what main's verdict is.
    expect(row.querySelector("[data-status-kind]")?.textContent).toBe(
      "✕ deploy: red"
    );
  });

  it("a red deploy outranks pending open-PR checks", () => {
    const row = renderRow(
      ciRow({
        main_verdict: "deploy_red",
        open_pr_checks: { success: 0, failure: 0, pending: 3 },
      })
    );
    expect(row.getAttribute("data-ci-tone")).toBe("deploy_red");
  });

  it("paints a red main's badge at least as loud as a red deploy's", () => {
    // The verdict that counts toward merging must never render quieter than
    // the one that does not: both come from one verdict → attention table.
    const red = renderRow(ciRow({ main_verdict: "red" }));
    expect(red.getAttribute("data-ci-tone")).toBe("red");
    const redBadge = red.querySelector("[data-status-kind]");
    expect(redBadge?.textContent).toBe("✕ main: red");
    expect(redBadge?.className).toContain("text-red-200");
    cleanup();
    const deploy = renderRow(ciRow({ main_verdict: "deploy_red" }));
    const deployBadge = deploy.querySelector("[data-status-kind]");
    expect(redBadge?.className).toBe(deployBadge?.className);
  });

  it("paints an unreadable verdict as the ignorance floor, a green one calm", () => {
    // The dot's words: no verdict only where coord sent none; a token this
    // build has no words for says what the badge beside it says.
    const dotLabels: Record<string, string> = {
      unknown: "No CI verdict yet for main",
      vacuously_green:
        "No main baseline: no required check has ever reported on main, so " +
        "green would be an absence of evidence, not a pass",
      some_future_token:
        "Main verdict unknown: coord sent a verdict this build has no words " +
        "for, so it is shown as unknown, not green",
    };
    for (const [token, label] of Object.entries(dotLabels)) {
      const main_verdict = token as MainCiVerdict;
      const unknown = renderRow(ciRow({ main_verdict }));
      const unknownBadge = unknown.querySelector("[data-status-kind]");
      expect(unknownBadge?.className).toContain("bg-amber-");
      // One row, one attention: the dot is amber beside the amber badge,
      // never the calm grey of "nothing to say".
      expect(unknown.getAttribute("data-ci-tone")).toBe("unknown");
      const dot = unknown.querySelector("[aria-label]");
      // From statusRow's dot table, by the verdict's attention (§4.1).
      expect(dot?.className).toContain(ATTENTION_DOT_CLASS.waiting);
      expect(dot?.className).not.toContain("bg-muted-foreground");
      expect(dot?.getAttribute("aria-label")).toBe(label);
      cleanup();
    }
    const unknown = renderRow(ciRow({ main_verdict: "unknown" }));
    expect(unknown.querySelector("[data-status-kind]")?.textContent).toBe(
      "main: unknown"
    );
    cleanup();
    const green = renderRow(ciRow({ main_verdict: "green" }));
    const greenBadge = green.querySelector("[data-status-kind]");
    expect(greenBadge?.textContent).toBe("main: green");
    expect(greenBadge?.className).not.toMatch(/bg-(red|amber)-/);
  });

  it("does not offer Notify-when-green on a red deploy", async () => {
    // Coord's CiGreen gate reads the latest attempt of every check at the
    // pinned head, the failed deploy run included, so armed now it would fail
    // at once. The button stays off for as long as coord reads deploy_red,
    // and its tooltip says so rather than advising a step it cannot follow.
    const row = renderRow(ciRow({ main_verdict: "deploy_red" }));
    const button = row.querySelector<HTMLButtonElement>(
      "[data-action='notify-when-green']"
    );
    expect(button).not.toBeNull();
    expect(button!.disabled).toBe(true);
    await userEvent.hover(button!.parentElement!);
    await waitFor(() =>
      expect(
        screen.getAllByText(
          "Not available while coord reads the deploy as red: a gate armed " +
            "now follows only the checks at main's tip. It answers for the " +
            "deploy only if a deploy run is still running there; if the " +
            "failed run is at the tip it fails at once, and if no deploy runs " +
            "there it follows only the tip's other checks. This row cannot " +
            "tell which."
        ).length
      ).toBeGreaterThan(0)
    );
    expect(document.body.textContent).not.toMatch(
      /Arm it once|commit that fixes it/
    );
    cleanup();
    // A red main keeps it: that is the case the gate exists for.
    const red = renderRow(ciRow({ main_verdict: "red" }));
    expect(
      red.querySelector<HTMLButtonElement>("[data-action='notify-when-green']")!
        .disabled
    ).toBe(false);
  });

  it("says a vacuously-green main has no baseline, without the raw token", () => {
    const row = renderRow(ciRow({ main_verdict: "vacuously_green" }));
    expect(row.getAttribute("data-ci-tone")).toBe("unknown");
    expect(row.querySelector("[aria-label]")?.getAttribute("aria-label")).toBe(
      "No main baseline: no required check has ever reported on main, so " +
        "green would be an absence of evidence, not a pass"
    );
    const badge = row.querySelector("[data-status-kind]");
    expect(badge?.textContent).toBe("main: no baseline");
    expect(row.textContent).not.toContain("vacuously_green");
  });

  it("keeps an unreadable verdict's dot at its badge's attention while PR checks run", () => {
    // Before, a pending PR check turned the dot in-flight yellow beside the
    // badge's waiting amber: two attentions on one row.
    const pending = { success: 0, failure: 0, pending: 2 };
    for (const [token, label] of [
      ["unknown", "No CI verdict yet for main"],
      [
        "vacuously_green",
        "No main baseline: no required check has ever reported on main, so " +
          "green would be an absence of evidence, not a pass",
      ],
      [
        "some_future_token",
        "Main verdict unknown: coord sent a verdict this build has no words " +
          "for, so it is shown as unknown, not green",
      ],
    ] as const) {
      const row = renderRow(
        ciRow({
          main_verdict: token as MainCiVerdict,
          open_pr_checks: pending,
        })
      );
      expect(row.getAttribute("data-ci-tone")).toBe("unknown");
      const dot = row.querySelector("[aria-label]");
      expect(dot?.className).toContain(ATTENTION_DOT_CLASS.waiting);
      // In words, never the wire token.
      expect(dot?.getAttribute("aria-label")).toBe(label);
      expect(dot?.getAttribute("aria-label")).not.toContain(token);
      cleanup();
    }
  });

  it("labels the in-flight dot of a green main in words", () => {
    const row = renderRow(
      ciRow({
        main_verdict: "green",
        open_pr_checks: { success: 0, failure: 0, pending: 2 },
      })
    );
    expect(row.getAttribute("data-ci-tone")).toBe("amber");
    expect(row.querySelector("[aria-label]")?.getAttribute("aria-label")).toBe(
      "Main green; 2 open-PR check(s) pending"
    );
  });
});
