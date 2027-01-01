import { afterEach, describe, expect, it, vi } from "vitest";

/** Pins the exact request the alerts client function sends. */

const fetchMock = vi.fn();

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: (...args: unknown[]) => fetchMock(...args),
  },
}));

const { fetchDatedOpenAlertsOfKinds, fetchOpenAlertsOfKinds } =
  await import("./alerts");

describe("alerts", () => {
  afterEach(() => {
    fetchMock.mockReset();
  });

  it("fetchOpenAlertsOfKinds GETs the unresolved alerts of one kind with the caller's retry budget", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([])));
    await expect(
      fetchOpenAlertsOfKinds(["red_main"], { maxRetries: 0 })
    ).resolves.toEqual([]);
    expect(fetchMock.mock.calls[0]).toEqual([
      "/api/v1/operations/alerts?include_resolved=false&kind=red_main",
      { maxRetries: 0, method: "GET", idempotent: true },
    ]);
  });

  it("fetchOpenAlertsOfKinds asks for several kinds as repeated keys in one read", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([])));
    await fetchOpenAlertsOfKinds(["red_main", "deploy_red"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual([
      "/api/v1/operations/alerts?include_resolved=false&kind=red_main&kind=deploy_red",
      { method: "GET", idempotent: true },
    ]);
  });

  it("fetchOpenAlertsOfKinds encodes each kind", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ alerts: [] }))
    );
    await fetchOpenAlertsOfKinds(["a&b"]);
    expect(fetchMock.mock.calls[0]).toEqual([
      "/api/v1/operations/alerts?include_resolved=false&kind=a%26b",
      { method: "GET", idempotent: true },
    ]);
  });

  it("fetchDatedOpenAlertsOfKinds asks for the largest page and returns the server's time", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ alerts: [] }), {
        headers: { date: "Fri, 01 Jan 2027 16:20:00 GMT" },
      })
    );
    await expect(
      fetchDatedOpenAlertsOfKinds(["a&b"], { maxRetries: 0 })
    ).resolves.toEqual({
      body: { alerts: [] },
      servedAtMs: Date.UTC(2027, 0, 1, 16, 20),
    });
    expect(fetchMock.mock.calls[0]).toEqual([
      "/api/v1/operations/alerts?include_resolved=false&limit=1000&kind=a%26b",
      { maxRetries: 0, method: "GET", idempotent: true },
    ]);
  });

  it("fetchDatedOpenAlertsOfKinds says null when no time can be read", async () => {
    fetchMock.mockResolvedValueOnce(new Response("[]"));
    await expect(fetchDatedOpenAlertsOfKinds(["a"])).resolves.toEqual({
      body: [],
      servedAtMs: null,
    });
  });

  it("fetchOpenAlertsOfKinds rejects a non-2xx in httpClient.get's error shape", async () => {
    fetchMock.mockResolvedValueOnce(new Response("down", { status: 504 }));
    await expect(fetchOpenAlertsOfKinds(["red_main"])).rejects.toThrow(
      "GET /api/v1/operations/alerts?include_resolved=false&kind=red_main failed: 504 - down"
    );
  });
});
