Lane `qontinui/qontinui-web/auto-13` batch 2: 4 released plan range(s), rebased onto `main` 778964457205.

Plan: 2026-12-30-repair-web-shard-durations delivers: complete
Plan: 2026-12-30-repair-web-pr-2833 delivers: complete
Plan: 2026-12-27-plan-library-candidates-reads-unavailable-when-one-coord-page-passes-five-seconds phases: 1
Plan: 2026-12-31-repair-web-pr-2830 delivers: complete

Carried from `2026-12-30-repair-web-pr-2833`:

Adoption-Supersedes: qontinui/qontinui-web#2833 at 57054cc600c39d4d75840c63c51cc23dd352768e

Carried from `2026-12-31-repair-web-pr-2830`:

Adoption-Supersedes: qontinui/qontinui-web#2830 at 0ebb184a3f4678bb3587cbe7743ffcfc2ee22d14

## Per-plan review (D7)

| Plan | Commits (by trailer, after rebase) | Review finding id | Verification banner | Released |
|---|---|---|---|---|
| `2026-12-30-repair-web-shard-durations` | 1 commit(s) carrying `Plan: 2026-12-30-repair-web-shard-durations` | `review-arm:51d39e01-453a-4a7f-a1a7-0447d24080d5@98ca416d7bc6c9de3d52eb61f3ef070950768929` | `Tests  3556 passed (3556)` | 2026-12-30T11:17:59Z at `eb4313199a6d` |
| `2026-12-30-repair-web-pr-2833` | 1 commit(s) carrying `Plan: 2026-12-30-repair-web-pr-2833` | `review-arm:51d39e01-453a-4a7f-a1a7-0447d24080d5@69f835e87292a95da4e49f0f662d341803582366` | `Tests  3494 passed (3494)` | 2026-12-30T11:34:33Z at `28bfc7edbbc3` |
| `2026-12-27-plan-library-candidates-reads-unavailable-when-one-coord-page-passes-five-seconds` | 1 commit(s) carrying `Plan: 2026-12-27-plan-library-candidates-reads-unavailable-when-one-coord-page-passes-five-seconds` | `review-arm:03af7b57-4689-4bc6-88cb-d904f48aa0c9@32277e9d78738e98e4e75e2f2067a7d720575090` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=724 skipped=0 runner_exit=0 min_tests=none` | 2026-12-31T01:31:45Z at `32277e9d7873` |
| `2026-12-31-repair-web-pr-2830` | 1 commit(s) carrying `Plan: 2026-12-31-repair-web-pr-2830` | `review-arm:bb0827ea-7812-45e8-889d-5c0b36599388@489d077dc8de8d4e66b57d4bbb74bc2c9393233d` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=95 skipped=0 runner_exit=0 min_tests=none` | 2026-12-31T04:05:46Z at `805cf7cc4d43` |

## Rebase proof (D4 step 2)

The closer rebased the batch by hand. Every commit is still there, in order, with its author and message. These changed, and were reviewed as `review-arm:7a04b3be-fda8-40d6-a042-011e1280cf90@9a761bb58a63538128d3d0583389bd3da35ded20`:

- none

Every difference from a plain rebase, and the test that would fail if it were wrong (all texts and answers: `refs/lanes/auto-13/resolved/2`):

| Item | Kind | Plan | File | Commit | Test |
|---|---|---|---|---|---|
| `6ce69a81c4156099` | conflict | `2026-12-27-plan-library-candidates-reads-unavailable-when-one-coord-page-passes-five-seconds` | `backend/app/api/v1/endpoints/operations/__init__.py` | `cdffe90bbd0b` | backend/tests/test_operations_prompt_documents_proxy.py::TestOwnerPolicyCopy::test_copy_forwards_only_the_token |

Full verification of this tree: `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=260 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=13 skipped=2 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=191 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=40 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=26 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=27 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=886 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=506 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=395 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=628 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=628 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=797 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=843 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=408 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=736 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=531 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=156 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=513 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1244 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=430 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=702 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=852 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=614 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=433 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=815 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=714 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=919 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=368 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1045 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=721 skipped=5 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=821 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=635 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=384 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=444 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=567 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=477 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=260 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3815 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3944 skipped=3 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3632 skipped=5 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3654 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3651 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3788 skipped=0 runner_exit=0 min_tests=none`

`git range-diff 9703f2e757db..2b95fb2a0838 778964457205..9a761bb58a63`:

```
1:  fd0aea3db < -:  --------- test: refresh the shard durations so the headroom alarm measures a fair deal
-:  --------- > 1:  48a0b82e5 test: refresh the shard durations so the headroom alarm measures a fair deal
2:  94f7f3789 ! 2:  6cba1593a refactor: remove the unreachable real-time project-collaboration layer
    @@ Commit message
         Session-Name: fabled-elm-minnow
         Rebased-By: 2d767b0e-f86a-432e-a44b-94ac6c53dfd6
         Rebased-By: c479f85c-3f9e-4da7-afe4-f06f50730e68
    +    Rebased-By: 7a04b3be-fda8-40d6-a042-011e1280cf90
     
      ## WEBSOCKET_SEQUENCING.md (deleted) ##
     @@
3:  74ef147d5 ! 3:  cdffe90bb fix: keep plan candidates readable when a coord list page is slow
    @@ Commit message
         Session-Id: 03af7b57-4689-4bc6-88cb-d904f48aa0c9
         Session-Name: resume-vet-imp-sweep-budget-cb7ad90e
         Rebased-By: c479f85c-3f9e-4da7-afe4-f06f50730e68
    +    Rebased-By: 7a04b3be-fda8-40d6-a042-011e1280cf90
     
      ## backend/app/api/v1/endpoints/operations/__init__.py ##
    -@@ backend/app/api/v1/endpoints/operations/__init__.py: _COORD_TIMEOUT = httpx.Timeout(5.0)
    - # single-flight every 45s, so this is a longer hold, not more requests.
    - _COORD_PR_LIST_TIMEOUT = httpx.Timeout(20.0, connect=5.0)
    +@@ backend/app/api/v1/endpoints/operations/__init__.py: _COORD_PR_LIST_TIMEOUT = httpx.Timeout(20.0, connect=5.0)
    + #: an answer that is cut off leaves the operator not knowing whether it did.
    + _COORD_POLICY_COPY_TIMEOUT = httpx.Timeout(45.0, connect=5.0)
      
     +# Timeout for ONE page of coord's work-unit list (500 rows, about 0.8 MB), which
     +# the plan library walks to its end. Measured straight to coord on 2026-12-31:
4:  2b95fb2a0 ! 4:  9a761bb58 test: remove three CI flakes at their cause
    @@ Commit message
         Session-Name: resume-qontinui-web-2830-repo-intake
         Rebased-By: bb0827ea-7812-45e8-889d-5c0b36599388
         Rebased-By: c479f85c-3f9e-4da7-afe4-f06f50730e68
    +    Rebased-By: 7a04b3be-fda8-40d6-a042-011e1280cf90
     
      ## backend/tests/test_build_records.py ##
     @@ backend/tests/test_build_records.py: import asyncio
```

