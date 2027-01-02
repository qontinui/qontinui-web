/** The form offers the current model (default) and the pinned v5. */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { createStateMachine } = vi.hoisted(() => ({
  createStateMachine: vi.fn(),
}));
vi.mock("../../_components/api-client", () => ({
  createStateMachine,
  importStateMachine: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import NewVgaSmPage from "./page";

async function create() {
  await userEvent.type(screen.getByLabelText("Name"), "Editor");
  await userEvent.type(screen.getByLabelText("Target process"), "app.exe");
  await userEvent.click(
    screen.getByRole("button", { name: "Create and open builder" })
  );
  await waitFor(() => expect(createStateMachine).toHaveBeenCalledTimes(1));
  return createStateMachine.mock.calls[0]?.[0].groundingModel;
}

describe("new VGA state machine form", () => {
  beforeEach(() =>
    createStateMachine.mockReset().mockResolvedValue({ id: "sm-1" })
  );

  it("follows the current model by default", async () => {
    render(<NewVgaSmPage />);
    expect(await create()).toBe("qontinui-grounding");
  });

  it("offers two models and sends the pinned one when chosen", async () => {
    render(<NewVgaSmPage />);
    await userEvent.click(screen.getByLabelText("Grounding model"));
    expect(
      (await screen.findAllByRole("option")).map((o) => o.textContent)
    ).toEqual(["Current model", "qontinui-grounding-v5 (pinned)"]);
    await userEvent.click(
      screen.getByRole("option", { name: "qontinui-grounding-v5 (pinned)" })
    );
    expect(await create()).toBe("qontinui-grounding-v5");
  });
});
