# Resolution of `qontinui/qontinui-web`, b5446ba942af on 8e09f64079f7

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

Released commits: 42. Items to answer: 1. Generated files: none.
Markers left: 0. Test guard: read , 0 hits (questions, not a verdict).
Checks from qontinui-claude-config `d0e4645fe9c1d31c2c303a896ff169ff092eb6e7`.

| # | Id | Kind | Plan | Place | Answer |
|---|---|---|---|---|---|
| [1](items/001-ccf80a9b4b0281f1.md) | `ccf80a9b4b0281f1` | conflict | `2026-12-24-web-pages-name-the-real-cause` | `frontend/src/hooks/useRunners.ts`:40 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
