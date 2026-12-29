Lane `qontinui/qontinui-web/auto-3` batch 1: 13 released plan range(s), rebased onto `main` 3f2711d60d89.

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

The closer rebased the batch by hand. Every commit is still there, in order, with its author and message. These changed, and were reviewed as `review-arm:e5131baf-12f0-44ab-bd2b-4958dd4b0f67@1193de5466c1fd9870a5f74ec252749be7d29dce`:

- chore: lane regen refusal ratchet
- fix: answer an unreadable Cognito key set with a retryable 503

Every difference from a plain rebase, and the test that would fail if it were wrong (all texts and answers: `refs/lanes/auto-3/resolved/1`):

| Item | Kind | Plan | File | Commit | Test |
|---|---|---|---|---|---|
| `88a36329e85ec1a2` | conflict | `2026-12-28-web-key-cache-survives-coord-outage` | `backend/tests/test_refusal_ratchet.py` | `77fd28302e35` | backend/tests/test_refusal_ratchet.py::test_bare_refusal_count_matches_baseline |
| `6f7b391251105b32` | conflict | `2026-12-29-cognito-signing-keys-have-a-maximum-age` | `backend/tests/test_refusal_ratchet.py` | `6701e5fac343` | backend/tests/test_refusal_ratchet.py::test_bare_refusal_count_matches_baseline |

Full verification of this tree: `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3949 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=21629 skipped=8 runner_exit=0 min_tests=none`

`git range-diff 36497a196578..e6ec20174b98 3f2711d60d89..1193de5466c1`:

```
 1:  262929aa5 !  1:  3c5eb600e fix: fail a first sign-in whose personal organization cannot be created
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: ff5272f9-641c-4e9e-9762-ac3979ad5f2d
         Session-Name: resume-unit-a9f4cf5d-follow-up-8e99a6c0
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: async def get_current_user_from_ws(
 2:  a51201d88 !  2:  e17b4bec5 fix: close a socket as a temporary failure when login cannot be checked
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: 133dd755-ca24-43f7-9f44-46c374459222
         Session-Name: resume-unit-e14fa4bc-follow-up-d4b455c1
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: async def get_current_user_from_ws(
    @@ backend/app/api/v1/endpoints/runner_command_ws.py: async def websocket_runner_co
                  return
     
      ## backend/app/api/v1/endpoints/runner_status_ws.py ##
    -@@ backend/app/api/v1/endpoints/runner_status_ws.py: from app.api.v1.endpoints.devices import devices_to_wire
    - from app.config.redis_config import get_redis
    +@@ backend/app/api/v1/endpoints/runner_status_ws.py: from app.config.redis_config import get_redis
      from app.core.config import settings
    + from app.core.redis_pubsub import release_pubsub
      from app.crud import runner_crud
     +from app.websockets.auth_failure import classify_ws_auth_failure
      from app.websockets.safe_send import (
 3:  94f3dbadc !  3:  a86b4886c test: keep the shell's coord address out of backend tests
    @@ Commit message
         Session-Id: 133dd755-ca24-43f7-9f44-46c374459222
         Session-Name: resume-unit-e14fa4bc-follow-up-d4b455c1
         Rebased-By: 133dd755-ca24-43f7-9f44-46c374459222
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/core/config.py ##
     @@ backend/app/core/config.py: class Settings(BaseSettings):
 4:  13e4dd88a !  4:  a2d3cc0dc test: follow a Cognito outage to the socket's close frame
    @@ Commit message
         Session-Id: 133dd755-ca24-43f7-9f44-46c374459222
         Session-Name: resume-unit-e14fa4bc-follow-up-d4b455c1
         Rebased-By: 133dd755-ca24-43f7-9f44-46c374459222
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/tests/test_user_session_terminal_end.py ##
     @@ backend/tests/test_user_session_terminal_end.py: from fastapi import HTTPException
 5:  58c176c99 !  5:  a5b7f5961 fix: keep cancelAnimationFrame callable after a test file's jsdom is gone
    @@ Commit message
         Session-Id: 9c76f8cc-3193-4516-b6e4-d5f0a717d0a2
         Session-Name: pr-web#2801
         Rebased-By: 9c76f8cc-3193-4516-b6e4-d5f0a717d0a2
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## frontend/src/test/lateAnimationFrameCancel.test.ts (new) ##
     @@
 6:  9d762e1c0 !  6:  41324dee7 fix: an extracted image is searched on the monitor it was taken from
    @@ Commit message
         Change-Id: I422d2b5de5b6a0b9cb166ca03418a13e3f98782b
         Session-Id: 9cbd930e-0256-4cf6-b5f4-35a1422ef4ae
         Session-Name: post-merge-qontinui#169
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/services/json_validator.py ##
     @@ backend/app/services/json_validator.py: class JSONConfigValidator:
 7:  d7d30c45d !  7:  6b0d7d526 fix: presentation mode withholds titles about security advisories
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: 42725c33-28f0-4566-9ad6-d979fcf9e63d
         Session-Name: dig-twin-2-left
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: is not a safety control — the co-pilot banner's "Disable for this account" is
 8:  55c5aea84 !  8:  69923b76e fix: Twin map drawer names the ecosystems and the migration head
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: 42725c33-28f0-4566-9ad6-d979fcf9e63d
         Session-Name: dig-twin-2-left
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## frontend/specs/pages/digital-twin/state-machine.derived.json ##
     @@
 9:  b31a251b0 !  9:  6833ca42a feat: Twin map — the dependency row names advisory exposure and its plan
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: 42725c33-28f0-4566-9ad6-d979fcf9e63d
         Session-Name: dig-twin-2-left
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## frontend/src/app/(app)/digital-twin/_lib/subspaces.manifest.json ##
     @@
10:  aa6f96fe0 ! 10:  396ac1b2b fix: blind twin parts are no longer all called disabled or unconfigured
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: 42725c33-28f0-4566-9ad6-d979fcf9e63d
         Session-Name: dig-twin-2-left
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/api/v1/endpoints/digital_twin.py ##
     @@ backend/app/api/v1/endpoints/digital_twin.py: _LAST_DECLARED: list[dict[str, Any]] | None = None
11:  6c7bd0aeb ! 11:  e65faab2e fix: the drawer calls no twin part in sync at a coverage of 0
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: 42725c33-28f0-4566-9ad6-d979fcf9e63d
         Session-Name: dig-twin-2-left
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts ##
     @@ frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts: describe("summarizeVerdict — delivery instance", () => {
12:  06703a118 ! 12:  2608492f8 fix: read a closed session's terminal output from the archive
    @@ Commit message
         Change-Id: I422d2b5de5b6a0b9cb166ca03418a13e3f98782b
         Session-Id: 193cd86f-53e1-4640-afb0-f2ddcf2638f8
         Session-Name: resume-unit-3d305acc-start-in-a-133eb24d
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## frontend/src/components/session-repository/SessionArtifactDetail.tsx ##
     @@ frontend/src/components/session-repository/SessionArtifactDetail.tsx: export function SessionArtifactDetail({ artifactId }: { artifactId: string }) {
13:  8ec035ae0 ! 13:  763cdebe0 fix: marketplace install, uninstall and publish send what the API accepts
    @@ Commit message
         Change-Id: I422d2b5de5b6a0b9cb166ca03418a13e3f98782b
         Session-Id: d26a2007-45e4-421b-875a-1a8e31cdb349
         Session-Name: resume-vet-imp-sweep-spaceship-e520c22c
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/api/v1/endpoints/code_packages.py ##
     @@ backend/app/api/v1/endpoints/code_packages.py: from app.schemas.code_package import (
14:  f28deee23 ! 14:  20ed81cd9 refactor: move the single flight's running-task part into SingleFlight
    @@ Commit message
         Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/core/single_flight_cache.py ##
     @@
15:  9ae2026e8 ! 15:  1a5e47acd fix: device tokens keep verifying through a key-endpoint outage
    @@ Commit message
         Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/core/single_flight_cache.py ##
     @@ backend/app/core/single_flight_cache.py: everyone who asks while it runs. :class:`SingleFlightCache` is built for reads
16:  e84592d82 ! 16:  04588bbc1 docs: say how to wait on a single flight's task
    @@ Commit message
         Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/core/single_flight_cache.py ##
     @@ backend/app/core/single_flight_cache.py: class SingleFlight[K: Hashable, V]:
17:  dccc4f9b5 ! 17:  9c800aead fix: Cognito key fetches stop queueing requests and skip device tokens
    @@ Commit message
         Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/services/cognito_jwks.py ##
     @@ backend/app/services/cognito_jwks.py: signing-key rotation without a restart), and verifies a presented token.
18:  9dfd4ebb1 ! 18:  83a6958d6 fix: refuse a non-coord key id before reading coord's key set
    @@ Commit message
         Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/services/coord_jwks.py ##
     @@ backend/app/services/coord_jwks.py: def kid_outside_coord_family(token: str) -> bool:
19:  ce599769c ! 19:  ccfb1cfac test: cover the key-cache changes at the memory door
    @@ Commit message
         Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/tests/test_memory_auth.py ##
     @@ backend/tests/test_memory_auth.py: All coord/JWKS/Cognito interactions are mocked — no network, no DB.
20:  66dd3274b ! 20:  0feb01c6f fix: keep no request state from a failed key fetch, and retry a cold Cognito one
    @@ Commit message
         Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: async def _verify_device_jwt(token: str) -> tuple[dict, User]:
21:  d14b65dc5 ! 21:  ac3f413d3 test: drive each device door's identity alarm in its own test
    @@ Commit message
         Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/tests/services/test_coord_jwks.py ##
     @@ backend/tests/services/test_coord_jwks.py: import hashlib
22:  9d3963758 ! 22:  681b7c8a9 fix: address the second review of the key cache
    @@ Commit message
         Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: def _as_sign_in_refusal(exc: RefusalHTTPException) -> RefusalHTTPException:
23:  763e7b160 ! 23:  42f423083 test: un-race the wait-bound tests, arm one alarm case; reword the 401 doc
    @@ Commit message
         Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/api/v1/endpoints/events.py ##
     @@ backend/app/api/v1/endpoints/events.py: _DEVICE_TOKEN_401 = {
24:  bcede0e59 <  -:  --------- chore: lane regen refusal ratchet
 -:  --------- > 24:  77fd28302 chore: lane regen refusal ratchet
25:  8371ef30d ! 25:  6701e5fac fix: answer an unreadable Cognito key set with a retryable 503
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Session-Name: resume-unit-6b1c6078-follow-up-implement
    +    Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: async def get_audit_actor_user_optional(
    @@ backend/tests/test_refusal_ratchet.py: from pathlib import Path
      #: ``create_package`` became ``detail=str(e)`` raises, and ``update_package``
      #: gained one. This count does not read them. That is NOT a conversion: those
      #: refusals are still free text.
    --BASELINE = 728
    +-BASELINE = 725
     +#: Lowered for the unreadable Cognito key set on the identity-link route, which now
     +#: answers a typed, retryable refusal.
    -+BASELINE = 727
    ++BASELINE = 724
      
      APP_DIR = Path(__file__).resolve().parent.parent / "app"
      
26:  82c3ac355 = 26:  73e311c2a fix: stop trusting a Cognito signing key at most 24 h after it is withdrawn
27:  e6ec20174 = 27:  1193de546 fix: tell the user when a sign-in could not be checked, and let them retry
```

