import { describe, expect, it } from "vitest";
import {
  NO_CONNECTION_MESSAGE,
  REQUEST_TIMEOUT_MESSAGE,
} from "@/services/http-client";
import { readFailure } from "./readFailure";

describe("readFailure", () => {
  it("says what it means that no answer came, and keeps the browser's words apart", () => {
    expect(readFailure(new TypeError("Failed to fetch"))).toEqual({
      error: "No connection to the server.",
      technical: "Failed to fetch",
    });
    // The browser knew that it is offline, and sent nothing.
    expect(readFailure(new Error(NO_CONNECTION_MESSAGE)).error).toBe(
      "No connection to the server."
    );
  });

  it("does not guess why an answer took too long", () => {
    expect(readFailure(new Error(REQUEST_TIMEOUT_MESSAGE)).error).toBe(
      "The server did not answer in time."
    );
  });

  it("passes on what the server said", () => {
    expect(readFailure(new Error("coord is busy"))).toEqual({
      error: "coord is busy",
      technical: null,
    });
  });
});
