/**
 * OutputPane tier choice: a closed session whose warm rows were swept is read
 * from the cold archive, and nothing else is.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionRow } from "./types";

const { getSessionOutput, subscribeSessionOutput, write } = vi.hoisted(() => ({
  getSessionOutput: vi.fn(),
  subscribeSessionOutput: vi.fn(
    (_id: string, _handlers: { onChunk: (c: unknown) => void }) => () => {}
  ),
  write: vi.fn(),
}));

vi.mock("@/lib/api/operations/sessions", () => ({
  getSessionOutput,
  subscribeSessionOutput,
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    loadAddon() {}
    open() {}
    dispose() {}
    write = write;
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));

import { decodeArchiveTail, OutputPane } from "./OutputPane";

const chunk = (offset: number, text: string) => ({
  chunk_offset: offset,
  payload_b64: btoa(text),
});

const session = (state: string) =>
  ({
    id: "11111111-1111-4111-8111-111111111111",
    state,
    intent: { purpose: "p", share_output: true },
  }) as unknown as SessionRow;

/** Answer each tier read from this table. */
function serve(tiers: Record<string, unknown[] | Error>) {
  getSessionOutput.mockImplementation(
    async (_id: string, opts: { tier: string }) => {
      const answer = tiers[opts.tier];
      if (answer instanceof Error) throw answer;
      return { chunks: answer };
    }
  );
}

const written = () =>
  write.mock.calls.map(([b]) => new TextDecoder().decode(b)).join("");
const tiersRead = () => getSessionOutput.mock.calls.map(([, o]) => o.tier);
/** Deliver one live chunk to the newest subscription. */
const live = (c: unknown) =>
  act(() => subscribeSessionOutput.mock.lastCall![1].onChunk(c));
const status = () =>
  document
    .querySelector("[data-output-status]")
    ?.getAttribute("data-output-status");

beforeEach(() => {
  getSessionOutput.mockReset();
  subscribeSessionOutput.mockClear();
  write.mockReset();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    }
  );
});

describe("OutputPane tiers", () => {
  it("reads the archive when a closed session has nothing warm", async () => {
    serve({ warm: [], cold: [chunk(0, "archived output")] });
    render(<OutputPane session={session("closed")} />);
    await waitFor(() => expect(status()).toBe("archive"));
    expect(written()).toBe("archived output");
    expect(tiersRead()).toEqual(["warm", "cold"]);
  });

  it("does not read the archive while warm rows remain", async () => {
    serve({ warm: [chunk(0, "warm")], cold: [chunk(0, "archived")] });
    render(<OutputPane session={session("closed")} />);
    await waitFor(() => expect(status()).toBe("live"));
    expect(written()).toBe("warm");
    expect(tiersRead()).toEqual(["warm"]);
  });

  it("does not read the archive for an open session", async () => {
    serve({ warm: [], cold: [chunk(0, "archived")] });
    render(<OutputPane session={session("active")} />);
    await waitFor(() => expect(status()).toBe("live"));
    expect(tiersRead()).toEqual(["warm"]);
  });

  it("goes live when a revived session prints again", async () => {
    serve({ warm: [], cold: [chunk(0, "archived ")] });
    render(<OutputPane session={session("closed")} />);
    await waitFor(() => expect(status()).toBe("archive"));
    live(chunk(7, "revived"));
    expect(status()).toBe("live");
    expect(written()).toBe("archived revived");
  });

  it("holds live output back until the archive is written", async () => {
    let answer!: (v: unknown) => void;
    getSessionOutput.mockImplementation((_id: string, o: { tier: string }) =>
      o.tier === "warm"
        ? Promise.resolve({ chunks: [] })
        : new Promise((resolve) => (answer = resolve))
    );
    render(<OutputPane session={session("closed")} />);
    await waitFor(() => expect(tiersRead()).toEqual(["warm", "cold"]));
    live(chunk(7, "revived"));
    expect(written()).toBe("");
    await act(async () => answer({ chunks: [chunk(0, "archived ")] }));
    expect(written()).toBe("archived revived");
    expect(status()).toBe("live");
  });

  it("writes the archive once when the session closes again", async () => {
    serve({ warm: [], cold: [chunk(0, "archived")] });
    const view = render(<OutputPane session={session("closed")} />);
    await waitFor(() => expect(status()).toBe("archive"));
    view.rerender(<OutputPane session={session("active")} />);
    await waitFor(() => expect(status()).toBe("live"));
    view.rerender(<OutputPane session={session("closed")} />);
    await waitFor(() => expect(status()).toBe("archive"));
    expect(written()).toBe("archived");
  });

  it("drops an archive read that a state change overtook", async () => {
    let answer!: (v: unknown) => void;
    getSessionOutput.mockImplementation((_id: string, o: { tier: string }) =>
      o.tier === "warm"
        ? Promise.resolve({ chunks: [] })
        : new Promise((resolve) => (answer = resolve))
    );
    const view = render(<OutputPane session={session("closed")} />);
    await waitFor(() => expect(tiersRead()).toEqual(["warm", "cold"]));
    view.rerender(<OutputPane session={session("active")} />);
    await waitFor(() => expect(status()).toBe("live"));
    await act(async () => answer({ chunks: [chunk(0, "archived")] }));
    expect(written()).toBe("");
    expect(status()).toBe("live");
  });

  it("says so when there is no archive either", async () => {
    serve({ warm: [], cold: [] });
    render(<OutputPane session={session("closed")} />);
    await waitFor(() => expect(status()).toBe("unavailable"));
  });

  it("shows held live output when the archive read fails", async () => {
    let fail!: (e: Error) => void;
    getSessionOutput.mockImplementation((_id: string, o: { tier: string }) =>
      o.tier === "warm"
        ? Promise.resolve({ chunks: [] })
        : new Promise((_, reject) => (fail = reject))
    );
    render(<OutputPane session={session("closed")} />);
    await waitFor(() => expect(tiersRead()).toEqual(["warm", "cold"]));
    live(chunk(7, "revived"));
    await act(async () => fail(new Error("503")));
    expect(written()).toBe("revived");
    expect(status()).toBe("live");
  });

  it("says so when the archive cannot be read", async () => {
    serve({ warm: [], cold: new Error("503") });
    render(<OutputPane session={session("closed")} />);
    await waitFor(() => expect(status()).toBe("unavailable"));
    expect(
      screen.getByText(/No stored output could be read for this closed session/)
    ).toBeInTheDocument();
  });
});

describe("decodeArchiveTail", () => {
  const text = ({ bytes }: { bytes: Uint8Array }) =>
    new TextDecoder().decode(bytes);

  it("returns a short archive whole", () => {
    const whole = decodeArchiveTail(btoa("one\ntwo"), 30);
    expect(text(whole)).toBe("one\ntwo");
    expect(whole.cut).toBe(false);
    expect(decodeArchiveTail(btoa("one\ntwo and more"), 3).cut).toBe(true);
  });

  it("keeps the newest bytes, from the start of a line", () => {
    const full = "old old old\nmiddle line\nnewest line";
    expect(text(decodeArchiveTail(btoa(full), 18))).toBe("newest line");
  });

  it("keeps an unpadded and a padded payload aligned", () => {
    for (const pad of ["", "x", "xx"]) {
      const full = `${"a".repeat(50)}\nend${pad}`;
      expect(text(decodeArchiveTail(btoa(full), 12))).toBe(`end${pad}`);
    }
  });
});
