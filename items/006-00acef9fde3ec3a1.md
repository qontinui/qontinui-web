# Item 6: `00acef9fde3ec3a1` (conflict)

Both sides changed this place.

- File: `backend/tests/shard-durations.json`, line 26 of the result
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
  "tests/services/runner/test_dispatch_and_wait.py": 0.1,
  "tests/services/runner/test_mobile_terminal_unsubscribe.py": 17.3,
  "tests/services/runner/test_register_pubsub_sharing.py": 0.1,
  "tests/services/runner/test_runner_selector.py": 0.0,
```

## Landed (the default branch)

```
  "tests/services/runner/test_dispatch_and_wait.py": 0.2,
  "tests/services/runner/test_mobile_terminal_unsubscribe.py": 0.0,
  "tests/services/runner/test_register_pubsub_sharing.py": 0.3,
  "tests/services/runner/test_runner_selector.py": 0.1,
```

## Lane (the released commit)

```
  "tests/services/runner/test_dispatch_and_wait.py": 14.6,
  "tests/services/runner/test_mobile_terminal_unsubscribe.py": 0.0,
  "tests/services/runner/test_register_pubsub_sharing.py": 0.2,
  "tests/services/runner/test_runner_selector.py": 0.8,
```

## Resolved (what the closer made of it)

```
  "tests/middleware/test_rate_limit_refusal_names_its_lane.py": 10.5,
  "tests/middleware/test_uvicorn_trusted_proxy_cidrs.py": 0.1,
  "tests/services/runner/test_device_selector_resolve_and_dispatch.py": 0.1,
>>> from here
  "tests/services/runner/test_dispatch_and_wait.py": 0.2,
  "tests/services/runner/test_mobile_terminal_unsubscribe.py": 0.0,
  "tests/services/runner/test_register_pubsub_sharing.py": 0.3,
  "tests/services/runner/test_runner_selector.py": 0.1,
<<< to here
  "tests/services/runner/test_send_gate_liveness.py": 0.1,
  "tests/services/test_cognito_identity_resolution.py": 0.0,
  "tests/services/test_cognito_invitation.py": 0.0,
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
