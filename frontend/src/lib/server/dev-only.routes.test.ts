import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Dev-only routes are reachable without a login (`/api/*` passes the
// middleware) and keep what they are sent. In production every handler under
// these directories must answer 404 and leave the body unread. The glob finds
// new routes by itself.
const ROUTES = import.meta.glob<Record<string, unknown>>([
  "../../app/api/dev-debug/**/route.{ts,tsx,js,jsx,mjs}",
  "../../app/api/grounding-isolated/**/route.{ts,tsx,js,jsx,mjs}",
]);
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const API = "../../app/api/";

type Handler = (request: NextRequest, context: unknown) => Promise<Response>;

const STORES = [
  "__groundingBboxStore",
  "__groundingScreenshotStore",
  "__groundingPageCaptureStore",
] as const;
const stores = () =>
  STORES.map(
    (name) =>
      (globalThis as unknown as Record<string, Map<unknown, unknown>>)[name]!
  );

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const SAMPLES: [route: string, init: RequestInit][] = [
  ["bbox", { body: JSON.stringify({ sampleIndex: 1, component: "Button" }) }],
  ["screenshot", { body: JSON.stringify({ sampleIndex: 1, dataUrl: PNG }) }],
  [
    "page-capture",
    { body: JSON.stringify({ key: "k", url: "/visual", dataUrl: PNG }) },
  ],
];

async function handler(route: string, method: string): Promise<Handler> {
  return (await ROUTES[`${API}${route}/route.ts`]!())[method] as Handler;
}

function send(route: string, init: RequestInit): NextRequest {
  return new NextRequest(`http://app.test/api/${route}?sampleIndex=1&key=k`, {
    ...init,
    headers: { "Content-Type": "application/json" },
  } as ConstructorParameters<typeof NextRequest>[1]);
}

beforeEach(async () => {
  await Promise.all(Object.values(ROUTES).map((load) => load()));
  for (const store of stores()) store.clear();
});
afterEach(() => vi.unstubAllEnvs());

describe("dev-only routes in production", () => {
  it("the scan sees the known routes", () => {
    expect(Object.keys(ROUTES).map((f) => f.slice(API.length))).toEqual(
      expect.arrayContaining([
        "dev-debug/browser-events/route.ts",
        "dev-debug/perf-events/route.ts",
        "grounding-isolated/route.ts",
        "grounding-isolated/bbox/route.ts",
        "grounding-isolated/page-capture/route.ts",
        "grounding-isolated/screenshot/route.ts",
      ])
    );
  });

  it.each(Object.keys(ROUTES).map((f) => [f.slice(API.length), f]))(
    "%s: every method answers 404, body unread",
    async (_name, file) => {
      vi.stubEnv("NODE_ENV", "production");
      const route = await ROUTES[file]!();
      const methods = METHODS.filter((m) => m in route);
      expect(methods).not.toEqual([]);
      for (const method of methods) {
        const init = /GET|HEAD/.test(method) ? {} : { body: "{}" };
        const request = send("x", { method, ...init });
        const response = await (route[method] as Handler)(request, {
          params: Promise.resolve({}),
        });
        expect(response.status, method).toBe(404);
        expect(await response.json(), method).toEqual({
          error: "Not available",
        });
        expect(request.bodyUsed, method).toBe(false);
      }
    }
  );

  it.each(SAMPLES)("%s stores nothing", async (route, init) => {
    vi.stubEnv("NODE_ENV", "production");
    const path = `grounding-isolated/${route}`;
    const post = await handler(path, "POST");
    const response = await post(send(path, { method: "POST", ...init }), {});
    expect(response.status).toBe(404);
    expect(stores().map((store) => store.size)).toEqual([0, 0, 0]);
  });
});

it("a production screenshot post is refused and not stored", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const { POST } =
    await import("@/app/api/grounding-isolated/screenshot/route");
  const body = JSON.stringify({ sampleIndex: 1, dataUrl: PNG });
  const response = await POST(
    send("grounding-isolated/screenshot", { method: "POST", body })
  );
  expect(response.status).toBe(404);
  expect(stores().map((store) => store.size)).toEqual([0, 0, 0]);
});

describe("dev-only routes in development", () => {
  it.each(SAMPLES)("%s stores and serves it", async (route, init) => {
    vi.stubEnv("NODE_ENV", "development");
    const path = `grounding-isolated/${route}`;
    const post = await handler(path, "POST");
    expect(
      (await post(send(path, { method: "POST", ...init }), {})).status
    ).toBe(200);
    expect(stores().reduce((sum, store) => sum + store.size, 0)).toBe(1);
    const get = await handler(path, "GET");
    expect((await get(send(path, { method: "GET" }), {})).status).toBe(200);
  });

  it("the isolated renderer serves its page", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const get = await handler("grounding-isolated", "GET");
    const response = await get(send("grounding-isolated", {}), {});
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("<!DOCTYPE html>");
  });
});
