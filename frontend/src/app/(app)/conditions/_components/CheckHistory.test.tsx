/**
 * CheckHistory renders one check's runs as coord's read core serves them
 * (plan
 * `2026-11-26-acceptance-results-are-not-kept-and-the-regression-tests-page-has-no-role-beside-ci`
 * Phase 14, step 6): newest first, each with its build and verdict, a divider
 * where the check's text digest changes, an unknown kept neutral, a model's
 * verdict as attention, and a cut list said to be cut.
 */

import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { CheckHistory } from "./CheckHistory";
import type { CheckHistoryResponse, CheckHistoryRun } from "../types";

function run(fields: Partial<CheckHistoryRun>): CheckHistoryRun {
  return {
    run_id: "r1",
    finished_at: "2026-11-30T10:00:00Z",
    trigger: "ingest",
    build_sha: "aaaaaaaaaaaa",
    build_sha_basis: "ci_head_sha",
    branch: "main",
    kind: "ingested-spec",
    oracle: "deterministic",
    calibrated: null,
    verdict: "pass",
    text_sha256: "d1",
    ...fields,
  };
}

function history(
  runs: CheckHistoryRun[],
  fields: Partial<CheckHistoryResponse> = {}
): CheckHistoryResponse {
  return {
    condition_id: "c1",
    group_id: "g1",
    text: "The cart total adds up",
    external_ref: "AC-CART-01",
    group: {
      group_id: "g1",
      kind: "ingested-spec",
      ingested: true,
      oracle: "deterministic",
    },
    runs,
    limit: 50,
    truncated: false,
    ...fields,
  };
}

function show(data: CheckHistoryResponse | null) {
  return render(
    <CheckHistory conditionId="c1" loadHistory={async () => data} />
  );
}

describe("CheckHistory", () => {
  it("splits at a digest change", async () => {
    show(
      history([
        run({ run_id: "r3", text_sha256: "d2", verdict: "fail" }),
        run({ run_id: "r2", text_sha256: "d1" }),
        run({ run_id: "r1", text_sha256: "d1" }),
      ])
    );
    const rows = await screen.findAllByTestId("check-history-row");
    expect(rows).toHaveLength(3);
    // Exactly one divider, between the newest run and the one below it.
    const dividers = screen.getAllByTestId("check-history-text-changed");
    expect(dividers).toHaveLength(1);
    expect(rows[0]!.nextElementSibling).toBe(dividers[0]);
  });

  it("draws no divider where a run recorded no digest", async () => {
    show(
      history([
        run({ run_id: "r2", text_sha256: null }),
        run({ run_id: "r1", text_sha256: "d1" }),
      ])
    );
    await screen.findAllByTestId("check-history-row");
    expect(screen.queryByTestId("check-history-text-changed")).toBeNull();
  });

  it("marks a change across a run that recorded no digest", async () => {
    show(
      history([
        run({ run_id: "r3", text_sha256: "d2" }),
        run({ run_id: "r2", text_sha256: null }),
        run({ run_id: "r1", text_sha256: "d1" }),
      ])
    );
    const rows = await screen.findAllByTestId("check-history-row");
    const dividers = screen.getAllByTestId("check-history-text-changed");
    expect(dividers).toHaveLength(1);
    expect(rows[0]!.nextElementSibling).toBe(dividers[0]);
  });

  it("an unknown oracle's verdict is attention, not a pass", async () => {
    show(history([run({ oracle: "unknown", verdict: "pass" })]));
    await screen.findAllByTestId("check-history-row");
    expect(screen.queryByText("Pass")).toBeNull();
    expect(screen.getByTestId("uncalibrated-badge").textContent).toBe(
      "Attention — judge unknown"
    );
  });

  it("an unknown verdict renders neutral, with its reason", async () => {
    show(
      history([
        run({
          verdict: "unknown",
          unknown_code: "not_reported",
          build_sha: null,
        }),
      ])
    );
    const row = (await screen.findAllByTestId("check-history-row"))[0]!;
    const badge = within(row).getByText(/^Unknown/);
    expect(badge.classList.contains("text-muted-foreground")).toBe(true);
    expect(badge.classList.contains("bg-success")).toBe(false);
    expect(badge.classList.contains("bg-destructive")).toBe(false);
    expect(within(row).getByTestId("run-build").textContent).toContain(
      "Build not recorded"
    );
  });

  it("a model verdict never renders the pass badge", async () => {
    show(
      history([
        run({
          trigger: "manual",
          oracle: "model",
          calibrated: false,
          verdict: "pass",
        }),
      ])
    );
    await screen.findAllByTestId("check-history-row");
    expect(screen.queryByText("Pass")).toBeNull();
    expect(screen.getByTestId("uncalibrated-badge")).toBeTruthy();
  });

  it("shows each row's build, basis and branch", async () => {
    show(history([run({})]));
    const build = (await screen.findAllByTestId("run-build"))[0]!;
    expect(build.textContent).toContain("aaaaaaa");
    expect(build.textContent).toContain("(ci head sha)");
    expect(build.textContent).toContain("on main");
  });

  it("states truncation", async () => {
    show(history([run({})], { truncated: true }));
    expect(
      (await screen.findByTestId("check-history-truncated")).textContent
    ).toContain("newest 1 runs");
  });

  it("says no run yet for a check with none", async () => {
    show(history([]));
    expect(await screen.findByTestId("check-history-empty")).toBeTruthy();
  });

  it("a failed read is unknown, not an empty history", async () => {
    show(null);
    expect((await screen.findByRole("alert")).textContent).toContain("unknown");
    expect(screen.queryByTestId("check-history-empty")).toBeNull();
  });
});
