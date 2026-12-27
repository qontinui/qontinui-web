"""The shape of a stored workflow: the runner's own type, as JSON.

The runner parses what web returns into its Rust ``UnifiedWorkflow``. That type takes
a field in camelCase or snake_case but refuses both in one object, and it refuses null
for the fields listed here. The generated Python models have the same field names but
accept null in every field with a default, and give only ``expectedStatus`` an upper
limit, so the lists are written out.
"""

import json
import re
from typing import Any

from fastapi import HTTPException
from pydantic import BaseModel, ValidationError
from qontinui_schemas.generated.per_type.unified_workflow import (
    HealthCheckUrl,
    ModelOverrideConfig,
    RetryPolicy,
    RoutingRule,
    StageCondition,
    StageInput,
    StageOutput,
    UnifiedWorkflow,
    WorkflowStage,
)

_WORKFLOW_NULL_REFUSED = frozenset(
    {
        "id",
        "name",
        "description",
        "category",
        "tags",
        "setupSteps",
        "verificationSteps",
        "agenticSteps",
        "completionSteps",
        "maxFixAttempts",
        "maxCiAutoResumes",
        "modelOverrides",
        "skipAiSummary",
        "targetedErrorIds",
        "logSourceSelection",
        "contextIds",
        "disabledContextIds",
        "autoIncludeContexts",
        "logWatchEnabled",
        "healthCheckEnabled",
        "healthCheckUrls",
        "preflightCheckEnabled",
        "enableSweep",
        "maxSweepIterations",
        "stopOnFailure",
        "constraintOverrides",
        "approvalGate",
        "reflectionMode",
        "completionPromptsFirst",
        "isFavorite",
        "multiAgentMode",
        "enforceTokenBudget",
        "strictCwd",
        "toolTags",
        "useWorktree",
        "aiReviewed",
        "htnEnabled",
        "createdAt",
        "modified_at",
    }
)
_STAGE_NULL_REFUSED = frozenset(
    {
        "id",
        "description",
        "setupSteps",
        "verificationSteps",
        "agenticSteps",
        "completionSteps",
        "modelOverrides",
        "approvalGate",
        "completionPromptsFirst",
    }
)
_NULL_REFUSED: dict[type[BaseModel], frozenset[str]] = {
    UnifiedWorkflow: _WORKFLOW_NULL_REFUSED,
    WorkflowStage: _STAGE_NULL_REFUSED,
    HealthCheckUrl: frozenset({"expectedStatus", "timeoutSeconds", "isCritical"}),
    RetryPolicy: frozenset({"count", "delayMs", "backoff"}),
    StageInput: frozenset({"required"}),
    StageOutput: frozenset({"description"}),
}

_U32_MAX = 2**32 - 1
# The runner's u64 fields hold more, but Postgres' bigint does not.
_I64_MAX = 2**63 - 1
_MAXIMUM: dict[type[BaseModel], dict[str, int]] = {
    UnifiedWorkflow: {
        "maxIterations": _U32_MAX,
        "maxSweepIterations": _U32_MAX,
        "maxFixAttempts": _U32_MAX,
        "maxCiAutoResumes": _U32_MAX,
        "timeoutSeconds": _I64_MAX,
    },
    WorkflowStage: {"maxIterations": _U32_MAX, "timeoutSeconds": _I64_MAX},
    HealthCheckUrl: {"timeoutSeconds": _I64_MAX},
    ModelOverrideConfig: {"maxTokens": _U32_MAX},
    RetryPolicy: {"count": _U32_MAX, "delayMs": _I64_MAX},
    RoutingRule: {"maxTokens": _U32_MAX},
    StageCondition: {"minIteration": _U32_MAX, "minFailures": _U32_MAX},
}

# Fields that hold another of these objects, or a list of them.
_NESTED: dict[type[BaseModel], dict[str, type[BaseModel]]] = {
    UnifiedWorkflow: {"stages": WorkflowStage, "healthCheckUrls": HealthCheckUrl},
    WorkflowStage: {
        "condition": StageCondition,
        "retryPolicy": RetryPolicy,
        "inputs": StageInput,
        "outputs": StageOutput,
    },
    ModelOverrideConfig: {"routingRules": RoutingRule},
}

# Web keeps these in columns of their own and the runner's type has neither.
_WEB_ONLY = frozenset(
    {"created_by_user_id", "createdByUserId", "project_id", "projectId"}
)


def _snake_to_canonical(model: type[BaseModel]) -> dict[str, str]:
    return {
        re.sub(r"(?=[A-Z])", "_", field).lower(): field for field in model.model_fields
    }


_KEYS: dict[type[BaseModel], dict[str, str]] = {
    model: _snake_to_canonical(model)
    for model in (
        UnifiedWorkflow,
        WorkflowStage,
        HealthCheckUrl,
        ModelOverrideConfig,
        RetryPolicy,
        RoutingRule,
        StageCondition,
        StageInput,
        StageOutput,
    )
}
_KEYS[UnifiedWorkflow]["updated_at"] = "modified_at"


def _rename(source: dict[str, Any], model: type[BaseModel]) -> dict[str, Any]:
    """Rename snake_case fields. Where both spellings are present camelCase is kept."""
    keys = _KEYS[model]
    renamed = {keys.get(key, key): value for key, value in source.items()}
    return {key: source.get(key, value) for key, value in renamed.items()}


def canonical_keys(definition: dict[str, Any]) -> dict[str, Any]:
    """Rename a field sent in snake_case, as ``max_iterations``, to its own name."""
    return _rename(definition, UnifiedWorkflow)


def _clean(value: Any, model: type[BaseModel]) -> Any:
    """``value`` with every object in it cleaned. Another type is left to validation."""
    if isinstance(value, list):
        return [_clean(item, model) for item in value]
    if not isinstance(value, dict):
        return value
    refused = _NULL_REFUSED.get(model, frozenset())
    cleaned = {
        key: item
        for key, item in _rename(value, model).items()
        if item is not None or key not in refused
    }
    for field, nested in _NESTED.get(model, {}).items():
        if field in cleaned:
            cleaned[field] = _clean(cleaned[field], nested)
    # The one field that holds objects by name, for a workflow and for a stage.
    if isinstance(overrides := cleaned.get("modelOverrides"), dict):
        cleaned["modelOverrides"] = {
            phase: _clean(override, ModelOverrideConfig)
            for phase, override in overrides.items()
        }
    return cleaned


def clean_definition(definition: dict[str, Any]) -> dict[str, Any]:
    """A definition with one spelling of each field and no null the runner refuses.

    A dropped null means the runner's default. Unknown fields are kept.
    """
    cleaned: dict[str, Any] = _clean(definition, UnifiedWorkflow)
    return {key: value for key, value in cleaned.items() if key not in _WEB_ONLY}


def _too_large(value: Any, model: type[BaseModel], path: str = "") -> list[str]:
    if isinstance(value, list):
        return [
            problem
            for i, item in enumerate(value)
            for problem in _too_large(item, model, f"{path}{i}.")
        ]
    if not isinstance(value, dict):
        return []
    problems = [
        f"{path}{field}: Input should be less than or equal to {maximum}"
        for field, maximum in _MAXIMUM.get(model, {}).items()
        if isinstance(number := value.get(field), int) and number > maximum
    ]
    for field, nested in _NESTED.get(model, {}).items():
        problems += _too_large(value.get(field), nested, f"{path}{field}.")
    if isinstance(overrides := value.get("modelOverrides"), dict):
        for phase, override in overrides.items():
            problems += _too_large(
                override, ModelOverrideConfig, f"{path}modelOverrides.{phase}."
            )
    return problems


def validate_definition(cleaned: dict[str, Any]) -> None:
    """Answer 422 for a workflow the runner could not parse.

    Validated as strict JSON because the runner converts nothing: ``"5"`` is not 5.
    A field web does not know is allowed, so a newer runner loses nothing.
    """
    try:
        as_json = json.dumps(cleaned, allow_nan=False)
    except ValueError as e:
        raise HTTPException(
            status_code=422, detail="Invalid workflow. NaN and Infinity are not JSON."
        ) from e
    problems: list[str] = []
    try:
        UnifiedWorkflow.model_validate_json(as_json, strict=True)
    except ValidationError as e:
        problems = [
            f"{'.'.join(map(str, error['loc']))}: {error['msg']}"
            for error in e.errors(include_url=False, include_input=False)
            if error["type"] != "extra_forbidden"
        ]
    problems += _too_large(cleaned, UnifiedWorkflow)
    if isinstance(ids := cleaned.get("targetedErrorIds"), list):
        problems += [
            f"targetedErrorIds.{i}: Input should fit in 64 bits"
            for i, item in enumerate(ids)
            if isinstance(item, int) and not -_I64_MAX - 1 <= item <= _I64_MAX
        ]
    if problems:
        raise HTTPException(
            status_code=422, detail=f"Invalid workflow. {'; '.join(problems)}"
        )
