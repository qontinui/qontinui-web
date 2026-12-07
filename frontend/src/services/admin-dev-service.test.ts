import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Pins the query string `AdminDevService.getOverview` builds — the seam that
 * carries every gates-page read (plan
 * `2026-12-02-coord-gates-page-cannot-reach-gates-older-than-its-newest-200`).
 * The page tests mock this service, and the backend tests start at FastAPI,
 * so a misspelt parameter here (`gateId` for `gate_id`) would pass both while
 * the backend ignored it and coord answered its newest default page.
 */

const getMock = vi.fn();

vi.mock("./service-factory", () => ({
  httpClient: {
    get: (...args: unknown[]) => getMock(...args),
  },
}));

const { adminDevService } = await import("./admin-dev-service");

describe("adminDevService.getOverview", () => {
  afterEach(() => {
    getMock.mockReset();
  });

  it("sends every option under the backend's parameter name", async () => {
    getMock.mockResolvedValueOnce({ gates: [] });
    await adminDevService.getOverview({
      refresh: true,
      verdict: "open",
      limit: 500,
      includeArchived: true,
      wouldReap: true,
      cursor: "c:200",
      gateId: "14b35d13",
      q: "a b&c",
      audience: "operator",
      predicateKind: "operator_approval",
      muted: false,
    });
    expect(getMock).toHaveBeenCalledTimes(1);
    expect(getMock.mock.calls[0]).toEqual([
      "/api/v1/admin-dev/overview?refresh=1&verdict=open&limit=500&include_archived=1&would_reap=1&cursor=c%3A200&gate_id=14b35d13&q=a+b%26c&audience=operator&predicate_kind=operator_approval&muted=false",
    ]);
  });

  it("sends muted=true, and passes the abort signal through", async () => {
    getMock.mockResolvedValueOnce({ gates: [] });
    const controller = new AbortController();
    await adminDevService.getOverview({
      muted: true,
      signal: controller.signal,
    });
    expect(getMock.mock.calls[0]).toEqual([
      "/api/v1/admin-dev/overview?muted=true",
      { signal: controller.signal },
    ]);
  });

  it("sends no query string when no option is set", async () => {
    getMock.mockResolvedValueOnce({ gates: [] });
    await adminDevService.getOverview();
    await adminDevService.getOverview({ refresh: false });
    expect(getMock.mock.calls).toEqual([
      ["/api/v1/admin-dev/overview"],
      ["/api/v1/admin-dev/overview"],
    ]);
  });
});
