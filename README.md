# Resolution of `qontinui/qontinui-web`, 60dc66eda606 on 9703f2e757db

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

Released commits: 4. Items to answer: 75. Generated files: none.
Markers left: 0. Test guard: unknown guard_test_weakening.py is not there, 0 hits (questions, not a verdict).
Checks from qontinui-claude-config `unknown`.

| # | Id | Kind | Plan | Place | Answer |
|---|---|---|---|---|---|
| [1](items/001-4db712152bed115f.md) | `4db712152bed115f` | outside | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:292 | open: no answer |
| [2](items/002-fd041086c4c8a44f.md) | `fd041086c4c8a44f` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:2 | open: no answer |
| [3](items/003-a0583425bba35ea6.md) | `a0583425bba35ea6` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:15 | open: no answer |
| [4](items/004-35e006dd7889abeb.md) | `35e006dd7889abeb` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:19 | open: no answer |
| [5](items/005-df0695565f62553b.md) | `df0695565f62553b` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:23 | open: no answer |
| [6](items/006-00acef9fde3ec3a1.md) | `00acef9fde3ec3a1` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:26 | open: no answer |
| [7](items/007-abe14dee1006bec3.md) | `abe14dee1006bec3` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:31 | open: no answer |
| [8](items/008-c145bd0e8bcc6ad4.md) | `c145bd0e8bcc6ad4` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:33 | open: no answer |
| [9](items/009-364df213ee452811.md) | `364df213ee452811` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:35 | open: no answer |
| [10](items/010-96f53b57bfce80d4.md) | `96f53b57bfce80d4` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:43 | open: no answer |
| [11](items/011-d2a36b00013a35a6.md) | `d2a36b00013a35a6` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:49 | open: no answer |
| [12](items/012-c2644b09f01fbc95.md) | `c2644b09f01fbc95` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:71 | open: no answer |
| [13](items/013-a284d8838b004c70.md) | `a284d8838b004c70` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:74 | open: no answer |
| [14](items/014-b2735c347d62878f.md) | `b2735c347d62878f` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:76 | open: no answer |
| [15](items/015-79b7564fcb9726c2.md) | `79b7564fcb9726c2` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:89 | open: no answer |
| [16](items/016-1973ee51055071b1.md) | `1973ee51055071b1` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:106 | open: no answer |
| [17](items/017-8ea855ec83cea666.md) | `8ea855ec83cea666` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:112 | open: no answer |
| [18](items/018-f3de9f6717b3521b.md) | `f3de9f6717b3521b` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:118 | open: no answer |
| [19](items/019-46a960b5689e859f.md) | `46a960b5689e859f` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:121 | open: no answer |
| [20](items/020-72f719c9de745983.md) | `72f719c9de745983` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:123 | open: no answer |
| [21](items/021-db1773ea057fa90d.md) | `db1773ea057fa90d` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:162 | open: no answer |
| [22](items/022-0e18528aacca04ae.md) | `0e18528aacca04ae` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:170 | open: no answer |
| [23](items/023-bc464359a24e37ed.md) | `bc464359a24e37ed` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:174 | open: no answer |
| [24](items/024-ffd63cc479165c3e.md) | `ffd63cc479165c3e` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:195 | open: no answer |
| [25](items/025-507771e2c8499979.md) | `507771e2c8499979` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:232 | open: no answer |
| [26](items/026-a444daedbd248a34.md) | `a444daedbd248a34` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:278 | open: no answer |
| [27](items/027-1bb4e4a282382a91.md) | `1bb4e4a282382a91` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:285 | open: no answer |
| [28](items/028-0eae99f96b8f2287.md) | `0eae99f96b8f2287` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:294 | open: no answer |
| [29](items/029-c3c0616e03a92db1.md) | `c3c0616e03a92db1` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:297 | open: no answer |
| [30](items/030-3f37e4e4cdd4b090.md) | `3f37e4e4cdd4b090` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:299 | open: no answer |
| [31](items/031-0ccdde42ea789ccb.md) | `0ccdde42ea789ccb` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:305 | open: no answer |
| [32](items/032-38bf5588dadb455a.md) | `38bf5588dadb455a` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:307 | open: no answer |
| [33](items/033-8780db86ebf225bf.md) | `8780db86ebf225bf` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:310 | open: no answer |
| [34](items/034-0a273594919048e7.md) | `0a273594919048e7` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:316 | open: no answer |
| [35](items/035-00c4507a899f654e.md) | `00c4507a899f654e` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:321 | open: no answer |
| [36](items/036-736709da03745513.md) | `736709da03745513` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:342 | open: no answer |
| [37](items/037-132eeaa76f3cffed.md) | `132eeaa76f3cffed` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:344 | open: no answer |
| [38](items/038-a30b21a573420c8d.md) | `a30b21a573420c8d` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:358 | open: no answer |
| [39](items/039-5628eb67bc3ddeea.md) | `5628eb67bc3ddeea` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:363 | open: no answer |
| [40](items/040-758deed627e2b30b.md) | `758deed627e2b30b` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:366 | open: no answer |
| [41](items/041-7ad456b959189242.md) | `7ad456b959189242` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:387 | open: no answer |
| [42](items/042-038d87b2b60d0610.md) | `038d87b2b60d0610` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:414 | open: no answer |
| [43](items/043-c4d2a0c97f34403f.md) | `c4d2a0c97f34403f` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:423 | open: no answer |
| [44](items/044-4773c2d26328fc22.md) | `4773c2d26328fc22` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:426 | open: no answer |
| [45](items/045-2f0878f657c0a3ab.md) | `2f0878f657c0a3ab` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:502 | open: no answer |
| [46](items/046-b421d9b4370d4e30.md) | `b421d9b4370d4e30` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:532 | open: no answer |
| [47](items/047-8e2caa56775c480d.md) | `8e2caa56775c480d` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:579 | open: no answer |
| [48](items/048-9984610b5acced49.md) | `9984610b5acced49` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:603 | open: no answer |
| [49](items/049-a10d6d90081f8428.md) | `a10d6d90081f8428` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:620 | open: no answer |
| [50](items/050-52e48347d89abd11.md) | `52e48347d89abd11` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:626 | open: no answer |
| [51](items/051-d8025fae384c6315.md) | `d8025fae384c6315` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:633 | open: no answer |
| [52](items/052-bda42c0db8ea8d07.md) | `bda42c0db8ea8d07` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:655 | open: no answer |
| [53](items/053-195e13623eae74e6.md) | `195e13623eae74e6` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:676 | open: no answer |
| [54](items/054-6b951d43a81db27f.md) | `6b951d43a81db27f` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:682 | open: no answer |
| [55](items/055-89c5b6839aea768d.md) | `89c5b6839aea768d` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:695 | open: no answer |
| [56](items/056-70490785a92a7471.md) | `70490785a92a7471` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:700 | open: no answer |
| [57](items/057-5a924dc6b99690ef.md) | `5a924dc6b99690ef` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:703 | open: no answer |
| [58](items/058-fe605f17b56ff4f6.md) | `fe605f17b56ff4f6` | conflict | `2026-12-30-repair-web-shard-durations` | `backend/tests/shard-durations.json`:734 | open: no answer |
| [59](items/059-aa73a053a944774d.md) | `aa73a053a944774d` | outside | `2026-12-30-repair-web-pr-2833` | `backend/tests/test_ws_auth_failure.py`:27 | open: no answer |
| [60](items/060-532d8f3b8d16792c.md) | `532d8f3b8d16792c` | outside | `2026-12-30-repair-web-pr-2833` | `backend/tests/test_ws_auth_failure.py`:29 | open: no answer |
| [61](items/061-9cee9d5e3e0afa74.md) | `9cee9d5e3e0afa74` | outside | `2026-12-30-repair-web-pr-2833` | `backend/tests/test_ws_auth_failure.py`:253 | open: no answer |
| [62](items/062-2101234828bcecf2.md) | `2101234828bcecf2` | outside | `2026-12-30-repair-web-pr-2833` | `backend/tests/test_ws_auth_failure.py`:269 | open: no answer |
| [63](items/063-5986855894c7fa38.md) | `5986855894c7fa38` | outside | `2026-12-30-repair-web-pr-2833` | `backend/tests/test_ws_auth_failure.py`:296 | open: no answer |
| [64](items/064-c33ae13ee0a716d8.md) | `c33ae13ee0a716d8` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/docs/architecture/collaboration-architecture.md`:0 | open: no answer |
| [65](items/065-31ea3c7b1926ee3c.md) | `31ea3c7b1926ee3c` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/public/docs/architecture/collaboration-architecture.md`:0 | open: no answer |
| [66](items/066-3171f4dd59249d4d.md) | `3171f4dd59249d4d` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/src/components/extraction/CollaboratorCursors.tsx`:0 | open: no answer |
| [67](items/067-dc3b6545a312e830.md) | `dc3b6545a312e830` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/src/contexts/collaboration-context.tsx`:0 | open: no answer |
| [68](items/068-8dcd5559664db915.md) | `8dcd5559664db915` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/src/contexts/collaboration/ActivityContext.tsx`:0 | open: no answer |
| [69](items/069-591d1d433e514eaf.md) | `591d1d433e514eaf` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/src/contexts/collaboration/CollaborationProvider.tsx`:0 | open: no answer |
| [70](items/070-45a99111bc3c2151.md) | `45a99111bc3c2151` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/src/contexts/collaboration/CommentsContext.tsx`:0 | open: no answer |
| [71](items/071-ce263aa5c1c8b405.md) | `ce263aa5c1c8b405` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/src/contexts/collaboration/EditLockContext.tsx`:0 | open: no answer |
| [72](items/072-595564f63228ac9b.md) | `595564f63228ac9b` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/src/contexts/collaboration/OrganizationContext.tsx`:0 | open: no answer |
| [73](items/073-6d2ebe2f22ea40d4.md) | `6d2ebe2f22ea40d4` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/src/contexts/collaboration/PermissionsContext.tsx`:0 | open: no answer |
| [74](items/074-c189db46a5a907e0.md) | `c189db46a5a907e0` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/src/contexts/collaboration/PresenceContext.tsx`:0 | open: no answer |
| [75](items/075-1d1360120f939e1f.md) | `1d1360120f939e1f` | conflict | `2026-12-30-repair-web-pr-2833` | `frontend/src/contexts/collaboration/WebSocketContext.tsx`:0 | open: no answer |
