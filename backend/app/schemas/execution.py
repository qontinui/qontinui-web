"""Schemas for the execution API that extend the shared ones in qontinui-schemas."""

from pydantic import Field
from qontinui_schemas.api.execution import ExecutionRunDetail

# The shared class refers by name to two classes that its own module defines after
# it. A subclass would look those names up in this module, where they do not exist.
ExecutionRunDetail.model_rebuild()


class ExecutionRunDetailWithReason(ExecutionRunDetail):
    """Detailed execution run information, with the reason the run stopped."""

    error_message: str | None = Field(
        default=None, description="Why the run stopped, as reported when it ended"
    )
