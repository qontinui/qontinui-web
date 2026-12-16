/**
 * Where the analytics tags load, entered the way real traffic enters it
 * (plan `2026-12-07-google-analytics-runs-on-token-bearing-qontinui-io-pages`,
 * Phase 1).
 *
 * The REAL root layout renders, with the REAL `MarketingAnalytics` mount, for
 * a document entered on each path. Only leaves are faked: the fonts, the
 * router's `usePathname`, the two tag components (which record their calls
 * and render nothing), the document reload, and the providers and shell
 * widgets the layout wraps the page in.
 *
 * A token arrives only by a hard navigation (an emailed link, an OAuth or
 * Stripe redirect, the middleware's 307 to `/login?next=…`), so a document
 * entered on one of those paths must load no tag at all.
 *
 * This file imports nothing the phase added, so on unchanged `main` it fails
 * on its assertions (the Google tag renders on `/login`; Vercel never renders
 * from the root layout), not on an import.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const fx = vi.hoisted(() => ({
  path: "/" as string,
  passThrough: ({ children }: { children?: unknown }) => children ?? null,
  nothing: () => null,
}));

vi.mock("next/font/google", () => ({
  Geist: () => ({ variable: "font-geist-sans" }),
  Geist_Mono: () => ({ variable: "font-geist-mono" }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => fx.path,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@next/third-parties/google", () => ({
  GoogleAnalytics: vi.fn(() => null),
}));
vi.mock("@vercel/analytics/next", () => ({
  Analytics: vi.fn(() => null),
}));
vi.mock("@/lib/reload-document", () => ({ reloadDocument: vi.fn() }));
vi.mock("sonner", () => ({ Toaster: fx.nothing }));
vi.mock("@/contexts/auth-context", () => ({ AuthProvider: fx.passThrough }));
vi.mock("@/contexts/tutorial", () => ({ TutorialProvider: fx.passThrough }));
vi.mock("@/lib/ui-bridge", () => ({
  UIBridgeWrapper: fx.passThrough,
  RenderLogWrapper: fx.passThrough,
}));
vi.mock("@/lib/providers/query-provider", () => ({
  QueryProvider: fx.passThrough,
}));
vi.mock("@/components/error-boundary", () => ({
  ErrorBoundary: fx.passThrough,
}));
vi.mock("@/components/dev-debug-init", () => ({ DevDebugInit: fx.nothing }));
vi.mock("@/components/telemetry/telemetry-beacon-init", () => ({
  TelemetryBeaconInit: fx.nothing,
}));
vi.mock("@/lib/ui-bridge/spec-ci-init", () => ({ SpecCiInit: fx.nothing }));
vi.mock("@/components/ClientOverlays", () => ({ ClientOverlays: fx.nothing }));
vi.mock("@/lib/providers/workflow-ui-provider", () => ({
  WorkflowUIProvider: fx.passThrough,
}));
vi.mock("@/components/BuildRefreshBanner", () => ({
  BuildRefreshBanner: fx.nothing,
}));
vi.mock("@/components/cloud-extensions-boot", () => ({
  CloudExtensionsBoot: fx.nothing,
}));

import { GoogleAnalytics } from "@next/third-parties/google";
import { Analytics } from "@vercel/analytics/next";
import RootLayout from "./layout";

const google = vi.mocked(GoogleAnalytics);
const vercel = vi.mocked(Analytics);

/** Render the real root layout for a document entered on `path`. */
function enterOn(path: string): void {
  fx.path = path;
  google.mockClear();
  vercel.mockClear();
  renderToStaticMarkup(<RootLayout>{<p>page</p>}</RootLayout>);
}

it("renders no analytics tag when a document is entered on a token-bearing or console path", () => {
  for (const path of [
    "/login",
    "/auth/callback",
    "/invitations/accept",
    "/verify-device",
    "/connect-runner",
    "/connect-runner-github",
    "/admin/coord/onboarding-status",
    "/billing/success",
    "/dashboard",
    "/demo",
    "/help",
  ]) {
    enterOn(path);
    expect({ path, google: google.mock.calls.length }).toEqual({
      path,
      google: 0,
    });
    expect({ path, vercel: vercel.mock.calls.length }).toEqual({
      path,
      vercel: 0,
    });
  }
});

it("renders each analytics tag once when a document is entered on a marketing page", () => {
  for (const path of [
    "/",
    "/how-it-works",
    "/privacy",
    "/docs",
    "/docs/concepts/model-based",
  ]) {
    enterOn(path);
    expect({ path, google: google.mock.calls.length }).toEqual({
      path,
      google: 1,
    });
    expect(google.mock.calls[0][0]).toEqual({ gaId: "G-HVSXBK77XN" });
    expect({ path, vercel: vercel.mock.calls.length }).toEqual({
      path,
      vercel: path === "/" ? 0 : 1,
    });
  }
});
