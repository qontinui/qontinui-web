# Resolution of `qontinui/qontinui-web`, 9b41524d8ccf on 8005302fd43b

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

Released commits: 27. Items to answer: 32. Generated files: none.
Markers left: 0. Test guard: read , 14 hits (questions, not a verdict).
Checks from qontinui-claude-config `7c612442ddbed6c9c4e081082d6e7904114ace6f`.

| # | Id | Kind | Plan | Place | Answer |
|---|---|---|---|---|---|
| [1](items/001-b40f6ca851e80281.md) | `b40f6ca851e80281` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts`:320 | accepted |
| [2](items/002-4b0c5864fe0f2143.md) | `4b0c5864fe0f2143` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts`:85 | accepted |
| [3](items/003-5adbfac2b84d77d3.md) | `5adbfac2b84d77d3` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts`:89 | accepted |
| [4](items/004-e37fcc1a7cc14c16.md) | `e37fcc1a7cc14c16` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/page.presented-words.test.tsx`:283 | accepted |
| [5](items/005-99935c9e105ba255.md) | `99935c9e105ba255` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/parts.ts`:78 | open: no answer |
| [6](items/006-523f32e65a86825b.md) | `523f32e65a86825b` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/drawer-status.test.ts`:114 | accepted |
| [7](items/007-32adc46924f8afd8.md) | `32adc46924f8afd8` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/drawer-status.test.ts`:116 | accepted |
| [8](items/008-e96d194a7734c8c5.md) | `e96d194a7734c8c5` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/drawer-status.ts`:72 | accepted |
| [9](items/009-a8e39d0e79828a63.md) | `a8e39d0e79828a63` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/status-presentation.test.ts`:80 | accepted |
| [10](items/010-4e176a2ac9b84872.md) | `4e176a2ac9b84872` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/status-presentation.ts`:60 | accepted |
| [11](items/011-343fcc87278953dc.md) | `343fcc87278953dc` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/status-presentation.ts`:134 | rejected: The landed line was taken whole, and the lane's corrected reason went into the operator's words only (words/operator.ts:172). In the released lane both viewers read the one sentence that stood in this place. A presenting viewer now reads words/presented.ts:206, "the reading did not cover all of this part", and the same in the status key (words/presented.ts:147). That is not true of an answer from coord's cache: when the live schema read fails or takes too long, coord serves its last observation again and lowers its coverage from 1.0 to 0.4 (coord origin/main 0437833c2956: crates/coord/src/schema_observer.rs:130 and :1294-1295, crates/coord/src/twin_verdict.rs:147-148, crates/coord/src/mcp/tools.rs:30249-30260), and the web backend files that answer as partial (backend/app/api/v1/endpoints/digital_twin.py:144-145). This is the fault that lane commit 396ac1b2b0e9 names and corrects. If the presented sentence is corrected, the presented finding in item 3cc8c841a20f8ecc has to change with it. |
| [12](items/012-1dadc06b4077a9cf.md) | `1dadc06b4077a9cf` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts`:81 | accepted |
| [13](items/013-c086e583a314c5fb.md) | `c086e583a314c5fb` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts`:84 | accepted |
| [14](items/014-5fe3a7a638b26575.md) | `5fe3a7a638b26575` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts`:162 | accepted |
| [15](items/015-47837d78d16f2e2f.md) | `47837d78d16f2e2f` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts`:164 | accepted |
| [16](items/016-ca4bdbbb239141df.md) | `ca4bdbbb239141df` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts`:172 | accepted |
| [17](items/017-2a13e77758f5e334.md) | `2a13e77758f5e334` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/presented.ts`:50 | open: no answer |
| [18](items/018-31c27a53ddd3aebd.md) | `31c27a53ddd3aebd` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/presented.ts`:147 | open: no answer |
| [19](items/019-fa433144a7329e06.md) | `fa433144a7329e06` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/presented.ts`:206 | open: no answer |
| [20](items/020-86b6a3f59d0f3121.md) | `86b6a3f59d0f3121` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/statuses.test.ts`:25 | open: no answer |
| [21](items/021-0438c9f28f609305.md) | `0438c9f28f609305` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/statuses.test.ts`:33 | open: no answer |
| [22](items/022-631a440113d7f5c9.md) | `631a440113d7f5c9` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/test/subspaceDetailMatrixCases.tsx`:297 | open: no answer |
| [23](items/023-716f4f6af6317911.md) | `716f4f6af6317911` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/test/subspaceDetailMatrixCases.tsx`:275 | accepted |
| [24](items/024-533a0d01331a0c45.md) | `533a0d01331a0c45` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/test/subspaceDetailMatrixCases.tsx`:316 | open: no answer |
| [25](items/025-9d3ca56cfb6569d1.md) | `9d3ca56cfb6569d1` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.test.ts`:400 | accepted |
| [26](items/026-c16192112f916536.md) | `c16192112f916536` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts`:229 | accepted |
| [27](items/027-4ad3ad58da876851.md) | `4ad3ad58da876851` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts`:19 | accepted |
| [28](items/028-342ecbf15a0dc8fd.md) | `342ecbf15a0dc8fd` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/verdict-formatter.ts`:248 | accepted |
| [29](items/029-1a18f5e787f85a45.md) | `1a18f5e787f85a45` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts`:519 | accepted |
| [30](items/030-e84f956d8f895f50.md) | `e84f956d8f895f50` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/operator.ts`:524 | accepted |
| [31](items/031-a04beca10637f764.md) | `a04beca10637f764` | outside | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/app/(app)/digital-twin/_lib/words/types.ts`:329 | open: no answer |
| [32](items/032-ec7f79a3db2a80d0.md) | `ec7f79a3db2a80d0` | conflict | `2026-12-27-twin-map-row-for-advisory-exposure` | `frontend/src/test/subspaceDetailMatrixCases.tsx`:394 | accepted |
