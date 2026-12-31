/**
 * The dispatch dialog pre-selects ONLY where new work may go (plan
 * 2026-09-20-runner-selector-drives-a-transport-not-a-target, Phase 3): the
 * user's explicit choice or coord's `resolved` pick. The READ target's
 * fallbacks — a last known, proven-local or sole runner kept alive through an
 * outage or a "nothing eligible" answer — may be drained, and
 * `POST /devices/{id}/dispatch` refuses a drained runner, so they are never
 * pre-selected; coord's outcome is shown instead. What the user picks is asked
 * about at the door: the dialog says in the server's words why it was refused.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DispatchTarget } from "@/contexts/active-runner-context";

const DESK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const state = vi.hoisted(() => ({
  dispatch: null as unknown as DispatchTarget,
  mutateAsync: vi.fn(),
  push: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: state.toast }));

vi.mock("@/contexts/active-runner-context", () => ({
  useDispatchTarget: () => state.dispatch,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: state.push }) }));
vi.mock("@/hooks/useServerRunners", () => ({
  useRunners: () => ({
    data: [
      {
        id: DESK,
        name: "Desk runner",
        hostname: "desk",
        port: 9876,
        derivedStatus: "healthy",
      },
    ],
    isLoading: false,
  }),
  useDispatchWorkflow: () => ({
    mutateAsync: state.mutateAsync,
    isPending: false,
  }),
  DispatchError: class extends Error {
    constructor(
      message: string,
      public status: number
    ) {
      super(message);
    }
  },
}));

import { DispatchError } from "@/hooks/useServerRunners";
import { DispatchWorkflowDialog } from "./DispatchWorkflowDialog";

function renderDialog() {
  return render(
    <DispatchWorkflowDialog
      open
      onOpenChange={() => {}}
      workflowId="wf-1"
      workflowName="Nightly"
    />
  );
}

function submitButton(): HTMLButtonElement {
  return screen.getByRole("button", { name: /dispatch/i }) as HTMLButtonElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.dispatch = { runnerId: null, reason: "resolving", message: null };
});

describe("DispatchWorkflowDialog pre-selection", () => {
  it.each([
    [
      "all_drained",
      "All your runners are drained — taken out of service for new work.",
    ],
    ["resolver_unavailable", "Which runner should take new work is unknown"],
    ["no_capable", "None of your runners is online and able to take new work."],
    ["drain_unreadable", "Coord could not read which runners are drained"],
  ] as const)(
    "%s: nothing is pre-selected and coord's outcome is shown",
    (reason, message) => {
      state.dispatch = { runnerId: null, reason, message };
      renderDialog();
      expect(submitButton()).toBeDisabled();
      expect(
        screen.getByTestId("dispatch-target-outcome").textContent
      ).toContain(message);
    }
  );

  it.each(["resolved", "explicit"] as const)(
    "%s: the runner is pre-selected",
    (reason) => {
      state.dispatch = { runnerId: DESK, reason, message: null };
      renderDialog();
      expect(submitButton()).toBeEnabled();
      expect(screen.queryByTestId("dispatch-target-outcome")).toBeNull();
    }
  );
});

describe("DispatchWorkflowDialog result", () => {
  beforeEach(() => {
    state.dispatch = { runnerId: DESK, reason: "explicit", message: null };
  });

  it("shows the server's reason when the runner is refused", async () => {
    const reason = `device ${DESK} is drained (an operator has taken it out of service)`;
    state.mutateAsync.mockRejectedValue(new DispatchError(reason, 503));
    renderDialog();
    fireEvent.click(submitButton());
    await waitFor(() =>
      expect(state.toast.error).toHaveBeenCalledWith(
        "Dispatch to Desk runner failed",
        { description: reason }
      )
    );
    expect(state.push).not.toHaveBeenCalled();
  });

  it.each([
    [502, "coord is not reachable"],
    [504, "timeout waiting for coord"],
  ])("does not blame the runner for a %i", async (status, message) => {
    state.mutateAsync.mockRejectedValue(new DispatchError(message, status));
    renderDialog();
    fireEvent.click(submitButton());
    await waitFor(() =>
      expect(state.toast.error).toHaveBeenCalledWith(
        "Dispatch to Desk runner failed",
        { description: message }
      )
    );
  });

  it("reads the door's own answer as a success and opens the run", async () => {
    state.mutateAsync.mockResolvedValue({
      run_id: "12345678-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      dispatched_at: "2026-12-31T00:00:00Z",
      transport: "ws",
    });
    renderDialog();
    fireEvent.click(submitButton());
    await waitFor(() =>
      expect(state.push).toHaveBeenCalledWith(
        "/runs/12345678-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
      )
    );
    expect(state.toast.success).toHaveBeenCalledWith(
      "Dispatched to Desk runner",
      { description: "Execution ID: 12345678..." }
    );
    expect(state.toast.error).not.toHaveBeenCalled();
  });
});
