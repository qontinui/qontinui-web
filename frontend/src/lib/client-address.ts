/**
 * Tells the backend who a proxied `/api/*` request came from.
 *
 * The `/api/:path*` rewrite reaches the backend from this host's address, so the
 * backend cannot tell visitors apart. On Vercel, which overwrites `x-real-ip`
 * and `x-forwarded-for` with the connecting address, the middleware states that
 * address and signs it with `FRONTEND_PROXY_SIGNING_KEY` (server-only, shared
 * with the backend). The verifier is `backend/app/middleware/frontend_proxy.py`.
 */

export const CLIENT_ADDRESS_HEADER = "x-qontinui-client-address";

let warnedShortKey = false;

/**
 * The request headers to forward. An inbound client-address header is always
 * dropped; a signed one is added only on Vercel with a key configured.
 */
export async function withClientAddress(inbound: Headers): Promise<Headers> {
  const headers = new Headers(inbound);
  headers.delete(CLIENT_ADDRESS_HEADER);

  const key = process.env.FRONTEND_PROXY_SIGNING_KEY;
  // Elsewhere the two headers below are whatever the caller sent.
  // Outside Vercel the two headers read below are whatever the caller sent.
  if (!key || process.env.VERCEL !== "1") return headers;
  // The backend refuses a shorter key, and sees no header to complain about.
  if (key.length < 32) {
    if (!warnedShortKey) {
      warnedShortKey = true;
      console.warn("FRONTEND_PROXY_SIGNING_KEY is shorter than 32 characters");
    }
    return headers;
  }

  const address = (
    inbound.get("x-real-ip") ?? inbound.get("x-forwarded-for")?.split(",")[0]
  )?.trim();
  if (!address || address.includes(";")) return headers;

  const issued = Math.floor(Date.now() / 1000);
  const encoder = new TextEncoder();
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    hmacKey,
    encoder.encode(`v1;${issued};${address}`)
  );
  const hex = Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  headers.set(CLIENT_ADDRESS_HEADER, `${issued};${address};${hex}`);
  return headers;
}
