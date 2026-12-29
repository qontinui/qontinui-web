# Resolution of `qontinui/qontinui-web`, 18352b3b461a on 60d681afcc7b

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
Markers left: 0. Test guard: read , 3 hits (questions, not a verdict).
Checks from qontinui-claude-config `unknown`.

| # | Id | Kind | Plan | Place | Answer |
|---|---|---|---|---|---|
| [1](items/001-e5125b0cc7baa168.md) | `e5125b0cc7baa168` | conflict | `2026-12-27-twin-map-row-for-real-user-observation` | `frontend/src/app/(app)/digital-twin/_components/CoverageMatrix.test.tsx`:331 | open: no answer |
| [2](items/002-09d893e02aadd39e.md) | `09d893e02aadd39e` | outside | `2026-12-27-twin-map-row-for-real-user-observation` | `frontend/src/app/(app)/digital-twin/_lib/words/parts.ts`:273 | open: no answer |
| [3](items/003-3d695fead491ce4a.md) | `3d695fead491ce4a` | conflict | `2026-12-27-followup-qontinui-web-written-claims-twin-map-row` | `frontend/src/app/(app)/digital-twin/_components/CoverageMatrix.test.tsx`:331 | open: no answer |
| [4](items/004-eef552e4a063c8f5.md) | `eef552e4a063c8f5` | conflict | `2026-12-27-twin-map-row-for-published-parity` | `frontend/src/app/(app)/digital-twin/_components/CoverageMatrix.test.tsx`:331 | open: no answer |
