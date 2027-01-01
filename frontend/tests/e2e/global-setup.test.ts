import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { createServer } from "http";
import type { AddressInfo } from "net";
import { tmpdir } from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import globalSetup from "./global-setup";

let dir: string;
let port: number;
const pidFile = () => path.join(dir, "pid");
const started = global as unknown as { __BACKEND_PID__?: number };

/** Puts a `python` on PATH that plays the backend, and the seed script. */
function stubPython(backend: string, seed = "exit 0") {
  const python = path.join(dir, "python");
  writeFileSync(
    python,
    `#!/bin/sh
case "$1" in
  -m) echo $$ > "${pidFile()}"; ${backend} ;;
  *) ${seed} ;;
esac
`
  );
  chmodSync(python, 0o755);
}

async function setupError(): Promise<string> {
  return globalSetup({} as never).then(
    () => "setup did not fail",
    (error: Error) => error.message
  );
}

function expectBackendStopped() {
  const pid = Number(readFileSync(pidFile(), "utf8"));
  expect(pid).toBeGreaterThan(0);
  expect(() => process.kill(pid, 0)).toThrow("ESRCH");
  // global-teardown.ts signals whatever pid is left here.
  expect(started.__BACKEND_PID__).toBeUndefined();
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "global-setup-"));
  const server = createServer();
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  port = (server.address() as AddressInfo).port;
  await new Promise((resolve) => server.close(resolve));
  vi.stubEnv("PATH", `${dir}${path.delimiter}${process.env.PATH}`);
  vi.stubEnv("BACKEND_URL", `http://127.0.0.1:${port}`);
});

afterEach(() => {
  vi.unstubAllEnvs();
  delete started.__BACKEND_PID__;
  rmSync(dir, { recursive: true, force: true });
});

// The stub is a shell script, which Windows cannot spawn as `python`.
describe.skipIf(process.platform === "win32")("globalSetup", () => {
  it("fails at once on a crash, with output that arrives after the exit", async () => {
    stubPython(
      `(sleep 0.3; echo "ImportError: no module named boom" >&2) & exit 3`
    );
    expect(await setupError()).toMatch(
      /^Backend process exited before it was ready \(code 3, signal null\) after \d+ ms \(deadline 120000 ms\)\. Last backend output:\nImportError: no module named boom$/
    );
    expectBackendStopped();
  });

  // uvicorn's own default is 5 s. See the comment above CMD in
  // backend/Dockerfile.
  it("starts a backend that keeps idle connections open", async () => {
    stubPython('echo "$*" >&2; exit 3');
    expect(await setupError()).toMatch(
      /\n-m uvicorn app\.main:app .*--timeout-keep-alive 7200$/
    );
  });

  it("stops a backend that never answers", async () => {
    vi.stubEnv("E2E_BACKEND_START_TIMEOUT_MS", "1500");
    stubPython("exec sleep 60");
    expect(await setupError()).toMatch(
      /^Backend was not ready within 1500 ms /
    );
    expectBackendStopped();
  });

  it("stops a ready backend when seeding fails", async () => {
    stubPython(
      `exec "${process.execPath}" -e "require('http').createServer((q, s) => s.end()).listen(${port}, '127.0.0.1')"`,
      "exit 4"
    );
    expect(await setupError()).toBe("Seeding failed with code 4");
    expectBackendStopped();
  });

  it("reuses a running backend that is slow to answer", async () => {
    stubPython("exit 1");
    const server = createServer((_request, response) => {
      setTimeout(() => response.end(), 3_000);
    });
    await new Promise<void>((resolve) =>
      server.listen(port, "127.0.0.1", () => resolve())
    );
    try {
      await globalSetup({} as never);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    expect(existsSync(pidFile())).toBe(false);
  });
});
