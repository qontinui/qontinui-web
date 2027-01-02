Lane `qontinui/qontinui-web/auto-4` batch 1: 12 released plan range(s), rebased onto `main` 51324ddbf844.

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
| `2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail` | 7 commit(s) carrying `Plan: 2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail` | `review-arm:03af7b57-4689-4bc6-88cb-d904f48aa0c9@9d7185c335e6f2ce46c65d505e13803ed8d7f012` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=21864 skipped=8 runner_exit=0 min_tests=none` | 2026-12-30T21:38:20Z at `9d7185c335e6` |
| `2026-12-08-web-error-envelope-labels-unmapped-4xx-as-internal-server-error` | 1 commit(s) carrying `Plan: 2026-12-08-web-error-envelope-labels-unmapped-4xx-as-internal-server-error` | `review-arm:03af7b57-4689-4bc6-88cb-d904f48aa0c9@c471b2d4e4711fab09d2239933972ecc214791fb` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=391 skipped=0 runner_exit=0 min_tests=none` | 2026-12-30T22:55:41Z at `c471b2d4e471` |
| `2026-12-08-an-agent-cannot-publish-a-tenants-build-record` | 1 commit(s) carrying `Plan: 2026-12-08-an-agent-cannot-publish-a-tenants-build-record` | `review-arm:03af7b57-4689-4bc6-88cb-d904f48aa0c9@ec00b50ca9737b02a19316e039d485e996e71ee6` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=463 skipped=0 runner_exit=0 min_tests=none` | 2026-12-31T01:06:32Z at `ec00b50ca973` |

## Rebase proof (D4 step 2)

The closer rebased the batch by hand. Every commit is still there, in order, with its author and message. These changed, and were reviewed as `code-reviewer-d4f948e9-conflict-4-round-1`:

- test: lower the count of free-text refusals to what the lane has

Every difference from a plain rebase, and the test that would fail if it were wrong (all texts and answers: `refs/lanes/auto-4/resolved/1`):

| Item | Kind | Plan | File | Commit | Test |
|---|---|---|---|---|---|
| `10d89336b0b069b8` | conflict | `2026-12-29-test-run-detail-page-pages-within-the-api-limits` | `backend/tests/test_refusal_ratchet.py` | `7748aaee5de7` | backend/tests/test_refusal_ratchet.py::test_bare_refusal_count_matches_baseline |

Full verification of this tree: `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=13 skipped=2 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=376 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=191 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=27 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=376 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=40 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=26 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=4128 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3765 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3722 skipped=7 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3825 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3925 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3761 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=156 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=477 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=681 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=801 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=669 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=617 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=297 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=354 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=759 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=608 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=383 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=37 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=585 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=900 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=269 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=662 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=600 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=651 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=383 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=866 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=487 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=38 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=339 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=316 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=164 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=649 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=736 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=712 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=346 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=832 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=118 skipped=5 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=486 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=189 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=140 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=544 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=843 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1230 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=131 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=478 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=151 skipped=0 runner_exit=0 min_tests=none`

`git range-diff 778964457205..caaa9919cf0d 51324ddbf844..d0cd13170e21`:

```
 1:  74505a3ea !  1:  c16d6fc91 fix: export the rectangle of a region drawn in the app
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/lib/config-exporter.state-regions.test.ts (new) ##
     @@
 2:  3458e6967 !  2:  5e3e34297 test: skip the Linux-only CI-script tests on Windows
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## backend/tests/setup_death_git.py ##
     @@ backend/tests/setup_death_git.py: def run_pytest_probe(tmp_path: Path, source: str, *extra: str) -> tuple[int, str
 3:  0701c5b9d !  3:  f33b8786a test: make test_wait_for_http.py pass on Windows
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## backend/tests/test_wait_for_http.py ##
     @@ backend/tests/test_wait_for_http.py: LOOP_WITH_CURL = re.compile(
 4:  241a69c51 !  4:  444fa9b4d fix: keep every row of a ScrollArea inside its pane
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: too: `@min-[45rem]/record-row:` beside the reason, `@min-[53rem]/record-row:`
 5:  1be24008b !  5:  791ee8bfd fix: keep what the title of a parent says when a pane offers a whole text
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/components/annotations/ScreenshotThumbnailStrip.tsx ##
     @@ frontend/src/components/annotations/ScreenshotThumbnailStrip.tsx: import { Plus, ChevronLeft, ChevronRight } from "lucide-react";
 6:  8e40d273c !  6:  1041e461d fix: keep the rows of two more dialogs inside their pane
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/components/builders/AddToWorkflowDialog.tsx ##
     @@ frontend/src/components/builders/AddToWorkflowDialog.tsx: export function AddToWorkflowDialog({
 7:  6b4bf2ff2 !  7:  f12607d3e fix: reach what a long word or a low window pushed out of a pane
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/app/(app)/automation-builder/dependencies/_components/AnalysisPanel.tsx ##
     @@ frontend/src/app/(app)/automation-builder/dependencies/_components/AnalysisPanel.tsx: export function AnalysisPanel({
 8:  7718740bc !  8:  429c8cf33 fix: keep the dialog Project Screenshots inside its edge
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/components/state-discovery/ProjectScreenshotSelector.tsx ##
     @@ frontend/src/components/state-discovery/ProjectScreenshotSelector.tsx: const ProjectScreenshotSelector: React.FC<ProjectScreenshotSelectorProps> = ({
 9:  e1023fefc !  9:  14a9bcd7b fix: keep the ends of two more rows inside their pane
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/TimelineTab.tsx ##
     @@ frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/TimelineTab.tsx: export function TimelineTab({ transitions, onImageSelect }: TimelineTabProps) {
10:  15db13de8 ! 10:  97957833d fix: a long category in the lists of shared skills wraps
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/components/ui/scroll-area.tsx ##
     @@ frontend/src/components/ui/scroll-area.tsx: const SHORTENED = '[class*="truncate"], [class*="line-clamp"]';
11:  b4d6b7051 ! 11:  4e8dc2684 fix: a long author's name in the lists of shared skills wraps
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/components/workflow-builder/_components/skill-sharing/SkillMetadata.tsx ##
     @@ frontend/src/components/workflow-builder/_components/skill-sharing/SkillMetadata.tsx: export function SkillMetadata({ skill }: { skill: OrgSkill }) {
12:  ba3c1f12a ! 12:  8a0b41aab fix: the arrows of the screenshot strip scroll it
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: console narrowed by the sidebar, a split pane or a dialog would keep it
13:  78afa1541 ! 13:  b2f59c0ed fix: export an IF's only branch as a branch, not as the next action
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## backend/app/api/v1/endpoints/scheduler.py (deleted) ##
     @@
14:  9b5185213 ! 14:  5790a64ea feat: the overview's Correct? row shows what was independently checked
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx ##
     @@ frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx: import {
15:  4a437389f ! 15:  7f5a62ba6 fix: resolve follow-up c1d21f6e-db59-4cad-a43d-79b28b30a13c — name the roster's own gap over a qualified zero
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/components/admin/coord/coordHomeStatus.test.ts ##
     @@ frontend/src/components/admin/coord/coordHomeStatus.test.ts: describe("needs_me questions_coverage — a stale scan's counts are never defini
16:  575666726 ! 16:  ca864b3bd fix: the Correct? row counts every check that did not hold
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx ##
     @@ frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx: import {
17:  70b666337 ! 17:  084b7f504 test: the wire-body test of the Correct? row stands in its own file
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/app/(app)/admin/coord/home/page.correctness.test.tsx ##
     @@ frontend/src/app/(app)/admin/coord/home/page.correctness.test.tsx: describe("/admin/coord/home — the Correct? row over coord's reading", () => {
18:  7d97af13d ! 18:  06136c3f2 fix: the Correct? row says "none recorded", and says nothing shipped plainly
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx ##
     @@ frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx: function CorrectnessReading({ inputs }: { inputs: CorrectnessInputs }) {
19:  1b858c634 ! 19:  f2f5fdcfe fix: checks with no final verdict are not "no verdicts in window"
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: The same strip shows the other half of R1: beside a count that leaves some rows
20:  2aad0a1cb ! 20:  3ae315447 fix: the overview does not call correctness measured over no verdict
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: patterns.
21:  f966e4c7d ! 21:  e75b71ab1 fix: the Correct? row's windows are of work shipped, and say so
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: patterns.
22:  ecf4c4f63 ! 22:  8c49d498d feat(deploy): the web image can prove it starts before it replaces production
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## .github/workflows/deploy-web.yml ##
     @@ .github/workflows/deploy-web.yml: jobs:
23:  9865143e1 ! 23:  65071604d chore(deps): delete the root Python project that nothing installs
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## .github/dependabot.yml ##
     @@ .github/dependabot.yml: updates:
24:  46dc90d12 ! 24:  cfdce211e fix: mypy passes on Windows again
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## backend/app/main.py ##
     @@
25:  a408c6cbd ! 25:  d831698bb fix: a run's issues list in full, in a fixed order, and a run says why it stopped
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## backend/app/api/v1/endpoints/execution.py ##
     @@ backend/app/api/v1/endpoints/execution.py: from qontinui_schemas.api.execution import (
26:  5beec6d9e ! 26:  406ce4255 fix: the test run page asks for steps and issues within the API's limits
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/services/fetch-all-pages.ts (new) ##
     @@
27:  77bbe01d4 ! 27:  5d4bbc233 fix: the test run pages show the whole run, or say why they cannot
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/specs/pages/qa-dashboard-run-detail/state-machine.derived.json ##
     @@
28:  99d595eca <  -:  --------- test: lower the count of free-text refusals to what the lane has
 -:  --------- > 28:  7748aaee5 test: lower the count of free-text refusals to what the lane has
29:  6eb368acf ! 29:  87e800140 test: open the comparison and the deficiencies by their pages
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/components/testing/comparePages.test.tsx (new) ##
     @@
30:  5fd54e20f ! 30:  efecde203 fix: runs that started together list in a fixed order
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## backend/app/repositories/execution_run.py ##
     @@ backend/app/repositories/execution_run.py: class ExecutionRunRepository:
31:  430d15b66 ! 31:  85df5f10b fix: the run pages say what they count and why a run broke
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/CoverageTab.tsx ##
     @@ frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/CoverageTab.tsx: import {
32:  c9174ce21 ! 32:  3a76c9fc9 fix: the run pages claim only what was recorded
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/CoverageTab.tsx ##
     @@ frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/CoverageTab.tsx: export function CoverageTab({ run, steps }: CoverageTabProps) {
33:  2b22aa5b0 ! 33:  a08dde819 feat: show on the plan-library page that a provenance edge was corrected
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/app/(app)/admin/coord/plan-library/_components/ArtifactDetailPanel.test.tsx ##
     @@ frontend/src/app/(app)/admin/coord/plan-library/_components/ArtifactDetailPanel.test.tsx: import { describe, it, expect, vi, beforeEach } from "vitest";
34:  919477eba ! 34:  bd3966302 fix: Spec CI counts a transition that throws as attempted and failed
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/tests/spec-ci/README.md ##
     @@ frontend/tests/spec-ci/README.md: npx tsx tests/spec-ci/run-spec-ci.ts \
35:  886d4b710 ! 35:  67f2866c6 fix: Spec CI refuses an element query the matcher does not fully read
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/specs/pages/automation-builder/state-machine.derived.json ##
     @@
36:  500208c28 ! 36:  5719e4ee7 fix: Spec CI transitions reach the page through the UI Bridge relay
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/tests/spec-ci/README.md ##
     @@ frontend/tests/spec-ci/README.md: failure, `summary.transitionPassRate` is passed / attempted, and the run lists t
37:  d983ec066 ! 37:  ccf00045e fix: Spec CI fails a run when any transition fails
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/tests/spec-ci/README.md ##
     @@ frontend/tests/spec-ci/README.md: npx tsx tests/spec-ci/run-spec-ci.ts \
38:  3b1b802af ! 38:  4609f88a0 fix: Spec CI refuses a wait that watches nothing and a cached relay answer
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/tests/spec-ci/criterion-keys.test.ts ##
     @@ frontend/tests/spec-ci/criterion-keys.test.ts: describe("the matcher ignores what this module refuses", () => {
39:  cf50fad80 ! 39:  f45bf0a4f fix: label every 4xx as a client error in the web error envelope
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## backend/app/api/v1/endpoints/render_logs.py ##
     @@ backend/app/api/v1/endpoints/render_logs.py: from app.api.deps import (
40:  7e17030da ! 40:  b1233a29b feat: let a paired device publish its tenant's build records
    @@ Commit message
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## backend/app/api/v1/endpoints/build_records.py ##
     @@ backend/app/api/v1/endpoints/build_records.py: The proxies follow ``digital_twin.py``'s shape: the caller's bearer and the
41:  b204e8dfe ! 41:  38189f345 fix: Spec CI transitions reach a signed-out page too
    @@ Commit message
         Session-Name: resume-qontinui-web-2895-lane-997bf1cf
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/lib/ui-bridge/spec-ci-execute-action.ts ##
     @@
42:  caaa9919c ! 42:  d0cd13170 fix: Spec CI's relay requests name their own tab
    @@ Commit message
         Session-Name: resume-qontinui-web-2895-lane-997bf1cf
         Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
         Rebased-By: 617cdbd2-3876-4591-a45f-74190df91130
    +    Rebased-By: d4f948e9-d889-4a2b-a7f7-2cb7e498ac49
     
      ## frontend/src/lib/ui-bridge/spec-ci-execute-action.test.ts ##
     @@ frontend/src/lib/ui-bridge/spec-ci-execute-action.test.ts: function answer(status: number, body: string) {
```

