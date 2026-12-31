import path from "path";
import { expect, it } from "vitest";

// How long this server waits on what it proxies, as the config file evaluates.
// Cloudflare is in front; its own limit must be the one a visitor meets. The body
// size limit is held by config/proxy-body-limit.test.mjs.
const FRONTEND = path.join(__dirname, "..", "..");

async function experimental(): Promise<Record<string, unknown>> {
  const mod = (await import(
    /* @vite-ignore */ path.join(FRONTEND, "next.config.mjs")
  )) as { default: { experimental?: Record<string, unknown> } };
  return mod.default.experimental ?? {};
}

it("waits longer for the backend than Cloudflare does", async () => {
  // Cloudflare's Proxy Read Timeout: 120 s, or 125 on some of its pages.
  expect((await experimental()).proxyTimeout).toBeGreaterThan(125_000);
});
