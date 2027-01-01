/**
 * A refused save or load reports the backend's own sentence, never the JSON it
 * arrived in or a bare status.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: fetchMock },
}));

import { loadAnnotations, saveAnnotations } from "./annotation-persistence";

const MESSAGE = "You need edit access to this project";

const CALLS = [
  { name: "save", call: () => saveAnnotations("e-1", "s-1", []) },
  { name: "load", call: () => loadAnnotations("e-1") },
];

describe.each(CALLS)("$name annotations", ({ name, call }) => {
  beforeEach(() => fetchMock.mockReset());

  it("reports the message of a refusal", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "FORBIDDEN",
          message: MESSAGE,
          refusal: {
            code: "permission_denied",
            discriminator: "project_level_too_low",
            next_action: { kind: "request_access", target: "a project admin" },
            glossary_terms: [],
            detail: MESSAGE,
            observed_at: "2027-01-01T00:00:00+00:00",
            source: "web_backend",
          },
        }),
        { status: 403 }
      )
    );
    await expect(call()).resolves.toEqual({ success: false, error: MESSAGE });
  });

  it("names the operation when the body says nothing readable", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 502 }));
    await expect(call()).resolves.toEqual({
      success: false,
      error: `Failed to ${name} annotations: HTTP 502`,
    });
  });
});
