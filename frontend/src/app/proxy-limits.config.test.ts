import path from "path";
import { expect, it } from "vitest";

// The limits this server puts on what it proxies, as the config file evaluates.
// Cloudflare is in front; its own limits must be the ones a visitor meets.
// Upload caps are held to the same 100 MiB by backend/tests/test_upload_caps.py.
const FRONTEND = path.join(__dirname, "..", "..");
const MIB = 1024 * 1024;

async function experimental(): Promise<Record<string, unknown>> {
  const mod = (await import(
    /* @vite-ignore */ path.join(FRONTEND, "next.config.mjs")
  )) as { default: { experimental?: Record<string, unknown> } };
  return mod.default.experimental ?? {};
}

it("passes every body Cloudflare lets through, and little more", async () => {
  // Cloudflare refuses a request over 100 MB on Free and Pro. A longer limit
  // here would only let one request take more of the container's memory.
  const limit = (await experimental()).middlewareClientMaxBodySize;
  expect(limit).toBeGreaterThan(100 * MIB);
  expect(limit).toBeLessThanOrEqual(108 * MIB);
});

it("waits longer for the backend than Cloudflare does", async () => {
  // Cloudflare's Proxy Read Timeout: 120 s, or 125 on some of its pages.
  expect((await experimental()).proxyTimeout).toBeGreaterThan(125_000);
});
