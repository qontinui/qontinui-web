/** Propose and re-ground ask by the model the saved machine names. */
import { Suspense } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  blobToBase64: vi.fn(async () => "img"),
  captureScreenshot: vi.fn(async () => new Blob(["png"])),
  deleteStateMachine: vi.fn(),
  getStateMachine: vi.fn(),
  groundOnce: vi.fn(),
  listMonitors: vi.fn(async () => []),
  patchStateMachine: vi.fn(),
  proposeElements: vi.fn(async () => []),
  submitCorrection: vi.fn(),
}));
vi.mock("../../_components/api-client", () => api);
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import VgaBuilderPage from "./page";

const PINNED = "qontinui-grounding-v5";
const CONTEXT = { stateMachineId: "sm-1", targetProcess: "app.exe" };

beforeEach(() => {
  // jsdom loads no images, so the page's size probe would never answer.
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 100;
      naturalHeight = 100;
      onload: (() => void) | null = null;
      set src(_url: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
  );
  URL.createObjectURL = vi.fn(() => "blob:shot");
  URL.revokeObjectURL = vi.fn();
  api.groundOnce.mockResolvedValue({ x: null, y: null });
  api.getStateMachine.mockResolvedValue({
    id: "sm-1",
    name: "Editor",
    targetProcess: "app.exe",
    targetOs: "Linux",
    groundingModel: PINNED,
    private: false,
    stateGraph: {
      states: [
        {
          id: "s-1",
          name: "Main",
          blocking: false,
          elements: [
            {
              id: "e-1",
              label: "Save",
              prompt: "the save button",
              bbox: { x: 0, y: 0, w: 1, h: 1 },
            },
          ],
        },
      ],
      transitions: [],
    },
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("VGA builder", () => {
  it("asks by the machine's own model", async () => {
    await act(async () => {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <Suspense>
            <VgaBuilderPage params={Promise.resolve({ id: "sm-1" })} />
          </Suspense>
        </QueryClientProvider>
      );
    });
    await userEvent.click(
      await screen.findByRole("button", { name: "Capture" })
    );
    await screen.findByAltText("Captured screenshot");

    await userEvent.click(
      screen.getByRole("button", { name: "Propose elements" })
    );
    await waitFor(() =>
      expect(api.proposeElements).toHaveBeenCalledWith("img", PINNED, CONTEXT)
    );

    await userEvent.click(screen.getByRole("button", { name: "Re-ground" }));
    await waitFor(() =>
      expect(api.groundOnce).toHaveBeenCalledWith(
        "img",
        "the save button",
        PINNED,
        CONTEXT
      )
    );
  });
});
