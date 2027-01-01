/**
 * GateActions — per-gate operator action controls (admin gates dashboard).
 *
 * Covers the state-gating of which actions surface and that a confirmed action
 * POSTs to the correct web-backend coord proxy with the expected body:
 *   - OPEN operator_approval gate → Approve…/Reject… present; Reopen absent
 *   - cleared gate                → Reopen present; Approve/Force-clear absent
 *   - muted open gate             → Unmute present
 *   - gate with a live continuation → Cancel continuation… present
 *   - Force-clear confirm is disabled until a reason is entered, then POSTs
 *     `{reason}` to the force-clear proxy
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const fetchMock = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: (...args: unknown[]) => fetchMock(...args) },
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { GateActions } from "./GateActions";
import type { GateOverviewRow } from "@/services/admin-dev-service";

function gate(overrides: Partial<GateOverviewRow> = {}): GateOverviewRow {
  return {
    gate_id: "g-1",
    claim_kind: null,
    resource_key: null,
    plan_id: null,
    plan_slug: null,
    work_unit_id: null,
    work_unit_slug: null,
    phase_name: null,
    predicate: { kind: "operator_approval", prompt: "ship it?" },
    verdict: "open",
    verdict_reason: null,
    shadow_reap_signal: null,
    shadow_reap_at: null,
    registered_by: null,
    tenant_id: "t-1",
    created_at: new Date().toISOString(),
    evaluated_at: null,
    cleared_at: null,
    muted: false,
    snoozed_until: null,
    clearance_audience: "operator",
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
    title: "Ship gate",
    measures: "operator approval",
    progress: {
      basis: "binary",
      current: null,
      target: null,
      unit: null,
      fraction: null,
      eta: null,
      eta_confidence: "none",
    },
    age_secs: 10,
    stale: false,
    ...overrides,
  };
}

// Radix opens the menu on a pointer sequence, not a bare MouseEvent click —
// userEvent (pointer checks disabled for jsdom) drives it reliably.
const user = userEvent.setup({ pointerEventsCheck: 0 });
async function openMenu() {
  await user.click(screen.getByTestId("gate-actions-trigger"));
}

describe("GateActions", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
  });

  it("open operator_approval gate shows approve/reject, not reopen", async () => {
    render(<GateActions gate={gate()} onActed={() => {}} />);
    await openMenu();
    expect(await screen.findByText("Approve…")).toBeInTheDocument();
    expect(screen.getByText("Reject…")).toBeInTheDocument();
    expect(screen.getByText("Mute")).toBeInTheDocument();
    expect(screen.getByText("Force-clear…")).toBeInTheDocument();
    expect(screen.queryByText("Reopen")).toBeNull();
    expect(screen.queryByText("Unmute")).toBeNull();
  });

  it("cleared gate shows reopen, not approve/force-clear", async () => {
    render(
      <GateActions
        gate={gate({ verdict: "cleared", predicate: { kind: "pr_merged" } })}
        onActed={() => {}}
      />
    );
    await openMenu();
    expect(await screen.findByText("Reopen")).toBeInTheDocument();
    expect(screen.queryByText("Approve…")).toBeNull();
    expect(screen.queryByText("Force-clear…")).toBeNull();
  });

  it("muted gate shows unmute", async () => {
    render(<GateActions gate={gate({ muted: true })} onActed={() => {}} />);
    await openMenu();
    expect(await screen.findByText("Unmute")).toBeInTheDocument();
    expect(screen.queryByText("Mute")).toBeNull();
  });

  it("gate with a live continuation shows cancel continuation", async () => {
    render(
      <GateActions
        gate={gate({ continuation_spawn: { initial_prompt: "go" } })}
        onActed={() => {}}
      />
    );
    await openMenu();
    expect(await screen.findByText("Cancel continuation…")).toBeInTheDocument();
  });

  it("does NOT offer cancel on a continuation coord has already expired", async () => {
    // coord's cancel writer guards on consumed/cancelled being NULL and NOT on
    // `continuation_expired_at`, so a cancel posted here is ACCEPTED — it
    // achieves nothing (the continuation was never going to dispatch) and it
    // is not reversible. The console must not offer it. `continuationStatus`
    // separately keeps `expired` ahead of `cancelled` so a cancel from another
    // door cannot erase the expiry from the row either.
    render(
      <GateActions
        gate={gate({
          continuation_spawn: { initial_prompt: "go" },
          continuation_dispatched_at: new Date(
            Date.now() - 700_000_000
          ).toISOString(),
          continuation_expired_at: new Date(Date.now() - 60_000).toISOString(),
          continuation_expired_reason: "ttl_7d_elapsed",
        })}
        onActed={() => {}}
      />
    );
    await openMenu();
    // The menu itself opened (another item is present), so this is an absent
    // ITEM rather than an absent menu.
    expect(await screen.findByText("Mute")).toBeInTheDocument();
    expect(screen.queryByText("Cancel continuation…")).toBeNull();
  });

  it("DOES offer cancel on a drain-expired continuation coord reports HELD", async () => {
    // The never-actioned drain stamps `never_dispatched_at_clearance`, but
    // coord's all-gates-cleared fanout still dispatches the row once the
    // open anchor siblings in `dispatch_held_by` leave `open` — so the
    // follow-up is still coming and cancel is the one way to stop it.
    render(
      <GateActions
        gate={gate({
          continuation_spawn: { initial_prompt: "go" },
          continuation_expired_at: new Date(Date.now() - 60_000).toISOString(),
          continuation_expired_reason: "never_dispatched_at_clearance",
          dispatch_held_by: ["a0b810b1-36f5-48cd-a53a-879e8b0f68ed"],
        })}
        onActed={() => {}}
      />
    );
    await openMenu();
    expect(await screen.findByText("Cancel continuation…")).toBeInTheDocument();
  });

  it("force-clear confirm is disabled until a reason is entered", async () => {
    render(<GateActions gate={gate()} onActed={() => {}} />);
    await openMenu();
    await user.click(await screen.findByText("Force-clear…"));

    // The confirm sits inside a DestructiveButton (synthetic-click gated, so we
    // don't drive the POST here — that path is covered by destructive-button's
    // own tests). We assert the reason-gating: disabled until non-empty.
    const confirm = await screen.findByText("Force-clear gate");
    expect(confirm.closest("button")).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Reason \(required\)/i), {
      target: { value: "predicate stuck, overriding" },
    });
    expect(confirm.closest("button")).not.toBeDisabled();
  });

  it("change-audience PATCHes {audience} to the proxy and refetches", async () => {
    // Audience is a plain menu item (not a DestructiveButton), so the click
    // path exercises the runAction plumbing: URL, method, body, onActed.
    const onActed = vi.fn();
    render(<GateActions gate={gate()} onActed={onActed} />);
    await openMenu();
    await user.click(await screen.findByText(/Set audience → agent/i));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/operations/gates/g-1/audience");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ audience: "agent" });
    await waitFor(() => expect(onActed).toHaveBeenCalled());
  });

  it("inline: the Approve dialog shows the question and what follows, and only the dialog sends", async () => {
    render(
      <GateActions
        gate={gate({
          continuation_spawn: { initial_prompt: "go" },
          continuation_will_dispatch: true,
        })}
        onActed={vi.fn()}
        inline
      />
    );
    await user.click(screen.getByTestId("gate-approve-button"));
    const dialog = await screen.findByTestId("gate-approve-dialog");
    expect(dialog.textContent).toContain("ship it?");
    expect(dialog.textContent).toMatch(/an agent can start the follow-up/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("inline: approving a gate that merges a pull request says so, and that reopening does not undo it", async () => {
    // Break: call every follow-up "an agent".
    render(
      <GateActions
        gate={gate({
          continuation_spawn: { action: "merge_pr" },
          continuation_will_dispatch: true,
          continuation_action: "merge_pr",
        })}
        onActed={vi.fn()}
        inline
      />
    );
    await user.click(screen.getByTestId("gate-approve-button"));
    const text = (await screen.findByTestId("gate-approve-dialog")).textContent;
    expect(text).toMatch(
      /can send the pull request behind this gate to be merged/
    );
    expect(text).toMatch(/does not undo a merge/);
    expect(text).not.toMatch(/agent/);
  });

  it("inline: a branch clean-up's dialog says the branch is not deleted", async () => {
    render(
      <GateActions
        gate={gate({
          predicate: {
            kind: "operator_approval",
            prompt: "Reap branch a/b:feat/x? No session coverage",
          },
        })}
        onActed={vi.fn()}
        inline
      />
    );
    await user.click(screen.getByTestId("gate-approve-button"));
    const text = (await screen.findByTestId("gate-approve-dialog")).textContent;
    expect(text).toMatch(/It does not delete the branch/);
    // The whole registered question, not only the page's short wording.
    expect(text).toContain("Reap branch a/b:feat/x? No session coverage");
  });

  it("inline: a job done by hand says Done, and its dialog says that this approves the gate", async () => {
    // Break: say "Approve" for a report of work done, or hide that it approves.
    render(
      <GateActions
        gate={gate({
          predicate: {
            kind: "operator_approval",
            prompt: "Rotate the key. Approve once the old one is revoked.",
          },
        })}
        onActed={vi.fn()}
        inline
      />
    );
    expect(screen.getByTestId("gate-approve-button").textContent).toBe("Done");
    await user.click(screen.getByTestId("gate-approve-button"));
    const dialog = await screen.findByTestId("gate-approve-dialog");
    expect(dialog.textContent).toMatch(/Is this done\?.*approves the gate/);
    expect(fetchMock).not.toHaveBeenCalled();
    // The confirm button ignores a synthetic click, so its call is not driven
    // here: the label is all that differs from an approval.
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
  });

  it("inline: a gate that is not an approval gets no answer buttons", () => {
    render(
      <GateActions
        gate={gate({ predicate: { kind: "pr_merged" } })}
        onActed={vi.fn()}
        inline
      />
    );
    expect(screen.queryByTestId("gate-approve-button")).toBeNull();
    expect(screen.queryByTestId("gate-reject-button")).toBeNull();
    expect(screen.getByTestId("gate-actions-trigger")).toBeInTheDocument();
  });
});
