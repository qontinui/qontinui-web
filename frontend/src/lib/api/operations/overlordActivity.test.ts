import { afterEach, describe, expect, it, vi } from "vitest";
import { pinActiveTenant } from "@/services/http-client";

/** The exact requests of the overlord activity client, and its error shape. */

const fetchMock = vi.fn();

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: (...args: unknown[]) => fetchMock(...args),
  },
}));

const { fetchOverlordActivity } = await import("./overlordActivity");

const ACTIVITY = "/api/v1/admin/coord/overlord/activity";

describe("fetchOverlordActivity", () => {
  afterEach(() => {
    fetchMock.mockReset();
  });

  it("is an idempotent GET that sends only what it is given", async () => {
    fetchMock.mockImplementation(async () => new Response('{"complete":true}'));
    await expect(fetchOverlordActivity({ hours: 24 })).resolves.toEqual({
      complete: true,
    });
    await fetchOverlordActivity({
      fresh: true,
      follow_ups: false,
      lines: false,
      hours: 720,
    });
    expect(fetchMock.mock.calls).toEqual([
      [`${ACTIVITY}?hours=24`, { method: "GET", idempotent: true }],
      [
        `${ACTIVITY}?hours=720&lines=false&follow_ups=false&fresh=true`,
        { method: "GET", idempotent: true },
      ],
    ]);
  });

  it("holds the read to the project it is given", async () => {
    fetchMock.mockImplementation(async () => new Response("{}"));
    await fetchOverlordActivity({ hours: 24 }, { tenant: "t-page" });
    expect(fetchMock.mock.calls[0]?.[1]).toEqual({
      method: "GET",
      idempotent: true,
      ...pinActiveTenant("t-page"),
    });
  });

  it("rejects a non-2xx with the status and the backend's body", async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response('{"detail":{"error":"coord_unreachable"}}', {
          status: 502,
        })
    );
    await expect(fetchOverlordActivity({ hours: 168 })).rejects.toThrow(
      `GET ${ACTIVITY}?hours=168 failed: 502 - {"detail":{"error":"coord_unreachable"`
    );
  });
});
