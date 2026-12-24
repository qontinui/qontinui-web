/**
 * `SharedReadsBoundary` (plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D2):
 * the blocks of one document make one read per distinct request; a read that
 * fails is shared as a failure and forgotten, so the next ask reads again; and
 * nothing outlives its boundary, so another project's data is never served.
 *
 * The reads are counted at the `load` function each reader hands to `share` —
 * the one place a network call is made.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { SharedReadsBoundary, useSharedRead } from "./sharedReads";

type Shown =
  | { state: "loading" }
  | { state: "ok"; value: string }
  | { state: "failed"; message: string };

/** A block: asks for `key` through `share` and shows what it got. */
function Reader({
  name,
  readKey,
  load,
  scope,
}: {
  name: string;
  readKey: readonly unknown[];
  load: () => Promise<string>;
  scope?: string;
}) {
  const share = useSharedRead();
  const [shown, setShown] = useState<Shown>({ state: "loading" });
  const id = JSON.stringify(readKey);
  useEffect(() => {
    let live = true;
    setShown({ state: "loading" });
    share(readKey, load, scope).then(
      (value) => live && setShown({ state: "ok", value }),
      (err: unknown) =>
        live &&
        setShown({
          state: "failed",
          message: err instanceof Error ? err.message : String(err),
        })
    );
    return () => {
      live = false;
    };
    // `load` is a fresh closure per render in these tests; the key names the
    // request, which is the property under test.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, share]);
  return (
    <p data-testid={name}>
      {shown.state === "ok"
        ? `ok:${shown.value}`
        : shown.state === "failed"
          ? `failed:${shown.message}`
          : "loading"}
    </p>
  );
}

const text = (name: string) => screen.getByTestId(name).textContent;

describe("SharedReadsBoundary", () => {
  it("makes one read for two blocks that ask for the same request", async () => {
    const load = vi.fn(async () => "schedule-1");
    render(
      <SharedReadsBoundary>
        <Reader name="a" readKey={["schedule", "p1"]} load={load} />
        <Reader name="b" readKey={["schedule", "p1"]} load={load} />
      </SharedReadsBoundary>
    );
    await waitFor(() => expect(text("b")).toBe("ok:schedule-1"));
    expect(text("a")).toBe("ok:schedule-1");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("makes one read per DISTINCT request in a boundary", async () => {
    const load = vi.fn(async () => "x");
    render(
      <SharedReadsBoundary>
        <Reader name="a" readKey={["schedule", "p1"]} load={load} />
        <Reader name="b" readKey={["work-counts", "p1"]} load={load} />
        <Reader name="c" readKey={["schedule", "p1"]} load={load} />
      </SharedReadsBoundary>
    );
    await waitFor(() => expect(text("c")).toBe("ok:x"));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("makes two reads when the blocks sit in two separate boundaries", async () => {
    const load = vi.fn(async () => "x");
    render(
      <>
        <SharedReadsBoundary>
          <Reader name="a" readKey={["schedule", "p1"]} load={load} />
        </SharedReadsBoundary>
        <SharedReadsBoundary>
          <Reader name="b" readKey={["schedule", "p1"]} load={load} />
        </SharedReadsBoundary>
      </>
    );
    await waitFor(() => expect(text("b")).toBe("ok:x"));
    expect(text("a")).toBe("ok:x");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("lets a nested boundary share the enclosing one's reads", async () => {
    const load = vi.fn(async () => "x");
    render(
      <SharedReadsBoundary>
        <Reader name="a" readKey={["schedule", "p1"]} load={load} />
        <SharedReadsBoundary>
          <Reader name="b" readKey={["schedule", "p1"]} load={load} />
        </SharedReadsBoundary>
      </SharedReadsBoundary>
    );
    await waitFor(() => expect(text("b")).toBe("ok:x"));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("makes each read itself outside any boundary", async () => {
    const load = vi.fn(async () => "x");
    render(
      <>
        <Reader name="a" readKey={["schedule", "p1"]} load={load} />
        <Reader name="b" readKey={["schedule", "p1"]} load={load} />
      </>
    );
    await waitFor(() => expect(text("b")).toBe("ok:x"));
    expect(load).toHaveBeenCalledTimes(2);
  });

  describe("a failed read", () => {
    it("is shared as a failure — never as an empty success — and the next ask reads again", async () => {
      let fail = true;
      const load = vi.fn(async () => {
        if (fail) throw new Error("GET /x failed: 503 - down");
        return "recovered";
      });
      function Page({ showRetry }: { showRetry: boolean }) {
        return (
          <SharedReadsBoundary>
            <Reader name="a" readKey={["schedule", "p1"]} load={load} />
            <Reader name="b" readKey={["schedule", "p1"]} load={load} />
            {showRetry && (
              <Reader name="retry" readKey={["schedule", "p1"]} load={load} />
            )}
          </SharedReadsBoundary>
        );
      }
      const { rerender } = render(<Page showRetry={false} />);
      await waitFor(() => expect(text("b")).toMatch(/^failed:/));
      // Both blocks that waited on it see the failure itself.
      expect(text("a")).toBe("failed:GET /x failed: 503 - down");
      expect(text("b")).toBe("failed:GET /x failed: 503 - down");
      expect(load).toHaveBeenCalledTimes(1);

      // The failure was forgotten: a block that asks later reads again.
      fail = false;
      rerender(<Page showRetry />);
      await waitFor(() => expect(text("retry")).toBe("ok:recovered"));
      expect(load).toHaveBeenCalledTimes(2);
      // The earlier blocks keep what they were told; only the new ask read.
      expect(text("a")).toMatch(/^failed:/);
    });
  });

  describe("unmounting and remounting", () => {
    it("does not serve one project's data to the next boundary", async () => {
      const load = vi.fn(async () => "p1-data");
      const first = render(
        <SharedReadsBoundary>
          <Reader name="a" readKey={["schedule", "p1"]} load={load} />
        </SharedReadsBoundary>
      );
      await waitFor(() => expect(text("a")).toBe("ok:p1-data"));
      first.unmount();

      const load2 = vi.fn(async () => "p2-data");
      render(
        <SharedReadsBoundary>
          <Reader name="a" readKey={["schedule", "p2"]} load={load2} />
        </SharedReadsBoundary>
      );
      await waitFor(() => expect(text("a")).toBe("ok:p2-data"));
      expect(load2).toHaveBeenCalledTimes(1);
    });

    it("reads again for the same request in a remounted boundary", async () => {
      const load = vi.fn(async () => "x");
      const ui = (
        <SharedReadsBoundary>
          <Reader name="a" readKey={["schedule", "p1"]} load={load} />
        </SharedReadsBoundary>
      );
      const first = render(ui);
      await waitFor(() => expect(text("a")).toBe("ok:x"));
      first.unmount();
      render(ui);
      await waitFor(() => expect(text("a")).toBe("ok:x"));
      expect(load).toHaveBeenCalledTimes(2);
    });

    it("reads again, never stale, when a block's project changes inside one boundary", async () => {
      const loadFor = (project: string) => vi.fn(async () => `${project}-data`);
      const p1 = loadFor("p1");
      const p2 = loadFor("p2");
      const { rerender } = render(
        <SharedReadsBoundary>
          <Reader name="a" readKey={["schedule", "p1"]} load={p1} />
        </SharedReadsBoundary>
      );
      await waitFor(() => expect(text("a")).toBe("ok:p1-data"));
      await act(async () => {
        rerender(
          <SharedReadsBoundary>
            <Reader name="a" readKey={["schedule", "p2"]} load={p2} />
          </SharedReadsBoundary>
        );
      });
      await waitFor(() => expect(text("a")).toBe("ok:p2-data"));
      expect(p1).toHaveBeenCalledTimes(1);
      expect(p2).toHaveBeenCalledTimes(1);
    });
  });

  describe("a scope keeps only its latest read", () => {
    it("evicts the previous window's read when a new one is stored, and still dedupes each window", async () => {
      const load = vi.fn(async () => "x");
      const ui = (windowId: number) => (
        <SharedReadsBoundary>
          <Reader
            name="a"
            readKey={["schedule", "p1", windowId]}
            load={load}
            scope="schedule:p1"
          />
          <Reader
            name="b"
            readKey={["schedule", "p1", windowId]}
            load={load}
            scope="schedule:p1"
          />
        </SharedReadsBoundary>
      );
      const { rerender } = render(ui(1));
      await waitFor(() => expect(text("b")).toBe("ok:x"));
      expect(load).toHaveBeenCalledTimes(1);
      rerender(ui(2));
      await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(text("b")).toBe("ok:x"));
      // Window 2 is shared by both blocks: still one read for it.
      expect(load).toHaveBeenCalledTimes(2);
      // Window 1 was evicted: asking for it again reads again.
      rerender(ui(1));
      await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    });

    it("keeps reads of other scopes", async () => {
      const load = vi.fn(async () => "x");
      const counts = vi.fn(async () => "counts");
      const ui = (windowId: number, again = false) => (
        <SharedReadsBoundary>
          <Reader
            name="a"
            readKey={["schedule", "p1", windowId]}
            load={load}
            scope="schedule:p1"
          />
          <Reader name="b" readKey={["work-counts", "p1"]} load={counts} />
          {again && (
            <Reader name="c" readKey={["work-counts", "p1"]} load={counts} />
          )}
        </SharedReadsBoundary>
      );
      const { rerender } = render(ui(1));
      await waitFor(() => expect(text("b")).toBe("ok:counts"));
      rerender(ui(2));
      await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
      // A block that asks now shares the read the schedule's scope left alone.
      rerender(ui(2, true));
      await waitFor(() => expect(text("c")).toBe("ok:counts"));
      expect(counts).toHaveBeenCalledTimes(1);
    });
  });
});
