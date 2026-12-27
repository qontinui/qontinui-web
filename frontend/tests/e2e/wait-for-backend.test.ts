import { spawn } from "child_process";
import { EventEmitter } from "events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BackendExitedError,
  BackendSpawnError,
  BackendStartTimeoutError,
  eventWithin,
  OutputTail,
  probeOnce,
  resolveBackendStartTimeoutMs,
  stopChild,
  waitForBackend,
} from "./wait-for-backend";

const URL = "http://localhost:8000/docs";

class FakeChild extends EventEmitter {
  exitCode: number | null = null;
  signalCode: string | null = null;
  kills: string[] = [];
  diesOn: string | null = "SIGTERM";

  die(code: number | null, signal: string | null = null) {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit("exit", code, signal);
  }

  kill(signal: "SIGTERM" | "SIGKILL"): boolean {
    this.kills.push(signal);
    if (this.diesOn === signal) this.die(null, signal);
    return true;
  }
}

const refused = async () => {
  throw new Error("fetch failed", { cause: new Error("ECONNREFUSED") });
};
/** Ignores its abort signal, so only the race in probeOnce can end it. */
const hangs = () => new Promise<never>(() => {});

/** Starts a wait and records when, on the fake clock, it settled. */
function start(
  child: FakeChild,
  fetchImpl: (url: string) => Promise<{ ok: boolean; status: number }>,
  deadlineMs = 120_000
) {
  const startedAt = Date.now();
  const outcome: { value?: unknown; error?: unknown; atMs?: number } = {};
  void waitForBackend({
    url: URL,
    deadlineMs,
    child,
    fetchImpl,
    now: () => Date.now(),
  }).then(
    (value) => Object.assign(outcome, { value, atMs: Date.now() - startedAt }),
    (error) => Object.assign(outcome, { error, atMs: Date.now() - startedAt })
  );
  return outcome;
}

describe("waitForBackend", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is ready at 45 s under a 120 s deadline", async () => {
    const t0 = Date.now();
    const child = new FakeChild();
    const outcome = start(child, async () =>
      Date.now() - t0 >= 45_000 ? { ok: true, status: 200 } : refused()
    );
    await vi.advanceTimersByTimeAsync(200_000);
    expect(outcome.error).toBeUndefined();
    expect(outcome.value).toEqual({ readyAfterMs: 45_000, probes: 46 });
    expect(child.listenerCount("exit")).toBe(0);
    expect(child.listenerCount("error")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fails at once when the child exits at 3 s", async () => {
    const child = new FakeChild();
    const outcome = start(child, refused);
    setTimeout(() => child.die(1), 3_000);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(outcome.error).toBeInstanceOf(BackendExitedError);
    expect(outcome.error).toMatchObject({
      code: 1,
      signal: null,
      elapsedMs: 3_000,
    });
    expect(outcome.atMs).toBe(3_000);
  });

  it("fails at once when the child exits while a probe hangs", async () => {
    const child = new FakeChild();
    const outcome = start(child, hangs);
    setTimeout(() => child.die(null, "SIGKILL"), 2_500);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(outcome.error).toMatchObject({ code: null, signal: "SIGKILL" });
    expect(outcome.atMs).toBe(2_500);
  });

  it("does not call a foreign 200 ready once its own child is dead", async () => {
    const child = new FakeChild();
    const outcome = start(child, async () => {
      child.die(1);
      return { ok: true, status: 200 };
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome.value).toBeUndefined();
    expect(outcome.error).toBeInstanceOf(BackendExitedError);
  });

  it("fails at once when the child cannot be spawned", async () => {
    const child = new FakeChild();
    const outcome = start(child, refused);
    child.emit("error", new Error("spawn python ENOENT"));
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome.error).toBeInstanceOf(BackendSpawnError);
    expect((outcome.error as Error).message).toContain("spawn python ENOENT");
    expect(outcome.atMs).toBe(0);
  });

  it("makes no probe when the child is already dead", async () => {
    const child = new FakeChild();
    child.exitCode = 1;
    const fetchImpl = vi.fn(refused);
    const outcome = start(child, fetchImpl);
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome.error).toBeInstanceOf(BackendExitedError);
    expect(outcome.error).toMatchObject({ code: 1 });
    expect(fetchImpl).toHaveBeenCalledTimes(0);
  });

  it("aborts a probe that never settles, and keeps to the deadline", async () => {
    const outcome = start(new FakeChild(), hangs, 12_000);
    // Probes run 0-5 s and 6-11 s; the pause after the second ends at 12 s.
    await vi.advanceTimersByTimeAsync(11_999);
    expect(outcome.atMs).toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(outcome.error).toBeInstanceOf(BackendStartTimeoutError);
    expect(outcome.error).toMatchObject({
      deadlineMs: 12_000,
      probes: 2,
      lastError: "no answer within 5000 ms",
    });
    expect(outcome.atMs).toBe(12_000);
  });

  it("clips the last probe to what is left of the deadline", async () => {
    const outcome = start(new FakeChild(), hangs, 8_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(outcome.error).toMatchObject({ probes: 2 });
    expect(outcome.atMs).toBe(8_000);
  });

  it("does not let a clipped last probe hide an earlier answer", async () => {
    let calls = 0;
    const outcome = start(
      new FakeChild(),
      () =>
        ++calls === 1 ? Promise.resolve({ ok: false, status: 503 }) : hangs(),
      3_000
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(outcome.error).toMatchObject({ probes: 2, lastError: "HTTP 503" });
    expect(outcome.atMs).toBe(3_000);

    const only = start(new FakeChild(), hangs, 3_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(only.error).toMatchObject({
      probes: 1,
      lastError: "no answer within 3000 ms",
    });
  });

  it("names the last answer when the deadline passes", async () => {
    const notReady = start(
      new FakeChild(),
      async () => ({ ok: false, status: 503 }),
      3_000
    );
    const down = start(new FakeChild(), refused, 3_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((notReady.error as Error).message).toBe(
      "Backend was not ready within 3000 ms (3 probes, last: HTTP 503)"
    );
    expect((down.error as Error).message).toBe(
      "Backend was not ready within 3000 ms (3 probes, last: fetch failed: ECONNREFUSED)"
    );
  });

  it("probeOnce gives up at its own timeout", async () => {
    const settled = vi.fn();
    probeOnce(URL, 2_000, { fetchImpl: hangs }).catch(settled);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(settled).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("stopChild escalates to SIGKILL only after the grace period", async () => {
    const polite = new FakeChild();
    await stopChild(polite);
    expect(polite.kills).toEqual(["SIGTERM"]);

    const stubborn = new FakeChild();
    stubborn.diesOn = "SIGKILL";
    const stopped = stopChild(stubborn);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(stubborn.kills).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    expect(stubborn.kills).toEqual(["SIGTERM", "SIGKILL"]);

    const dead = new FakeChild();
    dead.exitCode = 1;
    await stopChild(dead);
    expect(dead.kills).toEqual([]);
  });
});

describe("waitForBackend against real child processes", () => {
  it("reports a crash's exit code, with the traceback in the tail", async () => {
    const child = spawn(process.execPath, [
      "-e",
      "console.error('ImportError: boom'); process.exitCode = 7",
    ]);
    const tail = new OutputTail();
    child.stderr
      .setEncoding("utf8")
      .on("data", (data: string) => tail.push("stderr", data));
    const closed = eventWithin(child, "close", 10_000);
    await expect(
      waitForBackend({
        url: URL,
        deadlineMs: 15_000,
        child,
        fetchImpl: refused,
      })
    ).rejects.toMatchObject({ name: "BackendExitedError", code: 7 });
    expect(await closed).toBe(true);
    expect(String(tail)).toBe("ImportError: boom");
  });

  it("reports a missing executable, and has nothing left to stop", async () => {
    const child = spawn("qontinui-no-such-executable");
    await expect(
      waitForBackend({
        url: URL,
        deadlineMs: 15_000,
        child,
        fetchImpl: refused,
      })
    ).rejects.toMatchObject({ name: "BackendSpawnError" });
    const before = performance.now();
    await stopChild(child);
    expect(performance.now() - before).toBeLessThan(1_000);
  });
});

describe("resolveBackendStartTimeoutMs", () => {
  const resolve = (value?: string) =>
    resolveBackendStartTimeoutMs({ E2E_BACKEND_START_TIMEOUT_MS: value });

  it("defaults to 120 s when unset and reads an integer", () => {
    expect(resolve()).toBe(120_000);
    expect(resolve("90000")).toBe(90_000);
  });

  it.each(["abc", "0", "-5", "", "1.5", "1e3", "90000ms"])(
    "refuses %j by name",
    (value) => {
      expect(() => resolve(value)).toThrow(TypeError);
      expect(() => resolve(value)).toThrow("E2E_BACKEND_START_TIMEOUT_MS");
    }
  );
});

describe("OutputTail", () => {
  it("keeps the last lines, joining a line split across chunks", () => {
    const tail = new OutputTail(3);
    tail.push("stdout", "one\ntwo\nthr");
    tail.push("stderr", "err\n");
    tail.push("stdout", "ee\nfour");
    expect(String(tail)).toBe("err\nthree\nfour");
  });
});
