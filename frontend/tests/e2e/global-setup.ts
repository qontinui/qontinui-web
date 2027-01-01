/**
 * Global setup for Playwright E2E tests
 * Runs once before all tests
 */

import { FullConfig } from "@playwright/test";
import { type ChildProcess, spawn } from "child_process";
import * as path from "path";

import {
  eventWithin,
  OutputTail,
  probeOnce,
  resolveBackendStartTimeoutMs,
  stopChild,
  waitForBackend,
} from "./wait-for-backend";

/**
 * How long a backend that is already running gets to answer. Nothing on the
 * port is refused at once, so only a slow backend uses this; giving up on one
 * would start a duplicate that dies on the taken port and fails the run.
 */
const REUSE_PROBE_TIMEOUT_MS = 30_000;

/** How long a failed start waits for the child's last output to drain. */
const OUTPUT_DRAIN_MS = 1000;

const started = global as unknown as { __BACKEND_PID__?: number };

/** For a failed setup. Teardown still runs, and must not signal a dead pid. */
async function stopStartedBackend(backend: ChildProcess) {
  await stopChild(backend);
  delete started.__BACKEND_PID__;
}

async function globalSetup(_config: FullConfig) {
  console.log("Starting global E2E test setup...");

  // Setup test environment variables
  process.env.NODE_ENV = "test";

  // Start backend server
  const backendDir = path.resolve(__dirname, "../../../backend");
  const backendUrl = process.env.BACKEND_URL || "http://localhost:8000";
  const deadlineMs = resolveBackendStartTimeoutMs(process.env);

  console.log("Starting backend server...");

  // Check if backend is already running
  try {
    const response = await probeOnce(
      `${backendUrl}/docs`,
      REUSE_PROBE_TIMEOUT_MS
    );
    if (response.ok) {
      console.log("Backend is already running, skipping startup");
      return;
    }
  } catch (_error) {
    // Backend not running, start it
  }

  // Start backend with uvicorn
  // Use python -m uvicorn to ensure it works in all environments
  const backend = spawn(
    "python",
    [
      "-m",
      "uvicorn",
      "app.main:app",
      "--host",
      "0.0.0.0",
      "--port",
      "8000",
      // Same value and reason as the CMD in backend/Dockerfile.
      "--timeout-keep-alive",
      "7200",
    ],
    {
      cwd: backendDir,
      stdio: "pipe",
      detached: false,
      env: {
        ...process.env,
        TESTING: "1",
        ENVIRONMENT: "development",
        DATABASE_URL:
          "postgresql://test_user:test_password@localhost:5432/test_db",
        SECRET_KEY:
          "test-secret-key-for-testing-only-minimum-32-chars-required",
        ACCESS_SECRET_KEY:
          "test-access-secret-key-minimum-32-characters-required",
        RESET_PASSWORD_SECRET_KEY:
          "test-reset-password-secret-key-min-32-chars-required",
        VERIFICATION_SECRET_KEY:
          "test-verification-secret-key-min-32-chars-required",
        ALGORITHM: "HS256",
        // The Playwright webServer binds the frontend to :3001 on BOTH
        // arms — `npm run start` (the default, a production build) and
        // `npm run dev` under PLAYWRIGHT_WEB_SERVER=dev; see
        // playwright.config.ts `webServer.url` and PLAYWRIGHT_BASE_URL.
        // Backend CORS must allow that exact origin
        // — with `credentials: "include"` the browser refuses to read the
        // response unless `Access-Control-Allow-Origin` matches the
        // requesting origin character-for-character.
        FRONTEND_URL: "http://localhost:3001",
        BACKEND_CORS_ORIGINS: '["http://localhost:3001"]',
        STORAGE_BACKEND: "local",
        REDIS_ENABLED: "false",
      },
    }
  );

  // Store process ID for cleanup
  if (backend.pid) {
    started.__BACKEND_PID__ = backend.pid;
  }

  // Log backend output, and keep the end of it for a failed start's error.
  const tail = new OutputTail();
  backend.stdout.setEncoding("utf8").on("data", (data: string) => {
    tail.push("stdout", data);
    console.log(`Backend: ${data}`);
  });

  backend.stderr.setEncoding("utf8").on("data", (data: string) => {
    tail.push("stderr", data);
    console.error(`Backend Error: ${data}`);
  });

  // Wait for backend to be ready
  let closed = false;
  backend.once("close", () => {
    closed = true;
  });
  try {
    const { readyAfterMs } = await waitForBackend({
      url: `${backendUrl}/docs`,
      deadlineMs,
      child: backend,
    });
    console.log(
      `Backend is ready after ${readyAfterMs} ms (deadline ${deadlineMs} ms)`
    );
  } catch (error) {
    // Attached for the rest of the process: the wait's own listener is gone,
    // and an `error` event with no listener would replace the message below.
    backend.on("error", () => {});
    await stopStartedBackend(backend);
    // `exit` can fire before the pipes are drained, and the traceback that
    // explains a crash is the last thing in them.
    if (!closed) await eventWithin(backend, "close", OUTPUT_DRAIN_MS);
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${reason} (deadline ${deadlineMs} ms). Last backend output:\n${tail}`,
      { cause: error }
    );
  }

  // Seed test data in the database
  console.log("Seeding test snapshot data...");
  const seedProcess = spawn(
    "python",
    [path.join(backendDir, "tests", "utils", "run_seed.py")],
    {
      cwd: backendDir,
      stdio: "pipe",
      env: {
        ...process.env,
        // run_seed.py imports from `tests.utils.*`. `app.*` resolves
        // because Poetry installs the `app` package, but `tests` is not
        // a package — set PYTHONPATH so the script's directory layout
        // resolves at module level.
        PYTHONPATH: backendDir,
        TESTING: "1",
        ENVIRONMENT: "development",
        DATABASE_URL:
          "postgresql://test_user:test_password@localhost:5432/test_db",
        SECRET_KEY:
          "test-secret-key-for-testing-only-minimum-32-chars-required",
        STORAGE_BACKEND: "local",
        REDIS_ENABLED: "false",
      },
    }
  );

  await new Promise<void>((resolve, reject) => {
    let _output = "";
    let errorOutput = "";

    seedProcess.stdout?.on("data", (data) => {
      _output += data.toString();
      console.log(`Seed: ${data}`);
    });

    seedProcess.stderr?.on("data", (data) => {
      errorOutput += data.toString();
      console.error(`Seed Error: ${data}`);
    });

    seedProcess.on("error", reject);
    seedProcess.on("close", (code) => {
      if (code === 0) {
        console.log("Test data seeding complete");
        resolve();
      } else {
        console.error("Seeding failed:", errorOutput);
        reject(new Error(`Seeding failed with code ${code}`));
      }
    });
  }).catch(async (error) => {
    await stopStartedBackend(backend);
    throw error;
  });

  // Note: Frontend server is started by Playwright's webServer config
  // No need to start it here

  console.log("Global E2E test setup complete");
}

export default globalSetup;
