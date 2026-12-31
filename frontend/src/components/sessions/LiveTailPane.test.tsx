/**
 * LiveTailPane tier choice: a closed session whose warm rows were swept is read
 * from the cold archive, and nothing else is.
 */

import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSessionOutput, subscribeSessionOutput } = vi.hoisted(() => ({
  getSessionOutput: vi.fn(),
  subscribeSessionOutput: vi.fn(
    (_id: string, _handlers: { onClose: () => void }) => () => {}
  ),
}));

vi.mock("@/lib/api/operations/sessions", () => ({
  getSessionOutput,
  subscribeSessionOutput,
  SessionsApiError: class extends Error {},
}));

import { LiveTailPane } from "./LiveTailPane";

beforeEach(() => {
  getSessionOutput.mockReset();
  getSessionOutput.mockImplementation(
    async (_id: string, opts: { tier: string }) => ({
      chunks:
        opts.tier === "cold"
          ? [{ chunk_offset: 0, payload_b64: btoa("from the archive") }]
          : [],
    })
  );
});

const tiersRead = () => getSessionOutput.mock.calls.map(([, o]) => o.tier);

describe("LiveTailPane", () => {
  it("reads the archive when a closed session has no warm rows", async () => {
    render(<LiveTailPane sessionId="s1" sessionClosed />);

    await screen.findByText("from the archive");
    expect(tiersRead()).toEqual(["warm", "cold"]);
  });

  it("says the archive could not be read, not that there was no output", async () => {
    getSessionOutput.mockImplementation(
      async (_id: string, opts: { tier: string }) => {
        if (opts.tier === "cold") throw new Error("503");
        return { chunks: [] };
      }
    );
    render(<LiveTailPane sessionId="s1" sessionClosed />);

    await screen.findByText(/earlier output could not be read/);
    expect(screen.queryByText(/No output/)).toBeNull();
  });

  it("does not turn a failed warm read into no output when the stream ends", async () => {
    getSessionOutput.mockRejectedValue(new Error("500"));
    subscribeSessionOutput.mockImplementation((_id, handlers) => {
      setTimeout(() => handlers.onClose(), 0);
      return () => {};
    });
    render(<LiveTailPane sessionId="s1" sessionClosed={false} />);

    await screen.findByText(/stream ended/i, { selector: "p" });
    expect(screen.getByText(/earlier output could not be read/)).toBeTruthy();
  });

  it("does not read it while the session is open", async () => {
    render(<LiveTailPane sessionId="s1" sessionClosed={false} />);

    await waitFor(() => expect(getSessionOutput).toHaveBeenCalled());
    expect(tiersRead()).toEqual(["warm"]);
  });
});
