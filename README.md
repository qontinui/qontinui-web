# Resolution of `qontinui/qontinui-web`, ac02f0d36751 on 870a368e02fc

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

Released commits: 42. Items to answer: 19. Generated files: none.
Markers left: 0. Test guard: read , 24 hits (questions, not a verdict).
Checks from qontinui-claude-config `f8c7e433cdde7e70a6a832ca9e3c24b10b64db56`.

| # | Id | Kind | Plan | Place | Answer |
|---|---|---|---|---|---|
| [1](items/001-c171fb9210987725.md) | `c171fb9210987725` | conflict | `2026-12-25-the-merge-pages-show-the-queue-before-main` | `frontend/src/app/(app)/digital-twin/_lib/subspaces.manifest.json`:2 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [2](items/002-ccc6cbcba51f1199.md) | `ccc6cbcba51f1199` | conflict | `2026-12-25-the-merge-pages-show-the-queue-before-main` | `frontend/src/app/(app)/admin/coord/prs/page.tsx`:52 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [3](items/003-3ff41961a318b92d.md) | `3ff41961a318b92d` | conflict | `2026-12-24-web-pages-name-the-real-cause` | `frontend/src/lib/api/operations/coordVerification.ts`:26 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [4](items/004-f4b78f8ebfa241d9.md) | `f4b78f8ebfa241d9` | outside | `2026-12-24-web-pages-name-the-real-cause` | `backend/app/services/runner/command_relay.py`:280 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [5](items/005-f94f6aca7474bbd9.md) | `f94f6aca7474bbd9` | conflict | `2026-12-24-web-pages-name-the-real-cause` | `backend/app/services/runner/command_relay.py`:15 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [6](items/006-b040ca20a4f2a011.md) | `b040ca20a4f2a011` | conflict | `2026-12-24-web-pages-name-the-real-cause` | `backend/app/services/runner/command_relay.py`:55 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [7](items/007-c2fc08db7192a649.md) | `c2fc08db7192a649` | conflict | `2026-12-24-web-pages-name-the-real-cause` | `backend/app/services/runner/command_relay.py`:248 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [8](items/008-ce0a89e691d3923c.md) | `ce0a89e691d3923c` | conflict | `2026-12-24-web-pages-name-the-real-cause` | `backend/app/services/runner/command_relay.py`:264 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [9](items/009-f0ea7916b249e35a.md) | `f0ea7916b249e35a` | conflict | `2026-12-24-web-pages-name-the-real-cause` | `backend/app/services/runner/command_relay.py`:269 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [10](items/010-f242321b3a1b7431.md) | `f242321b3a1b7431` | conflict | `2026-12-24-web-pages-name-the-real-cause` | `backend/app/services/runner/command_relay.py`:292 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [11](items/011-2c8e7f24e57588ca.md) | `2c8e7f24e57588ca` | outside | `2026-12-24-web-pages-name-the-real-cause` | `backend/tests/services/runner/test_dispatch_and_wait.py`:32 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [12](items/012-4ba5a063277f4482.md) | `4ba5a063277f4482` | outside | `2026-12-24-web-pages-name-the-real-cause` | `backend/tests/services/runner/test_dispatch_and_wait.py`:268 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [13](items/013-94cf80a1f3e907af.md) | `94cf80a1f3e907af` | outside | `2026-12-24-web-pages-name-the-real-cause` | `backend/tests/services/runner/test_dispatch_and_wait.py`:309 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [14](items/014-b0c8c0baf979b723.md) | `b0c8c0baf979b723` | conflict | `2026-12-24-web-pages-name-the-real-cause` | `backend/tests/test_refusal_ratchet.py`:102 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [15](items/015-1fee23564aa4bd45.md) | `1fee23564aa4bd45` | conflict | `2026-12-27-twin-map-row-for-real-user-observation` | `frontend/src/app/(app)/digital-twin/_lib/subspaces.manifest.json`:2 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [16](items/016-1193a2cf845ae232.md) | `1193a2cf845ae232` | conflict | `2026-12-27-followup-qontinui-web-written-claims-twin-map-row` | `frontend/src/app/(app)/digital-twin/_lib/subspaces.manifest.json`:2 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [17](items/017-efb82721c4ec6eb8.md) | `efb82721c4ec6eb8` | conflict | `2026-12-27-twin-map-row-for-published-parity` | `frontend/src/app/(app)/digital-twin/_lib/twin-aspects.test.ts`:202 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [18](items/018-14f7069b006bb57d.md) | `14f7069b006bb57d` | conflict | `2026-12-27-followup-qontinui-web-vitest-local-worker-cap` | `frontend/vitest.config.ts`:33 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [19](items/019-c0677902b03f02c2.md) | `c0677902b03f02c2` | conflict | `2026-12-27-followup-qontinui-web-vitest-local-worker-cap` | `frontend/vitest.config.ts`:71 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
