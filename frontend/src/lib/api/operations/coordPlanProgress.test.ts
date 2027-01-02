import { afterEach, describe, expect, it, vi } from "vitest";
import { httpStatusOf } from "@/components/admin/coord/httpStatus";

/** Pins both reads: the address, the query, the retry budget of the caller. */

const fetchMock = vi.fn();

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: (...args: unknown[]) => fetchMock(...args),
  },
}));

const client = await import("./coordPlanProgress");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const LIST = {
  plans: [],
  counts: { stopped: 0 },
  progress_known: { known: 0, total: 0 },
};

describe("coordPlanProgress client", () => {
  afterEach(() => {
    fetchMock.mockReset();
  });

  it("reads one plan by its name", async () => {
    fetchMock.mockResolvedValueOnce(json({ slug: "a/plan" }));
    await expect(
      client.fetchPlanProgress("a/plan", { maxRetries: 0 })
    ).resolves.toEqual({ slug: "a/plan" });
    expect(fetchMock.mock.calls[0]).toEqual([
      "/api/v1/operations/plans/a%2Fplan/progress",
      { maxRetries: 0, method: "GET", idempotent: true },
    ]);
  });

  it("reads one view, or plans by name, and never both", async () => {
    fetchMock.mockImplementation(async () => json(LIST));
    await client.fetchPlansProgress({ view: "stopped", limit: 2000 });
    await client.fetchPlansProgress({ view: "needs_operator" });
    await client.fetchPlansProgress({ slugs: ["one", "two"] });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/v1/operations/plans/progress?view=stopped&limit=2000",
      "/api/v1/operations/plans/progress?view=needs_operator",
      "/api/v1/operations/plans/progress?slugs=one%2Ctwo",
    ]);
  });

  it.each([
    ["no list", { ...LIST, plans: null }],
    ["no counts", { ...LIST, counts: undefined }],
    ["not how many were read", { ...LIST, progress_known: undefined }],
    ["nothing at all", null],
  ])("fails when the answer holds %s", async (_name, body) => {
    fetchMock.mockResolvedValueOnce(json(body));
    await expect(
      client.fetchPlansProgress({ view: "stopped" })
    ).rejects.toThrow("the answer holds no list of plans");
  });

  it("keeps a full read of the longest names below the server's limit", async () => {
    fetchMock.mockResolvedValueOnce(json(LIST));
    // The hundred longest names of today have 119 letters each on average.
    // 2.2 KB of the 16 KB are left for cookies and the other headers.
    const longest = Array.from({ length: client.MOST_SLUGS }, () =>
      "a".repeat(120)
    );
    await client.fetchPlansProgress({ slugs: longest });
    expect(String(fetchMock.mock.calls[0]?.[0]).length).toBeLessThan(
      16_384 - 2_200
    );
  });

  it("fails with the status of the answer", async () => {
    fetchMock.mockImplementation(async () => json({ error: "not_found" }, 404));
    for (const reading of [
      client.fetchPlanProgress("a"),
      client.fetchPlansProgress({ view: "stopped" }),
    ]) {
      const err = await reading.catch((e: unknown) => e);
      expect(httpStatusOf(err)).toBe(404);
    }
  });
});
