// @vitest-environment node
/**
 * A server render of the UI Bridge provider must leave the process's `console`
 * alone.
 *
 * The SDK installs its browser capture while rendering and uninstalls it in an
 * effect cleanup. A server render runs no effects, so an SDK that patches
 * `console.*` where there is no `window` adds one wrapper layer per request to
 * the Next server, in `next dev` and `next start` alike: passing no
 * `browserCaptureConfig` (what production does) still defaults `console: true`.
 *
 * The environment is `node` on purpose. The suite's default, jsdom, defines
 * `window`, and the SDK is then right to wrap.
 */
/* eslint-disable no-console -- the identity of every console method is the subject */
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { UIBridgeProvider } from "@qontinui/ui-bridge/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The app router is mounted by Next, not by `renderToString`.
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
  useRouter: () => ({ push: () => {} }),
}));

const LEVELS = ["error", "warn", "debug", "log", "info"] as const;
const originals = LEVELS.map((level) => [level, console[level]] as const);

/** The levels whose function is no longer the one this file started with. */
const wrappedLevels = () =>
  originals.filter(([level, fn]) => console[level] !== fn).map(([l]) => l);

afterEach(() => {
  // A leaking SDK must fail each case on its own render, not on the last one's.
  for (const [level, fn] of originals) console[level] = fn;
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** Render twice: the defect is one more layer per request. */
function expectRendersLeaveConsoleAlone(render: () => string) {
  for (const request of ["first", "second"]) {
    expect(render(), `${request} render`).toContain("page body");
    expect(wrappedLevels(), `after the ${request} render`).toEqual([]);
  }
}

describe("server-rendering the UI Bridge provider", () => {
  it("runs without a window", () => {
    expect(typeof window).toBe("undefined");
  });

  it.each([
    ["console capture on (development)", { console: true }],
    ["no capture config (production)", undefined],
  ])("leaves console.* unwrapped with %s", (_name, browserCaptureConfig) => {
    expectRendersLeaveConsoleAlone(() =>
      renderToString(
        <UIBridgeProvider browserCaptureConfig={browserCaptureConfig}>
          <p>page body</p>
        </UIBridgeProvider>
      )
    );
  });

  it.each(["development", "production"])(
    "leaves console.* unwrapped under the app's own UIBridgeWrapper in %s",
    async (nodeEnv) => {
      // provider.tsx reads NODE_ENV once, at module load.
      vi.stubEnv("NODE_ENV", nodeEnv);
      const { UIBridgeWrapper } = await import("./provider");
      expectRendersLeaveConsoleAlone(() =>
        renderToString(
          <QueryClientProvider client={new QueryClient()}>
            <UIBridgeWrapper>
              <p>page body</p>
            </UIBridgeWrapper>
          </QueryClientProvider>
        )
      );
    },
    // The import loads the provider's whole module graph, which on a loaded
    // host can outrun the default timeout: a red about the host, not the SDK.
    120_000
  );
});
