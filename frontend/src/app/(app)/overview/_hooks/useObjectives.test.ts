/**
 * A member without a team role is refused the objectives read (403
 * `not_shared_with_you`). The Summary must then fall back to its plain list
 * of the documents shared with them, never a "can't be read" status in place
 * of prose they could read before.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/services/service-factory", () => ({
  httpClient: { get: vi.fn() },
}));

import { isNotSharedRefusal } from "../_lib/objectives-api";
import { summaryMetricsOf } from "./useObjectives";

const NOT_SHARED = new Error(
  'GET /api/v1/overview/objectives failed: 403 - {"detail":{"error":"not_shared_with_you"}}'
);

describe("isNotSharedRefusal", () => {
  it("is the overview's 403 not_shared_with_you", () => {
    expect(isNotSharedRefusal(NOT_SHARED)).toBe(true);
  });

  it("is not another 403, a 5xx carrying the code, or a non-Error", () => {
    expect(
      isNotSharedRefusal(
        new Error(
          'GET /api/v1/overview/objectives failed: 403 - {"detail":{"error":"device_not_supported_for_coord_backed_resource"}}'
        )
      )
    ).toBe(false);
    expect(
      isNotSharedRefusal(
        new Error(
          "GET /api/v1/overview/objectives failed: 502 - not_shared_with_you"
        )
      )
    ).toBe(false);
    expect(isNotSharedRefusal("not_shared_with_you failed: 403 - ")).toBe(
      false
    );
  });
});

describe("summaryMetricsOf", () => {
  it("hands the Summary no metric status for a not-shared refusal", () => {
    expect(
      summaryMetricsOf({
        state: "error",
        message: NOT_SHARED.message,
        notShared: true,
      })
    ).toBeUndefined();
  });

  it("still reports any other failure as failed", () => {
    expect(
      summaryMetricsOf({ state: "error", message: "boom", notShared: false })
    ).toEqual({ state: "failed", message: "boom" });
    expect(summaryMetricsOf({ state: "error", message: "boom" })).toEqual({
      state: "failed",
      message: "boom",
    });
  });
});
