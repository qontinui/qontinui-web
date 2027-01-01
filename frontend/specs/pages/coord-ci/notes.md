# CI dashboard (`/admin/coord/ci`)

_(notes)_ The derived state machine is `state-machine.derived.json` beside this
file. This file holds the audience questions of the page that plan
`2026-12-29-pull-requests-open-only-as-fast-as-ci-lands-them` Phase 6 added, and
the elements that answer them.

## Audience and questions

Derived with the `audience-task-analysis` method for that plan
[policy: ux-priorities/a-surface-is-designed-from-what-its-audiences-come-to-do].
Profiles: `audience_profile/human-operator` v76 and
`audience_profile/operating-team` v13. Every question marked `proposed` is
derived, not said by the operator.

### Who arrives

- **operator** (`human-operator`), and the **merge-train owner** and **dev-ops
  owner** (`operating-team`), who ask the same. At a desktop browser, 1280x800
  to 2560x1440. They want to know whether CI is why finished work does not land.

### Questions

| id                           | role     | rank                   | question                                                                                                                      |
| ---------------------------- | -------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `ci.operator.7` (`proposed`) | operator | every visit            | "Does finished work wait for room in CI: in which repository, how much, since when, and when can the next pull request open?" |
| `ci.operator.3`              | operator | every visit            | "Does any of this need me, or is something already moving it?"                                                                |
| `ci.operator.8` (`proposed`) | operator | when something changed | "Do pull requests open faster than CI lands them?"                                                                            |

### What answers each

`<repo>` is the full name, such as `qontinui/qontinui-coord`. All of it comes
from `ci_room` in `GET /ci/overview`; the derivation is `ci/_lib/ciRoom.ts`.

| Element (`data-testid`)                                                                                               | Where                                                | Answers                                                             |
| --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------- |
| `ci-health-badge-room-<repo>`                                                                                         | health line, first badges, longest wait first        | `ci.operator.7`; red with "nobody opens it" answers `ci.operator.3` |
| `ci-health-badge-room`                                                                                                | health line, when the whole answer is unknown or old | `ci.operator.7` (unknown, with the reason as its title)             |
| `ci-health-badge-room-alarms-<repo>`                                                                                  | health line, when the alarms could not be read       | `ci.operator.3` (unknown, with the reason as its title)             |
| `ci-room-alarm-<repo>`                                                                                                | health line, after the headline                      | `ci.operator.3`                                                     |
| `ci-repo-room-waiting-<repo>`, `ci-repo-room-next-<repo>`                                                             | each row of the panel Repos                          | `ci.operator.7`                                                     |
| `ci-repo-room-plans-<repo>`, `ci-repo-room-opens-<repo>`                                                              | opened row                                           | `ci.operator.7`, with what the next pull request waits for          |
| `ci-repo-room-rate-<repo>`, `ci-repo-room-week-<repo>`, `ci-repo-room-places-<repo>`, `ci-repo-room-conflicts-<repo>` | opened row                                           | `ci.operator.8`                                                     |

The definitions are assumptions, and `proposed` with the questions:

- A finished plan waits when it is released into a lane and no group has taken
  it. A carried old pull request counts the same way.
- The next pull request may open when a group is due, a place is free, and a new
  one would wait three hours or less for CI.
- It is red when a pull request could have opened for more than three hours and
  no session has taken the place.
- A group that is made and has no pull request yet is an ordinary state. It has
  its place, its plans no longer count as waiting, and the session that made it
  opens it. Its badge is calm: "1 group made, pull request not open yet". The
  next pull request coord speaks of is then the one after it.
- When that session let the group lie, coord says that a pull request can open
  now while no plan waits. The badge then says "a finished group waits", and it
  turns red by the same rule.
- When coord could not say whether such a group exists, the badge says "groups
  not open yet –".
- A time coord did not send is shown as "since –" in amber. It is never red.

No badge means that nothing waits. So whatever could not be read has a badge of
its own, an amber dash with the reason.

### Rent test

The panels GitHub-hosted CI and model access start folded. They read the same on
every visit, and open they push the repositories off the first screen. Their
headers keep the tenant value and the repo counts, and name an unknown value, an
old reading, a repo that is off and not watched, and a change that was not
confirmed.

### Not on this surface, and why

- The backlog in days: it answers `merge.operator.10`, on the merge pages.
- CPU cores: nobody comes here with that question. Free cores and machines are
  on Dev Ops.
- A list of lanes or plans: that is a session's question, and `lane.sh status`
  answers it.
- Any switch for this: nothing about it is set by hand.

## State of the derived spec

Derived again on 2027-01-01 from an authed UI Bridge snapshot at 1280x800, with
the bodies in `metadata.routeStubs` served by a stub coord. The `ci_room` block in
them is a fixture written to the wire contract, not an answer of a running coord.
The stub's times are fixed, so the page calls the overview old: the spec sees the
amber badges of an old read, and never the red one. `ciRoom.test.ts` covers red.

In the snapshots of that day with two pools, the panel Repos began below the first
screen at 1280x800 and on it at 2560x1440. The health line was on the first screen
at both sizes, so `ci.operator.7` and `ci.operator.3` are answered there.
