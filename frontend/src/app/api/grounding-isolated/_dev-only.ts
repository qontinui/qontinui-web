/**
 * The grounding capture routes are a local `next dev` tool for the runner's
 * `capture_grounding_*.py` scripts. They have no authentication, and they
 * store screenshots and element text, so a production build does not serve
 * them.
 */
export function refuseInProduction(): Response | null {
  return process.env.NODE_ENV === "production"
    ? new Response(null, { status: 404 })
    : null;
}
