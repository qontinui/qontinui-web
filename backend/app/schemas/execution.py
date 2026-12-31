"""Schemas for the execution API that extend the shared ones in qontinui-schemas."""

from uuid import UUID

from pydantic import BaseModel, Field
from qontinui_schemas.api.execution import (
    ExecutionRunDetail,
    ExecutionRunResponse,
    Pagination,
    RunStatus,
)
from qontinui_schemas.common import UTCDateTime

# The shared class refers by name to two classes that its own module defines after
# it. A subclass would look those names up in this module, where they do not exist.
ExecutionRunDetail.model_rebuild()


class ExecutionRunDetailWithReason(ExecutionRunDetail):
    """Detailed execution run information, with the reason the run stopped."""

    error_message: str | None = Field(
        default=None, description="Why the run stopped, as reported when it ended"
    )


class RunStepCounts(BaseModel):
    """How the steps of a run ended. The last three add up to the total."""

    total: int = Field(..., description="Steps recorded for the run")
    succeeded: int = Field(..., description="Steps that succeeded")
    failed: int = Field(..., description="Steps that failed, timed out or broke off")
    skipped: int = Field(..., description="Steps that were skipped or have not begun")


class FailedStep(BaseModel):
    """The first step of a run that failed."""

    number: int = Field(..., description="Position in the run, counted from 1")
    name: str = Field(..., description="Name of the step")
    type: str = Field(..., description="Type of the step")
    error_message: str | None = Field(..., description="Why it failed, if recorded")


class ExecutionRunSummary(ExecutionRunResponse):
    """An execution run in a list, with what was counted in its records."""

    steps: RunStepCounts = Field(..., description="How its steps ended")
    issue_count: int = Field(..., description="Issues reported for the run")
    error_message: str | None = Field(
        ..., description="Why the run stopped, as reported when it ended"
    )
    first_failed_step: FailedStep | None = Field(
        ..., description="The first step that failed"
    )
    execution_mode: str | None = Field(
        ...,
        description="The recorded execution mode; mock and screenshot are simulated",
    )


class ExecutionRunSummaryListResponse(BaseModel):
    """A page of execution runs."""

    runs: list[ExecutionRunSummary] = Field(..., description="List of runs")
    pagination: Pagination = Field(..., description="Pagination info")


class EndedRun(BaseModel):
    """A run that has ended, as one of the last runs of an automation."""

    id: UUID = Field(..., description="Execution run ID")
    status: RunStatus = Field(..., description="How the run ended")
    started_at: UTCDateTime = Field(..., description="Start time (UTC)")
    ended_at: UTCDateTime | None = Field(..., description="End time (UTC)")
    failed_steps: int = Field(..., description="Number of steps that failed")


class ActiveRun(BaseModel):
    """A run that has not ended."""

    id: UUID = Field(..., description="Execution run ID")
    status: RunStatus = Field(..., description="Current status")
    started_at: UTCDateTime = Field(..., description="Start time (UTC)")


class Pause(BaseModel):
    """The time between the starts of two consecutive runs of an automation."""

    began_at: UTCDateTime = Field(..., description="Start of the first run (UTC)")
    seconds: int = Field(..., description="Until the start of the next run")


class AutomationSummary(BaseModel):
    """
    An automation and how its last runs ended.

    The last five fields leave out debug, recording and simulated runs. The runs
    that name no automation are one entry without an ID and a name.
    """

    workflow_id: str | None = Field(..., description="Workflow ID, if one was recorded")
    workflow_name: str | None = Field(..., description="Name in the newest run")
    run_count: int = Field(..., description="Number of all runs")
    last_run_at: UTCDateTime = Field(..., description="Start of the newest run (UTC)")
    last_ended_run: ExecutionRunSummary | None = Field(
        ..., description="The newest run that has ended"
    )
    recent_runs: list[EndedRun] = Field(
        ..., description="Up to ten runs that have ended, newest first"
    )
    first_ended_run_at: UTCDateTime | None = Field(
        ..., description="Start of the first run that has ended (UTC)"
    )
    long_pauses: list[Pause] = Field(
        ...,
        description=(
            "Pauses of more than 12 hours between the starts of runs that have "
            "ended, those that were over in the 18 days before the last start, "
            "newest first"
        ),
    )
    active_run: ActiveRun | None = Field(
        ..., description="The newest run that is still going"
    )


class LastFailure(BaseModel):
    """The last time a step failed."""

    run_id: UUID = Field(..., description="The run it failed in")
    started_at: UTCDateTime = Field(..., description="Start of that run (UTC)")
    step_number: int = Field(..., description="Position in the run, counted from 1")
    error_message: str | None = Field(..., description="Why it failed, if recorded")


class FailingStep(BaseModel):
    """A step that failed in the last ended runs of its automation."""

    workflow_id: str | None = Field(..., description="Workflow ID, if one was recorded")
    workflow_name: str = Field(..., description="Name in the newest run")
    action_name: str = Field(..., description="Name of the step")
    action_type: str = Field(..., description="Type of the step")
    runs_looked_at: int = Field(
        ..., description="Ended runs of the automation that were looked at"
    )
    runs_tried: int = Field(..., description="Runs in which the step was tried")
    runs_failed: int = Field(..., description="Runs in which the step failed")
    failed_in_last_run: bool = Field(
        ..., description="Whether it failed in the last ended run"
    )
    last_failure: LastFailure = Field(..., description="The last time it failed")
