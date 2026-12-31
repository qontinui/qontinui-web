/**
 * "Run on Runner" reads the door's real answer (`run_id`): a workflow that was
 * sent is reported as sent, and a refusal in the server's own words.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  dispatchToRunner: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: state.toast }));
vi.mock("@/services/service-factory", () => ({
  runnerService: { dispatchToRunner: state.dispatchToRunner },
}));
vi.mock("@/hooks/useRealtimeConnections", () => ({
  useRealtimeConnections: () => ({
    runners: [
      {
        id: "d1",
        name: "Desk runner",
        hostname: "desk",
        derivedStatus: "healthy",
        wsConnected: true,
      },
    ],
    isLoading: false,
  }),
}));

import { RunOnRunnerButton } from "./RunOnRunnerButton";

async function sendToDesk() {
  render(<RunOnRunnerButton workflowId="wf-1" />);
  fireEvent.click(screen.getByRole("button", { name: /remote/i }));
  fireEvent.click(await screen.findByRole("button", { name: /desk runner/i }));
}

beforeEach(() => vi.clearAllMocks());

describe("RunOnRunnerButton", () => {
  it("reports a workflow that was sent as sent", async () => {
    state.dispatchToRunner.mockResolvedValue({
      run_id: "12345678-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      dispatched_at: "2026-12-31T00:00:00Z",
      transport: "ws",
    });
    await sendToDesk();
    await waitFor(() =>
      expect(state.toast.success).toHaveBeenCalledWith(
        "Workflow sent to Desk runner",
        { description: "Execution ID: 12345678..." }
      )
    );
    expect(state.toast.error).not.toHaveBeenCalled();
  });

  it("shows the server's reason for a refusal", async () => {
    state.dispatchToRunner.mockRejectedValue(new Error("device d1 is drained"));
    await sendToDesk();
    await waitFor(() =>
      expect(state.toast.error).toHaveBeenCalledWith(
        "Failed to send workflow to Desk runner",
        { description: "device d1 is drained" }
      )
    );
  });
});
