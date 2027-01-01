/**
 * The capture host is a page of the grounding capture tool. Where the tool is
 * off, production included, it shows nothing and loads nothing.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

async function renderPage(nodeEnv: string, flag: string) {
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.stubEnv("NEXT_PUBLIC_GROUNDING_GALLERY", flag);
  vi.resetModules();
  const { default: Page } = await import("./page");
  return render(<Page />).container;
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("/dev/grounding/capture-host", () => {
  it("is empty in production", async () => {
    expect(await renderPage("production", "")).toBeEmptyDOMElement();
  });

  it.each([
    ["in development", "development", ""],
    ["where the tool is switched on", "production", "true"],
  ])("shows its frame %s", async (_where, nodeEnv, flag) => {
    const page = await renderPage(nodeEnv, flag);
    expect(page.querySelector("iframe")).not.toBeNull();
  });
});
