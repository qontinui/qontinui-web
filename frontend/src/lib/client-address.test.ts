import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { CLIENT_ADDRESS_HEADER, withClientAddress } from "./client-address";

const KEY = "k".repeat(32);

function configured() {
  vi.stubEnv("FRONTEND_PROXY_SIGNING_KEY", KEY);
  vi.stubEnv("VERCEL", "1");
}

afterEach(() => vi.unstubAllEnvs());

describe("withClientAddress", () => {
  it("signs the address the host states, as the backend verifies it", async () => {
    configured();
    const out = await withClientAddress(
      new Headers({ "x-real-ip": "203.0.113.7" })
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
    ["no key is configured", "", "1"],
    ["the host is not Vercel", KEY, ""],
    ["the key is too short for the backend", "short", "1"],
  ])("drops a caller's header when %s", async (_, key, vercel) => {
    vi.stubEnv("FRONTEND_PROXY_SIGNING_KEY", key);
    vi.stubEnv("VERCEL", vercel);
    const out = await withClientAddress(
      new Headers({
        "x-real-ip": "203.0.113.7",
        [CLIENT_ADDRESS_HEADER]: "forged",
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
        headers: { "x-real-ip": "203.0.113.7" },
      })
    );

    expect(
      res.headers.get(`x-middleware-request-${CLIENT_ADDRESS_HEADER}`)
    ).toContain(";203.0.113.7;");
  });
});
