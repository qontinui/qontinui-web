import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import bundleAnalyzer from '@next/bundle-analyzer';
import { resolveUpstream, rewriteDestination } from './config/backend-rewrite.mjs';
import { PROXY_MAX_BODY_BYTES } from './config/proxy-body-limit.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === 'true',
});

// Backend proxy target for the `/api/:path*` fallback rewrite: BACKEND_URL,
// else NEXT_PUBLIC_API_URL. Unset on a PRODUCTION deploy build
// (VERCEL_ENV=production or QONTINUI_DEPLOY_BUILD=1; Vercel previews excluded)
// this THROWS, naming the variable; unset in development it is the local dev stack
// (http://localhost:8000); unset anywhere else it rewrites to the internal
// `/api/endpoint-unresolved/backend` 503 route — never loopback. The decision
// lives in config/backend-rewrite.mjs, and mirrors the runtime rule in
// src/lib/errors/endpoint-unresolved.ts. BACKEND_URL must be present at BUILD
// time (this table is baked into the build) AND at runtime (the
// src/app/api/v1 route handlers read it per request).
const BACKEND = resolveUpstream('backend');

// qontinui-coord URL — separate axum service (default port 9870). The
// browser proxies REST through Next.js to avoid CORS. The browser opens
// NO socket to coord: coord's `/ws` is authenticated and the browser holds
// no coord credential, so live events ride the web backend's bridges
// (`/api/v1/operations/{device-status,ci-status,coord-events}/ws`), which
// mint the coord service token server-side.
//
// Same rule as the backend (config/backend-rewrite.mjs): COORD_URL, the
// dev-stack default (http://localhost:9870) only in development, a thrown
// config error on a production deploy build, the internal 503 route otherwise
// (including Vercel previews).
const COORD = resolveUpstream('coord');

// The client beacon's in-house ingest (src/lib/telemetry), on this site's own
// origin. Its upstream has a variable of its own, TELEMETRY_INGEST_UPSTREAM,
// because the beacon reports a wrong BACKEND_URL and must not go down with it.
// Optional: unset on a deploy build it warns, and the site sends no in-house
// telemetry. Set, page loads report themselves, so the privacy notice has to say
// so first. Outside tests, this is the one place in the frontend that spells the
// path by hand; client code is told it through `env` below
// (src/lib/telemetry/inhouse-target.ts).
const TELEMETRY = resolveUpstream('telemetry');
const TELEMETRY_INGEST_PATH = '/api/v1/client-telemetry/events';

// Composed cloud build. `@qontinui/cloud-control` is an OPTIONAL sibling
// package that side-effect-registers the cloud services/components into
// `src/lib/extension-slots.ts`. It is linked into node_modules by
// `npm run cloud:install` (scripts/cloud-control-overlay.mjs), and the
// presence of that one path is the single switch between the OSS-only build
// shape and the composed cloud one. Full contract:
// docs/composed-cloud-build.md.
const CLOUD_CONTROL_PKG = '@qontinui/cloud-control';
const cloudControlPresent = fs.existsSync(
  path.resolve(__dirname, 'node_modules/@qontinui/cloud-control/package.json')
);

// `@cloud/*` — the build-time route alias. Every mounted cloud route is a
// two-line `page.tsx` under `src/app/` that re-exports through this prefix,
// so which module a cloud path renders is decided by webpack resolution at
// build time rather than by a runtime registry lookup. That is what keeps
// SSR, per-route `metadata` and server components available to cloud routes;
// a registry read forfeits all three because the registry only ever exists
// behind a client boundary. See docs/composed-cloud-build.md.
//
// Deliberately NOT in tsconfig.json `paths`. Next feeds those into webpack as
// `JsConfigPathsPlugin`, which taps `described-resolve`; webpack's own
// `resolve.alias` is an `AliasPlugin` on `raw-resolve`, and enhanced-resolve
// runs `described-resolve` strictly BEFORE `raw-resolve`. So a `@cloud/*`
// entry in tsconfig.json wins over the mapping below on pipeline ordering —
// not on plugin registration order — and silently resolves every composed
// build back to the OSS stubs. `tsc` gets its own mapping from
// `tsconfig.typecheck.json`, which Next never reads, and
// `cloud-route-shims.test.ts` asserts the entry never reappears.
const CLOUD_ALIAS_TARGET = path.resolve(
  __dirname,
  cloudControlPresent
    ? 'node_modules/@qontinui/cloud-control/frontend/src'
    : 'src/cloud-absent'
);

// Captured-frame hygiene: NEXT_PUBLIC_HIDE_DEV_OVERLAYS=1 turns off the
// `next dev` indicator (and query-provider.tsx drops the React Query Devtools
// toggle on the same flag). The CI style gate sets it so its snapshot-and-frame
// pairs show the app, not dev-only chrome that the analyzer reports as layout
// occlusions. Unset, dev keeps both overlays; a production build has neither.
const hideDevOverlays = process.env.NEXT_PUBLIC_HIDE_DEV_OVERLAYS === '1';

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  ...(hideDevOverlays ? { devIndicators: false } : {}),
  // `next dev` refuses hot reload and error-overlay requests from a page opened
  // at any host but localhost and those named here.
  allowedDevOrigins: ['127.0.0.1'],
  // Inlined into the client bundle, and it wins over the same name in the
  // build's environment: a page is told the path exactly when this build's
  // rewrite below has somewhere to send it.
  env: {
    NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH:
      TELEMETRY.kind === 'url' ? TELEMETRY_INGEST_PATH : '',
  },
  // `ioredis` powers the UI Bridge cross-instance relay bus (relay.ts passes
  // its static `import IORedis from "ioredis"` to the SDK's
  // `createRedisRelayBus` as `Redis`) and the relay rate limiter
  // (app/api/ui-bridge/[...path]/_rate-limit.ts). It stays EXTERNAL: required
  // from node_modules at runtime rather than bundled, and @vercel/nft traces
  // it — with its transitive deps — from those two static imports. This entry
  // was never what fixed the bus: the bus died because webpack bundled the
  // SDK's OWN variable-specifier `import('ioredis')` into an unresolvable
  // expression context, which the SDK (>= 0.74) no longer makes. Keeping it
  // external is unchanged because nothing says bundling ioredis is better.
  //
  // No `outputFileTracingIncludes` for ioredis: measured 2026-12-04, a build
  // without it already traces `node_modules/ioredis/built/index.js`,
  // `@ioredis/commands/built/*` and the rest of ioredis's deps into
  // `.next/server/app/api/ui-bridge/[...path]/route.js.nft.json`.
  serverExternalPackages: ['ioredis'],
  // Note: @qontinui/ui-bridge uses file: reference (junction on Windows).
  // Do NOT add to transpilePackages — SWC cannot follow Windows junctions.
  // The package dist is pre-compiled so transpilation is unnecessary.
  //
  // @qontinui/cloud-control is the opposite case and DOES belong here: it
  // ships raw .ts/.tsx with no build step, no emitted JavaScript and no
  // tsconfig of its own, because it is designed to compile INSIDE this app.
  // Compiling it in the host graph is also what makes its own `@/...`
  // imports (`@/lib/extension-slots`, `@/services/service-factory`) resolve —
  // that alias belongs to this app, not to the package. node_modules is
  // excluded from the SWC loader by default, so without this its sources
  // reach webpack untranspiled and the build dies on the first type
  // annotation. The junction caveat above does not bite: webpack's resolver
  // and Next's transpilePackages lookup both canonicalise the link to the
  // same real path, so the package's files land inside the loader's
  // `include` (verified by a composed `next build` on Windows).
  //
  // Empty in OSS-only builds, where the alias in `webpack()` below stands the
  // package down to a no-op instead.
  transpilePackages: cloudControlPresent ? [CLOUD_CONTROL_PKG] : [],
  webpack: (config, { dev }) => {
    // OSS-only build: no cloud-control overlay installed, so resolve the
    // package specifier to a local module that registers nothing. This is
    // what lets `src/components/cloud-extensions-boot.tsx` carry a plain
    // static `import "@qontinui/cloud-control"` in BOTH build shapes. The
    // loader it replaced used `import(/* webpackIgnore: true */ …)` to dodge
    // exactly this resolution — which is why it could never load the package
    // at all, and why its `.catch(() => {})` kept that silent.
    if (!cloudControlPresent) {
      config.resolve.alias[CLOUD_CONTROL_PKG] = path.resolve(
        __dirname,
        'src/cloud-absent/index.ts'
      );
    }

    // The route alias, on BOTH arms — present, it points into the linked
    // package's sources; absent, at the `cloud-absent/` mirror whose modules
    // call `notFound()` (or, for the two paths OSS already served, keep the
    // redirect they had). One entry, no runtime branch, and a cloud route
    // that gains no host `page.tsx` is caught by
    // `src/cloud-absent/cloud-route-shims.test.ts` rather than 404ing in
    // production.
    config.resolve.alias['@cloud'] = CLOUD_ALIAS_TARGET;

    // Only alias @qontinui/schemas when the local package exists (dev environment).
    // In CI/Vercel builds, the parent directory is not available. All schemas
    // imports are type-only (erased by SWC) so the alias is not needed in production.
    const schemasPath = path.resolve(__dirname, '../../qontinui-schemas/generated/typescript');
    if (fs.existsSync(schemasPath)) {
      config.resolve.alias['@qontinui/schemas'] = schemasPath;
    }

    // Ensure imports from linked packages outside the project tree (e.g.
    // ../../qontinui-workflow-ui/dist) can resolve their peer dependencies
    // from the frontend's own node_modules.
    config.resolve.modules = [
      path.resolve(__dirname, 'node_modules'),
      ...(config.resolve.modules || ['node_modules']),
    ];

    // Prevent duplicate library instances from symlinked packages
    // Note: React/react-dom aliases removed — they conflict with Next.js SSR runtime
    // which uses its own bundled React. Instead, delete react from symlinked packages'
    // node_modules so they resolve to the host app's copy naturally.
    config.resolve.alias['@xyflow/react'] = path.resolve(__dirname, 'node_modules/@xyflow/react');
    config.resolve.alias['@xyflow/system'] = path.resolve(__dirname, 'node_modules/@xyflow/system');

    // In dev mode, ignore noisy directories to prevent spurious HMR recompilations
    if (dev) {
      config.watchOptions = {
        ...config.watchOptions,
        ignored: [
          '**/node_modules',
          '**/.git',
          '**/test-results',
          '**/playwright-report',
          path.resolve(__dirname, '../../.dev-logs'),
        ],
        // Increase poll interval to reduce file system load on Windows
        poll: false,
        aggregateTimeout: 500,
      };
    }

    return config;
  },
  // Prevent Next.js from stripping trailing slashes on API routes
  // FastAPI requires trailing slashes on some endpoints
  skipTrailingSlashRedirect: true,
  async redirects() {
    return [
      // app.qontinui.io is NOT a separate app surface — qontinui.io is
      // canonical. 308-redirect the whole host to it. Keeping app.* as a
      // live login surface would require a parallel Cognito callback /
      // backend TrustedHost / CORS allow-list that silently drifts out of
      // sync (it already did: redirect_mismatch + a blank /operations). A
      // single canonical surface + a redirect is the drift-proof end state.
      // `has: host` scopes this to app.qontinui.io only; qontinui.io is
      // untouched (same deployment serves both domains).
      {
        source: '/:path*',
        has: [{ type: 'host', value: 'app.qontinui.io' }],
        destination: 'https://qontinui.io/:path*',
        permanent: true,
      },
      // The documentation pages described the earlier GUI automation product and
      // were removed on 2026-12-27 (operator). Old links and search results
      // land on the home page. Not permanent, so the address can be used again.
      {
        source: '/docs/:path*',
        destination: '/',
        permanent: false,
      },
      // Phase 4B: /runners/fleet was folded into /runners (single page,
      // tabbed Online + Sessions + Auth Tokens).
      {
        source: '/runners/fleet',
        destination: '/runners',
        permanent: true,
      },
      // Phase 4B: /dev-dashboard was renamed to /operations (first-class
      // user-facing fleet view).
      {
        source: '/dev-dashboard',
        destination: '/operations',
        permanent: true,
      },
      // Plan `2026-08-20-fleet-served-agent-skills.md` Phase 3:
      // `/settings/agent-commands` was an ACCOUNT-only editor over a corpus
      // that now has a fleet layer as well, and the operator console owns both.
      // Retired in the same change that added `/admin/coord/agent-commands` —
      // two editors over one corpus is how the two diverge. The old feature dir
      // is deleted, so this is the only thing mounted at the old path.
      {
        source: '/settings/agent-commands',
        destination: '/admin/coord/agent-commands',
        permanent: true,
      },
      // Plan 2026-08-25-coord-console-intent-and-devops-sections Phase 4:
      // /admin/coord/fleet became /admin/coord/pipeline. The tab has been
      // labelled "Pipeline" since the 2026-07-14 redesign, and after that
      // phase "fleet" means Dev Ops — two meanings for one word in one
      // console is the predictability cost the console style guide exists to
      // prevent. Bookmarks and older Spec-CI targets land on the new path.
      {
        source: '/admin/coord/fleet',
        destination: '/admin/coord/pipeline',
        permanent: true,
      },
      // Plan 2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work
      // D7: the raw `coord.alerts` list is agents' work, so its operator page
      // is deleted. The operator's rollup of it — which open conditions no
      // agent is handling, what is waiting on him, which settings are in
      // effect — is the Conditions panel on the Dev Ops overview, which is
      // where bookmarks and older links now land. The read API
      // (`/api/v1/operations/alerts`) stays for its agent and banner consumers.
      {
        source: '/admin/coord/alerts',
        destination: '/admin/coord/devops',
        permanent: true,
      },
      // Plan 2026-09-28-machine-maintenance-pause-ci-and-drain-in-one-place
      // Phase 7: "Runner Drain" became "Maintenance" — one page that pauses a
      // machine's agent work AND its CI (the old drain never stopped GitHub
      // routing jobs by label). The page is keyed on `?machine=` (a device id,
      // or `ci:<host>`), so the old `?device=<id>` deep link is carried over
      // as `?machine=<id>` by the first entry; Next appends the original query
      // too, and the page ignores the leftover `device`. Order matters: the
      // query-matching entry must come before the bare one.
      {
        source: '/admin/coord/runners',
        has: [{ type: 'query', key: 'device', value: '(?<device>.+)' }],
        destination: '/admin/coord/machine-maintenance?machine=:device',
        permanent: true,
      },
      {
        source: '/admin/coord/runners',
        destination: '/admin/coord/machine-maintenance',
        permanent: true,
      },
      // Plan 2026-12-29-testing-page-panels-show-what-their-labels-say: the
      // QA dashboard was a second copy of /testing, and the coverage pages
      // showed the share of runs that ended well under the name of coverage.
      // Each old address leads to the page that has its content now; Next
      // keeps the query, so `?project=` arrives. The comparison read
      // `project_id`, which its first entry turns into `project`; it must come
      // before the bare one.
      {
        source: '/qa-dashboard/compare',
        has: [{ type: 'query', key: 'project_id', value: '(?<project>.+)' }],
        destination: '/testing/compare?project=:project',
        permanent: true,
      },
      {
        source: '/qa-dashboard/compare',
        destination: '/testing/compare',
        permanent: true,
      },
      {
        source: '/qa-dashboard/runs/:id',
        destination: '/testing/runs/:id',
        permanent: true,
      },
      {
        source: '/qa-dashboard/runs',
        destination: '/testing/runs',
        permanent: true,
      },
      {
        source: '/qa-dashboard/deficiencies',
        destination: '/testing/deficiencies',
        permanent: true,
      },
      {
        source: '/qa-dashboard/coverage',
        destination: '/testing',
        permanent: true,
      },
      {
        source: '/qa-dashboard',
        destination: '/testing',
        permanent: true,
      },
      {
        source: '/projects/:projectId/testing/coverage',
        destination: '/projects/:projectId/testing',
        permanent: true,
      },
      // Plan 2026-08-26-sessions-console-consolidation Phase 3: the six
      // session surfaces collapse onto `/sessions`. These four 308s are the
      // ONLY compatibility this phase ships — the retired pages are deleted,
      // not shimmed (`operating-rules` delete-over-deprecate).
      //
      // ⚠️ None of them may match `/sessions/repository*`. `redirects()` is
      // matched BEFORE the filesystem (see the `/admin` note below, which is
      // that failure already shipped once), and `/sessions/repository` +
      // `/sessions/repository/[id]` are the permanent transcript corpus —
      // a live surface, kept and linked, not consolidated away. Every source
      // here is rooted at `/admin/agent-sessions` or `/environments/sessions`,
      // so none of them can reach it. `sessions-routes.test.tsx` scans this
      // block and fails on any source that could.
      //
      // `?live=true` was the old dashboard's only spelling of that filter
      // (`AgentSessionsDashboard.tsx` set it verbatim), so it maps onto the
      // console's `?status=live` tab. Next passes every OTHER query param
      // through untouched, which is how `?user_id=` and `?since=` survive.
      {
        source: '/admin/agent-sessions',
        has: [{ type: 'query', key: 'live', value: 'true' }],
        destination: '/sessions?status=live',
        permanent: true,
      },
      {
        source: '/admin/agent-sessions',
        destination: '/sessions',
        permanent: true,
      },
      // Closes the 404 that ships on main today:
      // `/admin/coord/agents/[agent_id]` rendered a "Session" button to
      // `/admin/agent-sessions/{id}`, a route that never existed.
      {
        source: '/admin/agent-sessions/:id',
        destination: '/sessions/:id',
        permanent: true,
      },
      // `?device=` is preserved VERBATIM — `environments/machines/page.tsx`
      // builds exactly this deep link and `/sessions` reads the same spelling.
      {
        source: '/environments/sessions',
        destination: '/sessions',
        permanent: true,
      },
      {
        source: '/environments/sessions/:key',
        destination: '/sessions/:key',
        permanent: true,
      },
      // NOTE: `/admin` -> `/admin/architecture` used to live here. A
      // `redirects()` entry is matched before the filesystem, so it shadowed
      // any page mounted at `/admin` — including cloud-control's admin
      // dashboard, which the extension surface had been registering (into a
      // registry nothing read) since it existed. The redirect moved into
      // `src/cloud-absent/routes/admin/page.tsx`, so OSS-only builds still
      // land on `/admin/architecture` (same destination, same 307) while the
      // composed build renders the cloud page. See
      // docs/composed-cloud-build.md.
    ]
  },
  // `next dev` would otherwise write an untracked AGENTS.md here, leaving every
  // checkout that runs it dirty. A `next build` that an agent runs would fail
  // once, with an upgrade prompt, when this Next version has a known advisory.
  // Upgrades of this app go through a plan and the npm audit gate.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
    // Next.js cuts a longer /api request body to 10 MB by default, without an
    // error. See config/proxy-body-limit.mjs.
    proxyClientMaxBodySize: PROXY_MAX_BODY_BYTES,
  },
  typescript: {
    // Warning: This allows production builds to successfully complete even if
    // your project has type errors.
    ignoreBuildErrors: true,
  },
  async headers() {
    return [
      {
        // Every page sends only its origin as the referrer (plan
        // 2026-12-07-google-analytics-runs-on-token-bearing-qontinui-io-pages,
        // D6), so a page opened from /login?next=…token… never hands the token
        // on in document.referrer, same-origin or cross-origin.
        source: '/:path*',
        headers: [{ key: 'Referrer-Policy', value: 'strict-origin' }],
      },
      {
        // Monaco, served from this origin (scripts/copy-monaco.mjs). The path
        // carries the version, so a file never changes under its URL.
        source: '/monaco/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      {
        // API routes proxy to the backend which has its own CORS middleware.
        // These headers cover preflight for the Next.js proxy layer itself.
        source: '/api/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Access-Control-Allow-Methods', value: 'GET,OPTIONS,PATCH,DELETE,POST,PUT' },
          { key: 'Access-Control-Allow-Headers', value: 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization' },
        ],
      },
      {
        // UI Bridge SDK endpoints - allow external client access (runner, dev tools).
        // No credentials needed - these are tool-to-tool calls, not browser sessions.
        source: '/__ui-bridge__/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Access-Control-Allow-Methods', value: 'GET,OPTIONS,PATCH,DELETE,POST,PUT' },
          { key: 'Access-Control-Allow-Headers', value: 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization' },
        ],
      },
      {
        // Image-slot files (plan 2026-10-13-image-generation-and-visual-
        // judgment, Phase 14): the pages load them through <picture>/<img>,
        // where a document CSP does not apply, so this changes nothing there.
        // It matters when a published SVG is opened DIRECTLY as a same-origin
        // document: no script runs, and the document is sandboxed. The SVGs
        // are also checked against the SVG allowlist in CI
        // (src/lib/image-slots/inventory.ci.test.tsx).
        source: '/image-slots/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: "script-src 'none'; sandbox" },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
        ],
      },
      {
        // Service worker must never be cached by the browser or any
        // intermediate proxy — otherwise users get stuck on an old SW for
        // up to 24h after a deploy. The SW itself controls cache lifetime
        // for all other static assets via the build-id token in CACHE_NAME.
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Pragma', value: 'no-cache' },
          { key: 'Expires', value: '0' },
        ],
      },
    ]
  },
  async rewrites() {
    return {
      // beforeFiles rewrites are checked before pages/public files
      // allowing them to override page routes
      beforeFiles: [
        // Ahead of the `/api/:path*` fallback, which goes to the backend.
        {
          source: TELEMETRY_INGEST_PATH,
          destination: rewriteDestination(TELEMETRY, TELEMETRY_INGEST_PATH),
        },
        // UI Bridge SDK endpoint rewrite - allows external clients to access at /__ui-bridge__
        {
          source: '/__ui-bridge__/:path*',
          destination: '/api/ui-bridge/:path*',
        },
        // VGA canonical JSON export — UI and external tools fetch
        // `/api/vga/state/<uuid>.json` and round-trip via the import
        // endpoint. Next.js App Router doesn't support `.json` as part
        // of a dynamic segment, so we rewrite to a plain subroute.
        {
          source: '/api/vga/state/:id.json',
          destination: '/api/vga/state/:id/export',
        },
        // UI Bridge control endpoint rewrite for build pages.
        // The runner constructs health-check/snapshot URLs by appending /control/:path
        // to the page URL (e.g., /build/page-sweep/control/snapshot). Rewrite these
        // to the actual UI Bridge API routes.
        {
          source: '/build/:page/control/:path*',
          destination: '/api/ui-bridge/control/:path*',
        },
      ],
      // afterFiles rewrites are checked after pages/public files
      // but before dynamic routes - this is the default behavior
      afterFiles: [
        // qontinui-coord proxy. Browser hits /coord-api/<path>, Next.js
        // forwards server-side to ${COORD_URL}/coord/<path>. Avoids
        // browser CORS without requiring CORS headers on the coord
        // service.
        {
          source: '/coord-api/:path*',
          destination: rewriteDestination(COORD, '/coord/:path*'),
        },
        // Exclude paths that have custom API route handlers
        // These routes read cookies and forward to backend with Bearer token
        {
          source: '/api/v1/users/me/automation-streaming/:path*',
          destination: '/api/v1/users/me/automation-streaming/:path*',
          has: [{ type: 'header', key: 'x-skip-rewrite' }], // Never matches, effectively skips
        },
      ],
      // fallback rewrites are checked after both pages/public files
      // and dynamic routes
      fallback: [
        // Exclude paths that have custom API route handlers requiring cookie auth
        // These routes read HttpOnly cookies and forward to backend with Bearer token
        // Without exclusion, the fallback rewrite would proxy without auth headers
        {
          source: '/api/v1/ai-tasks',
          destination: '/api/v1/ai-tasks', // No rewrite - use API route handler
        },
        {
          source: '/api/v1/ai-tasks/:path*',
          destination: '/api/v1/ai-tasks/:path*', // No rewrite - use API route handlers
        },
        {
          source: '/api/:path*',
          // Proxy to the backend, or the internal 503 route when unresolved.
          destination: rewriteDestination(BACKEND, '/api/:path*'),
        },
      ],
    }
  },
}

export default withBundleAnalyzer(nextConfig);
