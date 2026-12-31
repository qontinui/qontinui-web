# Resolution of `qontinui/qontinui-web`, b3ef5f8be43b on 16d08328b9cd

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

Released commits: 42. Items to answer: 4. Generated files: none.
Markers left: 0. Test guard: unknown guard_test_weakening.py is not there, 0 hits (questions, not a verdict).
Checks from qontinui-claude-config `unknown`.

| # | Id | Kind | Plan | Place | Answer |
|---|---|---|---|---|---|
| [1](items/001-3216b82036667bbb.md) | `3216b82036667bbb` | conflict | `2026-12-25-the-merge-pages-show-the-queue-before-main` | `frontend/src/app/_landing/landing-page.tsx`:157 | open: no answer |
| [2](items/002-dd0e0834c94072a9.md) | `dd0e0834c94072a9` | outside | `2026-12-25-the-merge-pages-show-the-queue-before-main` | `frontend/src/app/_landing/work-page.tsx`:784 | open: no answer |
| [3](items/003-74be59f2e839ce2d.md) | `74be59f2e839ce2d` | outside | `2026-12-25-the-merge-pages-show-the-queue-before-main` | `frontend/src/app/_landing/work-page.tsx`:877 | open: no answer |
| [4](items/004-35d61e00d31a520d.md) | `35d61e00d31a520d` | outside | `2026-12-25-the-merge-pages-show-the-queue-before-main` | `frontend/src/app/_landing/work-page.tsx`:958 | open: no answer |
