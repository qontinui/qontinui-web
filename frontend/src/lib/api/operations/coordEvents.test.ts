import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Pins the coord-events bridge URL. Moved here, test names unchanged, from
 * `components/operations/utils.test.ts` with the builder itself (plan
 * `2026-10-04-web-coord-operator-pages-are-monolith-components-with-hand-typed-urls`
 * Phase 7 batch 7).
 */

const { coordEventsWsUrl } = await import("./coordEvents");

describe("operations WS URL builders", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_WS_URL", "");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    window.localStorage.clear();
  });

  // The coord-events bridge derives from the operations base (http[s]:// →
  // ws[s]://) and adds the fixed subscription name that coord's closed set
  // resolves server-side. The token is never in it.
  it("coordEventsWsUrl targets the backend bridge with subscribe and no token", () => {
    const url = coordEventsWsUrl("merge");
    expect(url).toMatch(/^wss?:\/\//);
    expect(url).toContain("/api/v1/operations/coord-events/ws?");
    expect(url).toContain("subscribe=merge");
    expect(url).not.toContain("token=");
    // Never coord's own socket, never a caller-chosen glob.
    expect(url).not.toContain("pattern=");
    expect(url).not.toContain("9870");
  });

  it("coordEventsWsUrl carries the merge name (coord maps it to events.merge.*)", () => {
    expect(new URL(coordEventsWsUrl("merge")).search).toBe("?subscribe=merge");
  });

  it("coordEventsWsUrl is the exact absolute wss:// URL, with the active tenant appended", () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.qontinui.io");
    window.localStorage.setItem("qontinui.active_tenant_id", "t-1");
    expect(coordEventsWsUrl("merge")).toBe(
      "wss://api.qontinui.io/api/v1/operations/coord-events/ws?subscribe=merge&active_tenant=t-1"
    );
  });
});
