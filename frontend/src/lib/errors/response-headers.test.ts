import { describe, expect, it } from "vitest";
import {
  GATEWAY_STATUS_HEADER,
  REFUSAL_ORIGIN_HEADER,
  REFUSAL_ORIGIN_RUNNER,
  REFUSAL_ORIGIN_WEB,
  restoreGatewayStatus,
} from "./response-headers";

describe("header names", () => {
  it("are the literals the backend sets (test_operations_verification_label_proxy.py and test_gateway_status.py pin the same)", () => {
    expect(REFUSAL_ORIGIN_HEADER).toBe("X-Qontinui-Refusal-Origin");
    expect(REFUSAL_ORIGIN_WEB).toBe("web");
    expect(REFUSAL_ORIGIN_RUNNER).toBe("runner");
    expect(GATEWAY_STATUS_HEADER).toBe("X-Qontinui-Status");
  });
});

describe("restoreGatewayStatus", () => {
  it.each([
    ["502", 502, "Bad Gateway"],
    ["504", 504, "Gateway Timeout"],
  ])(
    "gives a 500 marked %s its status back, with body and headers",
    async (marked, status, statusText) => {
      const restored = restoreGatewayStatus(
        new Response('{"detail":"late"}', {
          status: 500,
          headers: {
            [GATEWAY_STATUS_HEADER]: marked,
            "X-Request-ID": "req-1",
            "Content-Type": "application/json",
          },
        })
      );
      expect(restored.status).toBe(status);
      expect(restored.statusText).toBe(statusText);
      expect(restored.ok).toBe(false);
      expect(restored.headers.get("X-Request-ID")).toBe("req-1");
      expect(restored.headers.get("Content-Type")).toBe("application/json");
      await expect(restored.json()).resolves.toEqual({ detail: "late" });
    }
  );

  it.each([
    ["a 500 without the header", 500, null],
    ["a 500 marked 503", 500, "503"],
    ["a 500 marked 200", 500, "200"],
    ["a 500 marked with two values", 500, "504, 502"],
    ["a 500 marked 504.0", 500, "504.0"],
    ["a 503 marked 504", 503, "504"],
    ["a 200 marked 504", 200, "504"],
  ])("returns %s as it came", (_name, status, marked) => {
    const response = new Response("x", {
      status,
      headers: marked === null ? {} : { [GATEWAY_STATUS_HEADER]: marked },
    });
    expect(restoreGatewayStatus(response)).toBe(response);
  });
});
