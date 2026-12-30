Lane `qontinui/qontinui-web/auto-3` batch 1: 13 released plan range(s), rebased onto `main` 8005302fd43b.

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

The closer rebased the batch by hand. Every commit is still there, in order, with its author and message. These changed, and were reviewed as `review-arm:68a491f2-a97f-48ea-aa8a-80a162a1329c@9b41524d8ccf1764a81cfeebb18f0ea20e5aabdd`:

- fix: Twin map drawer names the ecosystems and the migration head
- feat: Twin map — the dependency row names advisory exposure and its plan
- fix: blind twin parts are no longer all called disabled or unconfigured
- fix: the drawer calls no twin part in sync at a coverage of 0

Every difference from a plain rebase, and the test that would fail if it were wrong (all texts and answers: `refs/lanes/auto-3/resolved/1`):

| Item | Kind | Plan | File | Commit | Test |
|---|---|---|---|---|---|
| `b40f6ca851e80281` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts` | `c11d30307421` | none: the place is itself four blocks of tests; a lost block would only lower the number of tests, and nothing checks that number (all 35 tests of the file ran  |
| `4b0c5864fe0f2143` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts` | `c11d30307421` | 'frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts': "names the migration head the database is stamped with" and "says nothing of the head when |
| `5adbfac2b84d77d3` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts` | `c11d30307421` | 'frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts': "names an ecosystem once, however many roots coord read there" and "does not call an ecosy |
| `e37fcc1a7cc14c16` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/page.presented-words.test.tsx` | `c11d30307421` | none: with the old key every test of this file would still pass, because the formatter would then see no head at all; the guard would only stop covering the sen |
| `99935c9e105ba255` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/parts.ts` | `3e693b434cab` | none: no test compares the sentence with the row's description; 'frontend/src/app/(app)/digital-twin/_lib/words/parts.test.ts': "deps fits its cell and says not |
| `523f32e65a86825b` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/drawer-status.test.ts` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_lib/drawer-status.test.ts': "words a current blind answer as the probe's finding, on its own label and dot" |
| `32adc46924f8afd8` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/drawer-status.test.ts` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_lib/drawer-status.test.ts': "words a current blind answer as the probe's finding, on its own label and dot" |
| `e96d194a7734c8c5` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/drawer-status.ts` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_lib/drawer-status.test.ts': "words a current blind answer as the probe's finding, on its own label and dot"; for the prese |
| `a8e39d0e79828a63` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/status-presentation.test.ts` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_lib/status-presentation.test.ts': "says a blind observer may have failed to read its source, not only that it is off" |
| `4e176a2ac9b84872` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/status-presentation.ts` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_lib/status-presentation.test.ts': "says a blind observer may have failed to read its source, not only that it is off" |
| `343fcc87278953dc` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/status-presentation.ts` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_lib/status-presentation.test.ts': "says coverage below 100% only of a partial whose answer carried one"; for the presented |
| `1dadc06b4077a9cf` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts` | `0ba7ddaf7d9a` | none: a comment (checked against _classify in backend/app/api/v1/endpoints/digital_twin.py:126-148) |
| `c086e583a314c5fb` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_lib/status-presentation.test.ts': "says a blind observer may have failed to read its source, not only that it is off" |
| `5fe3a7a638b26575` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts` | `0ba7ddaf7d9a` | none: a comment |
| `47837d78d16f2e2f` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_lib/drawer-status.test.ts': "words a current blind answer as the probe's finding, on its own label and dot" |
| `ca4bdbbb239141df` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_lib/status-presentation.test.ts': "says coverage below 100% only of a partial whose answer carried one" |
| `2a13e77758f5e334` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/presented.ts` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_lib/words/statuses.test.ts': "words "blind", and keeps its dot"; in the drawer 'frontend/src/app/(app)/digital-twin/_compo |
| `31c27a53ddd3aebd` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/presented.ts` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_lib/words/statuses.test.ts': "words "partial", and keeps its dot" |
| `fa433144a7329e06` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/presented.ts` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_components/SubspaceDetail.matrix.1.test.tsx': "schema · probe answered partial · own read not made, online · presenting" |
| `86b6a3f59d0f3121` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/statuses.test.ts` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_lib/words/statuses.test.ts': "words "partial", and keeps its dot" (this place is the text it expects) |
| `0438c9f28f609305` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/statuses.test.ts` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_lib/words/statuses.test.ts': "words "blind", and keeps its dot" (this place is the text it expects) |
| `631a440113d7f5c9` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/test/subspaceDetailMatrixCases.tsx` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_components/SubspaceDetail.matrix.1.test.tsx': "schema · probe answered blind · own read not made, online · presenting" and |
| `716f4f6af6317911` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/test/subspaceDetailMatrixCases.tsx` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_components/SubspaceDetail.matrix.1.test.tsx': "schema · probe answered blind · own read not made, online · operator" |
| `533a0d01331a0c45` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/test/subspaceDetailMatrixCases.tsx` | `0ba7ddaf7d9a` | 'frontend/src/app/(app)/digital-twin/_components/SubspaceDetail.matrix.1.test.tsx': "schema · probe answered partial · own read not made, online · operator" and |
| `9d3ca56cfb6569d1` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts` | `ce710ccf542a` | 'frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts': "never calls %s in sync" (this place) and "does not call a sub-space in sync while a part  |
| `c16192112f916536` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts` | `ce710ccf542a` | none: a comment (both reasons checked in coord origin/main 0437833c2956, crates/coord/src/mcp/tools.rs:39080, :50094, :50122 and :50132-50138) |
| `4ad3ad58da876851` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts` | `ce710ccf542a` | 'frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts': "does not call a sub-space in sync while a part of it was not read" and "does not put ever |
| `342ecbf15a0dc8fd` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts` | `ce710ccf542a` | 'frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts': "does not call a sub-space in sync while a part of it was not read" (it expects both, "Con |
| `1a18f5e787f85a45` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts` | `ce710ccf542a` | 'frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts': "does not put every 'unknown' down to a failed read" |
| `e84f956d8f895f50` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts` | `ce710ccf542a` | 'frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts': "does not call a sub-space in sync while a part of it was not read" and "never calls %s in |
| `a04beca10637f764` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/types.ts` | `ce710ccf542a` | none: a comment (checked against coord origin/main 0437833c2956, crates/coord/src/mcp/tools.rs:39080 and :50138, and against the comment at _lib/verdict-formatt |
| `ec7f79a3db2a80d0` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/test/subspaceDetailMatrixCases.tsx` | `ce710ccf542a` | 'frontend/src/app/(app)/digital-twin/_components/SubspaceDetail.matrix.1.test.tsx': "outbound · probe answered blind (no bucket observed) · operator" and the sa |

Full verification of this tree: `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=3; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=675 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=7907 skipped=2 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=7112 skipped=6 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=7012 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=37 skipped=0 runner_exit=0 min_tests=36; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=107 skipped=0 runner_exit=0 min_tests=70; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=804 skipped=0 runner_exit=0 min_tests=723; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=891 skipped=0 runner_exit=0 min_tests=801; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1160 skipped=0 runner_exit=0 min_tests=1044; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=974 skipped=0 runner_exit=0 min_tests=876; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1036 skipped=0 runner_exit=0 min_tests=932; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1126 skipped=0 runner_exit=0 min_tests=1013; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=129 skipped=0 runner_exit=0 min_tests=116; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=107 skipped=0 runner_exit=0 min_tests=96; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=357 skipped=0 runner_exit=0 min_tests=321; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=251 skipped=0 runner_exit=0 min_tests=225; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=975 skipped=0 runner_exit=0 min_tests=877; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1251 skipped=0 runner_exit=0 min_tests=1125; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=433 skipped=0 runner_exit=0 min_tests=389; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=320 skipped=0 runner_exit=0 min_tests=288; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=468 skipped=0 runner_exit=0 min_tests=421; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=871 skipped=0 runner_exit=0 min_tests=783; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=228 skipped=0 runner_exit=0 min_tests=205; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=290 skipped=0 runner_exit=0 min_tests=261; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=311 skipped=0 runner_exit=0 min_tests=279; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=794 skipped=0 runner_exit=0 min_tests=714; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=602 skipped=0 runner_exit=0 min_tests=541; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=248 skipped=5 runner_exit=0 min_tests=227; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=146 skipped=0 runner_exit=0 min_tests=131; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=892 skipped=0 runner_exit=0 min_tests=802; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1176 skipped=1 runner_exit=0 min_tests=1059; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1688 skipped=1 runner_exit=0 min_tests=1520; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=153 skipped=0 runner_exit=0 min_tests=137; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=275 skipped=1 runner_exit=0 min_tests=248; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=396 skipped=0 runner_exit=0 min_tests=356`

`git range-diff 3f2711d60d89..1193de5466c1 8005302fd43b..9b41524d8ccf`:

```
 1:  3c5eb600e !  1:  bcfa3f27b fix: fail a first sign-in whose personal organization cannot be created
    @@ Commit message
         Session-Id: ff5272f9-641c-4e9e-9762-ac3979ad5f2d
         Session-Name: resume-unit-a9f4cf5d-follow-up-8e99a6c0
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: async def get_current_user_from_ws(
 2:  e17b4bec5 !  2:  d08324407 fix: close a socket as a temporary failure when login cannot be checked
    @@ Commit message
         Session-Id: 133dd755-ca24-43f7-9f44-46c374459222
         Session-Name: resume-unit-e14fa4bc-follow-up-d4b455c1
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: async def get_current_user_from_ws(
 3:  a86b4886c !  3:  5c905b708 test: keep the shell's coord address out of backend tests
    @@ Commit message
         Session-Name: resume-unit-e14fa4bc-follow-up-d4b455c1
         Rebased-By: 133dd755-ca24-43f7-9f44-46c374459222
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/core/config.py ##
     @@ backend/app/core/config.py: class Settings(BaseSettings):
 4:  a2d3cc0dc !  4:  9943466a9 test: follow a Cognito outage to the socket's close frame
    @@ Commit message
         Session-Name: resume-unit-e14fa4bc-follow-up-d4b455c1
         Rebased-By: 133dd755-ca24-43f7-9f44-46c374459222
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/tests/test_user_session_terminal_end.py ##
     @@ backend/tests/test_user_session_terminal_end.py: from fastapi import HTTPException
 5:  a5b7f5961 !  5:  589375ef5 fix: keep cancelAnimationFrame callable after a test file's jsdom is gone
    @@ Commit message
         Session-Name: pr-web#2801
         Rebased-By: 9c76f8cc-3193-4516-b6e4-d5f0a717d0a2
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## frontend/src/test/lateAnimationFrameCancel.test.ts (new) ##
     @@
 6:  41324dee7 !  6:  40cd02c8b fix: an extracted image is searched on the monitor it was taken from
    @@ Commit message
         Session-Id: 9cbd930e-0256-4cf6-b5f4-35a1422ef4ae
         Session-Name: post-merge-qontinui#169
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/services/json_validator.py ##
     @@ backend/app/services/json_validator.py: class JSONConfigValidator:
 7:  6b0d7d526 !  7:  dcc479ba8 fix: presentation mode withholds titles about security advisories
    @@ Commit message
         Session-Id: 42725c33-28f0-4566-9ad6-d979fcf9e63d
         Session-Name: dig-twin-2-left
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: is not a safety control — the co-pilot banner's "Disable for this account" is
    @@ frontend/src/app/(app)/digital-twin/_components/SubspaceDetail.tsx: function Sum
       * the drawer keeps only navigation: "Ask the Twin about this" leads to a
     @@ frontend/src/app/(app)/digital-twin/_components/SubspaceDetail.tsx: export function SubspaceDetail({
                  <Field
    -               label="Planned in"
    +               label={words.drawer.plannedIn}
                    value={
     -                <LensLink
     -                  href={workUnitHref(row.plan)}
 8:  69923b76e !  8:  c11d30307 fix: Twin map drawer names the ecosystems and the migration head
    @@ Commit message
         Session-Id: 42725c33-28f0-4566-9ad6-d979fcf9e63d
         Session-Name: dig-twin-2-left
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## frontend/specs/pages/digital-twin/state-machine.derived.json ##
     @@
    @@ frontend/specs/pages/digital-twin/state-machine.derived.json
            },
     
      ## frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts ##
    -@@ frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts: describe("summarizeVerdict — a staleness is the verdict's age when it was read
    -     expect(facts.map((f) => f.label)).not.toContain("Freshness");
    +@@ frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts: describe("summarizeVerdict — a coverage of 0", () => {
    +     expect(read("divergent", 0)).toContain("diverged");
        });
      });
     +
    @@ frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts: function instance
          }
          case "schema": {
     -      const head = comp.alembic_head ?? comp.stamped_head;
    --      if (head !== undefined) return `Stamped alembic head: ${String(head)}.`;
    +-      if (head !== undefined) return words.verdict.schemaHead(String(head));
     -      return null;
     +      const head = comp.applied_head;
    -+      return typeof head === "string" ? `Stamped alembic head: ${head}.` : null;
    ++      return typeof head === "string" ? words.verdict.schemaHead(head) : null;
          }
          case "dependency": {
     -      const eco = comp.ecosystem ?? comp.ecosystems;
    --      if (eco !== undefined) return `Ecosystems observed: ${String(eco)}.`;
    +-      if (eco !== undefined) return words.verdict.ecosystems(String(eco));
     -      return null;
     +      // A block for every root coord looks at, so an ecosystem can have several;
     +      // coverage 0 is a root it could not read.
    @@ frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts: function instance
     +        if (typeof coverage === "number" && coverage > 0) names.add(ecosystem);
     +      }
     +      return names.size > 0
    -+        ? `Ecosystems observed: ${[...names].join(", ")}.`
    ++        ? words.verdict.ecosystems([...names].join(", "))
     +        : null;
          }
          case "delivery": {
            // The anchor noun is generic over plan vs work-unit (coord generalized
    +
    + ## frontend/src/app/(app)/digital-twin/page.presented-words.test.tsx ##
    +@@ frontend/src/app/(app)/digital-twin/page.presented-words.test.tsx: const VERDICT = {
    +   credibility: 0.9,
    +   staleness_seconds: 240,
    +   provenance: "live_rds_catalog",
    +-  components: { alembic_head: "head_0001" },
    ++  components: { applied_head: "head_0001" },
    + };
    + const RAW_VERDICT = {
    +   subspace: "schema",
 9:  6833ca42a !  9:  3e693b434 feat: Twin map — the dependency row names advisory exposure and its plan
    @@ Commit message
         Session-Id: 42725c33-28f0-4566-9ad6-d979fcf9e63d
         Session-Name: dig-twin-2-left
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## frontend/src/app/(app)/digital-twin/_lib/subspaces.manifest.json ##
     @@
    @@ frontend/src/app/(app)/digital-twin/_lib/twin-plans.test.ts: describe("the manif
        });
      
        it("spells every area as coord's filter matches it, sorted and once per row", () => {
    +
    + ## frontend/src/app/(app)/digital-twin/_lib/words/parts.ts ##
    +@@ frontend/src/app/(app)/digital-twin/_lib/words/parts.ts: export const PRESENTED_PARTS: Readonly<Record<string, PartWords>> = {
    +   deps: {
    +     name: "Dependencies",
    +     sentence:
    +-      "The versions of shared packages each project uses, and whether they are safe to update.",
    ++      "Which versions of each other our shared UI Bridge packages ask for.",
    +   },
    +   schema: {
    +     name: "Database structure",
10:  396ac1b2b ! 10:  0ba7ddaf7 fix: blind twin parts are no longer all called disabled or unconfigured
    @@ Commit message
         Session-Id: 42725c33-28f0-4566-9ad6-d979fcf9e63d
         Session-Name: dig-twin-2-left
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/api/v1/endpoints/digital_twin.py ##
     @@ backend/app/api/v1/endpoints/digital_twin.py: _LAST_DECLARED: list[dict[str, Any]] | None = None
    @@ frontend/src/app/(app)/digital-twin/_lib/drawer-status.test.ts: describe("presen
            { metrics: { ...METRICS, coverage: 0.6 } },
     -      /^Coord's live probe found this observer answering, but with some dimensions unconfigured \(coverage below 100%\)\.$/,
     +      /^Coord's live probe found this observer answering, but from an incomplete or older reading \(coverage below 100%\)\.$/,
    -+    ],
    -+    [
    -+      "blind",
    -+      {},
    -+      /^Coord's live probe found this observer built but without a usable verdict for this tenant \(disabled, unconfigured, or unable to read or judge its source\)/,
          ],
    --    ["blind", {}, /^Coord's live probe found this observer built but disabled/],
    +     [
    +       "blind",
    +       {},
    +-      /^Coord's live probe found this observer answering but unable to determine the state/,
    ++      /^Coord's live probe found this observer answering but unable to determine the state: disabled, unconfigured, out of date, or unable to read or judge its source\.$/,
    +     ],
          ["served", {}, /^Coord's live probe was answered with coord's own report/],
          [
    -       "restricted",
    -
    - ## frontend/src/app/(app)/digital-twin/_lib/drawer-status.ts ##
    -@@ frontend/src/app/(app)/digital-twin/_lib/drawer-status.ts: const PROBE_FINDINGS: Readonly<
    -   // `implemented` is coverage at or above the backend's full-coverage line.
    -   implemented:
    -     "found this observer answering with full coverage for this tenant",
    -+  // The three answers named at `STATUS_STYLES.blind`.
    -   blind:
    --    "found this observer built but disabled or unconfigured for this tenant — not the same as unbuilt",
    -+    "found this observer built but without a usable verdict for this tenant (disabled, unconfigured, or unable to read or judge its source) — not the same as unbuilt",
    -   // No pointer at a report: the drawer shows one only in operator mode, and
    -   // only once its own read of the observer has answered.
    -   served:
     
      ## frontend/src/app/(app)/digital-twin/_lib/resolve.ts ##
     @@ frontend/src/app/(app)/digital-twin/_lib/resolve.ts: export function allProbesRestricted(
    @@ frontend/src/app/(app)/digital-twin/_lib/status-presentation.test.ts: describe("
     +
     +  it("says a blind observer may have failed to read its source, not only that it is off", () => {
     +    expect(presentStatus({ cellStatus: "blind" }).meaning).toBe(
    -+      "Observer exists but gave no usable verdict for this tenant: it is disabled or unconfigured, or it could not read or judge its source — not the same as unbuilt."
    ++      "Observer answered but could not determine the state: disabled, unconfigured, out of date, or unable to read or judge its source."
     +    );
     +  });
      });
    @@ frontend/src/app/(app)/digital-twin/_lib/status-presentation.test.ts: describe("
          expect(graded.dot).toBe(STATUS_STYLES.partial.dot);
     
      ## frontend/src/app/(app)/digital-twin/_lib/status-presentation.ts ##
    -@@ frontend/src/app/(app)/digital-twin/_lib/status-presentation.ts: export const STATUS_STYLES: Record<CellStatus, StatusStyle> = {
    -     label: "Blind",
    -     dot: "bg-sky-500",
    -     border: "border-l-sky-500",
    -+    // Three answers to the backend (`digital_twin.py` `_classify`): an
    -+    // unconfigured observer, a class of `unknown`, and a coverage of none.
    -     meaning:
    --      "Observer exists but is disabled / unconfigured for this tenant — not the same as unbuilt.",
    -+      "Observer exists but gave no usable verdict for this tenant: it is disabled or unconfigured, or it could not read or judge its source — not the same as unbuilt.",
    -   },
    -   served: {
    -     label: "Served",
    -@@ frontend/src/app/(app)/digital-twin/_lib/status-presentation.ts: const INTERACTIVE_SYSTEM_TENANT_MEANING = `Built — a coord tool answers it; as
    +@@ frontend/src/app/(app)/digital-twin/_lib/status-presentation.ts: export const STATUS_STYLES = statusStyles(operatorWords);
      /**
       * `partial` is two answers to the backend (`digital_twin.py` `_classify`): a
       * coverage between none and full, or an answer carrying no coverage at all,
    @@ frontend/src/app/(app)/digital-twin/_lib/status-presentation.ts: const INTERACTI
       * of coord's live probe, in the past tense, so it reads the same after
       * "Coord's live probe" and after "it" (a last answer kept after a failed
       * refresh).
    -@@ frontend/src/app/(app)/digital-twin/_lib/status-presentation.ts: export function partialFinding(
    -   row: Partial<Pick<ResolvedSubspace, "metrics">>
    - ): string {
    -   return typeof row.metrics?.coverage === "number"
    --    ? "found this observer answering, but with some dimensions unconfigured (coverage below 100%)"
    -+    ? "found this observer answering, but from an incomplete or older reading (coverage below 100%)"
    -     : "found this observer answering, with no coverage in its answer to grade";
    - }
    - 
    +
    + ## frontend/src/app/(app)/digital-twin/_lib/words/operator.ts ##
    +@@ frontend/src/app/(app)/digital-twin/_lib/words/operator.ts: export const operatorWords: TwinWords = {
    +       },
    +       blind: {
    +         label: "Blind",
    ++        // Three answers to the backend (`digital_twin.py` `_classify`): an
    ++        // unconfigured observer, a class of `unknown`, and a coverage of none.
    +         meaning:
    +-          "Observer answered but could not determine the state: disabled, unconfigured, out of date, or unable to read its source.",
    ++          "Observer answered but could not determine the state: disabled, unconfigured, out of date, or unable to read or judge its source.",
    +       },
    +       served: {
    +         label: "Served",
    +@@ frontend/src/app/(app)/digital-twin/_lib/words/operator.ts: export const operatorWords: TwinWords = {
    +       // `implemented` is coverage at or above the backend's full-coverage line.
    +       implemented:
    +         "found this observer answering with full coverage for this tenant",
    ++      // The three answers named at `words.blind`.
    +       blind:
    +-        "found this observer answering but unable to determine the state: disabled, unconfigured, out of date, or unable to read its source",
    ++        "found this observer answering but unable to determine the state: disabled, unconfigured, out of date, or unable to read or judge its source",
    +       served:
    +         "was answered with coord's own report rather than a verdict — served, not graded: neither healthy nor broken",
    +       restricted:
    +@@ frontend/src/app/(app)/digital-twin/_lib/words/operator.ts: export const operatorWords: TwinWords = {
    +     },
    +     partialFinding: (gradesCoverage) =>
    +       gradesCoverage
    +-        ? "found this observer answering, but with some dimensions unconfigured (coverage below 100%)"
    ++        ? "found this observer answering, but from an incomplete or older reading (coverage below 100%)"
    +         : "found this observer answering, with no coverage in its answer to grade",
    +     errorFinding: (token) => {
    +       if (token === undefined) {
    +
    + ## frontend/src/app/(app)/digital-twin/_lib/words/presented.ts ##
    +@@ frontend/src/app/(app)/digital-twin/_lib/words/presented.ts: const AGE_UNSERVED = "the reading came without its age";
    + const COVERED =
    +   "It gave a reading, and the reading covered all, or nearly all, of this part.";
    + const SEES_NOTHING =
    +-  "This part was asked, but the answer does not settle its state. It may be switched off, not set up, out of date, or unable to read its source.";
    ++  "This part was asked, but the answer does not settle its state. It may be switched off, not set up, out of date, or unable to read or judge its source.";
    + const UNGRADED =
    +   "It answered with a report this page does not score. It says neither that the part is healthy nor that it is broken.";
    + const NOT_SHARED =
    +@@ frontend/src/app/(app)/digital-twin/_lib/words/presented.ts: export const presentedWords: TwinWords = {
    +       partial: {
    +         label: "Read in part",
    +         meaning:
    +-          "It gave a reading, but the reading did not cover all of this part, or did not say how much it covered.",
    ++          "It gave a reading, but an incomplete or an older one, or one that did not say how much it covered.",
    +       },
    +       served: { label: "Read, not scored", meaning: UNGRADED },
    +       blind: { label: "No clear reading", meaning: SEES_NOTHING },
    +@@ frontend/src/app/(app)/digital-twin/_lib/words/presented.ts: export const presentedWords: TwinWords = {
    +     },
    +     partialFinding: (gradesCoverage) =>
    +       gradesCoverage
    +-        ? "It gave a reading, but the reading did not cover all of this part."
    ++        ? "It gave a reading, but an incomplete or an older one."
    +         : "It gave a reading, but the reading did not say how much it covered.",
    +     errorFinding: (token) => {
    +       if (token === undefined) {
    +
    + ## frontend/src/app/(app)/digital-twin/_lib/words/statuses.test.ts ##
    +@@ frontend/src/app/(app)/digital-twin/_lib/words/statuses.test.ts: const TABLE: Readonly<Record<CellStatus, readonly [string, string]>> = {
    +   ],
    +   partial: [
    +     "Read in part",
    +-    "It gave a reading, but the reading did not cover all of this part, or did not say how much it covered.",
    ++    "It gave a reading, but an incomplete or an older one, or one that did not say how much it covered.",
    +   ],
    +   served: [
    +     "Read, not scored",
    +@@ frontend/src/app/(app)/digital-twin/_lib/words/statuses.test.ts: const TABLE: Readonly<Record<CellStatus, readonly [string, string]>> = {
    +   ],
    +   blind: [
    +     "No clear reading",
    +-    "This part was asked, but the answer does not settle its state. It may be switched off, not set up, out of date, or unable to read its source.",
    ++    "This part was asked, but the answer does not settle its state. It may be switched off, not set up, out of date, or unable to read or judge its source.",
    +   ],
    +   error: [
    +     "Read failed",
     
      ## frontend/src/test/subspaceDetailMatrixCases.tsx ##
     @@ frontend/src/test/subspaceDetailMatrixCases.tsx: const graded = (
      const FOUND_FULL =
        "found this observer answering with full coverage for this tenant.";
      const FOUND_BLIND =
    --  "found this observer built but disabled or unconfigured for this tenant — not the same as unbuilt.";
    -+  "found this observer built but without a usable verdict for this tenant (disabled, unconfigured, or unable to read or judge its source) — not the same as unbuilt.";
    +-  "found this observer answering but unable to determine the state: disabled, unconfigured, out of date, or unable to read its source.";
    ++  "found this observer answering but unable to determine the state: disabled, unconfigured, out of date, or unable to read or judge its source.";
      /**
       * What a reading's envelope says of its age: the age its door served, or
       * UNKNOWN on the ignorance floor, with why, where none was served.
    +@@ frontend/src/test/subspaceDetailMatrixCases.tsx: const PLAIN_LIVE = {
    + const PLAIN_BLIND = {
    +   label: "No clear reading",
    +   finding:
    +-    "This part was asked, but the answer does not settle its state. It may be switched off, not set up, out of date, or unable to read its source.",
    ++    "This part was asked, but the answer does not settle its state. It may be switched off, not set up, out of date, or unable to read or judge its source.",
    + };
    + const PLAIN_UNSERVED: Freshness = {
    +   unknown: "The reading came without its age.",
     @@ frontend/src/test/subspaceDetailMatrixCases.tsx: const PARTIAL = graded(
        "partial",
        "partial",
        "Partial",
     -  "found this observer answering, but with some dimensions unconfigured (coverage below 100%).",
     +  "found this observer answering, but from an incomplete or older reading (coverage below 100%).",
    -   verdictMetrics(0.6)
    +   verdictMetrics(0.6),
    +   {
    +     label: "Read in part",
    +-    finding:
    +-      "It gave a reading, but the reading did not cover all of this part.",
    ++    finding: "It gave a reading, but an incomplete or an older one.",
    +   }
      );
      /** The backend's partial for an answer that carried no coverage to grade. */
11:  e65faab2e <  -:  --------- fix: the drawer calls no twin part in sync at a coverage of 0
 -:  --------- > 11:  ce710ccf5 fix: the drawer calls no twin part in sync at a coverage of 0
12:  2608492f8 ! 12:  b20c337b5 fix: read a closed session's terminal output from the archive
    @@ Commit message
         Session-Id: 193cd86f-53e1-4640-afb0-f2ddcf2638f8
         Session-Name: resume-unit-3d305acc-start-in-a-133eb24d
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## frontend/src/components/session-repository/SessionArtifactDetail.tsx ##
     @@ frontend/src/components/session-repository/SessionArtifactDetail.tsx: export function SessionArtifactDetail({ artifactId }: { artifactId: string }) {
13:  763cdebe0 ! 13:  1c475cc63 fix: marketplace install, uninstall and publish send what the API accepts
    @@ Commit message
         Session-Id: d26a2007-45e4-421b-875a-1a8e31cdb349
         Session-Name: resume-vet-imp-sweep-spaceship-e520c22c
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/api/v1/endpoints/code_packages.py ##
     @@ backend/app/api/v1/endpoints/code_packages.py: from app.schemas.code_package import (
14:  20ed81cd9 ! 14:  a23d712e4 refactor: move the single flight's running-task part into SingleFlight
    @@ Commit message
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/core/single_flight_cache.py ##
     @@
15:  1a5e47acd ! 15:  4fb60b66e fix: device tokens keep verifying through a key-endpoint outage
    @@ Commit message
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/core/single_flight_cache.py ##
     @@ backend/app/core/single_flight_cache.py: everyone who asks while it runs. :class:`SingleFlightCache` is built for reads
16:  04588bbc1 ! 16:  f461fc598 docs: say how to wait on a single flight's task
    @@ Commit message
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/core/single_flight_cache.py ##
     @@ backend/app/core/single_flight_cache.py: class SingleFlight[K: Hashable, V]:
17:  9c800aead ! 17:  8e8cf85d6 fix: Cognito key fetches stop queueing requests and skip device tokens
    @@ Commit message
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/services/cognito_jwks.py ##
     @@ backend/app/services/cognito_jwks.py: signing-key rotation without a restart), and verifies a presented token.
18:  83a6958d6 ! 18:  5e3775b41 fix: refuse a non-coord key id before reading coord's key set
    @@ Commit message
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/services/coord_jwks.py ##
     @@ backend/app/services/coord_jwks.py: def kid_outside_coord_family(token: str) -> bool:
19:  ccfb1cfac ! 19:  8b5e4ed88 test: cover the key-cache changes at the memory door
    @@ Commit message
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/tests/test_memory_auth.py ##
     @@ backend/tests/test_memory_auth.py: All coord/JWKS/Cognito interactions are mocked — no network, no DB.
20:  0feb01c6f ! 20:  14caaff4f fix: keep no request state from a failed key fetch, and retry a cold Cognito one
    @@ Commit message
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: async def _verify_device_jwt(token: str) -> tuple[dict, User]:
21:  ac3f413d3 ! 21:  cee0213ff test: drive each device door's identity alarm in its own test
    @@ Commit message
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/tests/services/test_coord_jwks.py ##
     @@ backend/tests/services/test_coord_jwks.py: import hashlib
22:  681b7c8a9 ! 22:  cd3551321 fix: address the second review of the key cache
    @@ Commit message
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: def _as_sign_in_refusal(exc: RefusalHTTPException) -> RefusalHTTPException:
23:  42f423083 ! 23:  92acdadfa test: un-race the wait-bound tests, arm one alarm case; reword the 401 doc
    @@ Commit message
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/api/v1/endpoints/events.py ##
     @@ backend/app/api/v1/endpoints/events.py: _DEVICE_TOKEN_401 = {
24:  77fd28302 ! 24:  01c3fe69c chore: lane regen refusal ratchet
    @@ Commit message
         Session-Id: 3daef18f-41c3-4d7f-bb0c-503345c9203c
         Session-Name: resume-coord_jwks.py-expired-b840a2fd
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/tests/test_refusal_ratchet.py ##
     @@ backend/tests/test_refusal_ratchet.py: from pathlib import Path
25:  6701e5fac ! 25:  fa70325d8 fix: answer an unreadable Cognito key set with a retryable 503
    @@ Commit message
         Session-Id: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Session-Name: resume-unit-6b1c6078-follow-up-implement
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/api/deps.py ##
     @@ backend/app/api/deps.py: async def get_audit_actor_user_optional(
26:  73e311c2a ! 26:  28569de23 fix: stop trusting a Cognito signing key at most 24 h after it is withdrawn
    @@ Commit message
         Session-Id: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Session-Name: resume-unit-6b1c6078-follow-up-implement
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/services/cognito_jwks.py ##
     @@
27:  1193de546 ! 27:  9b41524d8 fix: tell the user when a sign-in could not be checked, and let them retry
    @@ Commit message
         Session-Id: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
         Session-Name: resume-unit-6b1c6078-follow-up-implement
         Rebased-By: e5131baf-12f0-44ab-bd2b-4958dd4b0f67
    +    Rebased-By: 68a491f2-a97f-48ea-aa8a-80a162a1329c
     
      ## backend/app/api/v1/endpoints/auth/identities.py ##
     @@ backend/app/api/v1/endpoints/auth/identities.py: from app.services.cognito_jwks import (
```

