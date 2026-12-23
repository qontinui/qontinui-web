/**
 * How the build wires the in-house telemetry ingest (plan
 * 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry,
 * Phase 7): the page is told the path only when the upstream resolved, and the
 * path never falls to the backend's proxy, whose address the beacon exists to
 * check.
 */
import path from "path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const FRONTEND = path.join(__dirname, "..", "..");
const PATH = "/api/v1/client-telemetry/events";

interface Rewrite {
  source: string;
  destination: string;
}
interface Config {
  assetPrefix?: string;
  env?: Record<string, string>;
  rewrites: () => Promise<Record<"beforeFiles" | "fallback", Rewrite[]>>;
}

async function loadConfig(): Promise<Config> {
  vi.resetModules();
  const mod = await import(
    /* @vite-ignore */ path.join(FRONTEND, "next.config.mjs")
  );
  return (mod as { default: Config }).default;
}

/** Where the build sends the path, and what it tells the page. */
async function wiring() {
  const config = await loadConfig();
  const { beforeFiles } = await config.rewrites();
  return {
    destination: beforeFiles.find((r) => r.source === PATH)?.destination,
    told: config.env?.NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH,
  };
}

beforeEach(() => {
  vi.stubEnv("BACKEND_URL", "https://backend.example");
  vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example");
  vi.stubEnv("COORD_URL", "https://coord.example");
  vi.stubEnv("TELEMETRY_INGEST_UPSTREAM", "");
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("QONTINUI_DEPLOY_BUILD", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("serves this site's scripts from its own origin, by which the beacon knows them", async () => {
  // From another origin, it would take them for another site's scripts, and drop
  // the errors a page's window reports of them, as it does for a library that the
  // site loads from a CDN.
  expect((await loadConfig()).assetPrefix).toBeUndefined();
});

it("with an upstream, proxies the path to it and tells the page the path", async () => {
  vi.stubEnv("TELEMETRY_INGEST_UPSTREAM", "https://ingest.example/");
  expect(await wiring()).toEqual({
    destination: `https://ingest.example${PATH}`,
    told: PATH,
  });
});

it("without one, a deploy build still loads, answers the typed 503 and tells the page nothing", async () => {
  vi.stubEnv("QONTINUI_DEPLOY_BUILD", "1");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await wiring()).toEqual({
    destination: "/api/endpoint-unresolved/telemetry",
    told: "",
  });
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0]!.join(" ")).toContain("TELEMETRY_INGEST_UPSTREAM");
});
