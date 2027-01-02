import { NextRequest, NextResponse } from "next/server";
import { withClientAddress } from "@/lib/client-address";
import { isPublic } from "@/lib/public-routes";
import { PROXY_MAX_BODY_BYTES } from "../config/proxy-body-limit.mjs";

/**
 * Auth-gating middleware.
 *
 * Redirects unauthenticated requests to protected routes to `/login`
 * (instead of falling through to the marketing landing page, which looks
 * like a broken link). Auth is detected via the HttpOnly `access_token`
 * or `refresh_token` cookies set by the backend; we treat presence of
 * either as "probably signed in". If the token is stale the page-level
 * `useAuth()` flow handles refresh / sign-out — middleware is a soft
 * gate, not a security boundary.
 *
 * Remote-backend mode: when the dashboard is pointed at a cross-origin
 * backend (`NEXT_PUBLIC_API_URL`), the backend's HttpOnly cookies never
 * land on this origin — the Bearer token lives in sessionStorage instead.
 * In that mode `TokenStorage` drops a client-readable `qontinui_auth`
 * marker cookie (no token, just "client believes it's signed in") so this
 * gate doesn't bounce a legitimately-authenticated session. Same soft-gate
 * caveat applies. Kept in sync with TokenStorage.AUTH_MARKER_COOKIE.
 *
 * Public routes (marketing, auth flows, API, static) are explicitly
 * allow-listed via `isPublic` (shared with the client AuthProvider's
 * session-expiry handler — see `lib/public-routes`).
 */

/**
 * Whether the request body is longer than the `/api/*` proxy takes. A chunked
 * request declares no length, so its bytes are counted. That reads this gate's
 * own copy of the body; the backend is sent the other one.
 */
async function isBodyTooLarge(request: NextRequest): Promise<boolean> {
  const declared = request.headers.get("content-length");
  if (declared !== null) return Number(declared) > PROXY_MAX_BODY_BYTES;
  if (!request.body) return false;

  const reader = request.body.getReader();
  // Next.js never ends this copy when the client goes away mid-upload, so the
  // read would wait forever. Cancelling ends it; Next.js then fails the request.
  // An abort that happened before this line fires no event.
  if (request.signal.aborted) void reader.cancel();
  else request.signal.addEventListener("abort", () => void reader.cancel());
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return bytes > PROXY_MAX_BODY_BYTES;
    bytes += value.byteLength;
  }
}

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (pathname.startsWith("/api/")) {
    // Next.js forwards only the start of a body that is too long, so it is
    // refused, in the backend's 413 shape, not cut.
    if (await isBodyTooLarge(request)) {
      return NextResponse.json(
        {
          error: "request_too_large",
          message: `Requests can be at most ${PROXY_MAX_BODY_BYTES / (1024 * 1024)} MB.`,
          max_bytes: PROXY_MAX_BODY_BYTES,
        },
        { status: 413, headers: { connection: "close" } }
      );
    }
    // Public to this gate (the backend authenticates); only say who is asking.
    return NextResponse.next({
      request: { headers: await withClientAddress(request.headers) },
    });
  }

  if (isPublic(pathname)) {
    return NextResponse.next();
  }

  const hasAccessToken = request.cookies.get("access_token");
  const hasRefreshToken = request.cookies.get("refresh_token");
  // `qontinui_auth` is the remote-backend (Bearer/sessionStorage) marker —
  // see the module doc. Carries no token; soft gate only.
  const hasAuthMarker = request.cookies.get("qontinui_auth");
  if (hasAccessToken || hasRefreshToken || hasAuthMarker) {
    if (pathname === "/workflows") {
      const dest = request.nextUrl.clone();
      dest.pathname = "/build/workflows";
      return NextResponse.redirect(dest);
    }
    return NextResponse.next();
  }

  // Unauthenticated request to a protected route — send to /login with a
  // `next` parameter so the login page can bounce them back after sign-in.
  const loginUrl = request.nextUrl.clone();
  loginUrl.pathname = "/login";
  loginUrl.search = "";
  // A request path can begin with several slashes; carried verbatim, it
  // would make `next` a protocol-relative reference to another host. The
  // login page refuses such a `next` anyway (`sameOriginNext`); this keeps
  // the middleware from emitting one.
  const nextTarget = `${pathname.replace(/^\/+/, "/")}${search}`;
  if (nextTarget && nextTarget !== "/login") {
    loginUrl.searchParams.set("next", nextTarget);
  }
  return NextResponse.redirect(loginUrl);
}

// Skip static assets, image optimization, and Next.js internals.
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|sw.js|sitemap.xml|robots.txt|.*\\.(?:png|jpg|jpeg|gif|svg|webp|avif|mp4|ico|json|js|css|map|woff|woff2|ttf|otf)$).*)",
    // Every API path, whatever its extension, so each proxied one is signed.
    "/api/:path*",
  ],
};
