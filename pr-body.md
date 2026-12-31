Lane `qontinui/qontinui-web/auto-4` batch 1: 12 released plan range(s), rebased onto `main` 5df0a88005aa.

Plan: 2026-12-26-mouse-actions-resolve-state-and-text-targets phases: 3
Plan: 2026-12-26-followup-qontinui-web-backend-tests-on-windows delivers: complete
Plan: 2026-12-24-scroll-area-rows-fit-their-pane phases: 2,3,5
Plan: 2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do phases: 1
Plan: 2026-12-09-project-state-reports-the-verification-door-absent-while-it-answers phases: 2
Plan: 2026-12-27-devops-a-slow-web-start-rolls-back-the-deploy-and-takes-the-api-down phases: 2
Plan: 2026-12-18-qontinui-web-has-331-open-pip-advisories-that-no-plan-fixes phases: 3
Plan: 2026-12-29-test-run-detail-page-pages-within-the-api-limits delivers: complete
Plan: 2026-12-30-followup-qontinui-web-corrected-edge delivers: complete
Plan: 2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail phases: 1,2,3,4,5
Plan: 2026-12-08-web-error-envelope-labels-unmapped-4xx-as-internal-server-error phases: 1
Plan: 2026-12-08-an-agent-cannot-publish-a-tenants-build-record phases: 1

## Per-plan review (D7)

| Plan | Commits (by trailer, after rebase) | Review finding id | Verification banner | Released |
|---|---|---|---|---|
| `2026-12-26-mouse-actions-resolve-state-and-text-targets` | 1 commit(s) carrying `Plan: 2026-12-26-mouse-actions-resolve-state-and-text-targets` | `review-arm:184cf9d4-b6d5-4aa4-a4ce-be5b2017436b@120b012897e19308af53f82ef7c9a37bd521b0b6` | `frontend vitest at 120b01289, 11 invocations over every collected file but one: tests_ran=21296` | 2026-12-26T04:26:46Z at `120b012897e1` |
| `2026-12-26-followup-qontinui-web-backend-tests-on-windows` | 2 commit(s) carrying `Plan: 2026-12-26-followup-qontinui-web-backend-tests-on-windows` | `review-arm:68e8cd26-245a-4787-bbb1-13cc7208ddbe@cca9e015addce794c2cd40f400f60dc0f3927aa2` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=10 skipped=0 runner_exit=0 min_tests=none` | 2026-12-26T04:48:51Z at `cca9e015addc` |
| `2026-12-24-scroll-area-rows-fit-their-pane` | 9 commit(s) carrying `Plan: 2026-12-24-scroll-area-rows-fit-their-pane` | `review-arm:fd99303d-1571-4c22-86ee-e0f9cd0ae147@fea90c2b96b3694a6d8e05366a5352ecfab772f2` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=21339 skipped=8 runner_exit=0 min_tests=none` | 2026-12-26T05:18:15Z at `fea90c2b96b3` |
| `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | 1 commit(s) carrying `Plan: 2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `review-arm:f6b9e168-7ce4-4ac5-b849-15a23e938418@d3f8b2a6bb01d6713643f4b149d87cd773ce12a8` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=21365 skipped=8 runner_exit=0 min_tests=none` | 2026-12-27T11:05:21Z at `d3f8b2a6bb01` |
| `2026-12-09-project-state-reports-the-verification-door-absent-while-it-answers` | 8 commit(s) carrying `Plan: 2026-12-09-project-state-reports-the-verification-door-absent-while-it-answers` | `review-arm:fc83333b-a551-4e3d-a846-32aefea24350@b4e4af47ca49b25e3bbf558f593da6bd059a9d7a` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=21398 skipped=8 runner_exit=0 min_tests=none` | 2026-12-27T15:46:57Z at `af49093d3569` |
| `2026-12-27-devops-a-slow-web-start-rolls-back-the-deploy-and-takes-the-api-down` | 1 commit(s) carrying `Plan: 2026-12-27-devops-a-slow-web-start-rolls-back-the-deploy-and-takes-the-api-down` | `review-arm:ba791a13-43cd-44f1-b7c4-014d898c0e5d@7a90999deae21976a41dd585fea41fd341f31cce` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=698 skipped=0 runner_exit=0 min_tests=none` | 2026-12-27T17:39:10Z at `7a90999deae2` |
| `2026-12-18-qontinui-web-has-331-open-pip-advisories-that-no-plan-fixes` | 1 commit(s) carrying `Plan: 2026-12-18-qontinui-web-has-331-open-pip-advisories-that-no-plan-fixes` | `review-arm:e92f2666-b5c4-4417-bf7e-a3592a450585@f710d721d6a2145f34d0175ec21fa0e37ad315e2` | `========== 470 passed, 144 skipped, 32 warnings in 950.52s (0:15:50) ==========` | 2026-12-29T05:44:20Z at `f710d721d6a2` |
| `2026-12-29-test-run-detail-page-pages-within-the-api-limits` | 9 commit(s) carrying `Plan: 2026-12-29-test-run-detail-page-pages-within-the-api-limits` | `review-arm:e593d2e0-03f2-4d5a-b3f1-93a7dab06ea1@ed9b5487fb196b3e7575ecd146b186dd8a63dd82` | `Tests  5 passed (5)` | 2026-12-30T00:08:39Z at `ed9b5487fb19` |
| `2026-12-30-followup-qontinui-web-corrected-edge` | 1 commit(s) carrying `Plan: 2026-12-30-followup-qontinui-web-corrected-edge` | `code-reviewer:a874da0179f9f1974` | `Tests  322 passed (322)` | 2026-12-30T09:58:22Z at `b230fe4660ef` |
| `2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail` | 5 commit(s) carrying `Plan: 2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail` | `review-arm:03af7b57-4689-4bc6-88cb-d904f48aa0c9@9d7185c335e6f2ce46c65d505e13803ed8d7f012` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=21864 skipped=8 runner_exit=0 min_tests=none` | 2026-12-30T21:38:20Z at `9d7185c335e6` |
| `2026-12-08-web-error-envelope-labels-unmapped-4xx-as-internal-server-error` | 1 commit(s) carrying `Plan: 2026-12-08-web-error-envelope-labels-unmapped-4xx-as-internal-server-error` | `review-arm:03af7b57-4689-4bc6-88cb-d904f48aa0c9@c471b2d4e4711fab09d2239933972ecc214791fb` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=391 skipped=0 runner_exit=0 min_tests=none` | 2026-12-30T22:55:41Z at `c471b2d4e471` |
| `2026-12-08-an-agent-cannot-publish-a-tenants-build-record` | 1 commit(s) carrying `Plan: 2026-12-08-an-agent-cannot-publish-a-tenants-build-record` | `review-arm:03af7b57-4689-4bc6-88cb-d904f48aa0c9@ec00b50ca9737b02a19316e039d485e996e71ee6` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=463 skipped=0 runner_exit=0 min_tests=none` | 2026-12-31T01:06:32Z at `ec00b50ca973` |

## Rebase proof (D4 step 2)

The closer rebased the batch by hand. Every commit is still there, in order, with its author and message. These changed, and were reviewed as `code-reviewer-dbc7b6b9`:

- fix: export an IF's only branch as a branch, not as the next action
- test: lower the count of free-text refusals to what the lane has
- fix: the run pages say what they count and why a run broke
- fix: Spec CI counts a transition that throws as attempted and failed

Every difference from a plain rebase, and the test that would fail if it were wrong (all texts and answers: `refs/lanes/auto-4/resolved/1`):

| Item | Kind | Plan | File | Commit | Test |
|---|---|---|---|---|---|
| `cf0fa3c4dc697270` | conflict | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/components/scheduler/ExecutionHistory.tsx` | `95fc759c1614` | none: no test asserts that a deleted file stays away; npm run type-check would notice an importer left behind (ran clean at ebe73b0a5958) |
| `e6be3849bc1938b9` | conflict | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/components/scheduler/ScheduleEditor.tsx` | `95fc759c1614` | none: no test asserts that a deleted file stays away; npm run type-check would notice an importer left behind (ran clean at ebe73b0a5958) |
| `f350c3b975180e4a` | conflict | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/components/scheduler/ScheduleManager.tsx` | `95fc759c1614` | none: no test asserts that a deleted file stays away; npm run type-check would notice an importer left behind (ran clean at ebe73b0a5958) |
| `824e908a7be16786` | outside | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/branch-connections.ts` | `95fc759c1614` | frontend/src/lib/config-exporter.branches.test.ts (withEveryBranch through the export); an unused import has no test of its own |
| `f101896f10812759` | outside | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/branch-connections.ts` | `95fc759c1614` | frontend/src/lib/config-exporter.branches.test.ts > the branches of an exported workflow |
| `ebb391c7cb5e4335` | outside | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/config-exporter.branches.test.ts` | `95fc759c1614` | frontend/src/lib/config-exporter.branches.test.ts (the file fails to load when the import stays) |
| `eeb9e1a69ed1a9d4` | outside | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/config-exporter.branches.test.ts` | `95fc759c1614` | frontend/src/lib/config-exporter.branches.test.ts (the rest of the file runs without the helper) |
| `8b55de536193f8d7` | outside | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/config-exporter.branches.test.ts` | `95fc759c1614` | frontend/src/lib/config-exporter.branches.test.ts > the branches of an exported workflow |
| `1281999aac9e26b5` | outside | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/config-exporter.branches.test.ts` | `95fc759c1614` | frontend/src/lib/config-exporter.branches.test.ts > a list of actions with an IF > stays a list when an old sequential file with IF is loaded |
| `0d59fa1489d299cb` | conflict | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/config-importer.ts` | `95fc759c1614` | frontend/src/lib/config-exporter.branches.test.ts covers the export and the live load path; the importer's own rules have no code left to test |
| `b678d89954d59403` | outside | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/export-schema.ts` | `95fc759c1614` | none: a blank line at the end of a file has no behaviour; the formatter check would notice it |
| `6c2b4140664039ee` | conflict | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/export-schema.ts` | `95fc759c1614` | none: no test asserts that deleted types stay away; npm run type-check would notice an importer left behind (ran clean at ebe73b0a5958) |
| `e0c560872428a423` | conflict | `2026-12-29-test-run-detail-page-pages-within-the-api-limits` | `frontend/src/utils/exportCSV.ts` | `063978de8e59` | frontend/src/utils/exportCSV.test.ts > names devices as the table does and defuses formula names; frontend/src/services/testing-service.test.ts > writes the tit |
| `8740307a76d35089` | conflict | `2026-12-29-test-run-detail-page-pages-within-the-api-limits` | `backend/tests/test_refusal_ratchet.py` | `529dcdf90d2a` | backend/tests/test_refusal_ratchet.py::test_bare_refusal_count_matches_baseline |
| `997ea1e33145b4ca` | conflict | `2026-12-29-test-run-detail-page-pages-within-the-api-limits` | `frontend/src/utils/exportCSV.ts` | `3b46362572bc` | none: the wording of a comment; the behaviour it describes is held by frontend/src/utils/exportCSV.test.ts |
| `65ca2877cd8dce21` | conflict | `2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail` | `frontend/tests/spec-ci/run-spec-ci.ts` | `1b593cf9aee3` | npm run type-check:spec-ci (dropping the argument is error TS2345); frontend/tests/spec-ci/transition-accounting.test.ts > gateVerdict > fails on too many rende |
| `0979a5281fc2ea7d` | outside | `2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail` | `frontend/tests/spec-ci/transition-accounting.test.ts` | `1b593cf9aee3` | frontend/tests/spec-ci/transition-accounting.test.ts > gateVerdict |
| `861d985990677edc` | outside | `2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail` | `frontend/tests/spec-ci/transition-accounting.test.ts` | `1b593cf9aee3` | frontend/tests/spec-ci/transition-accounting.test.ts > gateVerdict > fails on too many renderer crashes |
| `26f3e0a728a4b432` | outside | `2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail` | `frontend/tests/spec-ci/transition-accounting.ts` | `1b593cf9aee3` | npm run type-check:spec-ci; frontend/tests/spec-ci/transition-accounting.test.ts > gateVerdict |
| `e27fc2b524e1807c` | outside | `2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail` | `frontend/tests/spec-ci/transition-accounting.ts` | `1b593cf9aee3` | frontend/tests/spec-ci/transition-accounting.test.ts > gateVerdict > fails on too many renderer crashes |

Full verification of this tree: `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=373 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=13 skipped=2 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=191 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=40 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=26 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=27 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=714 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=798 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=612 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=811 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=454 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=953 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1034 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=509 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=613 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=768 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=156 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=731 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=545 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=443 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=374 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=535 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=658 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=566 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=991 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1246 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=314 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=513 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=682 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=707 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=593 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=855 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=725 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=329 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=488 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=373 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3684 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=4069 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3346 skipped=5 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3991 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3800 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3929 skipped=2 runner_exit=0 min_tests=none`

These commands fail on this tree and, the same command, on `main` 5df0a88005aa as well:

- `bash /data/qontinui/scratch/.claude-sales/claude-1000/-home-jspinak-Projects-qontinui-root/23f7d02b-cf6a-42f9-905a-251015596ea2/scratchpad/lane/web-verify-native.sh part pytest-27 /data/qontinui/scrat`

`git range-diff 36497a196578..ec00b50ca973 5df0a88005aa..ebe73b0a5958`:

```
 1:  120b01289 !  1:  55c4413b2 fix: export the rectangle of a region drawn in the app
    @@ Commit message
         Change-Id: I7551ca26baeb97927e854965b91090aef9499eb1
         Session-Id: 184cf9d4-b6d5-4aa4-a4ce-be5b2017436b
         Session-Name: resume-unit-da389f93-cdd51c6f
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/lib/config-exporter.state-regions.test.ts (new) ##
     @@
 2:  4f9e136a4 !  2:  9238eb59b test: skip the Linux-only CI-script tests on Windows
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: 68e8cd26-245a-4787-bbb1-13cc7208ddbe
         Session-Name: resume-overlord-obligation-0e350e98
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## backend/tests/setup_death_git.py ##
     @@ backend/tests/setup_death_git.py: def run_pytest_probe(tmp_path: Path, source: str, *extra: str) -> tuple[int, str
 3:  cca9e015a !  3:  ccaefd9e3 test: make test_wait_for_http.py pass on Windows
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: 68e8cd26-245a-4787-bbb1-13cc7208ddbe
         Session-Name: resume-overlord-obligation-0e350e98
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## backend/tests/test_wait_for_http.py ##
     @@ backend/tests/test_wait_for_http.py: LOOP_WITH_CURL = re.compile(
 4:  77319f703 !  4:  2a250506b fix: keep every row of a ScrollArea inside its pane
    @@ Commit message
         Session-Id: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Session-Name: resume-unit-fbdcaa22-repo_intake-hold
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: too: `@min-[45rem]/record-row:` beside the reason, `@min-[53rem]/record-row:`
 5:  4d43bf807 !  5:  b18338513 fix: keep what the title of a parent says when a pane offers a whole text
    @@ Commit message
         Session-Id: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Session-Name: resume-unit-fbdcaa22-repo_intake-hold
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/components/annotations/ScreenshotThumbnailStrip.tsx ##
     @@ frontend/src/components/annotations/ScreenshotThumbnailStrip.tsx: import { Plus, ChevronLeft, ChevronRight } from "lucide-react";
 6:  2e8c862b1 !  6:  11f440390 fix: keep the rows of two more dialogs inside their pane
    @@ Commit message
         Session-Id: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Session-Name: resume-unit-fbdcaa22-repo_intake-hold
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/components/builders/AddToWorkflowDialog.tsx ##
     @@ frontend/src/components/builders/AddToWorkflowDialog.tsx: export function AddToWorkflowDialog({
 7:  e919571db !  7:  034b88c02 fix: reach what a long word or a low window pushed out of a pane
    @@ Commit message
         Session-Id: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Session-Name: resume-unit-fbdcaa22-repo_intake-hold
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/app/(app)/automation-builder/dependencies/_components/AnalysisPanel.tsx ##
     @@ frontend/src/app/(app)/automation-builder/dependencies/_components/AnalysisPanel.tsx: export function AnalysisPanel({
 8:  8fadb2f92 !  8:  9844dc069 fix: keep the dialog Project Screenshots inside its edge
    @@ Commit message
         Session-Id: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Session-Name: resume-unit-fbdcaa22-repo_intake-hold
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/components/state-discovery/ProjectScreenshotSelector.tsx ##
     @@ frontend/src/components/state-discovery/ProjectScreenshotSelector.tsx: const ProjectScreenshotSelector: React.FC<ProjectScreenshotSelectorProps> = ({
 9:  c0b55149e !  9:  e2c17f515 fix: keep the ends of two more rows inside their pane
    @@ Commit message
         Session-Id: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Session-Name: resume-unit-fbdcaa22-repo_intake-hold
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/TimelineTab.tsx ##
     @@ frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/TimelineTab.tsx: export function TimelineTab({ transitions, onImageSelect }: TimelineTabProps) {
10:  9cc41e15c ! 10:  3aa0deed2 fix: a long category in the lists of shared skills wraps
    @@ Commit message
         Session-Id: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Session-Name: resume-unit-fbdcaa22-repo_intake-hold
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/components/ui/scroll-area.tsx ##
     @@ frontend/src/components/ui/scroll-area.tsx: const SHORTENED = '[class*="truncate"], [class*="line-clamp"]';
11:  b61919816 ! 11:  06d63ab94 fix: a long author's name in the lists of shared skills wraps
    @@ Commit message
         Session-Id: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Session-Name: resume-unit-fbdcaa22-repo_intake-hold
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/components/workflow-builder/_components/skill-sharing/SkillMetadata.tsx ##
     @@ frontend/src/components/workflow-builder/_components/skill-sharing/SkillMetadata.tsx: export function SkillMetadata({ skill }: { skill: OrgSkill }) {
12:  fea90c2b9 ! 12:  419a8eca6 fix: the arrows of the screenshot strip scroll it
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Session-Name: resume-unit-fbdcaa22-repo_intake-hold
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: console narrowed by the sidebar, a split pane or a dialog would keep it
13:  d3f8b2a6b ! 13:  95fc759c1 fix: export an IF's only branch as a branch, not as the next action
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: f6b9e168-7ce4-4ac5-b849-15a23e938418
         Session-Name: post-merge-qontinui#178
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## backend/app/api/v1/endpoints/scheduler.py (deleted) ##
     @@
    @@ frontend/src/components/scheduler/ExecutionHistory.tsx (deleted)
     @@
     -"use client";
     -
    --import React, { useState } from "react";
    +-import { useState } from "react";
     -import {
     -  Card,
     -  CardContent,
    @@ frontend/src/components/scheduler/ScheduleEditor.tsx (deleted)
     @@
     -"use client";
     -
    --import React, { useState, useEffect } from "react";
    +-import { useState, useEffect } from "react";
     -import {
     -  Dialog,
     -  DialogContent,
    @@ frontend/src/components/scheduler/ScheduleManager.tsx (deleted)
     @@
     -"use client";
     -
    --import React, { useState } from "react";
    +-import { useState } from "react";
     -import { Button } from "@/components/ui/button";
     -import { DestructiveButton } from "@/components/ui/destructive-button";
     -import {
    @@ frontend/src/lib/branch-connections.ts (new)
     + * marked as a graph: there it leads to the next action, whichever branch was taken.
     + */
     +
    -+import type { ActionOutputs } from "./export-schema";
    -+
     +interface BranchingAction {
     +  type: string;
     +  config?: unknown;
    @@ frontend/src/lib/branch-connections.ts (new)
     +    ...main,
     +    ...Array.from({ length: missing > 0 ? missing : 0 }, () => []),
     +  ];
    -+}
    -+
    -+/** The lists that lead from every branch of an action to the same connections. */
    -+export function fromEveryBranch<C>(
    -+  action: BranchingAction,
    -+  connections: C[]
    -+): C[][] {
    -+  const count = Math.max(branchCount(action), 1);
    -+  return Array.from({ length: count }, () => [...connections]);
    -+}
    -+
    -+/**
    -+ * Whether a workflow with an IF or SWITCH is a plain list: the connections only say
    -+ * that each action follows the one before it, whichever branch that one took.
    -+ */
    -+export function isList(
    -+  actions: (BranchingAction & { id: string })[],
    -+  connections: Record<string, ActionOutputs>
    -+): boolean {
    -+  return (
    -+    actions.some((action) => branchCount(action) > 0) &&
    -+    actions.every(({ id }, i) => {
    -+      const next = actions[i + 1];
    -+      const leaving = Object.entries(connections[id] ?? {}).flatMap(
    -+        ([output, lists]) =>
    -+          (Array.isArray(lists) ? lists : []).flatMap((list, position) =>
    -+            list.map(({ action }) => `${output} ${position} ${action}`)
    -+          )
    -+      );
    -+      return next
    -+        ? leaving.length === 1 &&
    -+            leaving[0] === `main 0 ${next.id}` &&
    -+            connections[id]?.main?.length === 1
    -+        : leaving.length === 0;
    -+    })
    -+  );
     +}
     
      ## frontend/src/lib/config-exporter.branches.test.ts (new) ##
    @@ frontend/src/lib/config-exporter.branches.test.ts (new)
     +import type { Workflow } from "./action-schema";
     +import { validateWorkflow } from "./action-schema/workflow-validation";
     +import { ConfigExporter } from "./config-exporter";
    -+import { ConfigImporter } from "./config-importer";
     +import type { QontinuiConfig } from "./export-schema";
     +
     +const to = (action: string) => [{ action, type: "main" as const, index: 0 }];
    @@ frontend/src/lib/config-exporter.branches.test.ts (new)
     +  return (await exported(workflow)).workflows[0]!.connections;
     +}
     +
    -+/** Imports an exported workflow after its connections were replaced. */
    -+async function imported(
    -+  workflow: Workflow,
    -+  connections: unknown
    -+): Promise<Workflow> {
    -+  const file = await exported(workflow);
    -+  file.workflows[0]!.connections = connections as never;
    -+  const result = await new ConfigImporter().importConfiguration(file);
    -+  return result.workflows![0]!;
    -+}
    -+
     +describe("the branches of an exported workflow", () => {
     +  it.each([
     +    ["the True branch", IF, [to("a1")], [to("a1"), []]],
    @@ frontend/src/lib/config-exporter.branches.test.ts (new)
     +  });
     +});
     +
    -+describe("a single list that follows whichever branch was taken", () => {
    -+  it("leaves every branch after an import, and after another export", async () => {
    -+    const workflow = await imported(workflowWith(IF, {}), {
    -+      a0: { main: [to("a1")], error: [to("a2")] },
    -+    });
    -+    const expected = { main: [to("a1"), to("a1")], error: [to("a2")] };
    -+    expect(workflow.connections.a0).toEqual(expected);
    -+    expect((await exportedConnections(workflow)).a0).toEqual(expected);
    -+  });
    -+
    -+  it("stays the first branch in a workflow drawn as a graph", async () => {
    -+    const workflow = await imported(
    -+      workflowWith(IF, {}, { viewMode: "graph" }),
    -+      { a0: { main: [to("a1")] } }
    -+    );
    -+    expect(workflow.connections.a0).toEqual({ main: [to("a1")] });
    -+  });
    -+
    -+  it("stays a single list after an action that does not branch", async () => {
    -+    const workflow = await imported(workflowWith(WAIT, {}), {
    -+      a0: { main: [to("a1")] },
    -+    });
    -+    expect(workflow.connections.a0).toEqual({ main: [to("a1")] });
    -+  });
    -+
    -+  it("leaves two branches that differ as they are", async () => {
    -+    const connections = { a0: { main: [to("a1"), to("a2")] } };
    -+    const workflow = await imported(workflowWith(IF, {}), connections);
    -+    expect(workflow.connections).toEqual(connections);
    -+  });
    -+});
    -+
     +describe("a list of actions with an IF", () => {
    -+  it.each([[{ viewMode: "sequential" }], [{}]])(
    -+    "is a list again after an export and an import (%o)",
    -+    async (metadata) => {
    -+      const chain = { a0: { main: [to("a1")] }, a1: { main: [to("a2")] } };
    -+      const workflow = await imported(workflowWith(IF, {}, metadata), chain);
    -+      expect(isLinearWorkflow(workflow)).toBe(true);
    -+      expect(workflow.connections).toEqual({});
    -+      expect(await exportedConnections(workflow)).toEqual({
    -+        ...chain,
    -+        a2: { main: [] },
    -+      });
    -+    }
    -+  );
    -+
    -+  it("is not one when an action follows an error", async () => {
    -+    const connections = {
    -+      a0: { main: [to("a1")], error: [to("a2")] },
    -+      a1: { main: [to("a2")] },
    -+    };
    -+    const workflow = await imported(workflowWith(IF, {}), connections);
    -+    expect(workflow.connections.a0!.error).toEqual([to("a2")]);
    -+  });
    -+
    -+  it("is not one when only the first branch goes on", async () => {
    -+    const connections = {
    -+      a0: { main: [to("a1"), []] },
    -+      a1: { main: [to("a2")] },
    -+    };
    -+    const workflow = await imported(workflowWith(IF, {}), connections);
    -+    expect(workflow.connections).toEqual(connections);
    -+  });
    -+
    -+  it("is not one when the last action leads back", async () => {
    -+    const connections = {
    -+      a0: { main: [to("a1")] },
    -+      a1: { main: [to("a2")] },
    -+      a2: { main: [to("a0")] },
    -+    };
    -+    const workflow = await imported(workflowWith(IF, {}), connections);
    -+    expect(workflow.connections.a2).toEqual({ main: [to("a0")] });
    -+  });
    -+
    -+  it("is not one when it was drawn as a graph", async () => {
    -+    const chain = { a0: { main: [to("a1")] }, a1: { main: [to("a2")] } };
    -+    const workflow = await imported(
    -+      workflowWith(IF, {}, { viewMode: "graph" }),
    -+      chain
    -+    );
    -+    expect(workflow.connections).toEqual(chain);
    -+  });
    -+
     +  it.each(["IF", "LOOP", "WAIT"])(
     +    "stays a list when an old sequential file with %s is loaded",
     +    async (type) => {
    @@ frontend/src/lib/config-exporter.ts: export class ConfigExporter {
              id: workflow.id,
              name: workflow.name,
     
    - ## frontend/src/lib/config-importer.ts ##
    -@@ frontend/src/lib/config-importer.ts: import {
    -   Category,
    - } from "./export-schema";
    - import { Workflow, Action } from "./action-schema";
    -+import { fromEveryBranch, isList } from "./branch-connections";
    - import { migrateConfigToLatest, needsMigration } from "./config-migration";
    - import { CURRENT_VERSION } from "./config-migration/migrations";
    - 
    -@@ frontend/src/lib/config-importer.ts: export class ConfigImporter {
    -       // Convert connections from export format to action-schema format
    -       // The main difference is Connection.type must be narrowed from string to specific types
    -       const connections: Workflow["connections"] = {};
    -+      const drawnAsGraph = exportWorkflow.metadata?.viewMode === "graph";
    -+      const actionsById = new Map(
    -+        exportWorkflow.actions?.map((action) => [action.id, action])
    -+      );
    -+
    -+      // The export writes a list of actions as a chain. An editor reads it as a list
    -+      // again only without the chain, which the first branch would own otherwise.
    -+      const list =
    -+        !drawnAsGraph &&
    -+        isList(exportWorkflow.actions || [], exportWorkflow.connections || {});
    - 
    -       for (const [actionId, outputs] of Object.entries(
    --        exportWorkflow.connections || {}
    -+        list ? {} : exportWorkflow.connections || {}
    -       )) {
    -         const convertedOutputs: Workflow["connections"][string] = {};
    - 
    -@@ frontend/src/lib/config-importer.ts: export class ConfigImporter {
    -           }
    -         }
    - 
    -+        // The canvas would draw a single list as the first branch only
    -+        const source = actionsById.get(actionId);
    -+        const [next, ...others] = convertedOutputs.main ?? [];
    -+        if (source && next && others.length === 0 && !drawnAsGraph) {
    -+          convertedOutputs.main = fromEveryBranch(source, next);
    -+        }
    -+
    -         connections[actionId] = convertedOutputs;
    -       }
    - 
    -@@ frontend/src/lib/config-importer.ts: export class ConfigImporter {
    -           exportWorkflow.actions?.map((action) => this.importAction(action)) ||
    -           [],
    -         connections,
    --        metadata: exportWorkflow.metadata || {},
    -+        metadata: list
    -+          ? { ...exportWorkflow.metadata, viewMode: "sequential" }
    -+          : exportWorkflow.metadata || {},
    -       };
    - 
    -       // Import initialStateIds if present (for Main category workflows)
    -
      ## frontend/src/lib/config-migration/validation-schemas.ts ##
     @@ frontend/src/lib/config-migration/validation-schemas.ts: export const configV2Schema = z.object({
        categories: z.array(z.string()).optional(),
    @@ frontend/src/lib/export-schema.ts: export interface QontinuiConfig {
      
      /**
     @@ frontend/src/lib/export-schema.ts: export interface PerformanceSettings {
    +   cacheImages: boolean;
        optimizeSearch: boolean;
      }
    - 
    +-
     -// Scheduler interfaces
     -export type TriggerType = "TIME" | "INTERVAL" | "STATE" | "MANUAL";
     -export type CheckMode = "CHECK_ALL" | "CHECK_INACTIVE_ONLY";
    @@ frontend/src/lib/export-schema.ts: export interface PerformanceSettings {
     -  errors: string[];
     -  metadata: Record<string, unknown>;
     -}
    --
    - // Validation schema using JSON Schema format
    - export const configJsonSchema = {
    -   $schema: "http://json-schema.org/draft-07/schema#",
     
      ## frontend/src/lib/persistence/index.ts ##
     @@ frontend/src/lib/persistence/index.ts: export type {
14:  0e1293bb8 ! 14:  660b84c31 feat: the overview's Correct? row shows what was independently checked
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: fc83333b-a551-4e3d-a846-32aefea24350
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx ##
     @@ frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx: import {
15:  dafd4abf0 ! 15:  09069c882 fix: resolve follow-up c1d21f6e-db59-4cad-a43d-79b28b30a13c — name the roster's own gap over a qualified zero
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: fc83333b-a551-4e3d-a846-32aefea24350
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/components/admin/coord/coordHomeStatus.test.ts ##
     @@ frontend/src/components/admin/coord/coordHomeStatus.test.ts: describe("needs_me questions_coverage — a stale scan's counts are never defini
16:  474645d36 ! 16:  7ed8074bd fix: the Correct? row counts every check that did not hold
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: fc83333b-a551-4e3d-a846-32aefea24350
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx ##
     @@ frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx: import {
17:  e6f6820ca ! 17:  da1f40f29 test: the wire-body test of the Correct? row stands in its own file
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: fc83333b-a551-4e3d-a846-32aefea24350
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/app/(app)/admin/coord/home/page.correctness.test.tsx ##
     @@ frontend/src/app/(app)/admin/coord/home/page.correctness.test.tsx: describe("/admin/coord/home — the Correct? row over coord's reading", () => {
18:  42977ac65 ! 18:  c1dabbccf fix: the Correct? row says "none recorded", and says nothing shipped plainly
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: fc83333b-a551-4e3d-a846-32aefea24350
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx ##
     @@ frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx: function CorrectnessReading({ inputs }: { inputs: CorrectnessInputs }) {
19:  1653a45b8 ! 19:  4c5a95ee8 fix: checks with no final verdict are not "no verdicts in window"
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: fc83333b-a551-4e3d-a846-32aefea24350
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: The same strip shows the other half of R1: beside a count that leaves some rows
20:  6a85179c3 ! 20:  9cf6b03a3 fix: the overview does not call correctness measured over no verdict
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: fc83333b-a551-4e3d-a846-32aefea24350
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: patterns.
21:  af49093d3 ! 21:  0e9f5fe60 fix: the Correct? row's windows are of work shipped, and say so
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: fc83333b-a551-4e3d-a846-32aefea24350
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: patterns.
22:  7a90999de ! 22:  5776f1981 feat(deploy): the web image can prove it starts before it replaces production
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: ba791a13-43cd-44f1-b7c4-014d898c0e5d
         Session-Name: resume-unit-f27804fa-dev-ops-aa04b2cd
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## .github/workflows/deploy-web.yml ##
     @@ .github/workflows/deploy-web.yml: jobs:
23:  f710d721d ! 23:  b1367e95d chore(deps): delete the root Python project that nothing installs
    @@ Commit message
         Change-Id: I7551ca26baeb97927e854965b91090aef9499eb1
         Session-Id: e92f2666-b5c4-4417-bf7e-a3592a450585
         Session-Name: resume-unit-a62277e3-4594840a
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## .github/dependabot.yml ##
     @@ .github/dependabot.yml: updates:
24:  e70fee143 ! 24:  77c36158a fix: mypy passes on Windows again
    @@ Commit message
         Change-Id: I7551ca26baeb97927e854965b91090aef9499eb1
         Session-Id: e593d2e0-03f2-4d5a-b3f1-93a7dab06ea1
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## backend/app/main.py ##
     @@
25:  77a4d69b6 ! 25:  1af193f6f fix: a run's issues list in full, in a fixed order, and a run says why it stopped
    @@ Commit message
         Change-Id: I7551ca26baeb97927e854965b91090aef9499eb1
         Session-Id: e593d2e0-03f2-4d5a-b3f1-93a7dab06ea1
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## backend/app/api/v1/endpoints/execution.py ##
     @@ backend/app/api/v1/endpoints/execution.py: from qontinui_schemas.api.execution import (
26:  22437f8fe ! 26:  c826d0757 fix: the test run page asks for steps and issues within the API's limits
    @@ Commit message
         Change-Id: I7551ca26baeb97927e854965b91090aef9499eb1
         Session-Id: e593d2e0-03f2-4d5a-b3f1-93a7dab06ea1
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/services/fetch-all-pages.ts (new) ##
     @@
27:  60839632f ! 27:  063978de8 fix: the test run pages show the whole run, or say why they cannot
    @@ Commit message
         Change-Id: I7551ca26baeb97927e854965b91090aef9499eb1
         Session-Id: e593d2e0-03f2-4d5a-b3f1-93a7dab06ea1
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/specs/pages/qa-dashboard-run-detail/state-machine.derived.json ##
     @@
    @@ frontend/src/test/executionApiFixture.tsx (new)
     
      ## frontend/src/utils/exportCSV.ts ##
     @@ frontend/src/utils/exportCSV.ts: export function exportRunnerSessionsCSV(
    - /**
    -  * Escape CSV field - handle commas, quotes, and newlines
    +  * Escape a CSV field: quote it when it holds a delimiter, and prefix one a
    +  * spreadsheet would run as a formula, since device names are user input.
       */
     -function escapeCSVField(field: string): string {
     +export function escapeCSVField(field: string): string {
    -   if (field.includes(",") || field.includes('"') || field.includes("\n")) {
    -     return `"${field.replace(/"/g, '""')}"`;
    -   }
    +   const text = /^[=+\-@\t\r]/.test(field) ? `'${field}` : field;
    +   return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    + }
     
      ## frontend/tests/e2e/pages/qa-dashboard.spec.ts ##
     @@
28:  0ab9d2444 <  -:  --------- test: lower the count of free-text refusals to what the lane has
 -:  --------- > 28:  529dcdf90 test: lower the count of free-text refusals to what the lane has
29:  3006c7db8 ! 29:  60e513c82 test: open the comparison and the deficiencies by their pages
    @@ Commit message
         Change-Id: I7551ca26baeb97927e854965b91090aef9499eb1
         Session-Id: e593d2e0-03f2-4d5a-b3f1-93a7dab06ea1
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/components/testing/comparePages.test.tsx (new) ##
     @@
30:  64fa996f7 ! 30:  73b65ed5c fix: runs that started together list in a fixed order
    @@ Commit message
         Change-Id: I7551ca26baeb97927e854965b91090aef9499eb1
         Session-Id: e593d2e0-03f2-4d5a-b3f1-93a7dab06ea1
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## backend/app/repositories/execution_run.py ##
     @@ backend/app/repositories/execution_run.py: class ExecutionRunRepository:
31:  2de15b9b6 ! 31:  3b4636257 fix: the run pages say what they count and why a run broke
    @@ Commit message
         Change-Id: I7551ca26baeb97927e854965b91090aef9499eb1
         Session-Id: e593d2e0-03f2-4d5a-b3f1-93a7dab06ea1
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
      ## frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/CoverageTab.tsx ##
     @@ frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/CoverageTab.tsx: import {
    @@ frontend/src/test/executionApiFixture.tsx: class FakeExecutionApi {
     
      ## frontend/src/utils/exportCSV.ts ##
     @@ frontend/src/utils/exportCSV.ts: export function exportRunnerSessionsCSV(
    - }
      
      /**
    -- * Escape CSV field - handle commas, quotes, and newlines
    -+ * Escape a CSV field: quote it when it holds a delimiter, and prefix one a
    +  * Escape a CSV field: quote it when it holds a delimiter, and prefix one a
    +- * spreadsheet would run as a formula, since device names are user input.
     + * spreadsheet would run as a formula, since names and titles are user input.
       */
      export function escapeCSVField(field: string): string {
    --  if (field.includes(",") || field.includes('"') || field.includes("\n")) {
    --    return `"${field.replace(/"/g, '""')}"`;
    --  }
    --  return field;
    -+  const text = /^[=+\-@\t\r]/.test(field) ? `'${field}` : field;
    -+  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    - }
    +   const text = /^[=+\-@\t\r]/.test(field) ? `'${field}` : field;
32:  ed9b5487f ! 32:  782ed2e49 fix: the run pages claim only what was recorded
    @@ Commit message
         Change-Id: I7551ca26baeb97927e854965b91090aef9499eb1
         Session-Id: e593d2e0-03f2-4d5a-b3f1-93a7dab06ea1
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
    +    Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
     
[cut: the whole range-diff is 808 lines; the command above prints it]
```

