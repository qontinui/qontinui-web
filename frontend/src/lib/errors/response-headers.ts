/**
 * The response headers the web backend writes about an error answer, beside the
 * readers that need only a `Response`. Nothing here imports the HTTP client, so
 * the client itself can use it.
 */

/**
 * Who decided an error answer. {@link REFUSAL_ORIGIN_WEB}: the web backend
 * itself. {@link REFUSAL_ORIGIN_RUNNER}: the runner, on an answer of 400 or
 * higher that the runner proxy passed on. Only the web backend sets the value
 * and drops the one an upstream sent. No header means unknown.
 *
 * The same name as the backend's `REFUSAL_ORIGIN_HEADER` in
 * `backend/app/core/refusal.py`; both are pinned to the literal by a test
 * (`response-headers.test.ts` and
 * `test_operations_verification_label_proxy.py`), so rename them together.
 */
export const REFUSAL_ORIGIN_HEADER = "X-Qontinui-Refusal-Origin";
export const REFUSAL_ORIGIN_WEB = "web";
export const REFUSAL_ORIGIN_RUNNER = "runner";

/**
 * The real status of a 502 or 504 that the web backend sent to a browser as a
 * 500 (`GatewayStatusMiddleware`, `backend/app/middleware/gateway_status.py`).
 */
export const GATEWAY_STATUS_HEADER = "X-Qontinui-Status";

/** The request id the web backend stamps on every answer. */
export const REQUEST_ID_HEADER = "X-Request-ID";

/**
 * `response` with the status the backend meant: a 500 whose
 * {@link GATEWAY_STATUS_HEADER} is exactly `502` or `504` comes back with that
 * status and the same body and headers. Every other response is returned as is.
 */
export function restoreGatewayStatus(response: Response): Response {
  if (response.status !== 500) return response;
  // A stand-in response may have no headers.
  const real = response.headers?.get(GATEWAY_STATUS_HEADER);
  if (real !== "502" && real !== "504") return response;
  return new Response(response.body, {
    status: Number(real),
    statusText: real === "502" ? "Bad Gateway" : "Gateway Timeout",
    headers: response.headers,
  });
}
