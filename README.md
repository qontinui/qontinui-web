# Resolution of `qontinui/qontinui-web`, ebe73b0a5958 on 5df0a88005aa

Every change that the hand-made rebase makes, against what a plain rebase makes of the released commits.
**For the reviewer**, who has not resolved this rebase: for each item, find out from the commits named there what the
landed side was for and what the lane side was for, then look whether the resolved text still does both. Accept only what
you can point to. Reject when a side was taken whole although the other had a purpose of its own that is lost, when a line of
either side is gone without a reason, or when a change outside a conflict is not made necessary by the landed one. Do not
correct anything. You may run tests, in a clone of your own. The messages of the commits stay as they were released,
also where a number in them is overtaken.

Fill in `answers.json`: `reviewer` (your session or agent id) and `arm` (`code-reviewer`, or what else you are), and for each item `verdict` (`accept` or
`reject`), `landed_needs` and `lane_needs` (one sentence each), `landed_kept` and `lane_kept` (`yes` when the purpose is
still served, also in other words; else `no`), and `test` (the test that would notice, or `none: <why>`, which does not do for a generated file whose command could not prove it: there name a test by file or id, such as `tests/test_x.py::test_y`).

Hints are questions, not findings. `original`: a line that the released commits added and that is gone; `main`: one of the
default branch; `successor`: a line that neither side wrote.

Released commits: 40. Items to answer: 20. Generated files: none.
Markers left: 0. Test guard: unknown guard_test_weakening.py is not there, 0 hits (questions, not a verdict).
Checks from qontinui-claude-config `unknown`.

| # | Id | Kind | Plan | Place | Answer |
|---|---|---|---|---|---|
| [1](items/001-cf0fa3c4dc697270.md) | `cf0fa3c4dc697270` | conflict | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/components/scheduler/ExecutionHistory.tsx`:0 | open: no answer |
| [2](items/002-e6be3849bc1938b9.md) | `e6be3849bc1938b9` | conflict | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/components/scheduler/ScheduleEditor.tsx`:0 | open: no answer |
| [3](items/003-f350c3b975180e4a.md) | `f350c3b975180e4a` | conflict | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/components/scheduler/ScheduleManager.tsx`:0 | open: no answer |
| [4](items/004-824e908a7be16786.md) | `824e908a7be16786` | outside | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/branch-connections.ts`:9 | open: no answer |
| [5](items/005-f101896f10812759.md) | `f101896f10812759` | outside | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/branch-connections.ts`:38 | open: no answer |
| [6](items/006-ebb391c7cb5e4335.md) | `ebb391c7cb5e4335` | outside | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/config-exporter.branches.test.ts`:8 | open: no answer |
| [7](items/007-eeb9e1a69ed1a9d4.md) | `eeb9e1a69ed1a9d4` | outside | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/config-exporter.branches.test.ts`:46 | open: no answer |
| [8](items/008-8b55de536193f8d7.md) | `8b55de536193f8d7` | outside | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/config-exporter.branches.test.ts`:93 | open: no answer |
| [9](items/009-1281999aac9e26b5.md) | `1281999aac9e26b5` | outside | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/config-exporter.branches.test.ts`:94 | open: no answer |
| [10](items/010-0d59fa1489d299cb.md) | `0d59fa1489d299cb` | conflict | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/config-importer.ts`:0 | open: no answer |
| [11](items/011-b678d89954d59403.md) | `b678d89954d59403` | outside | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/export-schema.ts`:695 | open: no answer |
| [12](items/012-6c2b4140664039ee.md) | `6c2b4140664039ee` | conflict | `2026-12-27-the-remaining-qontinui-library-code-that-reports-work-it-did-not-do` | `frontend/src/lib/export-schema.ts`:695 | open: no answer |
| [13](items/013-e0c560872428a423.md) | `e0c560872428a423` | conflict | `2026-12-29-test-run-detail-page-pages-within-the-api-limits` | `frontend/src/utils/exportCSV.ts`:71 | open: no answer |
| [14](items/014-8740307a76d35089.md) | `8740307a76d35089` | conflict | `2026-12-29-test-run-detail-page-pages-within-the-api-limits` | `backend/tests/test_refusal_ratchet.py`:97 | open: no answer |
| [15](items/015-997ea1e33145b4ca.md) | `997ea1e33145b4ca` | conflict | `2026-12-29-test-run-detail-page-pages-within-the-api-limits` | `frontend/src/utils/exportCSV.ts`:68 | open: no answer |
| [16](items/016-65ca2877cd8dce21.md) | `65ca2877cd8dce21` | conflict | `2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail` | `frontend/tests/spec-ci/run-spec-ci.ts`:2600 | open: no answer |
| [17](items/017-0979a5281fc2ea7d.md) | `0979a5281fc2ea7d` | outside | `2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail` | `frontend/tests/spec-ci/transition-accounting.test.ts`:133 | open: no answer |
| [18](items/018-861d985990677edc.md) | `861d985990677edc` | outside | `2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail` | `frontend/tests/spec-ci/transition-accounting.test.ts`:182 | open: no answer |
| [19](items/019-26f3e0a728a4b432.md) | `26f3e0a728a4b432` | outside | `2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail` | `frontend/tests/spec-ci/transition-accounting.ts`:198 | open: no answer |
| [20](items/020-e27fc2b524e1807c.md) | `e27fc2b524e1807c` | outside | `2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail` | `frontend/tests/spec-ci/transition-accounting.ts`:209 | open: no answer |
