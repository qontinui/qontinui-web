# ConditionsPage — Regression Tests (`/conditions`)

_(notes)_ The derived state machine is `state-machine.derived.json` beside this
file, authored 2026-12-01 for plan
`2026-11-26-acceptance-results-are-not-kept-and-the-regression-tests-page-has-no-role-beside-ci`
Phase 14, step 11. How it was authored and verified is under "UI Bridge
verification" at the end.

## Audience and questions

Derived 2026-11-30 by session `cde16de4` with the `audience-task-analysis`
method, for plan
`2026-11-26-acceptance-results-are-not-kept-and-the-regression-tests-page-has-no-role-beside-ci`
Phase 14, step 0 [policy: ux-priorities/a-surface-is-designed-from-what-its-audiences-come-to-do].
Profiles read live: `audience_profile/human-operator` v3, `audience_profile/operating-team`
v1. bauhaus-b2b's audiences have no login here (that plan's D5), so they do not
arrive. Every question below is `proposed`: derived, not said by the operator.

### Who arrives

- **operator** (`human-operator`). At a desktop browser (1280x800 to
  2560x1440). Arrives after a merge landed, after a report or notification said
  a check went red or unknown, or on a routine look at "does what shipped still
  work". Answers for: *what shipped actually works*, without reading the code.
  The gap: checks whose latest result is not a pass — a fail, an unknown, or a
  source that could not be read — and checks with no result for the latest
  build. Unit: one group (a source or a judged suite), then one check in it.
  Next: opens the failing check's history to see at which build it flipped,
  then hands the build to an agent, or edits a judged check.
- **developer** (`operating-team`, individual developer). Same desktop. Arrives
  after their own change landed, or when a check names their branch. Answers
  for: their change did not break a check. Unit: one run — its build and
  branch. Next: opens the run, reads which check failed and with what text.

The fleet/dev-ops, merge-train and intent owners of `operating-team` do not come
here for their outcomes (fleet capacity, landing order, intent documents).

### Questions, ranked

| id | role | rank | question |
| --- | --- | --- | --- |
| `conditions.operator.1` | operator | every visit | "Which of my checks are not passing right now?" |
| `conditions.operator.2` | operator | when something changed | "When did this check start failing, and at which build?" |
| `conditions.operator.3` | operator | when something changed | "Can I trust this verdict — did a program decide it or a model?" |
| `conditions.operator.4` | operator | when something changed | "Is this source being read at all, or is 'no news' really 'no read'?" |
| `conditions.operator.5` | operator | rarely | "Show me only the CI acceptance checks (or only the judged ones)." |
| `conditions.operator.6` | operator | rarely | "Is this judged check now covered by a real product criterion?" |
| `conditions.operator.7` | operator | rarely | "Add, edit or retire a judged check." |
| `conditions.developer.1` | developer | every visit | "Did the run on my build pass, and which build and branch did it check?" |
| `conditions.developer.2` | developer | when something changed | "Did the criterion text change since that run?" |

### What answers each, and the comparison the page does

- `operator.1` is a gap, not a list: the group's last result set against
  "pass", with an unread source counted as not-a-pass. The page orders groups
  by that gap (fail / error / unknown / unread source first, then running, then
  no run yet, then pass), stable by name within each. A model's pass is
  attention, not a pass (`operator.3`), so it renders "Attention —
  uncalibrated" and never the pass badge.
- `operator.2` is the check's history (`GET /coord/conditions/:id/history`):
  each run's verdict, build and branch, newest first, with a divider where the
  text digest changed.
- `operator.3` is the oracle coord serves on every group and run; a dispatched
  run served without one is a model's by construction.
- `operator.4` is `ingest_state`: an unread or never-made listing is shown as
  unknown with the error, never as an empty "nothing new".
- `developer.1` is the run row's build (short sha, basis, branch);
  `developer.2` is the run's `checked` text against today's text.

### Rent test

| Element | Answers | How often | Changes between visits? | Verdict |
| --- | --- | --- | --- | --- |
| Group row: name, last status (or uncalibrated attention), kind badge | operator.1, operator.3 | every visit | yes | first screen, ordered by the gap |
| Ingested source line + read state + next read | operator.4 | when something changed | yes (state) | on the row, one line, ingested groups only |
| Kind filter | operator.5 | rarely | no | above the list, only when more than one kind exists |
| Run history: status, trigger, build | developer.1 | every visit for a developer | yes | in the expanded group; build visible from 768px, in the run's details at every width |
| Run details: kind, oracle, checked text, "criterion changed since" | operator.3, developer.2 | when something changed | per run | one step away (expand the run) |
| Check history | operator.2 | when something changed | yes | one step away (per check disclosure) |
| Intake label on a judged check | operator.6 | rarely | rarely | small label on the check row |
| Edit / add / reorder / move / Run now / editor dialog | operator.7 | rarely | no | judged groups only; absent on ingested groups, whose checks are the source's definitions |
| Schedule label | operator.7 | rarely | no | judged groups only, hidden below 640px (unchanged) |
| Page description | first visit only | rarely | no | kept to two sentences: it answers "what is this page beside CI", the question the plan was written for |
| Refused write reason | operator.7 | when it happens | — | a toast in the refusal's own words |

### Not on this surface, and why

- A pass-rate chart or trend tile: no role's question is a rate; the gap is per
  check, and the check history answers "since when".
- Results by requirement (`GET /coord/condition-results`): proxied for the spec
  front end's trace view, which is that plan's view by requirement (D4), not
  this page's view by check and time.
- Any edit control on an ingested group: its checks are the product repo's
  criteria (D5); coord refuses those writes with 409 anyway.

### Unanswered, with the definition chosen

- "Checks with no result for the latest build" (part of `operator.1`) needs
  the latest landed sha, which this page does not read. Chosen for now: a group
  with no run reads "No run yet", and each run shows the build it checked, so
  the operator compares builds by eye. A per-group "latest build checked vs
  latest landed" comparison is left to the read core (a proposed field), not
  computed in the browser.

## UI Bridge verification (2026-12-01)

The page was walked through the UI Bridge on a local stack, not against stubs:

- **Stack.** This branch's backend and frontend (`next dev`), the hermetic
  local IdP (`backend/scripts/spec_ci_local_idp.py`), Postgres migrated by this
  branch's alembic heads, and a real coord built from qontinui-coord
  `origin/main` `c56440990` (it serves the Phase 12 reads, `check_history`
  included) trusting that IdP.
- **Seed.** Through coord's own tables: one `ingested-spec` group (grammar
  `uib-spec-ci-v1`, listing read, three `main` runs at three builds, AC-002's
  recorded text digest changing between the first and second run, the newest
  run failing AC-002 and leaving AC-003 unreported); one `deployed-watch` group
  whose listing is unread (`listing_unread`, with the ingester's 403 text) and
  which has no run; one `judged` group with a model's pass.
- **Walk.** Headless Chromium, reading the in-page UI Bridge registry
  (`window.__qontinuiSpecCi__`) at 1280 and 768 px: the list (88 elements), the
  ingested group open (109), its newest run open (118) and AC-002's history open
  (131). Observed: the failed group and the unread source first (both rank first in
  the gap ordering, and the name order breaks their tie), then the judged
  group; the ingested group offers no Run now or Edit and shows its source and
  read state; the unread source reads "Unknown — the source could not be read
  since …" with the error, never "nothing new"; the judged pass reads
  "Attention — uncalibrated / model said pass"; each run shows kind, oracle
  (Deterministic) and build (short sha, basis, branch); the open run lists each
  check's verdict with AC-003 as Unknown; AC-002's history lists the three
  builds newest first with the "criterion text changed here" marker between the
  second and third rows.
- **Spec.** The states and both transitions were authored from those registry
  snapshots. `metadata.routeStubs` carries the responses the backend proxy
  returned from that coord, so hermetic Spec CI (no coord) renders the same
  page. Run through `tests/spec-ci/run-spec-ci.ts` against a coord-less
  backend, as CI runs it: full match (12/12 assertions), both transitions
  passed, no console or server errors. Seen to fail: the same spec with each
  `textContains` set to text that is not on the page fails exactly those three
  assertions (match rate 0.33, `passed: false`), and a copy whose AC-002
  history stub has no digest change times the history transition out.
- **What the spec does not assert.** The harness checks presence only, so the
  absence of Run now and Edit on an ingested group is covered by
  `GroupList.test.tsx`, not by this spec. A transition that throws is also not
  yet counted against the run's pass rate (coord finding `d5c964c5`, plan
  `2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail`),
  so until that lands a failing transition here shows in the report but does
  not turn Spec CI red.
- **Registry note.** The CheckHistory container registers as
  `check-history-loading` and keeps that id after the history loads, because
  React reuses the loading `div`. The spec therefore targets the row and the
  text-changed marker, which mount fresh, not the container.
