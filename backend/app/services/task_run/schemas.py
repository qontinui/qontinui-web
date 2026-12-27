"""
Pydantic request/response schemas for Task Run operations.

Defines all data transfer objects used by task run services
and API endpoints.

Status / category / severity enums are imported from
``qontinui_schemas.generated`` (source of truth:
``qontinui-schemas/rust/src/task_run.rs``). Request/response envelope
shapes remain hand-authored here because they use SQLAlchemy-aligned
``UUID``/``datetime`` typing at the HTTP boundary; the generated types
use ``str`` for cross-language-wire compatibility.
"""

from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from qontinui_schemas.generated import (
    TaskRunFindingActionType,
    TaskRunFindingCategory,
    TaskRunFindingSeverity,
    TaskRunFindingStatus,
    TaskRunStatus,
    TaskType,
)

# =============================================================================
# Request Schemas
# =============================================================================


class TaskRunCreate(BaseModel):
    """Request to create a new task run."""

    id: UUID | None = None  # Allow runner to specify ID for direct mapping
    project_id: UUID | None = None
    runner_id: str | None = None
    task_name: str
    prompt: str | None = None  # NULL for pure automation tasks
    task_type: TaskType = TaskType.task
    config_id: str | None = None
    workflow_name: str | None = None
    max_sessions: int | None = None
    auto_continue: bool = True
    execution_steps_json: str | None = None
    log_sources_json: str | None = None


class TaskRunUpdate(BaseModel):
    """Request to update a task run."""

    status: TaskRunStatus | None = None
    sessions_count: int | None = None
    output_summary: str | None = None
    summary: str | None = None
    goal_achieved: bool | None = None
    remaining_work: str | None = None
    full_output: str | None = None
    full_output_stored: bool | None = None
    error_message: str | None = None
    duration_seconds: int | None = None
    completed_at: datetime | None = None


class TaskRunSessionCreate(BaseModel):
    """Request to create/record a session start."""

    session_number: int
    started_at: datetime | None = None


class TaskRunSessionUpdate(BaseModel):
    """Request to update a session (on end)."""

    ended_at: datetime
    duration_seconds: int | None = None
    output_summary: str | None = None


class TaskRunFindingCreate(BaseModel):
    """Request to create a finding."""

    id: UUID | None = None  # Allow runner to specify ID
    category: TaskRunFindingCategory
    severity: TaskRunFindingSeverity
    status: TaskRunFindingStatus = TaskRunFindingStatus.detected
    action_type: TaskRunFindingActionType = TaskRunFindingActionType.auto_fix
    signature_hash: str | None = None
    title: str
    description: str
    resolution: str | None = None
    file_path: str | None = None
    line_number: int | None = None
    column_number: int | None = None
    code_snippet: str | None = None
    detected_in_session: int
    needs_input: bool = False
    question: str | None = None
    input_options: list[str] | None = None


class TaskRunFindingUpdate(BaseModel):
    """Request to update a finding."""

    status: TaskRunFindingStatus | None = None
    resolution: str | None = None
    resolved_in_session: int | None = None
    resolved_at: datetime | None = None
    user_response: str | None = None


class TaskRunFindingsBatch(BaseModel):
    """Batch of findings to sync."""

    findings: list[TaskRunFindingCreate]


class DeferredQuestionCreate(BaseModel):
    """Request to create/sync a deferred question."""

    id: str | None = None
    iteration: int
    question: str
    context_json: str = "{}"
    auto_decision_type: str
    auto_decision_detail: str | None = None
    confidence: float
    risk_level: str
    status: str = "pending"
    git_checkpoint: str | None = None
    contingent_iterations: str = "[]"
    reviewer_comment: str | None = None
    created_at: datetime | None = None
    reviewed_at: datetime | None = None


class DeferredQuestionBatch(BaseModel):
    """Batch of deferred questions to sync."""

    questions: list[DeferredQuestionCreate]


class DeferredQuestionUpdate(BaseModel):
    """Request to update/review a deferred question."""

    status: str | None = None
    reviewer_comment: str | None = None


class TaskRunAutomationCreate(BaseModel):
    """Request to create an automation record."""

    workflow_name: str | None = None
    iteration_number: int = 1
    started_at: datetime | None = None


class TaskRunAutomationUpdate(BaseModel):
    """Request to update an automation record."""

    ended_at: datetime | None = None
    duration_ms: int | None = None
    automation_status: str | None = None
    success: bool | None = None
    error_type: str | None = None
    error_message: str | None = None
    actions_summary: str | None = None
    states_visited: str | None = None
    transitions_executed: str | None = None
    template_matches: str | None = None
    anomalies: str | None = None
    screenshots: str | None = None


# =============================================================================
# Response Schemas
# =============================================================================


class Pagination(BaseModel):
    """Pagination info."""

    total: int
    limit: int
    offset: int
    has_more: bool


class TaskRunResponse(BaseModel):
    """Response for a task run.

    ``task_type`` and ``status`` also admit other strings: the runner owns the
    table and stores values the enums do not list, such as ``ai`` and ``paused``.
    """

    id: UUID
    project_id: UUID | None
    created_by_user_id: UUID | None
    runner_id: str | None
    task_name: str
    prompt: str | None
    task_type: TaskType | str
    config_id: str | None
    workflow_name: str | None
    status: TaskRunStatus | str
    sessions_count: int
    max_sessions: int | None
    auto_continue: bool
    output_summary: str | None
    summary: str | None
    goal_achieved: bool | None
    remaining_work: str | None
    full_output_stored: bool
    error_message: str | None
    duration_seconds: int | None
    created_at: datetime
    updated_at: datetime
    completed_at: datetime | None


class TaskRunSessionResponse(BaseModel):
    """Response for a task run session."""

    id: UUID
    task_run_id: UUID
    session_number: int
    started_at: datetime
    ended_at: datetime | None
    duration_seconds: int | None
    output_summary: str | None


class TaskRunFindingResponse(BaseModel):
    """Response for a task run finding."""

    id: UUID
    task_run_id: UUID
    category: TaskRunFindingCategory
    severity: TaskRunFindingSeverity
    status: TaskRunFindingStatus
    action_type: TaskRunFindingActionType
    signature_hash: str | None
    title: str
    description: str
    resolution: str | None
    file_path: str | None
    line_number: int | None
    column_number: int | None
    code_snippet: str | None
    detected_in_session: int
    resolved_in_session: int | None
    needs_input: bool
    question: str | None
    input_options: list[str] | None
    user_response: str | None
    detected_at: datetime
    resolved_at: datetime | None
    updated_at: datetime


class DeferredQuestionResponse(BaseModel):
    """Response for a deferred question."""

    # Not always a UUID: the runner names its questions ``dq-<uuid>``.
    id: str
    task_run_id: UUID
    iteration: int
    question: str
    context_json: str
    auto_decision_type: str
    auto_decision_detail: str | None
    confidence: float
    risk_level: str
    status: str
    git_checkpoint: str | None
    contingent_iterations: str
    reviewer_comment: str | None
    created_at: datetime
    reviewed_at: datetime | None

    model_config = ConfigDict(from_attributes=True)


class FleetDeferredQuestionResponse(DeferredQuestionResponse):
    """A deferred question plus the task-run context needed to act on it.

    The per-task-run list route already answers "what is pending on THIS run".
    The fleet-wide question — "what is waiting for me anywhere" — needs to name
    which run and which machine raised it, or a reviewer holding a list of bare
    questions cannot tell two runs apart.

    ``runner_id`` is the runner instance identifier recorded on the task run;
    it is nullable because a task run synced before the column was populated
    genuinely does not know, and inventing a machine name would be worse than
    saying so.
    """

    task_run_name: str | None = None
    runner_id: str | None = None


class FleetDeferredQuestionListResponse(BaseModel):
    """Envelope for the fleet-wide deferred-question read.

    Deliberately an envelope rather than a bare list: an empty ``questions``
    array is then unambiguously "nothing is pending", distinguishable from a
    transport failure at the client. Same reason
    ``GET /task-runs/running`` carries its ``scope``.
    """

    questions: list[FleetDeferredQuestionResponse]
    total: int


class TaskRunAutomationResponse(BaseModel):
    """Response for a task run automation record."""

    id: UUID
    task_run_id: UUID
    workflow_name: str | None
    started_at: datetime
    ended_at: datetime | None
    duration_ms: int | None
    automation_status: str
    success: bool | None
    error_type: str | None
    error_message: str | None
    iteration_number: int


class TaskRunDetail(TaskRunResponse):
    """Detailed response for a task run with sessions, findings, and automations."""

    sessions: list[TaskRunSessionResponse] = Field(default_factory=list)
    findings: list[TaskRunFindingResponse] = Field(default_factory=list)
    automations: list[TaskRunAutomationResponse] = Field(default_factory=list)
    finding_summary: dict[str, Any] = Field(default_factory=dict)


class TaskRunListResponse(BaseModel):
    """Response for listing task runs."""

    task_runs: list[TaskRunResponse]
    pagination: Pagination


class TaskRunFindingsListResponse(BaseModel):
    """Response for listing findings."""

    findings: list[TaskRunFindingResponse]
    summary: dict[str, Any]


class StepProgressResponse(BaseModel):
    """Response for step execution progress.

    Provides real-time progress information for a running or completed step.
    Used by the frontend to show progress indicators during execution.
    """

    phase: str
    phase_description: str | None = None
    substep: str | None = None
    progress: float | None = None  # 0-100, null if indeterminate
    message: str | None = None
    elapsed_ms: int
    is_running: bool
    error: str | None = None
    metadata: dict[str, Any] | None = None
