Lane `qontinui/qontinui-web/auto-4` batch 1: 12 released plan range(s), rebased onto `main` 52840bda24ba.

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

The closer rebased the batch by hand. Every commit is still there, in order, with its author and message. These changed, and were reviewed as `code-reviewer-subagent-of-569ff639`:

- none

Every difference from a plain rebase, and the test that would fail if it were wrong (all texts and answers: `refs/lanes/auto-4/resolved/1`):

| Item | Kind | Plan | File | Commit | Test |
|---|---|---|---|---|---|
| `e11db986e0efeb93` | conflict | `2026-12-27-devops-a-slow-web-start-rolls-back-the-deploy-and-takes-the-api-down` | `.github/workflows/deploy-web.yml` | `c54eae977b95` | none: no test in this repository pins either line (backend/tests/test_deploy_candidate.py::test_the_image_and_the_workflow_keep_their_side_of_the_contract reads |

Full verification of this tree: `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=376 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=13 skipped=2 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=191 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=40 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=26 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=27 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=534 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=741 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=740 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=680 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=604 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=789 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1194 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=632 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=529 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=803 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=156 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=630 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=659 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=758 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=462 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=799 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=590 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=582 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=670 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1045 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=466 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=387 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1087 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=718 skipped=5 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=529 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=557 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=496 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=509 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=740 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=372 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=376 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3677 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3613 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3614 skipped=5 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3797 skipped=2 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=4008 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=4313 skipped=0 runner_exit=0 min_tests=none`

`git range-diff 9703f2e757db..e83b943ee7ee 52840bda24ba..97833823c78a`:

```
 1:  f4681251a !  1:  ee0a92267 fix: export the rectangle of a region drawn in the app
    @@ Commit message
         Session-Name: resume-unit-da389f93-cdd51c6f
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/lib/config-exporter.state-regions.test.ts (new) ##
     @@
 2:  e17424479 !  2:  0932ce084 test: skip the Linux-only CI-script tests on Windows
    @@ Commit message
         Session-Name: resume-overlord-obligation-0e350e98
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## backend/tests/setup_death_git.py ##
     @@ backend/tests/setup_death_git.py: def run_pytest_probe(tmp_path: Path, source: str, *extra: str) -> tuple[int, str
 3:  ce0d928d6 !  3:  846e90f10 test: make test_wait_for_http.py pass on Windows
    @@ Commit message
         Session-Name: resume-overlord-obligation-0e350e98
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## backend/tests/test_wait_for_http.py ##
     @@ backend/tests/test_wait_for_http.py: LOOP_WITH_CURL = re.compile(
 4:  3c7061eeb !  4:  36831f858 fix: keep every row of a ScrollArea inside its pane
    @@ Commit message
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: too: `@min-[45rem]/record-row:` beside the reason, `@min-[53rem]/record-row:`
 5:  44847aa16 !  5:  48f90da7e fix: keep what the title of a parent says when a pane offers a whole text
    @@ Commit message
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/components/annotations/ScreenshotThumbnailStrip.tsx ##
     @@ frontend/src/components/annotations/ScreenshotThumbnailStrip.tsx: import { Plus, ChevronLeft, ChevronRight } from "lucide-react";
 6:  f93a7e59c !  6:  31d2dd1e3 fix: keep the rows of two more dialogs inside their pane
    @@ Commit message
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/components/builders/AddToWorkflowDialog.tsx ##
     @@ frontend/src/components/builders/AddToWorkflowDialog.tsx: export function AddToWorkflowDialog({
 7:  78e3f85cd !  7:  b71c05ea0 fix: reach what a long word or a low window pushed out of a pane
    @@ Commit message
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/app/(app)/automation-builder/dependencies/_components/AnalysisPanel.tsx ##
     @@ frontend/src/app/(app)/automation-builder/dependencies/_components/AnalysisPanel.tsx: export function AnalysisPanel({
 8:  6dc2bb9ed !  8:  28e29a86f fix: keep the dialog Project Screenshots inside its edge
    @@ Commit message
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/components/state-discovery/ProjectScreenshotSelector.tsx ##
     @@ frontend/src/components/state-discovery/ProjectScreenshotSelector.tsx: const ProjectScreenshotSelector: React.FC<ProjectScreenshotSelectorProps> = ({
 9:  9dc0e54de !  9:  5cc9eb138 fix: keep the ends of two more rows inside their pane
    @@ Commit message
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/TimelineTab.tsx ##
     @@ frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/TimelineTab.tsx: export function TimelineTab({ transitions, onImageSelect }: TimelineTabProps) {
10:  bf81f13e2 ! 10:  d87d6f91f fix: a long category in the lists of shared skills wraps
    @@ Commit message
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/components/ui/scroll-area.tsx ##
     @@ frontend/src/components/ui/scroll-area.tsx: const SHORTENED = '[class*="truncate"], [class*="line-clamp"]';
11:  0f13ce548 ! 11:  a843a7574 fix: a long author's name in the lists of shared skills wraps
    @@ Commit message
         Rebased-By: fd99303d-1571-4c22-86ee-e0f9cd0ae147
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/components/workflow-builder/_components/skill-sharing/SkillMetadata.tsx ##
     @@ frontend/src/components/workflow-builder/_components/skill-sharing/SkillMetadata.tsx: export function SkillMetadata({ skill }: { skill: OrgSkill }) {
12:  886afcf52 ! 12:  5b5cc7b95 fix: the arrows of the screenshot strip scroll it
    @@ Commit message
         Session-Name: resume-unit-fbdcaa22-repo_intake-hold
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: console narrowed by the sidebar, a split pane or a dialog would keep it
13:  38f460a95 ! 13:  ee84ba618 fix: export an IF's only branch as a branch, not as the next action
    @@ Commit message
         Session-Name: post-merge-qontinui#178
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## backend/app/api/v1/endpoints/scheduler.py (deleted) ##
     @@
14:  3fff076b5 ! 14:  75106984e feat: the overview's Correct? row shows what was independently checked
    @@ Commit message
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx ##
     @@ frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx: import {
15:  a73b46690 ! 15:  17f4678f7 fix: resolve follow-up c1d21f6e-db59-4cad-a43d-79b28b30a13c — name the roster's own gap over a qualified zero
    @@ Commit message
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/components/admin/coord/coordHomeStatus.test.ts ##
     @@ frontend/src/components/admin/coord/coordHomeStatus.test.ts: describe("needs_me questions_coverage — a stale scan's counts are never defini
16:  243b21b1c ! 16:  64fc0b2e9 fix: the Correct? row counts every check that did not hold
    @@ Commit message
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx ##
     @@ frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx: import {
17:  53e4ce62d ! 17:  cc3678cb8 test: the wire-body test of the Correct? row stands in its own file
    @@ Commit message
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/app/(app)/admin/coord/home/page.correctness.test.tsx ##
     @@ frontend/src/app/(app)/admin/coord/home/page.correctness.test.tsx: describe("/admin/coord/home — the Correct? row over coord's reading", () => {
18:  a94708c04 ! 18:  228469665 fix: the Correct? row says "none recorded", and says nothing shipped plainly
    @@ Commit message
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx ##
     @@ frontend/src/app/(app)/admin/coord/home/_components/HomeSections.tsx: function CorrectnessReading({ inputs }: { inputs: CorrectnessInputs }) {
19:  4e1949d7a ! 19:  96f85164c fix: checks with no final verdict are not "no verdicts in window"
    @@ Commit message
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: The same strip shows the other half of R1: beside a count that leaves some rows
20:  3dedc6c95 ! 20:  ee4ff9e83 fix: the overview does not call correctness measured over no verdict
    @@ Commit message
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: patterns.
21:  47ceefd40 ! 21:  66f2471d6 fix: the Correct? row's windows are of work shipped, and say so
    @@ Commit message
         Session-Name: resume-unit-78603d99-start-in-fb51bde0
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/docs/console-ui-style-guide.md ##
     @@ frontend/docs/console-ui-style-guide.md: patterns.
22:  329a17275 ! 22:  c54eae977 feat(deploy): the web image can prove it starts before it replaces production
    @@ Commit message
         Session-Name: resume-unit-f27804fa-dev-ops-aa04b2cd
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## .github/workflows/deploy-web.yml ##
     @@ .github/workflows/deploy-web.yml: jobs:
    @@ .github/workflows/deploy-web.yml: jobs:
     +    # stop deploy.sh (it runs on as root and rolls back by itself); the last
     +    # step names its logs.
     +    timeout-minutes: 90
    -     # Gated (`?`): the qontinui-prod-deploy runner is registered by qontinui-stack.
    -     # coord-pools: ?[self-hosted, qontinui-prod-deploy]
    -     runs-on: [self-hosted, qontinui-prod-deploy]
    +     # The qontinui-prod-deploy runner on Nilan (registered by qontinui-stack)
    +     # carries every size class it has the memory for; this build declares ram-4g.
    +     # coord-pools: [self-hosted, qontinui-prod-deploy, ram-4g]
     @@ .github/workflows/deploy-web.yml: jobs:
            # back to the previous tag itself on failure. Exit codes are deploy.sh's
            # contract: 0 deployed and healthy; 3 rolled back to the previous tag,
23:  24c36b377 ! 23:  9bbdaf2de chore(deps): delete the root Python project that nothing installs
    @@ Commit message
         Session-Name: resume-unit-a62277e3-4594840a
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## .github/dependabot.yml ##
     @@ .github/dependabot.yml: updates:
24:  acb736bf7 ! 24:  043069dcd fix: mypy passes on Windows again
    @@ Commit message
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## backend/app/main.py ##
     @@
25:  e1da596ff ! 25:  eef05a4d7 fix: a run's issues list in full, in a fixed order, and a run says why it stopped
    @@ Commit message
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## backend/app/api/v1/endpoints/execution.py ##
     @@ backend/app/api/v1/endpoints/execution.py: from qontinui_schemas.api.execution import (
26:  9ea03c14e ! 26:  6c3c7ab99 fix: the test run page asks for steps and issues within the API's limits
    @@ Commit message
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/services/fetch-all-pages.ts (new) ##
     @@
27:  0d1a6a58c ! 27:  840c399dc fix: the test run pages show the whole run, or say why they cannot
    @@ Commit message
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/specs/pages/qa-dashboard-run-detail/state-machine.derived.json ##
     @@
28:  d9d082682 ! 28:  78af5e629 test: lower the count of free-text refusals to what the lane has
    @@ Commit message
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## backend/tests/test_refusal_ratchet.py ##
     @@ backend/tests/test_refusal_ratchet.py: from pathlib import Path
    - #: refusals are still free text.
    + #: ``refusal_error``, which does not change it.
      #: Lowered for the unreadable Cognito key set on the identity-link route, which now
      #: answers a typed, retryable refusal.
     -BASELINE = 723
29:  f6e1fcf34 ! 29:  05f9ba085 test: open the comparison and the deficiencies by their pages
    @@ Commit message
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/components/testing/comparePages.test.tsx (new) ##
     @@
30:  2e6b5519b ! 30:  b2420d7ad fix: runs that started together list in a fixed order
    @@ Commit message
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## backend/app/repositories/execution_run.py ##
     @@ backend/app/repositories/execution_run.py: class ExecutionRunRepository:
31:  8ec396ee2 ! 31:  54b987824 fix: the run pages say what they count and why a run broke
    @@ Commit message
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/CoverageTab.tsx ##
     @@ frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/CoverageTab.tsx: import {
32:  8e62e90a0 ! 32:  7809ae197 fix: the run pages claim only what was recorded
    @@ Commit message
         Session-Name: resume-unit-5038973e-follow-up-3055b7b2
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/CoverageTab.tsx ##
     @@ frontend/src/app/(app)/projects/[projectId]/testing/runs/[runId]/_components/CoverageTab.tsx: export function CoverageTab({ run, steps }: CoverageTabProps) {
33:  a4906f1f9 ! 33:  1abe16981 feat: show on the plan-library page that a provenance edge was corrected
    @@ Commit message
         Change-Id: I7551ca26baeb97927e854965b91090aef9499eb1
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/app/(app)/admin/coord/plan-library/_components/ArtifactDetailPanel.test.tsx ##
     @@ frontend/src/app/(app)/admin/coord/plan-library/_components/ArtifactDetailPanel.test.tsx: import { describe, it, expect, vi, beforeEach } from "vitest";
34:  b4b244e82 ! 34:  8e5242982 fix: Spec CI counts a transition that throws as attempted and failed
    @@ Commit message
         Session-Name: resume-vet-imp-sweep-budget-cb7ad90e
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/tests/spec-ci/README.md ##
     @@ frontend/tests/spec-ci/README.md: npx tsx tests/spec-ci/run-spec-ci.ts \
35:  2656b15ec ! 35:  b4dac8315 fix: Spec CI refuses an element query the matcher does not fully read
    @@ Commit message
         Session-Name: resume-vet-imp-sweep-budget-cb7ad90e
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/specs/pages/automation-builder/state-machine.derived.json ##
     @@
36:  2bed30fab ! 36:  dc9a3ed04 fix: Spec CI transitions reach the page through the UI Bridge relay
    @@ Commit message
         Rebased-By: 03af7b57-4689-4bc6-88cb-d904f48aa0c9
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/tests/spec-ci/README.md ##
     @@ frontend/tests/spec-ci/README.md: failure, `summary.transitionPassRate` is passed / attempted, and the run lists t
37:  e3eda280c ! 37:  98512c93c fix: Spec CI fails a run when any transition fails
    @@ Commit message
         Rebased-By: 03af7b57-4689-4bc6-88cb-d904f48aa0c9
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/tests/spec-ci/README.md ##
     @@ frontend/tests/spec-ci/README.md: npx tsx tests/spec-ci/run-spec-ci.ts \
38:  dfc950017 ! 38:  510306808 fix: Spec CI refuses a wait that watches nothing and a cached relay answer
    @@ Commit message
         Rebased-By: 03af7b57-4689-4bc6-88cb-d904f48aa0c9
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/tests/spec-ci/criterion-keys.test.ts ##
     @@ frontend/tests/spec-ci/criterion-keys.test.ts: describe("the matcher ignores what this module refuses", () => {
39:  22c0427a3 ! 39:  c9337a7ea fix: label every 4xx as a client error in the web error envelope
    @@ Commit message
         Session-Name: resume-vet-imp-sweep-budget-cb7ad90e
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## backend/app/api/v1/endpoints/render_logs.py ##
     @@ backend/app/api/v1/endpoints/render_logs.py: from app.api.deps import (
40:  e1b60ae57 ! 40:  0bd1c528c feat: let a paired device publish its tenant's build records
    @@ Commit message
         Session-Name: resume-vet-imp-sweep-budget-cb7ad90e
         Rebased-By: 23f7d02b-cf6a-42f9-905a-251015596ea2
         Rebased-By: ff879dd8-7ea6-4fae-9345-5be64e516bc1
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## backend/app/api/v1/endpoints/build_records.py ##
     @@ backend/app/api/v1/endpoints/build_records.py: The proxies follow ``digital_twin.py``'s shape: the caller's bearer and the
41:  802b08da8 ! 41:  03decb504 fix: Spec CI transitions reach a signed-out page too
    @@ Commit message
         Change-Id: I7551ca26baeb97927e854965b91090aef9499eb1
         Session-Id: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Session-Name: resume-qontinui-web-2895-lane-997bf1cf
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/lib/ui-bridge/spec-ci-execute-action.ts ##
     @@
42:  e83b943ee ! 42:  97833823c fix: Spec CI's relay requests name their own tab
    @@ Commit message
         Change-Id: I7551ca26baeb97927e854965b91090aef9499eb1
         Session-Id: ff879dd8-7ea6-4fae-9345-5be64e516bc1
         Session-Name: resume-qontinui-web-2895-lane-997bf1cf
    +    Rebased-By: 569ff639-abfb-4b8f-b0c8-7bce1882d5b3
     
      ## frontend/src/lib/ui-bridge/spec-ci-execute-action.test.ts ##
     @@ frontend/src/lib/ui-bridge/spec-ci-execute-action.test.ts: function answer(status: number, body: string) {
```

