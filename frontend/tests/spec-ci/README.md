# Spec CI

Playwright-driven, in-browser executor that runs every IR spec under
`frontend/specs/pages/<id>/state-machine.derived.json` against the running app,
walks each spec's state machine, and writes a deterministic
`spec-ci-report.json`. Spec CI is the **on-PR merge gate**
(`.github/workflows/spec-ci.yml`); the Playwright E2E suite
(`.github/workflows/e2e-tests.yml`) runs its full 4-shard suite on nightly +
pushes to main/develop only — the shards are skipped on PRs and on coord's
`merge-candidate*` proposal-validation refs (the required `Test Summary` check
stays green there via its skipped-tolerant result loop). On a PR the same
workflow runs ONLY the `tests/e2e/**/*.spec.ts` files the PR changed
(`Frontend E2E Tests (changed specs)`, advisory), on the same stack
(`.github/workflows/e2e-playwright-stack.yml`).

Entry point: `run-spec-ci.ts`. Run locally with:

```bash
npx tsx tests/spec-ci/run-spec-ci.ts \
  --base-url http://localhost:3001 \
  --api-base https://api.qontinui.io \
  --include-write \
  --output spec-ci-report.json
```

## The gate

`run-spec-ci.ts` fails (exit 1) iff any of:

- a spec errored,
- `minMatchRate < 0.8`,
- `legacyTransitionPassRate < 0.999` (a transition that threw is reported but
  does not gate yet; see below),
- **any spec produced a critical browser console error** (the run-level
  console-error invariant, below),
- **any spec produced a same-origin HTTP-5xx** (the server-error invariant,
  `server-error-policy.ts`),
- an API-contract assertion failed (`apiAssertionPassRate < 0.999`), **or**
- **the spec-less route crawl (C8) surfaced a NEW finding** on any un-spec'd
  route — a critical console error, a same-origin HTTP-5xx, or a hard
  page-health failure — after the per-route baseline waivers
  (`crawl-baseline.ts`) are subtracted (see below).

A transition the harness runs counts as attempted whether it passes, throws or
misses an `activateStates` entry. `summary.transitions` holds the count and every
failure, `summary.transitionPassRate` is passed / attempted, and the run lists the
failures in its log, in a workflow warning and in the step summary
(`transition-accounting.ts`).

An action reaches the page through the UI Bridge relay, which a production build
attaches only for a user who opted in to the co-pilot. The harness gives that
consent in its own browser, only while a signed-in spec with transitions runs,
and waits for the relay to attach; a relay that never does is a spec error naming
it (`relay-consent.ts`).

A spec whose element queries hold a key the matcher does not read (a misspelt
`text_contains` for `textContains`) is a spec error naming the key and where it
is: the matcher ignores such a key, which only widens the query
(`criterion-keys.ts`).

## Console-error invariant

Spec CI enforces a **default-on, corpus-wide** console-error check: while each
spec navigates (`goto`) and walks its transitions, a `page.on("console")` +
`page.on("pageerror")` listener captures critical browser errors and attributes
them to the spec whose document issued them (see
[Attribution](#attribution-who-gets-a-late-finding)). Any critical hit fails the
gate. This is attached to
**every** page the harness drives — both the shared authenticated page and the
per-spec unauthenticated pages (login / invalid-creds / password-reset). New
specs are covered the day they land, with no author action.

This replaced (and strictly subsumes) the old
`tests/e2e/ui-bridge-graph-editor.spec.ts` `@smoke` "no console errors" test:
it checks all specs, not one page, and — because `page.on` attaches at page
creation — it catches **pre-hydration** errors (chunk-load failures, top-level
module throws) that the SDK's in-page hook structurally cannot see.

### What counts as "critical"

Policy lives in `console-policy.ts` (`classifyConsole`) — reviewable + diffable
in isolation:

- **Always critical:** any `page.on("pageerror")` event (uncaught exception /
  unhandled rejection bubbled to the page).
- **`console.error`:** critical if its text matches **neither** the benign
  denylist (`net::ERR_`, `Failed to load resource`, `favicon`, `hydration`,
  `Warning:`, browser-emitted `WebSocket connection … failed`) **nor** the
  network-noise denylist below. (The `Uncaught`/
  `TypeError`/`ReferenceError` set is the documented high-severity subset but
  is no longer the gate condition — any non-denylisted `console.error` gates,
  so a plain `console.error("X failed")` is caught. Expected per-page errors
  are waived via `metadata.expectedConsoleErrors`, below.)
- **`warn`/`log`/`info`/`debug`:** never gate (the flaky-red minefield) and are
  not recorded.
- **Environmental network-fetch rejections** (`Failed to fetch`, `Load failed`,
  `NetworkError…`, `AbortError`) are dropped at **all** levels, including
  `pageerror`. Spec CI runs the prod build proxying to a remote staging API
  while rapidly navigating between specs, which aborts in-flight background
  fetches; these are harness artifacts, not code defects. Real chunk-load
  failures (`ChunkLoadError` / `Loading chunk … failed`) and logic errors do
  not match these patterns and still gate.

### Waiving a known error (per spec)

If a spec legitimately exercises an error path (e.g. an invalid-login spec that
surfaces an inline error the app also `console.error`s), declare the expected
errors in that spec's IR `metadata` so the waiver is **in the spec, reviewable,
and scoped to that spec**:

```jsonc
{
  "id": "invalid-login",
  "metadata": {
    "expectedConsoleErrors": ["Invalid credentials", "AuthError: .*"]
  },
  "states": [ ... ]
}
```

Each entry is a substring/regex matched against the captured error text;
matching errors are dropped before the gate. Default (field absent) =
"must be console-clean." A spec can never silently waive the invariant — the
waiver is in the diff.

No qontinui-schemas change is needed for this field: the harness reads the raw
spec JSON (not a typed `IRDocument`), the same way `requiresUnauthenticated`
reads `metadata.requiresUnauthenticated`.

## Attribution: who gets a late finding

The harness drives one page through every spec and then every crawl route, so a
5xx or console error can be delivered after the harness has moved on.
`capture-attribution.ts` sends each one to the spec or route that caused it, in
both lanes:

- **Stamp by issuing document.** An entry takes the context of the document that
  issued it. Until the next navigation commits, the page still holds the
  previous document, so what its timers and retry chains produce is stamped with
  the previous spec or route.
  A document belongs to the spec or route that requested it, even when it
  commits after that `goto` has timed out.
- **Hand back.** Each sink has one cursor for the whole run, so every entry falls
  in exactly one window. An entry that an earlier spec or route issued goes back
  to it, through its own waivers, and is logged as
  `[spec-ci] <spec <id>|crawl <route>> late <5xx|console>, delivered during <where>: … <verdict>`.
  The verdict is `GATING`, `waived`, or `not gating (session lost)`. An entry
  issued by the `/operations` warm-up (`warm-up:/operations`), or before any
  context was set (`(unattributed)`), stays with the spec or route that was
  current when it was read, and still gates.
- **Account for every entry.** The run prints one
  `[spec-ci] attribution: … invariant=ok` line. An entry that reached no spec or
  route, or two, prints `ATTRIBUTION-INVARIANT` and fails the run.

The stamp relies on Chromium reporting a navigation's commit after its request
and before the new document's requests and console output. `issuing-order-probe.ts` checks that in
the real browser, through the production listeners (`capture-listeners.ts`), on
every Spec CI run: `npx tsx tests/spec-ci/issuing-order-probe.ts`.

## Spec-less route crawl (C8) — GATING

After the spec corpus runs, the harness walks **every navigable app route that
has no IR spec** (discovered from the Next `app/` tree by `route-manifest.ts`;
~200 routes) and applies the SAME run-level invariants the spec'd pages get:
critical console errors (C3), same-origin HTTP-5xx (C4), and basic page-health
(navigation success). This lane is **gating**: a NEW finding on any crawled
route reds the gate, attributed to that route (`summary` exposes
`crawl.gatingFindings` / `crawl.passRate`; the per-route breakdown carries
`unwaivedConsoleErrors` / `unwaivedServerErrors` / `healthFail`).

Robustness — what does NOT gate:

- A legitimate **404 / redirect / data-unavailable** render (`goto` resolves
  with a 200/30x — only a navigation **throw**, e.g. a timeout, is a
  `healthFail`).
- **Dynamic `[param]` routes** are skipped (they would need per-route fixtures
  + auth-aware nav). The few that matter (`demo-detail`, the admin agent-detail)
  have explicit IR specs with sentinel ids and ride the spec lane instead.
- Anything matching the **benign denylists** in `console-policy.ts` (favicon /
  hydration / network-abort noise).

The crawl reuses the shared **authed** page (ci-bot, superuser), so it covers
the authed lane. The unauth lane is exercised by `requiresUnauthenticated`
specs, not the crawl.

**Session-lost guard.** If the shared authed session is torn down mid-crawl —
the dominant cause is the shared ci-bot account's auth/refresh endpoint
rate-limiting (the backend's "10 per 1 minute" limiter), which never
establishes the refresh cookie — every subsequent protected route bounces to
`/login` and logs `[TokenRefresh] … 401 TOKEN_MISSING`. These are downstream
artifacts of one upstream auth failure, not per-route defects. The crawl flags
a `/login`-redirect navigation interrupt as `sessionLost` (not `healthFail`),
counts it into a single run-level `crawl.sessionLost` signal, and **suppresses
those routes' per-route attribution** (console + health). The gate still goes
**red** (a lost session is a real run failure — re-run), but on one honest
"session lost during crawl" signal instead of N false per-route reds. To avoid
the rate-limit in the first place, `spec-ci.yml` serializes ALL runs to a
single global concurrency lane.

### When the renderer crashes

A crashed page never recovers, so one Chromium crash used to fail every later
spec and route, or hang the run. Both lanes now drive their page through
`live-page.ts`: a crash ends the step at once, and the spec or route is visited
once more on a fresh page. A second crash there gates it. In the spec lane that
visit does not use up the retry for a structural miss. A crash whose retry
passed is a workflow warning and is listed in the report's `rendererCrashes`.
More than `MAX_RENDERER_CRASHES` in one run red it.

A crash that lands after a visit has settled (while its findings are judged, or
just before the next visit) does not repeat or gate that visit. It is still
reported, and still counts towards `MAX_RENDERER_CRASHES`.

### Waiving a pre-existing crawl finding (baseline)

Crawled routes have no spec file, so their waivers live in a single
source-controlled registry, `crawl-baseline.ts`:

- `GLOBAL_SERVER_WAIVERS` — same-origin-5xx **URL classes** that are
  CI-environment-unavoidable on any route (`/coord-api/*` — no coord process in
  CI; `/api/vga/*` — Next server routes hitting a private-subnet RDS; the
  coord-backed `/api/v1/operations/*` and similar
  backend proxies). Both lanes apply them: the crawl lane through
  `applyCrawlWaivers`, the spec lane through `isGloballyWaivedServerUrl`.

  An entry may carry an optional **`statuses`** list. Absent, the entry waives
  every 5xx on a matching URL (every entry that predates the field). Present,
  it waives ONLY the listed statuses, and any other 5xx on the same URL still
  gates. Use it whenever the URLs are first-party code that merely *depends* on
  an absent upstream, rather than a proxy that *is* the upstream: a URL
  substring cannot tell "coord is unreachable in CI" from "this handler
  crashed", but the status can. `/api/v1/overview/*` is the worked example —
  it waives exactly `502` and `504`, the two statuses
  `coord_identity._fetch_identity` returns when coord is unreachable or times
  out. Be precise about what that buys: in hermetic CI the coord dependency
  fails before any handler body runs, so a bug inside a handler cannot surface
  in this lane at all. What still gates is a `500` from anything that runs
  before or instead of the coord call — authentication, the DB-session
  dependency, an uncaught transport error, a proxy fault — and, once coord or
  a stub exists for these routes, their handler bodies too, with no change to
  the entry. Never write `statuses: []`: it reads like a restriction and
  waives nothing.
- `PER_ROUTE_WAIVERS` — keyed by the exact route path, listing the SPECIFIC
  console-text / 5xx-URL patterns expected on that route (+ optional
  `allowNavFail`), each with a mandatory `class` (`ci-env` | `real-bug` |
  `benign`) and an honest `note`. A `real-bug` waiver is a deliberate
  tech-debt deferral: the finding is real and tracked, but the gating PR's job
  is the mechanism + green baseline, not fixing every route.

Rules: never a blanket "ignore all crawl findings"; every waiver is a specific
route + specific pattern (or a specific backend URL class). A genuinely benign
NEW noise class is fixed in `console-policy.ts`'s denylist, NOT here.
