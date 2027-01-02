/**
 * Hermetic-lane route stubs — prod-empty parity for upstreams that do not
 * exist inside the CI job.
 *
 * Since the hermetic Spec CI stack (spec-ci.yml 2026-06-04), the backend runs
 * locally with NO qontinui-coord and NO real Cognito admin API. The backend
 * (correctly) surfaces those absent upstreams as gateway errors:
 * coord-proxied endpoints 502, Cognito-admin-backed identity reads 502.
 * Layout-level components poll several of these on EVERY page, so without
 * intervention every route accrues same-origin 5xx (the serverClean gate)
 * and some pages render error states instead of their authored structure.
 *
 * The IR specs were authored against the ci-bot account on prod, where these
 * same endpoints returned 2xx (verified from the last green prod-lane report:
 * none of these URLs appear among its notable responses, and all 62 specs
 * full-matched). These stubs reproduce PROD PARITY for that account — empty
 * payloads for per-account data (ci-bot owned nothing), populated payloads
 * where prod content is tenant-global (the active tenant row) — so each page
 * renders its authored state deterministically.
 *
 * Scope discipline:
 *   - GET only; any other method falls through to the real backend.
 *   - Patterns are anchored RegExps over the URL path — un-stubbed
 *     sub-resources (`/devices/{id}/…`) fall through to the real backend.
 *   - Applied ONLY when `QONTINUI_TEST_ID_TOKEN` is set (the hermetic-lane
 *     marker) — non-hermetic runs (manual `--api-base <real>`) are untouched.
 *   - Every entry documents the wire-shape source. A wrong shape is loud: it
 *     surfaces as a critical console error (TypeError in the consumer), which
 *     the console gate reds.
 *
 * This file is the hermetic twin of `crawl-baseline.ts`'s
 * GLOBAL_SERVER_WAIVERS `ci-env` class: where a waiver tolerates a 5xx the
 * page cannot avoid, a stub removes the 5xx entirely AND restores the
 * authored render — strictly stronger, so these endpoints need no waivers.
 */

import type { BrowserContext } from "@playwright/test";
import { overlordActivity } from "./overlord-activity";
import {
  overlordClauses,
  overlordDocument,
  overlordVersion,
  overlordVersions,
} from "./overlord-documents";

export interface HermeticStub {
  /** Anchored against the URL path (query excluded by the trailing group). */
  pattern: RegExp;
  /**
   * JSON body to fulfill with (status 200), or a function of the matched URL
   * for stubs whose body depends on the path.
   */
  body: unknown | ((url: string) => unknown);
  /** Wire-shape source, for review + drift triage. */
  note: string;
}

/** Stable synthetic tenant id — referenced by both tenants-stub fields. */
const SPEC_CI_TENANT_ID = "a0000000-0000-4000-8000-0000005bec01";

export const HERMETIC_STUBS: readonly HermeticStub[] = [
  {
    pattern: /\/api\/v1\/devices(\?|$)/,
    body: [],
    note: "list[RunnerWire] (endpoints/devices.py:249 response_model) — coord fleet proxy; ci-bot owned no devices on prod",
  },
  {
    // The /runners Devices tab reads this beside `/devices`. Its device set
    // comes from the same coord `/coord/devices/by-user` read (plus
    // `get_coord_identity`), so with no coord in the hermetic stack it 502s.
    // Same prod parity as the `/devices` stub: ci-bot owns no devices.
    pattern: /\/api\/v1\/devices\/credential-overview(\?|$)/,
    body: { devices: [] },
    note: "DeviceCredentialOverviewResponse (endpoints/devices.py credential_overview response_model) — coord identity + device-list read; ci-bot owned no devices on prod",
  },
  {
    pattern: /\/api\/v1\/agent-registry(\?|$)/,
    // Anchored so ONLY the collection GET is stubbed: the pref write
    // (`/agent-registry/prefs/{agent_name}`) is a PUT and falls through
    // twice over — no `$`/`?` match, and non-GET methods `fallback()`.
    //
    // POPULATED, not empty. `/settings/agents` has no IR spec — the crawl's
    // console gate is its only automated protection, and an empty list would
    // render just the "No agents are registered" div, leaving the whole row
    // renderer (badges, the fanout_bound null-guard, recordedLine, the
    // controlled toggle) unexecuted in CI: a vacuous green. Two rows split
    // the branches:
    //   - code-reviewer  — follows `scripts/seed_agent_registry.py` where the
    //     seed's shape and the branch this row has to cover agree:
    //     spawn_path always 'in_session_subagent', policy_required true for
    //     THIS agent only, model/effort NULL (its .claude/agents frontmatter
    //     declares neither). NOTE the path: the seeder used to live at
    //     `backend/scripts/`, invisible under a .gitignore'd directory, and
    //     that duplicate was deleted — the repo root is the only copy, and the
    //     one coord's source and the served policy both name.
    //
    //     Two fields deliberately DIVERGE from a freshly seeded row, because
    //     branch coverage is what this fixture is for:
    //       * fanout_bound null. The seeder sends `1` explicitly, so a seeded
    //         row reads 1, not the `INTEGER NOT NULL DEFAULT 15` of
    //         agent_registry_01 migration:75. null exercises the page's
    //         `!== null && !== undefined` guard, which stays reachable
    //         because coord may omit the field entirely
    //         (`row.get("fanout_bound")` → None).
    //       * enabled true. A policy-required agent now seeds
    //         `default_enabled: false` — it is spawned BY POLICY on the user's
    //         own AI account, so it is opted into rather than arriving on. If
    //         this row followed the seed it would be the second disabled row
    //         and nothing would render the enabled + source:"default" branch.
    //     Drives the policy-required badge + the empty meta line + the
    //     "Registry default:" honesty line.
    //   - debugging-specialist — every optional deliberately populated (a
    //     shape coord's registry permits but the initial seed leaves NULL) to
    //     exercise the opposite branch: the Disabled·<disposition> badge,
    //     dispositionLabel(), the model/effort/fanout_bound join, and the
    //     "Recorded preference:" line via source: "user_pref".
    body: {
      agents: [
        {
          agent_name: "code-reviewer",
          purpose:
            "Reviews code changes for bugs, best practices violations, security issues, and performance concerns",
          spawn_path: "in_session_subagent",
          model: null,
          effort: null,
          policy_required: true,
          fanout_bound: null,
          enabled: true,
          disposition: "block",
          source: "default",
        },
        {
          agent_name: "debugging-specialist",
          purpose:
            "Systematic debugging agent for root cause analysis with log-based verification",
          spawn_path: "in_session_subagent",
          model: "opus",
          effort: "high",
          policy_required: false,
          fanout_bound: 3,
          enabled: false,
          disposition: "degrade",
          source: "user_pref",
        },
      ],
    },
    note: "AgentRegistryResponse{agents: AgentRegistryEntry[]} (endpoints/agent_registry.py:153-177; consumed by lib/api/agent-registry.ts:110-117) — coord proxy, no coord process in CI",
  },
  {
    // The /admin/coord/agent-registry catalog (qontinui-coord#4585's
    // GET /coord/agent-registry/catalog behind the web proxy). With no coord
    // in the hermetic stack the proxy 502s on every crawl of that page.
    // POPULATED so the crawl renders the catalog line renderer rather than
    // the empty state: one row-backed policy-required entry and one
    // declared-role entry with no registry row, so both source-badge arms
    // render. Every value is one coord's build_catalog can produce: an
    // in-session subagent with no contract-kind/class source derives
    // `enforcement: "hook"`. The stacked follow-up's fields
    // (`also_vetoes`, `enforcement_note`, `hook_or_advisory`) are left out
    // until coord serves them. `sources_unread` is an EMPTY LIST (every
    // source read) and `declared_skipped` empty, as coord's envelope always
    // serializes both.
    pattern: /\/api\/v1\/agent-registry\/catalog(\?|$)/,
    body: {
      agents: [
        {
          agent_name: "code-reviewer",
          has_row: true,
          spawn_path: "in_session_subagent",
          purpose:
            "Reviews code changes for bugs, best practices violations, security issues, and performance concerns",
          sources: [{ source: "row" }],
          admin_disabled: false,
          admin_disposition: null,
          admin_reason: null,
          default_enabled: true,
          policy_required: true,
          allowed_dispositions: ["block", "degrade", "warn_proceed"],
          enforcement: "hook",
        },
        {
          agent_name: "triage-judge",
          has_row: false,
          spawn_path: "in_session_subagent",
          purpose: "Judges one triage page.",
          sources: [
            {
              source: "declared_role",
              repo: "qontinui/qontinui-claude-config",
              sha: "0000000000000000000000000000000000000000",
              path: ".claude/agents/triage-judge.md",
            },
          ],
          admin_disabled: false,
          admin_disposition: null,
          admin_reason: null,
          default_enabled: true,
          policy_required: false,
          allowed_dispositions: ["block", "degrade", "warn_proceed"],
          enforcement: "hook",
        },
      ],
      sources_unread: [],
      declared_skipped: [],
    },
    note: "AgentCatalog{agents, sources_unread, declared_skipped} (qontinui-coord#4585 crates/coord/src/agent_registry_catalog.rs, values build_catalog can derive; consumed by lib/api/agent-registry.ts getAgentCatalog) — coord proxy, no coord process in CI",
  },
  {
    // What the overlord did: read on load by `/admin/coord/overlord`, and by its
    // Rules and Training pages for how often each rule and comment decided. The
    // backend resolves the operator's tenant and reads the ledger through coord,
    // so with no coord it 502s. POPULATED, as the agent registry above is: no IR
    // spec covers these pages, and an empty answer would leave their renderers
    // unexecuted. Anchored, so the ledger and the verdict route beside it fall
    // through.
    pattern: /\/api\/v1\/admin\/coord\/overlord\/activity(\?|$)/,
    body: overlordActivity,
    note: "OverlordActivity (endpoints/overlord_activity.py get_overlord_activity response_model; lib/api/operations/overlordActivity.ts) — coord proxy, no coord process in CI",
  },
  {
    // The overlord's rules and the comments on its decisions: read on load by
    // `/admin/coord/overlord/rules` and `…/training`, the versions from the second
    // visit on. POPULATED, as the activity above is. Anchored to these two
    // documents; the other policies fall through.
    pattern:
      /\/operations\/coord\/prompt-documents\/policy\/overlord-(rules|examples)(\?|$)/,
    body: overlordDocument,
    note: "PromptDocument (admin/coord/prompt-documents/types.ts) — coord proxy, no coord process in CI",
  },
  {
    pattern:
      /\/operations\/coord\/prompt-documents\/policy\/overlord-(rules|examples)\/clauses(\?|$)/,
    body: overlordClauses,
    note: "ListClausesResponse {clauses} (admin/coord/prompt-documents/types.ts) — coord proxy, no coord process in CI",
  },
  {
    pattern:
      /\/operations\/coord\/prompt-documents\/policy\/overlord-(rules|examples)\/versions(\?|$)/,
    body: overlordVersions,
    note: "ListVersionsResponse (admin/coord/prompt-documents/types.ts) — coord proxy, no coord process in CI",
  },
  {
    pattern:
      /\/operations\/coord\/prompt-documents\/policy\/overlord-(rules|examples)\/versions\/\d+(\?|$)/,
    body: overlordVersion,
    note: "PromptDocumentVersion (admin/coord/prompt-documents/types.ts) — coord proxy, no coord process in CI",
  },
  {
    pattern: /\/api\/v1\/operations\/tenants(\?|$)/,
    // One synthetic tenant, ACTIVE — prod ci-bot resolves exactly one tenant,
    // and the settings identity section renders its Tenant / Tenant ID label
    // rows only when the active tenant resolves (settings spec
    // identity-fields-elem-2/3). One row keeps isMultiTenant=false, matching
    // the authored single-tenant render.
    body: {
      tenants: [{ id: SPEC_CI_TENANT_ID, slug: "spec-ci", name: "Spec CI" }],
      active_tenant_id: SPEC_CI_TENANT_ID,
    },
    note: "TenantListResponse (components/sessions/types.ts:135) — coord proxy; populated to prod-parity (1 active tenant)",
  },
  {
    pattern: /\/api\/v1\/operations\/device-status(\?|$)/,
    body: { devices: [], count: 0 },
    note: "DeviceStatusResponse (components/operations/types.ts:54) — coord proxy",
  },
  {
    pattern: /\/api\/v1\/operations\/gates\/list(\?|$)/,
    // Bare array — coord's GET /coord/gates serializes Vec<GateResponse>;
    // useGatesStream.ts:35 tolerates bare array or {gates: []}. Empty list
    // drives the panel's "No gates registered" empty state, which the
    // operations spec's operations-gates-panel state asserts.
    body: [],
    note: "GateRow[] (components/operations/useGatesStream.ts:23) — coord proxy; gates panel empty state",
  },
  {
    pattern: /\/api\/v1\/operations\/merge\/queue(\?|$)/,
    body: { proposals: [] },
    note: "QueueResponse {proposals} (operations/mergeTypes.ts; MergeTrain.tsx:498 tolerates either shape) — coord proxy",
  },
  {
    pattern: /\/api\/v1\/operations\/symbol-claims(\?|$)/,
    body: { kind: "symbol", prefix: "", holders: [], truncated: false },
    note: "SymbolClaimsResponse (components/operations/types.ts:90) — coord proxy",
  },
  {
    pattern: /\/api\/v1\/operations\/sessions(\?|$)/,
    body: { sessions: [] },
    note: "{sessions: SessionRow[]} (components/sessions/types.ts:57) — coord proxy",
  },
  {
    pattern: /\/api\/v1\/operations\/repos(\?|$)/,
    body: { repos: [] },
    note: "RegisteredReposResponse (components/sessions/types.ts:131) — coord proxy",
  },
  {
    pattern: /\/api\/v1\/operations\/coord\/next-step-settings(\?|$)/,
    // Wire is the NextStepSettings object DIRECTLY (httpClient.get
    // <NextStepSettings> in useNextStepSettings.ts:89), not {settings: ...}
    // — the wrapped shape threw `settings.domains.some` TypeErrors on
    // /settings/coordination (iteration-2 crawl finding).
    body: { domains: [] },
    note: "NextStepSettings {domains: []} (settings/coordination/_hooks/useNextStepSettings.ts:89) — coord proxy",
  },
  {
    pattern: /\/api\/v1\/operations\/coord\/priority-sets(\?|$)/,
    // Wire is the coord ENVELOPE {priority_sets: [...], total} (coord
    // priority_sets_routes.rs, proxied verbatim). Empty = fresh tenant owns no
    // custom sets, driving the section's "No custom priority sets yet" state.
    body: { priority_sets: [], total: 0 },
    note: "{priority_sets, total} (settings/coordination/_hooks/usePrioritySets.ts) — coord proxy; priority-sets section empty state",
  },
  {
    pattern: /\/api\/v1\/operations\/coord\/composition-rules(\?|$)/,
    // Wire is the coord ENVELOPE {composition_rules: [...], total}. Empty = no
    // wiring, so the honesty-gate computation yields "not delivered" for any
    // set and the read-only wiring summary renders nothing.
    body: { composition_rules: [], total: 0 },
    note: "{composition_rules, total} (settings/coordination/_hooks/usePrioritySets.ts) — coord proxy; composition wiring empty state",
  },
  {
    pattern: /\/api\/v1\/operations\/agent-logs\/by-agent\/[^/?]+(\?|$)/,
    body: { logs: [] },
    note: "ByAgentResponse {logs} (admin/coord/agents/[agent_id]/page.tsx fetchData; tolerates bare array) — coord proxy",
  },
  {
    pattern: /\/api\/v1\/operations\/pr-merge\/prs(\?|$)/,
    body: [],
    note: "useMergePipelineData fetchPrs tolerates bare array — coord proxy",
  },
  {
    pattern: /\/api\/v1\/operations\/pr-merge\/escalations(\?|$)/,
    body: [],
    note: "Escalations list; tolerates bare array. No frontend caller today — the last one went with the unrendered MergeTrain panel — coord proxy",
  },
  {
    pattern: /\/api\/v1\/operations\/pr-merge\/suggestions(\?|$)/,
    body: [],
    note: "useMergePipelineData fetchSuggestions tolerates bare array — coord proxy",
  },
  {
    pattern: /\/api\/v1\/auth\/identities(\?|$)/,
    body: { identities: [] },
    note: "{identities: LinkedIdentity[]} (lib/api/identities.ts:38) — Cognito admin API absent in CI",
  },
  {
    // `/sessions`' "Saved tab lists" panel reads this on every page load for
    // its header count (plan
    // 2026-11-08-save-per-tab-runner-session-lists-on-sessions-page-kept-14-days
    // Phase 3). The route scopes the lists to coord's
    // `/coord/devices/by-user` read, so with no coord in CI it 502s. Prod
    // parity: ci-bot owns no devices, so the route answers an empty list.
    // Anchored to the collection, and GET only: the capture (POST) and the
    // one-list read/delete (`/saved-session-lists/{id}`) fall through.
    pattern: /\/api\/v1\/saved-session-lists(\?|$)/,
    body: [],
    note: "list[SavedSessionListSummary] (endpoints/saved_session_lists.py list_saved_session_lists; lib/api/savedSessionLists.ts listSavedSessionLists) — coord device-ownership read; ci-bot owned no devices on prod",
  },
];

/**
 * Install the hermetic stubs on a BrowserContext. No-op teardown burden:
 * contexts are run-scoped, so callers never need to unroute.
 */
export async function applyHermeticStubs(ctx: BrowserContext): Promise<void> {
  for (const stub of HERMETIC_STUBS) {
    await ctx.route(stub.pattern, (route) => {
      if (route.request().method() !== "GET") {
        void route.fallback();
        return;
      }
      const body =
        typeof stub.body === "function"
          ? (stub.body as (url: string) => unknown)(route.request().url())
          : stub.body;
      void route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    });
  }
}
