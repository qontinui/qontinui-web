"""API v1 router configuration.

This file mounts every router that ships with the OSS qontinui-web. The
qontinui.cloud deployment additionally attaches its cloud-only
routers (billing, cloud-admin, organizations multi-tenant, fleet-health,
beta-signup, cross-tenant audit-logs) by registering them with the
extension hook ``register_cloud_extensions(api_router)`` called at the
bottom of this module.

In the M1 scaffolding state of the cloud-control carve-out (post-3a,
mid-3b), some cloud-only routers are still imported directly here as well
— that is the carve-target. M2 of 3b moves those imports into
qontinui-cloud-control and they go away from this file. The hook call at
the bottom is already in place so the move is a delete-only diff in OSS.

See: D:/qontinui-root/qontinui-cloud-control/  (separate repo)
     D:/qontinui-root/tmp_cloud_control_carve_out.md  §3 (register-hook
     surface) and §2 (file-by-file split).
"""

from fastapi import APIRouter

from app.api.v1.endpoints import (
    admin_dev,
    agent_commands,
    agent_registry,
    agent_registry_admin_switch,
    agent_sessions,
    agent_text_units,
    ai_prompts,
    analytics,
    annotations,
    annotations_ws,
    automation,
    automation_ws,
    background_removal,
    batch_import,
    build_records,
    capture,
    chat_sessions,
    claude_accounts,
    client_telemetry,
    clipboard,
    co_pilot_activity,
    code_execution,
    code_packages,
    collaboration,
    collaboration_ws,
    conditions,
    conflicts,
    constraints,
    custom_functions,
    design_refs,
    devenv,
    devenv_agent,
    device_bridge_ws,
    device_resolve,
    devices,
    devices_ws,
    digital_twin,
    discoveries,
    element_annotations,
    error_monitor,
    evaluation,
    events,
    execution,
    export,
    exports,
    extraction,
    feedback,
    feedback_scores,
    files_sharing,
    finding_categories,
    fleet_device_bindings,
    fleet_dispatch,
    fleet_targets,
    health,
    helper_tasks,
    identity_resolution,
    image_assets,
    images,
    integration_testing,
    internal,
    issues,
    library,
    memory,
    notifications,
    operations,
    organizations,
    overlord_labels,
    overview,
    pair_codes,
    phase_results,
    plan_library,
    plan_library_followups,
    plan_library_scan_roots,
    plan_progress,
    presentation,
    project_files,
    project_images,
    project_proposals,
    project_screenshots,
    project_sync,
    projects,
    prompt_injections,
    prompt_versions,
    public,
    push_devices,
    rag_builder,
    rag_dashboard,
    recording_pipeline,
    recordings,
    releases,
    render_logs,
    repo_followup_dials,
    runner_chat,
    runner_chat_ws,
    runner_command_ws,
    runner_logs,
    runner_status_ws,
    runner_terminal_ws,
    runner_wake,
    runs_drift,
    saved_session_lists,
    scheduled_runs,
    screenshots,
    security_endpoints,
    served_routes,
    session_repository,
    session_runs,
    settings,
    skills,
    snapshots,
    spawn_launch_settings,
    spawn_ledger,
    state_discovery,
    state_discovery_results,
    task_runs,
    taste,
    template_capture,
    training,
    training_datasets,
    ui_bridge_states,
    unified_workflows,
    users,
    variables,
    versions,
    videos,
    workflow_dispatch,
    workflow_step_types,
)
from app.api.v1.endpoints import auth as auth_pkg
from app.extensions import register_cloud_extensions
from app.overview.router import router as overview_authoring_router

api_router = APIRouter()

api_router.include_router(health.router, tags=["health"])
api_router.include_router(public.router, prefix="/public", tags=["public"])
api_router.include_router(auth_pkg.router, prefix="/auth", tags=["auth"])
api_router.include_router(users.router, prefix="/users", tags=["users"])
# UI Bridge co-pilot activity feed (§4.8 of production-safe UI Bridge plan).
# Mounted as a sibling under /users/me so the Next.js relay's
# server-to-server insert lives under the caller's own URL space.
api_router.include_router(
    co_pilot_activity.router,
    prefix="/users/me/co-pilot",
    tags=["co-pilot-activity"],
)
api_router.include_router(projects.router, prefix="/projects", tags=["projects"])
api_router.include_router(project_sync.router, tags=["project-sync"])
api_router.include_router(
    project_files.router, prefix="/projects", tags=["project-files"]
)
api_router.include_router(export.router, prefix="/projects", tags=["export"])
api_router.include_router(images.router, prefix="/projects", tags=["images"])
api_router.include_router(
    project_images.router, prefix="/projects", tags=["project-images"]
)
api_router.include_router(
    project_screenshots.router, prefix="/projects", tags=["project-screenshots"]
)
api_router.include_router(
    integration_testing.router,
    prefix="/integration-testing",
    tags=["integration-testing"],
)
api_router.include_router(snapshots.router, prefix="/snapshots", tags=["snapshots"])
api_router.include_router(background_removal.router, tags=["background-removal"])
api_router.include_router(analytics.router, tags=["analytics"])
api_router.include_router(releases.router, prefix="/releases", tags=["releases"])
api_router.include_router(settings.router, prefix="/settings", tags=["settings"])
api_router.include_router(automation.router, prefix="/automation", tags=["automation"])
api_router.include_router(
    automation_ws.router, prefix="/automation", tags=["automation-websockets"]
)
api_router.include_router(
    code_execution.router, prefix="/code-execution", tags=["code-execution"]
)
api_router.include_router(
    annotations.router, prefix="/annotations", tags=["annotations"]
)
api_router.include_router(annotations_ws.router, tags=["annotations-websockets"])
api_router.include_router(feedback.router, tags=["feedback"])
api_router.include_router(
    collaboration.router, prefix="/projects", tags=["collaboration"]
)
api_router.include_router(collaboration_ws.router, tags=["collaboration-websockets"])
api_router.include_router(conflicts.router, tags=["conflicts"])
api_router.include_router(
    notifications.router, prefix="/notifications", tags=["notifications"]
)
# Per-user Claude account roster — device-JWT GET for runners, human CRUD
# under /mine. See app/models/claude_account.py.
api_router.include_router(
    claude_accounts.router, prefix="/claude-accounts", tags=["claude-accounts"]
)
api_router.include_router(
    state_discovery.router, prefix="/state-discovery", tags=["state-discovery"]
)
api_router.include_router(videos.router, prefix="/videos", tags=["videos"])
# Push device registration (mobile push notification tokens). Must stay ahead of
# devices.router: its ``GET /devices/{device_id}`` also matches
# ``/devices/push-devices``, and answers 422 because that is not a UUID.
api_router.include_router(push_devices.router, prefix="/devices", tags=["push-devices"])
# Unified devices registry — Phase 5 of plan
# ``D:/qontinui-root/plans/2026-05-18-unified-devices-registry.md`` retired
# ``/api/v1/runners/*`` (rename, no deprecation alias) in favour of
# ``/api/v1/devices/*``.
api_router.include_router(devices.router, prefix="/devices", tags=["devices"])
# Coord's capability-checked device resolver, forwarded AS the caller (plan
# 2026-09-20-runner-selector-drives-a-transport-not-a-target, Phase 3).
api_router.include_router(device_resolve.router, prefix="/devices", tags=["devices"])
# Single-use pair codes (Phase 2a.1) — mounted under /devices/pair-codes.
# Sits next to devices.router because the redeem endpoint is the runner's
# entry point and lives in the same conceptual namespace.
api_router.include_router(
    organizations.router, prefix="/organizations", tags=["organizations"]
)
api_router.include_router(
    pair_codes.router, prefix="/devices/pair-codes", tags=["pair-codes"]
)
# Unified device-side WebSocket — coord-issued device-token JWT auth.
api_router.include_router(
    devices_ws.router, prefix="/devices", tags=["devices-websocket"]
)
# Wake an offline device from the web (Phase F.2 of scheduler reliability plan)
api_router.include_router(runner_wake.router, prefix="/device", tags=["device-wake"])
# How far plans got — coord's two progress reads, with the plan library's word
# for each plan. A sibling module, so the operations package's hub file does
# not grow.
#
# ORDER IS LOAD-BEARING: this router MUST be included before
# ``operations.router``. FastAPI takes the first route that matches, and that
# router has ``GET /plans/{slug}``, which would take "progress" for the name of
# a plan. Pinned by ``tests/test_operations_plan_progress_proxy.py``.
api_router.include_router(
    plan_progress.router, prefix="/operations", tags=["operations"]
)
# Operations — fleet aggregation + cross-machine Claude session monitoring.
api_router.include_router(operations.router, prefix="/operations", tags=["operations"])
# Internal coord -> web service surface (no user auth; shared-secret gated).
# `POST /internal/coord-push` sends operator-action-item pushes for coord
# (plan 2026-10-12-operator-action-items-pushed-to-the-phone, Phase 3).
api_router.include_router(internal.router, prefix="/internal", tags=["internal"])
# Per-repo follow-up dials (post-merge follow-up scope, continuation-delivery
# mode) — proxies of coord's two per-repo `tenant_repo_profiles` dials, under
# the same `/operations` prefix as the fleet-policy proxy they copy, so the
# frontend's `/api/v1/operations/` active-tenant prefix already covers them.
# Plan `2026-09-01-post-merge-followup-spawn-is-repo-and-content-blind` 4b.
api_router.include_router(
    repo_followup_dials.router, prefix="/operations", tags=["operations"]
)
# Spawn launch settings — the operator's model and effort per spawn type,
# proxied to coord's `/coord/spawn-launch-settings`. Its own prefix, so the
# frontend's `ACTIVE_TENANT_URL_PREFIXES` carries a line for it. Plan
# `2026-11-15-operator-sets-spawn-model-and-effort-per-spawn-type` Phase 5.
api_router.include_router(
    spawn_launch_settings.router,
    prefix="/spawn-launch-settings",
    tags=["spawn-launch-settings"],
)
# Spawn ledger reads — every spawn coord was asked to place, where it went,
# how long it waited and how it ended. Under `/operations` beside the reads the
# Spawns page uses with it; a sibling module so the operations package's hub
# file is untouched. Plan
# `2026-10-21-spawns-outrank-ci-and-builds-in-fleet-capacity-arbitration` Phase 5.
api_router.include_router(
    spawn_ledger.router, prefix="/operations", tags=["operations"]
)
# Session load reads — how long each work type holds a session slot, how many
# sessions each machine carries against its configured session budget, and how
# demanded slot-hours grow against the fleet's. Under `/operations` beside the
# spawn ledger the Session load page links back to; a sibling module for the
# same reason. Plan
# `2026-10-23-session-duration-by-work-type-and-per-device-session-load` Phase 5.
api_router.include_router(
    session_runs.router, prefix="/operations", tags=["operations"]
)
# Fleet device bindings — remove a roster machine's device rows from the
# caller's tenant (coord's per-tenant `DELETE /coord/devices/:id/tenant-binding`,
# once per id, with a per-id outcome). Under `/operations` so the active-tenant
# prefix rule covers it; a sibling module so the operations hub file is
# untouched. Plan
# `2026-11-15-stale-ci-hosts-and-devices-are-removable-from-the-web-console` Phase 1.
api_router.include_router(
    fleet_device_bindings.router, prefix="/operations", tags=["operations"]
)
# Plan & Prompt Library — versioned store for plans, prompts, investigation
# reports and handoffs (agent.work_artifacts). Phase 1 of
# ``2026-08-10-plan-and-prompt-library-in-web``.
#
# ⚠️ ORDER IS LOAD-BEARING: the scan-roots router MUST be included before
# ``plan_library.router``. That router declares ``GET /{artifact_id}`` under
# the same prefix, and FastAPI does not fall through on a failed path-param
# conversion, so ``GET /plan-library/scan-roots`` would otherwise be matched by
# ``/{artifact_id}`` and answered 422. Pinned by
# ``tests/test_plan_library_scan_roots.py``.
api_router.include_router(
    plan_library_scan_roots.router, prefix="/plan-library", tags=["plan-library"]
)
# The follow-up closure and anchor doors (``/edges/{edge_id}/anchors``,
# ``/edges/{edge_id}/resolution``, ``/followups/match``,
# ``/followups/reconcile``) — the same ordering rule, for the same reason: they
# must be registered before ``plan_library``'s ``/{artifact_id}/…`` routes.
# Pinned through this router by ``tests/test_plan_library_followups.py``.
api_router.include_router(
    plan_library_followups.router, prefix="/plan-library", tags=["plan-library"]
)
api_router.include_router(
    plan_library.router, prefix="/plan-library", tags=["plan-library"]
)
# Claude Code Session Repository — the permanent, queryable archive of
# interactive Claude Code sessions (agent.session_artifacts). Phase 4 of
# ``2026-08-26-claude-code-session-repository-in-qontinui-web``. Mounted as a
# first-class route rather than under ``/admin`` because its primary writer is
# the runner and its primary readers are agents, not the operator console.
api_router.include_router(
    session_repository.router,
    prefix="/session-repository",
    tags=["session-repository"],
)
# Helper-task portal proxy — coord-brokered human-judgment micro-tasks
# (helper-task-queue plan Phase 1.4). Any authenticated user, incl. helpers.
api_router.include_router(
    helper_tasks.router, prefix="/helper-tasks", tags=["helper-tasks"]
)
# Condition groups (regression tests) — tenant-user coord proxy.
api_router.include_router(conditions.router, prefix="/conditions", tags=["conditions"])
# Digital Twin Explorer (Phase 1) — coord-backed completeness matrix.
api_router.include_router(
    digital_twin.router, prefix="/digital-twin", tags=["digital-twin"]
)
# Build records (plan 2026-10-09-factory-built-product-portfolio-and-launch-kit,
# Phase 1) — the authed coord export proxy and the publish step. The frozen,
# unauthenticated copy is served by ``public.router`` at
# ``/public/build-records/{slug}``.
api_router.include_router(
    build_records.router, prefix="/build-records", tags=["build-records"]
)
# Project Overview — the business-leader surface (overview.*): the project
# settings, hand-written. Tenant-scoped on the active coord tenant, so the frontend attaches
# ``X-Qontinui-Active-Tenant`` to this prefix (``ACTIVE_TENANT_URL_PREFIXES``
# in ``frontend/src/services/http-client.ts``).
api_router.include_router(overview.router, prefix="/overview", tags=["overview"])
# The overview authoring contract (plan 2026-09-20-overview-authoring-layer):
# the resource catalog, the change log, and the generic CRUD routes the
# registry builds (the estimate among them). Same prefix, disjoint paths.
api_router.include_router(
    overview_authoring_router, prefix="/overview", tags=["overview"]
)
# Environments digital-twin — user-scoped management API + machine-key agent API.
api_router.include_router(devenv.router, prefix="/devenv", tags=["environments"])
api_router.include_router(
    devenv_agent.router, prefix="/devenv", tags=["environments-agent"]
)
# Identity-contract I3-web — PR -> responsible qontinui user(s) resolver.
api_router.include_router(
    identity_resolution.router, prefix="/identity", tags=["identity-resolution"]
)
# Device process logs proxy — read persisted process logs from the device's PG DB
api_router.include_router(
    runner_logs.router, prefix="/device-logs", tags=["device-logs"]
)
api_router.include_router(versions.router, prefix="/projects", tags=["versions"])
api_router.include_router(
    security_endpoints.router, prefix="/security", tags=["security"]
)
api_router.include_router(variables.router, tags=["variables"])
api_router.include_router(
    code_packages.router, prefix="/code-packages", tags=["code-packages"]
)
api_router.include_router(custom_functions.router, tags=["custom-functions"])
api_router.include_router(ai_prompts.router, tags=["ai-prompts"])
api_router.include_router(capture.router, prefix="/capture", tags=["capture-sessions"])
api_router.include_router(
    training_datasets.router, prefix="/datasets", tags=["training-datasets"]
)
api_router.include_router(recordings.router, prefix="/recordings", tags=["recordings"])
# Recording pipeline — process UI Bridge recordings into state machines
api_router.include_router(
    recording_pipeline.router,
    prefix="/recording-pipeline",
    tags=["recording-pipeline"],
)
api_router.include_router(extraction.router, tags=["extraction"])
api_router.include_router(
    runner_command_ws.router, prefix="/devices", tags=["device-command-websockets"]
)
api_router.include_router(
    runner_chat_ws.router, prefix="/devices", tags=["device-chat-websockets"]
)
api_router.include_router(
    runner_terminal_ws.router,
    prefix="/devices",
    tags=["device-terminal-websockets"],
)
api_router.include_router(runner_chat.router, prefix="/devices", tags=["device-chat"])
api_router.include_router(chat_sessions.router, tags=["chat-sessions"])
api_router.include_router(runner_status_ws.router, tags=["device-status-websockets"])
api_router.include_router(rag_builder.router, prefix="/rag", tags=["rag-builder"])
api_router.include_router(
    rag_dashboard.router, prefix="/projects", tags=["rag-dashboard"]
)
api_router.include_router(issues.router, prefix="/issues", tags=["issues"])
api_router.include_router(execution.router, prefix="/execution", tags=["execution"])
# Drift report endpoints: a platform-admin proxy to the co-located runner.
# See: app/api/v1/endpoints/runs_drift.py
api_router.include_router(runs_drift.router, prefix="/runs", tags=["runs-drift"])
api_router.include_router(
    discoveries.router, prefix="/discoveries", tags=["discoveries"]
)
# Unified task runs - the single endpoint for all task types
api_router.include_router(task_runs.router, prefix="/task-runs", tags=["task-runs"])
# Render logging for development debugging (disabled in production)
api_router.include_router(
    render_logs.router, prefix="/render-logs", tags=["render-logs"]
)
# The served-routes inventory coord's route-serving observer reads instead of
# probing each route with its documented verb. Public, and hidden from the
# schema (it counts itself in its own hidden_count). Plan
# 2026-09-25-route-serving-observer-probes-mutating-routes-with-their-documented-verb.
api_router.include_router(
    served_routes.router, prefix="/meta", tags=["meta"], include_in_schema=False
)
# UI Bridge state discovery and management
api_router.include_router(ui_bridge_states.router, tags=["ui-bridge-states"])
# Training data export endpoints (S3 and local filesystem)
api_router.include_router(exports.router, prefix="/exports", tags=["exports"])
# Element annotations (project-scoped)
api_router.include_router(
    element_annotations.router, prefix="/projects", tags=["element-annotations"]
)
# Training jobs (ML training pipeline)
api_router.include_router(training.router, prefix="/training", tags=["training"])
# Batch import annotations from folder
api_router.include_router(
    batch_import.router, prefix="/annotations", tags=["batch-import"]
)
# Unified state discovery results (from any source: Playwright, UI Bridge, etc.)
api_router.include_router(
    state_discovery_results.router, tags=["state-discovery-results"]
)
# Template capture (click-to-template system)
api_router.include_router(
    template_capture.router, prefix="/template-capture", tags=["template-capture"]
)
# Finding category configurations (per-user, auto-seeded)
api_router.include_router(
    finding_categories.router,
    prefix="/finding-categories",
    tags=["finding-categories"],
)
# Workflow step types, GUI action types, and phases (per-user, auto-seeded)
api_router.include_router(
    workflow_step_types.router,
    prefix="/workflow-config",
    tags=["workflow-config"],
)
# Skills (user-created parameterized step templates)
api_router.include_router(skills.router, prefix="/skills", tags=["skills"])
# Agent text units — the kind-discriminated `.claude/` corpus (commands, skills)
api_router.include_router(
    agent_text_units.router, prefix="/agent-text-units", tags=["agent-text-units"]
)
# Thin compatibility alias over the same corpus, kind='command'. A runner built
# before the text-unit cutover still calls it; delete once none do.
api_router.include_router(
    agent_commands.router, prefix="/agent-commands", tags=["agent-commands"]
)
# Unified workflows (workflow definitions - source of truth)
api_router.include_router(
    unified_workflows.router, prefix="/unified-workflows", tags=["unified-workflows"]
)
# Workflow dispatch — user-triggered routing to server-mode runners
api_router.include_router(
    workflow_dispatch.router, prefix="/workflows", tags=["workflow-dispatch"]
)
# Fleet-fresh P4 — freshness-aware test-host resolution
api_router.include_router(
    fleet_dispatch.router, prefix="/dispatch", tags=["fleet-dispatch"]
)
# Fleet-fresh P5 — app config editor + test-host designation (coord.test_targets)
api_router.include_router(fleet_targets.router, prefix="/fleet", tags=["fleet-targets"])
# Agent-registry proxy — per-user agent enable/disposition prefs (coord-backed)
api_router.include_router(
    agent_registry.router, prefix="/agent-registry", tags=["agent-registry"]
)
# Agent-registry catalog + tenant-admin spawn switch (plan
# 2026-11-24-tenant-admins-switch-agent-spawns-off-per-agent-type Phase 7)
api_router.include_router(
    agent_registry_admin_switch.router,
    prefix="/agent-registry",
    tags=["agent-registry"],
)
# Scheduled workflow runs (cron-driven dispatch via celery-beat / redbeat)
api_router.include_router(
    scheduled_runs.router,
    prefix="/scheduled-runs",
    tags=["scheduled-runs"],
)
# Tenant agentic memory — write/query/supersede/stats over
# coord.memory_records (plan 2026-07-10-tenant-agentic-memory, Phase 1).
api_router.include_router(memory.router, prefix="/memory", tags=["memory"])
# Content-addressed image store — web.image_assets + web.image_slot_candidates
# under the memory endpoints' device-JWT tenant (plan
# 2026-10-13-image-generation-and-visual-judgment, Phase 13).
api_router.include_router(
    image_assets.router, prefix="/image-assets", tags=["image-assets"]
)
# The taste inbox — web.taste_pairs + web.taste_settings: pairwise image labels
# over the image store, read and pushed under the same device-JWT tenant,
# labelled by coord-tenant admins (plan
# 2026-10-13-image-generation-and-visual-judgment, Phase 23).
api_router.include_router(taste.router, prefix="/taste", tags=["taste"])
# The design reference library — the design_refs schema: captured third-party
# web examples with descriptions and perception judgements, tenant-scoped under
# the memory credential (plan
# 2026-11-13-design-reference-library-stores-described-web-examples-for-any-project-to-query,
# Phase 1). No public route: public serving is Phase 6.
api_router.include_router(
    design_refs.router, prefix="/design-refs", tags=["design-refs"]
)
# The presentation scope — web.presentation_scopes: the first-party owners and
# confidential terms the console's presentation lens redacts by, read by any
# member of the active project and written by its admins (plan
# 2026-10-23-console-presentation-spaces, Phase 1, D3.3).
api_router.include_router(
    presentation.router, prefix="/presentation", tags=["presentation"]
)
# Library items (checks, check groups, shell commands, API requests, contexts, macros, prompt snippets)
api_router.include_router(library.router, prefix="/library", tags=["library"])
# Error monitor entries
api_router.include_router(
    error_monitor.router, prefix="/error-monitor", tags=["error-monitor"]
)
# Screenshot proxy (serves verification screenshots from runner's .dev-logs)
api_router.include_router(
    screenshots.router, prefix="/screenshots", tags=["screenshots"]
)
# Constraint engine proxy (forwards to runner HTTP API)
api_router.include_router(
    constraints.router, prefix="/constraints", tags=["constraints"]
)
# Feedback scores (Opik integration — quality metrics on runs and actions)
api_router.include_router(feedback_scores.router, tags=["feedback-scores"])
# Prompt versions (Opik integration — prompt template version history and diff)
api_router.include_router(prompt_versions.router, tags=["prompt-versions"])
# Evaluation datasets and experiments (Opik integration — dataset management and experiment tracking)
api_router.include_router(evaluation.router, prefix="/evaluation", tags=["evaluation"])
# Workflow events (runner-to-cloud event ingestion for push notifications)
api_router.include_router(events.router, prefix="/events", tags=["events"])
# Phase results (server-mode runner phase-completion history)
api_router.include_router(
    phase_results.router, prefix="/phase-results", tags=["phase-results"]
)
# Clipboard sync relay (cross-device clipboard sharing)
api_router.include_router(clipboard.router, prefix="/clipboard", tags=["clipboard"])
# Project proposals: what visitors send in from the public sign-up page. POST
# needs no account; GET is the superusers' list.
api_router.include_router(
    project_proposals.router,
    prefix="/project-proposals",
    tags=["project-proposals"],
)
# Client telemetry: the browser beacon's same-origin ingest and coord's window
# read (plan 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry).
# The ingest path is app.core.log_sanitizer.CLIENT_TELEMETRY_INGEST_PATH, which
# the request logs skip; a test pins the two equal.
api_router.include_router(
    client_telemetry.router, prefix="/client-telemetry", tags=["client-telemetry"]
)
# File sharing (cross-device file upload/download)
api_router.include_router(files_sharing.router, prefix="/files", tags=["files-sharing"])
# Device bridge (cloud relay for physical mobile device UI Bridge connections)
api_router.include_router(
    device_bridge_ws.router, prefix="/device-bridge", tags=["device-bridge"]
)
# Saved per-tab lists of a runner's open sessions, kept 14 days (the /sessions
# console). The capture relays GET /terminal-layout through the same runner
# relay as the device bridge (app/services/runner_relay.py).
api_router.include_router(
    saved_session_lists.router,
    prefix="/saved-session-lists",
    tags=["saved-session-lists"],
)
# Agent sessions observability — Side D / Phase 4 of plan
# coord-agent-session-id-tracking.md. Lists sessions from
# coord.agent_sessions + per-session lineage timeline.
api_router.include_router(
    agent_sessions.router, prefix="/admin", tags=["admin-agent-sessions"]
)
# Prompt-injection audit log — Phase 4 of the Unified Coord Prompt-Injection
# Audit Log plan. Proxies coord GET /coord/prompt-injections[/{id}].
api_router.include_router(
    prompt_injections.router, prefix="/admin", tags=["admin-prompt-injections"]
)
# Superuser gates & rollout dashboard — proxies coord GET /coord/dev-overview.
# NOTE: no prefix — the route already starts with /admin-dev, so the final
# path is /api/v1/admin-dev/overview (it must NOT inherit agent_sessions'
# /admin prefix).
api_router.include_router(admin_dev.router, tags=["admin-dev"])
# Operator label write for the overlord intervention ledger (plan
# 2026-10-01-overlord-session-supervisor-..., Phase 2b).
api_router.include_router(
    overlord_labels.router, prefix="/admin/coord/overlord", tags=["overlord"]
)

# Cloud-control extension hook — no-op when no cloud-control package has
# registered any route extensions. Cloud-control's
# qontinui_cloud_control/__init__.py registers its routers via
# add_route_registrar(); this call fires those registrars onto api_router.
register_cloud_extensions(api_router)
