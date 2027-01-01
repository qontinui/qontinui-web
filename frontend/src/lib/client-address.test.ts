import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { CLIENT_ADDRESS_HEADER, withClientAddress } from "./client-address";

const KEY = "k".repeat(32);

function configured() {
  vi.stubEnv("FRONTEND_PROXY_SIGNING_KEY", KEY);
  vi.stubEnv("QONTINUI_TRUSTED_EDGE", "cloudflare");
}

afterEach(() => vi.unstubAllEnvs());

describe("withClientAddress", () => {
  it("signs the address the edge states, as the backend verifies it", async () => {
    configured();
    const out = await withClientAddress(
      new Headers({ "cf-connecting-ip": "203.0.113.7" })
    );

    const [issued, address, signature] = (
      out.get(CLIENT_ADDRESS_HEADER) ?? ""
    ).split(";");
    expect(address).toBe("203.0.113.7");
    expect(signature).toBe(
      createHmac("sha256", KEY).update(`v1;${issued};203.0.113.7`).digest("hex")
    );
  });

  it.each([
    ["no key is configured", "", "cloudflare"],
    ["the trusted edge is not declared", KEY, ""],
    ["the key is too short for the backend", "short", "cloudflare"],
  ])("drops a caller's header when %s", async (_, key, edge) => {
    vi.stubEnv("FRONTEND_PROXY_SIGNING_KEY", key);
    vi.stubEnv("QONTINUI_TRUSTED_EDGE", edge);
    const out = await withClientAddress(
      new Headers({
        "cf-connecting-ip": "203.0.113.7",
        [CLIENT_ADDRESS_HEADER]: "forged",
      })
    );

    expect(out.has(CLIENT_ADDRESS_HEADER)).toBe(false);
  });

  it.each([
    ["no forwarded chain", null, "203.0.113.7"],
    [
      "a chain ending at a proxy",
      "198.51.100.9, 172.30.0.4",
      "198.51.100.9, 172.30.0.4, 203.0.113.7",
    ],
    [
      "a chain already ending at the visitor",
      "198.51.100.9, 203.0.113.7",
      "198.51.100.9, 203.0.113.7",
    ],
  ])(
    "unsigned, ends x-forwarded-for with the visitor given %s",
    async (_, chain, want) => {
      vi.stubEnv("FRONTEND_PROXY_SIGNING_KEY", "");
      vi.stubEnv("QONTINUI_TRUSTED_EDGE", "cloudflare");
      const inbound = new Headers({ "cf-connecting-ip": "203.0.113.7" });
      if (chain) inbound.set("x-forwarded-for", chain);
      const out = await withClientAddress(inbound);

      expect(out.get("x-forwarded-for")).toBe(want);
      expect(out.has(CLIENT_ADDRESS_HEADER)).toBe(false);
    }
  );

  it("leaves x-forwarded-for alone when no trusted edge is declared", async () => {
    vi.stubEnv("QONTINUI_TRUSTED_EDGE", "");
    const out = await withClientAddress(
      new Headers({
        "cf-connecting-ip": "203.0.113.7",
        "x-forwarded-for": "198.51.100.9",
      })
    );
    expect(out.get("x-forwarded-for")).toBe("198.51.100.9");
  });

  it("vouches for nothing when only headers a caller can choose are present", async () => {
    configured();
    const out = await withClientAddress(
      new Headers({
        "x-forwarded-for": "198.51.100.9, 203.0.113.7",
        "x-real-ip": "198.51.100.9",
      })
    );

    expect(out.has(CLIENT_ADDRESS_HEADER)).toBe(false);
  });
});

describe("middleware — proxied API requests", () => {
  it("forwards the signed address to the rewrite destination", async () => {
    configured();
    const res = await middleware(
      new NextRequest("https://qontinui.io/api/v1/x", {
        headers: { "cf-connecting-ip": "203.0.113.7" },
      })
    );

    expect(
      res.headers.get(`x-middleware-request-${CLIENT_ADDRESS_HEADER}`)
    ).toContain(";203.0.113.7;");
  });

  it("forwards an unsigned visitor address as the last x-forwarded-for entry", async () => {
    vi.stubEnv("FRONTEND_PROXY_SIGNING_KEY", "");
    vi.stubEnv("QONTINUI_TRUSTED_EDGE", "cloudflare");
    const res = await middleware(
      new NextRequest("https://qontinui.io/api/v1/x", {
        headers: {
          "cf-connecting-ip": "203.0.113.7",
          "x-forwarded-for": "198.51.100.9, 172.30.0.4",
        },
      })
    );

    expect(res.headers.get("x-middleware-request-x-forwarded-for")).toBe(
      "198.51.100.9, 172.30.0.4, 203.0.113.7"
    );
  });
});
