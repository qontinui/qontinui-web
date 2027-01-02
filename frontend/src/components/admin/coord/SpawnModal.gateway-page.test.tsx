/**
 * Starting a session when a gateway answers with a web page: the dialog says
 * that a web page came back, and never prints the page's own text.
 */

import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: toastError, warning: vi.fn() },
}));

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: async (url: string) =>
      url.includes("/agents/spawn")
        ? new Response(
            "<!DOCTYPE html>\n<html><body>504: Gateway time-out</body></html>",
            { status: 504 }
          )
        : Response.json({
            accounts: [],
            table_provisioned: true,
            devices: [],
            count: 0,
          }),
  },
}));

import { WEB_PAGE_BODY } from "@/lib/errors/web-page-body";
import { SpawnModal } from "./SpawnModal";

afterEach(cleanup);

it("does not hand on the gateway's page", async () => {
  const user = userEvent.setup();
  render(<SpawnModal open onClose={() => {}} />);
  await screen.findByTestId("coord-spawn-device-input");
  await user.click(screen.getByTestId("coord-spawn-repo-qontinui-web"));
  await user.type(screen.getByTestId("coord-spawn-initial-prompt"), "go");
  await user.click(screen.getByTestId("coord-spawn-submit"));

  const refusal = await screen.findByTestId("coord-spawn-refusal");
  expect(refusal).toHaveTextContent(WEB_PAGE_BODY);
  const said = `${document.body.textContent} ${JSON.stringify(toastError.mock.calls)}`;
  expect(said).not.toContain("Gateway time-out");
});
