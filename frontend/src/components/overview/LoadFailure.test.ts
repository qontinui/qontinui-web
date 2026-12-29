import { describe, expect, it } from "vitest";
import {
  NO_CONNECTION_MESSAGE,
  REQUEST_TIMEOUT_MESSAGE,
} from "@/services/http-client";
import { describeFailure } from "./LoadFailure";

describe("describeFailure", () => {
  it("never shows a reader the raw status line", () => {
    const raw =
      'GET /api/v1/operations/plans failed: 502 - {"error":"BAD_GATEWAY","message":"coord is not reachable"}';
    const text = describeFailure(raw);
    expect(text).not.toMatch(/502|BAD_GATEWAY|\/api\//);
    expect(text).toMatch(/isn't responding/);
  });

  it("tells expired sessions and missing access apart", () => {
    expect(describeFailure("GET /x failed: 401 - {}")).toMatch(/Sign in again/);
    expect(describeFailure("GET /x failed: 403 - {}")).toMatch(/access/);
  });

  it("does not blame the reader for a request the service refused", () => {
    const text =
      "The service refused the request. This is a fault in Qontinui, not in your data.";
    expect(describeFailure("GET /x failed: 422 - {}")).toBe(text);
    expect(describeFailure("limit: Input should be less", 422)).toBe(text);
  });

  it("says what to do when no answer came", () => {
    expect(describeFailure(NO_CONNECTION_MESSAGE)).toBe(
      "This device has no internet connection. Check the connection, then try again."
    );
    expect(describeFailure(REQUEST_TIMEOUT_MESSAGE)).toBe(
      "The service took too long to answer. It may be starting up. Try again in a minute."
    );
  });

  it.each([
    "Failed to fetch", // Chromium
    "NetworkError when attempting to fetch resource.", // Firefox
    "Load failed", // Safari
  ])("says that the service isn't responding for %j", (message) => {
    expect(describeFailure(message)).toMatch(/isn't responding right now/);
  });

  it("does not take a caller's own message for a missing answer", () => {
    expect(describeFailure("Failed to fetch project")).toMatch(
      /Something went wrong/
    );
  });

  it("falls back to a generic sentence for anything else", () => {
    expect(describeFailure("Network Error")).toMatch(/Something went wrong/);
  });
});
