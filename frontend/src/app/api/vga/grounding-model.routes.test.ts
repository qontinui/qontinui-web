/**
 * Clients ask for the grounding alias; the shadow rows name the model that
 * ANSWERED. llama-swap is a stub that answers every request as v5, and the
 * runner DB is a spy, so the whole path from request body to INSERT runs.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { vgaQuery, dir, pending } = vi.hoisted(() => ({
  vgaQuery: vi.fn(),
  dir: { current: "" },
  pending: [] as Array<Promise<unknown>>,
}));

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => Promise<unknown>) => {
    pending.push(task());
  },
}));
vi.mock("@/lib/db/vga", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/vga")>()),
  vgaQuery,
}));
vi.mock("@/lib/vga/corrections-dir", () => ({
  correctionsDir: () => dir.current,
  imageDir: () => dir.current,
}));

import { POST as groundPOST } from "./ground/route";
import { POST as proposePOST } from "./propose/route";
import { POST as statePOST } from "./state/route";

/** PNG signature + IHDR, 100x100: all `readImageDims` reads. */
const PNG_100 = (() => {
  const png = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
  png.writeUInt32BE(13, 8);
  png.write("IHDR", 12, "ascii");
  png.writeUInt32BE(100, 16);
  png.writeUInt32BE(100, 20);
  return png.toString("base64");
})();

const fetchStub = vi.fn();

function answerAs(model: string | undefined) {
  fetchStub.mockImplementation(async () =>
    Response.json({
      ...(model === undefined ? {} : { model }),
      choices: [{ message: { content: "<point>0.5 0.5</point>" } }],
    })
  );
}

function post(route: string, body: unknown): NextRequest {
  return new NextRequest(`http://app.test/api/vga/${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function askedModels(): unknown[] {
  return fetchStub.mock.calls.map(
    ([, init]) => JSON.parse(String((init as RequestInit).body)).model
  );
}

/** The `model_used` value of every shadow row written. */
async function loggedModels(): Promise<unknown[]> {
  await Promise.all(pending);
  return vgaQuery.mock.calls
    .filter(([sql]) => String(sql).includes("INSERT INTO vga_shadow_samples"))
    .map(([, params]) => (params as unknown[])[6]);
}

beforeEach(() => {
  dir.current = mkdtempSync(path.join(tmpdir(), "vga-model-"));
  pending.length = 0;
  vgaQuery.mockReset().mockResolvedValue({ rows: [] });
  fetchStub.mockReset();
  vi.stubGlobal("fetch", fetchStub);
  vi.stubEnv("QONTINUI_LLAMA_SWAP_URL", "http://llama.test");
  vi.stubEnv("RUNNER_DATABASE_URL", "postgresql://u:p@db.example:5432/x");
});

afterEach(() => {
  rmSync(dir.current, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a request that names no model", () => {
  const body = { imageBase64: PNG_100, targetProcess: "app.exe" };

  async function expectAliasAskedAndAnswerLogged(res: Response) {
    expect(res.status).toBe(200);
    expect(askedModels()).toEqual(["qontinui-grounding"]);
    expect(await loggedModels()).toEqual(["qontinui-grounding-v5"]);
  }

  it("grounds by the alias and logs the model that answered", async () => {
    answerAs("qontinui-grounding-v5");
    await expectAliasAskedAndAnswerLogged(
      await groundPOST(post("ground", { ...body, prompt: "the button" }))
    );
  });

  it("proposes by the alias and logs the model that answered", async () => {
    answerAs("qontinui-grounding-v5");
    await expectAliasAskedAndAnswerLogged(
      await proposePOST(post("propose", { ...body, categories: ["Button"] }))
    );
  });
});

describe.each([
  ["ground", groundPOST, { prompt: "the button" }],
  ["propose", proposePOST, { categories: ["Button"] }],
] as const)("/api/vga/%s", (route, POST, extra) => {
  const body = {
    imageBase64: PNG_100,
    targetProcess: "app.exe",
    ...extra,
  };

  it("asks for the model the request names", async () => {
    answerAs("qontinui-grounding-v1");
    await POST(post(route, { ...body, model: "pinned-name" }));

    expect(askedModels()).toEqual(["pinned-name"]);
    expect(await loggedModels()).toEqual(["qontinui-grounding-v1"]);
  });

  it.each([
    ["names no model", undefined],
    ["names an empty model", " "],
    ["only repeats the alias", "qontinui-grounding"],
  ])("writes no row and warns when the reply %s", async (_case, model) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    answerAs(model);
    const res = await POST(post(route, body));

    expect(res.status).toBe(200);
    expect(await loggedModels()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("did not name the model");
  });
});

describe("/api/vga/state", () => {
  it("stores the alias on a new machine that names no model", async () => {
    await statePOST(
      post("state", {
        name: "m",
        targetProcess: "app.exe",
        targetOs: "Linux",
        stateGraph: { states: [], transitions: [] },
      })
    );
    const [sql, params] = vgaQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("INSERT INTO vga_state_machines");
    expect(params[4]).toBe("qontinui-grounding");
  });
});
