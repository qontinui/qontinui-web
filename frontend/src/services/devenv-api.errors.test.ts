/**
 * Error-body tests for the devenv client's `parseError`.
 *
 * The deployed backend answers every error through
 * `app.middleware.error_handler`, whose body has a top-level `message` and no
 * `detail` key of its own (a dict detail's fields are spread beside it); a
 * typed refusal rides nested under `refusal`. A reader of
 * `detail` alone therefore showed every served refusal — the CI-node switch's
 * role refusals among them — as `Request failed (<status>)`. These pin both
 * the served shape and the bare FastAPI `{detail: …}` shape.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();

vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: (...args: unknown[]) => fetchMock(...args) },
}));

import { DevenvApiError, getCiNodeConfig } from "./devenv-api";

/** A non-ok `Response` stand-in whose body is `body` (or unreadable JSON). */
function failing(status: number, body?: unknown) {
  return {
    ok: false,
    status,
    json:
      body === undefined
        ? async () => {
            throw new SyntaxError("Unexpected token < in JSON");
          }
        : async () => body,
  };
}

async function errorFor(
  status: number,
  body?: unknown
): Promise<DevenvApiError> {
  fetchMock.mockResolvedValueOnce(failing(status, body));
  const err = await getCiNodeConfig("m-1").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(DevenvApiError);
  return err as DevenvApiError;
}

describe("parseError", () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it("reads a served refusal: its message and its discriminator", async () => {
    const err = await errorFor(409, {
      error: "CONFLICT",
      message:
        "This machine's dispatch role does not run CI, so the CI-node switch cannot be turned on here.",
      refusal: {
        code: "conflict",
        discriminator: "role_closes_ci_lane",
        next_action: { kind: "open_page", target: "/admin/coord/devops" },
      },
      timestamp: 1,
      path: "http://test/api/v1/devenv/machines/m-1/ci-node",
    });
    expect(err.status).toBe(409);
    expect(err.message).toContain("does not run CI");
    expect(err.code).toBe("role_closes_ci_lane");
  });

  it("reads a served dict detail, whose fields are spread to the top", async () => {
    const err = await errorFor(404, {
      code: "machine_not_found",
      error: "NOT_FOUND",
      message: "Machine not found.",
    });
    expect(err.message).toBe("Machine not found.");
    expect(err.code).toBe("machine_not_found");
  });

  it("prefers the served message over a spread `detail` field", async () => {
    const err = await errorFor(400, {
      detail: "an inner field",
      error: "BAD_REQUEST",
      message: "The sentence the operator should read.",
    });
    expect(err.message).toBe("The sentence the operator should read.");
  });

  it("still reads a bare FastAPI string detail", async () => {
    const err = await errorFor(503, { detail: "Coord unreachable." });
    expect(err.message).toBe("Coord unreachable.");
    expect(err.code).toBeNull();
  });

  it("still reads a bare FastAPI {code, message} detail", async () => {
    const err = await errorFor(409, {
      detail: { code: "name_taken", message: "That name is taken." },
    });
    expect(err.message).toBe("That name is taken.");
    expect(err.code).toBe("name_taken");
  });

  it("falls back to the status when the body is not JSON", async () => {
    const err = await errorFor(502);
    expect(err.message).toBe("Request failed (502)");
    expect(err.code).toBeNull();
  });

  it("falls back to the status when the JSON body is null", async () => {
    const err = await errorFor(500, null);
    expect(err.message).toBe("Request failed (500)");
    expect(err.code).toBeNull();
  });
});
