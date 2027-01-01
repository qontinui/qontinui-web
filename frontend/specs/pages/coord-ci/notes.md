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

The snapshot behind `state-machine.derived.json` is older than `ci_room`, so its
overview stub carries no such key and the page shows `room in CI –` there. No
criterion covers the elements above yet; the next derivation from an authed UI
Bridge snapshot has to add them. One criterion was changed by hand: the
model-access panel now starts folded, so its unknown tenant value is asserted on
the header (`ci-model-access-summary-tenant`) instead of in the body.
