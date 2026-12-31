/**
 * Sync WebSocket Client
 *
 * Hears from the server what happens to the open project elsewhere: a lock, its
 * release, a new version. The other end is `project_sync.py` and
 * `sync_broadcast.py` in the backend; the types below are theirs.
 *
 * It holds one socket, for one project, and keeps it alive:
 * - A close is answered with a new try, after growing waits, without limit.
 * - A refused token is refreshed once. Refused again, or refused for the
 *   project, the client stops until it is asked to connect again.
 * - The server sends a PING every 25 s. A socket that brings nothing for 60 s
 *   is dead, and is replaced.
 */

import { projectLogger } from "@/lib/project-logger";
import { isEndpointUnresolved } from "@/lib/errors/endpoint-unresolved";
import { ApiConfig } from "@/services/api-config";
import { tokenManager, tokenRefreshService } from "@/services/service-factory";
import { openBearerWebSocket } from "@/lib/ws-bearer";

/** The backend's route. `test_project_sync_client_route.py` compares it. */
const SYNC_ROUTE = "/api/v1/ws/projects/{project_id}/sync";

/** A backend operation that holds the project. */
export interface ActiveLock {
  lockId: string;
  operation: string;
  /** ISO time after which the lock no longer counts. */
  expiresAt: string;
}

/** What the server reports. */
export type SyncWebSocketEvent =
  /** First on every connection: the version and lock at that moment. */
  | {
      type: "CONNECTED";
      projectId: string;
      version: number;
      activeLock: ActiveLock | null;
    }
  | ({ type: "LOCK_ACQUIRED"; userId: string } & ActiveLock)
  | { type: "LOCK_RELEASED"; lockId: string; newVersion: number }
  /** Any save, this client's own included. */
  | { type: "VERSION_UPDATED"; version: number; source: string }
  /** Words for the refusal that closes the socket next. */
  | { type: "ERROR"; message: string };

/** `PING` is answered here and reported to nobody. */
type ServerMessage = SyncWebSocketEvent | { type: "PING" };

export type ConnectionState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  /** Refused for good: only `connect` starts it again. */
  | "stopped";

export type SyncEventHandler = (event: SyncWebSocketEvent) => void;
export type ConnectionStateHandler = (state: ConnectionState) => void;

const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 60_000;
/** Two PINGs missed, and some. */
const SILENCE_MS = 60_000;

const TOKEN_REFUSED = ["authentication_failed", "authentication_required"];
const PROJECT_REFUSED = ["invalid_project_id", "project_unavailable"];

class SyncWebSocketClientImpl {
  private projectId: string | null = null;
  private ws: WebSocket | null = null;
  private connectionState: ConnectionState = "disconnected";
  /** Tries since the server last sent CONNECTED. */
  private failedTries = 0;
  /** Whether the token was refreshed since then. */
  private refreshedToken = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;
  private eventHandlers: Set<SyncEventHandler> = new Set();
  private stateHandlers: Set<ConnectionStateHandler> = new Set();

  /**
   * Listen to a project from now on. Already doing so, it does nothing; after a
   * stop it starts again.
   */
  connect(projectId: string): void {
    const running =
      this.connectionState !== "disconnected" &&
      this.connectionState !== "stopped";
    if (this.projectId === projectId && running) return;
    this.dropSocket();
    this.projectId = projectId;
    this.failedTries = 0;
    this.refreshedToken = false;
    this.dial();
  }

  disconnect(): void {
    this.dropSocket();
    this.projectId = null;
    this.setConnectionState("disconnected");
  }

  getConnectionState(): ConnectionState {
    return this.connectionState;
  }

  onEvent(handler: SyncEventHandler): () => void {
    this.eventHandlers.add(handler);
    return () => {
      this.eventHandlers.delete(handler);
    };
  }

  onConnectionState(handler: ConnectionStateHandler): () => void {
    this.stateHandlers.add(handler);
    handler(this.connectionState);
    return () => {
      this.stateHandlers.delete(handler);
    };
  }

  // Private methods

  private dial(): void {
    if (this.projectId === null) return;
    this.setConnectionState(
      this.failedTries === 0 && !this.refreshedToken
        ? "connecting"
        : "reconnecting"
    );
    let ws: WebSocket;
    try {
      // The token is read on every try: it is renewed about once an hour.
      ws = openBearerWebSocket(
        ApiConfig.resolveWebSocketBaseUrl() +
          SYNC_ROUTE.replace(
            "{project_id}",
            encodeURIComponent(this.projectId)
          ),
        tokenManager.getAccessToken()
      );
    } catch (error) {
      projectLogger.error("SyncWebSocket", "Not dialled", {
        error: error instanceof Error ? error.message : "Unknown error",
      });
      // A deployment without an address stays without one.
      if (isEndpointUnresolved(error)) this.stop();
      else this.retryLater();
      return;
    }
    this.ws = ws;
    ws.onmessage = (event) => this.handleMessage(event.data as string);
    ws.onclose = ({ code, reason }) => {
      projectLogger.info("SyncWebSocket", "Closed", { code, reason });
      this.dropSocket();
      this.handleClose(code, reason);
    };
    this.expectMessage();
  }

  /** What a close means. Its reason is `<code>: <text>`. */
  private handleClose(code: number, reason: string): void {
    const refusal = code === 1008 ? reason.split(":")[0]! : "";
    if (PROJECT_REFUSED.includes(refusal)) this.stop();
    else if (TOKEN_REFUSED.includes(refusal)) void this.retryWithFreshToken();
    else this.retryLater();
  }

  private async retryWithFreshToken(): Promise<void> {
    // Without a refresh token a refresh would end the session, and a socket
    // that only brings news must not do that.
    if (this.refreshedToken || !tokenManager.getRefreshToken()) {
      this.stop();
      return;
    }
    this.setConnectionState("reconnecting");
    const projectId = this.projectId;
    const outcome = await tokenRefreshService.refreshWithOutcome();
    // Meanwhile it may have been told to leave, or to go elsewhere.
    if (this.projectId !== projectId || this.ws || this.retryTimer) return;
    if (outcome === "refreshed") {
      this.refreshedToken = true;
      this.dial();
    } else if (outcome === "expired") {
      this.stop();
    } else {
      this.retryLater();
    }
  }

  private retryLater(): void {
    this.setConnectionState("reconnecting");
    const longest = Math.min(
      FIRST_RETRY_MS * 2 ** this.failedTries,
      LONGEST_RETRY_MS
    );
    this.failedTries++;
    // Between half and all of it, so that clients cut off together do not all
    // come back together.
    const wait = longest * (0.5 + Math.random() / 2);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.dial();
    }, wait);
  }

  private stop(): void {
    this.setConnectionState("stopped");
  }

  private handleMessage(data: string): void {
    this.expectMessage();
    let message: ServerMessage;
    try {
      message = JSON.parse(data) as ServerMessage;
    } catch {
      projectLogger.error("SyncWebSocket", "Unreadable message");
      return;
    }
    if (message.type === "PING") {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: "PONG" }));
      }
      return;
    }
    if (message.type === "CONNECTED") {
      // Not when the socket opens: the server accepts it before it refuses it,
      // and the waits would then never grow.
      this.failedTries = 0;
      this.refreshedToken = false;
      this.setConnectionState("connected");
    }
    for (const handler of this.eventHandlers) {
      try {
        handler(message);
      } catch (error) {
        console.error("[SyncWebSocket] Error in event handler:", error);
      }
    }
  }

  /** Every message starts the wait for the next one anew. */
  private expectMessage(): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => {
      projectLogger.warn("SyncWebSocket", "No message for too long");
      // Without waiting for the close to be answered: nobody may be there.
      this.dropSocket();
      this.retryLater();
    }, SILENCE_MS);
  }

  /** Let go of the socket: whatever it still says is not heard. */
  private dropSocket(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.retryTimer = null;
    this.silenceTimer = null;
    if (!this.ws) return;
    this.ws.onmessage = null;
    this.ws.onclose = null;
    this.ws.close();
    this.ws = null;
  }

  private setConnectionState(state: ConnectionState): void {
    if (this.connectionState === state) return;
    this.connectionState = state;
    for (const handler of this.stateHandlers) {
      try {
        handler(state);
      } catch (error) {
        console.error("[SyncWebSocket] Error in state handler:", error);
      }
    }
  }
}

/**
 * Create a new sync WebSocket client
 */
export function createSyncWebSocketClient(): SyncWebSocketClientImpl {
  return new SyncWebSocketClientImpl();
}

export type SyncWebSocketClient = SyncWebSocketClientImpl;
