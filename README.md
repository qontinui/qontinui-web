# Resolution of `qontinui/qontinui-web`, 84ed8ac1e097 on 60d681afcc7b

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

Released commits: 27. Items to answer: 24. Generated files: none.
Markers left: 0. Test guard: read , 10 hits (questions, not a verdict).
Checks from qontinui-claude-config `unknown`.

| # | Id | Kind | Plan | Place | Answer |
|---|---|---|---|---|---|
| [1](items/001-b40f6ca851e80281.md) | `b40f6ca851e80281` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts`:320 | open: no answer |
| [2](items/002-4b0c5864fe0f2143.md) | `4b0c5864fe0f2143` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts`:85 | open: no answer |
| [3](items/003-5adbfac2b84d77d3.md) | `5adbfac2b84d77d3` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts`:89 | open: no answer |
| [4](items/004-e37fcc1a7cc14c16.md) | `e37fcc1a7cc14c16` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/page.presented-words.test.tsx`:283 | open: no answer |
| [5](items/005-523f32e65a86825b.md) | `523f32e65a86825b` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/drawer-status.test.ts`:114 | open: no answer |
| [6](items/006-32adc46924f8afd8.md) | `32adc46924f8afd8` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/drawer-status.test.ts`:116 | open: no answer |
| [7](items/007-e96d194a7734c8c5.md) | `e96d194a7734c8c5` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/drawer-status.ts`:72 | open: no answer |
| [8](items/008-a8e39d0e79828a63.md) | `a8e39d0e79828a63` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/status-presentation.test.ts`:80 | open: no answer |
| [9](items/009-4e176a2ac9b84872.md) | `4e176a2ac9b84872` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/status-presentation.ts`:60 | open: no answer |
| [10](items/010-343fcc87278953dc.md) | `343fcc87278953dc` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/status-presentation.ts`:134 | open: no answer |
| [11](items/011-1dadc06b4077a9cf.md) | `1dadc06b4077a9cf` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts`:81 | open: no answer |
| [12](items/012-c086e583a314c5fb.md) | `c086e583a314c5fb` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts`:84 | open: no answer |
| [13](items/013-5fe3a7a638b26575.md) | `5fe3a7a638b26575` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts`:162 | open: no answer |
| [14](items/014-47837d78d16f2e2f.md) | `47837d78d16f2e2f` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts`:164 | open: no answer |
| [15](items/015-ca4bdbbb239141df.md) | `ca4bdbbb239141df` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts`:172 | open: no answer |
| [16](items/016-716f4f6af6317911.md) | `716f4f6af6317911` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/test/subspaceDetailMatrixCases.tsx`:275 | open: no answer |
| [17](items/017-3cc8c841a20f8ecc.md) | `3cc8c841a20f8ecc` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/test/subspaceDetailMatrixCases.tsx`:316 | open: no answer |
| [18](items/018-9d3ca56cfb6569d1.md) | `9d3ca56cfb6569d1` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts`:400 | open: no answer |
| [19](items/019-c16192112f916536.md) | `c16192112f916536` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts`:229 | open: no answer |
| [20](items/020-4ad3ad58da876851.md) | `4ad3ad58da876851` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts`:19 | open: no answer |
| [21](items/021-342ecbf15a0dc8fd.md) | `342ecbf15a0dc8fd` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts`:248 | open: no answer |
| [22](items/022-1a18f5e787f85a45.md) | `1a18f5e787f85a45` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts`:519 | open: no answer |
| [23](items/023-e84f956d8f895f50.md) | `e84f956d8f895f50` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts`:524 | open: no answer |
| [24](items/024-ec7f79a3db2a80d0.md) | `ec7f79a3db2a80d0` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/test/subspaceDetailMatrixCases.tsx`:395 | open: no answer |
