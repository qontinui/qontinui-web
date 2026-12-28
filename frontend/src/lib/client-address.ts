/**
 * Tells the backend who a proxied `/api/*` request came from.
 *
 * The `/api/:path*` rewrite reaches the backend from this host's address, so the
 * backend cannot tell visitors apart. Behind Cloudflare, which overwrites
 * `cf-connecting-ip` with the connecting address, the middleware states that
 * address and signs it with `FRONTEND_PROXY_SIGNING_KEY` (server-only, shared
 * with the backend). The verifier is `backend/app/middleware/frontend_proxy.py`.
 *
 * `QONTINUI_TRUSTED_EDGE=cloudflare` is how a deployment says that every
 * request reaches it through Cloudflare. It is a server-side runtime variable,
 * set by the production compose file and by nothing in this repository.
 *
 * Behind that edge the address is also made the LAST `x-forwarded-for` entry,
 * key or no key: the backend trusts this host as a proxy and takes that entry
 * as the caller of a request with no signed address
 * (`backend/app/middleware/rate_limit.py`, `peer_address`).
 */

export const CLIENT_ADDRESS_HEADER = "x-qontinui-client-address";

let warnedShortKey = false;

/**
 * The request headers to forward. An inbound client-address header is always
 * dropped; behind the trusted edge the visitor's address ends
 * `x-forwarded-for`, and with a key configured a signed one is added.
 */
export async function withClientAddress(inbound: Headers): Promise<Headers> {
  const headers = new Headers(inbound);
  headers.delete(CLIENT_ADDRESS_HEADER);

  // Without that edge in front, the header read below is whatever the caller sent.
  if (process.env.QONTINUI_TRUSTED_EDGE !== "cloudflare") return headers;
  // Never `x-forwarded-for`: Cloudflare appends to the one a caller sent, so
  // its first entry is the caller's choice.
  const address = inbound.get("cf-connecting-ip")?.trim();
  if (!address || /[;,]/.test(address)) return headers;
  const hops = (inbound.get("x-forwarded-for") ?? "")
    .split(",")
    .map((hop) => hop.trim())
    .filter(Boolean);
  if (hops.at(-1) !== address) hops.push(address);
  headers.set("x-forwarded-for", hops.join(", "));

  const key = process.env.FRONTEND_PROXY_SIGNING_KEY;
  if (!key) return headers;
  // The backend refuses a shorter key, and sees no header to complain about.
  if (key.length < 32) {
    if (!warnedShortKey) {
      warnedShortKey = true;
      console.warn("FRONTEND_PROXY_SIGNING_KEY is shorter than 32 characters");
    }
    return headers;
  }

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
