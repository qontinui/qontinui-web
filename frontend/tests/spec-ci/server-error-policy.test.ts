import { describe, expect, it } from "vitest";

import { isHarnessReprobe, REPROBE_HEADER } from "./server-error-policy";

describe("isHarnessReprobe", () => {
  it("recognises the header the gateway re-probe sets", () => {
    expect(isHarnessReprobe({ [REPROBE_HEADER]: "1", accept: "*/*" })).toBe(
      true
    );
  });

  it("does not treat an app request as a re-probe", () => {
    // An app GET of the same URL the re-probe hits (Spec CI run 48795118014's
    // /api/v1/agent-registry/admin/registry) carries no such header, so a
    // real 502 from it is still captured.
    expect(isHarnessReprobe({ accept: "application/json" })).toBe(false);
    expect(isHarnessReprobe({})).toBe(false);
  });

  it("matches Playwright's lower-cased header name", () => {
    expect(REPROBE_HEADER).toBe(REPROBE_HEADER.toLowerCase());
  });
});
