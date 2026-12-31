# Style-gate (CI style-gating — capture half)

A **runner-less** CI gate that renders qontinui-web routes headlessly and, per
route, captures:

- a **UI-Bridge element snapshot** (`{ elements: [...] }` JSON), and
- a **deterministic PNG screenshot**.

A later phase feeds each snapshot+frame pair to the `vision-audit` analyzer bin
(`qontinui-schemas/rust-vision-core`) to gate visual/layout/typography/contrast
regressions. **This directory is the capture half only** (Phase 1).

## Files

| File                    | Purpose                                                                                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes.json`           | Committed manifest of gated routes (`id`, `path`, `public`, `settleMs`). Single source of truth — expand by appending objects, no code change.       |
| `manifest.ts`           | The manifest contract, pure + Playwright-free: `capturePathFor()` is the ONE place `public` is interpreted (`false` → `relay`, `true` → `injected`). |
| `manifest.test.ts`      | vitest unit tests for that contract, including the committed `routes.json` itself.                                                                   |
| `capture-readiness.ts`  | When a page is ready to capture, and whether it is the right page. Pure; unit-tested beside it.                                                      |
| `captured-routes.mjs`   | The job summary's captured-routes line. Unit-tested beside it.                                                                                       |
| `element-clip.ts`       | Measures `parent_id` and `clip` in the page. Exercised in a real browser by `../style-gate-clip.spec.ts`.                                            |
| `style-capture.spec.ts` | One Playwright `test()` per route, in one of two lanes: relay (authed) or injected (public).                                                         |
| `.artifacts/`           | **gitignored** per-run output (see below).                                                                                                           |

> **Two capture lanes, selected per route by `public`.** `public: false` takes
> the **relay** lane (authed storageState + `/control/snapshot`); `public: true`
> takes the **injected** lane — a fresh unauthenticated context plus UI Bridge's
> shipped injected runtime, read in-page. The relay lane requires an
> authenticated user+session (see
> [Relay prerequisite](#relay-prerequisite-relay-lane-only)); the injected lane
> requires none of it (see [Injected lane](#injected-lane-public-routes)). Both
> emit the same artifact shapes.

Phases 2/3 add assertion specs + committed baselines here; Phase 4 adds the CI
workflow that runs the capture and feeds `.artifacts/` to the analyzer.

## Artifact output paths

Written by `style-capture.spec.ts`, keyed by each route's `id` slug:

```
tests/e2e/style-gate/.artifacts/snapshots/<id>.json   # /control/snapshot body, NORMALIZED
tests/e2e/style-gate/.artifacts/frames/<id>.png       # 1280x800 viewport screenshot
```

Seed route ids — relay lane (authed): `prompt-home`, `build-workflows`,
`library`, `coord-ci`. Injected lane (public): `login`.

> **Captured is not the same as scored.** `.github/workflows/style-gate.yml`
> audits a HARDCODED route list (`ROUTES="prompt-home build-workflows library"`).
> `login` and `coord-ci` are captured and uploaded with the other artifacts, but
> not yet run through the analyzer. Adding `login` to that list also requires `specs/login.json` —
> a missing spec is an INFRA error that reds the job in **both** shadow and
> enforce — so the spec ships first.

The snapshot body keeps the relay's `/control/snapshot` envelope (one of the
shapes `parse_snapshot` accepts — `{elements:[...]}` / `{data:{elements:[...]}}`
/ `{data:[...]}`) but each element is **normalized** for the analyzer before
write (see `normalize.ts` + `normalizeSnapshotForAnalyzer` in the spec):

- **bbox** — the SDK's `{x,y,width,height}` → the Rust `ElementRect`
  `{x,y,w,h}`, **unrounded**: a **signed** origin and a non-negative extent. The
  analyzer snaps each edge to the pixel grid itself; rounding origin and size
  here, apart, could push a child one pixel past a clip it is flush with.
  `getBoundingClientRect()` legitimately reports negative x/y for anything
  scrolled or positioned off the top/left of the viewport, and that true
  coordinate is emitted verbatim — clamping it to 0 reported every off-screen
  element as flush against the viewport edge and fabricated overlaps against
  whatever really lives at the origin. A negative width/height is meaningless,
  so `w`/`h` are still floored at 0.
- **`parent_id` and `clip`** — the nearest registered ancestor, and the edges
  the element is painted through, both measured in the page (`element-clip.ts`).
  `clip` comes from the UI Bridge SDK's own script, the measurement the in-tab
  `no_clipping` reads: an ancestor that cuts content off sends its padding edges,
  a scroll container only the edge it scrolls from, so a row below the fold
  passes. `{}` means "measured, nothing clips it". The box is measured in the
  same pass and replaces the snapshot's, so the two describe one moment. A capture where nothing could
  be measured **fails**. The script comes from `@qontinui/ui-bridge-clip`, an
  exact-pinned dev-only alias of `@qontinui/ui-bridge`; drop it once the app's
  own range covers 0.92.0.
- **analyzer visual/interactivity fields** — `interactable` (forced
  `false` first for an **inert** element — `state.disabled`/`ariaDisabled`,
  `state.enabled === false`, computed `pointer-events: none`, or opacity 0 —
  then from category/customActions/tag/role — the built-in `actions` list is
  the element kind's verb table, which media rows advertise too since SDK
  0.46, so it is not a handler signal, see `deriveInteractable`; an _absent_
  inert signal is UNKNOWN and never suppresses, see `inertReason`),
  `fg_color`/`bg_color` (parsed from
  `state.computedStyles.color`/`backgroundColor`), `font_size_px`/
  `line_height_px` (parsed from computed px), `font_family` (if the SDK ever
  exposes it), `text`/`role` (visible text / a11y role). Absent fields are
  OMITTED so the Rust `Element` serde defaults apply.

All other SDK fields pass through (the Rust `Element` has no
`deny_unknown_fields`).

## Project

A single Playwright project (in `frontend/playwright.config.ts`) runs the spec:

- **`style-gate`** — `dependencies: ["setup"]` + `storageState`. Pins a fixed
  `1280x800` viewport for reproducible frames.

There is still **no public companion project**, and none is needed. A
`public: true` route does not use the project's `page` fixture at all: its test
creates its own `browser.newContext()` with an **empty** `storageState`, so it
inherits none of the minted auth — a genuinely signed-out tab inside the
same project. The `setup` dependency remains for the relay lane's sake.

## Run locally

```bash
# Against an already-running server (mint auth state once via the setup project):
SKIP_WEB_SERVER=1 PLAYWRIGHT_BASE_URL=http://localhost:3001 \
  npx playwright test --project=style-gate          # both lanes

# Just the public/injected lane (needs no auth env at all):
SKIP_WEB_SERVER=1 PLAYWRIGHT_BASE_URL=http://localhost:3001 \
  npx playwright test --project=style-gate -g "public/injected"
```

The manifest contract itself is unit-tested without a browser:

```bash
npx vitest run tests/e2e/style-gate
```

Auth env (for the `setup` project that mints `storageState`):
`PLAYWRIGHT_TEST_USERNAME` / `PLAYWRIGHT_TEST_PASSWORD` (Cognito). Without
`SKIP_WEB_SERVER`, Playwright starts `next start` on port 3001 itself, which
needs a prior `npm run build` with `NEXT_PUBLIC_UI_BRIDGE_REMOTE_COMMANDS=1`.

## Relay prerequisite (RELAY LANE ONLY)

Nothing in this section applies to the injected lane — that is the whole point
of it. For `public: true` routes see [Injected lane](#injected-lane-public-routes).

`/control/snapshot` is a **browser-required** UI-Bridge route — it returns
`503 NO_BROWSER_CONNECTED` unless the in-page `CommandRelayListener` is attached
for the tab. That listener mounts only when **all** of:

1. the env gate — dev (`NODE_ENV=development`, the `npm run dev` webServer) **or**
   a prod build with `NEXT_PUBLIC_UI_BRIDGE_REMOTE_COMMANDS=1`,
2. the per-user co-pilot preference (`users.preferences.ui_bridge_co_pilot_enabled`),
3. per-session consent (`sessionStorage["qontinui_copilot_session_consent"] = "granted"`),

are true.

- **(3)** is **seeded by the spec** via an init script (`test.beforeEach`).
- **(2)** is **enabled by the spec** in `test.beforeAll`: it PUTs
  `{ "ui_bridge_co_pilot_enabled": true }` to `/api/v1/users/me/preferences`
  through the authed `request` context (replaying the exact method + body of
  `persistPreference` in `src/hooks/useCoPilotPreference.ts`), then reads it
  back. If that mutation fails it throws immediately with an actionable message
  (a silent miss would otherwise surface only as downstream 503s).
- **(1)** is the **CI environment's responsibility**: `style-gate.yml` builds
  with `NEXT_PUBLIC_UI_BRIDGE_REMOTE_COMMANDS=1` and serves that build. A dev
  server satisfies it too.

Attaching is not enough: the listener answers before the page has registered its
elements, and the sidebar's follow the page's by up to two seconds. The spec
asks the tab for a new snapshot (`recency=current`; the relay's default may be a
cached one) until it is of the route's page, holds elements of the app sidebar,
and its element count has not changed for a second (`capture-readiness.ts`). If that does not happen within the budget, it **fails
loudly** with an actionable message rather than writing an empty snapshot. It
never reloads the page: a page that needs a reload is a defect to report.

Why this lane is authed-only: the relay listener's
`commandRelayRegistrationMetadata` returns `null` without a resolved
`{userId, sessionId}` (from the access token), so the listener never mounts on
an unauthenticated tab — a public route on this lane would always 503. That is
a property of the **relay**, not of UI Bridge, which is why the second lane
exists.

## Injected lane (`public` routes)

A `public: true` route is captured **without the relay**, using the transport UI
Bridge already ships for driving pages that have no UI-Bridge code in them at
all — the one `ui-bridge-inject` and `@qontinui/ui-bridge-wrapper`'s
`InjectedTransport` use. Per route:

1. a fresh `browser.newContext()` with an **empty `storageState`** (without one,
   Playwright gives the context the project's signed-in state), no
   `is_authenticated`/`token_expiry`/consent seeding, no login-surface guard
   (on a public route the login surface is the subject, not a failure);
2. two `addInitScript`s, in order, so both are live before first paint:
   `window.__uiBridgeInjectedConfig` (settle tuning only — deliberately **no**
   `uiBridgeBase`, which is what keeps the lane from starting a relay client),
   then the shipped IIFE resolved from
   `@qontinui/ui-bridge/injected/bundle.global.js`;
3. `page.goto()`, then the runtime's own gates: `window.__uiBridgeInjected.ready`
   → `.settled`. A runtime that settled only because its hard cap fired while
   nothing had registered (`settledByTimeout && !expectSatisfied`) is treated as
   **BLOCKED**, not captured — the same classification
   `InjectedTransport.afterLaunch` makes;
4. a wait for the app's **own** registry: `settled` describes the runtime's
   registry, and React hydration replaces that one, as the registry a snapshot
   reads, with an empty one. The capture waits until the app's registry is the
   global one and its count is above zero and stable;
5. `window.__uiBridgeInjected.execute("getControlSnapshot", {})` — the in-page
   dispatcher the relay proxy calls on the far side, so the envelope is the same
   runner-native `{ elements: [...] }`;
6. the **same** `measureElementHierarchy` + `normalizeBboxes` + `applyHierarchy` +
   `enrichElements` + `page.screenshot()` as the relay lane. The analyzer cannot tell the lanes apart.

What is reused vs. not: the bundle bytes and the in-page contract
(`InjectedRuntimeApi` from `@qontinui/ui-bridge/injected`) are the shipped ones,
verbatim. `InjectedTransport` itself is **not** constructed — it subclasses
`HeadlessTransport`, whose remaining job is launching and closing a Chromium,
and a second browser inside a Playwright test would sit outside the project's
`use` config and produce a frame from a page the project never configured.
Playwright owns the browser lifecycle; UI Bridge owns everything else. No CLI is
shelled out to either — the published `ui-bridge-inject` bin is a silent no-op
through its bin symlink, which an in-process import sidesteps.

Nothing is shipped to production: the bundle exists only inside the automation
browser, and the served page is byte-identical to what a real visitor gets.

A per-route diagnostic is written to `.artifacts/diagnostics/<id>.json` with
`capturePath: "injected"`, the final URL, the settle state, and the element
counts.

## The right page, or none

Both lanes compare the page's path with the route's before the snapshot and
after the frame. On a mismatch, or any other failure, the route gets no snapshot
and no frame, and the reason goes to `.artifacts/diagnostics/<id>.failure.txt`.
The job summary counts captured routes out of all of `routes.json` and prints
each missing one with its reason (`captured-routes.mjs`).

## CI workflow & the `STYLE_GATE_ENFORCE` flag (Phase 4)

The CI gate is `.github/workflows/style-gate.yml`. It reads the pinned
`qontinui-schemas` SHA from `style-gate.lock` (repo root), builds the
`vision-audit` analyzer at that SHA, runs the capture above, then runs the
analyzer per route in **both** of its gating modes and writes a table to the job
summary with one row per route and a labeled cell for each pass
(`| Route | analyze | assert |`):

- **`analyze`** — the broad, **day-one** signal. Runs all 5 page-wide analyzers
  (layout, elements, typography, color, image) with **no element ids and no
  specs needed** — it works the moment a snapshot+frame exist. `image` emits
  per-image values and Info findings only, and is BLOCKED only without a frame
  (which this gate always passes), so it does not move the exit code. Invoked as
  `analyze --snapshot <id>.json --frame <id>.png --analyzer all --fail-on critical`,
  so it exits `2` iff a finding is at/above CRITICAL or an analyzer's verdict is
  BLOCKED (and `0` otherwise — without `--fail-on` the bin always exits `0`, so
  the flag is what produces a gate signal at all).
- **`assert`** — the committed invariant specs (Phase 2). Precise but **thin on
  day one**: most DSL assertions (`no_overlap`, `contrast_meets_wcag`,
  `text_fits_container`) need specific element ids that aren't known until real
  snapshots exist, so the seed specs can only assert page-wide `no_clipping`.
  This pass expands as specs + baselines grow.

Each cell shows `PASS` / `GATE-FINDINGS` / `INFRA-ERROR` with the bin's
human-readable summary inlined (the machine-readable JSON goes to stdout, the
human summary to stderr; the table surfaces the latter). Both passes fold into
the same shadow/enforce exit logic below.

Analyzer exit-code contract (identical for both modes): `0` = ok / passed,
`2` = gate finding (analyze: a finding at/above `--fail-on`; assert: an
assertion failed, or could not be evaluated), `3` = no verdict (assert: an empty
assertion list), `1` = infra (usage/IO/parse) error. The workflow scores
anything but `0` and `2` as `INFRA-ERROR`.

Rollout is two-stage (mirrors the alembic-fork gate — a check goes blocking
**only** via branch protection, never by a workflow quietly turning red):

- **Stage A — SHADOW (default, now):** report-only. The job EXITS 0 even when
  routes report gate findings (exit 2). NOT in required checks → never blocks
  merge.
- **Stage B — ENFORCE (later):** after a burn-in (≥ ~2 weeks / ≥ ~30 runs with
  zero flake-attributable false gate-2s), set the repo variable
  **`STYLE_GATE_ENFORCE=1`** (or pass `enforce=1` to a `workflow_dispatch` run)
  AND add the job to branch protection. With enforce on, the job FAILS if ANY
  route reports a gate finding. There is no second workflow — the same file
  serves both stages.

An analyzer INFRA error FAILS the job in **both** modes — a broken gate must
always be visible. A missing snapshot or frame is CAPTURE-UNAVAILABLE: green in
shadow, a failure with enforce on. A missing spec is INFRA for the **assert** pass
only — the `analyze` pass still runs (it needs no spec) and is reported
normally.

Bumping the analyzer is a deliberate, reviewable change to `style-gate.lock`
(its own PR); the SHA is never hardcoded in the workflow.

## Authenticated capture (how the relay lane sees the real app, not /login)

Relay-lane routes are authed `(app)` surfaces. CI auth uses the same proven
same-origin recipe as Spec CI (`tests/spec-ci/run-spec-ci.ts`):

1. `auth.setup.ts` mints a ci-bot Cognito id token and seeds it as the
   `access_token` cookie (also satisfies the Next `middleware.ts` soft-gate and
   backs `/users/me`).
2. `style-capture.spec.ts`'s `beforeEach` seeds, on every navigation,
   `localStorage.is_authenticated="true"` **and a future `localStorage.token_expiry`**
   — so the client `AuthProvider` (`contexts/auth-context.tsx`) skips the
   `refreshAccessToken()` branch (there is no refresh cookie in CI) and goes
   straight to a cookie-backed `getCurrentUser()`.

Without the future `token_expiry`, the AuthProvider treats the token as expired,
tries to refresh, fails, and the `(app)` route guard bounces every route to
`/login` — which is what the gate captured before this was fixed.

Each capture also writes a per-route auth diagnostic to
`.artifacts/diagnostics/<id>.json` (`finalUrl`, `looksLikeLogin`,
`usersMeStatus` — no token/PII) so a future login-bounce regression is visible
in the uploaded artifacts without eyeballing frames.
