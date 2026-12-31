/**
 * The other end of the project sync socket, for tests.
 *
 * Stub the global `WebSocket` with this class. A test then plays the server on
 * the socket the client opened last.
 */
export class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  static all: FakeWebSocket[] = [];
  static get last(): FakeWebSocket {
    return FakeWebSocket.all[FakeWebSocket.all.length - 1]!;
  }

  readyState = FakeWebSocket.CONNECTING;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose:
    | ((event: { code: number; reason: string; wasClean: boolean }) => void)
    | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(
    readonly url: string,
    readonly protocols?: string[]
  ) {
    FakeWebSocket.all.push(this);
  }

  get closed(): boolean {
    return this.readyState >= FakeWebSocket.CLOSING;
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  /** The client closes it. The network may be gone, so no answer comes. */
  close(): void {
    this.readyState = FakeWebSocket.CLOSING;
  }

  /** The server sends a frame; the first one accepts the socket. */
  receive(message: object): void {
    if (this.readyState === FakeWebSocket.CONNECTING) {
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
    }
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  /** The server, or the network, ends the connection. */
  drop(code: number, reason = ""): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason, wasClean: code !== 1006 });
  }
}
