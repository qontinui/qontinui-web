# Resolution of `qontinui/qontinui-web`, 66be5ff4eb13 on 51324ddbf844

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

Released commits: 25. Items to answer: 6. Generated files: none.
Markers left: 0. Test guard: read , 2 hits (questions, not a verdict).
Checks from qontinui-claude-config `39ed1d8392fcb9c583a65844e6c751756a4a70ea`.

| # | Id | Kind | Plan | Place | Answer |
|---|---|---|---|---|---|
| [1](items/001-c6db24d69e3f94cb.md) | `c6db24d69e3f94cb` | outside | `2026-12-07-residual-defects-found-while-authoring-the-in-house-follow-ups` | `backend/tests/services/test_metrics_batch_writer_removed.py`:15 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [2](items/002-270f29e7316b781f.md) | `270f29e7316b781f` | conflict | `2026-12-07-residual-defects-found-while-authoring-the-in-house-follow-ups` | `backend/tests/test_refusal_ratchet.py`:113 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [3](items/003-25985b8c1e541a11.md) | `25985b8c1e541a11` | outside | `2026-12-30-free-text-refusals-are-counted-per-file-so-two-changes-never-edit-one-number` | `backend/tests/.bare-refusals-allowlist`:85 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [4](items/004-f06eca70137a4940.md) | `f06eca70137a4940` | outside | `2026-12-30-free-text-refusals-are-counted-per-file-so-two-changes-never-edit-one-number` | `backend/tests/.bare-refusals-allowlist`:111 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [5](items/005-0c1328c498009588.md) | `0c1328c498009588` | outside | `2026-12-30-free-text-refusals-are-counted-per-file-so-two-changes-never-edit-one-number` | `backend/tests/.bare-refusals-allowlist`:113 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
| [6](items/006-3dac78dab8811ce2.md) | `3dac78dab8811ce2` | conflict | `2026-12-30-free-text-refusals-are-counted-per-file-so-two-changes-never-edit-one-number` | `backend/tests/test_refusal_ratchet.py`:49 | open: unfinished answer (landed_needs, lane_needs, test, landed_kept, lane_kept) |
