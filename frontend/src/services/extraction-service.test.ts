/**
 * A refused request throws the backend's own sentence, never the
 * JSON it arrived in. A failure that is not a refusal still says what failed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ExtractionService } from "./extraction-service";
import type { HttpClient } from "./http-client";

const fetchMock = vi.fn();
const service = new ExtractionService({
  fetch: fetchMock,
} as unknown as HttpClient);

/** The body the backend serves for a refusal raised with `refusal_error`. */
function refusal(status: number, code: string, message: string): Response {
  return new Response(
    JSON.stringify({
      error: code.toUpperCase(),
      message,
      refusal: {
        code,
        discriminator: "project_level_too_low",
        next_action: { kind: "request_access", target: "a project admin" },
        glossary_terms: [],
        detail: message,
        observed_at: "2027-01-01T00:00:00+00:00",
        source: "web_backend",
      },
      timestamp: 1,
      path: "http://api.test/x",
    }),
    { status, headers: { "Content-Type": "application/json" } }
  );
}

const CALLS = [
  {
    name: "createExtraction",
    label: "Failed to create extraction",
    call: () => service.createExtraction("p-1", { source_urls: ["https://a"] }),
  },
  {
    name: "updateExtraction",
    label: "Failed to update extraction",
    call: () => service.updateExtraction("e-1", { status: "failed" }),
  },
  {
    name: "getExtractions",
    label: "Failed to get extractions",
    call: () => service.getExtractions("p-1"),
  },
  {
    name: "getExtractionDetail",
    label: "Failed to get extraction details",
    call: () => service.getExtractionDetail("e-1"),
  },
  {
    name: "getAnnotations",
    label: "Failed to get annotations",
    call: () => service.getAnnotations("e-1"),
  },
];

describe.each(CALLS)("$name", ({ label, call }) => {
  beforeEach(() => fetchMock.mockReset());

  it.each([
    [403, "permission_denied", "You need edit access to this project"],
    [
      404,
      "not_found",
      "Extraction session e-1 not found, or you do not have access to its project",
    ],
  ])("throws the message of a %i refusal", async (status, code, message) => {
    fetchMock.mockResolvedValue(refusal(status, code, message));
    await expect(call()).rejects.toThrow(
      expect.objectContaining({ message, status })
    );
  });

  it("names the operation and the reason when the body is not a refusal", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "X", message: "Disk is full" }), {
        status: 500,
      })
    );
    await expect(call()).rejects.toThrow(
      expect.objectContaining({ message: `${label}: Disk is full` })
    );
  });

  it("falls back to the status when the body says nothing readable", async () => {
    fetchMock.mockResolvedValue(
      new Response("<html>x</html>", { status: 502 })
    );
    await expect(call()).rejects.toThrow(
      expect.objectContaining({ message: `${label}: HTTP 502` })
    );
  });

  it("returns the session when the request is accepted", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: "e-1" })));
    await expect(call()).resolves.toEqual({ id: "e-1" });
  });
});
