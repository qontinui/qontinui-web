Lane `qontinui/qontinui-web/auto-3` batch 1: 13 released plan range(s), rebased onto `main` 17509195bbd5.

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

The closer rebased the batch by hand. Every commit is still there, in order, with its author and message. These changed, and were reviewed as `review-arm:53a71143-6be6-42e2-a964-c2357c8a03f7@ddafdabed53d472f545f5eb05238e8e87ea0cad1`:

- none

Every difference from a plain rebase, and the test that would fail if it were wrong (all texts and answers: `refs/lanes/auto-3/resolved/1`):

| Item | Kind | Plan | File | Commit | Test |
|---|---|---|---|---|---|
| `1f105e219d5c9792` | conflict | `2026-12-29-cognito-signing-keys-have-a-maximum-age` | `frontend/src/app/(marketing)/login/page.test.tsx` | `ddafdabed53d` | frontend/src/app/(marketing)/login/page.test.tsx::/login � someone without an account > is sent to our own sign-up page, not to an address nobody reads (landed  |

Full verification of this tree: `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=260 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=13 skipped=2 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=191 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=40 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=26 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=27 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=156 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=869 skipped=5 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=512 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=760 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=577 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=425 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1043 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=879 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=790 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=642 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=530 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=460 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=663 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=612 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=707 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=944 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=433 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=482 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=763 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=402 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=805 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1137 skipped=2 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=601 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=755 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=957 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=548 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=238 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=402 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=467 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=478 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=260 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3680 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=4106 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3412 skipped=5 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3820 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3546 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3868 skipped=2 runner_exit=0 min_tests=none`

`git range-diff dabc7f65c290..4e8e1c7d10f9 17509195bbd5..ddafdabed53d`:

```
 1:  a25b09367 =  1:  ace94e522 fix: fail a first sign-in whose personal organization cannot be created
 2:  9a1bb9f15 =  2:  4262185e7 fix: close a socket as a temporary failure when login cannot be checked
 3:  020c265e7 =  3:  b5ccdfe8a test: keep the shell's coord address out of backend tests
 4:  4614b23c1 =  4:  6fc80453d test: follow a Cognito outage to the socket's close frame
 5:  ddfa6f0b2 =  5:  ed5616430 fix: keep cancelAnimationFrame callable after a test file's jsdom is gone
 6:  85af743f9 =  6:  a6021dfc4 fix: an extracted image is searched on the monitor it was taken from
 7:  cd3d1aaee =  7:  2df453264 fix: presentation mode withholds titles about security advisories
 8:  40ee59cc1 =  8:  d372b16bf fix: Twin map drawer names the ecosystems and the migration head
 9:  4a6ce9cd4 =  9:  3eb562c0f feat: Twin map — the dependency row names advisory exposure and its plan
10:  11816b495 = 10:  7cc4bb16a fix: blind twin parts are no longer all called disabled or unconfigured
11:  376623e71 = 11:  c7453b66f fix: the drawer calls no twin part in sync at a coverage of 0
12:  1a5fa0e26 = 12:  f581d3884 fix: read a closed session's terminal output from the archive
13:  4d4ca6ba4 = 13:  b31d3006b fix: marketplace install, uninstall and publish send what the API accepts
14:  8b7e153e1 = 14:  556371f4e refactor: move the single flight's running-task part into SingleFlight
15:  2820c7087 = 15:  1b04fc3fc fix: device tokens keep verifying through a key-endpoint outage
16:  818ca3044 = 16:  e20accff7 docs: say how to wait on a single flight's task
17:  3f8f43674 = 17:  71599adfe fix: Cognito key fetches stop queueing requests and skip device tokens
18:  bf1b9ae34 = 18:  9bac4cb79 fix: refuse a non-coord key id before reading coord's key set
19:  8d0b7a5e7 = 19:  1a1321cf8 test: cover the key-cache changes at the memory door
20:  8c896d2ff = 20:  80cc11e1b fix: keep no request state from a failed key fetch, and retry a cold Cognito one
21:  a75271022 = 21:  d6594551e test: drive each device door's identity alarm in its own test
22:  8d443f134 = 22:  8ff04d8c3 fix: address the second review of the key cache
23:  9bec1a47a = 23:  3d825226f test: un-race the wait-bound tests, arm one alarm case; reword the 401 doc
24:  44a2c1e68 = 24:  0195d5d47 chore: lane regen refusal ratchet
25:  4a9e2faee = 25:  b39f758f4 fix: answer an unreadable Cognito key set with a retryable 503
26:  816e6cd8f = 26:  0595b0813 fix: stop trusting a Cognito signing key at most 24 h after it is withdrawn
27:  4e8e1c7d1 ! 27:  ddafdabed fix: tell the user when a sign-in could not be checked, and let them retry
    @@ frontend/src/app/(marketing)/login/page.test.tsx: const OFF_ORIGIN = [
        state.replace.mockClear();
        state.startCognitoLogin.mockClear();
      });
    -@@ frontend/src/app/(marketing)/login/page.test.tsx: describe("/login — an already signed-in visitor", () => {
    -   );
    +@@ frontend/src/app/(marketing)/login/page.test.tsx: describe("/login — someone without an account", () => {
    +   });
      });
      
     +describe("/login — a sign-in that could not be checked", () => {
```

