# Item 37: `132eeaa76f3cffed` (conflict)

Both sides changed this place.

- File: `backend/tests/shard-durations.json`, line 344 of the result
- Plan of the lane side: `2026-12-30-repair-web-shard-durations`
- Released commit `eb4313199a6dd92e12fa3411d120dacd94bcede7`, now `fd0aea3db2a881eed1f19724933ca775b3670923`
- The other side was written by:
- `b03716d2c66f` test: refresh the shard durations from the 2026-12-30 nightly, landed

## Message of the lane commit

```
test: refresh the shard durations so the headroom alarm measures a fair deal

`Run Tests shard headroom` was red twice on one commit (runs 52669454351 and
52679375481: slowest/fastest 2.05x and 2.14x, limit 2x), and on the nightlies
of 2026-12-25 and 2026-12-27. All ten shards were green each time.

The committed map lacks 52 of the 750 collected test files. The splitter
prices such a file at its test count times the class median. For
test_acctwin_01_migration.py that is 446 s; it takes 13 s. It is the heaviest
file in the deal, so shard 1 is handed little else and finished first in
each of those runs. Dealing the 750 files with the splitter's own functions puts every file
in the shard it really ran in.

This commits the map that run 52679375481 proposed, unchanged. Priced with the
measured times of four runs, fixed setup per shard included, the new deal's slowest/fastest is 1.00 to 1.24
(old deal: 1.33 to 2.02). The first figure is the run the map comes from.

Plan: 2026-12-30-repair-web-shard-durations delivers: complete

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
Change-Id: I475626586c1b1ba27ab751784e248bc952d2ef55
Session-Id: 51bbed9a-dfbd-459b-a546-0b5fa1362a5a
Session-Name: fabled-elm-minnow
Rebased-By: 2d767b0e-f86a-432e-a44b-94ac6c53dfd6

```

## Before (what both sides started from)

```
  "tests/test_fpl_01_fleet_placement_plans_migration.py": 0.2,
  "tests/test_fpl_02_fleet_machine_hourly_migration.py": 15.9,
  "tests/test_fpl_02b_fleet_machine_hourly_tenant_key_migration.py": 7.5,
  "tests/test_fpl_03_verification_runs_migration.py": 18.6,
  "tests/test_gate_arming_01_migration.py": 7.9,
  "tests/test_gate_arming_02_migration.py": 4.2,
  "tests/test_gatecorr_01_coord_gate_corrections_migration.py": 28.7,
  "tests/test_gatecorr_02_replacement_gate_index_migration.py": 6.0,
  "tests/test_git_ref_events_default_branch_push_01_migration.py": 12.6,
  "tests/test_gitleaks_harness_guard.py": 2.5,
  "tests/test_global_state_assertions_gate.py": 25.2,
  "tests/test_historical_routes_retired.py": 12.9,
```

## Landed (the default branch)

```
  "tests/test_fpl_01_fleet_placement_plans_migration.py": 0.1,
  "tests/test_fpl_02_fleet_machine_hourly_migration.py": 15.7,
  "tests/test_fpl_02b_fleet_machine_hourly_tenant_key_migration.py": 4.6,
  "tests/test_fpl_03_verification_runs_migration.py": 18.8,
  "tests/test_gate_arming_01_migration.py": 4.0,
  "tests/test_gate_arming_02_migration.py": 6.8,
  "tests/test_gatecorr_01_coord_gate_corrections_migration.py": 46.8,
  "tests/test_gatecorr_02_replacement_gate_index_migration.py": 5.3,
  "tests/test_git_ref_events_default_branch_push_01_migration.py": 10.1,
  "tests/test_gitleaks_harness_guard.py": 4.6,
  "tests/test_global_state_assertions_gate.py": 27.1,
  "tests/test_health_redis.py": 0.1,
  "tests/test_historical_routes_retired.py": 18.7,
```

## Lane (the released commit)

```
  "tests/test_fpl_01_fleet_placement_plans_migration.py": 0.2,
  "tests/test_fpl_02_fleet_machine_hourly_migration.py": 19.3,
  "tests/test_fpl_02b_fleet_machine_hourly_tenant_key_migration.py": 4.6,
  "tests/test_fpl_03_verification_runs_migration.py": 21.0,
  "tests/test_gate_arming_01_migration.py": 7.6,
  "tests/test_gate_arming_02_migration.py": 8.7,
  "tests/test_gatecorr_01_coord_gate_corrections_migration.py": 47.4,
  "tests/test_gatecorr_02_replacement_gate_index_migration.py": 6.8,
  "tests/test_git_ref_events_default_branch_push_01_migration.py": 11.3,
  "tests/test_gitleaks_harness_guard.py": 2.4,
  "tests/test_global_state_assertions_gate.py": 28.2,
  "tests/test_health_redis.py": 0.1,
  "tests/test_historical_routes_retired.py": 17.8,
```

## Resolved (what the closer made of it)

```
  "tests/test_fleet_targets_command_normalization.py": 0.2,
  "tests/test_fleet_targets_designation_via_coord.py": 0.6,
  "tests/test_forbidden_public_schema_gate.py": 0.1,
>>> from here
  "tests/test_fpl_01_fleet_placement_plans_migration.py": 0.1,
  "tests/test_fpl_02_fleet_machine_hourly_migration.py": 15.7,
  "tests/test_fpl_02b_fleet_machine_hourly_tenant_key_migration.py": 4.6,
  "tests/test_fpl_03_verification_runs_migration.py": 18.8,
  "tests/test_gate_arming_01_migration.py": 4.0,
  "tests/test_gate_arming_02_migration.py": 6.8,
  "tests/test_gatecorr_01_coord_gate_corrections_migration.py": 46.8,
  "tests/test_gatecorr_02_replacement_gate_index_migration.py": 5.3,
  "tests/test_git_ref_events_default_branch_push_01_migration.py": 10.1,
  "tests/test_gitleaks_harness_guard.py": 4.6,
  "tests/test_global_state_assertions_gate.py": 27.1,
  "tests/test_health_redis.py": 0.1,
  "tests/test_historical_routes_retired.py": 18.7,
<<< to here
  "tests/test_identity_link_github_hook.py": 0.0,
  "tests/test_identity_resolver.py": 0.2,
  "tests/test_image_assets_01_migration.py": 5.9,
```

## Hints for this file

- original: `"tests/api/test_analytics_counts_recorded_rows.py": 3.2,` (needed 1 times, there 0)
- original: `"tests/api/test_audit_actor_dual_auth.py": 22.4,` (needed 1 times, there 0)
- original: `"tests/api/test_co_pilot_activity.py": 17.5,` (needed 1 times, there 0)
- original: `"tests/api/test_code_packages_routes.py": 3.0,` (needed 1 times, there 0)
- original: `"tests/api/test_device_connections_endpoint.py": 0.1,` (needed 1 times, there 0)
- original: `"tests/api/test_device_identity_endpoint.py": 0.1,` (needed 1 times, there 0)
- original: `"tests/api/test_download_counter_removed.py": 0.1,` (needed 1 times, there 0)
- original: `"tests/api/test_phase_result_ingestion.py": 3.4,` (needed 1 times, there 0)
- original: `"tests/api/test_project_share_route.py": 1.2,` (needed 1 times, there 0)
- original: `"tests/api/test_rag_generate_description_runner.py": 0.0,` (needed 1 times, there 0)
- original: `"tests/api/test_runner_dispatch_routes.py": 4.1,` (needed 1 times, there 0)
- original: `"tests/api/test_ui_bridge_states_routes.py": 12.3,` (needed 1 times, there 0)
- original: `"tests/api/test_variables_project_id_validation.py": 0.1,` (needed 1 times, there 0)
- original: `"tests/middleware/test_rate_limit_key_functions.py": 43.7,` (needed 1 times, there 0)
- original: `"tests/middleware/test_rate_limit_refusal_names_its_lane.py": 14.2,` (needed 1 times, there 0)
- original: `"tests/middleware/test_uvicorn_trusted_proxy_cidrs.py": 0.0,` (needed 1 times, there 0)
- original: `"tests/services/runner/test_dispatch_and_wait.py": 14.6,` (needed 1 times, there 0)
- original: `"tests/services/runner/test_register_pubsub_sharing.py": 0.2,` (needed 1 times, there 0)
- original: `"tests/services/runner/test_runner_selector.py": 0.8,` (needed 1 times, there 0)
- original: `"tests/services/test_cognito_identity_resolution.py": 0.1,` (needed 1 times, there 0)
- original: `"tests/services/test_cognito_jwks.py": 3.4,` (needed 1 times, there 0)
- original: `"tests/services/test_coord_jwks.py": 2.1,` (needed 1 times, there 0)
- original: `"tests/services/test_email_templates_exist.py": 4.6,` (needed 1 times, there 0)
- original: `"tests/test_acctconsent_01_account_tenant_consents_migration.py": 50.7,` (needed 1 times, there 0)
- original: `"tests/test_acctwin_01_migration.py": 12.8,` (needed 1 times, there 0)
- original: `"tests/test_active_tenant_prefix_drift_guard.py": 56.5,` (needed 1 times, there 0)
- original: `"tests/test_admin_dev_overview_swr.py": 1.6,` (needed 1 times, there 0)
- original: `"tests/test_agent_action_exceptions_01_create_migration.py": 29.4,` (needed 1 times, there 0)
- original: `"tests/test_agent_commands_alias_api.py": 3.1,` (needed 1 times, there 0)
- original: `"tests/test_agent_launch_01_agent_launch_dispatches_migration.py": 19.6,` (needed 1 times, there 0)
- original: `"tests/test_agent_questions_alert_episode_01_migration.py": 5.2,` (needed 1 times, there 0)
- original: `"tests/test_agent_questions_alert_id_idx_01_migration.py": 11.7,` (needed 1 times, there 0)
- original: `"tests/test_agent_registry_02_admin_ceiling_migration.py": 26.3,` (needed 1 times, there 0)
- original: `"tests/test_agent_registry_admin_surface.py": 1.4,` (needed 1 times, there 0)
- original: `"tests/test_agent_registry_admin_switch.py": 1.1,` (needed 1 times, there 0)
- original: `"tests/test_agent_registry_effective_view.py": 0.9,` (needed 1 times, there 0)
- original: `"tests/test_agent_sessions_coord_proxy.py": 0.6,` (needed 1 times, there 0)
- original: `"tests/test_agent_text_unit_defaults_api.py": 5.1,` (needed 1 times, there 0)
- original: `"tests/test_agent_text_unit_import.py": 6.5,` (needed 1 times, there 0)
- original: `"tests/test_agent_text_unit_index_api.py": 5.3,` (needed 1 times, there 0)
