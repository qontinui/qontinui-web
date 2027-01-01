"""How each backend route that touches project data limits access to it.

Plan ``2026-12-30-every-route-project-access-contract-test``.

``tests/_project_reach.py`` walks the live app. For every operation it finds the
project-owned tables its code can touch and the project access checks it can
reach. ``tests/test_project_access_contract.py`` compares that with the two
tables below and fails on a route that touches project data with neither a
check nor a row.

A new route needs no row when it takes its check as a dependency. Otherwise:

``UserScoped(column, reason)``
    Rows are limited to the caller by a user column. The test proves that the
    route's code compares that column.
``Public(reason)``
    Meant to be read without project access.
``AdminOnly(check, reason)``
    Behind an admin check. The test proves that the route reaches it.
``InlineCheck(reason)``
    The handler compares the project's owner by hand. The test proves that its
    own body compares ``.owner_id``.
``NotProjectData(reason)``
    The walk reaches a project-owned table, but the route reads and changes no
    data of a project that exists.
``Unproven()``
    Protection is not proven. The row says no more than that.
``ReachOnly(added_by)``
    A check is reachable but is not a dependency, so nothing proves that it runs
    on every path. ``added_by`` is ``baseline`` for the routes of the day this
    table landed, else this plan's stem. A new route takes its check as a
    dependency instead.
``WalkGap(rules, reason)``
    The walk reports that it cannot see everything on this route (rules R1, R3,
    R4 and R5 in ``tests/_project_reach.py``). The reason says what the code does
    there.

A route carries at most one ``WalkGap`` and one row of another kind. A row names
its ``handler`` when two handlers share the method and path. ``composed_only``
marks a route that exists only with ``qontinui_cloud_control`` installed.

Every row except a ``baseline`` one is a judgement made by reading the handler.
When reading does not settle it, the row is ``Unproven``.

This repository is public. A reason says what limits access. It never says how an
unprotected route could be used, and no row names a finding or a repair plan.

The rows are sorted by path, method and handler, with an empty line after each,
so that two unrelated edits do not conflict.

What a green test does not prove
--------------------------------
* A reachable check is not an executed one. A branch can skip it, and it can be
  asked about the wrong project or the wrong permission level. A function looked up
  in a table counts as all the functions of that table, a check among them too.
* A compared column may be compared with something else than the caller's id, or
  only in one branch.
* ``Public``, ``NotProjectData`` and ``WalkGap`` rest on the reader alone.
* A row covers its route, not the tables the route had when the row was written. A
  route that later touches more project tables stays covered, and a ``WalkGap``
  also covers later hits of its rules. A change to a listed route needs a new look
  at its row.
* Only tables that belong to a project are followed. Files, Redis, the runner and
  coord are not. A table belongs to a project by a foreign key or a declared
  ``project_id``; one that names its project in another way, such as in a JSON
  value or through an id without a foreign key, is not seen.
* Rows that go with a deleted parent, by a cascade in the database or in the ORM,
  are not seen: only the parent's table counts as touched.
* A call whose target the walk cannot tell is reported (rules R1 and R4), with
  these exceptions. A function or a statement that arrives through an untyped
  parameter or dependency is not reported. A function kept in an attribute or in a list and called from
  there counts as followed where it was put in. An attribute that is picked by a
  name made at run time is reported when it is called, not when it is only read or
  passed on. The names in ``IGNORED_NAMES`` of the contract test are too common to
  report.
* ``baseline`` is a word. The diff, not the test, shows when a row was added.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final

#: This plan, for a ``ReachOnly`` row that was added later.
PROJECT_ACCESS_PLAN: Final = "2026-12-30-every-route-project-access-contract-test"
#: The routes that were reach-only when this table landed.
BASELINE: Final = "baseline"


@dataclass(frozen=True)
class UserScoped:
    #: ``module.Model.column``
    column: str
    reason: str


@dataclass(frozen=True)
class Public:
    reason: str


@dataclass(frozen=True)
class AdminOnly:
    #: The dotted path of the admin check.
    check: str
    reason: str


@dataclass(frozen=True)
class InlineCheck:
    reason: str


@dataclass(frozen=True)
class NotProjectData:
    reason: str


@dataclass(frozen=True)
class Unproven:
    pass


@dataclass(frozen=True)
class ReachOnly:
    added_by: str


@dataclass(frozen=True)
class WalkGap:
    rules: tuple[str, ...]
    reason: str


type Posture = (
    UserScoped
    | Public
    | AdminOnly
    | InlineCheck
    | NotProjectData
    | Unproven
    | ReachOnly
    | WalkGap
)


@dataclass(frozen=True)
class Row:
    #: ``WEBSOCKET`` for a socket.
    method: str
    path: str
    posture: Posture
    #: ``module:function``, when two handlers share the method and path.
    handler: str | None = None
    composed_only: bool = False


@dataclass(frozen=True)
class UnreachedFunction:
    """A function that touches a project-owned table and that no route reaches."""

    #: ``module:qualified name``
    function: str
    reason: str
    #: Routes of ``qontinui_cloud_control`` reach it.
    base_only: bool = False


# --------------------------------------------------------------------------- #
# Judgements shared by several routes
# --------------------------------------------------------------------------- #

_OWN_PROJECTS: Final = UserScoped(
    "app.models.project.Project.owner_id",
    "Counts only the projects the caller owns and the caller's own storage rows.",
)
_RESULTS_OF_OWN_PROJECT: Final = UserScoped(
    "app.models.project.Project.owner_id",
    "get_project_or_404 selects the project by id and by the caller as its owner, "
    "and every result is selected by that project.",
)
_OWN_USAGE: Final = UserScoped(
    "app.models.project.Project.owner_id",
    "Reports the caller's own usage: the projects they own and their storage rows.",
)
_OWN_STORAGE: Final = UserScoped(
    "app.models.storage_usage.StorageUsage.user_id",
    "Reads or changes only storage rows whose user is the caller.",
)
_OWN_CAPTURES: Final = UserScoped(
    "app.models.capture.session.CaptureSession.user_id",
    "The capture session, or the session its row belongs to, must be the caller's.",
)
_OWN_DISCOVERIES: Final = UserScoped(
    "app.models.discovery.Discovery.user_id",
    "Discoveries are selected by the caller as their user. That user is the owner "
    "of the project at creation, and no code moves a project to another owner.",
)
_OWN_ERRORS: Final = UserScoped(
    "app.models.error_monitor.ErrorMonitorEntry.created_by_user_id",
    "Entries are selected by the caller as the user who created them.",
)
_OWN_ISSUES: Final = UserScoped(
    "app.models.detected_issue.DetectedIssue.user_id",
    "Issues are selected by the caller as their user.",
)
_OWN_NOTIFICATIONS: Final = UserScoped(
    "app.models.notification.Notification.user_id",
    "Notifications are selected by the caller as the user they were sent to.",
)
_OWN_TASK_RUNS: Final = UserScoped(
    "app.models.task_run.TaskRun.created_by_user_id",
    "The task run must be the caller's, or the caller is a superuser. Child rows are "
    "selected by that task run.",
)
_OWN_TRAINING_JOBS: Final = UserScoped(
    "app.models.training_job.TrainingJob.user_id",
    "The training job must be the caller's, or the caller is a superuser.",
)
_OWN_VIDEOS: Final = UserScoped(
    "app.models.automation_video.AutomationVideo.user_id",
    "The video is selected by its session and by the caller as its user.",
)
_OWN_WORKFLOWS: Final = UserScoped(
    "app.models.unified_workflow.UnifiedWorkflow.created_by_user_id",
    "Lists only workflows that the caller created; the handler always passes the id.",
)
_OWN_CONNECTIONS: Final = UserScoped(
    "app.models.device_connection.DeviceConnection.user_id",
    "Connection records are selected by the caller as their user.",
)
_OWN_PIPELINE_RUNS: Final = UserScoped(
    "app.models.recording_pipeline_run.RecordingPipelineRun.user_id",
    "The handler answers 404 unless the run's user is the caller.",
)


def _own_library_row(model: str) -> UserScoped:
    return UserScoped(
        f"app.models.library.{model}.created_by_user_id",
        "Library rows are selected by the caller as the user who created them.",
    )


_ADMIN: Final = AdminOnly(
    "app.api.admin_deps.require_admin",
    "The route depends on require_admin, which refuses everyone but superusers.",
)
_OWNER_IN_HANDLER: Final = InlineCheck(
    "The handler loads the project and refuses a caller who is neither its owner nor "
    "a superuser.",
)
_PUBLIC_PROJECTS: Final = Public(
    "The public gallery. The query selects only projects marked as public.",
)
_LIVE_CONNECTION_ONLY: Final = NotProjectData(
    "Reads the port, role and connect time of live connections of the caller's own "
    "devices. The connection's link to a project is neither read nor returned.",
)
_OWN_CONNECTION_RECORD: Final = NotProjectData(
    "A device signs in with its own token and the socket writes only the record of "
    "that connection. It reads and sets no link to a project.",
)
_CREATES_A_PROJECT: Final = NotProjectData(
    "Creates a new project owned by the caller, who must be a member of the "
    "organization it names. No project that exists is read or changed.",
)
_PROJECT_COUNT: Final = NotProjectData(
    "Returns how many projects the organization has, to a member of that "
    "organization. No project is named or loaded.",
)
_UNUSED_PROJECT_ID: Final = WalkGap(
    ("R3",),
    "The project_id parameter is never used. The query selects conflicts in which "
    "the caller is one of the two users.",
)
_MEMORY_SQL: Final = WalkGap(
    ("R4",),
    "The SQL is assembled from fixed fragments over coord.memory_* tables, with "
    "values bound, for the tenant of the caller's credential. No project table.",
)
_PLAN_FOLLOWUP_SQL: Final = WalkGap(
    ("R4",),
    "sql_predicate receives only module constants: conditions on the plan library's "
    "edge columns. No caller text and no project table.",
)
_DEVICE_BRIDGE: Final = WalkGap(
    ("R5",),
    "Relays messages through Redis on channels keyed by the signed-in user's id and "
    "a device id. No project data.",
)
_COORD_STREAM: Final = WalkGap(
    ("R5",),
    "Relays one fixed coord topic, for a tenant the signed-in user belongs to. "
    "Coord's data, not a project's.",
)
_FRAME_HANDLERS: Final = WalkGap(
    ("R4",),
    "Picks the handler of a frame from a fixed table of the router's own methods. The "
    "walk follows each of them, and a type that is not in the table is ignored.",
)
_OWN_RUNNER_RELAY: Final = WalkGap(
    ("R5",),
    "Relays messages to a runner that is selected by its id and by the signed-in "
    "user as its owner. The socket itself loads no project data.",
)
_ADMIN_HEALTH: Final = WalkGap(
    ("R5",),
    "Streams server health figures after require_admin_ws has refused everyone but "
    "superusers. No project data.",
)

# --------------------------------------------------------------------------- #
# The routes
# --------------------------------------------------------------------------- #

# fmt: off
PROJECT_ACCESS: Final[tuple[Row, ...]] = (
    Row("GET", "/api/v1/action-executions/{action_id}/feedback-scores", Unproven()),

    Row("GET", "/api/v1/admin/analytics", _ADMIN, composed_only=True),

    Row("POST", "/api/v1/admin/cleanup/run", _ADMIN, composed_only=True),

    Row("GET", "/api/v1/admin/projects", _ADMIN, composed_only=True),

    Row("GET", "/api/v1/admin/projects/{project_id}", _ADMIN, composed_only=True),

    Row("GET", "/api/v1/admin/stats", _ADMIN, composed_only=True),

    Row("GET", "/api/v1/admin/users", _ADMIN, composed_only=True),

    Row("GET", "/api/v1/admin/users/{user_id}", _ADMIN, composed_only=True),

    Row("WEBSOCKET", "/api/v1/admin/ws/admin/health", _ADMIN_HEALTH, composed_only=True),

    Row("WEBSOCKET", "/api/v1/admin/ws/admin/health/metrics", _ADMIN_HEALTH, composed_only=True),

    Row("GET", "/api/v1/ai-prompt-templates/{template_id}/versions", Unproven()),

    Row("POST", "/api/v1/ai-prompt-templates/{template_id}/versions", Unproven()),

    Row("GET", "/api/v1/ai-prompt-templates/{template_id}/versions/latest", Unproven()),

    Row("GET", "/api/v1/ai-prompt-templates/{template_id}/versions/{version_a}/diff/{version_b}", Unproven()),

    Row("DELETE", "/api/v1/ai-prompt-templates/{template_id}/versions/{version_number}", Unproven()),

    Row("GET", "/api/v1/ai-prompt-templates/{template_id}/versions/{version_number}", Unproven()),

    Row("GET", "/api/v1/analytics/summary", _OWN_PROJECTS),

    Row("GET", "/api/v1/analytics/usage", _OWN_PROJECTS),

    Row("POST", "/api/v1/annotations/conflicts/check", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/automation/screenshots/{screenshot_id}/inputs", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/automation/screenshots/{screenshot_id}/link-to-project", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/automation/screenshots/{screenshot_id}/link-to-project", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/automation/screenshots/{screenshot_id}/url", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/automation/sessions", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/automation/sessions/{session_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/automation/sessions/{session_id}/image-recognition", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/automation/sessions/{session_id}/logs", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/automation/sessions/{session_id}/screenshots", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/automation/sessions/{session_id}/timeline", ReachOnly(BASELINE)),

    Row("WEBSOCKET", "/api/v1/automation/ws/automation/monitor/{session_id}", Unproven()),

    Row("GET", "/api/v1/billing/read-only-status", _OWN_USAGE, composed_only=True),

    Row("GET", "/api/v1/billing/usage", _OWN_USAGE, composed_only=True),

    Row("POST", "/api/v1/capture/actions/batch", _OWN_CAPTURES),

    Row("GET", "/api/v1/capture/capture-sessions", _OWN_CAPTURES),

    Row("DELETE", "/api/v1/capture/capture-sessions/{session_id}", _OWN_CAPTURES),

    Row("GET", "/api/v1/capture/capture-sessions/{session_id}", _OWN_CAPTURES),

    Row("PATCH", "/api/v1/capture/capture-sessions/{session_id}", _OWN_CAPTURES),

    Row("POST", "/api/v1/capture/capture-sessions/{session_id}/detect-elements", _OWN_CAPTURES),

    Row("POST", "/api/v1/capture/capture-sessions/{session_id}/generate-workflow", _OWN_CAPTURES),

    Row("GET", "/api/v1/capture/capture-sessions/{session_id}/learned-workflows", _OWN_CAPTURES),

    Row("GET", "/api/v1/capture/capture-sessions/{session_id}/screenshots", _OWN_CAPTURES),

    Row("POST", "/api/v1/capture/capture-sessions/{session_id}/screenshots", _OWN_CAPTURES),

    Row("PATCH", "/api/v1/capture/learned-workflows/{workflow_id}/status", _OWN_CAPTURES),

    Row("POST", "/api/v1/capture/projects/{project_id}/capture-sessions", Unproven()),

    Row("GET", "/api/v1/capture/screenshots/{screenshot_id}/actions", _OWN_CAPTURES),

    Row("POST", "/api/v1/capture/screenshots/{screenshot_id}/actions", _OWN_CAPTURES),

    Row("POST", "/api/v1/capture/screenshots/{screenshot_id}/detect-elements", _OWN_CAPTURES),

    Row("GET", "/api/v1/capture/screenshots/{screenshot_id}/detected-elements", _OWN_CAPTURES),

    Row("GET", "/api/v1/capture/screenshots/{screenshot_id}/state-matches", _OWN_CAPTURES),

    Row("POST", "/api/v1/code-execution/execute", Unproven()),

    Row("POST", "/api/v1/code-execution/files/execute", Unproven()),

    Row("GET", "/api/v1/code-execution/files/list", Unproven()),

    Row("POST", "/api/v1/code-execution/files/load", Unproven()),

    Row("POST", "/api/v1/code-execution/files/validate", Unproven()),

    Row("POST", "/api/v1/code-packages/packages/{package_id}/install", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/code-packages/packages/{package_id}/uninstall", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/code-packages/projects/{project_id}/packages", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/conflicts", _UNUSED_PROJECT_ID),

    Row("WEBSOCKET", "/api/v1/device-bridge/ws/device-bridge/device", _DEVICE_BRIDGE),

    Row("WEBSOCKET", "/api/v1/device-bridge/ws/device-bridge/tunnel/{device_id}", _DEVICE_BRIDGE),

    Row("GET", "/api/v1/devices", _LIVE_CONNECTION_ONLY),

    Row("GET", "/api/v1/devices/connections", _OWN_CONNECTIONS),

    Row("WEBSOCKET", "/api/v1/devices/ws", _OWN_CONNECTION_RECORD),

    Row("WEBSOCKET", "/api/v1/devices/ws", _FRAME_HANDLERS),

    Row("GET", "/api/v1/devices/{device_id}", _LIVE_CONNECTION_ONLY),

    Row("WEBSOCKET", "/api/v1/devices/{runner_id}/chat", _OWN_RUNNER_RELAY),

    Row("WEBSOCKET", "/api/v1/devices/{runner_id}/command", _OWN_RUNNER_RELAY),

    Row("WEBSOCKET", "/api/v1/devices/{runner_id}/terminal", _OWN_RUNNER_RELAY),

    Row("GET", "/api/v1/discoveries", _OWN_DISCOVERIES),

    Row("POST", "/api/v1/discoveries", Unproven()),

    Row("GET", "/api/v1/discoveries/pending-count", _OWN_DISCOVERIES),

    Row("GET", "/api/v1/discoveries/stats", _OWN_DISCOVERIES),

    Row("DELETE", "/api/v1/discoveries/{discovery_id}", _OWN_DISCOVERIES),

    Row("GET", "/api/v1/discoveries/{discovery_id}", _OWN_DISCOVERIES),

    Row("PUT", "/api/v1/discoveries/{discovery_id}/accept", _OWN_DISCOVERIES),

    Row("PUT", "/api/v1/discoveries/{discovery_id}/defer", _OWN_DISCOVERIES),

    Row("PUT", "/api/v1/discoveries/{discovery_id}/reject", _OWN_DISCOVERIES),

    Row("GET", "/api/v1/error-monitor", _OWN_ERRORS),

    Row("POST", "/api/v1/error-monitor", Unproven()),

    Row("GET", "/api/v1/error-monitor/summary", _OWN_ERRORS),

    Row("DELETE", "/api/v1/error-monitor/{error_id}", _OWN_ERRORS),

    Row("GET", "/api/v1/error-monitor/{error_id}", _OWN_ERRORS),

    Row("PUT", "/api/v1/error-monitor/{error_id}", _OWN_ERRORS),

    Row("POST", "/api/v1/error-monitor/{error_id}/acknowledge", _OWN_ERRORS),

    Row("POST", "/api/v1/error-monitor/{error_id}/resolve", _OWN_ERRORS),

    Row("GET", "/api/v1/execution-runs/{run_id}/feedback-scores", Unproven()),

    Row("GET", "/api/v1/execution-runs/{run_id}/feedback-scores/summary", Unproven()),

    Row("GET", "/api/v1/execution/analytics/cost-trends", Unproven()),

    Row("GET", "/api/v1/execution/analytics/reliability", Unproven()),

    Row("GET", "/api/v1/execution/issues", Unproven()),

    Row("GET", "/api/v1/execution/issues/{issue_id}", Unproven()),

    Row("PUT", "/api/v1/execution/issues/{issue_id}", Unproven()),

    Row("GET", "/api/v1/execution/runs", Unproven()),

    Row("POST", "/api/v1/execution/runs", Unproven()),

    Row("GET", "/api/v1/execution/runs/workflows", Unproven()),

    Row("DELETE", "/api/v1/execution/runs/{run_id}", Unproven()),

    Row("GET", "/api/v1/execution/runs/{run_id}", Unproven()),

    Row("GET", "/api/v1/execution/runs/{run_id}/actions", Unproven()),

    Row("POST", "/api/v1/execution/runs/{run_id}/actions", Unproven()),

    Row("PUT", "/api/v1/execution/runs/{run_id}/complete", Unproven()),

    Row("GET", "/api/v1/execution/runs/{run_id}/cost-summary", Unproven()),

    Row("GET", "/api/v1/execution/runs/{run_id}/issues", Unproven()),

    Row("POST", "/api/v1/execution/runs/{run_id}/issues", Unproven()),

    Row("GET", "/api/v1/execution/runs/{run_id}/screenshots", Unproven()),

    Row("POST", "/api/v1/execution/runs/{run_id}/screenshots", Unproven()),

    Row("GET", "/api/v1/execution/runs/{run_id}/tree", Unproven()),

    Row("GET", "/api/v1/execution/runs/{run_id}/tree-events", Unproven()),

    Row("DELETE", "/api/v1/extractions/{extraction_id}", Unproven()),

    Row("GET", "/api/v1/extractions/{extraction_id}", Unproven()),

    Row("PATCH", "/api/v1/extractions/{extraction_id}", Unproven()),

    Row("GET", "/api/v1/extractions/{extraction_id}/annotations", Unproven()),

    Row("PUT", "/api/v1/extractions/{extraction_id}/annotations", Unproven()),

    Row("POST", "/api/v1/extractions/{extraction_id}/import-states", _OWNER_IN_HANDLER),

    Row("PUT", "/api/v1/extractions/{extraction_id}/state-machine", Unproven()),

    Row("POST", "/api/v1/feedback-scores", Unproven()),

    Row("POST", "/api/v1/feedback-scores/batch", Unproven()),

    Row("DELETE", "/api/v1/feedback-scores/{score_id}", Unproven()),

    Row("GET", "/api/v1/integration-testing/snapshots/{run_id}/screenshot/{screenshot_path:path}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/integration-testing/snapshots/{run_id}/screenshots", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/issues", _OWN_ISSUES),

    Row("POST", "/api/v1/issues", Unproven()),

    Row("GET", "/api/v1/issues/stats", _OWN_ISSUES),

    Row("POST", "/api/v1/issues/sync", Unproven()),

    Row("DELETE", "/api/v1/issues/{issue_id}", _OWN_ISSUES),

    Row("GET", "/api/v1/issues/{issue_id}", _OWN_ISSUES),

    Row("PATCH", "/api/v1/issues/{issue_id}", _OWN_ISSUES),

    Row("GET", "/api/v1/library/api-requests", _own_library_row("SavedApiRequest")),

    Row("POST", "/api/v1/library/api-requests", Unproven()),

    Row("DELETE", "/api/v1/library/api-requests/{request_id}", _own_library_row("SavedApiRequest")),

    Row("GET", "/api/v1/library/api-requests/{request_id}", _own_library_row("SavedApiRequest")),

    Row("PUT", "/api/v1/library/api-requests/{request_id}", _own_library_row("SavedApiRequest")),

    Row("GET", "/api/v1/library/check-groups", _own_library_row("CheckGroup")),

    Row("POST", "/api/v1/library/check-groups", Unproven()),

    Row("DELETE", "/api/v1/library/check-groups/{group_id}", _own_library_row("CheckGroup")),

    Row("GET", "/api/v1/library/check-groups/{group_id}", _own_library_row("CheckGroup")),

    Row("PUT", "/api/v1/library/check-groups/{group_id}", _own_library_row("CheckGroup")),

    Row("GET", "/api/v1/library/checks", _own_library_row("Check")),

    Row("POST", "/api/v1/library/checks", Unproven()),

    Row("DELETE", "/api/v1/library/checks/{check_id}", _own_library_row("Check")),

    Row("GET", "/api/v1/library/checks/{check_id}", _own_library_row("Check")),

    Row("PUT", "/api/v1/library/checks/{check_id}", _own_library_row("Check")),

    Row("GET", "/api/v1/library/contexts", _own_library_row("Context")),

    Row("POST", "/api/v1/library/contexts", Unproven()),

    Row("DELETE", "/api/v1/library/contexts/{context_id}", _own_library_row("Context")),

    Row("GET", "/api/v1/library/contexts/{context_id}", _own_library_row("Context")),

    Row("PUT", "/api/v1/library/contexts/{context_id}", _own_library_row("Context")),

    Row("GET", "/api/v1/library/macros", _own_library_row("Macro")),

    Row("POST", "/api/v1/library/macros", Unproven()),

    Row("DELETE", "/api/v1/library/macros/{macro_id}", _own_library_row("Macro")),

    Row("GET", "/api/v1/library/macros/{macro_id}", _own_library_row("Macro")),

    Row("PUT", "/api/v1/library/macros/{macro_id}", _own_library_row("Macro")),

    Row("GET", "/api/v1/library/prompt-snippets", _own_library_row("PromptSnippet")),

    Row("POST", "/api/v1/library/prompt-snippets", Unproven()),

    Row("DELETE", "/api/v1/library/prompt-snippets/{snippet_id}", _own_library_row("PromptSnippet")),

    Row("GET", "/api/v1/library/prompt-snippets/{snippet_id}", _own_library_row("PromptSnippet")),

    Row("PUT", "/api/v1/library/prompt-snippets/{snippet_id}", _own_library_row("PromptSnippet")),

    Row("GET", "/api/v1/library/shell-commands", _own_library_row("ShellCommand")),

    Row("POST", "/api/v1/library/shell-commands", Unproven()),

    Row("DELETE", "/api/v1/library/shell-commands/{command_id}", _own_library_row("ShellCommand")),

    Row("GET", "/api/v1/library/shell-commands/{command_id}", _own_library_row("ShellCommand")),

    Row("PUT", "/api/v1/library/shell-commands/{command_id}", _own_library_row("ShellCommand")),

    Row("POST", "/api/v1/memory/graph", _MEMORY_SQL),

    Row("POST", "/api/v1/memory/jobs/claim", _MEMORY_SQL),

    Row("POST", "/api/v1/memory/jobs/{job_id}/result", _MEMORY_SQL),

    Row("POST", "/api/v1/memory/query", _MEMORY_SQL),

    Row("GET", "/api/v1/memory/records", _MEMORY_SQL),

    Row("POST", "/api/v1/memory/records", _MEMORY_SQL),

    Row("DELETE", "/api/v1/memory/records/{memory_id}", _MEMORY_SQL),

    Row("DELETE", "/api/v1/memory/records/{memory_id}/hold", _MEMORY_SQL),

    Row("PUT", "/api/v1/memory/records/{memory_id}/hold", _MEMORY_SQL),

    Row("POST", "/api/v1/memory/records/{memory_id}/supersede", _MEMORY_SQL),

    Row("GET", "/api/v1/memory/stats", _MEMORY_SQL),

    Row("GET", "/api/v1/notifications", Unproven()),

    Row("PUT", "/api/v1/notifications/read-all", _OWN_NOTIFICATIONS),

    Row("GET", "/api/v1/notifications/unread/count", _OWN_NOTIFICATIONS),

    Row("DELETE", "/api/v1/notifications/{notification_id}", _OWN_NOTIFICATIONS),

    Row("PUT", "/api/v1/notifications/{notification_id}/read", Unproven()),

    Row("WEBSOCKET", "/api/v1/operations/ci-status/ws", _COORD_STREAM),

    Row("WEBSOCKET", "/api/v1/operations/coord-events/ws", _COORD_STREAM),

    Row("WEBSOCKET", "/api/v1/operations/device-status/ws", _COORD_STREAM),

    Row("GET", "/api/v1/operations/fleet", _LIVE_CONNECTION_ONLY),

    Row("GET", "/api/v1/organizations/{organization_id}/projects", ReachOnly(BASELINE), composed_only=True),

    Row("GET", "/api/v1/organizations/{organization_id}/statistics", _PROJECT_COUNT, handler="app.api.v1.endpoints.organizations:get_organization_statistics"),

    Row("GET", "/api/v1/organizations/{organization_id}/statistics", _PROJECT_COUNT, handler="qontinui_cloud_control.routes.organizations:get_organization_statistics", composed_only=True),

    Row("GET", "/api/v1/plan-library/candidates", _PLAN_FOLLOWUP_SQL),

    Row("GET", "/api/v1/plan-library/followups", _PLAN_FOLLOWUP_SQL),

    Row("POST", "/api/v1/plan-library/followups/match", _PLAN_FOLLOWUP_SQL),

    Row("POST", "/api/v1/plan-library/followups/reconcile", _PLAN_FOLLOWUP_SQL),

    Row("GET", "/api/v1/projects", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects", _CREATES_A_PROJECT),

    Row("DELETE", "/api/v1/projects/{project_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}", ReachOnly(BASELINE)),

    Row("PUT", "/api/v1/projects/{project_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/activity", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ai-prompts/categories", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ai-prompts/sequences", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/ai-prompts/sequences", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ai-prompts/sequences/search", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/ai-prompts/sequences/{sequence_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ai-prompts/sequences/{sequence_id}", ReachOnly(BASELINE)),

    Row("PUT", "/api/v1/projects/{project_id}/ai-prompts/sequences/{sequence_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ai-prompts/stats", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ai-prompts/tags", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ai-prompts/templates", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/ai-prompts/templates", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ai-prompts/templates/search", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/ai-prompts/templates/{template_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ai-prompts/templates/{template_id}", ReachOnly(BASELINE)),

    Row("PUT", "/api/v1/projects/{project_id}/ai-prompts/templates/{template_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/collaborators", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/collaborators/{collaborator_id}", ReachOnly(BASELINE)),

    Row("PUT", "/api/v1/projects/{project_id}/collaborators/{collaborator_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/commands", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/comments", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/comments", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/comments/{comment_id}", ReachOnly(BASELINE)),

    Row("PUT", "/api/v1/projects/{project_id}/comments/{comment_id}", Unproven()),

    Row("POST", "/api/v1/projects/{project_id}/comments/{comment_id}/resolve", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/configuration", _OWNER_IN_HANDLER),

    Row("GET", "/api/v1/projects/{project_id}/conflicts", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/conflicts/summary", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/custom-functions", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/custom-functions/categories", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/custom-functions/search", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/custom-functions/stats", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/custom-functions/tags", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/custom-functions/{function_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/custom-functions/{function_id}", ReachOnly(BASELINE)),

    Row("PUT", "/api/v1/projects/{project_id}/custom-functions/{function_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/domain-knowledge", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/domain-knowledge", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/domain-knowledge/{knowledge_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/domain-knowledge/{knowledge_id}", ReachOnly(BASELINE)),

    Row("PATCH", "/api/v1/projects/{project_id}/domain-knowledge/{knowledge_id}", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/element-annotations", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/element-annotations", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/element-annotations", ReachOnly(BASELINE)),

    Row("PUT", "/api/v1/projects/{project_id}/element-annotations", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/element-annotations/versions", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/element-annotations/versions", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/element-annotations/versions/{version_id}", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/element-annotations/versions/{version_id}/restore", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/exploration-sessions", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/exploration-sessions", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/exploration-sessions/{session_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/exploration-sessions/{session_id}", ReachOnly(BASELINE)),

    Row("PATCH", "/api/v1/projects/{project_id}/exploration-sessions/{session_id}", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/exploration-sessions/{session_id}/renders", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/export", _OWNER_IN_HANDLER),

    Row("GET", "/api/v1/projects/{project_id}/extractions", Unproven()),

    Row("POST", "/api/v1/projects/{project_id}/extractions", Unproven()),

    Row("GET", "/api/v1/projects/{project_id}/files", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/files", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/files/folder", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/files/limits", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/files/{file_path:path}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/files/{file_path:path}", ReachOnly(BASELINE)),

    Row("PUT", "/api/v1/projects/{project_id}/files/{file_path:path}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/files/{file_path:path}/custom-functions", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/images", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/images/batch-delete", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/images/extract", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/images/upload", ReachOnly(BASELINE), handler="app.api.v1.endpoints.images:upload_image"),

    Row("POST", "/api/v1/projects/{project_id}/images/upload", ReachOnly(BASELINE), handler="app.api.v1.endpoints.project_images:upload_image"),

    Row("DELETE", "/api/v1/projects/{project_id}/images/{image_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/images/{image_id}", ReachOnly(BASELINE)),

    Row("PATCH", "/api/v1/projects/{project_id}/images/{image_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/images/{image_id}/status", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/images/{s3_key:path}", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/images/{s3_key:path}/refresh-url", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/import", _OWNER_IN_HANDLER),

    Row("GET", "/api/v1/projects/{project_id}/locks", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/locks", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/locks/{lock_id}", Unproven()),

    Row("POST", "/api/v1/projects/{project_id}/locks/{lock_id}/extend", Unproven()),

    Row("GET", "/api/v1/projects/{project_id}/rag/dashboard", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/rag/embeddings", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/rag/jobs", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/rag/search", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/rag/states", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/screenshots", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/screenshots/batch-delete", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/screenshots/upload", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/screenshots/{screenshot_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/screenshots/{screenshot_id}", ReachOnly(BASELINE)),

    Row("PATCH", "/api/v1/projects/{project_id}/screenshots/{screenshot_id}", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/share", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/state-discovery-results", _RESULTS_OF_OWN_PROJECT),

    Row("POST", "/api/v1/projects/{project_id}/state-discovery-results", _RESULTS_OF_OWN_PROJECT),

    Row("POST", "/api/v1/projects/{project_id}/state-discovery-results/import", _RESULTS_OF_OWN_PROJECT),

    Row("DELETE", "/api/v1/projects/{project_id}/state-discovery-results/{result_id}", _RESULTS_OF_OWN_PROJECT),

    Row("GET", "/api/v1/projects/{project_id}/state-discovery-results/{result_id}", _RESULTS_OF_OWN_PROJECT),

    Row("PATCH", "/api/v1/projects/{project_id}/state-discovery-results/{result_id}", _RESULTS_OF_OWN_PROJECT),

    Row("GET", "/api/v1/projects/{project_id}/state-discovery-results/{result_id}/export", _RESULTS_OF_OWN_PROJECT),

    Row("GET", "/api/v1/projects/{project_id}/sync-lock", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/sync-lock", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/sync-lock/{lock_id}/release", Unproven()),

    Row("GET", "/api/v1/projects/{project_id}/ui-bridge-configs", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/ui-bridge-configs", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}", ReachOnly(BASELINE)),

    Row("PATCH", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}/export", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}/full", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}/pathfind", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}/states", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}/states/{state_id}", ReachOnly(BASELINE)),

    Row("PATCH", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}/states/{state_id}", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}/states/{state_id}/knowledge", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}/states/{state_id}/knowledge/{knowledge_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}/transitions", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}/transitions", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}/transitions/{transition_id}", ReachOnly(BASELINE)),

    Row("PATCH", "/api/v1/projects/{project_id}/ui-bridge-configs/{config_id}/transitions/{transition_id}", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/ui-bridge-discover", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/versions", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/versions/{version_from}/compare/{version_to}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/projects/{project_id}/versions/{version_number}", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/projects/{project_id}/versions/{version_number}/restore", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/public/projects", _PUBLIC_PROJECTS),

    Row("GET", "/api/v1/public/projects/{project_id}", _PUBLIC_PROJECTS),

    Row("GET", "/api/v1/rag/{project_id}/elements", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/rag/{project_id}/elements", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/rag/{project_id}/elements/{element_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/rag/{project_id}/elements/{element_id}", ReachOnly(BASELINE)),

    Row("PUT", "/api/v1/rag/{project_id}/elements/{element_id}", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/rag/{project_id}/embedding-results", _OWNER_IN_HANDLER),

    Row("POST", "/api/v1/rag/{project_id}/generate-description", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/rag/{project_id}/search", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/rag/{project_id}/states", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/rag/{project_id}/states", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/rag/{project_id}/states/{state_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/rag/{project_id}/states/{state_id}", ReachOnly(BASELINE)),

    Row("PUT", "/api/v1/rag/{project_id}/states/{state_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/rag/{project_id}/transitions", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/rag/{project_id}/transitions", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/rag/{project_id}/transitions/{transition_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/rag/{project_id}/transitions/{transition_id}", ReachOnly(BASELINE)),

    Row("PUT", "/api/v1/rag/{project_id}/transitions/{transition_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/recording-pipeline/experiences", Unproven()),

    Row("POST", "/api/v1/recording-pipeline/merge", Unproven()),

    Row("POST", "/api/v1/recording-pipeline/process", Unproven()),

    Row("POST", "/api/v1/recording-pipeline/process-with-playbook", Unproven()),

    Row("GET", "/api/v1/recording-pipeline/runs/{run_id}", _OWN_PIPELINE_RUNS),

    Row("GET", "/api/v1/recordings", Unproven()),

    Row("POST", "/api/v1/recordings/upload", Unproven()),

    Row("DELETE", "/api/v1/recordings/{recording_id}", Unproven()),

    Row("GET", "/api/v1/recordings/{recording_id}", Unproven()),

    Row("GET", "/api/v1/recordings/{recording_id}/frames", Unproven()),

    Row("GET", "/api/v1/recordings/{recording_id}/state-structure", Unproven()),

    Row("GET", "/api/v1/recordings/{recording_id}/status", Unproven()),

    Row("WEBSOCKET", "/api/v1/runners/status", _LIVE_CONNECTION_ONLY),

    Row("POST", "/api/v1/scheduled-runs", Unproven()),

    Row("POST", "/api/v1/scheduled-runs/{run_id}/run-now", Unproven()),

    Row("GET", "/api/v1/snapshots/", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/snapshots/", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/snapshots/{run_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/snapshots/{run_id}", ReachOnly(BASELINE)),

    Row("PATCH", "/api/v1/snapshots/{run_id}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/snapshots/{run_id}/patterns", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/snapshots/{run_id}/screenshots", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/state-discovery/sessions/{session_id}/discover-states", Unproven()),

    Row("GET", "/api/v1/state-discovery/sessions/{session_id}/discovered-states", Unproven()),

    Row("GET", "/api/v1/task-runs", _OWN_TASK_RUNS),

    Row("POST", "/api/v1/task-runs", Unproven()),

    Row("GET", "/api/v1/task-runs/deferred-questions/pending", _OWN_TASK_RUNS),

    Row("GET", "/api/v1/task-runs/findings-summary", _OWN_TASK_RUNS),

    Row("DELETE", "/api/v1/task-runs/{task_run_id}", _OWN_TASK_RUNS),

    Row("GET", "/api/v1/task-runs/{task_run_id}", _OWN_TASK_RUNS),

    Row("PUT", "/api/v1/task-runs/{task_run_id}", _OWN_TASK_RUNS),

    Row("GET", "/api/v1/task-runs/{task_run_id}/automations", _OWN_TASK_RUNS),

    Row("POST", "/api/v1/task-runs/{task_run_id}/automations", _OWN_TASK_RUNS),

    Row("PUT", "/api/v1/task-runs/{task_run_id}/automations/{automation_id}", _OWN_TASK_RUNS),

    Row("GET", "/api/v1/task-runs/{task_run_id}/deferred-questions", _OWN_TASK_RUNS),

    Row("POST", "/api/v1/task-runs/{task_run_id}/deferred-questions", _OWN_TASK_RUNS),

    Row("PUT", "/api/v1/task-runs/{task_run_id}/deferred-questions/{question_id}", _OWN_TASK_RUNS),

    Row("GET", "/api/v1/task-runs/{task_run_id}/findings", _OWN_TASK_RUNS),

    Row("POST", "/api/v1/task-runs/{task_run_id}/findings", _OWN_TASK_RUNS),

    Row("PUT", "/api/v1/task-runs/{task_run_id}/findings/{finding_id}", _OWN_TASK_RUNS),

    Row("POST", "/api/v1/task-runs/{task_run_id}/findings/{finding_id}/response", _OWN_TASK_RUNS),

    Row("GET", "/api/v1/task-runs/{task_run_id}/sessions", _OWN_TASK_RUNS),

    Row("POST", "/api/v1/task-runs/{task_run_id}/sessions", _OWN_TASK_RUNS),

    Row("PUT", "/api/v1/task-runs/{task_run_id}/sessions/{session_number}", _OWN_TASK_RUNS),

    Row("GET", "/api/v1/task-runs/{task_run_id}/steps/{checkpoint_id}/progress", _OWN_TASK_RUNS),

    Row("GET", "/api/v1/task-runs/{task_run_id}/verification-results", _OWN_TASK_RUNS),

    Row("POST", "/api/v1/task-runs/{task_run_id}/verification-results", _OWN_TASK_RUNS),

    Row("GET", "/api/v1/template-capture/candidates", Unproven()),

    Row("POST", "/api/v1/template-capture/candidates", Unproven()),

    Row("GET", "/api/v1/template-capture/candidates/approved/export", Unproven()),

    Row("POST", "/api/v1/template-capture/candidates/batch", Unproven()),

    Row("GET", "/api/v1/template-capture/candidates/{candidate_id}", Unproven()),

    Row("PATCH", "/api/v1/template-capture/candidates/{candidate_id}/approve", Unproven()),

    Row("GET", "/api/v1/template-capture/candidates/{candidate_id}/image", Unproven()),

    Row("PATCH", "/api/v1/template-capture/candidates/{candidate_id}/name", Unproven()),

    Row("PATCH", "/api/v1/template-capture/candidates/{candidate_id}/reject", Unproven()),

    Row("PATCH", "/api/v1/template-capture/candidates/{candidate_id}/state-hint", Unproven()),

    Row("GET", "/api/v1/training/jobs", _OWN_TRAINING_JOBS),

    Row("POST", "/api/v1/training/jobs", Unproven()),

    Row("DELETE", "/api/v1/training/jobs/{job_id}", _OWN_TRAINING_JOBS),

    Row("GET", "/api/v1/training/jobs/{job_id}", _OWN_TRAINING_JOBS),

    Row("PATCH", "/api/v1/training/jobs/{job_id}", _OWN_TRAINING_JOBS),

    Row("POST", "/api/v1/training/jobs/{job_id}/cancel", _OWN_TRAINING_JOBS),

    Row("POST", "/api/v1/training/jobs/{job_id}/start", Unproven()),

    Row("GET", "/api/v1/unified-workflows", _OWN_WORKFLOWS),

    Row("POST", "/api/v1/unified-workflows", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/unified-workflows/import", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/unified-workflows/search", _OWN_WORKFLOWS),

    Row("DELETE", "/api/v1/unified-workflows/{workflow_id}", Unproven()),

    Row("GET", "/api/v1/unified-workflows/{workflow_id}", Unproven()),

    Row("PUT", "/api/v1/unified-workflows/{workflow_id}", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/unified-workflows/{workflow_id}/duplicate", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/unified-workflows/{workflow_id}/export", Unproven()),

    Row("DELETE", "/api/v1/users/me/avatar", _OWN_STORAGE),

    Row("POST", "/api/v1/users/me/avatar", _OWN_STORAGE),

    Row("GET", "/api/v1/users/me/storage", _OWN_STORAGE),

    Row("GET", "/api/v1/variables/global", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/variables/global", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/variables/global/{name}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/variables/global/{name}", ReachOnly(BASELINE)),

    Row("PUT", "/api/v1/variables/global/{name}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/variables/{variable_id}/history", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/videos/sessions/{session_id}/upload-video", Unproven()),

    Row("DELETE", "/api/v1/videos/sessions/{session_id}/video", _OWN_VIDEOS),

    Row("GET", "/api/v1/videos/sessions/{session_id}/video", _OWN_VIDEOS),

    Row("GET", "/api/v1/workflow-runs/{run_id}/variable-changes", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/workflow-runs/{run_id}/variables", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/workflows/{workflow_id}/dispatch", Unproven()),

    Row("GET", "/api/v1/workflows/{workflow_id}/variables", ReachOnly(BASELINE)),

    Row("POST", "/api/v1/workflows/{workflow_id}/variables", ReachOnly(BASELINE)),

    Row("DELETE", "/api/v1/workflows/{workflow_id}/variables/{name}", ReachOnly(BASELINE)),

    Row("GET", "/api/v1/workflows/{workflow_id}/variables/{name}", ReachOnly(BASELINE)),

    Row("PUT", "/api/v1/workflows/{workflow_id}/variables/{name}", ReachOnly(BASELINE)),

    Row("WEBSOCKET", "/api/v1/ws/annotations/{annotation_set_id}", Unproven()),

    Row("WEBSOCKET", "/api/v1/ws/projects/{project_id}/collaboration", ReachOnly(BASELINE)),

    Row("WEBSOCKET", "/api/v1/ws/projects/{project_id}/sync", ReachOnly(BASELINE)),
)
# fmt: on

# --------------------------------------------------------------------------- #
# Functions no route reaches (rule R2)
# --------------------------------------------------------------------------- #

_NO_CALLER: Final = (
    "No code calls it. A route that starts to would bring it into the walk."
)
_ONLY_UNCALLED: Final = (
    "Only functions that nothing calls lead here, so no request can run it today."
)
_ON_IMPORT: Final = (
    "Runs once at import, to build the module's repository object. It sends no query."
)
_WORKER: Final = (
    "A background job of the worker process, started by a schedule or a queue and "
    "not inside a request."
)
_ADMIN_PACKAGE: Final = (
    "Called only by routes of qontinui_cloud_control, which are judged in the table "
    "above when that package is installed."
)

# fmt: off
UNREACHED_FUNCTIONS: Final[tuple[UnreachedFunction, ...]] = (
    UnreachedFunction("app.crud.ai_prompt:get_sequence_by_id", _NO_CALLER),

    UnreachedFunction("app.crud.ai_prompt:get_template_by_id", _NO_CALLER),

    UnreachedFunction("app.crud.detected_issue:get_detected_issue", _NO_CALLER),

    UnreachedFunction("app.crud.device_connection:close_orphaned_connections", "Only an alias in app.crud.runner_session names it, and no code calls the alias."),

    UnreachedFunction("app.crud.device_connection:get_active_connections", "Only an alias in app.crud.runner_session names it, and no code calls the alias."),

    UnreachedFunction("app.crud.device_connection:get_connection_by_session_id", "Only an alias in app.crud.runner_session names it, and no code calls the alias."),

    UnreachedFunction("app.crud.discovery:create_discovery", _NO_CALLER),

    UnreachedFunction("app.crud.discovery:get_discovery", _NO_CALLER),

    UnreachedFunction("app.crud.project:get_projects_by_owner", _NO_CALLER),

    UnreachedFunction("app.crud.snapshot:add_pattern", "Only a test seeding script calls it. The snapshot routes use other functions."),

    UnreachedFunction("app.crud.snapshot:add_screenshot", "Only a test seeding script calls it. The snapshot routes use other functions."),

    UnreachedFunction("app.crud.snapshot:get_snapshot_run_by_id", "Only add_screenshot and add_pattern call it, and no route reaches those two."),

    UnreachedFunction("app.crud.version:get_command", _NO_CALLER),

    UnreachedFunction("app.crud.version:get_version", _NO_CALLER),

    UnreachedFunction("app.crud.version:get_version_count", _NO_CALLER),

    UnreachedFunction("app.repositories.action_execution:ActionExecutionRepository.batch_create", _NO_CALLER),

    UnreachedFunction("app.repositories.action_execution:ActionExecutionRepository.count_by_status", _NO_CALLER),

    UnreachedFunction("app.repositories.action_execution:ActionExecutionRepository.get_by_id", _NO_CALLER),

    UnreachedFunction("app.repositories.admin_project:AdminProjectRepository.get_project_with_details", _ADMIN_PACKAGE, base_only=True),

    UnreachedFunction("app.repositories.admin_project:AdminProjectRepository.list_all_projects", _ADMIN_PACKAGE, base_only=True),

    UnreachedFunction("app.repositories.automation_session.session_repository:SessionRepository.check_session_access", _NO_CALLER),

    UnreachedFunction("app.repositories.collaboration.access_repository:AccessRepository.get_access_control", "Only a property of the facade names it, and no code reads that property."),

    UnreachedFunction("app.repositories.collaboration.lock_repository:LockRepository.get_expired_locks", _ONLY_UNCALLED),

    UnreachedFunction("app.repositories.collaboration.lock_repository:LockRepository.get_lock", "Only a property of the facade names it, and no code reads that property."),

    UnreachedFunction("app.repositories.execution_screenshot:ExecutionScreenshotRepository.get_by_id", _NO_CALLER),

    UnreachedFunction("app.repositories.execution_tree_event:ExecutionTreeEventRepository.batch_create", _NO_CALLER),

    UnreachedFunction("app.repositories.execution_tree_event:ExecutionTreeEventRepository.create", _NO_CALLER),

    UnreachedFunction("app.repositories.execution_tree_event:ExecutionTreeEventRepository.get_by_id", _NO_CALLER),

    UnreachedFunction("app.repositories.project_image:ProjectImageRepository.__init__", _ON_IMPORT),

    UnreachedFunction("app.repositories.project_image:ProjectImageRepository.get_many_by_project", _NO_CALLER),

    UnreachedFunction("app.repositories.project_image:ProjectScreenshotRepository.__init__", _ON_IMPORT),

    UnreachedFunction("app.repositories.project_image:ProjectScreenshotRepository.get_many_by_project", _NO_CALLER),

    UnreachedFunction("app.repositories.recording:RecordingRepository.__init__", _ON_IMPORT),

    UnreachedFunction("app.repositories.recording:RecordingRepository.create_recording_with_data", _NO_CALLER),

    UnreachedFunction("app.services.distributed_lock_service:DistributedLockService._refresh_db_lock", _ONLY_UNCALLED),

    UnreachedFunction("app.services.event_sourcing_service:EventSourcingService.get_entity_history", _NO_CALLER),

    UnreachedFunction("app.services.event_sourcing_service:EventSourcingService.record_command", _ONLY_UNCALLED),

    UnreachedFunction("app.services.event_sourcing_service:EventSourcingService.replay_commands", _NO_CALLER),

    UnreachedFunction("app.services.notifications.core:NotificationService.mark_as_read", _NO_CALLER),

    UnreachedFunction("app.services.recording_pipeline_subscriber:recover_running_runs_on_boot", "The app runs it once at startup, outside any request, to close unfinished runs."),

    UnreachedFunction("app.services.storage_service:StorageService.get_storage_by_type", _NO_CALLER),

    UnreachedFunction("app.services.storage_service:StorageService.update_metadata", _WORKER),

    UnreachedFunction("app.services.variable_store:VariableStore.flush_persistent_state", _NO_CALLER),

    UnreachedFunction("app.services.variable_store:VariableStore.load_persistent_state", _NO_CALLER),

    UnreachedFunction("app.worker._tasks_module:run_training_job_task", _WORKER),

    UnreachedFunction("app.worker.tasks.automation_cleanup:cleanup_old_automation_data", _WORKER, base_only=True),

    UnreachedFunction("app.worker.tasks.automation_cleanup:cleanup_orphaned_sessions", _WORKER, base_only=True),

    UnreachedFunction("app.worker.tasks.storage_cleanup:cleanup_old_screenshots", _WORKER, base_only=True),
)
# fmt: on
