import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as bbox from "./bbox/route";
import * as pageCapture from "./page-capture/route";
import * as isolated from "./route";
import * as screenshot from "./screenshot/route";

const url = "http://localhost/api/grounding-isolated";
const handlers = [
  isolated.GET,
  bbox.GET,
  bbox.POST,
  pageCapture.GET,
  pageCapture.POST,
  screenshot.GET,
  screenshot.POST,
];

describe("grounding capture routes", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("are not served by a production build", async () => {
    vi.stubEnv("NODE_ENV", "production");
    for (const handler of handlers) {
      const response = await handler(new NextRequest(url));
      expect(response.status).toBe(404);
    }
  });

  it("are served in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const response = await pageCapture.GET(new NextRequest(url));
    expect(response.status).toBe(200);
  });
});
