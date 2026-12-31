import { describe, expect, it, vi } from "vitest";
import {
  LivePage,
  RendererCrashError,
  retryOnceOnCrash,
  visitWithRetries,
  type CrashablePage,
} from "./live-page";

class FakePage implements CrashablePage {
  private listeners: Array<() => void> = [];
  closed = false;
  constructor(readonly id: number) {}
  on(_event: "crash", listener: () => void): void {
    this.listeners.push(listener);
  }
  async close(): Promise<void> {
    this.closed = true;
  }
  crash(): void {
    for (const l of this.listeners) l();
  }
}

function setup() {
  const pages: FakePage[] = [];
  const onCrash = vi.fn();
  const live = new LivePage(async () => {
    const page = new FakePage(pages.length);
    pages.push(page);
    return page;
  }, onCrash);
  return { live, pages, onCrash };
}

describe("retryOnceOnCrash", () => {
  const crash = new RendererCrashError();

  it("retries a crashed step once, after beforeRetry", async () => {
    const order: string[] = [];
    const step = async (): Promise<string> => {
      order.push("step");
      if (order.length === 1) throw crash;
      return "ok";
    };
    await expect(
      retryOnceOnCrash(step, async () => void order.push("between"))
    ).resolves.toBe("ok");
    expect(order).toEqual(["step", "between", "step"]);
  });

  it("rejects when the retry crashes too", async () => {
    const step = vi.fn(() => Promise.reject(crash));
    await expect(retryOnceOnCrash(step)).rejects.toBe(crash);
    expect(step).toHaveBeenCalledTimes(2);
  });

  it("does not retry any other failure", async () => {
    const timeout = new Error("Timeout 60000ms exceeded");
    const step = vi.fn(() => Promise.reject(timeout));
    await expect(retryOnceOnCrash(step)).rejects.toBe(timeout);
    expect(step).toHaveBeenCalledTimes(1);
  });
});

describe("visitWithRetries", () => {
  type Outcome = "full" | "miss" | "crash";
  const play = async (outcomes: Outcome[]) => {
    const attempts: number[] = [];
    const resets: boolean[] = [];
    const last = await visitWithRetries<Outcome>({
      visit: async (attempt) => {
        attempts.push(attempt);
        return outcomes[attempts.length - 1]!;
      },
      crashed: (o) => o === "crash",
      missed: (o) => o === "miss",
      missRetries: 1,
      beforeRetry: async (_o, crashed) => void resets.push(crashed),
    });
    return { last, attempts, resets };
  };

  it("stops at the first full match", async () => {
    expect(await play(["full"])).toEqual({
      last: "full",
      attempts: [0],
      resets: [],
    });
  });

  it("gates a miss that repeats", async () => {
    expect(await play(["miss", "miss"])).toEqual({
      last: "miss",
      attempts: [0, 1],
      resets: [false],
    });
  });

  // configure-finding-rules in run 52489093991.
  it("repeats the retry when it crashes after a miss", async () => {
    expect(await play(["miss", "crash", "full"])).toEqual({
      last: "full",
      attempts: [0, 1, 1],
      resets: [false, true],
    });
  });

  it("keeps the miss retry when the first visit crashes", async () => {
    expect(await play(["crash", "miss", "full"])).toEqual({
      last: "full",
      attempts: [0, 0, 1],
      resets: [true, false],
    });
  });

  it("gates a second crash, with or without a miss between", async () => {
    expect((await play(["crash", "crash"])).last).toBe("crash");
    expect((await play(["crash", "miss", "crash"])).last).toBe("crash");
  });
});

describe("LivePage", () => {
  it("reuses one page while the renderer lives", async () => {
    const { live, pages, onCrash } = setup();
    expect(await live.run(async (p) => p.id)).toBe(0);
    expect(await live.run(async (p) => p.id)).toBe(0);
    expect(pages).toHaveLength(1);
    expect(onCrash).not.toHaveBeenCalled();
  });

  // page.evaluate pending at the crash never settles.
  it("rejects a step that would never settle after the crash", async () => {
    const { live, pages, onCrash } = setup();
    const step = live.run((p) => {
      queueMicrotask(() => p.crash());
      return new Promise<void>(() => {});
    });
    await expect(step).rejects.toBeInstanceOf(RendererCrashError);
    expect(onCrash).toHaveBeenCalledTimes(1);
    expect(pages[0]!.closed).toBe(true);
  });

  // Run 52478264546: waitForTimeout resolved on the crashed page, "ok".
  it("rejects a step that resolves although the renderer crashed", async () => {
    const { live } = setup();
    const step = live.run(async (p) => {
      p.crash();
      return "ok";
    });
    await expect(step).rejects.toBeInstanceOf(RendererCrashError);
  });

  it("names the crash when the step rejects with its own error first", async () => {
    const { live } = setup();
    const step = live.run(async (p) => {
      p.crash();
      throw new Error("page.evaluate: Target crashed");
    });
    await expect(step).rejects.toBeInstanceOf(RendererCrashError);
  });

  it("passes an ordinary failure through and keeps the page", async () => {
    const { live, pages } = setup();
    const failure = new Error("net::ERR_ABORTED");
    await expect(
      live.run(async () => {
        throw failure;
      })
    ).rejects.toBe(failure);
    await live.run(async () => {});
    expect(pages).toHaveLength(1);
  });

  it("closes the crashed page and runs the next step on a fresh one", async () => {
    const { live, pages, onCrash } = setup();
    await live.run(async (p) => p.crash()).catch(() => {});
    expect(await live.run(async (p) => p.id)).toBe(1);
    expect(pages[0]!.closed).toBe(true);
    expect(pages[1]!.closed).toBe(false);
    expect(onCrash).toHaveBeenCalledTimes(1);
  });

  it("replaces a page that crashed between two steps", async () => {
    const { live, pages, onCrash } = setup();
    await live.run(async () => {});
    pages[0]!.crash();
    expect(await live.run(async (p) => p.id)).toBe(1);
    expect(onCrash).toHaveBeenCalledTimes(1);
  });
});
