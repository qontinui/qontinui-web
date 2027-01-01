/**
 * The routes of the grounding capture tool ask for no sign-in. They answer only
 * where the tool is on; everywhere else, production included, each one is a 404.
 */
import { readdirSync } from "node:fs";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const ROUTES: Record<string, () => Promise<object>> = {
  "route.ts": () => import("./route"),
  "bbox/route.ts": () => import("./bbox/route"),
  "page-capture/route.ts": () => import("./page-capture/route"),
  "screenshot/route.ts": () => import("./screenshot/route"),
};

const METHODS = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"];

/** What each method the route file exports answers to a request it accepts. */
async function answers(file: string): Promise<Record<string, number>> {
  vi.resetModules();
  const handlers = Object.entries(await ROUTES[file]!()).filter(([name]) =>
    METHODS.includes(name)
  ) as [string, (request: NextRequest) => Promise<Response>][];
  const statuses: Record<string, number> = {};
  for (const [method, handler] of handlers) {
    const body = { sampleIndex: 1, dataUrl: "data:image/png;base64,AAAA" };
    const response = await handler(
      new NextRequest("http://app.test/api/grounding-isolated", {
        method,
        ...(/^(GET|HEAD)$/.test(method) ? {} : { body: JSON.stringify(body) }),
      })
    );
    statuses[method] = response.status;
  }
  return statuses;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/api/grounding-isolated", () => {
  it("is covered here with every route file it has", () => {
    const files = readdirSync(__dirname, { recursive: true, encoding: "utf8" })
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => /(^|\/)route\.tsx?$/.test(f));
    expect(files.sort()).toEqual(Object.keys(ROUTES).sort());
  });

  describe.each(Object.keys(ROUTES))("%s", (file) => {
    it("answers 404 to every method in production", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("NEXT_PUBLIC_GROUNDING_GALLERY", "");
      const statuses = await answers(file);
      expect(Object.keys(statuses)).toContain("GET");
      expect(new Set(Object.values(statuses))).toEqual(new Set([404]));
    });

    it.each([
      ["in development", "development", ""],
      ["where the tool is switched on", "production", "true"],
    ])("answers every method %s", async (_where, nodeEnv, flag) => {
      vi.stubEnv("NODE_ENV", nodeEnv);
      vi.stubEnv("NEXT_PUBLIC_GROUNDING_GALLERY", flag);
      const statuses = await answers(file);
      expect(new Set(Object.values(statuses))).toEqual(new Set([200]));
    });
  });
});
