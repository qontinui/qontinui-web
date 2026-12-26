import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: fetchMock },
}));

import {
  acceptInvitation,
  declineInvitation,
  getInvitationDetails,
} from "./organizations";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe("answering an invitation", () => {
  beforeEach(() => fetchMock.mockReset());

  it.each([
    ["preview", getInvitationDetails],
    ["accept", acceptInvitation],
    ["decline", declineInvitation],
  ] as const)(
    "%s posts the token in the body, not the URL",
    async (action, call) => {
      fetchMock.mockResolvedValue(json({}));

      await call("tok-123");

      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe(`/api/v1/organizations/invitations/${action}`);
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body)).toEqual({ token: "tok-123" });
    }
  );

  it.each([
    [410, "This invitation has expired"],
    [403, "This invitation was sent to a different email address"],
  ])("shows the server's own message on a %i", async (status, message) => {
    fetchMock.mockResolvedValue(json({ error: "REFUSED", message }, status));

    await expect(acceptInvitation("t")).rejects.toThrow(message);
  });

  it("falls back when the refusal has no readable message", async () => {
    fetchMock.mockResolvedValue(new Response("<html>", { status: 502 }));

    await expect(declineInvitation("t")).rejects.toThrow(
      "Failed to decline invitation"
    );
  });
});
