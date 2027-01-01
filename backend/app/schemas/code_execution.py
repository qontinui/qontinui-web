"""Schema for a request to validate Python code."""

from pydantic import BaseModel, ConfigDict, Field


class CodeExecutionRequest(BaseModel):
    """Python code to validate, and the modules it may import."""

    model_config = ConfigDict(from_attributes=True)

    code: str = Field(..., description="Python code to validate")

    allowed_imports: list[str] = Field(
        default_factory=lambda: [
            "re",
            "json",
            "math",
            "datetime",
            "collections",
            "itertools",
            "functools",
            "typing",
        ],
        description="Whitelist of allowed imports",
    )
