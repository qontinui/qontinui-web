"""Schemas for the execution API that extend the shared ones in qontinui-schemas."""

from typing import Literal
from uuid import UUID

from pydantic import Field
from qontinui_schemas.api.execution import (
    ExecutionRunComplete,
    ExecutionRunCreate,
    RunStatus,
)
from qontinui_schemas.common import UTCDateTime

# What the database's ``Integer`` columns for a run's seconds can hold.
MAX_DURATION_SECONDS = 2**31 - 1


class ExecutionRunStart(ExecutionRunCreate):
    """Request to create a new execution run, which may be sent more than once."""

    run_id: UUID | None = Field(
        default=None,
        description=(
            "The runner's own number for the run, which becomes its id. "
            "The same start sent again answers the run that exists."
        ),
    )
    started_at: UTCDateTime | None = Field(
        default=None,
        description="When the run started (UTC), if that is not now",
    )
    max_duration_seconds: int | None = Field(
        default=None,
        ge=1,
        le=MAX_DURATION_SECONDS,
        description=(
            f"Maximum run duration in seconds, from 1 to {MAX_DURATION_SECONDS}"
        ),
    )


class ExecutionRunEnd(ExecutionRunComplete):
    """Request to complete an execution run, with a status that is an end."""

    status: Literal[
        RunStatus.COMPLETED,
        RunStatus.FAILED,
        RunStatus.TIMEOUT,
        RunStatus.CANCELLED,
    ] = Field(..., description="Final status")
