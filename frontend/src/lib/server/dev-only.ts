import { NextResponse } from "next/server";

/**
 * Wrap a route handler that exists for local development only: outside
 * `next dev` it answers 404 without calling the handler, so nothing of the
 * request is read or kept.
 *
 * `/api/*` passes the middleware without a login, so every handler under
 * `app/api/dev-debug` and `app/api/grounding-isolated` goes through this;
 * `dev-only.routes.test.ts` fails on one that does not.
 */
export function devOnly<Args extends unknown[]>(
  handler: (...args: Args) => Response | Promise<Response>
): (...args: Args) => Promise<Response> {
  return async (...args) => {
    if (process.env.NODE_ENV !== "development") {
      return NextResponse.json({ error: "Not available" }, { status: 404 });
    }
    return handler(...args);
  };
}
