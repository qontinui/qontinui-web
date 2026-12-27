/**
 * The one way this app opens an authenticated WebSocket.
 *
 * A browser cannot set headers on a WebSocket upgrade. A token in the URL is
 * written to the log of every proxy the request crosses, so it rides the
 * `Sec-WebSocket-Protocol` header instead, as the pair
 * `qontinui.bearer, <token>`. The backend reads it in `resolve_ws_bearer` and
 * selects only the marker on accept (`accept_ws`, both in
 * `backend/app/api/deps.py`); it never echoes the token.
 *
 * Use this only for the qontinui-web backend. A browser fails a handshake
 * whose offered subprotocols the server does not select.
 */

/** Must equal `WS_BEARER_SUBPROTOCOL` in `backend/app/api/deps.py`. */
export const WS_BEARER_SUBPROTOCOL = "qontinui.bearer";

/** The characters RFC 9110 allows in a `token`, hence in a subprotocol. */
const SUBPROTOCOL_CHARS = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Open `url` with `token` as the subprotocol bearer, or with no subprotocol
 * when there is no token (the backend may still accept the session cookie).
 *
 * A JWT is always a legal subprotocol. Any other value is refused here, since
 * the browser's own error quotes the offending value and callers log it.
 */
export function openBearerWebSocket(
  url: string,
  token: string | null | undefined
): WebSocket {
  if (!token) return new WebSocket(url);
  if (!SUBPROTOCOL_CHARS.test(token)) {
    throw new Error(
      "The session token cannot be sent as a WebSocket subprotocol"
    );
  }
  return new WebSocket(url, [WS_BEARER_SUBPROTOCOL, token]);
}
