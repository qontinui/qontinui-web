/**
 * Keeps the harness on a live page when Chromium's renderer crashes.
 *
 * run-spec-ci.ts drives one shared page through every authed spec and crawl
 * route. On 2026-12-29 the renderer crashed in four Spec CI runs, and a crashed
 * page does not recover:
 *
 * - Every later `goto` rejects at once with "Page crashed", so one crash read
 *   as 96 failed routes (run 52478264546) or as every remaining spec and route
 *   (runs 52489093991 and 52489093777).
 * - A `page.evaluate` pending at the crash never settles, although the `crash`
 *   event is delivered, so the harness hangs. Run 52489017063 stopped making
 *   progress in a way consistent with this.
 * - `waitForTimeout` resolves normally, so the navigation of the route that
 *   was open when the renderer died read as ok.
 *
 * So each step runs through {@link LivePage.run}, which rejects as soon as the
 * page crashes and starts the next step on a fresh page. The caller visits the
 * crashed spec or route once more, and a page that crashes its renderer again
 * still gates. Every crash is recorded, and more than MAX_RENDERER_CRASHES of
 * them red the run whatever the retries said.
 *
 * This module is pure (no Playwright import), so it can be unit-tested.
 */

/** A run with more renderer crashes than this reds, even if every retry passed. */
export const MAX_RENDERER_CRASHES = 5;

/** The slice of a Playwright Page this module drives. */
export interface CrashablePage {
  on(event: "crash", listener: () => void): unknown;
  close(): Promise<void>;
}

export interface RendererCrash {
  /** The spec or crawl route the harness was on. */
  during: string;
  /** ISO timestamp. */
  at: string;
}

export class RendererCrashError extends Error {
  constructor() {
    super("renderer crashed");
    this.name = "RendererCrashError";
  }
}

/**
 * Run `step`, and once more if the renderer crashes during it. `beforeRetry`
 * runs in between. A second crash rejects.
 */
export async function retryOnceOnCrash<T>(
  step: () => Promise<T>,
  beforeRetry: () => Promise<void> = async () => {}
): Promise<T> {
  try {
    return await step();
  } catch (e) {
    if (!(e instanceof RendererCrashError)) throw e;
    await beforeRetry();
    return step();
  }
}

/**
 * Visit a spec until it is settled. A miss (`missed`) is repeated up to
 * `missRetries` times. A crash has its own allowance of one per spec, because
 * it says nothing about the spec: it repeats the same attempt and leaves the
 * miss retries alone. A second crash is final.
 */
export async function visitWithRetries<R>(opts: {
  visit: (attempt: number) => Promise<R>;
  crashed: (result: R) => boolean;
  missed: (result: R) => boolean;
  missRetries: number;
  beforeRetry: (result: R, crashed: boolean) => Promise<void>;
}): Promise<R> {
  let attempt = 0;
  let crashRetried = false;
  for (;;) {
    const result = await opts.visit(attempt);
    const crashed = opts.crashed(result);
    const final = crashed
      ? crashRetried
      : !opts.missed(result) || attempt >= opts.missRetries;
    if (final) return result;
    await opts.beforeRetry(result, crashed);
    if (crashed) crashRetried = true;
    else attempt++;
  }
}

export class LivePage<P extends CrashablePage> {
  private current: { page: P; crashed: boolean; crash: Promise<never> } | null =
    null;

  /**
   * @param open Opens a page with every listener attached.
   * @param onCrash Called once per crash, when it happens.
   */
  constructor(
    private readonly open: () => Promise<P>,
    private readonly onCrash: () => void
  ) {}

  /**
   * Run one step on the live page. Rejects with {@link RendererCrashError} if
   * the renderer crashes before the step settles, or crashed while it ran.
   */
  async run<T>(step: (page: P) => Promise<T>): Promise<T> {
    const live = await this.live();
    let value: T;
    try {
      value = await Promise.race([step(live.page), live.crash]);
    } catch (e) {
      // The step may lose the race with its own "Target crashed" rejection.
      throw live.crashed ? new RendererCrashError() : e;
    }
    if (live.crashed) throw new RendererCrashError();
    return value;
  }

  private async live(): Promise<NonNullable<typeof this.current>> {
    if (this.current && !this.current.crashed) return this.current;
    await this.current?.page.close().catch(() => {});
    this.current = null;
    const page = await this.open();
    let reject!: (e: RendererCrashError) => void;
    const crash = new Promise<never>((_, r) => {
      reject = r;
    });
    // A crash between two steps has no race to reject.
    crash.catch(() => {});
    const live = { page, crashed: false, crash };
    page.on("crash", () => {
      live.crashed = true;
      this.onCrash();
      reject(new RendererCrashError());
      // Settles whatever the abandoned step still awaits on this page.
      void page.close().catch(() => {});
    });
    this.current = live;
    return live;
  }
}
