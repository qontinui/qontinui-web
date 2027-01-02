/**
 * CitationBackfillPolicyPanel — renders the RESOLVED
 * `citation_scope_backfill_write` level, and never a guessed one.
 *
 * The hook is mocked: its honesty properties are covered in
 * `../_hooks/useCitationScopeBackfillPolicy.test.ts`. What is pinned here is
 * the panel's reading of a resolved policy: the no-row default is `dry_run`; a
 * no-row answer of anything else is flagged as a server that predates the
 * setting; a failed read is UNKNOWN, not `off`; the copy says it limits agents
 * only; and allowing the write is asked first. The shared panel's other
 * branches are in `CapturePolicyPanel.test.tsx`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const useBackfillPolicyMock = vi.fn();
vi.mock("../_hooks/useCitationScopeBackfillPolicy", () => ({
  useCitationScopeBackfillPolicy: () => useBackfillPolicyMock(),
}));

import { CitationBackfillPolicyPanel } from "./CitationBackfillPolicyPanel";

function hookState(
  policy: Record<string, unknown> | null,
  overrides: Record<string, unknown> = {}
) {
  return {
    policy,
    loading: false,
    saving: false,
    error: null,
    readbackError: null,
    lastWrite: null,
    reload: vi.fn(),
    setLevel: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
}

const DRY_RUN_NO_ROW = {
  domain: "citation_scope_backfill_write",
  effective_level: "dry_run",
  master_enabled: true,
  resolved_scope: "none",
  can_edit: true,
  keys_not_shown: [],
  keys_not_shown_source: null,
};

beforeEach(() => {
  vi.clearAllMocks();
});

const now = () => screen.getByTestId("citation-backfill-effective");

describe("CitationBackfillPolicyPanel", () => {
  it("says what all three choices do, and that it limits agents only", () => {
    useBackfillPolicyMock.mockReturnValue(hookState(null, { error: "502" }));
    render(<CitationBackfillPolicyPanel projectId="project-1" />);

    // No choice is in force here, so each has its button.
    for (const [level, effect] of [
      ["off", "can still read which ones are missing"],
      ["dry_run", "get a report of which records and plans would change"],
      ["live", "take away a plan's shipped status"],
    ] as const) {
      // Linked as the description, so it is read out with the choice.
      expect(
        screen.getByTestId(`citation-backfill-level-${level}`)
      ).toHaveAccessibleDescription(expect.stringContaining(effect));
    }
    expect(screen.getByTestId("citation-backfill-policy")).toHaveTextContent(
      "This limits agents only, not you."
    );
  });

  it("names `dry_run` as the default nobody has changed", () => {
    useBackfillPolicyMock.mockReturnValue(hookState(DRY_RUN_NO_ROW));
    render(<CitationBackfillPolicyPanel projectId="project-1" />);

    expect(now()).toHaveTextContent("Preview only");
    expect(screen.getByTestId("citation-backfill-set-by")).toHaveTextContent(
      "The default. Nobody has changed it."
    );
    expect(
      screen.queryByTestId("citation-backfill-no-row-unrecognised")
    ).toBeNull();
  });

  it("flags a no-row `off` as a server that predates the setting", () => {
    // An unregistered domain resolves `off` with no row. Calling that
    // the default would be false; it is an undeployed setting.
    useBackfillPolicyMock.mockReturnValue(
      hookState({ ...DRY_RUN_NO_ROW, effective_level: "off" })
    );
    render(<CitationBackfillPolicyPanel projectId="project-1" />);

    expect(screen.queryByTestId("citation-backfill-set-by")).toBeNull();
    expect(
      screen.getByTestId("citation-backfill-no-row-unrecognised")
    ).toHaveTextContent("so what really happens is unknown");
    expect(now()).toHaveTextContent("unknown");
  });

  it("shows a failed read as unknown, never as off", () => {
    useBackfillPolicyMock.mockReturnValue(
      hookState(null, { error: "coord is not reachable" })
    );
    render(<CitationBackfillPolicyPanel projectId="project-1" />);

    expect(now()).toHaveTextContent("unknown");
    expect(screen.queryByTestId("citation-backfill-set-by")).toBeNull();
    expect(screen.getByTestId("citation-backfill-error")).toHaveTextContent(
      "what is in force is unknown"
    );
    // Role is unknown too, so nothing can be pressed.
    expect(screen.getByTestId("citation-backfill-level-off")).toBeDisabled();
  });

  it("shows unknown when a write's read-back failed, never the written level", () => {
    useBackfillPolicyMock.mockReturnValue(
      hookState(DRY_RUN_NO_ROW, {
        readbackError: "read-back failed: coord returned 502",
        lastWrite: { written_level: "live" },
      })
    );
    render(<CitationBackfillPolicyPanel projectId="project-1" />);

    const warning = screen.getByTestId("citation-backfill-readback-error");
    expect(warning).toHaveTextContent("On was accepted");
    expect(warning).toHaveTextContent("502");
    expect(now()).toHaveTextContent("unknown");
    expect(
      screen.getByTestId("citation-backfill-policy")
    ).not.toHaveTextContent("In force");
  });

  it("asks before letting agents write, and says what switching back leaves", async () => {
    const state = hookState(DRY_RUN_NO_ROW);
    useBackfillPolicyMock.mockReturnValue(state);
    render(<CitationBackfillPolicyPanel projectId="project-1" />);

    fireEvent.click(screen.getByTestId("citation-backfill-level-live"));
    const dialog = await screen.findByTestId("citation-backfill-confirm");
    expect(dialog).toHaveTextContent("uses quota");
    expect(dialog).toHaveTextContent("Records already filled in stay");
    expect(state.setLevel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("citation-backfill-confirm-apply"));
    expect(state.setLevel).toHaveBeenCalledWith("live");
    expect(
      await screen.findByTestId("citation-backfill-change")
    ).toBeInTheDocument();
  });
});
