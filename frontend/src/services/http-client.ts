import { TokenManager } from "./auth/token-manager";
import {
  TokenRefreshService,
  type RefreshOutcome,
} from "./auth/token-refresh-service";
import { ApiConfig } from "./api-config";
import { csrfService } from "./csrf-service";
import { RetryStrategy } from "./retry-strategy";
import { createLogger } from "@/lib/logger";
import { isAbortOrTimeout, timeoutAbortReason } from "@/lib/abort-reasons";

const log = createLogger("HttpClient");

/**
 * The dashboard tenant-switcher selection, persisted by `tenant-context.tsx`.
 * Read here directly (not via React context — `HttpClient` is a plain class)
 * to attach the `X-Qontinui-Active-Tenant` header to coord-proxy calls so the
 * operator's coord context re-scopes to the chosen tenant. The key MUST match
 * `tenant-context.tsx`'s `STORAGE_KEY`. Exported for readers that must key a
 * cache on the selection a request carries (the presentation scope loader).
 */
export const ACTIVE_TENANT_STORAGE_KEY = "qontinui.active_tenant_id";

/**
 * URL prefixes whose backend handlers proxy to coord with the operator's
 * active-tenant override honored. The header is attached only to these calls so
 * we never leak the tenant selection onto unrelated requests. (`/constraints/`
 * is deliberately excluded — it proxies to the local runner, not coord, and is
 * not tenant-scoped.)
 *
 * NOTE: the agent-sessions panel mounts under `/api/v1/admin/agent-sessions`
 * (the router's `/admin` prefix), not `/api/v1/agent-sessions`.
 *
 * This list is GUARDED. `backend/tests/test_active_tenant_prefix_drift_guard.py`
 * walks the backend's live route table, traces which routes resolve the
 * caller's tenant (its docstring says what the trace follows and how its gap
 * is bounded), and fails unless an entry here covers each one (same
 * `includes` rule as `isActiveTenantScopedUrl`) or the test's `_EXCLUSIONS`
 * names it with a reason. So a new traced tenant-resolving family fails CI
 * instead of silently serving the home project. Add the NARROWEST covering
 * prefix — a family's
 * whole mount can pull the header onto header-free siblings (`/api/v1/devices`
 * would cover device CRUD).
 *
 * Exclusion rule: a route that reads this header WITHOUT coord's membership
 * check (class c — e.g. `devenv.py` `_best_effort_tenant_id`, which writes the
 * raw value onto an audit row) never gets a prefix here; sending it would turn
 * an unvalidated client value into a trusted one. It goes in `_EXCLUSIONS`.
 * The guard enforces this for covered routes: every raw header read on one
 * must sit in a module that forwards the header to coord or validates it
 * against the caller's coord memberships (the test's `_FORWARDED_TO_COORD` /
 * `_VALIDATED_LOCALLY`). WebSocket routes cannot carry the header at all and
 * are checked separately (they read the selection from a query param).
 */
const ACTIVE_TENANT_URL_PREFIXES = [
  "/api/v1/operations/",
  "/api/v1/admin-dev/",
  "/api/v1/admin/agent-sessions",
  // The session-census proxy beside it: forwards the header to coord, which
  // checks the caller's membership.
  "/api/v1/admin/sessions/census",
  // Helper-task portal proxy — coord-scoped; honoring the override lets a
  // caller who is a coord member of another tenant point the portal at it.
  "/api/v1/helper-tasks",
  // Device pair-code mint — the code's tenant is burned server-side from
  // the operator's coord identity, which honors this override (membership-
  // gated coord-side). Forwarding it lets a multi-tenant operator pair a
  // device to the tenant they've switched to, not just their home tenant.
  "/api/v1/devices/pair-codes",
  // Agent-registry prefs — coord-scoped; the backend forwards the override
  // so a multi-tenant operator edits agent prefs in the tenant they've
  // switched to (membership-validated coord-side), matching /operations/*.
  "/api/v1/agent-registry",
  // Spawn launch settings (model + effort per spawn type) — coord-scoped; the
  // backend forwards the override so the operator edits the settings of the
  // tenant they switched to (membership-validated coord-side). Plan
  // `2026-11-15-operator-sets-spawn-model-and-effort-per-spawn-type` Phase 5.
  "/api/v1/spawn-launch-settings",
  // Project Overview — the ONE thing that scopes it. Every `overview.*` row
  // is keyed on the active coord tenant, which the backend resolves from this
  // header alone (`get_overview_tenant_id` /
  // `require_coord_tenant_admin_target`). Without the header those
  // dependencies fall through to the operator's HOME tenant, so a
  // multi-tenant operator who switched project would READ their home
  // project's estimate under another project's name and WRITE their edits
  // into it. Plan `2026-09-19-project-overview-for-business-leaders`,
  // design decision 2.
  "/api/v1/overview/",
  // Runner targeting (plan 2026-09-20-runner-selector-drives-a-transport-not-
  // a-target, Phase 3). Each forwards to coord's device resolver AS the
  // caller, and coord scopes the candidate devices to the ACTIVE tenant — so
  // without the header a multi-tenant operator is resolved against their home
  // tenant's devices.
  "/api/v1/devices/resolve",
  "/api/v1/dispatch/fresh-host",
  // Regression Tests (condition groups) — `backend/app/api/v1/endpoints/
  // conditions.py` proxies every route to coord behind `Depends(get_tenant_id)`,
  // and coord membership-checks the override (a non-member selection keeps the
  // home tenant). Without it the page reads and writes the operator's home
  // project whichever project is selected. Plan
  // 2026-09-17-regression-tests-target-the-selected-project, Phase 1.
  "/api/v1/conditions/",
  // The families below were found by that plan's Phase 3 drift guard: each
  // resolved the caller's tenant with no prefix covering it.
  //
  // Prompt-injection audit log — `prompt_injections.py` forwards the header
  // to coord itself. Mounted at `/admin`, so the agent-sessions entry above
  // does not cover it.
  "/api/v1/admin/prompt-injections",
  // Digital twin — coord proxies behind `get_tenant_id` /
  // `capture_caller_bearer`; coord membership-checks the override.
  "/api/v1/digital-twin/",
  // Memory store — the operator arm of `get_memory_tenant` scopes records by
  // the tenant `get_coord_identity` resolves (device/service tokens carry
  // their own tenant claim and are unaffected). No dashboard page calls it
  // today — the coord memory page reads `/api/v1/operations/memory/list` —
  // so this entry is for future callers, which then scope correctly.
  "/api/v1/memory/",
  // Content-addressed image store — the same `get_memory_tenant` operator
  // arm: every `web.image_assets` / `web.image_slot_candidates` row and every
  // object key is scoped by the tenant `get_coord_identity` resolves, so
  // without the header a multi-tenant operator would read (and upload into)
  // the home project's images under another project's name. Its first
  // dashboard caller is the taste inbox (plan
  // 2026-10-13-image-generation-and-visual-judgment, Phases 13 and 23).
  "/api/v1/image-assets",
  // The taste inbox — the same `get_memory_tenant` operator arm for the queue
  // read and the pair push, and `require_coord_tenant_admin_target` for label
  // writes: every `web.taste_pairs` row is the selected project's, so without
  // the header a multi-tenant operator would label (and read) the home
  // project's queue under another project's name. Plan
  // 2026-10-13-image-generation-and-visual-judgment, Phase 23.
  "/api/v1/taste/",
  // The design reference library — `get_memory_tenant`'s operator arm for
  // every read and write, and `require_coord_tenant_admin_target` for
  // principle approval: every `design_refs.*` row is the selected project's,
  // so without the header a multi-tenant operator would review (and confirm)
  // the home project's corpus under another project's name. Plan
  // 2026-11-13-design-reference-library-stores-described-web-examples-for-any-project-to-query.
  "/api/v1/design-refs/",
  // Plan library — the coord work-unit overlay resolves through
  // `_soft_tenant_id` and forwards the header, so without it the overlay is
  // the home project's while the page claims the selected one.
  "/api/v1/plan-library",
  // Session repository — `get_tenant_id` / `require_coord_tenant_admin`
  // coord proxies; relaunch lands in the tenant the operator selected.
  "/api/v1/session-repository",
  // Test-host designations — the PUT and DELETE proxy to coord's
  // `/coord/trees/test-targets` writer behind `get_tenant_id`, and coord
  // refuses a device the selected project has no `coord.tenant_devices`
  // binding for (surfaced as a 409 naming the project). So the designation
  // lands in the project the operator selected, or is refused — never
  // stamped into a project whose runner poll cannot see it. The GET list is
  // device-owner scoped and ignores the header. Plan
  // 2026-09-30-test-host-designation-put-stamps-a-tenant-the-device-is-not-bound-to.
  "/api/v1/fleet/test-targets",
  // Build records — `get_tenant_id` / `require_coord_tenant_admin_target`
  // coord proxies, plus the publish step that freezes a snapshot owned by the
  // selected tenant. Does NOT match the unauthenticated
  // `/api/v1/public/build-records/…`, which resolves no tenant. Plan
  // 2026-10-09-factory-built-product-portfolio-and-launch-kit, Phase 1.
  "/api/v1/build-records/",
  // Overlord operator labels — `require_coord_tenant_admin` gates the write, so
  // admin is checked in the SELECTED project, not the home one. Plan
  // 2026-10-01-overlord-session-supervisor-classifies-stops-and-absorbs-
  // avoidable-escalations, Phase 2b.
  "/api/v1/admin/coord/overlord/",
  // The presentation scope — `web.presentation_scopes` rows are keyed on the
  // tenant `_effective_tenant_id` resolves from this header (membership-
  // validated), and the write is `require_coord_tenant_admin_target`. Without
  // it a multi-tenant operator presenting another project would redact by the
  // HOME project's first-party owners and confidential terms. Plan
  // 2026-10-23-console-presentation-spaces, Phase 1.
  "/api/v1/presentation/",
  // The CI-node switch (`/api/v1/devenv/machines/{id}/ci-node`) reads the
  // machine's dispatch role, which decides whether it may run CI (plan
  // 2026-10-02-fleet-machine-roles-workhorse-bench-ci-node, D8):
  // `operations.read_ci_lane_closed_by_role` forwards the header to coord's
  // `/coord/fleet/dispatch-roles`, which re-scopes an operator to it only on
  // membership. Without it a multi-tenant operator's role read is the HOME
  // project's roster, where the machine may be absent. The other machine
  // routes are owner-scoped web-DB rows that ignore the header. The entry
  // cannot be narrower: the drift guard requires every entry to be a
  // `/api/v1/` prefix, and the route's id sits before `/ci-node`.
  "/api/v1/devenv/machines/",
];

/**
 * The active-tenant selection exactly as a request built now would carry it in
 * `X-Qontinui-Active-Tenant` (or `null`: none, no `window`, or unreadable
 * storage — the backend then resolves the caller's home tenant).
 */
export function readActiveTenantId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(ACTIVE_TENANT_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * The header the active-project selection travels in, on the URLs
 * `isActiveTenantScopedUrl` covers.
 */
export const ACTIVE_TENANT_HEADER = "X-Qontinui-Active-Tenant";

/**
 * Request options that PIN the project a request is sent in, across every
 * attempt the client makes of it.
 *
 * The client builds headers afresh on each attempt — the first, each retry of
 * a retryable status, the replay after a token refresh — and reads the stored
 * selection each time, so a request re-issued after another tab switched
 * project goes to the NEW project. A caller that has to know which project
 * answered (a stamp it will act on) or where a write landed pins it here:
 *
 * - a project id → sent as {@link ACTIVE_TENANT_HEADER} on every attempt (the
 *   client keeps a caller-set header and never overwrites it);
 * - `null` (none selected: the backend serves the home project) → there is no
 *   header to pin, so the request is not retried (`maxRetries: 0`). The replay
 *   after a token refresh is not charged to that budget and still re-reads the
 *   selection — the one attempt this cannot pin, so a `null`-pinned answer can
 *   still come from whatever project is stored by then.
 */
export function pinActiveTenant(
  tenant: string | null
): Pick<HttpOptions, "headers" | "maxRetries"> {
  return tenant === null
    ? { maxRetries: 0 }
    : { headers: { [ACTIVE_TENANT_HEADER]: tenant } };
}

/**
 * Request options that send a request in the SELECTED project, for a route
 * {@link ACTIVE_TENANT_URL_PREFIXES} cannot name: its match is a substring, so
 * a route told from its siblings only by the segment after an id
 * (`/devices/{id}/dispatch`) would put the header on all of them. No options
 * when nothing is selected: the backend then uses the home project.
 */
export function inActiveTenant(): Pick<HttpOptions, "headers" | "maxRetries"> {
  const tenant = readActiveTenantId();
  return tenant ? pinActiveTenant(tenant) : {};
}

/**
 * Which project to send a request in, pinned for every attempt — see
 * {@link pinActiveTenant}. Omitted, the request goes in whatever project is
 * stored when each attempt is made, which is right for an ordinary read and
 * wrong for a read or write a caller will attribute to a specific project.
 */
export interface TenantPin {
  tenant: string | null;
}

/**
 * A {@link TenantPin} that NAMES a project — the only kind that holds a
 * request to one. A `null` tenant does not: there is no header to set for it,
 * so the client fills in the project stored when each attempt is made (another
 * tab's, once it has switched), and `pinActiveTenant(null)` also gives up the
 * request's retries. A caller that must keep a request in its page's project
 * pins with one of these, and refuses at call time while it has none.
 */
export type ProjectPin = TenantPin & { tenant: string };

/**
 * The request options that send a request in `pin`'s project on every
 * attempt ({@link pinActiveTenant}), or none when there is no pin.
 */
export function pinned(
  pin: TenantPin | undefined
): Pick<HttpOptions, "headers" | "maxRetries"> {
  return pin ? pinActiveTenant(pin.tenant) : {};
}

function isActiveTenantScopedUrl(url: string): boolean {
  return ACTIVE_TENANT_URL_PREFIXES.some((prefix) => url.includes(prefix));
}

export interface HttpOptions extends RequestInit {
  skipAuth?: boolean;
  /**
   * Retry budget for THIS request only (default 3). The first request is
   * made before the retry chain is entered, and the chain runs the request
   * once more before its own attempt counter applies, so the default costs up
   * to 5 requests with 1s + 2s + 4s of backoff between them.
   *
   * A non-default value builds a private `RetryStrategy` for this call and
   * never touches the client's shared one — so `maxRetries: 0` on one call
   * cannot silently zero retries for every later caller of the singleton (it
   * used to). `0` means exactly one request (it used to cost two, because the
   * chain re-ran the request before checking its budget) and is stronger than
   * the method rule below: it also suppresses the 429 arm.
   */
  maxRetries?: number;
  /**
   * Per-request client-side timeout in milliseconds. Defaults to
   * `DEFAULT_REQUEST_TIMEOUT_MS` (60s) — covers typical reads + backend cold
   * starts. Long-running proxied operations (e.g. the audit wizard's
   * /pr-merge/onboarding/audit, whose backend timeout was bumped to 90s in
   * PR #569 to cover coord's 60s STARTER_PROFILE_WAIT) must pass a value
   * larger than the backend's own timeout, or the client AbortController will
   * fire first and surface the misleading "backend may be starting up"
   * message instead of the real backend error.
   */
  timeoutMs?: number;
  /**
   * The caller's claim that re-issuing this exact request (same URL, method
   * and body) changes nothing — e.g. a `POST /search` whose body is a query,
   * or a `PATCH` whose body is a full assignment rather than a delta.
   *
   * Retry is method-aware (RFC 9110 §9.2.2): `GET`/`HEAD`/`PUT`/`DELETE`/
   * `OPTIONS` retry a 429 and every 5xx; `POST`/`PATCH` retry a 429 only,
   * because a 5xx from a proxy in front of a slow backend (a `504` after the
   * backend already committed) says nothing about whether the side effect
   * happened, and re-issuing would duplicate it. `idempotent: true` widens
   * ONLY the 5xx arm and ONLY for `POST`/`PATCH`; it is a no-op on methods
   * that are already idempotent. `noRetryStatuses` still narrows it.
   *
   * A 5xx suppressed by the method rule is logged once at warn, so a
   * mis-classified endpoint is findable in the field.
   */
  idempotent?: boolean;
  /**
   * Response statuses this request must NOT retry. Always narrows: it wins
   * over both the method rule and `idempotent`, so `idempotent: true` with
   * `noRetryStatuses: [503]` means "retry every 5xx except 503".
   *
   * For a status that is a real transient fault, retrying is right. For one a
   * server returns *deliberately and persistently*, it is pure waste: the
   * caller pays `1 + maxRetries` requests and the full backoff wall clock to
   * arrive at the same answer, and any poller behind it stacks its own
   * interval on top of that chain.
   *
   * The live case is coord's `503 schema_migration_pending` (see the
   * `/admin/coord/notifications` surface): coord answers it for as long as a
   * table's alembic revision has not deployed, which is by design a window of
   * hours or days, not a blip. The other is a 429 that is a deliberate cap
   * rather than transient pressure — 429 otherwise retries for every method,
   * so `[429]` is how a caller makes it fail fast.
   *
   * Applied inside the retry chain as well as before it, so a chain entered
   * on a retryable status cannot go on to retry an opted-out one. Per-request
   * and threaded as an argument; default `[]`.
   */
  noRetryStatuses?: number[];
}

/**
 * Methods whose retry carries no duplication risk (RFC 9110 §9.2.2). Every
 * other method — in practice `POST` and `PATCH` — is treated as
 * non-idempotent unless the request says otherwise.
 */
const IDEMPOTENT_METHODS: ReadonlySet<string> = new Set([
  "GET",
  "HEAD",
  "PUT",
  "DELETE",
  "OPTIONS",
]);

/**
 * The single retry decision, as a pure function of the response status and
 * the request's own policy. Used by `HttpClient` both to decide whether to
 * enter the retry chain and, threaded into `RetryStrategy.executeWithRetry`,
 * on every later response inside it.
 *
 * - `noRetryStatuses` wins outright — an opted-out status never retries.
 * - `429` retries for every method: the server refused to process the request
 *   (RFC 6585 §4), so nothing can have been committed.
 * - A `5xx` retries only when re-issuing is safe: the method is idempotent by
 *   definition, or the caller declared the request `idempotent`.
 * - Nothing else retries.
 *
 * `method` is compared case-insensitively (`RequestInit.method` is), and an
 * empty/undefined method is `GET`, matching `fetch`'s own default.
 */
export function isRetryableStatus(args: {
  status: number;
  method: string;
  idempotent?: boolean;
  noRetryStatuses?: number[];
}): boolean {
  const { status, method, idempotent = false, noRetryStatuses } = args;
  if (noRetryStatuses?.includes(status)) return false;
  if (status === 429) return true;
  if (status >= 500) {
    return (
      idempotent || IDEMPOTENT_METHODS.has((method || "GET").toUpperCase())
    );
  }
  return false;
}

/**
 * What a request rejects with when it failed and the browser reports it is
 * offline. Exported so a caller deciding whether a write may have landed can
 * tell this apart from a fetch that failed for a reason nobody can name.
 */
export const NO_CONNECTION_MESSAGE =
  "No internet connection. Please check your network.";

/**
 * What a request rejects with when the client's own timeout fired. Exported so
 * a caller that must not invite a retry (a write whose outcome is open) can
 * word it differently.
 */
export const REQUEST_TIMEOUT_MESSAGE =
  "Request timeout - backend may be starting up. Please try again.";

/**
 * What reading an answer's body rejects with once the answer has arrived: the
 * body would not parse (an HTML page, an empty body on a 2xx) or broke off
 * mid-read. It is a `SyntaxError` so every caller that already names an
 * unparseable body by that type keeps doing so, and it keeps the reader's own
 * message. `answeredStatus` is the status that DID come back — distinct from a
 * `status` field on purpose, because a caller reads `status` as the failure's.
 *
 * Exported so a caller deciding whether a write may have landed can say that an
 * answer came back, rather than that none reached the browser.
 */
export class UnreadableAnswerError extends SyntaxError {
  readonly answeredStatus: number;

  constructor(answeredStatus: number, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "UnreadableAnswerError";
    this.answeredStatus = answeredStatus;
  }
}

/**
 * `response.json()`, with every failure after the answer arrived raised as an
 * {@link UnreadableAnswerError}. A caller's own abort is handed back as it came.
 */
export async function readAnswerJson<T>(response: Response): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch (err: unknown) {
    // A DOMException is not an `Error` in every runtime, so read the name.
    if ((err as { name?: unknown } | null)?.name === "AbortError") throw err;
    throw new UnreadableAnswerError(response.status, err);
  }
}

/**
 * Default client-side fetch timeout. Sized to cover a slow backend answer
 * plus normal request latency, but small enough that a
 * truly stuck request fails fast. Per-request `timeoutMs` overrides this.
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/**
 * Consecutive 401/403s on a request replayed with a FRESHLY refreshed bearer
 * before the session is declared dead.
 *
 * The replay returns straight to the caller, bypassing the auth-rejection
 * block, so without a bound a token the backend keeps rejecting leaves every
 * caller getting a bare 401 forever with no teardown and no recovery. Two lets
 * a single racing/late-propagating token through while still terminating.
 */
const MAX_POST_REFRESH_UNAUTHORIZED = 2;

export class HttpClient {
  private tokenManager: TokenManager;
  private retryStrategy: RetryStrategy;
  private refreshService: TokenRefreshService;
  private onSessionExpired?: () => void;
  // Set once an auth rejection (401/403 with no usable token) has been
  // surfaced as a session-expiry, so concurrent polling loops that all
  // 401/403 within the same tick fire the redirect exactly once instead
  // of a storm of session-expired events.
  private sessionExpiryHandled = false;
  // Consecutive 401/403s seen on a replay performed with a freshly refreshed
  // bearer. Reset by any replay that is not an auth rejection.
  private postRefreshUnauthorizedCount = 0;

  constructor(
    tokenManager: TokenManager,
    retryStrategy?: RetryStrategy,
    refreshService?: TokenRefreshService
  ) {
    this.tokenManager = tokenManager;
    this.retryStrategy = retryStrategy || new RetryStrategy();
    // Injected by the ServiceFactory so the reactive (401) and proactive
    // (pre-expiry timer) refresh paths share ONE single-flight mutex and one
    // set of tokens. The fallback keeps standalone construction working; it
    // behaves identically, just without cross-path de-duplication.
    this.refreshService =
      refreshService || new TokenRefreshService(tokenManager);
  }

  setSessionExpiredHandler(handler: () => void): void {
    this.onSessionExpired = handler;
  }

  /**
   * Whether there is evidence a session was ever established. The single
   * source of truth for "anonymous visitor vs expired session": a 401/403
   * is only session expiry if there was a session to expire.
   *
   * Three clauses, any one suffices:
   * - an access token is present (it may be expired — checked separately),
   * - a refresh token is present (it survives access-token expiry),
   * - the `is_authenticated` localStorage marker is set.
   *
   * The marker is load-bearing, not redundant with the token getters: both
   * the access AND refresh tokens live in tab-scoped `sessionStorage`, so
   * they are wiped on browser/tab close while the `is_authenticated` marker
   * (localStorage) survives a restart. Keying on tokens alone would
   * misclassify a genuinely-expired session as anonymous after a browser
   * restart on the cookie/non-remote path. The marker is the canonical
   * "a session existed" signal the rest of the auth stack already keys on.
   */
  private hadSession(): boolean {
    return (
      !!this.tokenManager.getAccessToken() ||
      !!this.tokenManager.getRefreshToken() ||
      this.tokenManager.isAuthenticated()
    );
  }

  /**
   * Decide whether a 401/403 represents a dead session (expired/absent
   * bearer) rather than a feature/permission denial on a still-valid token.
   *
   * The dashboard runs several independent polling loops (device-status,
   * CI-status, gates, merge-queue, co-pilot activity, …) that each swallow a
   * non-ok response and keep their `setInterval` running. When the Cognito
   * bearer expires, every one of those loops would otherwise 401/403 on every
   * tick forever — the retry-storm that floods Sentry with hundreds of
   * 401/403 events per session. Treating an auth-failed poll as session
   * expiry once routes the user to `/login`, which unmounts the dashboard and
   * stops ALL the loops centrally.
   *
   * Guard rails:
   * - Only fires when the locally-held access token is expired or missing, so
   *   a feature/permission 403 (or a 401 from a flaky proxied downstream)
   *   while the token is still valid is NOT mistaken for session expiry —
   *   that path is returned to the caller untouched, preserving the existing
   *   `strategy/mentions/unread` carve-out behavior.
   * - `skipAuth` requests are exempt (public endpoints).
   * - Never fires for anonymous visitors — no access/refresh token AND no
   *   `is_authenticated` marker = no session to expire. A 401/403 on a public
   *   page (e.g. `/login`, `/auth/callback`) is returned to the caller plainly.
   * - Fires at most once per HttpClient instance (`sessionExpiryHandled`).
   */
  private maybeHandleAuthRejection(
    status: number,
    skipAuth: boolean,
    /**
     * Skip the "is the locally-held token unusable" clause. Set only by the
     * post-refresh-replay backstop, where the bearer IS locally fresh (we just
     * minted it) yet the backend keeps rejecting it — so the usual predicate
     * would never fire and the caller would 401 forever.
     */
    tokenKnownRejected = false
  ): void {
    if (skipAuth) return;
    if (status !== 401 && status !== 403) return;
    if (this.sessionExpiryHandled) return;
    if (!this.hadSession()) return;

    const tokenUnusable =
      !this.tokenManager.getAccessToken() ||
      this.tokenManager.isAccessTokenExpired();
    if (!tokenUnusable && !tokenKnownRejected) return;

    this.sessionExpiryHandled = true;
    console.warn(
      `[HttpClient] ${status} with an expired/absent (or server-rejected) access ` +
        "token — treating as session expiry and halting (redirecting to re-auth) " +
        "rather than letting polling loops retry-storm."
    );
    this.tokenManager.clearTokens();
    if (this.onSessionExpired) {
      this.onSessionExpired();
    }
  }

  async fetch(url: string, options: HttpOptions = {}): Promise<Response> {
    const {
      skipAuth = false,
      maxRetries,
      timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
      noRetryStatuses,
      idempotent = false,
      ...fetchOptions
    } = options;

    // Normalize the method ONCE, here, and write it back so every consumer
    // below (the retry rule, the CSRF header check) sees the same canonical
    // spelling. `RequestInit.method` is case-insensitive; `fetch` defaults it
    // to GET.
    const method = (fetchOptions.method ?? "GET").toUpperCase();
    fetchOptions.method = method;

    // A per-request `maxRetries` gets a PRIVATE strategy, threaded down as an
    // argument like `noRetryStatuses`. The shared field is never reassigned
    // after construction — it used to be, and one `maxRetries: 0` caller then
    // zeroed retries for every later request on the singleton client.
    const retryStrategy =
      maxRetries === undefined
        ? this.retryStrategy
        : this.retryStrategy.withMaxRetries(maxRetries);

    const isRetryable = this.buildRetryPredicate(
      url,
      method,
      idempotent,
      noRetryStatuses
    );

    return this.executeRequestWithRetry(
      url,
      fetchOptions,
      skipAuth,
      timeoutMs,
      retryStrategy,
      isRetryable
    );
  }

  /**
   * One predicate per request, built from the request's own policy and used
   * both to decide whether to enter the retry chain and inside it. Wraps the
   * pure `isRetryableStatus` with the once-per-request warn for a 5xx the
   * METHOD rule suppressed — a `noRetryStatuses` suppression is the caller's
   * deliberate choice and is not warned (a poller behind it would spam).
   */
  private buildRetryPredicate(
    url: string,
    method: string,
    idempotent: boolean,
    noRetryStatuses: number[] | undefined
  ): (response: Response) => boolean {
    let warned = false;
    return (response: Response): boolean => {
      const status = response.status;
      const retryable = isRetryableStatus({
        status,
        method,
        idempotent,
        noRetryStatuses,
      });
      if (
        !retryable &&
        status >= 500 &&
        !noRetryStatuses?.includes(status) &&
        !warned
      ) {
        warned = true;
        console.warn(
          `[HttpClient] ${method} ${url} answered ${status}; not retried because ` +
            "the method is non-idempotent — pass idempotent: true if this " +
            "endpoint is safe to re-issue"
        );
      }
      return retryable;
    };
  }

  private async executeRequestWithRetry(
    url: string,
    options: RequestInit,
    skipAuth: boolean,
    timeoutMs: number,
    retryStrategy: RetryStrategy,
    isRetryable: (response: Response) => boolean,
    attempt: number = 1
  ): Promise<Response> {
    // Execute single request
    const response = await this.executeSingleRequest(
      url,
      options,
      skipAuth,
      timeoutMs
    );

    // Handle 401 Unauthorized with token refresh.
    //
    // Only refresh when our access token is actually stale (expired or about
    // to expire). A 401 while the token is still valid is NOT session expiry —
    // it's a feature/permission/upstream failure (e.g. a proxied downstream
    // service rejecting the call). Refreshing on those hammers the Cognito
    // token endpoint, and a rejected refresh escalates to a global
    // `session-expired` — falsely tearing the whole session down. (This was
    // the `strategy/mentions/unread` teardown.) So surface a valid-token 401
    // instead of refreshing.
    if (response.status === 401 && !skipAuth && attempt === 1) {
      // An anonymous visitor (no session evidence) gets the 401 returned
      // plainly — entering the refresh branch would print the misleading
      // "attempting token refresh…" warn and spend a refresh attempt on a
      // session that never existed.
      if (!this.hadSession()) {
        return response;
      }
      // "Past `exp`" is checked explicitly on top of the two TokenManager
      // predicates because neither covers it: `isAccessTokenExpired()` carries
      // TokenValidator's 5-minute clock-skew grace (so it stays false for five
      // minutes AFTER `exp`), and `isAccessTokenExpiringSoon()` requires time
      // REMAINING (`> 0`). Without this clause a 401 landing in that five-minute
      // gap was classified "still-valid token" and never refreshed — the exact
      // window in which the backend has already started rejecting the bearer.
      const expiry = this.tokenManager.getAccessTokenExpiry();
      const tokenStale =
        this.tokenManager.isAccessTokenExpired() ||
        this.tokenManager.isAccessTokenExpiringSoon() ||
        (expiry !== null && expiry <= Date.now());
      if (!tokenStale) {
        console.warn(
          "[HttpClient] 401 with a still-valid access token — treating as a feature/upstream error, not session expiry; not refreshing"
        );
        return response;
      }
      console.warn(
        "[HttpClient] Received 401 with a stale access token, attempting token refresh..."
      );
      const outcome = await this.attemptRefresh();

      if (outcome === "refreshed") {
        log.debug("Token refresh successful, retrying request");
        const replay = await this.replayAfterRefresh(
          url,
          options,
          skipAuth,
          timeoutMs
        );
        // The replay is a response like any other, so it goes through the
        // SAME retry door as the first one. Without this a request that
        // happened to cross a token refresh silently lost its whole retry
        // budget: a GET answering 503 on the replay was handed straight back
        // to the caller, while the identical GET a second earlier cost 5
        // requests. The method rule still governs, so a POST gains only the
        // 429 arm here — never a 5xx re-issue.
        //
        // That 429 arm IS a widening: a replay's 429 used to go straight back
        // to the caller and now enters the chain, so a non-idempotent call can
        // cost up to four requests and ~3 minutes here where it cost one. It
        // is the policy working rather than an oversight — a 429 means the
        // server refused to process the request, so nothing committed — and
        // `noRetryStatuses: [429]` is how a call site that would rather fail
        // fast opts out.
        return this.maybeRetry(
          replay,
          url,
          options,
          skipAuth,
          timeoutMs,
          retryStrategy,
          isRetryable,
          attempt
        );
      }

      if (outcome === "transient") {
        // The token endpoint could not be reached (offline / 5xx / 429). The
        // session is NOT known to be dead and the refresh service deliberately
        // kept the tokens, so surface the 401 to the caller and let a later
        // attempt recover instead of tearing a live session down on a blip.
        console.warn(
          "[HttpClient] token refresh failed transiently — surfacing the 401 " +
            "and leaving the session intact for a later attempt"
        );
        return response;
      }

      // "expired" (the Cognito refresh grant was authoritatively rejected, or
      // there was no refresh token to spend) or "not-authenticated" (no refresh
      // was even attempted, and nothing was cleared). Either way a stale-token
      // 401 that can't refresh is a dead session: halt and route to re-auth
      // once instead of letting the dashboard's polling loops retry-storm this
      // endpoint on every tick. (No-op when `attemptRefresh` already marked the
      // expiry handled — which it does NOT do for "not-authenticated", so that
      // path still fires the teardown exactly once here.)
      this.maybeHandleAuthRejection(response.status, skipAuth);
      return response;
    }

    // A 403 (or a 401 on a non-first attempt) with an expired/absent bearer
    // is the same dead-session case the polling dashboards hit once the
    // Cognito token lapses — the upstream proxy rejects the expired token
    // with 403. Halt + re-auth once rather than 401/403-storming forever.
    if (response.status === 401 || response.status === 403) {
      this.maybeHandleAuthRejection(response.status, skipAuth);
    }

    return this.maybeRetry(
      response,
      url,
      options,
      skipAuth,
      timeoutMs,
      retryStrategy,
      isRetryable,
      attempt
    );
  }

  /**
   * The retry door, shared by every response this client hands back: the
   * first one, and the replay issued after a successful token refresh.
   *
   * Enter the retry chain only when this request's policy says the status is
   * retryable (`isRetryableStatus`: 429 for every method, 5xx only when
   * re-issuing is safe, never an opted-out status). Checked BEFORE entering
   * the chain so a non-retryable status costs exactly one request, and handed
   * INTO the chain so every later response is judged by the same rule — a 429
   * cannot be a side door into retrying a 5xx.
   *
   * `canRetry` guards the budget at the door: the chain runs the request once
   * more BEFORE its own attempt counter applies, so without this a
   * `maxRetries: 0` request was still re-issued once — exactly the
   * duplication the callers passing it were trying to avoid.
   *
   * A non-retryable status costs exactly one request on the FIRST-response
   * path. On the replay path it costs two — the 401 that triggered the
   * refresh, then the replay — because the door request was already spent
   * before the refresh; the replay is not charged to the retry budget.
   */
  private async maybeRetry(
    response: Response,
    url: string,
    options: RequestInit,
    skipAuth: boolean,
    timeoutMs: number,
    retryStrategy: RetryStrategy,
    isRetryable: (response: Response) => boolean,
    attempt: number
  ): Promise<Response> {
    if (!retryStrategy.canRetry(attempt) || !isRetryable(response)) {
      return response;
    }

    const settled = await retryStrategy.executeWithRetry(
      () => this.executeSingleRequest(url, options, skipAuth, timeoutMs),
      attempt,
      isRetryable
    );

    // A 401/403 that arrives INSIDE the chain has passed no auth handling:
    // the chain re-issues through `executeSingleRequest`, which carries no
    // auth branch, and `isRetryable` is false for both statuses so the chain
    // simply returns them. Without this the dead-session backstop is skipped
    // and the caller 401s forever — precisely the "no teardown and no route
    // back to re-auth" case `replayAfterRefresh` was written to close. Reached
    // on the replay path (401 -> refresh -> retryable -> 401) and on the
    // first-response path alike (429 -> 401), neither of which existed as a
    // handled route before.
    if (settled.status === 401 || settled.status === 403) {
      this.maybeHandleAuthRejection(settled.status, skipAuth);
    }

    return settled;
  }

  private async executeSingleRequest(
    url: string,
    options: RequestInit,
    skipAuth: boolean,
    timeoutMs: number
  ): Promise<Response> {
    const headers: Record<string, string> = {
      // A FormData body gets no Content-Type here: the browser writes
      // `multipart/form-data` with the boundary the body needs, and a JSON
      // default would make every multipart upload unparseable.
      ...(options.body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
      ...(options.headers as Record<string, string>),
    };

    if (!skipAuth) {
      const accessToken = this.tokenManager.getAccessToken();
      log.debug("executeSingleRequest:", {
        url,
        method: options.method || "GET",
        hasAccessToken: !!accessToken,
      });
      if (accessToken) {
        headers["Authorization"] = `Bearer ${accessToken}`;
      }
    }

    // Forward the dashboard tenant-switcher selection on coord-proxy calls so
    // the operator's coord context re-scopes to the chosen tenant (validated
    // coord-side against their memberships). Scoped to the tenant-aware proxy
    // prefixes (operations / admin-dev / admin agent-sessions / constraints)
    // so the header never leaks onto unrelated requests. A caller that names
    // the tenant itself keeps it: this runs again on a replay after a token
    // refresh, by when the selection may have moved.
    if (
      !skipAuth &&
      isActiveTenantScopedUrl(url) &&
      !headers[ACTIVE_TENANT_HEADER]
    ) {
      const activeTenant = readActiveTenantId();
      if (activeTenant) {
        headers[ACTIVE_TENANT_HEADER] = activeTenant;
      }
    }

    // Add CSRF token for state-changing requests
    const csrfToken = csrfService.getToken();
    if (
      csrfToken &&
      ["POST", "PUT", "DELETE", "PATCH"].includes(options.method || "GET")
    ) {
      headers["X-CSRF-Token"] = csrfToken;
    }

    const controller = new AbortController();
    // Client-side timeout to handle backend cold starts (can take 10-15
    // seconds) while still failing fast on truly stuck requests. Long-running
    // proxied operations override this via `timeoutMs` so the client clock
    // outlasts the backend's own timeout (otherwise the AbortController fires
    // first and surfaces the misleading "backend may be starting up" text in
    // place of the real backend error body).
    //
    // The abort carries a typed `TimeoutError` reason so an observer of the
    // rejection (the telemetry beacon) can tell this timeout, which is an
    // incident, from a caller's or a navigation's `AbortError`, which is not.
    const timeoutId = setTimeout(
      () => controller.abort(timeoutAbortReason()),
      timeoutMs
    );

    // Honour a caller `signal`. The request below must run on `controller`'s
    // signal (the header timeout aborts through it), so the caller's is LINKED
    // into it rather than passed through — spreading `options` and then
    // setting `signal` used to drop it silently. Composed by hand, not with
    // `AbortSignal.any`, which would add an undeclared browser floor (Chrome
    // 116 / Safari 17.4).
    //
    // The listener deliberately stays attached after the headers arrive: this
    // method returns the `Response` and never learns when its body has been
    // read, and a caller aborting AFTER the headers is exactly how a stalled
    // body gets cancelled rather than merely abandoned. `once` detaches it on
    // the abort; otherwise it lives as long as the caller's signal does — so
    // pass a per-request signal, not one long-lived signal shared across
    // many requests.
    const callerSignal = options.signal ?? undefined;
    const forwardCallerAbort = () => controller.abort(callerSignal?.reason);
    if (callerSignal?.aborted) {
      forwardCallerAbort();
    } else {
      callerSignal?.addEventListener("abort", forwardCallerAbort, {
        once: true,
      });
    }

    try {
      const response = await fetch(url, {
        ...options,
        headers,
        credentials: "include",
        // Carries the header timeout AND the caller's abort (linked above).
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      log.debug("Response:", {
        url,
        status: response.status,
        ok: response.ok,
      });

      return response;
    } catch (error: unknown) {
      clearTimeout(timeoutId);
      // No response, so no body left to cancel.
      callerSignal?.removeEventListener("abort", forwardCallerAbort);

      // A caller's own abort is not a timeout: hand it back as it came, not
      // as "backend may be starting up". Compare the reason, not just
      // `aborted`: if the header timeout fired first and the caller aborted
      // in the same tick, `controller` carries the timeout's reason.
      if (
        callerSignal?.aborted &&
        controller.signal.reason === callerSignal.reason
      ) {
        throw error;
      }

      // The header timeout: the platform rejects with the abort's
      // `TimeoutError` reason (an older runtime may still say `AbortError`).
      if (isAbortOrTimeout(error)) {
        throw new Error(REQUEST_TIMEOUT_MESSAGE);
      }

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        throw new Error(NO_CONNECTION_MESSAGE);
      }

      throw error;
    }
  }

  /**
   * Attempt a silent token refresh for a 401'd request.
   *
   * Delegates to the shared `TokenRefreshService`, which owns both the
   * single-flight mutex (so a burst of concurrent 401s from the dashboard's
   * polling loops spends the Cognito refresh token exactly once) and the
   * teardown when the refresh grant is authoritatively rejected.
   *
   * Returns the service's outcome, plus `"not-authenticated"` for the case
   * where no refresh was attempted at all.
   */
  private async attemptRefresh(): Promise<
    RefreshOutcome | "not-authenticated"
  > {
    if (!this.tokenManager.isAuthenticated()) {
      log.debug("Not authenticated - skipping token refresh");
      // Deliberately does NOT set `sessionExpiryHandled`: nothing was cleared
      // and no `session-expired` was dispatched on this path, so the caller
      // MUST be allowed to fall through to `maybeHandleAuthRejection()` and
      // fire the teardown once. Marking it handled here dead-ended the client
      // into "401ing forever, no teardown, no recovery" for the life of the
      // page — the flag is never reset.
      return "not-authenticated";
    }

    const outcome = await this.refreshService.refreshWithOutcome();
    if (outcome === "expired") {
      // The refresh service already cleared local tokens and dispatched
      // `session-expired` — the same event `onSessionExpired` would fan out —
      // so re-invoking the handler here would only double-fire it. Just mark
      // the expiry handled so a concurrent/subsequent poll that also 401/403s
      // doesn't re-enter the session-expired path via
      // `maybeHandleAuthRejection`.
      this.sessionExpiryHandled = true;
    }
    // "transient" is deliberately NOT marked handled: the session is still
    // alive, so a genuine expiry later on must still be able to announce itself.
    return outcome;
  }

  /**
   * Replay a request with the freshly refreshed bearer, bounding the case where
   * the backend rejects the new token too.
   *
   * The replay's response goes straight back to the caller (it must — a 200 is
   * the whole point), which means it bypasses the auth-rejection block. Without
   * this counter a token the backend keeps rejecting produces a bare 401 on
   * every call forever, with no teardown and no route back to re-auth.
   */
  private async replayAfterRefresh(
    url: string,
    options: RequestInit,
    skipAuth: boolean,
    timeoutMs: number
  ): Promise<Response> {
    const replay = await this.executeSingleRequest(
      url,
      options,
      skipAuth,
      timeoutMs
    );

    if (replay.status !== 401 && replay.status !== 403) {
      this.postRefreshUnauthorizedCount = 0;
      return replay;
    }

    this.postRefreshUnauthorizedCount++;
    if (this.postRefreshUnauthorizedCount >= MAX_POST_REFRESH_UNAUTHORIZED) {
      console.warn(
        `[HttpClient] ${this.postRefreshUnauthorizedCount} consecutive ${replay.status}s on a ` +
          "freshly refreshed bearer — treating as session expiry rather than " +
          "leaving the caller to 401 forever."
      );
      this.maybeHandleAuthRejection(replay.status, skipAuth, true);
    }
    return replay;
  }

  /**
   * Helper method for GET requests
   */
  async get<T>(url: string, options?: HttpOptions): Promise<T> {
    const fullUrl = url.startsWith("http")
      ? url
      : `${ApiConfig.getBaseUrl()}${url}`;
    const response = await this.fetch(fullUrl, { ...options, method: "GET" });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unknown error");
      throw new Error(`GET ${url} failed: ${response.status} - ${errorText}`);
    }

    return readAnswerJson<T>(response);
  }

  /**
   * Helper method for POST requests
   */
  async post<T>(
    url: string,
    body?: unknown,
    options?: HttpOptions
  ): Promise<T> {
    const fullUrl = url.startsWith("http")
      ? url
      : `${ApiConfig.getBaseUrl()}${url}`;
    const response = await this.fetch(fullUrl, {
      ...options,
      method: "POST",
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unknown error");
      throw new Error(`POST ${url} failed: ${response.status} - ${errorText}`);
    }

    return readAnswerJson<T>(response);
  }

  /**
   * Helper method for PUT requests
   */
  async put<T>(url: string, body?: unknown, options?: HttpOptions): Promise<T> {
    const fullUrl = url.startsWith("http")
      ? url
      : `${ApiConfig.getBaseUrl()}${url}`;
    const response = await this.fetch(fullUrl, {
      ...options,
      method: "PUT",
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unknown error");
      throw new Error(`PUT ${url} failed: ${response.status} - ${errorText}`);
    }

    return readAnswerJson<T>(response);
  }

  /**
   * Helper method for PATCH requests
   */
  async patch<T>(
    url: string,
    body?: unknown,
    options?: HttpOptions
  ): Promise<T> {
    const fullUrl = url.startsWith("http")
      ? url
      : `${ApiConfig.getBaseUrl()}${url}`;
    const response = await this.fetch(fullUrl, {
      ...options,
      method: "PATCH",
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unknown error");
      throw new Error(`PATCH ${url} failed: ${response.status} - ${errorText}`);
    }

    return readAnswerJson<T>(response);
  }

  /**
   * Helper method for DELETE requests
   */
  async delete<T>(url: string, options?: HttpOptions): Promise<T> {
    const fullUrl = url.startsWith("http")
      ? url
      : `${ApiConfig.getBaseUrl()}${url}`;
    const response = await this.fetch(fullUrl, {
      ...options,
      method: "DELETE",
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unknown error");
      throw new Error(
        `DELETE ${url} failed: ${response.status} - ${errorText}`
      );
    }

    // DELETE may return 204 No Content
    if (response.status === 204) {
      return undefined as T;
    }

    return readAnswerJson<T>(response);
  }

  /**
   * Get the auth token (for use in manual fetch calls)
   */
  getAuthToken(): string | null {
    return this.tokenManager.getAccessToken();
  }

  /**
   * Get a token for authenticating browser WebSocket connections (sent as
   * the subprotocol bearer by `openBearerWebSocket` — the backend's `get_current_user_from_ws`
   * verifies the SAME bearer the HTTP `Authorization` header carries).
   *
   * Source order matters because prod has two session shapes:
   * 1. Cognito hosted-UI sessions (the only prod login flow) keep the bearer
   *    in the token-storage layer and NEVER set the HttpOnly `access_token`
   *    cookie — for them the cookie-reading route 401s, so the client-held
   *    bearer must be used directly.
   * 2. Legacy cookie sessions have no client-readable token, so fall back to
   *    the same-origin `/api/v1/ws-token` Next.js route, which echoes the
   *    HttpOnly cookie. (Same-origin ONLY — the route has no backend
   *    counterpart; prefixing it with API_BASE_URL 404s cross-origin.)
   */
  async getWebSocketToken(): Promise<string | null> {
    const bearer = this.tokenManager.getAccessToken();
    if (bearer && !this.tokenManager.isAccessTokenExpired()) {
      return bearer;
    }

    try {
      const response = await this.fetch("/api/v1/ws-token");
      if (!response.ok) {
        return null;
      }
      const data = (await response.json()) as { token?: string };
      return data.token ?? null;
    } catch {
      return null;
    }
  }
}
