import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getWebSocketToken = vi.fn<() => Promise<string | null>>();
vi.mock("@/services/service-factory", () => ({
  httpClient: { getWebSocketToken: () => getWebSocketToken() },
}));

import {
  ANSWER_TIMEOUT_MS,
  CONNECT_TIMEOUT_MS,
  endTerminalSession,
  type TerminalEndAnswer,
} from "./deviceTerminalEnd";

type Frame = Record<string, unknown>;

class FakeSocket {
  static last: FakeSocket | null = null;
  sent: Frame[] = [];
  closed = 0;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;

  constructor(
    readonly url: string,
    readonly protocols?: string[]
  ) {
    FakeSocket.last = this;
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as Frame);
  }
  close() {
    this.closed += 1;
  }
  says(frame: Frame | string) {
    this.onmessage?.({
      data: typeof frame === "string" ? frame : JSON.stringify(frame),
    });
  }
  ends(reason = "") {
    this.onclose?.({ code: 1008, reason });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.last = null;
  getWebSocketToken.mockResolvedValue("header.payload.signature");
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubEnv("NEXT_PUBLIC_WS_URL", "");
  vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Gives the order and waits until its socket is open. */
async function order() {
  let settled: TerminalEndAnswer | undefined;
  const answer = endTerminalSession("dev/1", "coord-session");
  void answer.then((value) => {
    settled = value;
  });
  await vi.advanceTimersByTimeAsync(0);
  const socket = FakeSocket.last;
  if (!socket) throw new Error("no socket was opened");
  return { answer, socket, settled: () => settled };
}

const CONNECTED = { type: "connected", runner_connected: true };

/** The same, up to the point where the order has gone out. */
async function sentOrder() {
  const given = await order();
  given.socket.says(CONNECTED);
  const request_id = given.socket.sent[0]?.request_id;
  return { ...given, request_id };
}

describe("the order", () => {
  it("goes over the owner's socket to that computer, once it is connected", async () => {
    const { socket } = await order();
    expect(socket.url).toBe(
      "wss://api.example.test/api/v1/devices/dev%2F1/terminal"
    );
    expect(socket.protocols).toContain("header.payload.signature");
    expect(socket.sent).toEqual([]);

    socket.says(CONNECTED);
    expect(socket.sent).toEqual([
      {
        type: "terminal_end",
        session_id: "coord-session",
        force: true,
        request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      },
    ]);
  });

  it("goes out once, however often the backend says connected", async () => {
    const { socket } = await order();
    socket.says(CONNECTED);
    socket.says(CONNECTED);
    expect(socket.sent).toHaveLength(1);
  });

  it("carries an id of its own every time", async () => {
    const first = await sentOrder();
    const second = await sentOrder();
    expect(first.request_id).not.toBe(second.request_id);
  });
});

describe("every answer of the runner", () => {
  it.each([
    [{ outcome: "ended" }, { kind: "ended" }],
    [{ outcome: "not_found" }, { kind: "gone" }],
    [
      { outcome: "refused", reason: "operator_stamp_required" },
      { kind: "refused", code: "operator_stamp_required", message: null },
    ],
    [
      { outcome: "refused", reason: "remote_block_required: send a block" },
      {
        kind: "refused",
        code: "remote_block_required",
        message: "send a block",
      },
    ],
    [
      { outcome: "refused", reason: "A turn is running" },
      { kind: "refused", code: null, message: "A turn is running" },
    ],
    [{ outcome: "refused" }, { kind: "refused", code: null, message: null }],
    [
      { outcome: "still_running", reason: "it did not exit" },
      { kind: "still_open", message: "it did not exit" },
    ],
    [
      { outcome: "unknown", reason: "no pid" },
      { kind: "unknown", message: "no pid" },
    ],
    [
      { outcome: "something new", reason: null },
      { kind: "unknown", message: null },
    ],
    [{}, { kind: "unknown", message: null }],
  ] as [Frame, TerminalEndAnswer][])("%j", async (frame, expected) => {
    const { answer, socket, request_id } = await sentOrder();
    socket.says({ type: "terminal_ended", request_id, ...frame });
    expect(await answer).toEqual(expected);
    expect(socket.closed).toBe(1);
  });
});

describe("every refusal of the backend", () => {
  it.each([
    [
      { code: "runner_not_connected", message: "Runner is not connected." },
      { kind: "not_sent", reason: "not_connected" },
    ],
    // Neither message is the runner's.
    [
      { code: "end_reply_timeout", message: "No reply." },
      { kind: "unknown", message: null },
    ],
    [
      { code: "runner_send_failed", message: "It may have been sent." },
      { kind: "unknown", message: null },
    ],
    [
      { code: "too_many_pending_ends", message: "Too many." },
      { kind: "refused", code: "too_many_pending_ends", message: "Too many." },
    ],
    [
      { message: "Runner is not connected." },
      { kind: "refused", code: null, message: "Runner is not connected." },
    ],
  ] as [Frame, TerminalEndAnswer][])("%j", async (frame, expected) => {
    const { answer, socket, request_id } = await sentOrder();
    socket.says({ type: "error", request_id, ...frame });
    expect(await answer).toEqual(expected);
    expect(socket.closed).toBe(1);
  });

  it.each([
    ["authentication_required", "not_signed_in"],
    ["authentication_failed", "not_signed_in"],
    ["authentication_unavailable", "sign_in_unchecked"],
    ["runner_not_owned", "not_owner"],
  ])(
    "%s before the connection, from the frame or the reason",
    async (code, reason) => {
      const byFrame = await order();
      byFrame.socket.says({ type: "error", code, message: "no" });
      byFrame.socket.ends();
      expect(await byFrame.answer).toEqual({ kind: "not_sent", reason });

      const byReason = await order();
      byReason.socket.ends(`${code}: no`);
      expect(await byReason.answer).toEqual({ kind: "not_sent", reason });
    }
  );
});

describe("what is not an answer to this order", () => {
  it.each([
    ["another request", { type: "terminal_ended", request_id: "other" }],
    ["no request", { type: "terminal_ended" }],
    ["another's refusal", { type: "error", request_id: "other", code: "x" }],
    ["a terminal's output", { type: "terminal_output", data: "hello" }],
  ])("%s is passed over", async (_name, frame) => {
    const { socket, settled } = await sentOrder();
    socket.says({ outcome: "ended", ...frame });
    socket.says("not json");
    socket.says("[1]");
    await vi.advanceTimersByTimeAsync(0);
    expect(settled()).toBeUndefined();
  });
});

describe("when the order never went out", () => {
  it("because the runner has no connection", async () => {
    const { answer, socket } = await order();
    socket.says({ type: "connected", runner_connected: false });
    expect(await answer).toEqual({ kind: "not_sent", reason: "not_connected" });
    expect(socket.sent).toEqual([]);
    expect(socket.closed).toBe(1);
  });

  it("because the socket ended before it was connected", async () => {
    const { answer, socket } = await order();
    socket.ends();
    expect(await answer).toEqual({ kind: "not_sent", reason: "unreachable" });
  });

  it("because nothing came in time, and nothing is sent afterwards", async () => {
    const { answer, socket } = await order();
    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS);
    expect(await answer).toEqual({ kind: "not_sent", reason: "unreachable" });
    expect(socket.sent).toEqual([]);
    expect(socket.closed).toBe(1);
  });

  it("because no token could be had", async () => {
    getWebSocketToken.mockRejectedValue(new Error("offline"));
    expect(await endTerminalSession("dev", "s")).toEqual({
      kind: "not_sent",
      reason: "unreachable",
    });
    expect(FakeSocket.last).toBeNull();
  });
});

describe("when the order went out and no answer came", () => {
  it("it is not known what became of the tab: the socket ended", async () => {
    const { answer, socket } = await sentOrder();
    socket.ends("runner_not_owned: too late to matter");
    expect(await answer).toEqual({ kind: "unknown", message: null });
  });

  it("nor when the time is up, which is after the backend's own", async () => {
    const { answer, settled, socket } = await sentOrder();
    await vi.advanceTimersByTimeAsync(75_000);
    expect(settled()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS - 75_000);
    expect(await answer).toEqual({ kind: "unknown", message: null });
    expect(socket.closed).toBe(1);
  });

  it("nor when sending failed half way", async () => {
    const { answer, socket } = await order();
    socket.send = () => {
      throw new Error("closing");
    };
    socket.says(CONNECTED);
    expect(await answer).toEqual({ kind: "unknown", message: null });
  });
});
