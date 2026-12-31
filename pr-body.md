Lane `qontinui/qontinui-web/auto-10` batch 1: 4 released plan range(s), rebased onto `main` f9f2cb95e8ff.

Plan: 2026-12-23-web-coord-call-paths-have-no-contract-with-coords-route-table phases: 2
Plan: 2026-10-12-digital-twin-runner-panels-end-to-end phases: 4
Plan: 2026-12-29-a-new-project-starts-with-the-owners-current-policies phases: 3
Plan: 2026-12-30-runner-errors-start-their-own-investigation phases: 15

## Per-plan review (D7)

| Plan | Commits (by trailer, after rebase) | Review finding id | Verification banner | Released |
|---|---|---|---|---|
| `2026-12-23-web-coord-call-paths-have-no-contract-with-coords-route-table` | 1 commit(s) carrying `Plan: 2026-12-23-web-coord-call-paths-have-no-contract-with-coords-route-table` | `review-arm:56db9205-35b4-4619-af28-608115904764@c94bf588b62818931d91349abf0f2ffb325f62d5` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=186 skipped=0 runner_exit=0 min_tests=none` | 2026-12-29T06:01:00Z at `c94bf588b628` |
| `2026-10-12-digital-twin-runner-panels-end-to-end` | 1 commit(s) carrying `Plan: 2026-10-12-digital-twin-runner-panels-end-to-end` | `review-arm:87e4b3ec-9252-4300-838b-f7a139bd899e@3ef00407a523fd6646278a679794def71f7cb485` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=21474 skipped=8 runner_exit=0 min_tests=none` | 2026-12-29T07:48:16Z at `3ef00407a523` |
| `2026-12-29-a-new-project-starts-with-the-owners-current-policies` | 4 commit(s) carrying `Plan: 2026-12-29-a-new-project-starts-with-the-owners-current-policies` | `review-arm:cc1c4650-9e26-4fde-82ee-7697d3d23d68@acca6aea97366c408372ea4a729c78306c302484` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=340 skipped=0 runner_exit=0 min_tests=none` | 2026-12-29T20:22:01Z at `acca6aea9736` |
| `2026-12-30-runner-errors-start-their-own-investigation` | 1 commit(s) carrying `Plan: 2026-12-30-runner-errors-start-their-own-investigation` | `review-arm:a82c0b5746d687bd7@675fd345b5168ad3537d5072b34255db56a09897` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=21495 skipped=8 runner_exit=0 min_tests=none` | 2026-12-30T19:09:26Z at `675fd345b516` |

## Rebase proof (D4 step 2)

The closer rebased the batch by hand. Every commit is still there, in order, with its author and message. These changed, and were reviewed as `review-arm:ab642cefd867b8991@3cf866c00447c455682fabcb760938f65666a619`:

- feat: start a new project with the owner's policies, or copy them later
- feat: the console names the sessions that investigate runner errors

Every difference from a plain rebase, and the test that would fail if it were wrong (all texts and answers: `refs/lanes/auto-10/resolved/1`):

| Item | Kind | Plan | File | Commit | Test |
|---|---|---|---|---|---|
| `a68b89d5713363aa` | conflict | `2026-12-29-a-new-project-starts-with-the-owners-current-policies` | `backend/tests/fixtures/operations_openapi.sha256` | `91eabc19c019` | backend/tests/test_operations_route_table.py::test_operations_openapi_digest |
| `88558698d37ea4a4` | conflict | `2026-12-30-runner-errors-start-their-own-investigation` | `frontend/src/app/(app)/admin/coord/tenant-policy/_components/EgressPanel.test.tsx` | `3cf866c00447` | frontend/src/app/(app)/admin/coord/tenant-policy/_components/EgressPanel.test.tsx::says the Telemetry switch also governs Claude Code usage records, and keeps i |
| `1e8f7c7eb9d6d5b4` | conflict | `2026-12-30-runner-errors-start-their-own-investigation` | `frontend/src/app/(app)/admin/coord/tenant-policy/types.ts` | `3cf866c00447` | frontend/src/app/(app)/admin/coord/tenant-policy/_components/EgressPanel.test.tsx::says the Telemetry switch also governs Claude Code usage records, and keeps i |

Full verification of this tree: `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=260 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=13 skipped=2 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=191 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=40 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=26 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=27 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1171 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=511 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=411 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=544 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=361 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1082 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=806 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=643 skipped=5 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=532 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=510 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=156 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=707 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=378 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=656 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=616 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=396 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=888 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=538 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=529 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=955 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1017 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=445 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=747 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=406 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1271 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=576 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=384 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=495 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=464 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=576 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=260 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3507 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3495 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3339 skipped=5 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3799 skipped=2 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=4086 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3915 skipped=0 runner_exit=0 min_tests=none`

`git range-diff a88b62fdbb7e..675fd345b516 f9f2cb95e8ff..3cf866c00447`:

```
1:  c94bf588b ! 1:  f0a9a7523 ci: lock the coord call paths the backend uses
    @@ Commit message
         Change-Id: I8f0286e9b0bd8a94ab56bb9aa48b5b54322b1b56
         Session-Id: 56db9205-35b4-4619-af28-608115904764
         Session-Name: resume-unit-a442d67c-a609adf1
    +    Rebased-By: 2356fc5c-3225-4706-b992-bdfd3c30b537
     
      ## scripts/ci/coord_call_paths.tsv (new) ##
     @@
2:  3ef00407a ! 2:  6fdaacfab fix: the web reads the runner's app rows as the runner spells them
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: 87e4b3ec-9252-4300-838b-f7a139bd899e
         Session-Name: Vet-imp-sweep coord plan store
    +    Rebased-By: 2356fc5c-3225-4706-b992-bdfd3c30b537
     
      ## frontend/src/app/(app)/admin/coord/ui-bridge/_components/AppRegistryPanel.presentation.test.tsx ##
     @@ frontend/src/app/(app)/admin/coord/ui-bridge/_components/AppRegistryPanel.presentation.test.tsx: const BUILD = { state: "known", buildId: BUILD_ID, gitSha: GIT_SHA } as const;
3:  7444d3b47 ! 3:  91eabc19c feat: start a new project with the owner's policies, or copy them later
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: cc1c4650-9e26-4fde-82ee-7697d3d23d68
         Session-Name: boundaries-of-technology
    +    Rebased-By: 2356fc5c-3225-4706-b992-bdfd3c30b537
     
      ## backend/app/api/v1/endpoints/operations/__init__.py ##
     @@ backend/app/api/v1/endpoints/operations/__init__.py: class TenantCreateIn(BaseModel):
    @@ backend/app/schemas/user.py: class UserPreferencesUpdate(BaseModel):
     
      ## backend/tests/fixtures/operations_openapi.sha256 ##
     @@
    --2f0da80dcad56ad64bd898592d96c03fb099bc9b79411c085164078b0342f293
    -+986fea76e7aa8d4597961e8f7bab4cc291f43c48e185765a0e2daa7b7a15d282
    +-bc5f3f3530292396b1111c0acb5e7533238d0c185ef9bbff1b3fb72e4e67810b
    ++9f5d634fdd0d7a3ac66571c62bbd3588b335e0c4bf726ff1e761f3b8015a8948
     
      ## backend/tests/fixtures/operations_route_table.txt ##
     @@ backend/tests/fixtures/operations_route_table.txt: GET /api/v1/operations/coord/overlord/passes/{pass_id} get_overlord_pass None No
4:  cbdb09a29 ! 4:  209a64b54 fix: say what happened to the policies when coord's answer is missing
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: cc1c4650-9e26-4fde-82ee-7697d3d23d68
         Session-Name: boundaries-of-technology
    +    Rebased-By: 2356fc5c-3225-4706-b992-bdfd3c30b537
     
      ## backend/app/api/v1/endpoints/operations/__init__.py ##
     @@ backend/app/api/v1/endpoints/operations/__init__.py: _COORD_TIMEOUT = httpx.Timeout(5.0)
5:  a27ead16e ! 5:  4b75077b4 fix: a missing answer about the policies is told as missing
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: cc1c4650-9e26-4fde-82ee-7697d3d23d68
         Session-Name: boundaries-of-technology
    +    Rebased-By: 2356fc5c-3225-4706-b992-bdfd3c30b537
     
      ## frontend/src/app/(app)/admin/coord/prompt-documents/_components/OwnerPoliciesSection.test.tsx ##
     @@ frontend/src/app/(app)/admin/coord/prompt-documents/_components/OwnerPoliciesSection.test.tsx: describe("OwnerPoliciesSection", () => {
6:  acca6aea9 ! 6:  421841fcd fix: a refused copy is never reported as done
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: cc1c4650-9e26-4fde-82ee-7697d3d23d68
         Session-Name: boundaries-of-technology
    +    Rebased-By: 2356fc5c-3225-4706-b992-bdfd3c30b537
     
      ## frontend/src/app/(app)/admin/coord/prompt-documents/_components/OwnerPoliciesSection.tsx ##
     @@ frontend/src/app/(app)/admin/coord/prompt-documents/_components/OwnerPoliciesSection.tsx: export function OwnerPoliciesSection({ onCopied }: { onCopied: () => void }) {
7:  675fd345b ! 7:  3cf866c00 feat: the console names the sessions that investigate runner errors
    @@ Commit message
         Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
         Session-Id: 2356fc5c-3225-4706-b992-bdfd3c30b537
         Session-Name: fix-spawn-on-error
    +    Rebased-By: 2356fc5c-3225-4706-b992-bdfd3c30b537
     
      ## frontend/src/app/(app)/admin/coord/session-load/_lib/sessionLoadStatus.ts ##
     @@ frontend/src/app/(app)/admin/coord/session-load/_lib/sessionLoadStatus.ts: const WORK_TYPE_LABEL: Record<string, string> = {
    @@ frontend/src/app/(app)/admin/coord/tenant-policy/_components/EgressPanel.test.ts
          expect(
            screen.getByTestId("egress-telemetry").querySelector("p")?.textContent
          ).toBe(
    --      "Crash reports, OpenTelemetry traces and UI error reports are sent from runners to the configured error-reporting and tracing services. On a machine that runs its own telemetry store for this project, this project's Claude Code sessions also record their usage there: models, effort, versions, tool decisions and token counts, never prompt or response text. That record stays on the machine. Turning this off stops that record within about a minute of each runner next reading the switch: Claude Code sessions that start after that do not record, and sessions already running keep recording until they end. Crash reports and traces follow each runner's next start. UI error reports and recent-crash notices stop once the runner has read the change."
    +-      "Crash reports, OpenTelemetry traces and UI error reports are sent from runners to the configured error-reporting and tracing services. On a machine that runs its own telemetry store for this project, this project's Claude Code sessions also record their usage there: models, effort, versions, tool decisions and token counts, never prompt or response text. That record stays on the machine. Turning this off stops that record within about a minute of each runner next reading the switch: Claude Code sessions that start after that do not record, and sessions already running keep recording until they end. Crash reports and traces follow each runner's next start. UI error reports and recent-crash notices stop once the runner has read the change. Arming proofs, the results of checking that a test fails without the change it covers, are sent to this project's coord. Each holds the repository, commit ids, times, the session, machine and agent ids, the names and file paths of the tests, metrics and entry points checked, and the results, never source code, diffs or logs. Turning this off stops them from the next send and deletes those still waiting on a machine. Records of local cargo runs (what was run, when, in which repository and on which commit, how long it waited and took, how it ended, how many tests ran, any reason given for skipping it, how short of memory the machine was, and the session, machine and agent ids) also go to this project's coord; this switch does not stop them."
     +      "Crash reports, OpenTelemetry traces and UI error reports are sent from runners to the configured error-reporting and tracing services. On a machine that runs its own telemetry store for this project, this project's Claude Code sessions also record their usage there: models, effort, versions, tool decisions and token counts, never prompt or response text. That record stays on the machine. Turning this off stops that record within about a minute of each runner next reading the switch: Claude Code sessions that start after that do not record, and sessions already running keep recording until they end. Crash reports and traces follow each runner's next start. UI error reports and recent-crash notices stop once the runner has read the change. While it is on, a computer signed in to the organisation that owns the runner's source also reports the runner's own errors to that organisation, without their text. Arming proofs, the results of checking that a test fails without the change it covers, are sent to this project's coord. Each holds the repository, commit ids, times, the session, machine and agent ids, the names and file paths of the tests, metrics and entry points checked, and the results, never source code, diffs or logs. Turning this off stops them from the next send and deletes those still waiting on a machine. Records of local cargo runs (what was run, when, in which repository and on which commit, how long it waited and took, how it ended, how many tests ran, any reason given for skipping it, how short of memory the machine was, and the session, machine and agent ids) also go to this project's coord; this switch does not stop them."
          );
          expect(
    @@ frontend/src/app/(app)/admin/coord/tenant-policy/types.ts: export const EGRESS_F
          domain: "egress_telemetry",
          label: "Telemetry",
          description:
    --      "Crash reports, OpenTelemetry traces and UI error reports are sent from runners to the configured error-reporting and tracing services. On a machine that runs its own telemetry store for this project, this project's Claude Code sessions also record their usage there: models, effort, versions, tool decisions and token counts, never prompt or response text. That record stays on the machine. Turning this off stops that record within about a minute of each runner next reading the switch: Claude Code sessions that start after that do not record, and sessions already running keep recording until they end. Crash reports and traces follow each runner's next start. UI error reports and recent-crash notices stop once the runner has read the change.",
    +-      "Crash reports, OpenTelemetry traces and UI error reports are sent from runners to the configured error-reporting and tracing services. On a machine that runs its own telemetry store for this project, this project's Claude Code sessions also record their usage there: models, effort, versions, tool decisions and token counts, never prompt or response text. That record stays on the machine. Turning this off stops that record within about a minute of each runner next reading the switch: Claude Code sessions that start after that do not record, and sessions already running keep recording until they end. Crash reports and traces follow each runner's next start. UI error reports and recent-crash notices stop once the runner has read the change. Arming proofs, the results of checking that a test fails without the change it covers, are sent to this project's coord. Each holds the repository, commit ids, times, the session, machine and agent ids, the names and file paths of the tests, metrics and entry points checked, and the results, never source code, diffs or logs. Turning this off stops them from the next send and deletes those still waiting on a machine. Records of local cargo runs (what was run, when, in which repository and on which commit, how long it waited and took, how it ended, how many tests ran, any reason given for skipping it, how short of memory the machine was, and the session, machine and agent ids) also go to this project's coord; this switch does not stop them.",
     +      "Crash reports, OpenTelemetry traces and UI error reports are sent from runners to the configured error-reporting and tracing services. On a machine that runs its own telemetry store for this project, this project's Claude Code sessions also record their usage there: models, effort, versions, tool decisions and token counts, never prompt or response text. That record stays on the machine. Turning this off stops that record within about a minute of each runner next reading the switch: Claude Code sessions that start after that do not record, and sessions already running keep recording until they end. Crash reports and traces follow each runner's next start. UI error reports and recent-crash notices stop once the runner has read the change. While it is on, a computer signed in to the organisation that owns the runner's source also reports the runner's own errors to that organisation, without their text. Arming proofs, the results of checking that a test fails without the change it covers, are sent to this project's coord. Each holds the repository, commit ids, times, the session, machine and agent ids, the names and file paths of the tests, metrics and entry points checked, and the results, never source code, diffs or logs. Turning this off stops them from the next send and deletes those still waiting on a machine. Records of local cargo runs (what was run, when, in which repository and on which commit, how long it waited and took, how it ended, how many tests ran, any reason given for skipping it, how short of memory the machine was, and the session, machine and agent ids) also go to this project's coord; this switch does not stop them.",
          appliesAtNextStart: true,
        },
```

