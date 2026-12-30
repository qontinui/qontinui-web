Lane `qontinui/qontinui-web/auto-3` batch 1: 13 released plan range(s), rebased onto `main` dabc7f65c290.

Plan: 2026-12-26-a-failed-personal-organization-insert-rolls-back-the-new-cognito-user-but-returns-it delivers: complete
Plan: 2026-12-26-websocket-auth-temporary-failure-close-code-and-hermetic-test-env phases: 1,2
Plan: 2026-12-26-followup-qontinui-web-late-cancel-animation-frame delivers: complete
Plan: 2026-12-27-configured-search-regions-name-the-right-monitor-and-carry-an-id phases: 1
Plan: 2026-12-27-presentation-mode-withholds-titles-that-name-an-open-advisory delivers: complete
Plan: 2026-12-27-twin-map-row-for-advisory-exposure delivers: complete
Plan: 2026-12-10-closed-session-warm-output-outlives-its-cold-copy-and-pins-the-tenant-at-quota phases: 3
Plan: 2026-11-07-the-marketplace-install-and-publish-requests-match-the-api-contract phases: 1
Plan: 2026-12-28-web-key-cache-survives-coord-outage phases: 1,2,3
Plan: 2026-12-29-cognito-signing-keys-have-a-maximum-age delivers: complete

Resolves-Followup: ab90f1a5-da68-4dca-8cca-484c2a8e9257

## Per-plan review (D7)

| Plan | Commits (by trailer, after rebase) | Review finding id | Verification banner | Released |
|---|---|---|---|---|
| `2026-12-26-a-failed-personal-organization-insert-rolls-back-the-new-cognito-user-but-returns-it` | 1 commit(s) carrying `Plan: 2026-12-26-a-failed-personal-organization-insert-rolls-back-the-new-cognito-user-but-returns-it` | `review-arm:ff5272f9-641c-4e9e-9762-ac3979ad5f2d@440ad78b44f55bac92badc8b84e1798069760a24` | `full backend suite in 11 file shards, every test file once, tree of head 262929aa5: tests_ran=16996` | 2026-12-26T05:16:33Z at `262929aa517d` |
| `2026-12-26-websocket-auth-temporary-failure-close-code-and-hermetic-test-env` | 3 commit(s) carrying `Plan: 2026-12-26-websocket-auth-temporary-failure-close-code-and-hermetic-test-env` | `review-arm:133dd755-ca24-43f7-9f44-46c374459222@13e4dd88a2f2a8747d82ed7bf72157dbbf55094e` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=2541 skipped=0 runner_exit=0 min_tests=none` | 2026-12-26T08:30:19Z at `13e4dd88a2f2` |
| `2026-12-26-followup-qontinui-web-late-cancel-animation-frame` | 1 commit(s) carrying `Plan: 2026-12-26-followup-qontinui-web-late-cancel-animation-frame` | `review-arm:9c76f8cc-3193-4516-b6e4-d5f0a717d0a2@58c176c99` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=21323 skipped=16 runner_exit=0 min_tests=none` | 2026-12-26T10:03:55Z at `58c176c998bd` |
| `2026-12-27-configured-search-regions-name-the-right-monitor-and-carry-an-id` | 1 commit(s) carrying `Plan: 2026-12-27-configured-search-regions-name-the-right-monitor-and-carry-an-id` | `review-arm:9cbd930e-0256-4cf6-b5f4-35a1422ef4ae@9d762e1c03b4a6c84f891d9158ee1872a85fa3f9` | `================= 22 passed, 31 warnings in 85.44s (0:01:25) ==================` | 2026-12-27T04:39:30Z at `9d762e1c03b4` |
| `2026-12-27-presentation-mode-withholds-titles-that-name-an-open-advisory` | 1 commit(s) carrying `Plan: 2026-12-27-presentation-mode-withholds-titles-that-name-an-open-advisory` | `review-arm:42725c33-28f0-4566-9ad6-d979fcf9e63d@b31a251b0b548d318720a11747e23fe7c98f8b53` | `test-verify: verdict=VERIFIED repo=clone runner=vitest tests_ran=21366 skipped=8 runner_exit=0 min_tests=20000` | 2026-12-27T18:07:13Z at `d7d30c45d691` |
| `2026-12-27-twin-map-row-for-advisory-exposure` | 4 commit(s) carrying `Plan: 2026-12-27-twin-map-row-for-advisory-exposure` | `review-arm:42725c33-28f0-4566-9ad6-d979fcf9e63d@b31a251b0b548d318720a11747e23fe7c98f8b53` | `test-verify: verdict=VERIFIED repo=clone runner=vitest tests_ran=21370 skipped=8 runner_exit=0 min_tests=20000` | 2026-12-27T18:07:32Z at `b31a251b0b54` |
| `2026-12-27-twin-map-row-for-advisory-exposure` | 4 commit(s) carrying `Plan: 2026-12-27-twin-map-row-for-advisory-exposure` | `review-arm:42725c33-28f0-4566-9ad6-d979fcf9e63d@aa6f96fe0209a3bf12e4fef67882cb9666e01a8b` | `test-verify: verdict=VERIFIED repo=clone runner=vitest tests_ran=21371 skipped=8 runner_exit=0 min_tests=20000` | 2026-12-27T22:34:56Z at `aa6f96fe0209` |
| `2026-12-27-twin-map-row-for-advisory-exposure` | 4 commit(s) carrying `Plan: 2026-12-27-twin-map-row-for-advisory-exposure` | `review-arm:42725c33-28f0-4566-9ad6-d979fcf9e63d@6c7bd0aebdcb982a7f8b0a5f0cd63a15c4391c08` | `test-verify: verdict=VERIFIED repo=clone runner=vitest tests_ran=21373 skipped=8 runner_exit=0 min_tests=20000` | 2026-12-28T00:51:36Z at `6c7bd0aebdcb` |
| `2026-12-10-closed-session-warm-output-outlives-its-cold-copy-and-pins-the-tenant-at-quota` | 1 commit(s) carrying `Plan: 2026-12-10-closed-session-warm-output-outlives-its-cold-copy-and-pins-the-tenant-at-quota` | `review-arm:193cd86f-53e1-4640-afb0-f2ddcf2638f8@06703a1180f61dfdc0b82393a6d5ee71c91253f8` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=21379 skipped=16 runner_exit=0 min_tests=none` | 2026-12-28T08:10:18Z at `06703a1180f6` |
| `2026-11-07-the-marketplace-install-and-publish-requests-match-the-api-contract` | 1 commit(s) carrying `Plan: 2026-11-07-the-marketplace-install-and-publish-requests-match-the-api-contract` | `review-arm:d26a2007-45e4-421b-875a-1a8e31cdb349@8ec035ae062cc808eb74018f929211e9b1f19f48` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=108 skipped=0 runner_exit=0 min_tests=none` | 2026-12-28T19:40:44Z at `8ec035ae062c` |
| `2026-11-07-the-marketplace-install-and-publish-requests-match-the-api-contract` | 1 commit(s) carrying `Plan: 2026-11-07-the-marketplace-install-and-publish-requests-match-the-api-contract` | `review-arm:d26a2007-45e4-421b-875a-1a8e31cdb349@8ec035ae062cc808eb74018f929211e9b1f19f48` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=108 skipped=0 runner_exit=0 min_tests=none` | 2026-12-28T19:44:09Z at `8ec035ae062c` |
| `2026-12-28-web-key-cache-survives-coord-outage` | 11 commit(s) carrying `Plan: 2026-12-28-web-key-cache-survives-coord-outage` | `review-arm:3daef18f-41c3-4d7f-bb0c-503345c9203c@bcede0e59e469fc7221e5ac007b84448ee27aa0d` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=569 skipped=0 runner_exit=0 min_tests=none` | 2026-12-29T07:22:42Z at `bcede0e59e46` |
| `2026-12-29-cognito-signing-keys-have-a-maximum-age` | 3 commit(s) carrying `Plan: 2026-12-29-cognito-signing-keys-have-a-maximum-age` | `review-arm:e5131baf-12f0-44ab-bd2b-4958dd4b0f67@e6ec20174b986016aebbed337ad3c8abb0469cc4` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=21468 skipped=8 runner_exit=0 min_tests=none` | 2026-12-29T14:09:37Z at `e6ec20174b98` |

## Rebase proof (D4 step 2)

The closer rebased the batch by hand. Every commit is still there, in order, with its author and message. These changed, and were reviewed as `review-arm:53a71143-6be6-42e2-a964-c2357c8a03f7@4e8e1c7d10f966ced1cbe4b717921adeeb9cfd9d`:

- chore: lane regen refusal ratchet
- fix: answer an unreadable Cognito key set with a retryable 503

Every difference from a plain rebase, and the test that would fail if it were wrong (all texts and answers: `refs/lanes/auto-3/resolved/1`):

| Item | Kind | Plan | File | Commit | Test |
|---|---|---|---|---|---|
| `22dc52991d8de60d` | conflict | `2026-12-28-web-key-cache-survives-coord-outage` | `backend/tests/test_refusal_ratchet.py` | `44a2c1e6887e` | backend/tests/test_refusal_ratchet.py::test_bare_refusal_count_matches_baseline |
| `2186463fadd2db21` | conflict | `2026-12-29-cognito-signing-keys-have-a-maximum-age` | `backend/tests/test_refusal_ratchet.py` | `4a9e2faee1e9` | backend/tests/test_refusal_ratchet.py::test_bare_refusal_count_matches_baseline |

Full verification of this tree: `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=260 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=13 skipped=2 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=191 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=40 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=26 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=27 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=181 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1283 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=325 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=822 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=546 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=666 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=480 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=908 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=767 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=798 skipped=2 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=625 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=156 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1024 skipped=5 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1224 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=437 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=451 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=601 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=463 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=402 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=479 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=894 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=494 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=446 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=986 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=494 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=628 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=626 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=647 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=615 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=486 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=260 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3675 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3746 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3592 skipped=7 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3564 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3787 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3887 skipped=0 runner_exit=0 min_tests=none`

`git range-diff 8005302fd43b..9b41524d8ccf dabc7f65c290..4e8e1c7d10f9`:

```
 1:  bcfa3f27b !  1:  a25b09367 fix: fail a first sign-in whose personal organization cannot be created
    @@ Commit message
         Session-Name: resume-unit-a9f4cf5d-follow-up-8e99a6c0
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: async def get_current_user_from_ws(
 2:  d08324407 !  2:  9a1bb9f15 fix: close a socket as a temporary failure when login cannot be checked
    @@ Commit message
         Session-Name: resume-unit-e14fa4bc-follow-up-d4b455c1
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: async def get_current_user_from_ws(
    @@ backend/app/api/v1/endpoints/runner_command_ws.py: async def websocket_runner_co
                  return
     
      ## backend/app/api/v1/endpoints/runner_status_ws.py ##
    -@@ backend/app/api/v1/endpoints/runner_status_ws.py: from app.config.redis_config import get_redis
    +@@ backend/app/api/v1/endpoints/runner_status_ws.py: from app.config.redis_config import RedisConfig
      from app.core.config import settings
    - from app.core.redis_pubsub import release_pubsub
    + from app.core.redis_pubsub import listen, release_pubsub, subscribe
      from app.crud import runner_crud
     +from app.websockets.auth_failure import classify_ws_auth_failure
      from app.websockets.safe_send import (
 3:  5c905b708 !  3:  020c265e7 test: keep the shell's coord address out of backend tests
    @@ Commit message
         Rebased-By: 133dd755-ca24-43f7-9f44-46c374459222
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/core/config.py ##
     @@ backend/app/core/config.py: class Settings(BaseSettings):
 4:  9943466a9 !  4:  4614b23c1 test: follow a Cognito outage to the socket's close frame
    @@ Commit message
         Rebased-By: 133dd755-ca24-43f7-9f44-46c374459222
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/tests/test_user_session_terminal_end.py ##
     @@ backend/tests/test_user_session_terminal_end.py: from fastapi import HTTPException
 5:  589375ef5 !  5:  ddfa6f0b2 fix: keep cancelAnimationFrame callable after a test file's jsdom is gone
    @@ Commit message
         Rebased-By: 9c76f8cc-3193-4516-b6e4-d5f0a717d0a2
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## frontend/src/test/lateAnimationFrameCancel.test.ts (new) ##
     @@
 6:  40cd02c8b !  6:  85af743f9 fix: an extracted image is searched on the monitor it was taken from
    @@ Commit message
         Session-Name: post-merge-qontinui#169
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/services/json_validator.py ##
     @@ backend/app/services/json_validator.py: class JSONConfigValidator:
 7:  dcc479ba8 !  7:  cd3d1aaee fix: presentation mode withholds titles about security advisories
    @@ Commit message
         Session-Name: dig-twin-2-left
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: is not a safety control — the co-pilot banner's "Disable for this account" is
 8:  c11d30307 !  8:  40ee59cc1 fix: Twin map drawer names the ecosystems and the migration head
    @@ Commit message
         Session-Name: dig-twin-2-left
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## frontend/specs/pages/digital-twin/state-machine.derived.json ##
     @@
 9:  3e693b434 !  9:  4a6ce9cd4 feat: Twin map — the dependency row names advisory exposure and its plan
    @@ Commit message
         Session-Name: dig-twin-2-left
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## frontend/src/app/(app)/digital-twin/_lib/subspaces.manifest.json ##
     @@
10:  0ba7ddaf7 ! 10:  11816b495 fix: blind twin parts are no longer all called disabled or unconfigured
    @@ Commit message
         Session-Name: dig-twin-2-left
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/api/v1/endpoints/digital_twin.py ##
     @@ backend/app/api/v1/endpoints/digital_twin.py: _LAST_DECLARED: list[dict[str, Any]] | None = None
11:  ce710ccf5 ! 11:  376623e71 fix: the drawer calls no twin part in sync at a coverage of 0
    @@ Commit message
         Session-Name: dig-twin-2-left
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts ##
     @@ frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts: describe("summarizeVerdict — delivery instance", () => {
12:  b20c337b5 ! 12:  1a5fa0e26 fix: read a closed session's terminal output from the archive
    @@ Commit message
         Session-Name: resume-unit-3d305acc-start-in-a-133eb24d
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## frontend/src/components/session-repository/SessionArtifactDetail.tsx ##
     @@ frontend/src/components/session-repository/SessionArtifactDetail.tsx: export function SessionArtifactDetail({ artifactId }: { artifactId: string }) {
13:  1c475cc63 ! 13:  4d4ca6ba4 fix: marketplace install, uninstall and publish send what the API accepts
    @@ Commit message
         Session-Name: resume-vet-imp-sweep-spaceship-e520c22c
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/api/v1/endpoints/code_packages.py ##
     @@ backend/app/api/v1/endpoints/code_packages.py: from app.schemas.code_package import (
14:  a23d712e4 ! 14:  8b7e153e1 refactor: move the single flight's running-task part into SingleFlight
    @@ Commit message
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/core/single_flight_cache.py ##
     @@
15:  4fb60b66e ! 15:  2820c7087 fix: device tokens keep verifying through a key-endpoint outage
    @@ Commit message
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/core/single_flight_cache.py ##
     @@ backend/app/core/single_flight_cache.py: everyone who asks while it runs. :class:`SingleFlightCache` is built for reads
16:  f461fc598 ! 16:  818ca3044 docs: say how to wait on a single flight's task
    @@ Commit message
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/core/single_flight_cache.py ##
     @@ backend/app/core/single_flight_cache.py: class SingleFlight[K: Hashable, V]:
17:  8e8cf85d6 ! 17:  3f8f43674 fix: Cognito key fetches stop queueing requests and skip device tokens
    @@ Commit message
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/services/cognito_jwks.py ##
     @@ backend/app/services/cognito_jwks.py: signing-key rotation without a restart), and verifies a presented token.
18:  5e3775b41 ! 18:  bf1b9ae34 fix: refuse a non-coord key id before reading coord's key set
    @@ Commit message
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/services/coord_jwks.py ##
     @@ backend/app/services/coord_jwks.py: def kid_outside_coord_family(token: str) -> bool:
19:  8b5e4ed88 ! 19:  8d0b7a5e7 test: cover the key-cache changes at the memory door
    @@ Commit message
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/tests/test_memory_auth.py ##
     @@ backend/tests/test_memory_auth.py: All coord/JWKS/Cognito interactions are mocked — no network, no DB.
20:  14caaff4f ! 20:  8c896d2ff fix: keep no request state from a failed key fetch, and retry a cold Cognito one
    @@ Commit message
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: async def _verify_device_jwt(token: str) -> tuple[dict, User]:
21:  cee0213ff ! 21:  a75271022 test: drive each device door's identity alarm in its own test
    @@ Commit message
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/tests/services/test_coord_jwks.py ##
     @@ backend/tests/services/test_coord_jwks.py: import hashlib
22:  cd3551321 ! 22:  8d443f134 fix: address the second review of the key cache
    @@ Commit message
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: def _as_sign_in_refusal(exc: RefusalHTTPException) -> RefusalHTTPException:
23:  92acdadfa ! 23:  9bec1a47a test: un-race the wait-bound tests, arm one alarm case; reword the 401 doc
    @@ Commit message
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/api/v1/endpoints/events.py ##
     @@ backend/app/api/v1/endpoints/events.py: _DEVICE_TOKEN_401 = {
24:  01c3fe69c <  -:  --------- chore: lane regen refusal ratchet
 -:  --------- > 24:  44a2c1e68 chore: lane regen refusal ratchet
25:  fa70325d8 ! 25:  4a9e2faee fix: answer an unreadable Cognito key set with a retryable 503
    @@ Commit message
         Session-Name: resume-unit-6b1c6078-follow-up-implement
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: async def get_audit_actor_user_optional(
    @@ backend/tests/test_refusal_ratchet.py: from pathlib import Path
      #: ``create_package`` became ``detail=str(e)`` raises, and ``update_package``
      #: gained one. This count does not read them. That is NOT a conversion: those
      #: refusals are still free text.
    --BASELINE = 725
    +-BASELINE = 724
     +#: Lowered for the unreadable Cognito key set on the identity-link route, which now
     +#: answers a typed, retryable refusal.
    -+BASELINE = 724
    ++BASELINE = 723
      
      APP_DIR = Path(__file__).resolve().parent.parent / "app"
      
26:  28569de23 ! 26:  816e6cd8f fix: stop trusting a Cognito signing key at most 24 h after it is withdrawn
    @@ Commit message
         Session-Name: resume-unit-6b1c6078-follow-up-implement
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/services/cognito_jwks.py ##
     @@
27:  9b41524d8 ! 27:  4e8e1c7d1 fix: tell the user when a sign-in could not be checked, and let them retry
    @@ Commit message
         Session-Name: resume-unit-6b1c6078-follow-up-implement
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
    +    Rebased-By: 53a71143-6be6-42e2-a964-c2357c8a03f7
     
      ## backend/app/api/v1/endpoints/auth/identities.py ##
     @@ backend/app/api/v1/endpoints/auth/identities.py: from app.services.cognito_jwks import (
```

