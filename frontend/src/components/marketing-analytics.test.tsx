/**
 * The entry-path latch and the exit guard of `MarketingAnalytics` (plan
 * `2026-12-07-google-analytics-runs-on-token-bearing-qontinui-io-pages`,
 * Phase 1, D4 and D5).
 *
 * Each tag stand-in records its mount and, from an effect cleanup, its
 * unmount, together with the value of Google's per-property off-switch at
 * that moment: the switch must already be set when the tag goes away, because
 * the real gtag keeps its history listener after React unmounts it.
 */

import { useEffect, useInsertionEffect } from "react";
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const GA_ID = "G-HVSXBK77XN";
const FLAG = `ga-disable-${GA_ID}`;

const fx = vi.hoisted(() => ({
  path: "/" as string,
  events: [] as string[],
}));

function flagValue(): unknown {
  return (window as unknown as Record<string, unknown>)[FLAG];
}

vi.mock("next/navigation", () => ({ usePathname: () => fx.path }));
vi.mock("@next/third-parties/google", () => ({
  GoogleAnalytics: () => {
    useEffect(() => {
      fx.events.push("google:mount");
      return () => {
        fx.events.push(`google:unmount flag=${String(flagValue())}`);
      };
    }, []);
    return null;
  },
}));
vi.mock("@vercel/analytics/next", () => ({
  Analytics: () => {
    useEffect(() => {
      fx.events.push("vercel:mount");
      return () => {
        fx.events.push("vercel:unmount");
      };
    }, []);
    return null;
  },
}));
vi.mock("@/lib/reload-document", () => ({ reloadDocument: vi.fn() }));

import { reloadDocument } from "@/lib/reload-document";
import { MarketingAnalytics } from "./marketing-analytics";

const reload = vi.mocked(reloadDocument);

beforeEach(() => {
  fx.events = [];
  reload.mockClear();
  delete (window as unknown as Record<string, unknown>)[FLAG];
});

afterEach(() => {
  delete (window as unknown as Record<string, unknown>)[FLAG];
});

/**
 * Stands in for Next's `HistoryUpdater`: an EARLIER sibling whose
 * `useInsertionEffect` changes the URL (`pushState`). It records the
 * off-switch as it stands at that moment, so the flag must be set before any
 * effect of `MarketingAnalytics` could run.
 */
function HistoryProbe() {
  const path = fx.path;
  useInsertionEffect(() => {
    fx.events.push(`pushState ${path} flag=${String(flagValue())}`);
  }, [path]);
  return null;
}

describe("MarketingAnalytics", () => {
  it("a document entered on /login never mounts either tag, even after a soft navigation to /privacy", () => {
    fx.path = "/login";
    const view = render(<MarketingAnalytics />);
    fx.path = "/privacy";
    view.rerender(<MarketingAnalytics />);
    expect(fx.events).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
  });

  it("leaving for /admin/coord sets the Google off-switch before the tags unmount, then reloads once", () => {
    fx.path = "/privacy";
    const view = render(<MarketingAnalytics />);
    expect(fx.events).toEqual(["google:mount", "vercel:mount"]);
    fx.path = "/admin/coord";
    view.rerender(<MarketingAnalytics />);
    expect(fx.events).toEqual([
      "google:mount",
      "vercel:mount",
      "google:unmount flag=true",
      "vercel:unmount",
    ]);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("the Google off-switch is already set when the URL changes to /admin/coord", () => {
    fx.path = "/privacy";
    const view = render(
      <>
        <HistoryProbe />
        <MarketingAnalytics />
      </>
    );
    fx.path = "/admin/coord";
    view.rerender(
      <>
        <HistoryProbe />
        <MarketingAnalytics />
      </>
    );
    expect(fx.events).toContain("pushState /admin/coord flag=true");
  });

  it("a document entered on / mounts Google Analytics but not Vercel Web Analytics", () => {
    fx.path = "/";
    render(<MarketingAnalytics />);
    expect(fx.events).toEqual(["google:mount"]);
  });

  it("moving between marketing pages keeps both tags and never reloads", () => {
    fx.path = "/privacy";
    const view = render(<MarketingAnalytics />);
    fx.path = "/terms";
    view.rerender(<MarketingAnalytics />);
    expect(fx.events).toEqual(["google:mount", "vercel:mount"]);
    expect(reload).not.toHaveBeenCalled();
    expect(flagValue()).toBeUndefined();
  });
});
