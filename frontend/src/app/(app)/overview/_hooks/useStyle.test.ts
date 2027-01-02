/**
 * When the Style page asks, how often, and what it keeps: of its two reads
 * (`useStyle`) and of one file (`useStyleFile`). The clock is a fake one.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  renderHook,
} from "@/components/overview/__fixtures__/renderInTeamView";
import { app, product, sha, styles } from "../_lib/style-fixtures";
import { file, refusal, serveStyle } from "../_lib/style-server";
import { STYLE_POLL_MS, useStyleProduct, useStyles } from "./useStyle";
import { MOST_WAITS, useStyleFile } from "./useStyleFile";

const passes = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const MINUTE = STYLE_POLL_MS;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the page's reads", () => {
  const atlas = styles([app("atlas")]);
  const open = (projectId = "t1") =>
    renderHook(({ id }: { id: string }) => useStyles(id, false), {
      initialProps: { id: projectId },
    });

  it("asks again every minute, and no more once the page is left", async () => {
    const { asked } = serveStyle({ "/style": atlas });
    const { unmount } = open();
    await passes(0);
    expect(asked).toHaveLength(1);
    await passes(2 * MINUTE);
    expect(asked).toHaveLength(3);
    unmount();
    await passes(5 * MINUTE);
    expect(asked).toHaveLength(3);
  });

  it("keeps what it has when a later read fails, with the failure", async () => {
    serveStyle({
      "/style": [
        atlas,
        refusal(503, "style_could_not_read", { reason: "coord_unreachable" }),
      ],
    });
    const { result } = open();
    await passes(0);
    expect(result.current.data?.apps).toHaveLength(1);
    await passes(MINUTE);
    expect(result.current.data?.apps).toHaveLength(1);
    expect(result.current.error).not.toBeNull();
  });

  it("drops what it has when the answer is about the reader or the product", async () => {
    serveStyle({
      "/style/atlas": [
        product(app("atlas")),
        refusal(404, "style_product_not_found"),
      ],
    });
    const { result } = renderHook(() => useStyleProduct("atlas", "t1", false));
    await passes(0);
    expect(result.current.data).not.toBeNull();
    await passes(MINUTE);
    expect(result.current.data).toBeNull();
  });

  it("never shows one project's products under another's name", async () => {
    serveStyle({ "/style": [atlas, refusal(503, "style_could_not_read")] });
    const { result, rerender } = open("t1");
    await passes(0);
    expect(result.current.data?.apps).toHaveLength(1);
    rerender({ id: "t2" });
    expect(result.current.data).toBeNull();
    await passes(0);
    expect(result.current.error).not.toBeNull();
    expect(result.current.data).toBeNull();
  });

  it("asks a server that is only busy again when it said so", async () => {
    const { asked } = serveStyle({
      "/style": [
        refusal(503, "style_still_reading", { retry_after_seconds: 5 }),
        atlas,
      ],
    });
    const { result } = open();
    await passes(0);
    await passes(4_900);
    expect(asked).toHaveLength(1);
    await passes(100);
    expect(asked).toHaveLength(2);
    expect(result.current.data?.apps).toHaveLength(1);
  });
});

describe("one file", () => {
  const ROUTE = `/style/atlas/files/${sha("a")}`;
  const open = (wanted = true) =>
    renderHook(() => useStyleFile("atlas", sha("a"), wanted));

  it("is not asked for before it is wanted", async () => {
    const { asked } = serveStyle({ [ROUTE]: file("x", "image/png") });
    open(false);
    await passes(MINUTE);
    expect(asked).toEqual([]);
  });

  it.each(["style_file_still_loading", "style_still_reading"])(
    "is waited for on %s, as long as the server says",
    async (code) => {
      const { asked } = serveStyle({
        [ROUTE]: [
          refusal(503, code, { retry_after_seconds: 7 }),
          file("x", "image/png"),
        ],
      });
      const { result } = open();
      await passes(6_900);
      expect(asked).toHaveLength(1);
      expect(result.current).toMatchObject({ state: "loading", late: true });
      await passes(100);
      expect(result.current.state).toBe("ready");
    }
  );

  it("is given up after some minutes", async () => {
    const { asked } = serveStyle({
      // An hour is more than anybody waits in front of a page.
      [ROUTE]: refusal(503, "style_still_reading", {
        retry_after_seconds: 3600,
      }),
    });
    const { result } = open();
    await passes(MOST_WAITS * MINUTE);
    expect(result.current).toMatchObject({
      state: "failed",
      reason: "too_slow",
    });
    expect(asked).toHaveLength(MOST_WAITS + 1);
    await passes(60 * MINUTE);
    expect(asked).toHaveLength(MOST_WAITS + 1);
  });

  it("is not waited for once its reader has left", async () => {
    const { asked } = serveStyle({
      [ROUTE]: refusal(503, "style_file_still_loading", {
        retry_after_seconds: 3,
      }),
    });
    const { unmount } = open();
    await passes(3_000);
    expect(asked).toHaveLength(2);
    unmount();
    await passes(10 * MINUTE);
    expect(asked).toHaveLength(2);
  });
});
