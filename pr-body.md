Lane `qontinui/qontinui-web/auto-13` batch 2: 4 released plan range(s), rebased onto `main` 9703f2e757db.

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

The closer rebased the batch by hand. Every commit is still there, in order, with its author and message. These changed, and were reviewed as `review-arm:c479f85c-3f9e-4da7-afe4-f06f50730e68@2b95fb2a0838da772ad9879fffc71d990561ada0`:

- test: refresh the shard durations so the headroom alarm measures a fair deal
- refactor: remove the unreachable real-time project-collaboration layer

Every difference from a plain rebase, and the test that would fail if it were wrong (all texts and answers: `refs/lanes/auto-13/resolved/2`):

| Item | Kind | Plan | File | Commit | Test |
|---|---|---|---|---|---|
| `4db712152bed115f` | outside | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `fd041086c4c8a44f` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `a0583425bba35ea6` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `35e006dd7889abeb` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `df0695565f62553b` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `00acef9fde3ec3a1` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `abe14dee1006bec3` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `c145bd0e8bcc6ad4` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `364df213ee452811` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `96f53b57bfce80d4` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `d2a36b00013a35a6` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `c2644b09f01fbc95` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `a284d8838b004c70` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `b2735c347d62878f` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `79b7564fcb9726c2` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `1973ee51055071b1` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `8ea855ec83cea666` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `f3de9f6717b3521b` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `46a960b5689e859f` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `72f719c9de745983` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `db1773ea057fa90d` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `0e18528aacca04ae` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `bc464359a24e37ed` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `ffd63cc479165c3e` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `507771e2c8499979` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `a444daedbd248a34` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `1bb4e4a282382a91` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `0eae99f96b8f2287` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `c3c0616e03a92db1` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `3f37e4e4cdd4b090` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `0ccdde42ea789ccb` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `38bf5588dadb455a` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `8780db86ebf225bf` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `0a273594919048e7` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `00c4507a899f654e` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `736709da03745513` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `132eeaa76f3cffed` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `a30b21a573420c8d` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `5628eb67bc3ddeea` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `758deed627e2b30b` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `7ad456b959189242` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `038d87b2b60d0610` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `c4d2a0c97f34403f` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `4773c2d26328fc22` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `2f0878f657c0a3ab` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `b421d9b4370d4e30` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `8e2caa56775c480d` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `9984610b5acced49` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `a10d6d90081f8428` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `52e48347d89abd11` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `d8025fae384c6315` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `bda42c0db8ea8d07` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `195e13623eae74e6` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `6b951d43a81db27f` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `89c5b6839aea768d` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `70490785a92a7471` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `5a924dc6b99690ef` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `fe605f17b56ff4f6` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json` | `fd0aea3db2a8` | backend/tests/test_pytest_shard_split.py (the map loads, is in canonical form and covers the suite); which run's seconds are used is noticed only by the CI job  |
| `aa73a053a944774d` | outside | `2026-12-30-repair-web-pr-2833` | `backend/tests/test_ws_auth_failure.py` | `94f7f37891ae` | backend/tests/test_ws_auth_failure.py (import at collection) |
| `532d8f3b8d16792c` | outside | `2026-12-30-repair-web-pr-2833` | `backend/tests/test_ws_auth_failure.py` | `94f7f37891ae` | backend/tests/test_ws_auth_failure.py (import at collection) |
| `9cee9d5e3e0afa74` | outside | `2026-12-30-repair-web-pr-2833` | `backend/tests/test_ws_auth_failure.py` | `94f7f37891ae` | backend/tests/test_ws_auth_failure.py::test_a_refused_token_closes_as_failed_authentication[base-handler] |
| `2101234828bcecf2` | outside | `2026-12-30-repair-web-pr-2833` | `backend/tests/test_ws_auth_failure.py` | `94f7f37891ae` | backend/tests/test_ws_auth_failure.py::test_a_refused_token_closes_as_failed_authentication[base-handler] |
| `969ba883ed06ebf0` | outside | `2026-12-30-repair-web-pr-2833` | `backend/tests/test_ws_auth_failure.py` | `94f7f37891ae` | backend/tests/test_ws_auth_failure.py::test_an_unchecked_token_closes_as_a_temporary_failure[base-handler-provisioning-503] |
| `c33ae13ee0a716d8` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/docs/architecture/collaboration-architecture.md` | `94f7f37891ae` | none: no test reads this document; a search of the tree finds no link to it |
| `31ea3c7b1926ee3c` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/public/docs/architecture/collaboration-architecture.md` | `94f7f37891ae` | none: no test reads this document; the path is absent on both sides |
| `3171f4dd59249d4d` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/src/components/extraction/CollaboratorCursors.tsx` | `94f7f37891ae` | none: no unit test covers a deleted file; 'pnpm type-check' (tsconfig.typecheck.json) would fail on a kept copy or on an importer |
| `dc3b6545a312e830` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/src/contexts/collaboration-context.tsx` | `94f7f37891ae` | none: no unit test covers a deleted file; 'pnpm type-check' (tsconfig.typecheck.json) would fail on a kept copy or on an importer |
| `8dcd5559664db915` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/src/contexts/collaboration/ActivityContext.tsx` | `94f7f37891ae` | none: no unit test covers a deleted file; 'pnpm type-check' (tsconfig.typecheck.json) would fail on a kept copy or on an importer |
| `591d1d433e514eaf` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/src/contexts/collaboration/CollaborationProvider.tsx` | `94f7f37891ae` | none: no unit test covers a deleted file; 'pnpm type-check' (tsconfig.typecheck.json) would fail on a kept copy or on an importer |

6 more items are only in that ref.

Full verification of this tree: `Tests  3651 passed (3651)`

`git range-diff d5a24481b64a..805cf7cc4d43 9703f2e757db..2b95fb2a0838`:

```
1:  eb4313199 < -:  --------- test: refresh the shard durations so the headroom alarm measures a fair deal
-:  --------- > 1:  fd0aea3db test: refresh the shard durations so the headroom alarm measures a fair deal
2:  28bfc7edb ! 2:  94f7f3789 refactor: remove the unreachable real-time project-collaboration layer
    @@ Commit message
         Session-Id: 51bbed9a-dfbd-459b-a546-0b5fa1362a5a
         Session-Name: fabled-elm-minnow
         Rebased-By: 2d767b0e-f86a-432e-a44b-94ac6c53dfd6
    +    Rebased-By: c479f85c-3f9e-4da7-afe4-f06f50730e68
     
      ## WEBSOCKET_SEQUENCING.md (deleted) ##
     @@
    @@ backend/tests/fleet_nouns_baseline.toml
      "D:/qontinui-root" = 1
      
     
    + ## backend/tests/test_ws_auth_failure.py ##
    +@@ backend/tests/test_ws_auth_failure.py: from fastapi_users_db_sqlalchemy import SQLAlchemyUserDatabase
    + from starlette.websockets import WebSocketDisconnect
    + 
    + from app.api.v1.endpoints import (
    ++    annotations_ws,
    +     automation_ws,
    +-    collaboration_ws,
    +     device_bridge_ws,
    +     operations,
    +     project_sync,
    +@@ backend/tests/test_ws_auth_failure.py: ROUTES = {
    +     ),
    +     "base-handler": Route(
    +         base,
    +-        "/ws/projects/p-1/collaboration",
    ++        "/ws/annotations/set-1",
    +         {"type": "error", "message": "Authentication failed"},
    +         "",
    +         {"type": "error", "message": TEMPORARY},
    +@@ backend/tests/test_ws_auth_failure.py: def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    +     )
    +     app = FastAPI()
    +     app.dependency_overrides[get_redis] = lambda: MagicMock()
    +-    for module in {r.module for r in ROUTES.values()} - {base} | {collaboration_ws}:
    ++    for module in {r.module for r in ROUTES.values()} - {base} | {annotations_ws}:
    +         app.include_router(module.router)
    +     return TestClient(app)
    + 
    +@@ backend/tests/test_ws_auth_failure.py: def _open(client: TestClient, path: str) -> tuple[dict[str, Any], int, str | Non
    + 
    + def _spy_on_log(monkeypatch: pytest.MonkeyPatch, route: Route) -> MagicMock:
    +     log = MagicMock()
    +-    owner = collaboration_ws.collaboration_handler if route.module is base else None
    +-    monkeypatch.setattr(owner or route.module, "logger", log)
    ++    if route.module is base:
    ++        # Each connection builds a handler, and that asks structlog for its logger.
    ++        monkeypatch.setattr(
    ++            base, "structlog", SimpleNamespace(get_logger=lambda _: log)
    ++        )
    ++    else:
    ++        monkeypatch.setattr(route.module, "logger", log)
    +     return log
    + 
    + 
    +
      ## backend/tests/test_ws_bearer_carrier.py ##
     @@ backend/tests/test_ws_bearer_carrier.py: def test_a_cookie_only_handshake_to_an_operations_route_is_refused(
          assert ws_auth_metrics.ws_auth_carrier_counts() == {(route, "none"): 1}
    @@ docs/collaboration/troubleshooting.md: Include in your support request:
      ---
      
     
    - ## frontend/docs/permissions-integration-examples.md ##
    -@@ frontend/docs/permissions-integration-examples.md: export function ProjectList() {
    - }
    - ```
    - 
    --### 3. Collaboration Sidebar
    --
    --```tsx
    --import React from "react";
    --import { useCollaboration } from "@/contexts/collaboration-context";
    --
    --export function CollaborationSidebar() {
    --  const { activeUsers, comments, canComment, canAdmin, addComment } =
    --    useCollaboration();
    --
    --  return (
    --    <aside className="collaboration-sidebar">
    --      {/* Active users - visible to all */}
    --      <section>
    --        <h2>Active Users</h2>
    --        <UserPresenceList users={activeUsers} />
    --      </section>
    --
    --      {/* Comments - visible if can comment */}
    --      {canComment && (
    --        <section>
    --          <h2>Comments</h2>
    --          <CommentList comments={comments} />
    --          <CommentForm onSubmit={addComment} />
    --        </section>
    --      )}
    --
    --      {/* Collaboration settings - visible if can admin */}
    --      {canAdmin && (
    --        <section>
    --          <h2>Collaboration Settings</h2>
    --          <CollaborationSettings />
    --        </section>
    --      )}
    --    </aside>
    --  );
    --}
    --```
    --
    --### 4. Permission Management UI
    -+### 3. Permission Management UI
    - 
    - ```tsx
    - import React, { useState } from "react";
    -@@ frontend/docs/permissions-integration-examples.md: export function PermissionManagement({ project, collaborators }) {
    - }
    - ```
    - 
    --### 5. Workflow Builder with Permissions
    -+### 4. Workflow Builder with Permissions
    - 
    - ```tsx
    - import React from "react";
    -@@ frontend/docs/permissions-integration-examples.md: export function WorkflowBuilder({ project, workflow }) {
    - }
    - ```
    - 
    --### 6. Context Menu with Permission Filtering
    -+### 5. Context Menu with Permission Filtering
    - 
    - ```tsx
    - import React from "react";
    -@@ frontend/docs/permissions-integration-examples.md: export function ContextMenu({ project, x, y, onClose }: ContextMenuProps) {
    - }
    - ```
    - 
    --### 7. Form with Permission Checks
    -+### 6. Form with Permission Checks
    - 
    - ```tsx
    - import React, { useState } from "react";
    -@@ frontend/docs/permissions-integration-examples.md: export function ProjectSettingsForm({ project }) {
    - }
    - ```
    - 
    --### 8. Permission-aware Navigation
    -+### 7. Permission-aware Navigation
    - 
    - ```tsx
    - import React from "react";
    -@@ frontend/docs/permissions-integration-examples.md: export function ProjectRoute({ children, requiredPermission }) {
    - </Route>;
    - ```
    - 
    --### 9. Real-time Collaboration with Permissions
    --
    --```tsx
    --import React, { useEffect } from "react";
    --import { useCollaboration } from "@/contexts/collaboration-context";
    --import { useProjectPermissions } from "@/hooks/useProjectPermissions";
    --
    --export function CollaborativeEditor({ project, workflow }) {
    --  const { canEdit, canComment } = useProjectPermissions(project);
    --  const { activeUsers, currentLock, acquireEditLock, releaseEditLock } =
    --    useCollaboration();
    --
    --  // Acquire lock when entering edit mode
    --  useEffect(() => {
    --    if (canEdit) {
    --      acquireEditLock("workflow", workflow.id);
    --      return () => releaseEditLock();
    --    }
    --  }, [canEdit, workflow.id]);
    --
    --  // Check if someone else is editing
    --  const isLockedByOther = currentLock && !currentLock.isOwnedByCurrentUser;
    --
    --  return (
    --    <div className="collaborative-editor">
    --      {/* Show active users */}
    --      <ActiveUsersIndicator users={activeUsers} />
    --
    --      {/* Show lock status */}
    --      {isLockedByOther && (
    --        <Banner>
    --          {currentLock.user_name} is currently editing this workflow
    --        </Banner>
    --      )}
    --
    --      {/* Editor */}
    --      <Editor workflow={workflow} readOnly={!canEdit || isLockedByOther} />
    --
    --      {/* Comment system */}
    --      {canComment && <CommentSystem workflowId={workflow.id} />}
    --    </div>
    --  );
    --}
    --```
    --
    --### 10. Utility Functions for API Calls
    -+### 8. Utility Functions for API Calls
    - 
    - ```tsx
    - import { canUserEdit, canUserAdmin } from "@/lib/permissions";
    -
    - ## frontend/docs/permissions-quick-reference.md ##
    -@@ frontend/docs/permissions-quick-reference.md: import {
    - // Permission hook
    - import { useProjectPermissions } from "@/hooks/useProjectPermissions";
    - 
    --// Collaboration context
    --import { useCollaboration } from "@/contexts/collaboration-context";
    --
    - // Auth context
    - import { useAuth } from "@/contexts/auth-context";
    - ```
    -@@ frontend/docs/permissions-quick-reference.md: const { canEdit } = useProjectPermissions(project);
    - 
    - // Using function
    - const canEdit = canUserEdit(project, currentUser);
    --
    --// Using collaboration context
    --const { canEdit } = useCollaboration();
    - ```
    - 
    - ### Conditionally Render Component
    -@@ frontend/docs/permissions-quick-reference.md: const canAdmin = useCanAdminProject(project);
    - const isOwner = useIsProjectOwner(project);
    - ```
    - 
    --### From `useCollaboration` Context
    --
    --```typescript
    --const {
    --  projectAccess, // PermissionLevel | null
    --  canView, // boolean
    --  canComment, // boolean
    --  canEdit, // boolean
    --  canAdmin, // boolean
    --  hasPermission, // (level) => boolean
    --  // ... other collaboration features
    --} = useCollaboration();
    --```
    --
    - ## TypeScript Types
    - 
    - ```typescript
    -@@ frontend/docs/permissions-quick-reference.md: interface User {
    - - **Simple boolean check in component**: Use `useProjectPermissions` hook
    - - **Conditionally render JSX**: Use the hook's booleans (`canEdit && <Editor />`)
    - - **Permission check in utility function**: Use `canUserEdit()` etc functions
    --- **Within collaboration features**: Use `useCollaboration` context
    - - **Just need one specific check**: Use convenience hooks like `useCanEditProject`
    - - **Complex permission logic**: Use `hasPermission()` with custom logic
    - 
    -
    - ## frontend/public/docs/architecture/collaboration-architecture.md (deleted) ##
    + ## frontend/docs/architecture/collaboration-architecture.md (deleted) ##
     @@
     -# Multi-User Collaboration Architecture
     -
    @@ frontend/public/docs/architecture/collaboration-architecture.md (deleted)
     -**Version:** 1.0.0
     -**Maintained By:** Qontinui Development Team
     
    - ## frontend/public/docs/architecture/database-architecture-analysis.md ##
    -@@ frontend/public/docs/architecture/database-architecture-analysis.md: The schema is logically organized into 8 domains with clear boundaries:
    + ## frontend/docs/architecture/database-architecture-analysis.md ##
    +@@ frontend/docs/architecture/database-architecture-analysis.md: The schema is logically organized into 8 domains with clear boundaries:
      │ COLLABORATION (5 tables)                                    │
      │ ├─ project_locks (concurrent editing)                       │
      │ ├─ project_comments (threaded discussions)                  │
    @@ frontend/public/docs/architecture/database-architecture-analysis.md: The schema
      │ └─ notifications                                            │
      ├─────────────────────────────────────────────────────────────┤
     
    - ## frontend/public/docs/architecture/database-schema.md ##
    -@@ frontend/public/docs/architecture/database-schema.md: The database schema is organized into several logical domains:
    + ## frontend/docs/architecture/database-schema.md ##
    +@@ frontend/docs/architecture/database-schema.md: The database schema is organized into several logical domains:
      5. **Analytics & Monitoring** - Usage metrics, analytics events, and audit logs
      6. **Subscriptions & Billing** - Stripe integration for payments
      7. **ML & Analysis** - Computer vision analysis jobs and results
    @@ frontend/public/docs/architecture/database-schema.md: The database schema is org
      
      ## Complete ER Diagram
      
    -@@ frontend/public/docs/architecture/database-schema.md: graph LR
    +@@ frontend/docs/architecture/database-schema.md: graph LR
          C --> H[Analytics Dashboard]
          D --> I[Session Management]
          E --> J[Billing & Limits]
    @@ frontend/public/docs/architecture/database-schema.md: graph LR
          G --> L[Security & Compliance]
      
          style A fill:#48dbfb
    -@@ frontend/public/docs/architecture/database-schema.md: graph LR
    +@@ frontend/docs/architecture/database-schema.md: graph LR
         - Billing calculations
      
      4. **ActivityLog** - Project collaboration
    @@ frontend/public/docs/architecture/database-schema.md: graph LR
      5. **AuditLog** - Security & compliance
         - User action logging
     
    - ## frontend/public/docs/architecture/permissions-architecture.md ##
    -@@ frontend/public/docs/architecture/permissions-architecture.md: sequenceDiagram
    + ## frontend/docs/architecture/permissions-architecture.md ##
    +@@ frontend/docs/architecture/permissions-architecture.md: sequenceDiagram
          participant Frontend
          participant API
          participant DB
    @@ frontend/public/docs/architecture/permissions-architecture.md: sequenceDiagram
      
          Owner->>Frontend: Open "Share Project" dialog
          Frontend->>API: GET /api/v1/users/search?q={email}
    -@@ frontend/public/docs/architecture/permissions-architecture.md: sequenceDiagram
    +@@ frontend/docs/architecture/permissions-architecture.md: sequenceDiagram
          API->>DB: COMMIT
          API->>AuditLog: Log permission_granted<br/>(project_id, user_id, level, expires_at)
      
    @@ frontend/public/docs/architecture/permissions-architecture.md: sequenceDiagram
          API-->>Frontend: 200 OK + ACL data
          Frontend->>Frontend: Update collaborators list<br/>(optimistic update)
          Frontend-->>Owner: Success message
    -@@ frontend/public/docs/architecture/permissions-architecture.md: sequenceDiagram
    +@@ frontend/docs/architecture/permissions-architecture.md: sequenceDiagram
          participant Frontend
          participant API
          participant DB
    @@ frontend/public/docs/architecture/permissions-architecture.md: sequenceDiagram
          participant AuditLog
      
          Owner->>Frontend: Open "Share with Organization"
    -@@ frontend/public/docs/architecture/permissions-architecture.md: sequenceDiagram
    +@@ frontend/docs/architecture/permissions-architecture.md: sequenceDiagram
          API->>DB: COMMIT
          API->>AuditLog: Log permission_granted<br/>(project_id, organization_id, level)
      
    @@ frontend/public/docs/architecture/permissions-architecture.md: sequenceDiagram
          API-->>Frontend: 200 OK + ACL data
          Frontend-->>Owner: Success message
      ```
    -@@ frontend/public/docs/architecture/permissions-architecture.md: sequenceDiagram
    +@@ frontend/docs/architecture/permissions-architecture.md: sequenceDiagram
          participant Frontend
          participant API
          participant DB
    @@ frontend/public/docs/architecture/permissions-architecture.md: sequenceDiagram
          participant Cache as Redis Cache
      
          User->>Frontend: Open project for editing
    -@@ frontend/public/docs/architecture/permissions-architecture.md: sequenceDiagram
    +@@ frontend/docs/architecture/permissions-architecture.md: sequenceDiagram
              API->>DB: COMMIT
              API->>Cache: SET lock:{project_id} = user_id<br/>EX 1800 (30 min)
      
    @@ frontend/public/docs/architecture/permissions-architecture.md: sequenceDiagram
              API-->>Frontend: 201 Created + lock data
              Frontend->>Frontend: Enable editing mode
              Frontend->>Frontend: Start 25-minute timer<br/>(warn before expiration)
    -@@ frontend/public/docs/architecture/permissions-architecture.md: flowchart TD
    +@@ frontend/docs/architecture/permissions-architecture.md: flowchart TD
          BeginTx --> DeleteDB[DELETE FROM project_locks<br/>WHERE project_id = ? AND user_id = ?]
          DeleteDB --> Commit[COMMIT]
          Commit --> DeleteCache[Redis: DEL lock:{project_id}]
    @@ frontend/public/docs/architecture/permissions-architecture.md: flowchart TD
      
          style Success fill:#4CAF50,color:#fff
          style Error fill:#F44336,color:#fff
    -@@ frontend/public/docs/architecture/permissions-architecture.md: graph TB
    +@@ frontend/docs/architecture/permissions-architecture.md: graph TB
              Cache[(Redis<br/>Lock Cache<br/>Permission Cache)]
          end
      
    @@ frontend/public/docs/architecture/permissions-architecture.md: graph TB
          UI --> Hooks
          Hooks --> Services
          Services --> OrgEP
    -@@ frontend/public/docs/architecture/permissions-architecture.md: graph TB
    +@@ frontend/docs/architecture/permissions-architecture.md: graph TB
          CollabSvc --> AuditSvc
          AuditSvc --> DB
      
    @@ frontend/public/docs/architecture/permissions-architecture.md: graph TB
      ```
      
      ## API Endpoints Summary
    -@@ frontend/public/docs/architecture/permissions-architecture.md: The token is sent in the request body as `{"token": "..."}`, never in the URL.
    +@@ frontend/docs/architecture/permissions-architecture.md: The token is sent in the request body as `{"token": "..."}`, never in the URL.
      ### 1. Permission Checks at Multiple Layers
      
      **Frontend (UX Layer):**
    @@ frontend/public/docs/architecture/permissions-architecture.md: The token is sent
      - Optimistic permission caching
      
      **API Middleware (Enforcement Layer):**
    -@@ frontend/public/docs/architecture/permissions-architecture.md: The token is sent in the request body as `{"token": "..."}`, never in the URL.
    +@@ frontend/docs/architecture/permissions-architecture.md: The token is sent in the request body as `{"token": "..."}`, never in the URL.
      - Extension mechanism (before expiration)
      - Automatic expiration cleanup
      - Redis cache for fast lock checks
    @@ frontend/public/docs/architecture/permissions-architecture.md: The token is sent
      
      ### 3. Time-Based Access Control
      
    -@@ frontend/public/docs/architecture/permissions-architecture.md: The token is sent in the request body as `{"token": "..."}`, never in the URL.
    +@@ frontend/docs/architecture/permissions-architecture.md: The token is sent in the request body as `{"token": "..."}`, never in the URL.
      - CASCADE DELETE for referential integrity
      - NOT NULL constraints on critical fields
      
    @@ frontend/public/docs/architecture/permissions-architecture.md: The token is sent
      ## Frontend Architecture
      
      ### Key Components
    -@@ frontend/public/docs/architecture/permissions-architecture.md: The token is sent in the request body as `{"token": "..."}`, never in the URL.
    +@@ frontend/docs/architecture/permissions-architecture.md: The token is sent in the request body as `{"token": "..."}`, never in the URL.
      **Project Sharing:**
      - `ShareProjectDialog` - Modal for sharing
      - `PermissionBadge` - Visual permission indicator
    @@ frontend/public/docs/architecture/permissions-architecture.md: The token is sent
      
      **Invitation Flow:**
      - `/invitations/accept` - Accept invitation page
    -@@ frontend/public/docs/architecture/permissions-architecture.md: The token is sent in the request body as `{"token": "..."}`, never in the URL.
    +@@ frontend/docs/architecture/permissions-architecture.md: The token is sent in the request body as `{"token": "..."}`, never in the URL.
         - Rollback on error
         - Background revalidation
      
    @@ frontend/public/docs/architecture/permissions-architecture.md: The token is sent
      ## Migration Notes
      
      ### From Personal Projects to Organizations
    -@@ frontend/public/docs/architecture/permissions-architecture.md: If migrating from a simple owner/collaborator model:
    +@@ frontend/docs/architecture/permissions-architecture.md: If migrating from a simple owner/collaborator model:
      
      ## Conclusion
      
    @@ frontend/public/docs/architecture/permissions-architecture.md: If migrating from
      - Resource locking for conflict-free editing
      - Comprehensive audit logging
      - Optimized single-query permission resolution
    -@@ frontend/public/docs/architecture/permissions-architecture.md: Qontinui's permission system provides enterprise-grade access control with hiera
    +@@ frontend/docs/architecture/permissions-architecture.md: Qontinui's permission system provides enterprise-grade access control with hiera
      **Scalability:**
      - Supports 1000+ organizations
      - Supports 10,000+ projects per organization
    @@ frontend/public/docs/architecture/permissions-architecture.md: Qontinui's permis
      
      For detailed security analysis and prioritized recommendations, see **`permissions-architecture-analysis.md`**.
     
    - ## frontend/public/docs/architecture/permissions-sharing-analysis.md ##
    -@@ frontend/public/docs/architecture/permissions-sharing-analysis.md: The permission system demonstrates a solid foundation with well-structured datab
    + ## frontend/docs/architecture/permissions-sharing-analysis.md ##
    +@@ frontend/docs/architecture/permissions-sharing-analysis.md: The permission system demonstrates a solid foundation with well-structured datab
      ✅ Resource locking for concurrent editing protection
      ✅ Time-based access control with expiration
      ✅ Optimized single-query permission resolution
    @@ frontend/public/docs/architecture/permissions-sharing-analysis.md: The permissio
      **Critical Weaknesses:**
      ⚠️ Missing permission checks on 3 critical endpoints
     
    + ## frontend/docs/permissions-integration-examples.md ##
    +@@ frontend/docs/permissions-integration-examples.md: export function ProjectList() {
    + }
    + ```
    + 
    +-### 3. Collaboration Sidebar
    +-
    +-```tsx
    +-import React from "react";
    +-import { useCollaboration } from "@/contexts/collaboration-context";
    +-
    +-export function CollaborationSidebar() {
    +-  const { activeUsers, comments, canComment, canAdmin, addComment } =
    +-    useCollaboration();
    +-
    +-  return (
    +-    <aside className="collaboration-sidebar">
    +-      {/* Active users - visible to all */}
    +-      <section>
    +-        <h2>Active Users</h2>
    +-        <UserPresenceList users={activeUsers} />
    +-      </section>
    +-
    +-      {/* Comments - visible if can comment */}
    +-      {canComment && (
    +-        <section>
    +-          <h2>Comments</h2>
    +-          <CommentList comments={comments} />
    +-          <CommentForm onSubmit={addComment} />
    +-        </section>
    +-      )}
    +-
    +-      {/* Collaboration settings - visible if can admin */}
    +-      {canAdmin && (
    +-        <section>
    +-          <h2>Collaboration Settings</h2>
    +-          <CollaborationSettings />
    +-        </section>
    +-      )}
    +-    </aside>
    +-  );
    +-}
    +-```
    +-
    +-### 4. Permission Management UI
    ++### 3. Permission Management UI
    + 
    + ```tsx
    + import React, { useState } from "react";
    +@@ frontend/docs/permissions-integration-examples.md: export function PermissionManagement({ project, collaborators }) {
    + }
    + ```
    + 
    +-### 5. Workflow Builder with Permissions
    ++### 4. Workflow Builder with Permissions
    + 
    + ```tsx
    + import React from "react";
    +@@ frontend/docs/permissions-integration-examples.md: export function WorkflowBuilder({ project, workflow }) {
    + }
    + ```
    + 
    +-### 6. Context Menu with Permission Filtering
    ++### 5. Context Menu with Permission Filtering
    + 
    + ```tsx
    + import React from "react";
    +@@ frontend/docs/permissions-integration-examples.md: export function ContextMenu({ project, x, y, onClose }: ContextMenuProps) {
    + }
    + ```
    + 
    +-### 7. Form with Permission Checks
    ++### 6. Form with Permission Checks
    + 
    + ```tsx
    + import React, { useState } from "react";
    +@@ frontend/docs/permissions-integration-examples.md: export function ProjectSettingsForm({ project }) {
    + }
    + ```
    + 
    +-### 8. Permission-aware Navigation
    ++### 7. Permission-aware Navigation
    + 
    + ```tsx
    + import React from "react";
    +@@ frontend/docs/permissions-integration-examples.md: export function ProjectRoute({ children, requiredPermission }) {
    + </Route>;
    + ```
    + 
    +-### 9. Real-time Collaboration with Permissions
    +-
    +-```tsx
    +-import React, { useEffect } from "react";
    +-import { useCollaboration } from "@/contexts/collaboration-context";
    +-import { useProjectPermissions } from "@/hooks/useProjectPermissions";
    +-
    +-export function CollaborativeEditor({ project, workflow }) {
    +-  const { canEdit, canComment } = useProjectPermissions(project);
    +-  const { activeUsers, currentLock, acquireEditLock, releaseEditLock } =
    +-    useCollaboration();
    +-
    +-  // Acquire lock when entering edit mode
    +-  useEffect(() => {
    +-    if (canEdit) {
    +-      acquireEditLock("workflow", workflow.id);
    +-      return () => releaseEditLock();
    +-    }
    +-  }, [canEdit, workflow.id]);
    +-
    +-  // Check if someone else is editing
    +-  const isLockedByOther = currentLock && !currentLock.isOwnedByCurrentUser;
    +-
    +-  return (
    +-    <div className="collaborative-editor">
    +-      {/* Show active users */}
    +-      <ActiveUsersIndicator users={activeUsers} />
    +-
    +-      {/* Show lock status */}
    +-      {isLockedByOther && (
    +-        <Banner>
    +-          {currentLock.user_name} is currently editing this workflow
    +-        </Banner>
    +-      )}
    +-
    +-      {/* Editor */}
    +-      <Editor workflow={workflow} readOnly={!canEdit || isLockedByOther} />
    +-
    +-      {/* Comment system */}
    +-      {canComment && <CommentSystem workflowId={workflow.id} />}
    +-    </div>
    +-  );
    +-}
    +-```
    +-
    +-### 10. Utility Functions for API Calls
    ++### 8. Utility Functions for API Calls
    + 
    + ```tsx
    + import { canUserEdit, canUserAdmin } from "@/lib/permissions";
    +
    + ## frontend/docs/permissions-quick-reference.md ##
    +@@ frontend/docs/permissions-quick-reference.md: import {
    + // Permission hook
    + import { useProjectPermissions } from "@/hooks/useProjectPermissions";
    + 
    +-// Collaboration context
    +-import { useCollaboration } from "@/contexts/collaboration-context";
    +-
    + // Auth context
    + import { useAuth } from "@/contexts/auth-context";
    + ```
    +@@ frontend/docs/permissions-quick-reference.md: const { canEdit } = useProjectPermissions(project);
    + 
    + // Using function
    + const canEdit = canUserEdit(project, currentUser);
    +-
    +-// Using collaboration context
    +-const { canEdit } = useCollaboration();
    + ```
    + 
    + ### Conditionally Render Component
    +@@ frontend/docs/permissions-quick-reference.md: const canAdmin = useCanAdminProject(project);
    + const isOwner = useIsProjectOwner(project);
    + ```
    + 
    +-### From `useCollaboration` Context
    +-
    +-```typescript
    +-const {
    +-  projectAccess, // PermissionLevel | null
    +-  canView, // boolean
    +-  canComment, // boolean
    +-  canEdit, // boolean
    +-  canAdmin, // boolean
    +-  hasPermission, // (level) => boolean
    +-  // ... other collaboration features
    +-} = useCollaboration();
    +-```
    +-
    + ## TypeScript Types
    + 
    + ```typescript
    +@@ frontend/docs/permissions-quick-reference.md: interface User {
    + - **Simple boolean check in component**: Use `useProjectPermissions` hook
    + - **Conditionally render JSX**: Use the hook's booleans (`canEdit && <Editor />`)
    + - **Permission check in utility function**: Use `canUserEdit()` etc functions
    +-- **Within collaboration features**: Use `useCollaboration` context
    + - **Just need one specific check**: Use convenience hooks like `useCanEditProject`
    + - **Complex permission logic**: Use `hasPermission()` with custom logic
    + 
    +
      ## frontend/src/components/extraction/CollaboratorCursors.tsx (deleted) ##
     @@
     -/**
    @@ frontend/src/components/extraction/CollaboratorCursors.tsx (deleted)
     -
     -"use client";
     -
    --import React, { useMemo } from "react";
    +-import { useMemo } from "react";
     -import type { Collaborator } from "@/hooks/useAnnotationSync";
     -
     -// ============================================================================
    @@ frontend/src/contexts/collaboration-context.tsx (deleted)
     @@
     -"use client";
     -
    --import React, {
    +-import {
     -  createContext,
     -  useContext,
     -  useState,
    @@ frontend/src/contexts/collaboration/ActivityContext.tsx (deleted)
     @@
     -"use client";
     -
    --import React, {
    +-import {
     -  createContext,
     -  useContext,
     -  useState,
    @@ frontend/src/contexts/collaboration/CollaborationProvider.tsx (deleted)
     @@
     -"use client";
     -
    --import React, { useEffect } from "react";
    +-import { useEffect } from "react";
     -import { OrganizationProvider } from "./OrganizationContext";
     -import { PermissionsProvider } from "./PermissionsContext";
     -import { PresenceProvider, usePresence } from "./PresenceContext";
    @@ frontend/src/contexts/collaboration/CommentsContext.tsx (deleted)
     @@
     -"use client";
     -
    --import React, {
    +-import {
     -  createContext,
     -  useContext,
     -  useState,
    @@ frontend/src/contexts/collaboration/EditLockContext.tsx (deleted)
     @@
     -"use client";
     -
    --import React, {
    +-import {
     -  createContext,
     -  useContext,
     -  useState,
    @@ frontend/src/contexts/collaboration/OrganizationContext.tsx (deleted)
[cut: the whole range-diff is 767 lines; the command above prints it]
```

