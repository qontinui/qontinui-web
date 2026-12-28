/**
 * The backend readiness wait behind `global-setup.ts`, with every effect
 * injected so `wait-for-backend.test.ts` can drive it on a fake clock.
 *
 * The budget is wall-clock, not a number of attempts: an attempt has no fixed
 * length, so an attempt count bounds nothing when a probe hangs. A child that
 * exits or never spawns ends the wait at once instead of using up the budget.
 *
 * Plan 2026-12-05-web-e2e-backend-readiness-wait-is-a-fixed-30-attempts.
 */

import type { EventEmitter } from "events";

export const BACKEND_START_TIMEOUT_ENV = "E2E_BACKEND_START_TIMEOUT_MS";

/**
 * The budget wherever the env var is unset: local runs, and the style-gate and
 * cross-browser lanes. e2e-playwright-stack.yml sets its own; keep them equal.
 * Cold starts measured from spawn to ready: 12.1 s hosted, 23.1 s and over
 * 30.1 s on the self-hosted pool.
 */
export const DEFAULT_BACKEND_START_TIMEOUT_MS = 120_000;

/** Reads the deadline. A value that is set but unusable throws: it never falls back. */
export function resolveBackendStartTimeoutMs(
  env: Record<string, string | undefined>
): number {
  const raw = env[BACKEND_START_TIMEOUT_ENV];
  if (raw === undefined) return DEFAULT_BACKEND_START_TIMEOUT_MS;
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(
      `${BACKEND_START_TIMEOUT_ENV} must be a positive integer of milliseconds, got ${JSON.stringify(raw)}`
    );
  }
  return value;
}

export class BackendExitedError extends Error {
  constructor(
    readonly code: number | null,
    readonly signal: string | null,
    readonly elapsedMs: number
  ) {
    super(
      `Backend process exited before it was ready (code ${code}, signal ${signal}) after ${elapsedMs} ms`
    );
    this.name = "BackendExitedError";
  }
}

export class BackendSpawnError extends Error {
  constructor(
    override readonly cause: Error,
    readonly elapsedMs: number
  ) {
    super(
      `Backend process could not be started after ${elapsedMs} ms: ${cause.message}`
    );
    this.name = "BackendSpawnError";
  }
}

export class BackendStartTimeoutError extends Error {
  constructor(
    readonly deadlineMs: number,
    readonly probes: number,
    readonly lastError: string
  ) {
    super(
      `Backend was not ready within ${deadlineMs} ms (${probes} probes, last: ${lastError})`
    );
    this.name = "BackendStartTimeoutError";
  }
}

/** The part of `ChildProcess` the wait and the stop need. */
export interface ChildLike extends Pick<EventEmitter, "on" | "off"> {
  readonly exitCode: number | null;
  readonly signalCode: string | null;
}

export interface Timers {
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

const realTimers: Timers = {
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

type FetchLike = (
  url: string,
  init: { signal: AbortSignal }
) => Promise<{ ok: boolean; status: number }>;

/**
 * One GET that is over by `timeoutMs`, or sooner if `controller` is aborted.
 * The abort is raced as well as passed on, so a fetch that ignores its signal
 * cannot hold the caller.
 */
export async function probeOnce(
  url: string,
  timeoutMs: number,
  {
    fetchImpl = fetch,
    controller = new AbortController(),
    setTimer = realTimers.setTimer,
    clearTimer = realTimers.clearTimer,
  }: Partial<Timers> & {
    fetchImpl?: FetchLike;
    controller?: AbortController;
  } = {}
): Promise<{ ok: boolean; status: number }> {
  const { signal } = controller;
  const timer = setTimer(
    () => controller.abort(new Error(`no answer within ${timeoutMs} ms`)),
    timeoutMs
  );
  try {
    return await new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
      fetchImpl(url, { signal }).then(resolve, reject);
    });
  } finally {
    clearTimer(timer);
  }
}

export interface WaitForBackendOptions extends Partial<Timers> {
  url: string;
  deadlineMs: number;
  child: ChildLike;
  probeTimeoutMs?: number;
  intervalMs?: number;
  fetchImpl?: FetchLike;
  now?: () => number;
}

export async function waitForBackend({
  url,
  deadlineMs,
  child,
  probeTimeoutMs = 5000,
  intervalMs = 1000,
  fetchImpl = fetch,
  now = () => performance.now(),
  setTimer = realTimers.setTimer,
  clearTimer = realTimers.clearTimer,
}: WaitForBackendOptions): Promise<{ readyAfterMs: number; probes: number }> {
  const start = now();
  const elapsed = () => Math.round(now() - start);

  // A child that died before the listeners below are attached emits nothing.
  if (child.exitCode !== null || child.signalCode !== null) {
    throw new BackendExitedError(child.exitCode, child.signalCode, elapsed());
  }

  let death: BackendExitedError | BackendSpawnError | null = null;
  // Ends whatever the loop is waiting on: a probe, or the pause between two.
  let interrupt: () => void = () => {};
  const die = (error: BackendExitedError | BackendSpawnError) => {
    death ??= error;
    interrupt();
  };
  const onExit = (code: number | null, signal: string | null) =>
    die(new BackendExitedError(code, signal, elapsed()));
  const onError = (cause: Error) =>
    die(new BackendSpawnError(cause, elapsed()));
  child.on("exit", onExit);
  child.on("error", onError);

  let probes = 0;
  let lastError = "no probe made";
  try {
    for (;;) {
      const remaining = deadlineMs - elapsed();
      if (remaining <= 0) {
        throw new BackendStartTimeoutError(deadlineMs, probes, lastError);
      }

      const controller = new AbortController();
      interrupt = () => controller.abort(new Error("backend process is gone"));
      probes += 1;
      let ready = false;
      try {
        const response = await probeOnce(
          url,
          Math.min(probeTimeoutMs, remaining),
          { fetchImpl, controller, setTimer, clearTimer }
        );
        ready = response.ok;
        lastError = `HTTP ${response.status}`;
      } catch (error) {
        // A probe the deadline cut short says nothing about the backend, so it
        // does not replace what an earlier one found.
        const cutShort =
          remaining < probeTimeoutMs && controller.signal.aborted;
        if (!cutShort || probes === 1) lastError = describeError(error);
      }
      // Checked before `ready`: with our child dead, a 200 came from some
      // other process on the port.
      if (death) throw death;
      if (ready) return { readyAfterMs: elapsed(), probes };

      const pause = Math.min(intervalMs, deadlineMs - elapsed());
      if (pause > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimer(resolve, pause);
          interrupt = () => {
            clearTimer(timer);
            resolve();
          };
        });
      }
      if (death) throw death;
    }
  } finally {
    child.off("exit", onExit);
    child.off("error", onError);
  }
}

/** `fetch failed` says nothing; the reason is on `cause`. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { cause } = error;
  return cause instanceof Error
    ? `${error.message}: ${cause.message}`
    : error.message;
}

/** Resolves true when `event` fires within `ms`, false when it does not. */
export function eventWithin(
  child: ChildLike,
  event: string,
  ms: number,
  { setTimer, clearTimer }: Timers = realTimers
): Promise<boolean> {
  return new Promise((resolve) => {
    const settle = (fired: boolean) => {
      clearTimer(timer);
      child.off(event, onEvent);
      resolve(fired);
    };
    const onEvent = () => settle(true);
    const timer = setTimer(() => settle(false), ms);
    child.on(event, onEvent);
  });
}

/**
 * SIGTERM, then SIGKILL if the child is still there after `graceMs`: a hung
 * backend can ignore the SIGTERM that global-teardown.ts sends, and would then
 * keep its port on a reused runner.
 */
export async function stopChild(
  child: ChildLike & { kill(signal: "SIGTERM" | "SIGKILL"): boolean },
  graceMs = 5000,
  timers: Timers = realTimers
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = eventWithin(child, "exit", graceMs, timers);
  child.kill("SIGTERM");
  if (!(await exited)) child.kill("SIGKILL");
}

/**
 * The last `maxLines` lines of a process's output. Chunks do not end on line
 * boundaries, so each stream's unfinished line is carried separately.
 */
export class OutputTail {
  private readonly lines: string[] = [];
  private readonly partials = new Map<string, string>();

  constructor(private readonly maxLines = 200) {}

  push(stream: string, chunk: string): void {
    const parts = ((this.partials.get(stream) ?? "") + chunk).split("\n");
    this.partials.set(stream, parts.pop() ?? "");
    this.lines.push(...parts);
    this.lines.splice(0, Math.max(0, this.lines.length - this.maxLines));
  }

  toString(): string {
    const unfinished = [...this.partials.values()].filter(Boolean);
    return [...this.lines, ...unfinished].slice(-this.maxLines).join("\n");
  }
}
